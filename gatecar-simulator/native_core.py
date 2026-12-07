"""Host C toolchain for the visual simulator."""
from pathlib import Path
import os, shutil, subprocess, sys
from workspace_paths import child_environment

ROOT = Path(__file__).resolve().parent

def find_compiler():
    explicit = os.environ.get('CC')
    if explicit:
        candidate = shutil.which(explicit) or (explicit if Path(explicit).is_file() else None)
        if candidate: return candidate
    for name in ['gcc', 'clang', 'cc']:
        found = shutil.which(name)
        if found: return found
    if sys.platform == 'win32':
        for prefix in ['C:/msys64/ucrt64/bin', 'C:/msys64/mingw64/bin', 'C:/msys2/ucrt64/bin']:
            p = Path(prefix)/'gcc.exe'
            if p.is_file(): return str(p)
    return None

def shared_compile_command(compiler, sources, include_dirs, output, cplusplus=False):
    if cplusplus:
        candidate=Path(compiler).with_name('clang++'+Path(compiler).suffix if 'clang' in Path(compiler).name else 'g++'+Path(compiler).suffix)
        if candidate.is_file():compiler=str(candidate)
        else:
            compiler=shutil.which('g++') or shutil.which('clang++')
            if not compiler:raise RuntimeError('C++项目需要g++或clang++编译器')
    cmd = [compiler, '-O2', '-Wall', '-Wextra', '-std=c++17' if cplusplus else '-std=c11']
    cmd += ['-dynamiclib'] if sys.platform == 'darwin' else ['-shared']
    if sys.platform != 'win32': cmd += ['-fPIC']
    elif 'clang' not in Path(compiler).name:
        # MinGW's static C++ library can still import libwinpthread-1.dll.
        # A worker launched outside the toolchain must be able to load its plugin.
        cmd += ['-static','-static-libgcc','-static-libstdc++'] if cplusplus else ['-static-libgcc']
    # MinGW's linker can misread an absolute output path containing Chinese characters.
    # Both callers compile from ROOT, so pass project files relative to that directory.
    for directory in include_dirs: cmd += ['-I', os.path.relpath(directory, ROOT)]
    return cmd + [os.path.relpath(p, ROOT) for p in sources] + ['-o', os.path.relpath(output, ROOT), '-lm']

def run_compiler(cmd, timeout):
    """MinGW may not encode a Unicode TMP path; its fallback stays beside the project DLL."""
    settings=dict(cwd=ROOT,env=child_environment(),capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=timeout)
    result=subprocess.run(cmd,**settings)
    name=Path(cmd[0]).stem.lower()
    if result.returncode and os.name=='nt' and 'clang' not in name and ('gcc' in name or 'g++' in name):
        error=result.stderr.lower()
        if 'cannot create temporary file' in error or ("can't create" in error and 'assembler messages' in error):
            result=subprocess.run([cmd[0],'-save-temps=obj',*cmd[1:]],**settings)
    return result

class NativeCore:
    """Compiler availability shared by the HTTP session and its previews."""
    def __init__(self):
        self.manifest = dict(status='ready', compiler_available=bool(find_compiler()))

    def fork(self):
        return NativeCore()

    def reset(self, config):
        pass

    def close(self):
        pass
