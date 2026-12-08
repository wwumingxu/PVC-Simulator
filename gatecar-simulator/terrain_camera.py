"""Contact pitch and camera-ray intersection on the simulator's raised PVC surface."""
import math
import numpy as np
from ramp_profile import RoundedRamp


def clip_ray_slab(enter, leave, origin, direction, low, high):
    """Intersect a batch of ray parameter intervals with one axis of a box."""
    moving = abs(direction) > 1e-12
    t0 = np.divide(low-origin, direction, out=np.full_like(direction, -np.inf), where=moving)
    t1 = np.divide(high-origin, direction, out=np.full_like(direction, np.inf), where=moving)
    np.maximum(enter, np.minimum(t0,t1), out=enter)
    np.minimum(leave, np.maximum(t0,t1), out=leave)
    if origin < low or origin > high: leave[~moving] = -1.


class Terrain:
    def __init__(self,features):
        self.ramps = []
        self.rounded = {}
        self.zebras = []
        for f in features:
            if f['kind'] == 'zebra':
                self.zebras.append((*f['centre'], math.cos(f['heading']), math.sin(f['heading']),
                                    f['length']/2, f['width']/2, f['stripe_width'], f['stripe_width']+f['gap']))
                continue
            if f['kind'] != 'ramp': continue
            ramp = (*f['centre'], math.cos(f['heading']), math.sin(f['heading']), f['length']/2, f['width']/2, f['height'])
            self.ramps.append(ramp)
            if f.get('profile') == 'trapezoid':
                profile = RoundedRamp(f)
                self.rounded[ramp] = profile, profile.section()

    def paint_zebras(self, visible, gx, gy):
        """Dark tape at the ray's visible surface hit; it never changes road contact."""
        for cx,cy,cs,sn,half_length,half_width,stripe_width,pitch in self.zebras:
            dx,dy=gx-cx,gy-cy
            band=visible & (np.abs(dx*cs+dy*sn)<=half_length)
            if not band.any():continue
            # Measure across the band from the outer edge of its first strip.
            v=half_width-dx[band]*sn+dy[band]*cs
            ink=(v>=0) & (v<=2*half_width) & (np.remainder(v,pitch)<=stripe_width)
            visible[band] &= ~ink

    def height(self,x,y):
        for ramp in self.ramps:
            cx,cy,cs,sn,hl,hw,h = ramp
            dx,dy=x-cx,y-cy
            if abs(dx)>hl+hw or abs(dy)>hl+hw:continue
            u=dx*cs+dy*sn
            if abs(u)<hl and abs(-dx*sn+dy*cs)<=hw:
                if ramp in self.rounded: return self.rounded[ramp][0].elevation(u)
                return h*(1+math.cos(math.pi*u/hl))/2
        return 0.

    def chassis(self,x,y,cs,sn,wheelbase):
        half=wheelbase/2
        front=self.height(x+half*cs,y+half*sn);rear=self.height(x-half*cs,y-half*sn)
        return (front+rear)/2,math.atan2(front-rear,wheelbase)

    def project(self,x,y,cs,sn,wheelbase,height,rays,flat):
        if self.rounded:
            gx,gy,_,ox,oy,oz = self.project_rounded(x,y,cs,sn,wheelbase,height,rays)
            return gx,gy,ox,oy,oz
        z,pitch=self.chassis(x,y,cs,sn,wheelbase)
        cp,sp=math.cos(pitch),math.sin(pitch)
        ox=x+cs*(.145*cp-height*sp);oy=y+sn*(.145*cp-height*sp)
        oz=z+.145*sp+height*cp
        dx,dy,dz=rays
        if not pitch and not z:
            gx=x+flat[:,:,0]*cs-flat[:,:,1]*sn;gy=y+flat[:,:,0]*sn+flat[:,:,1]*cs
        else:
            forward=cp*dx-sp*dz
            rz=sp*dx+cp*dz
            t=np.divide(-oz,rz,out=np.full_like(rz,np.nan),where=rz<-.01)
            gx=ox+t*(cs*forward-sn*dy);gy=oy+t*(sn*forward+cs*dy)
        # A ramp can only obscure a ray between its intersections with z=h
        # and z=0. Find the first surface contact there, not a top-down label.
        for cx,cy,rc,rs,hl,hw,h in self.ramps:
            if (cx-x)*cs+(cy-y)*sn < -hl-hw-.3:continue
            rz=sp*dx+cp*dz
            positive=np.isfinite(gx)&(rz<-.01)
            # Entire span at the ramp's elevation; retain only rays that can
            # intersect its bounding box in ramp coordinates.
            u=(gx-cx)*rc+(gy-cy)*rs;v=-(gx-cx)*rs+(gy-cy)*rc
            scale=min(1.,h/max(oz,1e-5))
            u1=u+scale*((ox-cx)*rc+(oy-cy)*rs-u)
            v1=v+scale*(-(ox-cx)*rs+(oy-cy)*rc-v)
            keep=positive&(np.minimum(u,u1)<=hl)&(np.maximum(u,u1)>=-hl)&(np.minimum(v,v1)<=hw)&(np.maximum(v,v1)>=-hw)
            if not keep.any():continue
            uf,vf=u[keep],v[keep];du,dv=u1[keep]-uf,v1[keep]-vf
            lo=np.zeros_like(uf);hi=np.ones_like(uf)
            for _ in range(7):
                fraction=(lo+hi)*.5
                uu=uf+fraction*du;vv=vf+fraction*dv
                terrain=np.where((abs(uu)<=hl)&(abs(vv)<=hw),h*(1+np.cos(np.pi*uu/hl))/2,0)
                below=oz*scale*fraction<terrain
                lo=np.where(below,fraction,lo);hi=np.where(below,hi,fraction)
            gx[keep]+=lo*scale*(ox-gx[keep]);gy[keep]+=lo*scale*(oy-gy[keep])
        return gx,gy,ox,oy,oz

    def project_rounded(self, x, y, cs, sn, wheelbase, height, rays):
        """Nearest visible hit, including side faces and rays above the ground horizon."""
        z, pitch = self.chassis(x, y, cs, sn, wheelbase)
        cp, sp = math.cos(pitch), math.sin(pitch)
        ox, oy = x+cs*(.145*cp-height*sp), y+sn*(.145*cp-height*sp)
        oz = z+.145*sp+height*cp
        dx, dy, dz = rays
        forward = cp*dx-sp*dz
        vx, vy, vz = cs*forward-sn*dy, sn*forward+cs*dy, sp*dx+cp*dz
        nearest = np.divide(-oz, vz, out=np.full_like(vz, np.inf), where=vz < -1e-10)
        # Downward-facing images have a finite ground footprint. Ramps beyond
        # its world bounds cannot occlude any ray before it meets the ground.
        view = None
        if np.isfinite(nearest).all():
            xg, yg = ox+nearest*vx, oy+nearest*vy
            view = min(ox,xg.min()), max(ox,xg.max()), min(oy,yg.min()), max(oy,yg.max())
        for ramp, (profile, section) in self.rounded.items():
            cx, cy, rc, rs, hl, hw, h = ramp
            if view:
                ex, ey = hl*abs(rc)+hw*abs(rs), hl*abs(rs)+hw*abs(rc)
                if cx+ex < view[0] or cx-ex > view[1] or cy+ey < view[2] or cy-ey > view[3]: continue
            u0, v0 = (ox-cx)*rc+(oy-cy)*rs, -(ox-cx)*rs+(oy-cy)*rc
            du, dv = vx*rc+vy*rs, -vx*rs+vy*rc
            # Clip to the horizontal footprint and vertical extent first. Only
            # the remaining pixels need intersections with the surface strips.
            enter, leave = np.zeros_like(vz), nearest.copy()
            for origin, direction, low, high in ((u0,du,-hl,hl),(v0,dv,-hw,hw),(oz,vz,0.,h)):
                clip_ray_slab(enter, leave, origin, direction, low, high)
            keep = (enter <= leave) & np.isfinite(enter)
            if not np.any(keep): continue
            a, b, ud, zd = enter[keep], leave[keep], du[keep], vz[keep]
            hit = np.where(oz+a*zd <= profile.elevation(u0+a*ud)+1e-10, a, nearest[keep])
            for (u1,z1),(u2,z2) in zip(section,section[1:]):
                if u2-u1 <= 1e-12: continue
                slope = (z2-z1)/(u2-u1)
                denom = zd-slope*ud
                t = np.divide(z1+slope*(u0-u1)-oz, denom, out=np.full_like(zd,-1.), where=abs(denom)>1e-12)
                u = u0+t*ud
                surface = (t >= a-1e-10) & (t <= b+1e-10) & (u >= u1-1e-10) & (u <= u2+1e-10)
                hit = np.where(surface, np.minimum(hit,t), hit)
            nearest[keep] = hit
        nearest[~np.isfinite(nearest)] = np.nan
        return ox+nearest*vx, oy+nearest*vy, oz+nearest*vz, ox, oy, oz
