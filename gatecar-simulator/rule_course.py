"""Original metric PVC test tracks; the geometry and judges never enter controller inputs.

rotate_deg, translate, mirror and start_edge deliberately change the world pose, route
order or handedness without changing any of the dimensional constraints. A mirrored
double ring still starts on the driver's left. Measurements refer to centrelines;
crosses and tangent junctions are the intended exceptions to the separation rule.
"""
import math
from functools import lru_cache

import numpy as np
import shapely
from scipy.spatial import cKDTree
from shapely.geometry import LineString

from course import Course


ROAD_WIDTH = .45
RULE_COURSES = {
    'rule_singles': '规则验证 A · 连续单环',
    'rule_weave': '规则验证 B · 十字、八字与坡道',
    'rule_holdout': '规则验证 C · 三十字混合环岛',
}
# Kept out of the interactive map choices. Its geometry is fixed for a blind
# minimum-radius/minimum-connector test after a controller archive is frozen.
RULE_TEST_COURSES = {'rule_boundary': '边界留验 · 双十字与连续右单环'}
# Points are corners of an orthogonal backbone, in metres. Each corner is
# filleted before adding any tangent loops. A ring spec names the edge and
# its station measured from the original corner, not from the trimmed one.
# side=+1/-1: left/right of travel; 0: both, at one common tangent.
_LAYOUTS = {
    'rule_singles': dict(vertices=[(0,0),(11,0),(11,5),(0,5)], bend=.85, angle=0,
        rings=[(0,3.45,+1,.56),(0,7.2,+1,.74),(2,5,-1,.65)]),
    'rule_weave': dict(vertices=[(0,0),(10,0),(10,6),(5,6),(5,-4),(0,-4)], bend=.80, angle=0,
        rings=[(0,2.50,-1,.64),(3,2.75,0,.68),(4,2.65,+1,.72)],
        ramp=(1,3.00,1.65,.050)),
    'rule_holdout': dict(vertices=[(0,0),(11,0),(11,6),(8,6),(8,-3),(5,-3),
        (5,4),(2,4),(2,-5),(-2,-5),(-2,2.3),(0,2.3)], bend=.70, angle=24,
        rings=[(0,3.50,-1,.60),(1,3.1,0,.56),(3,2.65,-1,.71),(7,6.55,+1,.79)],
        ramp=(9,3.4,1.40,.035)),
    'rule_boundary': dict(vertices=[(0,0),(12,0),(12,6),(8,6),(8,-3),(4,-3),
        (4,4),(-3,4),(-3,-4),(0,-4)], bend=.60, angle=-37,
        rings=[(0,2.80,-1,.50),(0,6.35,-1,.83)]),
}
_STEP = .016


def _left(a):
    return np.array([-a[1], a[0]])


def _line(a,b):
    return np.linspace(a,b,1+max(1,math.ceil(np.linalg.norm(b-a)/_STEP)))


def _arc(a,center,turn):
    radial=a-center
    angle=math.atan2(radial[1],radial[0])
    r=float(np.linalg.norm(radial))
    steps=max(2,math.ceil(abs(turn)*r/_STEP))
    t=angle+np.linspace(0.,turn,steps+1)
    pts=center+r*np.column_stack([np.cos(t),np.sin(t)])
    pts[0]=a
    if abs(turn)>=2*math.pi-1e-10:pts[-1]=a
    return pts


