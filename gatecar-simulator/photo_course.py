"""Photo-registered road surface and one possible continuous driving order."""
import json
import math
from functools import lru_cache
from pathlib import Path

import numpy as np
import shapely
from shapely.geometry import Polygon


PHOTO_COURSES = {'photo_whiteway':'照片复建 · 双环连续白道', 'photo_weave':'赛道2照片 · 四交叉连续白道'}
CROSSINGS_PX = {'photo_whiteway': [(1185,631)],
                'photo_weave': [(1242,684.5),(1464,684.5),(1464,467.5),(1684,467.5)]}


def surface(kind='photo_whiteway'):
    road, world, calibration, _ = _registered_surface(kind)
    return road, world, calibration


def photo_triangles(kind):
    return _registered_surface(kind)[3]


@lru_cache(maxsize=len(PHOTO_COURSES))
def _registered_surface(kind):
    title = PHOTO_COURSES[kind]
    data = json.loads(Path(__file__).with_name(kind+'.json').read_text(encoding='utf8'))
    w, h = data['image_px']
    scale = data['lane_width_px'] / data['assumed_width_m']
    def world(p):
        return (np.asarray(p, dtype=float) * [1,-1] + [0,h]) / scale
    rings = [world(r) for r in data['rings_px']]
    polygon = Polygon(rings[0], rings[1:])
    if not polygon.is_valid:
        raise ValueError('照片白道多边形无效')
    shapely.prepare(polygon)
    return polygon, world, dict(
        title=title, image_px=[w,h],
        scale_pixels_per_m=scale, assumed_width_m=data['assumed_width_m'],
        board_m=[w/scale,h/scale], floor_color=data['floor_color'],
        reconstruction=(
            'Constant-width road offset from the photo-registered centreline.' if kind=='photo_weave' else
            'Measured photo boundaries with constant-width straights through the crossing.'
        )+' Uniform scale from the assumed lane width. Start and traversal order are chosen for simulation.',
    ), data.get('road_triangles')


def make_photo_route(kind='photo_whiteway',*,figure8=None,driver_left_first=False):
    _, world, _ = surface(kind)
    pixels, tags, elements = photo_route_pixels(kind, figure8=figure8, driver_left_first=driver_left_first)
    return world(pixels), tags, elements


