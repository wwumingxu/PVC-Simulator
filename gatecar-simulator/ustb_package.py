"""Prepare the USTB vision-only source package on the simulator user's machine."""
from __future__ import annotations

import argparse
import hashlib
import io
import os
from pathlib import Path
import re
import tempfile
import threading
from urllib.error import URLError
from urllib.parse import quote
from urllib.request import urlopen
import zipfile

from workspace_paths import data_root

ROOT = Path(__file__).resolve().parent
ADAPTER = ROOT / "controllers" / "ustb"
REVISION = "a7719e643c5a7d207ba0f3e41ccc433411461d2a"
REPOSITORY = "https://github.com/BiliLBD/USTB_Swan"
RAW = f"https://raw.githubusercontent.com/BiliLBD/USTB_Swan/{REVISION}/"
FIRMWARE = "烧进车里的代码/project/code/"
DESKTOP = "调试图像代码用的工具/SeePicture/code/"
# Hashes of the UTF-8 Git blobs, allowing a Windows checkout's CRLF conversion.
SOURCES = {
    FIRMWARE + "schedule/src/search.c": "e7b7c2f71ce05b176526beb73701caec51628e8aa9356080491b5548be2b5cfc",
    FIRMWARE + "schedule/src/calculate.c": "7d284b322992d21690caccdf1fb4ced6890eb5ff45c7f5cc7eaff7025bba63b8",
    FIRMWARE + "schedule/src/control.c": "b41d34f2047cf899ee36771bb9b6e7f272f1f3deb5d3488156971785050f7861",
    FIRMWARE + "schedule/Inc/control.h": "689978b4df40f64e14c4f71918d52be03e0c8eea257357f2bf67d2d493149cd0",
    FIRMWARE + "cars/Src/const_car_now.c": "740e3ca570403410d1a27be02902c666fc04fe2b67e93367493edf7d4701ccb1",
    DESKTOP + "search.h": "e74136a00784f2aa48e22a60e874756de1228bddfa7251f82e91d77de43a789f",
    DESKTOP + "calculate.h": "4189bbe7ad2585d521c9c613848a58ad80288b337cd239be1a0a70d50335d3f2",
    DESKTOP + "const_car_now.h": "8921a2daeff1ab8435922c154c1c672028b96bd332f79362be5bb1b5adb70350",
    DESKTOP + "public.h": "2e76143433f0ee934f5dbe2a3c4eb834826f7200a4af799a30c4bb7d3108eeb4",
}
LOCAL_FILES = (ADAPTER / "controller.c", ADAPTER / "figure8.h", ADAPTER / "scan_lane.h",
               ROOT / "sdk" / "gatecar_vision.h")
_lock = threading.Lock()


def read_sources(checkout):
    sources = {}
    for upstream_path, expected in SOURCES.items():
        try:
            if checkout is None:
                with urlopen(RAW + quote(upstream_path), timeout=15) as response:
                    blob = response.read(512 * 1024)
            else:
                blob = (checkout / upstream_path).read_bytes()
        except (OSError, URLError) as exc:
            raise ValueError(
                f"无法读取北科大源码 {upstream_path}。可在 gatecar-simulator 目录运行 "
                f"python ustb_package.py --source <USTB_Swan检出目录> 准备离线包。原因：{exc}"
            ) from exc
        blob = blob.replace(b"\r\n", b"\n")
        if hashlib.sha256(blob).hexdigest() != expected:
            raise ValueError(f"北科大源码校验失败：{upstream_path}。请使用提交 {REVISION}。")
        sources[Path(upstream_path).name] = blob.decode("utf-8-sig")
    return sources


def c_text(source):
    source = re.sub(r"/\*.*?\*/|//[^\n]*", "", source, flags=re.S)
    return re.sub(r"\n[ \t]*\n(?:[ \t]*\n)+", "\n\n", source)


