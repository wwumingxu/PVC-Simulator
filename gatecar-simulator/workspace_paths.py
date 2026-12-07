"""Storage owned by this checkout. Never fall back to a Windows user profile."""
import json
import os
from pathlib import Path
import sys
import tempfile

WORKSPACE = Path(__file__).resolve().parent.parent


def data_root():
    """Return an absolute location without creating files on a read-only request."""
    override = os.environ.get('GATECAR_DATA_DIR')
    if not override:
        return WORKSPACE / 'GateCar数据'
    path = Path(override)
    if not path.is_absolute():
        raise ValueError('GATECAR_DATA_DIR 必须是绝对目录路径')
    return path.resolve()


def scratch_dir():
    path = data_root() / 'tmp'
    path.mkdir(parents=True, exist_ok=True)
    return path


def _process_paths():
    root = data_root()
    scratch = str(scratch_dir())
    return dict(TMP=scratch, TEMP=scratch, TMPDIR=scratch,
                PIP_CACHE_DIR=str(root/'pip-cache'), PYTHONPYCACHEPREFIX=str(root/'pycache'))


def child_environment():
    """For compilers or tooling called without first starting a simulator service."""
    return {**os.environ, **_process_paths()}


def configure_process_storage():
    """These assignments affect this Python process and its children, not Windows."""
    paths = _process_paths()
    os.environ.update(paths)
    # Python caches the chosen temp path; changing TMP alone can silently keep C:.
    tempfile.tempdir = paths['TMPDIR']
    sys.pycache_prefix = paths['PYTHONPYCACHEPREFIX']


def has_workspace_storage(opener, url, timeout):
    """A pre-upgrade service can identify as GateCar but still write to AppData."""
    try:
        with opener.open(url+'/api/workspace/status', timeout=timeout) as response:
            info = json.load(response)
        if not isinstance(info, dict) or type(info.get('version')) is not int or info['version'] != 1:
            return False
        if 'root' in info:
            root = info['root']
            # The server reports an absolute path. Compare it without following
            # arbitrary network shares or creating any directories at probe time.
            normal = lambda path: os.path.normcase(os.path.normpath(path))
            return isinstance(root,str) and os.path.isabs(root) and normal(root) == normal(str(data_root()))
        return True
    except (OSError, ValueError):
        return False


class EarlierGateCar(RuntimeError):
    def __init__(self, url):
        super().__init__(f'{url} 已有 GateCar 服务，但它不支持本次指定的数据目录。请关闭该服务后重新启动，以保留同一个浏览器地址。')


def report_earlier_service(error):
    print(str(error), file=sys.stderr)
    # The desktop launchers run minimized. A stale service must not silently
    # make a second origin or leave an invisible error in a closing console.
    if os.name == 'nt' and os.environ.get('GATECAR_DESKTOP_LAUNCH') == '1' and '--no-browser' not in sys.argv:
        import ctypes
        ctypes.windll.user32.MessageBoxW(None, str(error), 'GateCar · 服务版本', 0x40)
