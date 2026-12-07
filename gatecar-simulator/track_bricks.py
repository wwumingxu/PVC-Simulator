"""Fixed red bricks: one geometry for the scene, camera and planar body contact."""
import math

import numpy as np
from shapely.geometry import LineString, Point, Polygon
from terrain_camera import clip_ray_slab


class Brick:
    length, width, height = .240, .115, .053  # metres; long axis follows the straight
    color = '#ae5039'

    def __init__(self, name, xy, heading):
        self.name = name
        self.x, self.y = map(float, xy)
        self.heading = heading
        self.c, self.s = math.cos(heading), math.sin(heading)

    def feature(self):
        return dict(kind='brick', name=self.name, centre=[self.x, self.y], heading=self.heading,
                    length=self.length, width=self.width, height=self.height, color=self.color)

    def touches_car(self, x, y, yaw):
        # Same 400 × 190 mm body envelope used for the gate opening.
        dx, dy = x-self.x, y-self.y
        if dx*dx+dy*dy > (.222+.134)**2:
            return False
        u, v = self.c*dx+self.s*dy, -self.s*dx+self.c*dy
        a, b = math.cos(yaw-self.heading), math.sin(yaw-self.heading)
        l, w = self.length/2, self.width/2
        return (abs(u) <= l+.20*abs(a)+.095*abs(b) and abs(v) <= w+.20*abs(b)+.095*abs(a)
                and abs(u*a+v*b) <= .20+l*abs(a)+w*abs(b)
                and abs(-u*b+v*a) <= .095+l*abs(b)+w*abs(a))

    def obscure(self, white, gx, gy, eye_x, eye_y, eye_h, surface_z=None):
        """Test the ray segment between brick-top height and the ground for box intersection."""
        if surface_z is not None:
            # A ramp may intercept the ray above or in front of the brick.
            keep = white & (np.minimum(surface_z, eye_h) <= self.height)
            rows, cols = np.nonzero(keep)
            if not len(rows): return
            dx, dy = gx[keep]-eye_x, gy[keep]-eye_y
            ox, oy = eye_x-self.x, eye_y-self.y
            enter, leave = np.zeros_like(dx), np.ones_like(dx)
            for origin, direction, low, high in (
                (self.c*ox+self.s*oy, self.c*dx+self.s*dy, -self.length/2, self.length/2),
                (-self.s*ox+self.c*oy, -self.s*dx+self.c*dy, -self.width/2, self.width/2),
                (eye_h, surface_z[keep]-eye_h, 0., self.height)):
                clip_ray_slab(enter, leave, origin, direction, low, high)
            hit = enter <= leave
            white[rows[hit], cols[hit]] = False
            return
        # Ground endpoints of rays that can hit the box lie within the joint
        # bounds of its footprint and its top face projected onto the ground.
        k = self.height/(eye_h-self.height)  # camera height minimum is 0.10 m
        project_x, project_y = (self.x-eye_x)*k, (self.y-eye_y)*k
        l, w = self.length/2, self.width/2
        ex, ey = l*abs(self.c)+w*abs(self.s), l*abs(self.s)+w*abs(self.c)
        left, right = min(-ex, project_x-ex*(1+k)), max(ex, project_x+ex*(1+k))
        low, high = min(-ey, project_y-ey*(1+k)), max(ey, project_y+ey*(1+k))
        rows, cols = np.nonzero(white & (gx>=self.x+left) & (gx<=self.x+right)
                                & (gy>=self.y+low) & (gy<=self.y+high))
        if not len(rows):
            return
        x, y = gx[rows,cols]-self.x, gy[rows,cols]-self.y
        u, v = self.c*x+self.s*y, -self.s*x+self.c*y
        ox, oy = eye_x-self.x, eye_y-self.y
        half = .5*self.height/eye_h
        du, dv = (self.c*ox+self.s*oy-u)*half, (-self.s*ox+self.c*oy-v)*half
        # Separating axes of a 2D segment and an axis-aligned rectangle:
        # two box normals and the normal of the projected ray.
        hits = ((abs(u+du)<=l+abs(du)) & (abs(v+dv)<=w+abs(dv))
                & (abs(u*dv-v*du)<=l*abs(dv)+w*abs(du)))
        white[rows[hits],cols[hits]] = False


def weave_brick(world, white, points, pick):
    if pick is None:
        return Brick('红砖',world((635,83))+[0,.104+Brick.width/2],0.)
    click=Point(pick)
    if not white.covers(click):raise ValueError('请在白道上点选砖块位置')
    route=LineString(points)
    s=route.project(click)
    centre=np.asarray(route.interpolate(s).coords[0])
    # Wrap at the start line so placement works on either side of it.
    tangent=np.array(route.interpolate((s+.012)%route.length).coords[0])-route.interpolate((s-.012)%route.length).coords[0]
    tangent/=np.linalg.norm(tangent)
    normal=np.array([-tangent[1],tangent[0]])
    side=1 if (np.asarray(pick)-centre)@normal>=0 else -1
    # Slide slightly across the lane when needed on a curve. Check the whole
    # rectangle against the entire centreline, including crossing branches.
    requested=abs((np.asarray(pick)-centre)@normal)
    offsets=sorted(np.arange(.1576,.33,.0008),key=lambda o:abs(o-requested))
    for offset in offsets:
        pos=centre+normal*side*offset
        foot=Polygon([pos+i*Brick.length/2*tangent+j*Brick.width/2*normal
                      for i,j in ((1,1),(-1,1),(-1,-1),(1,-1))])
        if white.covers(foot) and route.distance(foot)>=.10:
            return Brick('红砖',pos,math.atan2(tangent[1],tangent[0]))
    raise ValueError('此处不能整块放入白道并距中线 10 cm，请换一处或点另一侧')
