"""Closed PVC courses made in the element editor; no room-template coordinates."""
from pathlib import Path
import hashlib
import json
import math
import os
import re
import tempfile

import numpy as np
import shapely
from scipy.spatial import cKDTree
from shapely.geometry import LineString

from course import Course
from editor_fixtures import checked_fixtures, fixture_geometry, primitive_length, primitive_pose
from workspace_paths import data_root

WIDTH = .45
MAX_LENGTH = 300.
MAX_SNAPSHOTS = 12
_ID = re.compile(r'editor_[a-f0-9]{16}')


def editor_id(value):
    return isinstance(value, str) and bool(_ID.fullmatch(value))


def _number(n, limit=1050):
    if type(n) not in (int, float) or not math.isfinite(n) or abs(n) > limit:
        raise ValueError('赛道包含无效或超出范围的尺寸')
    return float(n)


def _pair(xy):
    if not isinstance(xy, list) or len(xy) != 2:
        raise ValueError('赛道坐标需要两个米制数值')
    return [_number(v) for v in xy]


def _text(value, limit):
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= limit or any(ord(c) < 32 for c in value):
        raise ValueError('赛道名称或元件名称无效')
    return value.strip()


def checked_primitives(raw, *, preview=False):
    if not isinstance(raw, list) or len(raw)>800 or (not raw and not preview):
        raise ValueError('需要有效的直线或圆弧列表，最多 800 段')
    rows, poses, total = [], [], 0.
    for p in raw:
        if not isinstance(p, dict):
            raise ValueError('无效赛道段')
        row = {'element': _text(p.get('element'), 32), 'kind': p.get('kind')}
        if row['kind'] == 'line':
            a, b = _pair(p.get('a')), _pair(p.get('b'))
            row.update(a=a, b=b)
            length = math.dist(a, b)
            h0 = h1 = math.atan2(b[1]-a[1], b[0]-a[0])
        elif row['kind'] == 'arc':
            c = _pair(p.get('centre'))
            r = _number(p.get('radius'), 8.)
            u, v = [_number(p.get(k), 1e5) for k in ('start_deg', 'end_deg')]
            if r < .5 or not 0 < abs(u-v) <= 360.000001:
                raise ValueError('圆弧半径应为 0.5–8 m，转角不能超过一整圈')
            row.update(centre=c, radius=r, start_deg=u, end_deg=v)
            u, v = math.radians(u), math.radians(v)
            a, b = ([c[0]+r*math.cos(t), c[1]+r*math.sin(t)] for t in (u, v))
            normal = math.copysign(math.pi/2, v-u)
            h0, h1, length = u+normal, v+normal, abs(v-u)*r
        else:
            raise ValueError('只支持直线和圆弧赛道段')
        total += length
        if length < .001 or (not preview and total > MAX_LENGTH+1e-7):
            raise ValueError('赛道段过短或路线总长超过 300 m')
        poses.append((a, b, h0, h1))
        rows.append(row)

    return rows, poses


def zebra_launch(rows, objects, choice=None):
    if choice == {'mode':'road'}:
        return None
    if choice is None:
        first = min(((obj['primitive'], obj['along']) for obj in objects if obj['kind'] == 'zebra'), default=None)
        if first is None:
            return None
        index, along = first
        along -= .40  # Existing maps start on the approach side.
    else:
        if not isinstance(choice, dict) or set(choice) != {'mode','object'} or choice['mode'] != 'zebra':
            raise ValueError('发车方式无效')
        ref = choice['object']
        if type(ref) is not int or not 0 <= ref < len(objects) or objects[ref]['kind'] != 'zebra':
            raise ValueError('选定的发车斑马线不存在')
        index, along = objects[ref]['primitive'], objects[ref]['along']
    while along < 0:
        index = (index - 1) % len(rows)
        along += primitive_length(rows[index])
    x, y, yaw = primitive_pose(rows[index], along)
    return index, along, [x, y, math.remainder(yaw, 2*math.pi)]


