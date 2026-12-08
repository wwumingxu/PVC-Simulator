"""Fixed-step PVC track simulator with an 80 × 60 vehicle camera."""
import math,json,csv,io,collections,base64
from time import perf_counter_ns
import numpy as np
from native_core import NativeCore
from course import Course
from editor_course import EditorCourse, EditorMaps, editor_id
from photo_course import PHOTO_COURSES, RingVisits, surface
from rule_course import RULE_COURSES, ROAD_WIDTH, RuleCourse
from route_audit import OrderedRoute
from terrain_camera import Terrain
from ground_contact import GroundContact

DT=.005
CAMERA_LENS_KEYS=('camera_h','camera_pitch_deg','camera_hfov_deg')
CAMERA_HFOV_RANGE_DEG=(40,150)
DEFAULTS=dict(start_x=1.3,start_y=0.,start_yaw_deg=0.,speed_scale=2.4/.85,wheelbase=.2,track_width=.145,course='reference_2026',gate_mode='none',field_mode='nearest',start_mode='lap',laps=1,
    vehicle_mass_kg=.9,ground_mu=.5,rolling_crr=.015,
    servo_units_per_degree=3.,servo_time_ms=65,motor_time_ms=140,motor_max_speed=5.,counts_per_m=10000,
    gate_x=3.8,gate_y=0.,gate_width=.60,gate_height=.5,gap_length=0.,road_width=.45,curve=0.,
    frequency_khz=150.,gate_ampere_turns=20.,coil_turns=100,coil_area_mm2=20.,receiver_gain=8.,
    coil_forward=.379,coil_spacing=.03,coil_height=.109,coil_yaw_deg=45.,adc_zero=15.,noise_adc=2.,gain_mismatch=0.,
    mag_min_sum=40.,mag_sign=1,gate_timeout_ms=4000.,sensor_delay_ms=20.,camera_delay_ms=0.,
    camera_dropout_s=-1.,field_off_s=-1.,kill_s=-1.,seed=7,controller='manual',manual_speed=0.,manual_steer_deg=0.,
    camera_h=.30,camera_pitch_deg=45.,camera_hfov_deg=75.,vision_lookahead=.32,vision_elements=True,calibration='analytic',calibration_data=[],mode='vision')
LIMITS=dict(start_x=(-.5,2.5),start_y=(-.4,.4),start_yaw_deg=(-25,25),speed_scale=(.2,3.5),wheelbase=(.1,.4),track_width=(.08,.3),laps=(1,3),
 vehicle_mass_kg=(.05,25.),ground_mu=(0.,2.),rolling_crr=(0.,.2),
 servo_units_per_degree=(.5,20),servo_time_ms=(0,500),motor_time_ms=(20,1000),motor_max_speed=(.5,8),counts_per_m=(1000,100000),
 gate_x=(-1,20),gate_y=(-10,20),gate_width=(.35,1.2),gate_height=(.3,1.),gap_length=(.4,2.4),road_width=(.25,.8),curve=(0,.16),
 frequency_khz=(10,500),gate_ampere_turns=(0,200),coil_turns=(1,1000),coil_area_mm2=(1,200),receiver_gain=(1,500),
 coil_forward=(.1,.6),coil_spacing=(.01,.2),coil_height=(.02,.4),coil_yaw_deg=(10,80),adc_zero=(0,500),noise_adc=(0,300),gain_mismatch=(-.8,.8),
 mag_min_sum=(1,3000),mag_sign=(-1,1),gate_timeout_ms=(100,10000),sensor_delay_ms=(0,500),camera_delay_ms=(0,500),
 camera_dropout_s=(-1,60),field_off_s=(-1,60),kill_s=(-1,60),seed=(0,999999),manual_speed=(-2,3),manual_steer_deg=(-35,35),
 camera_h=(.1,.5),camera_pitch_deg=(10,65),camera_hfov_deg=CAMERA_HFOV_RANGE_DEG,vision_lookahead=(.15,.8))
GATES=['循迹','入口准备','电磁引导','白道重捕获','离门确认','故障']
FAULTS=['无','未就绪','相机超时','白道丢失','磁信号失效','门区限时/限距','紧急停止','用户代码错误']