@lru_cache(maxsize=24)
def _geometry(kind,rotate_deg,offset,mirror,start_edge):
    spec=_LAYOUTS[kind];r=spec['bend']
    if sum(side==0 for _,_,side,_ in spec['rings'])>1:
        raise ValueError('一张规则赛道至多有一处八字环岛')
    heading=math.radians(spec['angle']+rotate_deg);cs,sn=math.cos(heading),math.sin(heading)
    rotate=np.array([[cs,-sn],[sn,cs]])
    verts=(np.asarray(spec['vertices'],dtype=float)*[1,-1 if mirror else 1])@rotate.T
    unit=np.roll(verts,-1,axis=0)-verts
    unit/=np.linalg.norm(unit,axis=1)[:,None]
    n=len(verts)
    entries=verts-np.roll(unit,1,axis=0)*r;exits=verts+unit*r
    line_primitives=[LineString([exits[i],entries[(i+1)%n]]) for i in range(n)]
    junctions=[];crossings=[];bulbs={i:[] for i in range(n)}
    features=[];primitives=[];ignored=set();stations={i:[] for i in range(n)}
    for i,one in enumerate(line_primitives):
        primitives.append((f'l{i}',one))
        # The two straight legs of a single fillet and the two bends at the ends
        # of a connecting straight belong to the same continuous local strand.
        # The latter's end-to-end distance is the connector length, not spacing
        # between adjacent lanes (a legal short connector can be only .25 m).
        for prefix in ('l','b'):
            ignored.add(frozenset((f'{prefix}{i}',f'{prefix}{(i+1)%n}')))
        for j in range(i):
            two=line_primitives[j]
            if not one.crosses(two):continue
            p=np.array(one.intersection(two).coords[0])
            if abs(unit[i]@unit[j])>1e-8:raise ValueError('交叉路口不是直角')
            crossings.append(p);junctions.append(dict(kind='cross',centre=p,axis=unit[j],axes=[unit[j],unit[i]],radius=None,sides=[]))
            ignored.add(frozenset((f'l{i}',f'l{j}')))
            for e in (i,j):stations[e].append((float((p-exits[e])@unit[e]),ROAD_WIDTH/2))
    for station,(edge,d,side,rad) in enumerate(spec['rings'],1):
        p=verts[edge]+d*unit[edge]
        signs=([1,-1] if side==0 else [side*(-1 if mirror else 1)])
        bulbs[edge].append((d,p,rad,signs,station))
        j=dict(kind='twin' if side==0 else 'single',centre=p,axis=unit[edge],radius=rad,
               sides=['left' if s==1 else 'right' for s in signs],circles=[])
        junctions.append(j);stations[edge].append((d-r,rad+ROAD_WIDTH/2))
        keys=[]
        for s in signs:
            c=p+s*rad*_left(unit[edge]);key=f'r{station}_{s}'
            primitive=LineString(_arc(p,c,s*2*math.pi))
            primitives.append((key,primitive));ignored.add(frozenset((key,f'l{edge}')))
            for prev in keys:ignored.add(frozenset((key,prev)))
            keys.append(key)
            j['circles'].append(dict(side='left' if s==1 else 'right',centre=c,radius=rad))
    if 'ramp' in spec:
        i,station,length,height=spec['ramp']
        features=[dict(kind='ramp',name='平滑坡道',centre=verts[i]+station*unit[i],
                       heading=math.atan2(unit[i,1],unit[i,0]),length=length,width=ROAD_WIDTH,height=height)]

    pts=[exits[start_edge%n]];tags=['直道'];elements=[]
    def segment(ps,name,role):
        if np.linalg.norm(pts[-1]-ps[0])>1e-7:raise ValueError('有断开的路段')
        if len(ps)<2:return
        a=len(pts)-1
        for p in ps[1:]:
            if np.linalg.norm(pts[-1]-p)>1e-8:pts.append(p);tags.append(name)
        if len(pts)>a+1:elements.append(dict(name=name,first=a,last=len(pts)-1,role=role))
    for k in range(n):
        i=(start_edge+k)%n;j=(i+1)%n
        for d,p,rad,signs,station in sorted(bulbs[i],key=lambda mark:mark[0]):
            segment(_line(pts[-1],p),'直道','line')
            for s in signs:
                c=p+s*rad*_left(unit[i]);side='左' if s==1 else '右'
                name=f'中部{side}环' if len(signs)==2 else f'{side}单环{station}'
                segment(_arc(p,c,s*2*math.pi),name,'twin' if len(signs)==2 else 'single')
        segment(_line(pts[-1],entries[j]),'直道','line')
        sign=float(unit[i,0]*unit[j,1]-unit[i,1]*unit[j,0])
        if abs(abs(sign)-1)>1e-8:raise ValueError('测试布局的拐角必须正交')
        c=entries[j]+sign*r*_left(unit[i]);arc=_arc(entries[j],c,sign*math.pi/2)
        arc[-1]=exits[j]
        segment(arc,'弯道','bend')
        key=f'b{j}';primitives.append((key,LineString(arc)))
        for line in (i,j):ignored.add(frozenset((key,f'l{line}')))
    points=np.asarray(pts)
    if np.linalg.norm(points[-1]-points[0])>1e-8:raise ValueError('路线未闭合')
    # Unrelated pairs must be separated; only neighbours joined at a corner,
    # intended opposite-side tangent circles and designed true crossings are exempt.
    clearance=min(g1.distance(g2) for i,(a,g1) in enumerate(primitives) for b,g2 in primitives[:i]
                  if frozenset((a,b)) not in ignored)
    free=[]
    for i,pr in enumerate(line_primitives):
        se=sorted([(0.,0.),*stations[i],(pr.length,0.)])
        free.extend(y-dy-x-dx for (x,dx),(y,dy) in zip(se,se[1:]))
    checks=dict(lane_width_m=ROAD_WIDTH,min_separate_centrelines_m=float(clearance),
                min_curve_radius_m=min([r,*[t[3] for t in spec['rings']]]),
                min_straight_connector_m=min(free),perpendicular_crossings=len(crossings),
                twin_count=sum(x['kind']=='twin' for x in junctions),
                single_count=sum(x['kind']=='single' for x in junctions))
    if clearance<.60-1e-6 or checks['min_curve_radius_m']<.50 or min(free)<.25-1e-6:
        raise ValueError('规则验证图几何不达标：'+str(checks))
    # Leave a physical margin for the board. The optional translation tests
    # that a controller using relative observations is insensitive to origins.
    shift=.75-points.min(axis=0)+np.asarray(offset);points=points+shift
    for f in features:f['centre']=(f['centre']+shift).tolist()
    for j in junctions:
        j['centre']=(j['centre']+shift).tolist();j['axis']=j['axis'].tolist()
        if 'axes' in j:j['axes']=[ax.tolist() for ax in j['axes']]
        for circle in j.get('circles',[]):circle['centre']=(circle['centre']+shift).tolist()
    crossings=np.asarray(crossings).reshape(-1,2)+shift
    polygon=LineString(points).buffer(ROAD_WIDTH/2,quad_segs=20)
    if polygon.geom_type!='Polygon' or not polygon.is_valid:raise ValueError('规则赛道白道多边形不连续')
    shapely.prepare(polygon)
    return points,tags,elements,features,junctions,crossings,polygon,checks


