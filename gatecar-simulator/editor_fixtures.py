"""Resolve editor placements from route-local metres to simulator geometry."""
import math
from itertools import accumulate

import numpy as np
import shapely
from shapely.geometry import LineString, Polygon

from ramp_profile import rounded_ramp_length
from track_bricks import Brick


EPS = 1e-6  # metre tolerance for exported floating-point geometry


def _numeric(row, key):
    n = row.get(key)
    if type(n) not in (int, float) or not -1e308 <= n <= 1e308:
        raise ValueError('设施参数必须是有限的数值')
    return float(n)


def placement(raw, index_key, part_count):
    """Common schema for a draft's local part or an exported route primitive."""
    if not isinstance(raw, dict) or raw.get('kind') not in ('ramp', 'brick', 'zebra'):
        raise ValueError('不支持的赛道设施类型')
    i = raw.get(index_key)
    if type(i) is not int or not 0 <= i < part_count:
        raise ValueError('设施所在赛道段无效')
    along = _numeric(raw, 'along')
    if along < -EPS:
        raise ValueError('设施位置超出赛道段')
    item = {'kind': raw['kind'], index_key: i, 'along': along}
    if item['kind'] == 'ramp':
        item.update((k, _numeric(raw, k)) for k in ('height', 'angle', 'radius', 'platform'))
        rounded_ramp_length(item['height'], item['angle'], item['radius'], item['platform'])
    elif item['kind'] == 'brick':
        item['offset'] = _numeric(raw, 'offset')
    return item


def primitive_length(p):
    if p['kind'] == 'line':
        return math.dist(p['a'], p['b'])
    return abs(math.radians(p['end_deg'] - p['start_deg'])) * p['radius']


def primitive_pose(p, along):
    if p['kind'] == 'line':
        dx, dy = (b - a for a, b in zip(p['a'], p['b']))
        heading = math.atan2(dy, dx)
        return (p['a'][0] + math.cos(heading) * along,
                p['a'][1] + math.sin(heading) * along, heading)
    turn = math.copysign(1, p['end_deg'] - p['start_deg'])
    angle = math.radians(p['start_deg']) + turn * along / p['radius']
    cx, cy = p['centre']
    return (cx + p['radius'] * math.cos(angle), cy + p['radius'] * math.sin(angle),
            angle + turn * math.pi / 2)


def fixture_geometry(p, item, width):
    x, y, heading = primitive_pose(p, item['along'])
    if item['kind'] == 'zebra':
        count, stripe_width, gap = 9, .025, .025
        return dict(kind='zebra', name='发车斑马线', centre=[x,y], heading=heading, length=.10,
                    width=count*stripe_width+(count-1)*gap, stripe_count=count, stripe_width=stripe_width,
                    gap=gap, color='#141414'), None
    if item['kind'] == 'brick':
        offset = item['offset']
        centre = [x - math.sin(heading) * offset, y + math.cos(heading) * offset]
        brick = Brick('红砖', centre, heading)
        return brick.feature(), brick
    length = rounded_ramp_length(item['height'], item['angle'], item['radius'], item['platform'])
    return dict(kind='ramp', name='坡道', profile='trapezoid', centre=[x, y], heading=heading,
                length=length, width=width, height=item['height'], angle_deg=item['angle'],
                radius=item['radius'], platform=item['platform']), None


def _footprint(feature):
    x, y = feature['centre']
    c, s = math.cos(feature['heading']), math.sin(feature['heading'])
    l, w = feature['length']/2, feature['width']/2
    return Polygon([(x + c*u - s*v, y + s*u + c*v) for u, v in ((l,w),(-l,w),(-l,-w),(l,-w))])


def _centreline(primitives):
    segments = []
    for p in primitives:
        if p['kind'] == 'line':
            points = np.array([p['a'], p['b']])
        else:
            # A 0.5 m bend at the road edge leaves only micrometres of placement
            # tolerance for some bricks. Bound each arc's sagitta below 0.5 µm.
            u, v = map(math.radians, (p['start_deg'], p['end_deg']))
            step = math.sqrt(4 * EPS / p['radius'])
            t = np.linspace(u, v, 1 + math.ceil(abs(v-u) / step))
            points = p['centre'] + p['radius'] * np.column_stack((np.cos(t), np.sin(t)))
        segments.append(points if not segments else points[1:])
    return LineString(np.concatenate(segments))


def checked_fixtures(raw, primitives, width):
    if not isinstance(raw, list):
        raise ValueError('赛道设施应为列表')
    if not raw:
        return []
    items = [placement(row, 'primitive', len(primitives)) for row in raw]
    lengths = [primitive_length(p) for p in primitives]
    starts = list(accumulate(lengths, initial=0.))
    route = road = None
    if any(item['kind'] == 'brick' for item in items):
        route = _centreline(primitives)
        road = route.buffer(width/2 + EPS, quad_segs=64)
        shapely.prepare(road)
    brick_positions, occupied = [], []
    for item in items:
        i, along = item['primitive'], item['along']
        if along > lengths[i] + EPS:
            raise ValueError('设施位置超出赛道段')
        if item['kind'] == 'brick' and abs(item['offset']) > width/2 + EPS:
            raise ValueError('红砖横向位置超出白道')
        feature, brick = fixture_geometry(primitives[i], item, width)
        if brick is None:
            if primitives[i]['kind'] != 'line' or primitives[i]['element'] != '直道':
                raise ValueError(f"{feature['name']}只可放在直道上")
            half = feature['length']/2
            if along - half < -EPS or along + half > lengths[i] + EPS:
                raise ValueError(f"{feature['name']}必须完整放在同一段直道内")
        foot = _footprint(feature)
        if brick is not None:
            if not road.covers(foot) or route.distance(foot) < .10 - EPS:
                raise ValueError('红砖须整块在白道内，最近边缘距赛道中心线至少 10 cm')
            half = Brick.length/2
            p = primitives[i]
            if p['kind'] == 'arc':
                # On a bend the inner two corners subtend the largest angle.
                turn = math.copysign(1, p['end_deg'] - p['start_deg'])
                inner = p['radius'] - turn * item['offset'] - Brick.width/2
                half = p['radius'] * math.atan2(half, inner)
            brick_positions.append((starts[i] + along, half))
        occupied.append(foot)
    if len(brick_positions) > 1:
        brick_positions.sort()
        first, half = brick_positions[0]
        next_positions = brick_positions[1:] + [(first + starts[-1], half)]
        if any(b - a - ha - hb < 1.0 - EPS for (a, ha), (b, hb) in zip(brick_positions, next_positions)):
            raise ValueError('相邻红砖沿行车路线的前后净间隔须至少 1 m')
    if len(occupied) > 1:
        tree = shapely.STRtree(occupied)
        for i, foot in enumerate(occupied):
            for j in tree.query(foot):
                if j < i and foot.buffer(-EPS).intersects(occupied[j]):
                    raise ValueError('赛道设施的占地不能重叠')
    return items