def photo_route_pixels(kind, *, figure8=None, driver_left_first=False, step_px=3.):
    """Registered centreline in photograph coordinates, independent of the exported road polygon."""
    points = [[440.,83.] if kind=='photo_weave' else [400.,76.]]
    tags = ['直道']
    elements = []
    def add(pts, name):
        start = len(points)-1
        if np.linalg.norm(np.asarray(points[-1])-pts[0]) > .02:
            raise ValueError(f'照片中心线路段未相接: {name}')
        points.extend(pts[1:])
        tags.extend([name]*(len(pts)-1))
        elements.append(dict(name=name, first=start, last=len(points)-1))
    def line(x, y, name='直道'):
        end = [x,y]
        n = max(2,1+math.ceil(np.linalg.norm(np.array(end)-points[-1])/step_px))
        add(np.linspace(points[-1],end,n),name)
    def arc(x,y,r,a,b,name='弯道'):
        n = max(2,1+math.ceil(abs(math.radians(b-a))*r/step_px))
        t = np.radians(np.linspace(a,b,n))
        add(np.column_stack((x+r*np.cos(t), y+r*np.sin(t))),name)
    def twins(x,y,r):
        # Both photos reach the common tangent pointing down the photograph.
        # In vehicle coordinates the lobe on the photograph's right is left.
        lobes=[(x-r,0,360),(x+r,180,-180)]
        if driver_left_first:lobes.reverse()
        for (cx,a,b),name in zip(lobes,('中部左环','中部右环')):
            arc(cx,y,r,a,b,name)

    if kind=='photo_weave':
        # Photo coordinates (+y down). At all four weave junctions the travel
        # direction continues straight; the actual surface still has all four arms.
        def bend(c1,c2,end,name='弯道'):
            p=np.array([points[-1],c1,c2,end])
            n=1+math.ceil(np.linalg.norm(np.diff(p,axis=0),axis=1).sum()/(step_px*2/3))
            t=np.linspace(0,1,n)[:,None];s=1-t
            add(s**3*p[0]+3*s*s*t*p[1]+3*s*t*t*p[2]+t**3*p[3],name)
        def hairpin(cx,cy,rx,ry,a,b,name):
            t=np.radians(np.linspace(a,b,1+math.ceil(math.pi*max(rx,ry)/step_px)))
            add(np.column_stack((cx+rx*np.cos(t),cy+ry*np.sin(t))),name)
        line(780,83); bend((838,83),(884,130),(884,187))
        line(884,382)
        if figure8 is not False:twins(884,382,141)
        # Both lower crossings belong to a single horizontal. Connect the
        # preceding elbow tangentially at the same ordinate as the two junctions.
        line(884,586); bend((884,643),(928,684.5),(982,684.5))
        line(1575,684.5); bend((1636,684.5),(1684,636),(1684,576))
        line(1684,358); hairpin(1574,358,110,107,0,-180,'编织上回弯')
        line(1464,795); hairpin(1353,795,111,108,0,180,'编织下回弯')
        line(1242,580); bend((1242,518),(1292,467.5),(1355,467.5))
        line(1792,467.5); bend((1856,467.5),(1907.5,518),(1907.5,580))
        line(1907.5,1010); bend((1907.5,1066),(1864,1109),(1806,1109))
        # Trace both unequal Ω bends separately; they are not scaled copies.
        def omega(c1,c2,end):bend(c1,c2,end,'Ω形')
        line(1190,1109); omega((1135,1109),(1092,1065),(1092,1010))
        omega((1092,974),(1116,951),(1116,913))
        omega((1116,859),(1075,817),(1021,817))
        omega((967,817),(926,859),(926,913))
        omega((926,952),(951,976),(951,1010))
        omega((951,1066),(907,1109),(851,1109))
        line(817,1109); omega((759,1109),(714,1065),(714,1010))
        line(714,877,'Ω形');omega((714,832),(737,809),(737,770))
        omega((737,713),(692,669),(635,669))
        omega((578,669),(534,714),(534,770))
        omega((534,812),(565.5,831),(565.5,877))
        line(565.5,1010,'Ω形');omega((565.5,1068),(515,1109),(454,1109))
        line(169,1109); bend((112,1109),(67.5,1064),(67.5,1007.5))
        line(67.5,800);arc(209.5,800,142,180,540,'左下圆环')
        line(67.5,597);bend((67.5,540),(113,493.5),(169,493.5))
        line(371,493.5);hairpin(371,390.75,102,102.75,90,-90,'S形回头弯')
        line(169,288);hairpin(169,185.5,101.5,102.5,90,270,'S形回头弯')
        line(440,83)
        return np.asarray(points),tags,elements

    line(716,76); arc(716,171,95,270,360)
    if figure8:
        line(811,350);twins(811,350,131.)
    line(811,539); arc(903,539,92,180,90)
    line(1278.5,631); arc(1278.5,537.5,93.5,90,-180,'右侧回环')
    line(1185,922.25); arc(1091,922.25,94,0,90)
    # Three tangent circular arcs form the lower Ω. Equal circles meet along
    # the line between their centres; using that angle keeps the joins smooth.
    r=94.; dx=164.; dy=math.sqrt((2*r)**2-dx**2)
    a=math.degrees(math.atan2(dy,dx))
    line(749.5,1016.25)
    arc(749.5,922.25,r,90,180+a,'Ω形')
    arc(585.5,922.25-dy,r,a,-180-a,'Ω形')
    arc(421.5,922.25,r,-a,90,'Ω形')
    line(148,1016.25); arc(148,922.75,93.5,90,180)
    line(54.5,734); arc(186,734,131.5,180,540,'左下圆环')
    line(54.5,546); arc(148,546,93.5,180,270)
    line(338.5,452.5); arc(338.5,358,94.5,90,-90,'S形回头弯')
    line(148,263.5); arc(148,169.75,93.75,90,270)
    line(400,76)
    return np.asarray(points), tags, elements


_CELL_M = .025
_EDGE = 2


@lru_cache(maxsize=len(PHOTO_COURSES))
def _surface_cells(kind):
    """Index uniform floor/road cells. Cells touched by a contour still use the exact polygon."""
    road, _, _ = surface(kind)
    xmin, ymin, xmax, ymax = road.bounds
    # Leave exterior cells around the whole photograph for rays that fall off the board.
    x0, y0 = xmin-2*_CELL_M, ymin-2*_CELL_M
    nx = math.ceil((xmax-x0)/_CELL_M)+2
    ny = math.ceil((ymax-y0)/_CELL_M)+2
    x = x0+(np.arange(nx)+.5)*_CELL_M
    y = y0+(np.arange(ny)+.5)*_CELL_M
    cells = shapely.contains_xy(road, x[None,:], y[:,None]).astype(np.uint8)
    for ring in (road.exterior, *road.interiors):
        grid = (np.asarray(ring.coords)-[x0,y0])/_CELL_M
        a, b = grid[:-1], grid[1:]
        low = np.floor(np.minimum(a,b)-1e-9).astype(int)
        high = np.floor(np.maximum(a,b)+1e-9).astype(int)
        for (left,bottom),(right,top) in zip(low,high):
            cells[bottom:top+1,left:right+1] = _EDGE
    return road,cells,x0,y0