def checked_course(data, *, for_storage=False):
    """Independently verify the actual exported lines/arcs, never trust client 'checks'."""
    if not isinstance(data, dict) or data.get('road_width') != WIDTH:
        raise ValueError('拼装赛道的路宽应为 0.45 m')
    name = _text(data.get('name'), 80)
    rows, poses = checked_primitives(data.get('primitives'))
    def heading_error(one, two):
        return abs(math.remainder(one-two, 2*math.pi))

    for previous, following in zip(poses, poses[1:]+poses[:1]):
        if math.dist(previous[1], following[0]) > .000011:
            raise ValueError('元件端点没有闭合，请回编辑器连接后再试跑')
        if heading_error(previous[3], following[2]) > math.radians(.051):
            raise ValueError('元件接头方向不连续，请对齐接口后再试跑')
    start = data.get('start')
    if not isinstance(start, list) or len(start) != 3:
        raise ValueError('缺少发车位置和方向')
    x, y, yaw = _pair(start[:2]) + [_number(start[2], 2*math.pi+1e-5)]
    objects = checked_fixtures(data.get('objects', []), rows, WIDTH)
    choice = data.get('launch')
    launch = zebra_launch(rows, objects, choice)
    at_origin = math.dist((x, y), poses[0][0]) <= .000011 and heading_error(yaw, poses[0][2]) <= math.radians(.051)
    at_zebra = launch is not None and math.dist((x, y), launch[2][:2]) <= .000011 and heading_error(yaw, launch[2][2]) <= math.radians(.051)
    if not (at_zebra or (at_origin and (choice is None or launch is None))):
        raise ValueError('发车点或方向与赛道的起点不一致')
    spec = dict(name=name, road_width=WIDTH, start=[x, y, yaw], primitives=rows)
    if launch:
        if choice is not None or not for_storage:
            spec['start'] = launch[2]
        elif not at_origin:
            # The private shelf hashes route geometry. A derived launch pose is not a new layout.
            spec['start'] = [*poses[0][0], math.remainder(poses[0][2], 2*math.pi)]
    if objects:  # Keep legacy no-fixture track hashes stable.
        spec['objects'] = objects
    if choice is not None:
        spec['launch'] = {'mode':'zebra','object':choice['object']} if launch else {'mode':'road'}
    return spec