def validate(updates):
    cfg=dict(DEFAULTS,brick_obstacles=True,brick_pick=None)
    visual=(updates or {}).get('mode',cfg['mode'])=='vision'
    for k,v in (updates or {}).items():
        if k not in cfg:raise ValueError('未知参数：'+str(k))
        if k in LIMITS:
            if isinstance(v,bool) or not isinstance(v,(int,float)) or not math.isfinite(v):raise ValueError('参数必须为有限数值：'+k)
            lo,hi=LIMITS[k]
            if visual and k=='gap_length' and v==0:lo=0
            if not lo<=v<=hi:raise ValueError(f'{k} 必须在 {lo}..{hi}')
        cfg[k]=v
    if not isinstance(cfg['vision_elements'],bool):raise ValueError('视觉元素处理必须是布尔值')
    if not isinstance(cfg['brick_obstacles'],bool):raise ValueError('红砖路障开关必须是布尔值')
    if cfg['course']!='photo_weave':
        cfg.pop('brick_obstacles');cfg.pop('brick_pick')
    elif cfg['brick_pick'] is not None and not (isinstance(cfg['brick_pick'],list) and len(cfg['brick_pick'])==2 and
            all(type(x) in (int,float) and abs(x)<=20 for x in cfg['brick_pick'])):
        raise ValueError('砖位须为地图内的两个有限坐标')
    if cfg['mag_sign'] not in [-1,1]:raise ValueError('mag_sign只能为-1或1')
    if not visual:raise ValueError('当前仿真支持纯视觉模式')
    controllers=['user_code','manual']
    if cfg['controller'] not in controllers:raise ValueError('当前模式不支持此控制器')
    if visual:
        if cfg['course']=='gate_only':raise ValueError('纯视觉模式需要闭环赛道')
        cfg.update(gate_mode='none',start_mode='lap',gap_length=0.,calibration='analytic',calibration_data=[])
    if cfg['course'] in PHOTO_COURSES:
        if not visual:raise ValueError('照片复建赛道只用于纯视觉模式')
        cfg['road_width']=surface(cfg['course'])[2]['assumed_width_m']
    if cfg['course'] in RULE_COURSES:
        if not visual:raise ValueError('规则验证赛道只用于纯视觉模式')
        cfg['road_width']=ROAD_WIDTH
    if editor_id(cfg['course']):
        if not visual:raise ValueError('拼装赛道只用于纯视觉模式')
        cfg['road_width']=ROAD_WIDTH
    elif cfg['course'] not in ['room','reference_2026','closed',*PHOTO_COURSES,*RULE_COURSES]:raise ValueError('无效赛道')
    if cfg['gate_mode'] not in ['all','none','straight','left_ring','right_ring','omega','s_bend','hairpin','original','cross','diagonal','ramp','obstacle']:raise ValueError('无效门位')
    if cfg['field_mode'] not in ['nearest','all']:raise ValueError('无效激励模式')
    if cfg['start_mode'] not in ['lap','gate']:raise ValueError('无效起跑位置')
    if cfg['calibration'] not in ['analytic','measured']:raise ValueError('无效标定模式')
    rows=cfg['calibration_data']
    if not isinstance(rows,list) or len(rows)>5000:raise ValueError('标定数据数量不正确')
    for row in rows:
        if not isinstance(row,dict) or any(k not in row for k in ['bx_uT','by_uT','bz_uT','adc_l','adc_r']):raise ValueError('标定列需为bx_uT,by_uT,bz_uT,adc_l,adc_r')
        if any(not isinstance(v,(int,float)) or not math.isfinite(v) for v in row.values()):raise ValueError('标定数据必须是有限数值')
    if cfg['calibration']=='measured' and len(rows)<5:raise ValueError('实测标定至少需要5行数据')
    return cfg

def controller_input(c, i, image, now):
    """Common sensor ABI before optional exposure calibration and IMU fields."""
    return dict(dt_s=DT,time_s=now,wheelbase_m=c['wheelbase'],track_width_m=c['track_width'],
        counts_per_m=c['counts_per_m'],motor_max_speed_m_s=c['motor_max_speed'],speed_scale=c['speed_scale'],
        adc_zero=c['adc_zero'],mag_min_sum=c['mag_min_sum'],adc_l=int(i['adc_l']),adc_r=int(i['adc_r']),
        wheel_l=int(round(i['wheel_l'])),wheel_r=int(round(i['wheel_r'])),gyro_z_deg_s=float(i['gyro_z']),
        visual_error_deg=float(i['visual_error']),frame_new=int(i['frame_new']),line_valid=int(i['line_valid']),
        gap_hint=int(i['gap_hint']),arm=int(i['arm']),kill=int(i['kill']),camera_gray=image)


