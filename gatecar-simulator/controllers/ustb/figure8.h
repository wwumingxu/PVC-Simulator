/* Geometry measured from white/dark transitions in USTB's original 80x60
   camera, aligned across exposures by encoders and gyro. The race instruction
   enables islands; the image decides whether there are one or two. */
#define F8_PI 3.141592653589793
typedef struct {double x,y,r,score;int arc_bins;} Circle8;
typedef struct {double x,y;} P8;
#define F8_FRAMES 10
#define F8_EDGES 42
static struct {
    int requested,active,stable,phase,mode,side,seen_mode,seen_side;
    int arc_side,arc_hits,arc_frame;
    double arc_x,arc_y,arc_ux,arc_uy,arc_r;
    double height,pitch,f,lane,row_x[60],row_m[60],cooldown;
    double radius,px,py,heading,station,seen_x,seen_y;
    P8 cloud[F8_FRAMES][2][F8_EDGES];
    int counts[F8_FRAMES][2],frame,last_evidence;
    uint8_t masks[F8_FRAMES][4800];
    double vx[F8_FRAMES],vy[F8_FRAMES],vc[F8_FRAMES],vs[F8_FRAMES];
    double ox,oy,oa;
    GateCarPathV1 line;
} f8;
GATECAR_EXPORT void gatecar_request_figure8_v1(int on){f8.requested=on;}
static int lens8(double h,double pitch,double f,double width){
    /* Discard pending image evidence along with its frame clock. An already
       confirmed metric orbit and its encoder/gyro pose remain meaningful. */
    int changed=f8.height!=h || f8.pitch!=pitch || f8.f!=f || f8.lane!=width;
    if(changed){
        f8.frame=f8.stable=f8.last_evidence=f8.arc_frame=f8.arc_hits=f8.arc_side=0;
        memset(f8.counts,0,sizeof(f8.counts));
    }
    f8.height=h;f8.pitch=pitch;f8.f=f;f8.lane=width;
    for(int r=0;r<60;r++){
        double v=(r+.5-30)/f,d=sin(pitch)+v*cos(pitch);
        f8.row_m[r]=d>.01?h/(d*f):0;
        f8.row_x[r]=.145+f8.row_m[r]*f*(cos(pitch)-v*sin(pitch));
    }
    return changed;
}
static Circle8 island8(const P8 *p,int n,int side){
    Circle8 best={0};if(n<8)return best;
    unsigned seed=9173;
    for(int t=0;t<480;t++){
        int idx[3];for(int m=0;m<3;m++){seed=1664525*seed+1013904223;idx[m]=(seed>>8)%n;}
        int i=idx[0],j=idx[1],k=idx[2];
        double ax=p[j].x-p[i].x,ay=p[j].y-p[i].y,bx=p[k].x-p[i].x,by=p[k].y-p[i].y;
        double det=2*(ax*by-ay*bx);
        if(fabs(det)<.0008)continue;
        double aa=ax*ax+ay*ay,bb=bx*bx+by*by;
        double u=(aa*by-ay*bb)/det,v=(ax*bb-aa*bx)/det;
        Circle8 c={p[i].x+u,p[i].y+v,hypot(u,v),0,0};
        if(c.r<.50*f8.lane||c.r>2.25*f8.lane||c.y*side<.18||c.x<-.23||c.x>1.45)continue;
        int hits=0;double lo=10,hi=-10,err=0;
        for(int m=0;m<n;m++){
            double dx=p[m].x-c.x,dy=p[m].y-c.y,e=fabs(dx*dx+dy*dy-c.r*c.r)/(2*c.r);
            if(e>.012||dy*side>0)continue;
            hits++;lo=fmin(lo,p[m].x);hi=fmax(hi,p[m].x);err+=e;
        }
        if(hits<12||hi-lo<.23)continue;
        c.score=hits+(hi-lo)-8*err;
        if(c.score>best.score)best=c;
    }
    if(best.score){
        /* A few short straight segments can agree with a large-radius circle
           near its tangent. Demand a continuous span of measured arc, not a
           high count from repeatedly seeing the same straight pixels. */
        int bins[13]={0};
        for(int i=0;i<n;i++){
            const double dx=p[i].x-best.x,dy=p[i].y-best.y;
            if(dy*side>=0||fabs(hypot(dx,dy)-best.r)>.014)continue;
            const int b=(int)floor((dx/best.r+1.)*6);
            if(b>=0&&b<13)bins[b]++;
        }
        int run=0;
        for(int i=0;i<13;i++){
            run=bins[i]>=2?run+1:0;
            if(run>best.arc_bins)best.arc_bins=run;
        }
    }
    return best;
}
static int pixel8(int slot,double x,double y){
    x-=f8.vx[slot];y-=f8.vy[slot];
    double u=f8.vc[slot]*x+f8.vs[slot]*y-.145,v=-f8.vs[slot]*x+f8.vc[slot]*y;
    double sp=sin(f8.pitch),cp=cos(f8.pitch),z=u*cp+f8.height*sp;
    if(z<=.01)return -1;
    int c=(int)floor(40-f8.f*v/z),r=(int)floor(30+f8.f*(f8.height*cp-u*sp)/z);
    return c>=0&&c<80&&r>=0&&r<60?(f8.masks[slot][r*80+c]>=128):-1;
}
/* A tangent fitted to a straight edge is not an island. Require actual
   dark-inside / white-outside samples at several bearings, including its
   forward or rear crown. Ignore bearings outside the recent camera views. */
