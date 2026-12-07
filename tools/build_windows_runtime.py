"""Build the PVC simulator's Windows AMD64 runtime using Python 3 and Windows curl.exe.

Outputs package/runtime/python/. Keep gatecar-simulator/ at the package root.
Pass --directory to choose a separate staging root. No project checkout or
already-installed NumPy/SciPy/Shapely is used.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path, PurePosixPath
import shutil
import subprocess
import zipfile

VERSION = "3.13.17"
EMBED = f"python-{VERSION}-embed-amd64.zip"
EMBED_URL = f"https://www.python.org/ftp/python/{VERSION}/{EMBED}"
EMBED_SHA = "9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38"
WHEELS = {
    "numpy": ("2.5.5", "e0608d1585557b68dcb6a70a41654f7536567960afad79d91752d2863b242b68"),
    "scipy": ("1.18.1", "559ed65f60c1af5a03f3912605a1b5114f522c7c32fb23c3376ae8f03219fe28"),
    "shapely": ("2.2.0", "1eaa2cb64cdedaf65d6bc86f2819c9cd7d6d68f969aa3ebfdc93743ab581f437"),
}
GEOS_ARCHIVE = "geos-3.14.1.tar.bz2"
GEOS_URL = "https://download.osgeo.org/geos/" + GEOS_ARCHIVE
SHAPELY_COMMIT = "229c71f7128713b37201f3c77336d32b52467454"
SHAPELY_RAW = "https://raw.githubusercontent.com/shapely/shapely/" + SHAPELY_COMMIT + "/"
EXTRA_NOTICES = {
    GEOS_ARCHIVE: (GEOS_URL, "3c20919cda9a505db07b5216baa980bacdaa0702da715b43f176fb07eff7e716"),
    "install_geos.cmd.txt": (SHAPELY_RAW + "ci/install_geos.cmd", "540ece44323dfdff7cabd8cee8c4206fd086cfeeda9d9672845c6be251f2b89e"),
    "release.yml.txt": (SHAPELY_RAW + ".github/workflows/release.yml", "2f6c2cfe1954b6b969519badd332f64b17f089d8dbd18475089bf6f1bdd7578f"),
}

def fetch(url, dest, expected):
    if dest.is_file() and hashlib.sha256(dest.read_bytes()).hexdigest() == expected:
        return dest
    partial = dest.with_suffix(dest.suffix + ".partial")
    subprocess.run(["curl.exe", "--fail", "--location", "--silent", "--show-error", "--retry", "2",
                    "--output", str(partial), url], check=True)
    if hashlib.sha256(partial.read_bytes()).hexdigest() != expected:
        raise RuntimeError(f"SHA-256 mismatch for {dest.name}")
    partial.replace(dest)
    return dest

def wheel_source(name, version, expected, downloads):
    src = f"https://pypi.org/pypi/{name}/{version}/json"
    info = json.loads(subprocess.check_output(["curl.exe", "--fail", "--silent", "--show-error", "--retry","2",src]))
    filename = f"{name}-{version}-cp313-cp313-win_amd64.whl"
    asset, = [file for file in info["urls"] if file["filename"] == filename]
    if asset["digests"]["sha256"] != expected:
        raise RuntimeError(f"Upstream metadata for {filename} differs from the locked digest.")
    return fetch(asset["url"], downloads / filename, expected)

def extract(zfile, dest):
    with zipfile.ZipFile(zfile) as archive:
        for name in archive.namelist():
            p=PurePosixPath(name)
            if p.is_absolute() or ".." in p.parts or "\\" in name:
                raise ValueError(f"Unexpected archive entry {name}")
            if p.parts[0].endswith(".data"):
                raise ValueError(f"Unhandled wheel .data layout {name}")
        archive.extractall(dest)

def add_licenses(runtime, downloads):
    notices = runtime.parent / "licenses"
    notices.mkdir(exist_ok=True)
    for filename, (url, digest) in EXTRA_NOTICES.items():
        src = fetch(url, downloads / filename, digest)
        shutil.copyfile(src, notices / filename)
    lines = [
        "Third-party software in the Windows x64 portable runtime",
        "",
        f"CPython {VERSION}: https://www.python.org/downloads/release/python-31317/  (python/LICENSE.txt)",
        "Microsoft Distributable Code in the Windows build is subject to the Additional Conditions",
        "for this Windows binary build in python/LICENSE.txt and the MSVC notices in the wheels.",
        "The Python license and these third-party notices accompany all redistributions.",
    ]
    for n, (version, _) in WHEELS.items():
        location = f"python/Lib/site-packages/{n}-{version}.dist-info"
        license_path = location + ("/LICENSE.txt" if n == "scipy" else "/licenses/")
        lines.append(f"{n} {version}: https://pypi.org/project/{n}/{version}/  ({license_path})")
    lines.extend([
        "",
        "The upstream distributions and licenses cover their own linked libraries (OpenBLAS,",
        "LAPACK, GCC runtime under the GCC Runtime Library Exception, MSVC, OpenSSL, libffi and others).",
        "Their original license files remain in place. Paths above are relative to runtime/.",
        "",
        "Shapely links to GEOS 3.14.1 (LGPL-2.1). The unmodified upstream source and its",
        "CMake scripts are included in licenses/" + GEOS_ARCHIVE + ". LGPL text is in the source",
        "archive and in python/Lib/site-packages/shapely-2.2.0.dist-info/licenses/LICENSE_GEOS.",
        "The distributed GEOS DLLs are replaceable shared libraries under python/Lib/site-packages/shapely.libs/.",
        "GEOS source: " + GEOS_URL,
        "Windows build command file used by Shapely: licenses/install_geos.cmd.txt",
        "Build and wheel-repair definitions (including GEOS_VERSION): licenses/release.yml.txt",
        "Shapely packaging source: https://github.com/shapely/shapely/tree/" + SHAPELY_COMMIT,
    ])
    (runtime / "COMPONENTS.txt").write_text("\n".join(lines)+"\n",encoding="utf-8")

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, required=True)
    root = parser.parse_args().directory.resolve()
    downloads = root / "downloads"
    downloads.mkdir(parents=True, exist_ok=True)
    runtime=root / "package"/"runtime"/"python"
    if runtime.exists():
        raise FileExistsError(f"Select a new staging directory: {runtime}")
    with ThreadPoolExecutor(max_workers=4) as pool:
        py = pool.submit(fetch, EMBED_URL, downloads / EMBED, EMBED_SHA)
        wheels=[pool.submit(wheel_source,n,version,digest,downloads) for n,(version,digest) in WHEELS.items()]
        embed = py.result()
        wheel_files = [w.result() for w in wheels]
    runtime.mkdir(parents=True)
    extract(embed, runtime)
    for wheel in wheel_files:
        extract(wheel, runtime / "Lib"/"site-packages")
    (runtime / "python313._pth").write_bytes(b"python313.zip\r\n.\r\nLib/site-packages\r\n../../gatecar-simulator\r\n")
    add_licenses(runtime, downloads)
    print(runtime,flush=True)

if __name__=="__main__":
    main()
