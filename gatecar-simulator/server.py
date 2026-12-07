"""Loopback-only PVC simulator and track editor with per-tab race state."""
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from pathlib import Path
import argparse,json,re,threading,time,urllib.parse,webbrowser
from simulation import Simulation, DEFAULTS, CAMERA_HFOV_RANGE_DEG, CAMERA_LENS_KEYS
from photo_course import PHOTO_COURSES
from rule_course import RULE_COURSES
from editor_course import EditorMaps
from editor_preview import PreviewExpired, PreviewSessions
from ustb_package import ustb_archive
from workspace_paths import data_root, configure_process_storage
from workspace_documents import documents, brick, structured_export, export_file

ROOT=Path(__file__).resolve().parent;WEB=ROOT/'web'
EDITOR=ROOT.parent/'gatecar-map-editor'
EDITOR_FILES={'index.html','pieces.js','feature-ui.js','workshop.js','workshop.css','project-files.js',
              'free-preview.js','preview-panel.js','preview-scene.js','preview.css'}
RELEASE_ID="pvc-ustb-v1"
USTB_SETTINGS=json.loads((ROOT/"controllers/ustb/reference_preset.json").read_text(encoding="utf8"))
USTB_LENS={k:USTB_SETTINGS[k] for k in CAMERA_LENS_KEYS}
MIB=1024*1024
WORKSPACE_LIMITS={'draft':2*MIB,'brick':8192,'export':96*MIB,'journal':64*MIB,'replays':96*MIB}

def vision_course_catalog(shelf):
    builtin = {**PHOTO_COURSES, 'reference_2026':'参考图复建 · 连续白道',
               'closed':'自由闭环 · 双圆环 / Ω / 十字', **RULE_COURSES}
    return [dict(id=key,name=name,source=source) for source,tracks in
            [('builtin',builtin),('editor',shelf.names())] for key,name in tracks.items()]