static int verify8(Circle8 c,int partial){
    int good=0,bad=0,crown=0;double oc=cos(f8.oa),os=sin(f8.oa);
    for(int a=0;a<36;a++){
        double angle=2*F8_PI*a/36,dx=cos(angle),dy=sin(angle);
        double x1=c.x+(c.r-.09)*dx,y1=c.y+(c.r-.09)*dy,x2=c.x+(c.r+.13)*dx,y2=c.y+(c.r+.13)*dy;
        int votes=0,n=0;
        for(int k=0;k<F8_FRAMES && k<f8.frame;k+=1){
            int inside=pixel8(k,f8.ox+oc*x1-os*y1,f8.oy+os*x1+oc*y1),outside=pixel8(k,f8.ox+oc*x2-os*y2,f8.oy+os*x2+oc*y2);
            if(inside<0||outside<0)continue;
            n++;votes+=inside==0 && outside==1;
        }
        if(n){if(votes*2>n){good++;if(fabs(dx)>.85)crown++;}else bad++;}
    }
    return good>=5*bad && (partial?good>=6:(good>=8 && crown>=1));
}
static int local_pixel8(int k,double x,double y,double co,double si){
    return pixel8(k,f8.ox+co*x-si*y,f8.oy+si*x+co*y);
}
static int branch8(double fx,double fy,double ux,double uy,double r,int side,double oc,double os){
    /* At the tangent a probe just outside the normal lane sees the dark
       island. Farther along the same offset it must see the white shoulder
       curling around the island. A single uninterrupted straight fails. */
    const double offset=.5*f8.lane+.085;
    const double offset_x=-side*uy*offset,offset_y=side*ux*offset;
    const double s=sqrt(fmax(.01,2*r*.085-.085*.085))*1.45;
    int middle=0,outer=0;
    for(int k=0;k<F8_FRAMES&&k<f8.frame;k+=2){
        middle+=local_pixel8(k,fx+offset_x,fy+offset_y,oc,os)==0;
        outer+=local_pixel8(k,fx+ux*s+offset_x,fy+uy*s+offset_y,oc,os)==1;
    }
    return middle>=1&&outer>=1;
}
/* Beyond the island's curved shoulder the original straight has to resume.
   A 90-degree bend may fit an inner arc and a short outer tangent equally
   well, but cannot show a straight exit flanked by dark floor on both sides. */