class TrackCamera:
    """The same calibrated exposure model for a race and a stationary editor viewpoint."""
    def camera_geometry(self):
        c=self.cfg;w,h=self.camera_width,self.camera_height
        # Full horizontal field: symmetric about the unchanged optical axis.
        # Square pixels use the same focal length on both axes.
        self.lens=tuple(c[k] for k in CAMERA_LENS_KEYS);height,pitch_deg,hfov_deg=self.lens
        f=w/(2*math.tan(math.radians(hfov_deg)/2));pitch=math.radians(pitch_deg)
        cols,rows=np.meshgrid(np.arange(w)+.5,np.arange(h)+.5);u=(cols-w/2)/f;v=(rows-h/2)/f
        dx=math.cos(pitch)-v*math.sin(pitch);dy=-u;dz=-math.sin(pitch)-v*math.cos(pitch)
        self.camera_rays=(dx,dy,dz)
        scale=np.divide(-height,dz,out=np.full_like(dz,np.nan),where=dz<-.01)
        self.camera_ground=np.stack([dx*scale+.145,dy*scale],axis=2)
        distances=self.camera_ground[:,w//2,0]
        self.camera_rows=[int(np.nanargmin(np.abs(distances-(c['vision_lookahead']+offset)))) for offset in (0,.38)]

    @staticmethod
    def pack_camera(mask):
        return base64.b64encode(np.packbits(mask>128).tobytes()).decode('ascii') if mask is not None else None
    def camera_payload(self,mask):
        return dict(camera_width=self.camera_width,camera_height=self.camera_height,camera_bits=self.pack_camera(mask))

    def render_camera(self,pose=None):
        x,y,yaw=(self.x,self.y,self.yaw) if pose is None else pose
        c=self.cfg;p=self.camera_ground;cs=math.cos(yaw);sn=math.sin(yaw)
        surface_z = None
        if self.terrain.rounded:
            gx,gy,surface_z,ox,oy,oz=self.terrain.project_rounded(x,y,cs,sn,c['wheelbase'],c['camera_h'],self.camera_rays)
        elif self.terrain.ramps:
            gx,gy,ox,oy,oz=self.terrain.project(x,y,cs,sn,c['wheelbase'],c['camera_h'],self.camera_rays,p)
        else:
            gx=x+p[:,:,0]*cs-p[:,:,1]*sn;gy=y+p[:,:,0]*sn+p[:,:,1]*cs
            ox,oy,oz=x+.145*cs,y+.145*sn,c['camera_h']
        visible=self.course.is_road(np.stack([gx,gy],axis=2),c['road_width'],c['gap_length'])
        if self.terrain.zebras:
            self.terrain.paint_zebras(visible,gx,gy)
        for brick in self.bricks:
            brick.obscure(visible,gx,gy,ox,oy,oz,surface_z)
        mask=np.where(visible,240,24).astype(np.uint8)
        # Estimate visual pursuit from the row of the synthetic mask nearest lookahead.
        idx,far=self.camera_rows
        good=np.where(mask[idx]>128)[0]
        valid=len(good)>4
        if valid:
            local_y=float(np.mean(p[idx,good,1]));look=float(np.mean(p[idx,good,0]));error=math.degrees(math.atan2(local_y,max(.05,look)))
        else:error=0.
        gap_hint=c['mode']=='gate' and bool(np.sum(mask[far]>128)<5 and np.sum(mask[idx]>128)>5)
        return mask,dict(error=max(-30,min(30,error)),line=bool(valid),gap=gap_hint)


class Simulation(TrackCamera):
    def __init__(self,core=None,editor_maps=None):
        self.editor_maps=editor_maps if editor_maps is not None else EditorMaps()
        self.core=core or NativeCore();self.user_controller=None;self._selected_preset=None
        self.controller_error='';self.reset()
    def reset(self,updates=None):
        candidate=validate(updates)
        if candidate['controller']=='user_code' and self.user_controller is None:raise ValueError('先导入用户控制代码，再选择用户代码模式')
        # Only the server's preset loader assigns this identity. An uploaded ZIP,
        # filename, digest or copied manifest cannot opt in to a different sensor ABI.
        preset=self._selected_preset if candidate['controller']=='user_code' else None
        scored_vision=preset=='ustb-reference'
        chosen=None
        if candidate['course']=='photo_weave':
            twins=not scored_vision or candidate['vision_elements']
            chosen=Course('photo_weave',brick_obstacles=candidate['brick_obstacles'],
                         brick_pick=candidate['brick_pick'],figure8=twins,driver_left_first=scored_vision)
        elif candidate['course']=='photo_whiteway' and scored_vision:
            chosen=Course('photo_whiteway',figure8=candidate['vision_elements'],driver_left_first=True)
        elif candidate['course'] in RULE_COURSES:chosen=RuleCourse(candidate['course'])
        elif editor_id(candidate['course']):
            # A running tab owns its geometry even after its old trial leaves the on-disk shelf.
            key=candidate['course'];current=getattr(self,'course',None)
            chosen=current if getattr(current,'kind',None)==key else EditorCourse(key,self.editor_maps.load(key))
        self.cfg=candidate;c=self.cfg
        self.camera_width,self.camera_height=80,60
        self.rng=np.random.default_rng(int(c['seed']));self.tick=0;self.controller_error=''
        self.contact=GroundContact(c)
        self.x=c['start_x'];self.y=c['start_y'];self.yaw=math.radians(c['start_yaw_deg']);self.vl=0.;self.vr=0.;self.steer=0.;self.yawrate=0.
        self.output={k:0 for k in ['steer','left_pwm','right_pwm','fan_command','target_l','target_r','mag_error','mag_valid','enabled','element','gate','fault','finish_count','finished']}
        self.output['steer']=2975;self.status='ready';self.events=[];self.history=[];self.trace=[];self.has_guided=False;self.passed_gate=False;self.clear_seen=False
        self.adc_queue=collections.deque();self.camera_queue=collections.deque()
        self.current_frame=dict(error=0,line=True,gap=False,mask=[],
                                camera_width=self.camera_width,camera_height=self.camera_height)
        self.vision_debug=None;self.analyzed_camera=None
        self.camera_capture_t=0.;self.analyzed_capture_t=None
        if c['course']=='room':
            from room_course import RoomCourse
            self.course=RoomCourse(c['gate_mode'],c['gate_width'],c['gap_length'],visual_only=c['mode']=='vision')
        else:self.course=chosen or Course(c['course'],c['gate_x'])
        self.bricks=getattr(self.course,'bricks',())
        self.ring_visits=None
        if c['course'] in PHOTO_COURSES or c['course'] in RULE_COURSES or (scored_vision and c['course']=='reference_2026'):
            self.ring_visits=RingVisits(self.course,int(c['laps']))
        if c['mode']=='vision':
            self.course.gates=[]
            self.course.features=[f for f in self.course.features if f['kind']!='obstacle']
            self.course.markers=[m for m in self.course.markers if '门' not in m['name']]
        self.terrain=Terrain(self.course.features)
        if self.course.start is not None:
            sx,sy,heading=self.course.start;self.x=float(sx-c['start_y']*math.sin(heading));self.y=float(sy+c['start_y']*math.cos(heading));self.yaw=heading+math.radians(c['start_yaw_deg'])
        self.gates=getattr(self.course,'gates',[dict(self.course.gate,id='single',name='电磁门')])
        self.local_end_progress=None
        if c['course']=='room' and c['start_mode']=='gate' and self.gates:
            g=self.gates[0];begin=max(0,g['progress']-1.0);position,heading=self.course.pose(begin)
            self.x=float(position[0]-c['start_y']*math.sin(heading));self.y=float(position[1]+c['start_y']*math.cos(heading));self.yaw=heading+math.radians(c['start_yaw_deg'])
            self.local_end_progress=g['progress']+1.0
        self.fields=[RectangularGate(*g['centre'],c['gate_width'],c['gate_height'],c['gate_ampere_turns'],heading=g['heading']) for g in self.gates]
        self.field=self.fields[0] if self.fields else None
        self.progress,self.road_distance,self.route_index=self.course.locate_start([self.x,self.y]);self.start_progress=self.progress;self.element_label='直道';self.element_code=0
        self.route_audit=OrderedRoute(self.course,self.start_progress,int(c['laps']),c['road_width'],self.x,self.y) if scored_vision and c['vision_elements'] else None
        self.route_departure_t=None
        self.core.reset(c)
        if c['controller']=='user_code':self.user_controller.reset(c)
        self.camera_mask=None;self.previous_gate=0;self.reference_gate=0;self.field_sample=np.zeros(3);self.last_adc=[0,0]
        self.gate_passes=[];self.active_gate_index=0;self.minimum_gate_clearance=1.;self.max_speed_seen=0.
        self.calibration_fit=None
        if c['calibration']=='measured':
            rows=c['calibration_data'];a=np.array([[r['bx_uT'],r['by_uT'],r['bz_uT'],1] for r in rows]);b=np.array([[r['adc_l'],r['adc_r']] for r in rows]);self.calibration_fit=np.linalg.lstsq(a,b,rcond=None)[0]
        self.camera_geometry()
        self.camera_capture_lens=self.lens
        self.camera_mask=self.render_camera()[0]
        return self.snapshot()
    @property
    def time(self):return self.tick*DT
    def road_y(self,x):
        x=np.asarray(x);return self.cfg['curve']*np.sin(np.maximum(x-5.0,0)*1.8)
    def adjust_camera(self,settings):
        keys=set(CAMERA_LENS_KEYS)
        if not isinstance(settings,dict) or not settings.keys()&keys or not settings.keys()<=keys|{'preview_pose'}:
            raise ValueError('只接受相机高度、俯角和水平视场角，可附带预览车位')
        pose=None
        if 'preview_pose' in settings:
            values=settings['preview_pose']
            error='预览车位必须为三个有限数值 [x 米, y 米, 航向角度]'
            if not isinstance(values,(list,tuple)) or len(values)!=3 or any(type(v) not in (int,float) for v in values):
                raise ValueError(error)
            try:x,y,yaw=map(float,values)
            except OverflowError:raise ValueError(error) from None
            if not all(math.isfinite(v) for v in (x,y,yaw)):raise ValueError(error)
            pose=(x,y,math.radians(yaw))
        lens={k:settings[k] for k in settings.keys()&keys}
        cfg=validate(dict(self.cfg,**lens))
        self.cfg.update({k:cfg[k] for k in lens})
        self.camera_geometry()
        # Playback may be paused behind the engine. Render from its screen pose
        # without touching the actual vehicle or delivering an extra sensor frame.
        preview=(self.render_camera() if pose is None else self.render_camera(pose))[0]
        return dict(settings={k:self.cfg[k] for k in keys},camera_lens=self.lens,**self.camera_payload(preview))
    def displayed_camera(self):
        # When overlays exist they belong to the delivered frame, which may lag
        # behind the latest sensor capture by the configured camera delay.
        return self.analyzed_camera if self.analyzed_camera is not None else self.camera_mask
    def displayed_exposure_t(self):
        return self.analyzed_capture_t if self.analyzed_camera is not None else self.camera_capture_t
    def displayed_lens(self):
        # A delayed image keeps the lens used at its exposure, including when
        # the mount was adjusted while the image was still in the camera queue.
        return self.current_frame['calibration'][:3] if self.analyzed_camera is not None else self.camera_capture_lens
    def capture_camera(self):
        mask,frame=self.render_camera()
        self.camera_mask=mask;self.camera_capture_t=frame['capture_t']=round(self.time,4);self.camera_capture_lens=self.lens
        # Retain the exact exposure with its lens, including when delivery is delayed.
        python_controller=self.user_controller is not None and self.user_controller.kind=='python'
        frame['mask']=mask.reshape(-1).tolist() if python_controller else mask.tobytes()
        frame['camera_width']=self.camera_width;frame['camera_height']=self.camera_height
        frame['calibration']=(*self.lens,self.cfg['road_width'])
        self.camera_queue.append((self.time+self.cfg['camera_delay_ms']/1000,frame))
    def sensor_adc(self):
        c=self.cfg;cs=math.cos(self.yaw);sn=math.sin(self.yaw);forward=c['coil_forward']
        readings=[];fields=[]
        for side in [1,-1]:
            lateral=side*c['coil_spacing']/2;p=np.array([self.x+cs*forward-sn*lateral,self.y+sn*forward+cs*lateral,c['coil_height']])
            if not self.fields:b=np.zeros(3)
            elif c['field_mode']=='all':b=sum((f.sample(p) for f in self.fields),start=np.zeros(3))
            else:b=self.fields[self.active_gate_index].sample(p)
            if c['field_off_s']>=0 and self.time>=c['field_off_s']:b=b*0
            fields.append(b)
            a=self.yaw+side*math.radians(c['coil_yaw_deg']);axis=np.array([math.cos(a),math.sin(a),0])
            voltage=2*math.pi*c['frequency_khz']*1000*c['coil_turns']*c['coil_area_mm2']*1e-6*abs(float(b@axis))*c['receiver_gain']
            adc=voltage/3.3*4095*(1+side*c['gain_mismatch'])+c['adc_zero']
            readings.append(adc)
        self.field_sample=np.mean(fields,axis=0)
        if self.calibration_fit is not None:
            # Fitted measured envelope mapping is local linear, valid only near sampled field range.
            readings=np.append(self.field_sample*1e6,1)@self.calibration_fit
        readings=np.clip(np.asarray(readings)+self.rng.normal(0,c['noise_adc'],2),0,4095).round().astype(int)
        self.adc_queue.append((self.time+c['sensor_delay_ms']/1000,readings.tolist()))
        while self.adc_queue and self.adc_queue[0][0]<=self.time+1e-8:self.last_adc=self.adc_queue.popleft()[1]
        return self.last_adc
    def update_active_gate(self):
        if not self.gates:return
        if self.cfg['course']=='room':
            # Route progress is scene truth used for scheduling excitation only.
            diffs=np.array([g['progress']-self.progress%self.course.length for g in self.gates])
            diffs=np.where(diffs<-.7,diffs+self.course.length,diffs)
            self.active_gate_index=int(np.argmin(abs(diffs)))
        else:self.active_gate_index=0
        self.field=self.fields[self.active_gate_index]
    def step(self,n=10,trace_from=None,*,poses=False,camera_frames=False,replay_frames=False,timings=False):
        if timings:
            started=perf_counter_ns()
        controller_durations=[] if timings else None
        n=max(1,min(200,int(n)));samples=[]
        frames=[] if camera_frames or replay_frames else None
        for _ in range(n):
            if self.status in ['passed','incomplete','collision','off_track','stopped','timeout']:break
            c=self.cfg;self.status='running';new_frame=False
            if self.tick%4==0 and not(c['camera_dropout_s']>=0 and self.time>=c['camera_dropout_s']):self.capture_camera()
            while self.camera_queue and self.camera_queue[0][0]<=self.time+1e-8:
                self.current_frame=self.camera_queue.popleft()[1];new_frame=True
            if c['mode']=='gate':
                self.update_active_gate();self.sensor_adc()
            adc=self.last_adc;frame=self.current_frame
            # User projects receive calibrated encoder counts without legacy speed remapping.
            cp=c['counts_per_m'] if c['mode']=='vision' or c['controller']=='user_code' else c['counts_per_m']/c['speed_scale']
            i=dict(adc_l=adc[0],adc_r=adc[1],wheel_l=self.vl*DT*cp,wheel_r=self.vr*DT*cp,gyro_z=-math.degrees(self.yawrate),
                visual_error=frame['error'],visual_element=self.element_code,frame_new=int(new_frame),line_valid=int(frame['line']),gap_hint=int(frame['gap']),arm=int(self.tick==0),
                kill=int(c['kill_s']>=0 and self.time>=c['kill_s']),finish_mark=0)
            o=self.user_step(i,controller_durations) if c['controller']=='user_code' else self.manual_step(i)
            self.output=o
            if o['gate']!=self.previous_gate:
                self.events.append(dict(t=round(self.time,3),event=GATES[o['gate']],fault=FAULTS[o['fault']]));self.previous_gate=o['gate']
            if o['gate']==2:self.has_guided=True
            if self.has_guided and o['gate']==4:self.clear_seen=True
            if o['fault']:self.status='stopped';self.events.append(dict(t=round(self.time,3),event='故障锁存',fault=FAULTS[o['fault']]))
            desired=math.radians(max(-35,min(35,(o['steer']-2975)/c['servo_units_per_degree'])))
            alpha=1 if c['servo_time_ms']==0 else min(1,DT/(c['servo_time_ms']/1000))
            self.steer+=(desired-self.steer)*alpha
            motor_scale=c['motor_max_speed']/10000
            pitch = self.terrain.chassis(self.x,self.y,math.cos(self.yaw),math.sin(self.yaw),c['wheelbase'])[1] if self.terrain.rounded else 0.
            self.vl,self.vr,v_mid,self.yawrate=self.contact.step(self.vl,self.vr,
                o['left_pwm']*motor_scale,o['right_pwm']*motor_scale,self.steer,o['enabled'],DT,pitch)
            heading_mid=self.yaw+self.yawrate*DT/2
            v_mid *= math.cos(pitch)
            self.x+=v_mid*math.cos(heading_mid)*DT;self.y+=v_mid*math.sin(heading_mid)*DT
            self.yaw+=self.yawrate*DT;self.tick+=1;v=(self.vl+self.vr)/2
            self.progress,self.road_distance,self.route_index=self.course.locate([self.x,self.y],self.progress)
            if self.route_audit:
                self.route_audit.record(self.x,self.y)
                if self.route_departure_t is None and not self.course.is_road(np.array([self.x,self.y]),c['road_width'],0.):
                    self.route_departure_t=self.time
            if self.ring_visits is not None:
                event=self.ring_visits.record(self.x,self.y,math.floor((self.progress-self.start_progress)/self.course.length))
                if event:self.events.append(dict(t=round(self.time,3),event=event,fault=''))
            self.element_label,self.element_code=self.course.element(self.progress,self.route_index)
            # Gate plane collision checks the swept vehicle centre/half-width against opening.
            for gate_index,g in enumerate(self.gates):
                tangent=np.array([math.cos(g['heading']),math.sin(g['heading'])]);normal=np.array([-tangent[1],tangent[0]])
                delta=np.array([self.x,self.y])-np.array(g['centre']);gate_u=float(delta@tangent);gate_v=float(delta@normal)
                previous_delta=delta-np.array([math.cos(heading_mid),math.sin(heading_mid)])*v_mid*DT
                previous_u=float(previous_delta@tangent)
                if abs(gate_u)<=.10 and abs(gate_v)<.7:
                    relative=self.yaw-g['heading'];extent=.095*abs(math.cos(relative))+.20*abs(math.sin(relative))
                    clearance=c['gate_width']/2-abs(gate_v)-extent
                    if abs(gate_v)<c['gate_width']/2:self.minimum_gate_clearance=min(self.minimum_gate_clearance,clearance)
                    if clearance<0 and abs(gate_v)-extent<c['gate_width']/2+.025:
                        self.status='collision';self.events.append(dict(t=round(self.time,3),event=g.get('name','电磁门')+'门框碰撞',fault='车身外包络越界'))
                if previous_u<=0<gate_u and abs(gate_v)<c['gate_width']/2:
                    self.passed_gate=True
                    expected_lap=math.floor((self.progress-self.start_progress)/self.course.length)
                    key=(gate_index,expected_lap)
                    if key not in self.gate_passes:
                        self.gate_passes.append(key);self.events.append(dict(t=round(self.time,3),event='通过 '+g.get('name','电磁门'),fault=''))
            self.max_speed_seen=max(self.max_speed_seen,v)
            if self.cfg['course']=='gate_only' and gate_u>c['gap_length']/2+.8 and self.passed_gate:
                self.status='passed';self.events.append(dict(t=round(self.time,3),event='完成穿门与出口段',fault=''))
            if self.cfg['course']!='gate_only' and self.progress-self.start_progress>=self.course.length*int(c['laps']):
                missing=self.ring_visits.missing() if self.ring_visits is not None else []
                if self.route_audit and self.route_audit.hit<self.route_audit.total:
                    missing.append(f'有序路段 {self.route_audit.hit}/{self.route_audit.total}')
                if self.route_departure_t is not None:missing.append(f'{self.route_departure_t:.2f} s 车心离开白道')
                self.status='incomplete' if missing else 'passed'
                self.events.append(dict(t=round(self.time,3),event='返回起点，未绕完：'+'、'.join(missing) if missing else '完成闭环整圈',fault=''))
            if self.local_end_progress is not None and self.progress>=self.local_end_progress:
                self.status='passed';self.events.append(dict(t=round(self.time,3),event='完成单门出口测试段',fault=''))
            if self.road_distance>1.:self.status='off_track'
            if self.time>=180:self.status='timeout'
            for brick in self.bricks:
                if brick.touches_car(self.x,self.y,self.yaw):
                    self.status='collision'
                    self.events.append(dict(t=round(self.time,3),event=brick.name+'碰撞',fault='车身接触红砖'))
                    break
            row=self.telemetry();self.history.append(row)
            if self.tick%4==0:
                self.trace.append([self.x,self.y]);samples.append(row)
                # The display samples the real image/lines on the 40 ms clock;
                # no extra sensor capture or controller step is needed.
                if frames is not None and self.tick%8==0:
                    if replay_frames:
                        # Historical frame, not the state at the end of this HTTP batch.
                        # Reuse the telemetry and exposure already calculated at this tick.
                        frame=self.display_state(row)
                        frame.update(self.camera_payload(self.displayed_camera()))
                    else:
                        frame=dict(t=row['t'],**self.camera_payload(self.displayed_camera()),vision_debug=self.vision_debug)
                    frames.append(frame)
        if trace_from is not None:
            samples=[{k:r[k] for k in ('t','speed','steer_deg','adc_l','adc_r')} for r in samples]
        state=self.snapshot(trace_from)
        response=dict(state=state,samples=samples)
        if frames is not None:response['camera_frames']=frames
        if poses and trace_from is not None:
            # trace[i] is physics tick 4*(i+1); history starts at tick 1.
            # Use the returned cursor (it may be replaying a gap), so XY,
            # heading and actual servo angle always describe the same tick.
            response['poses']=[]
            for i,xy in enumerate(state['trace_delta'],state['trace_start']):
                sample=self.history[4*i+3]
                pose = [sample['t'],*xy,sample['yaw_deg'],sample['steer_deg']]
                if self.terrain.rounded:
                    yaw = math.radians(sample['yaw_deg'])
                    h,pitch = self.terrain.chassis(*xy,math.cos(yaw),math.sin(yaw),self.cfg['wheelbase'])
                    pose.extend((h,math.degrees(pitch)))
                response['poses'].append(pose)
        if timings:
            response['timings']=dict(step_ms=(perf_counter_ns()-started)/1e6,
                controller_ms=sum(controller_durations)/1e6,controller_max_ms=max(controller_durations,default=0)/1e6,
                controller_calls=len(controller_durations))
        return response
    def user_step(self,i,controller_durations=None):
        c=self.cfg
        image=self.current_frame['mask']
        if not image:image=bytes(4800) if self.user_controller.kind=='c' else [0]*4800
        sensors=controller_input(c,i,image,self.time)
        try:
            if self.user_controller.kind=='c' and i['frame_new']:sensors['camera_calibration']=self.current_frame['calibration']
            if controller_durations is None:
                r=self.user_controller.step(sensors)
            else:
                started=perf_counter_ns()
                try:r=self.user_controller.step(sensors)
                finally:controller_durations.append(perf_counter_ns()-started)
            if i['frame_new']:
                self.vision_debug=r.get('vision_debug')
                self.analyzed_camera=None;self.analyzed_capture_t=None
                if self.vision_debug is not None:
                    pixels=np.frombuffer(image,dtype=np.uint8) if isinstance(image,bytes) else np.asarray(image,dtype=np.uint8)
                    self.analyzed_camera=pixels.reshape(self.current_frame['camera_height'],self.current_frame['camera_width'])
                    self.analyzed_capture_t=self.current_frame['capture_t']
            speed=max(-2.,min(c['motor_max_speed'],float(r['speed_m_s'])))
            duty=int(round(speed/c['motor_max_speed']*10000))
            fault=int(r['fault']);enabled=bool(r['enabled']) and not fault and not i['kill']
            if i['kill']:fault=6
            left=int(max(-10000,min(10000,r['left_pwm']))) if r['use_pwm'] else duty
            right=int(max(-10000,min(10000,r['right_pwm']))) if r['use_pwm'] else duty
            angle=max(-35.,min(35.,float(r['steer_deg'])))
            return dict(steer=2975+angle*c['servo_units_per_degree'],left_pwm=left if enabled else 0,right_pwm=right if enabled else 0,
              fan_command=500+int(max(0.,min(1.,r['fan']))*500) if enabled else 500,target_l=0,target_r=0,
              mag_error=0,mag_valid=int(i['adc_l']+i['adc_r']-2*c['adc_zero']>=c['mag_min_sum']),enabled=int(enabled),
              element=0,gate=5 if fault else (0 if c['mode']=='vision' else int(r['gate_state'])),fault=fault,finish_count=0,finished=0)
        except Exception as exc:
            self.controller_error=str(exc)
            self.vision_debug=None;self.analyzed_camera=None
            if c['controller']=='user_code':self.user_controller.close()
            return dict(steer=2975,left_pwm=0,right_pwm=0,fan_command=500,target_l=0,target_r=0,mag_error=0,mag_valid=0,
                        enabled=0,element=0,gate=5,fault=7,finish_count=0,finished=0)

    def import_controller(self,filename,content,settings=None,*,preset=None):
        from user_controller import prepare_project
        return self._activate_controller(lambda: prepare_project(filename,content),settings,preset)

    def load_ustb(self,settings):
        from ustb_controller import open_ustb_controller
        return self._activate_controller(open_ustb_controller,settings,'ustb-reference')

    def _activate_controller(self,factory,settings,preset):
        settings=validate(dict(self.cfg if settings is None else settings,controller='user_code'))
        candidate=factory()
        if preset:candidate.manifest['preset']=preset
        try:candidate.reset(settings)
        except Exception:candidate.close();raise
        old=self.user_controller;self.user_controller=candidate;self._selected_preset=preset
        if old:old.close()
        return self.reset(settings)

    def use_reference_controller(self):
        if self.user_controller:self.user_controller.close();self.user_controller=None
        self._selected_preset=None
        return self.reset(dict(self.cfg,controller='manual',manual_speed=0.))

    def close(self):
        if self.user_controller:self.user_controller.close()
        self.core.close()

    def manual_step(self,i):
        c=self.cfg
        fault=6 if i['kill'] else 0
        pwm=int(c['manual_speed']/c['motor_max_speed']*10000) if not fault else 0
        pwm=max(-10000,min(10000,pwm))
        return dict(steer=2975+c['manual_steer_deg']*c['servo_units_per_degree'],left_pwm=pwm,right_pwm=pwm,
                    fan_command=500,target_l=0,target_r=0,mag_error=0,mag_valid=0,enabled=int(not fault),
                    element=0,gate=5 if fault else 0,fault=fault,finish_count=0,finished=0)
    def telemetry(self):
        return dict(t=round(self.time,4),x=round(self.x,5),y=round(self.y,5),yaw_deg=round(math.degrees(self.yaw),3),speed=round((self.vl+self.vr)/2,4),
            steer_deg=round(math.degrees(self.steer),3),adc_l=int(self.last_adc[0]),adc_r=int(self.last_adc[1]),bx_uT=round(float(self.field_sample[0]*1e6),5),by_uT=round(float(self.field_sample[1]*1e6),5),bz_uT=round(float(self.field_sample[2]*1e6),5),
            visual_error=round(self.current_frame['error'],2),line_valid=int(self.current_frame['line']),gap_hint=int(self.current_frame['gap']),course_progress=round(self.progress,4),course_element=self.element_label,
            vision_element=self.vision_debug['element'] if self.vision_debug else '',**self.contact.telemetry(),
            active_gate=self.gates[self.active_gate_index].get('name','电磁门') if self.gates else '无',passed_gates=len(self.gate_passes),**self.output)
    def center_distance(self):
        # Measure to the adjacent segments on the scored branch, including the
        # closed-lap seam. This is viewer telemetry, never a controller input.
        points=self.course.points;i=self.route_index
        a=points[i];delta=np.array([self.x,self.y])-a
        best=float(delta@delta)
        for j in (i-1 if i else len(points)-2,i+1 if i+1<len(points) else 1):
            edge=points[j]-a;length2=float(edge@edge)
            if length2:
                d=delta-edge*max(0.,min(1.,float(delta@edge)/length2))
                best=min(best,float(d@d))
        return math.sqrt(best)
    def display_state(self,telemetry):
        """The values actually shown to the driver at this physics tick."""
        if self.terrain.rounded:
            terrain_height,body_pitch=self.terrain.chassis(self.x,self.y,math.cos(self.yaw),math.sin(self.yaw),self.cfg['wheelbase'])
        else:
            terrain_height=float(self.course.height(np.array([self.x,self.y])))
            delta=np.array([math.cos(self.yaw),math.sin(self.yaw)])*.03
            pos=np.array([self.x,self.y])
            body_pitch=math.atan(float(self.course.height(pos+delta)-self.course.height(pos-delta))/.06)
        return dict(**telemetry,status=self.status,controller=self.cfg['controller'],gate_label=GATES[self.output['gate']],fault_label=FAULTS[self.output['fault']],
            route_check=dict(hit=self.route_audit.hit,total=self.route_audit.total,first_off_white_s=self.route_departure_t) if self.route_audit else None,
            twin_status=self.ring_visits.twin_status(math.floor((self.progress-self.start_progress)/self.course.length)) if self.ring_visits else None,
            center_distance_m=self.center_distance() if self.cfg['mode']=='vision' else None,
            terrain_visual_height=terrain_height,terrain_visual_pitch_deg=math.degrees(body_pitch),
            trace_end=len(self.trace),events=self.events[-25:],vision_debug=self.vision_debug,camera_exposure_t=self.displayed_exposure_t(),
            camera_lens=self.displayed_lens(),
            passed_plane=self.passed_gate,saw_magnetic_guidance=self.has_guided,saw_exit_confirmation=self.clear_seen,
            lap_progress=max(0,(self.progress-self.start_progress)/self.course.length),course_length=self.course.length,
            gate_count=len(self.gates),max_speed=self.max_speed_seen,minimum_gate_clearance=self.minimum_gate_clearance,
            active_gate_index=self.active_gate_index,local_gate_test=self.local_end_progress is not None,
            controller_error=self.controller_error)
    def snapshot(self,trace_from=None):
        displayed_camera=self.displayed_camera()
        if trace_from is None:
            view=dict(trace=self.trace[-6000:],camera=displayed_camera.tolist() if displayed_camera is not None else None,
                      camera_width=self.camera_width,camera_height=self.camera_height,
                      config=self.cfg,user_controller=self.user_controller.manifest if self.user_controller else None)
        else:
            start=max(0,len(self.trace)-6000)
            if start<=trace_from<=len(self.trace):start=trace_from
            view=dict(trace_start=start,trace_delta=self.trace[start:],**self.camera_payload(displayed_camera))
        return dict(**self.display_state(self.telemetry()),**view)
    def csv(self):
        b=io.StringIO();writer=csv.DictWriter(b,fieldnames=list(self.telemetry()));writer.writeheader();writer.writerows(self.history);return b.getvalue()
    def field_grid(self):
        data=[]
        for gate,field in zip(self.gates,self.fields):
            centre=np.array(gate['centre']);tangent=np.array([math.cos(gate['heading']),math.sin(gate['heading'])]);normal=np.array([-tangent[1],tangent[0]])
            for u in np.linspace(-.7,.7,11):
                for v in np.linspace(-.4,.4,7):
                    x,y=centre+u*tangent+v*normal
                    b=field.sample([x,y,self.cfg['coil_height']])*1e6;data.append([float(x),float(y),float(b[0]),float(b[1]),float(np.linalg.norm(b))])
        return data

class RectangularGate:
    def __init__(self,x,y,width,height,ampere_turns,segments=40,heading=0.):
        corners=np.array([[x,y-width/2,0],[x,y+width/2,0],[x,y+width/2,height],[x,y-width/2,height],[x,y-width/2,0]])
        normal=np.array([-math.sin(heading),math.cos(heading)])
        corners=np.array([[x+sign*width/2*normal[0],y+sign*width/2*normal[1],z] for sign,z in [(-1,0),(1,0),(1,height),(-1,height),(-1,0)]])
        points=[];dl=[]
        for a,b in zip(corners[:-1],corners[1:]):
            d=(b-a)/segments
            for i in range(segments):points.append(a+(i+.5)*d);dl.append(d)
        self.mid=np.array(points);self.dl=np.array(dl);self.current=ampere_turns
    def sample(self,p):
        r=np.asarray(p)-self.mid;distance=np.maximum(np.linalg.norm(r,axis=1),.003)
        return 1e-7*self.current*np.sum(np.cross(self.dl,r)/distance[:,None]**3,axis=0)