class Handler(SimpleHTTPRequestHandler):
    # The viewer requests a small step about 25 times per second.
    protocol_version='HTTP/1.1'
    disable_nagle_algorithm=True
    timeout=30
    def __init__(self,*args,**kwargs):super().__init__(*args,directory=str(WEB),**kwargs)
    def log_message(self,fmt,*args):
        if len(args)>1 and str(args[1]) not in ['200','304']:super().log_message(fmt,*args)
    def end_headers(self):
        if not self.path.startswith('/api/'):
            self.send_header('Cache-Control','no-store')
        super().end_headers()
    def session(self):
        token=self.headers.get('X-Sim-Session') or urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query).get('session',[''])[0]
        if not token:return self.server.default_sim
        if not re.fullmatch(r'[A-Za-z0-9_-]{8,80}',token):raise ValueError('Invalid simulation session')
        sessions=self.server.sessions
        if token not in sessions:
            if len(sessions)>=16:
                expired=min(sessions,key=lambda k:sessions[k][1]);old,_=sessions.pop(expired);old.close()
            sessions[token]=[Simulation(self.server.default_sim.core.fork(),self.server.editor_maps),time.time()]
        sessions[token][1]=time.time();return sessions[token][0]
    def local_editor(self):
        return self.client_address[0] in ('127.0.0.1','::1') and self.headers.get('Host','') in (
            f'127.0.0.1:{self.server.server_port}',f'localhost:{self.server.server_port}',f'[::1]:{self.server.server_port}')
    def editor_origin(self, *, probe=False):
        """Also allow the standalone workshop served on local port 8871 to save a course."""
        origin=self.headers.get('Origin')
        if not origin:return True
        if not re.fullmatch(r'http://(?:127\.0\.0\.1|localhost|\[::1\]):[0-9]{1,5}',origin):return False
        return probe or origin in (f'http://{self.headers.get("Host")}', 'http://127.0.0.1:8871','http://localhost:8871')
    def editor_cors(self):
        origin=self.headers.get('Origin')
        if origin:
            self.send_header('Access-Control-Allow-Origin',origin)
            self.send_header('Vary','Origin')
    def json(self,value,status=200,*,editor_cors=False):
        data=json.dumps(value,ensure_ascii=False,allow_nan=False).encode('utf-8');self.send_response(status)
        if status>=400:
            self.close_connection=True
            self.send_header('Connection','close')
        self.send_header('Content-Type','application/json; charset=utf-8');self.send_header('Cache-Control','no-store')
        if editor_cors:self.editor_cors()
        self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
    def do_OPTIONS(self):
        if self.path not in ('/api/editor/course','/api/editor/preview') or not self.local_editor() or not self.editor_origin():
            return self.json(dict(error='不接受外部来源请求'),403)
        self.send_response(204);self.editor_cors()
        self.send_header('Access-Control-Allow-Methods','POST');self.send_header('Access-Control-Allow-Headers','Content-Type')
        self.send_header('Content-Length','0');self.end_headers()
    def do_GET(self):
        try:
            path=urllib.parse.urlsplit(self.path).path
            if not self.local_editor():return self.json(dict(error='仅接受本机地址'),403)
            if path=='/' and not self.server.editor_home:
                self.send_response(302);self.send_header('Location','/simulator.html?mode=vision&preset=ustb-reference&view=top');self.send_header('Content-Length','0');self.end_headers();return
            if path=='/api/workspace/status':
                if not self.local_editor():return self.json(dict(error='项目存储仅供本机使用'),403)
                return self.json(dict(version=1,root=str(self.server.workspace_root),exports=str(self.server.workspace_root/'exports')))
            if path=='/editor' or (path=='/' and self.server.editor_home):
                self.send_response(302);self.send_header('Location','/editor/');self.send_header('Content-Length','0');self.end_headers();return
            if path.startswith('/editor/'):
                name=path.removeprefix('/editor/') or 'index.html'
                if name not in EDITOR_FILES or not (EDITOR/name).is_file():return self.send_error(404)
                body=(EDITOR/name).read_bytes();self.send_response(200)
                self.send_header('Content-Type',self.guess_type(name)+'; charset=utf-8')
                self.send_header('Content-Length',str(len(body)))
                self.end_headers();self.wfile.write(body);return
            if path=='/api/editor/status':
                if not self.local_editor() or not self.editor_origin(probe=True):return self.json(dict(error='仅限本机编辑器'),403)
                return self.json(dict(available=(EDITOR/'index.html').is_file(),editor='/editor/',free_preview=True,course_library=True,release=RELEASE_ID),editor_cors=True)
            if path=='/api/editor/courses':
                if not self.local_editor() or not self.editor_origin():return self.json(dict(error='仅限本机编辑器'),403)
                with self.server.lock:catalog=vision_course_catalog(self.server.editor_maps)
                return self.json(dict(courses=catalog),editor_cors=True)
            if not path.startswith('/api/'):return super().do_GET()
            with self.server.lock:
                sim=self.session()
                if path=='/api/state':return self.json(sim.snapshot())
                if path=='/api/info':
                    defaults={**DEFAULTS,**USTB_SETTINGS,'controller':'user_code'}
                    return self.json(dict(release=RELEASE_ID,defaults=defaults,core=sim.core.manifest,dt_ms=5,
                        live_camera=True,paused_camera_preview=True,camera_hfov_range_deg=CAMERA_HFOV_RANGE_DEG,
                        ustb_reference=True,ustb_lens=USTB_LENS,replay_frames=True,
                        brick_placement=True,photo_courses=list(PHOTO_COURSES),workspace_storage=1,
                        rule_courses=RULE_COURSES,editor_course_delete=True,editor_courses=self.server.editor_maps.names(),
                        model=json.loads((WEB/'assets/model_manifest.json').read_text(encoding='utf8'))))
                if path=='/api/course':return self.json(sim.course.payload())
                if path=='/api/log.csv':
                    data=('\ufeff'+sim.csv()).encode('utf-8');self.send_response(200);self.send_header('Content-Type','text/csv; charset=utf-8')
                    self.send_header('Content-Disposition','attachment; filename="simulation_log.csv"');self.send_header('Content-Length',str(len(data)))
                    self.end_headers();self.wfile.write(data);return
            return self.json(dict(error='Unknown endpoint'),404)
        except (ValueError,TypeError) as e:return self.json(dict(error=str(e)),400)
        except Exception as e:return self.json(dict(error=str(e)),500)
    def project_request(self, action):
        host=self.headers.get('Host','')
        if (not self.local_editor() or self.headers.get('Origin') not in (None,'http://'+host)
                or self.headers.get('Sec-Fetch-Site')=='cross-site'):
            return self.json(dict(error='只接受同一地址的本机项目存储请求'),403)
        if action not in WORKSPACE_LIMITS:return self.json(dict(error='未知的项目存储接口'),404)
        if self.headers.get_content_type()!='application/json':return self.json(dict(error='需要 JSON'),415)
        n=int(self.headers.get('Content-Length','0'))
        if not 0<n<=WORKSPACE_LIMITS[action]:return self.json(dict(error='保存内容为空或超过容量限制'),413)
        payload=json.loads(self.rfile.read(n))
        if not isinstance(payload,dict):raise ValueError('需要 JSON 对象')
        root=self.server.workspace_root
        scope=host.replace('[::1]','ipv6-localhost').replace(':','-')
        if action=='draft':result=documents(root,scope,payload)
        elif action=='brick':result=brick(root,scope,payload)
        elif action=='journal':
            from project_journal import dispatch
            result=dispatch(root,scope,payload)
        elif action=='replays':
            from project_replays import dispatch
            result=dispatch(root,scope,payload)
        else:
            kind=payload.get('kind')
            if kind=='csv':
                with self.server.lock:csv=self.session().csv()
                result=export_file(root,'simulation_log','.csv',('﻿'+csv).encode('utf-8'))
            else:result=structured_export(root,payload)
        return self.json(result)
    def do_POST(self):
        try:
            if not self.local_editor():return self.json(dict(error='仅接受本机地址'),403)
            if self.headers.get('Transfer-Encoding') or len(self.headers.get_all('Content-Length',[]))>1:
                return self.json(dict(error='请求需要明确的内容长度'),400)
            if self.path.startswith('/api/workspace/'):
                return self.project_request(self.path.removeprefix('/api/workspace/'))
            if self.path=='/api/editor/course/delete':
                host=self.headers.get('Host','')
                if (not self.local_editor() or self.headers.get('Origin') not in (None,'http://'+host)
                        or self.headers.get('Sec-Fetch-Site')=='cross-site'):
                    return self.json(dict(error='只接受同一地址的本机删除请求'),403)
                if self.headers.get_content_type()!='application/json':return self.json(dict(error='删除赛道需要 JSON'),415)
                size=int(self.headers.get('Content-Length','0'))
                if not 0<size<=1024:return self.json(dict(error='无效的删除请求大小'),413)
                packet=json.loads(self.rfile.read(size))
                if not isinstance(packet,dict):raise ValueError('需要指定要删除的赛道')
                with self.server.lock:removed=self.server.editor_maps.remove(packet.get('course'))
                return self.json(dict(removed=removed))
            if self.path in ('/api/editor/course','/api/editor/preview'):
                if not self.local_editor() or not self.editor_origin():return self.json(dict(error='只接受本机编辑器请求'),403)
                if self.headers.get_content_type()!='application/json':return self.json(dict(error='编辑器请求需要 JSON'),415)
                n=int(self.headers.get('Content-Length','0'))
                if not 0<n<=600_000:return self.json(dict(error='试跑数据超过限制或为空'),413,editor_cors=True)
                try:
                    data=json.loads(self.rfile.read(n))
                    if self.path=='/api/editor/preview':
                        return self.json(self.server.previews.request(data),editor_cors=True)
                    with self.server.lock:key,name=self.server.editor_maps.save(data)
                except PreviewExpired as e:return self.json(dict(error=str(e)),409,editor_cors=True)
                except (ValueError,TypeError,OverflowError) as e:return self.json(dict(error=str(e)),400,editor_cors=True)
                return self.json(dict(course=key,name=name,url='/simulator.html?mode=vision&preset=ustb-reference&course='+key+'&view=top'),editor_cors=True)
            origin=self.headers.get('Origin');host=self.headers.get('Host','')
            if origin and origin not in [f'http://127.0.0.1:{self.server.server_port}',f'http://localhost:{self.server.server_port}',f'http://{host}']:
                return self.json(dict(error='不接受外部来源请求'),403)
            if self.headers.get('Sec-Fetch-Site')=='cross-site':return self.json(dict(error='不接受跨站请求'),403)
            size=int(self.headers.get('Content-Length','0'))
            if size<0 or size>3_000_000:return self.json(dict(error='请求超过3 MB'),413)
            data=json.loads(self.rfile.read(size) or b'{}')
            with self.server.lock:
                sim=self.session()
                if self.path=='/api/reset':
                    if not isinstance(data,dict) or data.get('mode','vision')!='vision' or data.get('controller','user_code') not in ('manual','user_code'):
                        raise ValueError('此版本只提供北科大视觉循迹和手动试车')
                    settings={**USTB_SETTINGS,**data,'mode':'vision','controller':data.get('controller','user_code')}
                    if settings['controller']=='user_code' and sim.user_controller is None:
                        return self.json(sim.import_controller('ustb-reference.zip',ustb_archive(),settings,preset='ustb-reference'))
                    return self.json(sim.reset(settings))
                if self.path=='/api/presets/ustb-reference':
                    settings=USTB_SETTINGS.copy()
                    if 'course' in data:settings['course']=data['course']
                    if settings['course']=='photo_weave':
                        settings.update({k:data[k] for k in ('brick_obstacles','brick_pick') if k in data})
                    return self.json(sim.import_controller('ustb-reference.zip',ustb_archive(),settings,preset='ustb-reference'))
                if self.path=='/api/camera':return self.json(sim.adjust_camera(data))
                if self.path=='/api/step':
                    cursor=int(data['trace_from']) if 'trace_from' in data else None
                    return self.json(sim.step(data.get('ticks',10),cursor,poses=data.get('poses') is True,
                                              camera_frames=data.get('camera_frames') is True,
                                              replay_frames=data.get('replay_frames') is True))
                if self.path=='/api/run':
                    remaining=max(1,min(36000,int(data.get('ticks',18000))))
                    while remaining>0 and sim.status in ['ready','running']:
                        n=min(remaining,200);sim.step(n);remaining-=n
                    return self.json(dict(state=sim.snapshot(),samples=sim.history[-4800::4]))
                if self.path=='/api/kill':sim.cfg['kill_s']=sim.time;return self.json(sim.step(1))
            return self.json(dict(error='Unknown endpoint'),404)
        except (ValueError,TypeError,RuntimeError) as e:return self.json(dict(error=str(e)),400)
        except Exception as e:return self.json(dict(error=str(e)),500)