def navigation_sources(src):
    # Only the pinned navigation sections are used. Never run upstream build scripts.
    search = re.sub(r"if\(seek_target\)\s*\{[^{}]*SearchTarget\(\);[^{}]*\}", "", src["search.c"])
    search = re.sub(
        r"^.*(?:target_mid_[xy]|target_dist|target_offset|seek_target|element_target).*?;\s*//[^\n]*"
        r"|^.*(?:seek_target|element_target)\s*=\s*[01];[^\n]*", "", search, flags=re.M)
    search = c_text(search).replace("int16_t data ", "int16_t ")
    # The firmware starts afresh at power-on. A loaded host controller can run many laps.
    globals_section = search[:search.index("uint8_t otsuThreshold()")]
    variables = re.findall(
        r"^(?:static )?(?:u?int(?:8|16|32)_t|Point_uint8)\s+(\w+)(?:\[[^\]]+\])?\s*(?:=[^;]+)?;",
        globals_section, re.M)
    reset = ["\n#include <string.h>\nvoid restore_search_state(void) {", "static int saved;"]
    for var in variables:
        reset.append(f"static unsigned char initial_{var}[sizeof({var})];")
        reset.append(f"if(!saved) memcpy(initial_{var}, &{var}, sizeof({var})); "
                     f"else memcpy(&{var}, initial_{var}, sizeof({var}));")
    reset.append("saved=1;\n}")
    begin = "    if(seek_zebra && cd_zebra == 0"
    end = "    if(element_ring_l == 0 && element_ring_r == 0 && excross_hasAddline == 0)"
    if search.count(begin) != 1 or search.count(end) != 1 or search.index(begin) >= search.index(end):
        raise ValueError("固定源码的赛道元素处理区间不匹配。")
    search = search.replace(begin, "    extern int ustb_elements_enabled;\n    if(ustb_elements_enabled) {\n" + begin)
    search = search.replace(end, "    }\n" + end)
    calc = src["calculate.c"]
    calc = ('#include "calculate.h"\n' + calc[calc.index("const uint8_t dark_map"):
            calc.index("uint8_t findBlackestPixel(")] + calc[calc.index("int32_t encoderToDist("):])
    parts = {"search.c": search + "\n".join(reset),
             "calculate.c": re.sub(r"\b(u?int(?:8|16|32)_t) data ", r"\1 ", c_text(calc))}
    for name in ("search.h", "calculate.h", "const_car_now.h", "public.h"):
        contents = re.sub(
            r"^.*(?:TARGET_RANGE|target_mid_|target_offset|target_dist|seek_target|element_target|"
            r"SearchTarget|target_time|target_update|target_[lrud];).*$", "", c_text(src[name]), flags=re.M)
        if name == "public.h":
            contents = contents.replace("#define DEBUG", "").replace('#include "schedule.h"',
                                                                      'extern uint16_t bridge_length;')
        parts[name] = contents
    header, control = src["control.h"], src["control.c"]
    parts["pid.h"] = (c_text(header[header.index("typedef struct PID_pos"):header.index("typedef struct PID_spd")])
                      + "\n#define PID_SCALE 100\n"
                      + c_text(control[control.index("void PID_Calc_Pos("):control.index("void PID_Calc_Spd(")]))
    calibration = src["const_car_now.c"]
    parts["const_car_now.c"] = ('#include "const_car_now.h"\n' +
                                c_text(calibration[calibration.index("const uint8_t normalWidth"):]))
    for path in LOCAL_FILES:
        parts[path.name] = path.read_text(encoding="utf-8")
    excluded = re.compile(r"SearchTarget|seek_target|element_target|target_(mid|offset|dist)|laser|aimingPoint", re.I)
    for name, contents in parts.items():
        if excluded.search(contents):
            raise ValueError(f"北科大循迹提取含范围外符号：{name}。")
    parts["SOURCE.txt"] = (
        f"Vision and steering PID: BiliLBD/USTB_Swan, {REPOSITORY}/tree/{REVISION}\n"
        "Upstream code keeps its original rights. The PVC-Simulator MIT license only covers its own adapter.\n"
        "Generated locally for the navigation simulator. Refer to the upstream author for redistribution.\n"
    )
    return parts


def archive_path():
    # Include both the extraction function and all local adapter sources in the key.
    h = hashlib.sha256()
    for path in (Path(__file__), *LOCAL_FILES):
        h.update(path.read_bytes())
    return data_root() / "controllers" / "ustb" / f"navigation-{h.hexdigest()[:24]}.zip"


def ustb_archive(source=None):
    """Return a source-only ZIP, preparing it once on this computer if needed."""
    override = source or os.environ.get("GATECAR_USTB_SOURCE")
    checkout = Path(override).expanduser().resolve() if override else None
    with _lock:
        dest = archive_path()
        if source is None and dest.is_file():
            cached = dest.read_bytes()
            try:
                with zipfile.ZipFile(io.BytesIO(cached)) as archive:
                    if archive.testzip() is None and {"controller.c", "search.c", "pid.h", "SOURCE.txt"} <= set(archive.namelist()):
                        return cached
            except (OSError, zipfile.BadZipFile):
                pass
        parts = navigation_sources(read_sources(checkout))
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            for name, contents in sorted(parts.items()):
                archive.writestr(zipfile.ZipInfo(name), contents.encode("utf-8"), compress_type=zipfile.ZIP_DEFLATED)
        content = buffer.getvalue()
        dest.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=dest.parent, suffix=".tmp", delete=False) as handle:
            tmp = Path(handle.name)
        try:
            tmp.write_bytes(content)
            os.replace(tmp, dest)
        finally:
            tmp.unlink(missing_ok=True)
        return content


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="在本机准备固定版本的北科大视觉循迹控制器")
    parser.add_argument("--source", type=Path, help="可选，USTB_Swan 固定提交的本地仓库根目录")
    args = parser.parse_args()
    try:
        ustb_archive(args.source)
    except (ValueError, OSError) as err:
        parser.exit(1, f"{err}\n")
    print(f"北科大视觉控制器已就绪：{archive_path()}")