static int outlet8(double fx,double fy,double ux,double uy,double radius,double oc,double os){
    const double nx=-uy,ny=ux,half=.5*f8.lane;
    int confirmed=0;
    for(double d=radius+.12;d<=radius+.42;d+=.06){
        double x=fx+d*ux,y=fy+d*uy;int seen=0,good=0;
        for(int k=0;k<F8_FRAMES&&k<f8.frame;k+=2){
            const double probes[5]={-half-.075,-half*.60,0,half*.60,half+.075};
            int ok=1,visible=1;
            for(int i=0;i<5;i++){
                int b=local_pixel8(k,x+nx*probes[i],y+ny*probes[i],oc,os);
                if(b<0){visible=0;break;}
                if(b!=(i!=0&&i!=4)){ok=0;break;}
            }
            if(visible){seen++;good+=ok;}
        }
        if(seen&&good*2>seen)confirmed++;
    }
    return confirmed>=2;
}
/* The other side of a single island is one continuous, straight road
   boundary. Measure this wall on BOTH sides of the tangent station. Neither
   a usual bend nor the second island of a figure eight has that wall. */
static int single8(Circle8 c,int side,double *x,double *y,double *co,double *si){
    if(!c.score || c.arc_bins<6 || !verify8(c,1))return 0;
    double oc=cos(f8.oa),os=sin(f8.oa),best=-1e6,R=c.r+f8.lane*.5;
    for(int a=-42;a<=42;a+=3){
        const double theta=a*F8_PI/180.,ux=cos(theta),uy=sin(theta),nx=-uy,ny=ux;
        const double fx=c.x-side*R*nx,fy=c.y-side*R*ny;
        if(fx<.17||fx>.98||fabs(fy)>.27)continue;
        const double edge_x=fx-side*f8.lane*.5*nx,edge_y=fy-side*f8.lane*.5*ny;
        int good=0,bad=0;double lo=1,hi=-1,error=0.;
        for(int j=-6;j<=6;j++){
            const double s=j*.09,sx=edge_x+s*ux,sy=edge_y+s*uy;
            int inside=0,outside=0,observed=0;double residual=0;
            for(int k=0;k<F8_FRAMES&&k<f8.frame;k+=2){
                int lit=local_pixel8(k,sx+side*.05*nx,sy+side*.05*ny,oc,os);
                int dark=local_pixel8(k,sx-side*.05*nx,sy-side*.05*ny,oc,os);
                if(lit<0||dark<0)continue;
                inside+=lit;outside+=!dark;observed++;
                // Two extra samples nearer the proposed wall give a better
                // angle than the broad tolerance used for camera pixels.
                if(lit && !dark)residual+=
                    local_pixel8(k,sx+side*.022*nx,sy+side*.022*ny,oc,os)!=1 ||
                    local_pixel8(k,sx-side*.022*nx,sy-side*.022*ny,oc,os)!=0;
            }
            if(!observed)continue;
            if(inside*2>=observed+1&&outside*2>=observed+1){
                good++;lo=fmin(lo,s);hi=fmax(hi,s);error+=residual/observed;
            }else bad++;
        }
        if(good<7||bad>2||lo>-.25||hi<.25||!branch8(fx,fy,ux,uy,c.r,side,oc,os))continue;
        double score=good-1.5*bad-.25*error-.004*fabs((double)a);
        if(score>best){best=score;*x=fx;*y=fy;*co=ux;*si=uy;}
    }
    return best>0;
}
/* In a narrow, downward-looking camera the inner arc is best seen early;
   the far outlet may only enter the sensor after the arc has slipped behind
   it. Carry the measured tangent through this short interval, then require
   the outlet in an actual camera view before engaging steering. */