class SimulatorServer(ThreadingHTTPServer):
    daemon_threads=True
    # On Windows SO_REUSEADDR may let two simulator versions bind the same port.
    allow_reuse_address=False
    def __init__(self,address,editor_maps=None,*,editor_home=False,workspace_root=None):
        if address[0] not in ('127.0.0.1','localhost'):raise ValueError('仿真服务仅允许绑定本机地址')
        self.sessions={};self.lock=threading.RLock();self.default_sim=None
        self.workspace_root=Path(workspace_root).resolve() if workspace_root is not None else data_root()
        self.editor_maps=editor_maps if editor_maps is not None else (EditorMaps(self.workspace_root/'editor-maps') if workspace_root is not None else EditorMaps())
        self.previews=PreviewSessions(ustb_archive,USTB_SETTINGS,self.editor_maps)
        self.editor_home=editor_home
        # HTTPServer closes the socket inside __init__ if the port is already
        # occupied. Preserve that OSError so main() can try the next port.
        super().__init__(address,Handler)
        try:self.default_sim=Simulation(editor_maps=self.editor_maps)
        except Exception:
            self.server_close()
            raise
    def server_close(self):
        self.previews.close()
        for sim,_ in self.sessions.values():sim.close()
        self.sessions.clear()
        if self.default_sim is not None:self.default_sim.close()
        super().server_close()

def main():
    configure_process_storage()
    parser=argparse.ArgumentParser();parser.add_argument('--port',type=int,default=8870);parser.add_argument('--no-browser',action='store_true')
    parser.add_argument('--editor-home',action='store_true',help='打开赛道拼装台')
    args=parser.parse_args();server=None
    for port in range(args.port,args.port+10):
        try:server=SimulatorServer(('127.0.0.1',port));break
        except OSError:continue
    if server is None:raise RuntimeError('本地端口被占用，请用--port指定其他端口')
    url=f'http://127.0.0.1:{server.server_port}';build=ROOT/'build';build.mkdir(exist_ok=True)
    (build/'server_status.json').write_text(json.dumps(dict(url=url,port=server.server_port,started=time.time()),indent=2),encoding='utf-8')
    print('SIMULATOR_READY',url,flush=True)
    if not args.no_browser:threading.Timer(1,lambda:webbrowser.open(url+('/editor/' if args.editor_home else '/'))).start()
    try:server.serve_forever()
    except KeyboardInterrupt:pass
    finally:server.server_close()
if __name__=='__main__':main()