class RuleCourse(Course):
    """No geometric hints are included in any camera or vehicle sensor input."""
    def __init__(self,kind='rule_singles',*,rotate_deg=0.,translate=(0.,0.),mirror=False,start_edge=0):
        self.kind=kind
        p,t,e,f,j,c,poly,checks=_geometry(kind,float(rotate_deg),tuple(map(float,translate)),bool(mirror),int(start_edge))
        self.points=p;self.tags=t;self.elements=e;self.features=list(f);self.junctions=j;self.crossings=c
        self.polygon=poly;self.geometry_checks=checks
        self.ds=np.linalg.norm(np.diff(p,axis=0),axis=1);self.s=np.r_[0.,np.cumsum(self.ds)]
        self.length=float(self.s[-1]);self.tree=cKDTree(p)
        axis=p[1]-p[0];self.tangent=axis/np.linalg.norm(axis);self.normal=_left(self.tangent)
        angle=math.atan2(axis[1],axis[0])
        self.start=[*p[0].tolist(),angle];self.gate=dict(centre=p[0].tolist(),heading=angle)
        self.gates=[];self.markers=[];self.targets=[];self.bricks=[]
        self.source=dict(title=RULE_COURSES.get(kind) or RULE_TEST_COURSES[kind],floor_color='#374373',assumed_width_m=ROAD_WIDTH,
                         board_m=(p.max(axis=0)+.75).tolist())

    def is_road(self,xy,width=ROAD_WIDTH,gap=0.):
        p=np.asarray(xy)
        return shapely.contains_xy(self.polygon,p[...,0],p[...,1])

    def locate(self,xy,progress=None):
        if progress is None:
            # The closed polyline deliberately repeats its start. A lateral
            # start offset on the line still begins lap zero, not the last lap.
            offset=np.asarray(xy)-self.points[0]
            if abs(offset@self.tangent)<1e-8 and np.linalg.norm(offset)<=ROAD_WIDTH/2:
                return 0.,float(np.linalg.norm(offset)),0
        return super().locate(xy,progress)

    def element(self,progress,index):
        p=self.points[index];tag=self.tags[index]
        if np.any(np.sum((self.crossings-p)**2,axis=1)<.25**2):return '十字',2
        if self.height(p)>.001:return '坡道',1
        if '环' in tag:return tag,4 if '左' in tag else 7
        return tag,1 if tag=='弯道' else 0

    def payload(self):
        poly=self.polygon
        return dict(kind=self.kind,points=self.points.tolist(),length_m=self.length,markers=[],features=self.features,
                    targets=[],source=self.source,gate=None,gates=[],bounds=dict(min=self.points.min(axis=0).tolist(),
                    max=self.points.max(axis=0).tolist()),element_tags=self.tags,
                    road_polygon=[list(poly.exterior.coords),*[list(r.coords) for r in poly.interiors]],
                    geometry_checks=self.geometry_checks,dimensions_status='原创规则验证图；所有尺寸以米计')


def crossing_passes(course,xy):
    """Describe complete passages using the two *local* arms of each crossing.

    Entries such as A- → A+ stay meaningful when a track is rotated 45 degrees.
    The observer accepts positions sampled outside both ends; the controller
    receives neither these arms nor the independently scored trajectory.
    """
    trace=np.asarray(xy,dtype=float).reshape(-1,2)
    events=[]
    for index,j in enumerate((j for j in course.junctions if j['kind']=='cross'),1):
        projection=(trace-j['centre'])@np.array(j['axes']).T
        inside=np.max(np.abs(projection),axis=1)<=.38
        changes=np.diff(inside.astype(int))
        for entry in np.flatnonzero(changes==1)+1:
            exits=np.flatnonzero(changes[entry:]==-1)
            if not len(exits):continue
            exit_=entry+exits[0]+1
            radii=np.linalg.norm(projection[entry:exit_],axis=1)
            nearest=int(np.argmin(radii))
            if radii[nearest]>ROAD_WIDTH/2+.06:continue
            def arm(p):
                axis=int(np.argmax(np.abs(p)))
                return ('A','B')[axis]+('+' if p[axis]>0 else '-')
            before,after=arm(projection[entry-1]),arm(projection[exit_])
            events.append(dict(cross=index,entry=before,exit=after,
                               straight=before[0]==after[0] and before[1]!=after[1],
                               at=int(entry+nearest)))
    return sorted(events,key=lambda e:e['at'])
