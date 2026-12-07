"""Independent finish judge. Its data are never sent to a controller."""
import math
import numpy as np


class OrderedRoute:
    """Every 18 cm, cross the chosen branch in its forward direction, inside the lane."""
    def __init__(self, course, start_s, laps, width, x, y):
        points=np.asarray(course.points)
        edges=np.diff(points,axis=0)
        length=np.linalg.norm(edges,axis=1)
        good=length>1e-8
        a,edges,length=points[:-1][good],edges[good],length[good]
        s=np.r_[0.,np.cumsum(length)]
        n=math.ceil(s[-1]/.18)
        # Leave 3 cm for the discretisation of the simulator's finish line.
        d=np.minimum(s[-1]*np.arange(1,n+1)/n,s[-1]-.03)
        at=(start_s+d)%s[-1]
        seg=np.minimum(np.searchsorted(s[1:],at),len(length)-1)
        axis=edges[seg]/length[seg,None]
        xy=a[seg]+axis*(at-s[seg])[:,None]
        self.gates=[tuple(map(float,(*p,*v))) for p,v in zip(xy,axis)]
        self.total=n*laps;self.hit=0;self.half=width/2
        self.previous=(x,y)

    def record(self,x,y):
        px,py=self.previous
        self.previous=(x,y)
        while self.hit<self.total:
            gx,gy,ux,uy=self.gates[self.hit%len(self.gates)]
            b=(px-gx)*ux+(py-gy)*uy
            e=(x-gx)*ux+(y-gy)*uy
            if b>1e-7 or e< -1e-7 or e-b<1e-8:break
            f=min(1.,max(0.,-b/(e-b)))
            if abs((py-gy+f*(y-py))*ux-(px-gx+f*(x-px))*uy)>self.half+1e-5:break
            self.hit+=1
