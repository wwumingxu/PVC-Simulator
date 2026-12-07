"""Create an isolated dependency environment when needed, then start the local service."""
from pathlib import Path
import importlib.util,os,subprocess,sys
from workspace_paths import EarlierGateCar, configure_process_storage, has_workspace_storage, report_earlier_service
from windows_admin import is_windows_admin, request_admin
ROOT=Path(__file__).resolve().parent
def preferred_port(args):
    """Keep the browser origin so earlier, browser-only recordings can be recovered."""
    import argparse,json
    parser=argparse.ArgumentParser(add_help=False)
    parser.add_argument('--port',type=int)
    chosen=parser.parse_known_args(args)[0].port
    if chosen is not None:return chosen
    try:
        previous=int(json.loads((ROOT/'build/server_status.json').read_text())['port'])
        if 1<=previous<=65535:return previous
    except (OSError,ValueError,KeyError,TypeError):pass
    return 8870

def running_url(port):
    """Only reuse a simulator that supports this viewer's sensors and controls."""
    import json,urllib.request
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    if not 1<=port<=65535:return
    url=f'http://127.0.0.1:{port}'
    try:
        with opener.open(url+'/api/info',timeout=1) as resp:
            protocol=resp.version
            info=json.load(resp)
        if not isinstance(info,dict) or not isinstance(info.get('defaults'),dict) or 'core' not in info:return
        if info.get('release')!='pvc-ustb-v1':return
        if is_windows_admin() != info.get('windows_admin',False):return
        if protocol>=11 and has_workspace_storage(opener,url,1):return url
    except (OSError,ValueError):pass

def main():
    if os.name=='nt' and sys.argv[1:2] in (['--windows-launcher'],['--windows-admin-child']):
        entry=sys.argv.pop(1)
        if not is_windows_admin():
            if entry=='--windows-admin-child':
                print('当前进程未获得管理员权限，启动已取消。',file=sys.stderr)
                return 1
            return request_admin(__file__,sys.argv[1:])
    configure_process_storage()
    for stream in [sys.stdout,sys.stderr]:
        if hasattr(stream,'reconfigure'):stream.reconfigure(encoding='utf-8')
    if sys.version_info<(3,10):raise SystemExit('Please install Python 3.10 or newer (64-bit).')
    portable_python=ROOT.parent/'runtime'/'python'/'python.exe'
    portable=os.environ.get('PVC_SIMULATOR_OFFLINE')=='1' or Path(sys.executable).resolve()==portable_python.resolve()
    if portable:
        os.environ['PVC_SIMULATOR_OFFLINE']='1'
    else:
        env_python=ROOT/'.venv'/('Scripts/python.exe' if os.name=='nt' else 'bin/python')
        in_env=Path(sys.prefix).resolve()==(ROOT/'.venv').resolve()
        if env_python.is_file() and not in_env:return subprocess.call([str(env_python),str(ROOT/'start.py'),*sys.argv[1:]])
        missing=[x for x in ['numpy','scipy','shapely'] if importlib.util.find_spec(x) is None]
        if missing:
            if not in_env:
                import venv
                print('Creating .venv for simulator dependencies...',flush=True)
                venv.EnvBuilder(with_pip=True).create(ROOT/'.venv')
                subprocess.check_call([str(env_python),'-m','pip','install','-r',str(ROOT/'requirements.txt')])
                return subprocess.call([str(env_python),str(ROOT/'start.py'),*sys.argv[1:]])
            subprocess.check_call([sys.executable,'-m','pip','install','-r',str(ROOT/'requirements.txt')])
    # Both the BAT shortcut and a direct Python launch preserve this origin.
    # Request an explicit free --port to start another simulator instance.
    if '--reuse' in sys.argv:sys.argv.remove('--reuse')
    if not any(arg in ('-h','--help') for arg in sys.argv[1:]):
        port=preferred_port(sys.argv[1:])
        url=running_url(port)
        if url:
            if '--no-browser' not in sys.argv:
                import webbrowser
                webbrowser.open(url+('/editor/' if '--editor-home' in sys.argv else '/index.html'))
            print('SIMULATOR_READY',url,flush=True)
            return 0
        if not any(arg=='--port' or arg.startswith('--port=') for arg in sys.argv[1:]):
            sys.argv.extend(['--port',str(port)])
    from server import main as serve
    serve()
    return 0
if __name__=='__main__':
    try:sys.exit(main())
    except EarlierGateCar as exc:
        report_earlier_service(exc);sys.exit(1)
    except Exception as exc:
        print('Startup failed:',exc,file=sys.stderr)
        if os.environ.get('PVC_SIMULATOR_OFFLINE')=='1':
            print('请完整解压 Windows x64 便携包后重新启动。',file=sys.stderr)
        else:
            print('Manual setup: python -m pip install -r requirements.txt',file=sys.stderr)
        sys.exit(1)
