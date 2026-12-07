"""Build the vision controller included in the Windows x64 offline release."""
import argparse
import hashlib
import json
from pathlib import Path
import sysconfig
import tempfile

from native_core import ROOT
from user_controller import prepare_project
from ustb_controller import DLL_NAME
from ustb_package import REVISION, ustb_archive


def build_binary(destination, source=None):
    if sysconfig.get_platform() != 'win-amd64':
        raise ValueError('在 Windows x64 的 64 位 Python 下构建便携控制器。')
    destination = destination.resolve()
    if destination.exists():
        raise ValueError(f'请选择尚未创建的输出目录：{destination}')
    destination.parent.mkdir(parents=True, exist_ok=True)
    archive = ustb_archive(source)
    build_root = ROOT / 'build'
    build_root.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=build_root, prefix='ustb-compile-') as work:
        controller = prepare_project('ustb-reference.zip', archive, directory=work)
        try:
            library = Path(controller.path).read_bytes()
        finally:
            controller.close()
    with tempfile.TemporaryDirectory(dir=destination.parent, prefix='.ustb-package-') as stage:
        bundle = Path(stage) / 'ustb'
        bundle.mkdir()
        (bundle / DLL_NAME).write_bytes(library)
        manifest = dict(api_version=1, platform='win-amd64', upstream_revision=REVISION,
                        source_sha256=hashlib.sha256(archive).hexdigest(),
                        sha256=hashlib.sha256(library).hexdigest())
        (bundle / 'manifest.json').write_text(json.dumps(manifest, indent=2)+'\n', encoding='utf-8')
        bundle.rename(destination)
    return destination


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='在本机编译 Windows x64 北科大视觉循迹控制器')
    parser.add_argument('output', type=Path, help='便携包内的 runtime/controllers/ustb 输出目录')
    parser.add_argument('--source', type=Path, help='可选，固定提交的本地 USTB_Swan 检出目录')
    args = parser.parse_args()
    try:
        print(build_binary(args.output, args.source))
    except (ValueError, OSError, RuntimeError) as err:
        parser.exit(1, f'{err}\n')