static int pending8(int seen_side,double *x,double *y,double *co,double *si,double *r,double oc,double os){
    if(seen_side){
        double xx=f8.ox+oc*(*x)-os*(*y),yy=f8.oy+os*(*x)+oc*(*y);
        double ux=oc*(*co)-os*(*si),uy=os*(*co)+oc*(*si);
        if(f8.arc_side!=seen_side||f8.frame-f8.arc_frame>3||fabs(*r-f8.arc_r)>.06+.07*(*r)||
           hypot(xx-f8.arc_x,yy-f8.arc_y)>.16||ux*f8.arc_ux+uy*f8.arc_uy<.93){
            f8.arc_hits=0;f8.arc_x=xx;f8.arc_y=yy;f8.arc_ux=ux;f8.arc_uy=uy;f8.arc_r=*r;
        }
        double w=1./fmin(8.,++f8.arc_hits);
        f8.arc_x+=(xx-f8.arc_x)*w;f8.arc_y+=(yy-f8.arc_y)*w;
        f8.arc_ux+=(ux-f8.arc_ux)*w;f8.arc_uy+=(uy-f8.arc_uy)*w;f8.arc_r+=(*r-f8.arc_r)*w;
        f8.arc_side=seen_side;f8.arc_frame=f8.frame;
    }
    if(f8.arc_hits<2||f8.frame-f8.arc_frame>23)return 0;
    double dx=f8.arc_x-f8.ox,dy=f8.arc_y-f8.oy,h=hypot(f8.arc_ux,f8.arc_uy);
    *x=oc*dx+os*dy;*y=-os*dx+oc*dy;
    *co=(oc*f8.arc_ux+os*f8.arc_uy)/h;*si=(-os*f8.arc_ux+oc*f8.arc_uy)/h;*r=f8.arc_r;
    if(*x<=0||*x>1.0||fabs(*y)>.30||*co<.68)return 0;
    return outlet8(*x,*y,*co,*si,*r,oc,os)?f8.arc_side:0;
}
static int detect8(const uint8_t *mask){
    P8 edges[2][F8_FRAMES*F8_EDGES];int n[2]={0};
    int slot=f8.frame++%F8_FRAMES;double oc=cos(f8.oa),os=sin(f8.oa);
    memcpy(f8.masks[slot],mask,4800);f8.vx[slot]=f8.ox;f8.vy[slot]=f8.oy;f8.vc[slot]=oc;f8.vs[slot]=os;
    f8.counts[slot][0]=f8.counts[slot][1]=0;
    for(int row=1;row<58;row+=2){
        const uint8_t *line=mask+80*row;double x=f8.row_x[row],m=f8.row_m[row];
        if(m<=0||x<.21||x>1.95)continue;
        for(int j=1;j<80;j++)if((line[j]>=128)!=(line[j-1]>=128)){
            int side=line[j]>=128?0:1,k=f8.counts[slot][side];
            if(k>=F8_EDGES)continue;
            double y=(40.-j)*m;f8.cloud[slot][side][k]=(P8){f8.ox+oc*x-os*y,f8.oy+os*x+oc*y};
            f8.counts[slot][side]++;
        }
    }
    for(int k=0;k<F8_FRAMES;k++)for(int side=0;side<2;side++)
        for(int j=0;j<f8.counts[k][side];j++){
            P8 q=f8.cloud[k][side][j];double x=q.x-f8.ox,y=q.y-f8.oy;
            edges[side][n[side]++]=(P8){oc*x+os*y,-os*x+oc*y};
        }
    Circle8 left=island8(edges[0],n[0],1),right=island8(edges[1],n[1],-1);
    double dx=left.x-right.x,dy=left.y-right.y,dist=hypot(dx,dy);
    double x=(left.x+right.x)*.5,y=(left.y+right.y)*.5,co=0,si=0,R=0;
    int mode=0,side=0;
    if(left.score&&right.score&&fabs(dx)<.68&&fabs(left.r-right.r)<.085&&
       fabs(dist-left.r-right.r-f8.lane)<.065&&x>.12&&x<1.10&&fabs(y)<.35&&
       verify8(left,0)&&verify8(right,0)){
        mode=2;side=1;co=dy/dist;si=-dx/dist;R=dist*.5;
    }else{
        if(single8(left,1,&x,&y,&co,&si)){side=1;R=left.r+.5*f8.lane;}
        else if(single8(right,-1,&x,&y,&co,&si)){side=-1;R=right.r+.5*f8.lane;}
        side=pending8(side,&x,&y,&co,&si,&R,oc,os);
        if(!side)return 0;
        mode=1;
    }
    double hx=f8.ox+oc*x-os*y,hy=f8.oy+os*x+oc*y;
    if(f8.frame!=f8.last_evidence+1||mode!=f8.seen_mode||side!=f8.seen_side||
       hypot(hx-f8.seen_x,hy-f8.seen_y)>.13)f8.stable=0;
    f8.last_evidence=f8.frame;
    f8.seen_x=hx;f8.seen_y=hy;f8.seen_mode=mode;f8.seen_side=side;
    if(++f8.stable<(mode==2?2:3))return 0;
    /* +x along the incoming tangent, +y left AS SEEN BY THE DRIVER. */
    f8.mode=mode;f8.side=side;
    f8.heading=-atan2(si,co);f8.px=-x*co-y*si;f8.py=x*si-y*co;
    f8.station=f8.px;f8.radius=R;f8.active=1;f8.phase=1;return 1;
}
static P8 path8(double s){
    double len=2*F8_PI*f8.radius;
    if(s<0)return (P8){s,0};
    if(s>=f8.mode*len)return (P8){s-f8.mode*len,0};
    int second=s>=len;double angle=(s-(second?len:0))/f8.radius;
    return (P8){f8.radius*sin(angle),(second?-1:1)*f8.side*f8.radius*(1-cos(angle))};
}
static void draw8(void){
    GateCarPathV1 *p=&f8.line;p->count=0;
    double co=cos(f8.heading),si=sin(f8.heading),sp=sin(f8.pitch),cp=cos(f8.pitch);
    for(double d=.05;d<=1.9 && p->count<GATECAR_PATH_CAP;d+=.018){
        P8 q=path8(f8.station+d);double x=q.x-f8.px,y=q.y-f8.py;
        double u=x*co+y*si-.145,v=-x*si+y*co,z=u*cp+f8.height*sp;
        if(z<=.01)continue;
        int col=(int)floor(40-f8.f*v/z),row=(int)floor(30+f8.f*(f8.height*cp-u*sp)/z);
        if(col<0||col>=80||row<0||row>=60)continue;
        if(p->count&&p->xy[p->count-1][1]==row)continue;
        p->xy[p->count][0]=col;p->xy[p->count++][1]=row;
    }
}
static void drive8(const GateCarInput *in,GateCarOutput *out){
    if(!f8.requested)return;
    double ds=(in->wheel_l+in->wheel_r)*.5/in->counts_per_m;
    double dangle=-in->gyro_z_deg_s*in->dt_s*(F8_PI/180.);
    f8.ox+=ds*cos(f8.oa+dangle*.5);f8.oy+=ds*sin(f8.oa+dangle*.5);f8.oa+=dangle;
    if(!f8.active){
        f8.cooldown=fmax(0.,f8.cooldown-ds);
        if(f8.cooldown>0||!in->frame_new)return;
        if(!detect8(in->camera_gray))return;
    }else{
        double dh=-in->gyro_z_deg_s*in->dt_s*(F8_PI/180.);
        f8.px+=ds*cos(f8.heading+dh*.5);f8.py+=ds*sin(f8.heading+dh*.5);f8.heading+=dh;
    }
    double pred=f8.station+ds,best=pred,err=1e20;
    for(int k=-8;k<=8;k++){
        double s=pred+k*.009;P8 q=path8(s);double x=q.x-f8.px,y=q.y-f8.py;
        if(x*x+y*y<err){err=x*x+y*y;best=s;}
    }
    f8.station=best;
    double len=2*F8_PI*f8.radius;
    if(best>f8.mode*len+.30){
        f8.active=f8.stable=f8.phase=f8.frame=f8.last_evidence=f8.arc_hits=0;memset(f8.counts,0,sizeof(f8.counts));
        f8.cooldown=.6;return;
    }
    f8.phase=(f8.mode==2&&best>=len)?2:1;
    P8 q=path8(best+.34);double x=q.x-f8.px,y=q.y-f8.py;
    double curvature=2*(-x*sin(f8.heading)+y*cos(f8.heading))/fmax(.025,x*x+y*y);
    out->steer_deg=fmax(-35.,fmin(35.,atan(curvature*in->wheelbase_m)*180/F8_PI));
    out->speed_m_s=fmin(.85*in->speed_scale,1.32);
    if(in->frame_new)draw8();
}
