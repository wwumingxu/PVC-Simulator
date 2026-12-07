"""Launch the Windows desktop entry point using the system UAC dialog."""
import ctypes
import os
from pathlib import Path
import subprocess
import sys


def is_windows_admin():
    return os.name == 'nt' and bool(ctypes.windll.shell32.IsUserAnAdmin())


def request_admin(script, arguments):
    import _winapi
    from ctypes import wintypes as w

    class ShellExecuteInfo(ctypes.Structure):
        _fields_ = [
            ('cbSize', w.DWORD), ('fMask', w.ULONG), ('hwnd', w.HWND),
            ('lpVerb', w.LPCWSTR), ('lpFile', w.LPCWSTR), ('lpParameters', w.LPCWSTR),
            ('lpDirectory', w.LPCWSTR), ('nShow', ctypes.c_int), ('hInstApp', w.HINSTANCE),
            ('lpIDList', ctypes.c_void_p), ('lpClass', w.LPCWSTR), ('hkeyClass', w.HKEY),
            ('dwHotKey', w.DWORD), ('hIcon', w.HANDLE), ('hProcess', w.HANDLE),
        ]

    execute = ctypes.WinDLL('shell32', use_last_error=True).ShellExecuteExW
    execute.argtypes = [ctypes.POINTER(ShellExecuteInfo)]
    execute.restype = w.BOOL
    script = Path(script).resolve()
    wait_for_exit = any(arg in ('--no-browser', '-h', '--help') for arg in arguments)
    info = ShellExecuteInfo()
    info.cbSize = ctypes.sizeof(info)
    info.fMask = 0x100 | (0x40 if wait_for_exit else 0)  # NOASYNC, NOCLOSEPROCESS
    info.lpVerb = 'runas'
    info.lpFile = sys.executable
    info.lpParameters = subprocess.list2cmdline(['-B', '-u', str(script), '--windows-admin-child', *arguments])
    info.lpDirectory = str(script.parent)
    info.nShow = 1  # SW_SHOWNORMAL: the user can close the simulator console.
    if not execute(ctypes.byref(info)):
        error = ctypes.get_last_error()
        if error == 1223:  # ERROR_CANCELLED
            print('已取消管理员启动。', file=sys.stderr)
        else:
            print(f'无法以管理员身份启动：{ctypes.WinError(error)}', file=sys.stderr)
        return error or 1
    if not wait_for_exit:
        return 0
    try:
        _winapi.WaitForSingleObject(info.hProcess, _winapi.INFINITE)
        return _winapi.GetExitCodeProcess(info.hProcess)
    finally:
        _winapi.CloseHandle(info.hProcess)