def photo_is_road(xy,kind='photo_whiteway'):
    road,cells,x0,y0 = _surface_cells(kind)
    p = np.asarray(xy)
    x,y = p[...,0],p[...,1]
    # fmax also sends a NaN horizon ray to the exterior cell.
    ix = np.minimum(np.fmax((x-x0)/_CELL_M,0),cells.shape[1]-1).astype(np.intp)
    iy = np.minimum(np.fmax((y-y0)/_CELL_M,0),cells.shape[0]-1).astype(np.intp)
    labels = cells[iy,ix]
    result = np.asarray(labels==1)
    edge = labels==_EDGE
    if np.any(edge):
        result[edge] = shapely.contains_xy(road,x[edge],y[edge])
    return result[()]


class RingVisits:
    """Lap judge only: verify the route branches that a shortcut could skip."""
    def __init__(self, course, laps):
        loops = [e for e in course.elements if '环' in e['name'] or e['name'] in ('编织上回弯','编织下回弯')]
        self.names = [e['name'] for e in loops]
        self.probes = np.array([[course.points[round(e['first']+(e['last']-e['first'])*f)]
                                 for f in (.25,.50,.75)] for e in loops]).reshape(-1,3,2)
        self.seen = np.zeros((laps,len(loops),3),dtype=bool)
        self.radius2 = (.45/2+.035)**2
        self.twins=[e for e in loops if e['name'] in ('中部左环','中部右环')]
        self.twins_xy=np.array([course.points[np.rint(np.linspace(e['first'],e['last'],9)[1:]).astype(int)]
                                for e in self.twins]).reshape(-1,2)
        self.next_probe=[0]*laps
        self.out_of_order=[False]*laps
        self.gate_side=[None]*laps
        self.twin_gates=[]
        for left in self.twins[::2]:
            first=left['first']
            gate=course.points[first]
            axis=course.points[first+1]-gate
            self.twin_gates.append((gate,axis/np.linalg.norm(axis)))

    def twin_status(self,lap):
        if not self.twins:return None
        lap=max(0,min(lap,len(self.next_probe)-1))
        if self.out_of_order[lap]:return '顺序错误：先进入了右环'
        idx=self.next_probe[lap]
        if idx==len(self.twins_xy):return '已按左→右完成'
        status='待绕左环' if idx%16<8 else '左环完成 · 待绕右环'
        return f'第 {idx//16+1} 处 · {status}' if len(self.twin_gates)>1 else status

    def record(self,x,y,lap):
        if 0<=lap<len(self.seen):
            delta = self.probes-[x,y]
            self.seen[lap] |= np.sum(delta*delta,axis=2) < self.radius2
            idx=self.next_probe[lap]
            if idx<len(self.twins_xy):
                pair,offset=divmod(idx,16)
                gate,axis=self.twin_gates[pair]
                p=np.array([x,y])
                prev=self.gate_side[lap];side=float((p-gate)@axis)
                self.gate_side[lap]=side
                start=16*pair
                if offset<8 and not self.out_of_order[lap] and np.any(np.sum((self.twins_xy[start+10:start+13]-p)**2,axis=1)<self.radius2):
                    self.out_of_order[lap]=True
                    return '八字环顺序错误：左环未完成即进入右环'
                across=prev is not None and prev<0<=side
                if (offset%8!=7 or across) and np.sum((self.twins_xy[idx]-p)**2)<self.radius2:
                    self.next_probe[lap]+=1
                    if offset==15:self.gate_side[lap]=None
                    if offset in (7,15):return '完成八字'+('左环' if offset==7 else '右环')

    def missing(self):
        missing=[name for j,name in enumerate(self.names) if not self.seen[:,j,:].all()]
        if self.twins:
            for i,e in enumerate(self.twins,1):
                if min(self.next_probe)<8*i and e['name'] not in missing:missing.append(e['name'])
            if any(self.out_of_order):missing.append('八字环须先左后右')
        return missing
