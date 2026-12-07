"""Open the bundled Windows controller or build the USTB preset in a source checkout."""
import hashlib
import json
import os
from pathlib import Path
import sysconfig

from user_controller import UserController, prepare_project
from ustb_package import REVISION, ustb_archive

BINARY_DIR = Path(__file__).resolve().parent.parent / 'runtime' / 'controllers' / 'ustb'
DLL_NAME = 'controller.dll'


def open_ustb_controller(*, directory=None):
    if not BINARY_DIR.exists() and os.environ.get('PVC_SIMULATOR_OFFLINE') != '1':
        return prepare_project('ustb-reference.zip', ustb_archive(), directory=directory)
    if sysconfig.get_platform() != 'win-amd64':
        raise ValueError('此便携控制器需要 Windows x64 运行环境。')
    library = BINARY_DIR / DLL_NAME
    try:
        metadata = json.loads((BINARY_DIR / 'manifest.json').read_text(encoding='utf-8'))
        digest = hashlib.sha256(library.read_bytes()).hexdigest()
    except (OSError, UnicodeError, ValueError) as exc:
        raise ValueError('无法读取便携控制器，请重新完整解压离线包。') from exc
    if (not isinstance(metadata, dict) or metadata.get('sha256') != digest
            or metadata.get('upstream_revision') != REVISION or metadata.get('api_version') != 1
            or metadata.get('platform') != 'win-amd64'):
        raise ValueError('便携控制器的校验值或版本不匹配，请重新完整解压离线包。')
    # Only this fixed package-relative DLL may be loaded. The worker also checks the exported ABI.
    manifest = dict(name=DLL_NAME, language='c', api_version=1, sha256=digest, build='precompiled')
    return UserController('c', library, manifest)