class EditorMaps:
    """A bounded private shelf, keyed by content; never opens a client-supplied path."""
    def __init__(self, directory=None):
        override = directory or os.environ.get('GATECAR_EDITOR_MAP_DIR')
        self.directory = Path(override) if override else data_root()/'editor-maps'

    def _files(self):
        candidates = []
        for p in self.directory.glob('editor_*.json'):
            if not editor_id(p.stem):
                continue
            try: candidates.append((p.stat().st_mtime_ns, p))
            except FileNotFoundError: pass
        return [p for _, p in sorted(candidates, reverse=True)]

    def save(self, data):
        spec = checked_course(data, for_storage=True)
        content = json.dumps(spec, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode('utf-8')
        key = 'editor_'+hashlib.sha256(content).hexdigest()[:16]
        self.directory.mkdir(parents=True, exist_ok=True)
        temp = None
        try:
            with tempfile.NamedTemporaryFile(dir=self.directory, prefix='.trial-', delete=False) as f:
                temp = Path(f.name)
                f.write(content)
            os.replace(temp, self.directory/(key+'.json'))
        finally:
            if temp is not None: temp.unlink(missing_ok=True)
        others = [p for p in self._files() if p.stem != key]
        for old in others[MAX_SNAPSHOTS-1:]:
            old.unlink(missing_ok=True)
        return key, spec['name']

    def load(self, key):
        if not editor_id(key):
            raise ValueError('无效的拼装赛道编号')
        try: data = json.loads((self.directory/(key+'.json')).read_bytes())
        except FileNotFoundError as e:
            raise ValueError('这份试跑地图不存在，请回到编辑器重新试跑') from e
        return checked_course(data)

    def remove(self, key):
        if not editor_id(key):
            raise ValueError('只能删除拼装台创建的试跑赛道')
        try:
            (self.directory/(key+'.json')).unlink()
        except FileNotFoundError:
            return False
        return True

    def names(self):
        result = {}
        for p in self._files()[:MAX_SNAPSHOTS]:
            try: result[p.stem] = _text(json.loads(p.read_bytes())['name'], 80)
            except (OSError, ValueError, KeyError, TypeError): pass
        return result


def sample_primitive(p):
    if p['kind'] == 'line':
        a, b = p['a'], p['b']
        return np.linspace(a, b, 1+math.ceil(math.dist(a,b)/.016))
    u, v = map(math.radians, (p['start_deg'], p['end_deg']))
    t = np.linspace(u, v, 1+math.ceil(abs(v-u)*p['radius']/.016))
    return p['centre'] + p['radius']*np.column_stack((np.cos(t), np.sin(t)))


class EditorCourse(Course):
    def __init__(self, key, spec):
        self.kind, self.start = key, spec['start']
        self.markers, self.features, self.targets, self.gates, self.bricks = [], [], [], [], []
        self.elements, self.tags, points = [], [], []
        for p in spec['primitives']:
            tag = p['element']
            segment = sample_primitive(p)
            first = max(0, len(points)-1)
            sample = segment[1:] if points else segment
            points.extend(sample); self.tags.extend([tag]*len(sample))
            self.elements.append(dict(name=tag, first=first, last=len(points)-1))
        self.points = np.asarray(points); self.points[-1] = self.points[0]
        self.ds = np.linalg.norm(np.diff(self.points, axis=0), axis=1)
        self.s = np.r_[0, np.cumsum(self.ds)]; self.length = float(self.s[-1])
        self.start_s, self.start_index = 0., 0
        launch = zebra_launch(spec['primitives'], spec.get('objects', []), spec.get('launch'))
        if launch:
            i, along, self.start = launch
            span = self.elements[i]
            a, b = span['first'], span['last']
            fraction = along / primitive_length(spec['primitives'][i])
            self.start_s = float(self.s[a] + fraction * (self.s[b] - self.s[a]))
            self.start_index = a + round(fraction * (b - a))
        self.gate = dict(centre=self.start[:2], heading=self.start[2])
        for item in spec.get('objects', []):
            i = item['primitive']
            feature, brick = fixture_geometry(spec['primitives'][i], item, WIDTH)
            self.features.append(feature)
            if brick is not None:
                self.bricks.append(brick)
            elif item['kind'] == 'ramp':
                span = self.elements[i]
                start = self.s[span['first']] + item['along'] - feature['length']/2
                lo, hi = np.searchsorted(self.s, [start, start + feature['length']])
                self.tags[lo:hi] = [feature['name']] * (hi - lo)
        self.tree = cKDTree(self.points)
        self.road = LineString(self.points).buffer(WIDTH/2, quad_segs=16)
        shapely.prepare(self.road)
        x0, y0, x1, y1 = self.road.bounds
        self.source = dict(title=spec['name'], floor_color='#374373', assumed_width_m=WIDTH,
                           board_m=[x1-x0+1.1, y1-y0+1.1], board_centre_m=[(x0+x1)/2, (y0+y1)/2])

    def locate(self, xy, progress=None):
        if progress is None and math.dist(xy, self.start[:2]) < 1e-7:
            return self.start_s, 0., self.start_index
        return super().locate(xy, progress)

    def locate_start(self, xy):
        if not any(feature['kind'] == 'zebra' for feature in self.features):
            return super().locate_start(xy)
        # A lateral launch offset still belongs to the chosen branch at a crossing.
        return self.start_s, math.dist(xy, self.start[:2]), self.start_index

    def is_road(self, xy, width, gap):
        p = np.asarray(xy)
        return shapely.contains_xy(self.road, p[...,0], p[...,1])

    def element(self, progress, index):
        tag = self.tags[index]
        if tag == '十字圆环':  # The outer 270° arc is a bend between two straight crossings.
            return tag, 1
        return tag, (2 if '十字' in tag else 4 if '左圆环' in tag else 7 if '右圆环' in tag else 1 if '弯' in tag or tag == '坡道' else 0)

    def payload(self):
        result = super().payload()
        result.update(gates=[], road_polygon=[list(self.road.exterior.coords)]+[list(ring.coords) for ring in self.road.interiors],
                      dimensions_status='用户拼装的米制赛道，路宽 0.45 m')
        return result
