"""Stationary camera and USTB observations of an editor draft, including unjoined parts."""
from collections import OrderedDict
import math
from pathlib import Path
import re
import tempfile
import threading
import time

import shapely
from shapely.geometry import LineString

from course import Course
from editor_course import WIDTH, EditorCourse, checked_primitives, editor_id, sample_primitive
from editor_fixtures import fixture_geometry, placement
from photo_course import PHOTO_COURSES, photo_triangles, surface
from ramp_profile import RoundedRamp
from rule_course import RULE_COURSES, RuleCourse
from simulation import CAMERA_LENS_KEYS, DEFAULTS, TrackCamera, controller_input, validate
from terrain_camera import Terrain


class PreviewExpired(ValueError):
    pass


class DraftSurface:
    def __init__(self, draft):
        if not isinstance(draft, dict):
            raise ValueError('预览地图应包含编辑器中的道路')
        rows, poses = checked_primitives(draft.get('primitives'), preview=True)
        # A draft can contain multiple unconnected groups. Never join the
        # endpoints of separate primitives with an imaginary strip of PVC.
        lines = [LineString([p['a'],p['b']] if p['kind']=='line' else sample_primitive(p)) for p in rows]
        merged = shapely.line_merge(shapely.union_all(lines, grid_size=1e-9))
        self.road = shapely.buffer(merged, WIDTH/2, quad_segs=16, cap_style='flat')
        shapely.prepare(self.road)
        self.features, self.bricks = [], []
        objects = draft.get('objects', [])
        if not isinstance(objects,list):
            raise ValueError('预览设施应为列表')
        for row in objects:
            item = placement(row,'primitive',len(rows))
            index = item['primitive']
            feature, brick = fixture_geometry(rows[index],item,WIDTH)
            start,end,_,_ = poses[index]
            p = rows[index]
            length = math.dist(start,end) if p['kind']=='line' else p['radius']*math.radians(abs(p['end_deg']-p['start_deg']))
            if item['along'] > length+1e-6 or (brick and abs(item['offset'])>WIDTH/2):
                raise ValueError('预览设施位置超出所在的路段')
            if brick is not None:
                self.bricks.append(brick)
            elif item['kind']=='zebra':
                half=feature['length']/2
                if p['kind']!='line' or p['element']!='直道' or not half-1e-6<=item['along']<=length-half+1e-6:
                    raise ValueError('预览斑马线须完整放在同一段直道内')
            elif p['kind']!='line' or feature['length']>length+1e-6:
                raise ValueError('预览坡道须放在能容纳它的直道上')
            self.features.append(feature)

    def is_road(self,xy,width,gap):
        return shapely.contains_xy(self.road,xy[...,0],xy[...,1])

    def scene(self):
        return preview_scene(self.road,self.features)


def preview_scene(road,features,source=None):
    polygons = [p for p in shapely.get_parts(road) if not p.is_empty]
    source = {'floor_color':'#374373', 'assumed_width_m':WIDTH, **(source or {})}
    if 'board_m' in source:
        source.setdefault('board_centre_m', [edge / 2 for edge in source['board_m']])
    else:
        x0,y0,x1,y1 = road.bounds if polygons else (-1,-1,1,1)
        source.update(board_m=[x1-x0+1.1,y1-y0+1.1],board_centre_m=[(x0+x1)/2,(y0+y1)/2])
    return dict(road_polygons=[[list(p.exterior.coords),*[list(h.coords) for h in p.interiors]] for p in polygons],
                features=[dict(f,section=RoundedRamp(f).section()) if f.get('profile')=='trapezoid' else f for f in features],
                source=source)


class LibrarySurface:
    """Read a track into its own viewer without switching a running simulator or editing its source."""
    def __init__(self,key,maps):
        if not isinstance(key,str):
            raise ValueError('赛道编号无效')
        if editor_id(key):
            self.course=EditorCourse(key,maps.load(key))
            self.road=self.course.road
        elif key in PHOTO_COURSES:
            self.course=Course(key,figure8=True,driver_left_first=True)
            self.road=surface(key)[0]
        elif key in RULE_COURSES:
            self.course=RuleCourse(key)
            self.road=self.course.polygon
        elif key in ('reference_2026','closed'):
            self.course=Course(key)
            self.road=LineString(self.course.points).buffer(WIDTH/2,quad_segs=16)
        else:
            raise ValueError('赛道库中没有这张视觉赛道')
        self.course.features=[f for f in self.course.features if f['kind']!='obstacle']
        self.features=self.course.features
        self.bricks=self.course.bricks
        x,y,yaw=self.course.start if self.course.start is not None else (DEFAULTS['start_x'],0.,0.)
        self.home=[float(x),float(y),math.degrees(yaw)]

    def scene(self):
        scene = preview_scene(self.road,self.features,self.course.source)
        if self.course.kind in PHOTO_COURSES:
            scene['road_triangles'] = photo_triangles(self.course.kind)
        return scene

    def is_road(self,xy,width,gap):
        return self.course.is_road(xy,width,0.)


