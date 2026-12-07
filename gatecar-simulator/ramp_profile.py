"""Metric longitudinal profile of a symmetric, circularly filleted PVC ramp."""
import math

import numpy as np


def rounded_ramp_length(height, angle_deg, radius, platform):
    if not all(type(v) in (int, float) and math.isfinite(v) for v in (height, angle_deg, radius, platform)):
        raise ValueError('坡道尺寸必须是有限数值')
    if height <= 0 or platform <= 0:
        raise ValueError('坡道高度和平台长度必须大于零')
    if not 0 < angle_deg <= 30:
        raise ValueError('坡道斜面角度必须大于 0° 且不超过 30°')
    if radius < .10:
        raise ValueError('坡道过渡圆弧半径不得小于 10 cm')
    angle = math.radians(angle_deg)
    if height < 4 * math.sin(angle/2)**2 * radius - 1e-12:
        raise ValueError('坡道高度不足以容纳指定角度和半径的两段过渡圆弧')
    tangent = math.tan(angle)
    length = 2 * (height/tangent + 2 * math.tan(angle/2) * radius) + platform if tangent else math.inf
    if not math.isfinite(length):
        raise ValueError('坡道所需直道长度过大')
    return length


class RoundedRamp:
    def __init__(self, feature):
        self.height = feature['height']
        self.radius = feature['radius']
        self.platform = feature['platform']
        self.angle = math.radians(feature['angle_deg'])
        self.length = rounded_ramp_length(self.height, feature['angle_deg'], self.radius, self.platform)
        self.run = (self.length - self.platform)/2
        self.fillet_x = self.radius * math.sin(self.angle)
        self.fillet_z = 2 * math.sin(self.angle/2)**2 * self.radius
        self.gradient = math.tan(self.angle)

    def elevation(self, u):
        """Surface height at horizontal station u, measured from the plateau centre."""
        x = self.length/2 - abs(u)
        if np.ndim(u) == 0:
            if x <= 0: return 0.
            if x >= self.run: return self.height
            bend = min(x, self.run - x)
            if bend >= self.fillet_x: return self.fillet_z + (x-self.fillet_x)*self.gradient
            rise = bend * (bend/self.radius) / (1 + math.sqrt(max(0., 1-(bend/self.radius)**2)))
            return rise if x < self.run/2 else self.height-rise
        bend = np.clip(np.minimum(x, self.run-x), 0, self.fillet_x)
        rise = bend * (bend/self.radius) / (1 + np.sqrt(np.maximum(0., 1-(bend/self.radius)**2)))
        return np.where(x < self.fillet_x, rise, np.where(x >= self.run-self.fillet_x, self.height-rise,
                        self.fillet_z+(x-self.fillet_x)*self.gradient))

    def section(self):
        """Polyline for both drawing and ray casting, with chord error below 0.25 mm."""
        segments = max(2, math.ceil(self.angle / min(math.radians(5), math.sqrt(.002/self.radius))))
        toes = [self.radius*math.sin(i*self.angle/segments) for i in range(segments+1)]
        ascent = toes + [self.run-x for x in reversed(toes)]
        stations = sorted(set(x-self.length/2 for x in ascent) | set(self.length/2-x for x in ascent))
        return [(u, self.elevation(u)) for u in stations]