class DraftCamera(TrackCamera):
    def __init__(self,course,settings,speed):
        self.course=course
        self.terrain=Terrain(self.course.features)
        self.bricks=self.course.bricks
        self.camera_width,self.camera_height=80,60
        self.cfg=validate(dict(mode='vision',controller='user_code',course='closed',road_width=WIDTH,
                               speed_scale=speed,**settings))
        self.lens=None
        self.started=None

    def configure(self,pose,settings):
        if not isinstance(pose,list) or len(pose)!=3 or any(type(n) not in (int,float) or not math.isfinite(n) for n in pose):
            raise ValueError('预览位置需要三个有限数值 [x 米，y 米，航向角度]')
        if not isinstance(settings,dict) or settings.keys() - set(CAMERA_LENS_KEYS):
            raise ValueError('预览仅接受相机高度、俯角和水平视野')
        candidate=validate({**self.cfg,**settings})
        changed=self.lens!=tuple(candidate[k] for k in CAMERA_LENS_KEYS)
        self.cfg=candidate
        if changed:self.camera_geometry()
        return pose[0],pose[1],math.radians(pose[2])

    def observe(self,pose,controller):
        x,y,yaw=pose
        mask,hints=self.render_camera(pose)
        elevation,pitch=self.terrain.chassis(x,y,math.cos(yaw),math.sin(yaw),self.cfg['wheelbase'])
        # A free placement has no measured travelled distance. Treat every
        # observation as the first stationary exposure at the requested pose.
        controller.reset(self.cfg)
        measured=dict(adc_l=0,adc_r=0,wheel_l=0,wheel_r=0,gyro_z=0,arm=1,kill=0,frame_new=1,
                      line_valid=hints['line'],gap_hint=hints['gap'],visual_error=hints['error'])
        sensors=controller_input(self.cfg,measured,mask.tobytes(),0.)
        sensors.update(camera_calibration=(*self.lens,WIDTH),camera_width=self.camera_width,
                       camera_height=self.camera_height,imu_pitch_deg=math.degrees(pitch))
        debug=controller.step(sensors)['vision_debug']
        debug['edge_rows']=True
        now=time.monotonic()
        if self.started is None:self.started=now
        stamp=round(now-self.started,6)
        return dict(**self.camera_payload(mask),camera_lens=self.lens,vision_debug=debug,vision_element=debug['element'],
                    t=stamp,camera_exposure_t=stamp,terrain_visual_height=elevation,terrain_visual_pitch_deg=math.degrees(pitch),
                    config={k:self.cfg[k] for k in (*CAMERA_LENS_KEYS,'road_width')})


class PreviewSessions:
    """Drafts are in memory; a single resettable, USTB worker serves only previews."""
    def __init__(self, controller_factory, defaults, maps):
        self.controller_factory,self.defaults=controller_factory,defaults
        self.maps=maps
        self.views=OrderedDict()
        self.lock=threading.Lock()
        self.worker=None
        self.build=None

    def _controller(self):
        if self.worker is None:
            build=Path(__file__).resolve().parent/'build'
            build.mkdir(exist_ok=True)
            self.build=tempfile.TemporaryDirectory(dir=build,prefix='editor-preview-ustb-')
            try:
                self.worker=self.controller_factory(directory=self.build.name)
                self.worker.manifest['preset']='ustb-reference'
            except Exception:
                self._close_worker()
                raise
        return self.worker

    def _close_worker(self):
        if self.worker:
            self.worker.close()
            self.worker=None
        if self.build:
            self.build.cleanup()
            self.build=None

    def request(self,packet):
        if not isinstance(packet,dict) or not isinstance(packet.get('preview_id'),str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,80}',packet['preview_id']):
            raise ValueError('预览会话编号无效')
        key=packet['preview_id']
        with self.lock:
            if packet.get('close') is True:
                self.views.pop(key,None)
                return dict(closed=True)
            has_map='map' in packet
            has_course='course_id' in packet
            if has_map and has_course:
                raise ValueError('请选择一个草稿或一张库内赛道')
            if has_map or has_course:
                previous=self.views.get(key)
                lens=previous.cfg if previous else self.defaults
                settings={k:lens[k] for k in CAMERA_LENS_KEYS}
                course=LibrarySurface(packet['course_id'],self.maps) if has_course else DraftSurface(packet['map'])
                view=DraftCamera(course,settings,self.defaults['speed_scale'])
            else:
                view=self.views.get(key)
                if view is None:raise PreviewExpired('预览地图需要重新载入')
            pose=view.configure(packet.get('pose',getattr(view.course,'home',None)),packet.get('settings',{}))
            worker=self._controller()
            try:
                frame=view.observe(pose,worker)
            except Exception:
                self._close_worker()
                raise
            if has_map or has_course:
                frame['scene']=view.course.scene()
                if has_course:frame['home']=view.course.home
            self.views[key]=view
            self.views.move_to_end(key)
            while len(self.views)>12:self.views.popitem(last=False)
            return frame

    def close(self):
        with self.lock:
            self.views.clear()
            self._close_worker()
