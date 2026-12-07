/* Validate a forward outlet when the team's row search wants to enter a ring.
   Work on the actual perspective image. At each row we measure the ends of
   one connected white interval; a crop is not a lane edge. No bird view or
   stored track is used. */
typedef struct {double x,y;} ScanPoint;
static struct {
    double x[60],m[60],width;
    ScanPoint a,b;                     /* previously observed outlet, in vehicle axes */
    int evidence,holding;
} scan_out;

static void scan_lens(double height,double pitch,double f,double width){
    scan_out.width=width;
    for(int r=0;r<60;r++){
        double v=(r+.5-30)/f,d=sin(pitch)+v*cos(pitch);
        scan_out.m[r]=d>.01?height/(d*f):0.;
        scan_out.x[r]=.145+scan_out.m[r]*f*(cos(pitch)-v*sin(pitch));
    }
}
static void scan_motion(const GateCarInput *in){
    if(!scan_out.evidence&&!scan_out.holding)return;
    const double ds=(in->wheel_r+in->wheel_l)*.5/in->counts_per_m;
    const double da=-in->gyro_z_deg_s*in->dt_s*(3.141592653589793/180.);
    const double c=cos(da),s=sin(da),dx=ds*cos(.5*da),dy=ds*sin(.5*da);
    ScanPoint* ends[2]={&scan_out.a,&scan_out.b};
    for(int i=0;i<2;i++){
        const double u=ends[i]->x-dx,v=ends[i]->y-dy;
        ends[i]->x=c*u+s*v;ends[i]->y=-s*u+c*v;
    }
    if(scan_out.a.x<.20){scan_out.holding=scan_out.evidence=0;}
}
static int scan_forward_exit(const uint8_t *pixels){
    int left[60],right[60];double w[60];const double width=scan_out.width;
    for(int r=0;r<60;++r){
        const uint8_t *row=pixels+80*r;int lo=-1,hi=-1,best=81;
        for(int k=0;k<80;){
            if(row[k]<128){k++;continue;}
            int l=k++;while(k<80&&row[k]>=128)k++;
            int dist=l>40?l-40:k<=39?40-k:0;
            if(dist<best){best=dist;lo=l;hi=k-1;}
        }
        const double m=scan_out.m[r];
        w[r]=m>0?width/m:1.e6;
        left[r]=best<=fmin(13.,.32*w[r])?lo:-1;right[r]=hi;
    }
    for(int r=0;r<52;r++){
        const int start=r;
        double sx=0,sy=0,sxx=0,sxy=0;
        while(r<60&&left[r]>0&&right[r]<79&&right[r]-left[r]+1>.79*w[r]&&right[r]-left[r]+1<1.24*w[r]){
            const double x=scan_out.x[r],y=(39.5-.5*(left[r]+right[r]))*scan_out.m[r];
            sx+=x;sy+=y;sxx+=x*x;sxy+=x*y;r++;
        }
        int n=r-start;
        if(n<5||scan_out.x[start]-scan_out.x[r-1]<.095)continue;
        const double slope=(n*sxy-sx*sy)/fmax(1e-9,n*sxx-sx*sx),off=(sy-slope*sx)/n;
        if(fabs(slope)>.58||fabs(off)>.43*width)continue;
        double worst=0;
        for(int j=start;j<r;j++){
            double y=(39.5-.5*(left[j]+right[j]))*scan_out.m[j];
            worst=fmax(worst,fabs(y-off-slope*scan_out.x[j]));
        }
        if(worst>.025)continue;
        int from=-1,to=-1,arms=0;
        for(int j=r;j<60;j++){
            const double m=scan_out.m[j];
            if(m>0&&left[j]>=0){
                const double mid=39.5-(off+slope*scan_out.x[j])/m;
                if((mid-left[j])*m>.62*width&&(right[j]-mid)*m>.62*width){
                    if(from<0)from=j;
                    to=j;arms++;
                }
            }
            if(from>=0?j-to>4:j-r>12)break;
        }
        if(arms<4||scan_out.x[from]-scan_out.x[to]<.065)continue;
        const double a=scan_out.x[r-1],b=scan_out.x[start];
        scan_out.a=(ScanPoint){a,off+a*slope};scan_out.b=(ScanPoint){b,off+b*slope};
        return 1;
    }
    return 0;
}
static void apply_forward_exit(const GateCarInput *in){
    if(!ustb_elements_enabled||f8.active){scan_out.holding=scan_out.evidence=0;return;}
    int observed=scan_forward_exit(in->camera_gray);
    if(observed)scan_out.evidence++;
    else if(!scan_out.holding)scan_out.evidence=0;
    /* A wide opening by itself may be a valid island. Override the legacy
       ring latch only when an outlet with two measured sides recurs first. */
    if((element_ring_l||element_ring_r)&&scan_out.evidence>=2)scan_out.holding=1;
    if(!scan_out.holding)return;
    double dx=scan_out.b.x-scan_out.a.x;
    if(dx<.06){scan_out.holding=scan_out.evidence=0;return;}
    const double slope=(scan_out.b.y-scan_out.a.y)/dx;
    mid_point_num=0;
    for(int row=IMG_H-1;row>=0;row--){
        const int src=(2*row+1)*60/(2*IMG_H);
        const double m=scan_out.m[src],x=scan_out.x[src];
        if(m<=0||x>scan_out.b.x+.015)break;
        const int col=(int)floor(40.-(scan_out.a.y+slope*(x-scan_out.a.x))/m);
        if(col<0||col>=80)continue;
        mid_point[mid_point_num++]=(Point_uint8){(uint8_t)row,(uint8_t)((2*col+1)*IMG_W/(2*80))};
    }
    element_ring_l=element_ring_r=0;
}

/* The old ring repair can collapse onto one corner of the sensor, even
   while the car is back inside a single visible lane. Use the delivered
   frame to repair that degenerate line, without clearing the ring phase. */
static void reacquire_visible_lane(const uint8_t *pixels){
    if(!(element_ring_l||element_ring_r)||f8.active||scan_out.holding)return;
    int far=IMG_H;
    for(int k=0;k<mid_point_num;k++)if(mid_point[k].x<far)far=mid_point[k].x;
    if(far<IMG_H-6)return;
    int first=-1,last=-1;double center[60];
    for(int r=59;r>=0;r--){
        const uint8_t *p=pixels+r*80;int l=0,h=79;
        while(l<80&&p[l]<128)l++;
        while(h>=l&&p[h]<128)h--;
        int ok=l>0&&h<79&&l<h&&scan_out.m[r]>0;
        const double w=(h-l+1)*scan_out.m[r],mid=(h+l)*.5;
        ok=ok&&w>.76*scan_out.width&&w<1.48*scan_out.width;
        for(int k=l+1;ok&&k<h;k++)if(p[k]<128)ok=0; /* a second branch is ambiguous */
        if(ok&&last>=0&&fabs(mid-center[last])>3.)ok=0;
        if(!ok){if(last>=0)break;continue;}
        if(first<0)first=r;
        center[r]=mid;last=r;
    }
    if(first<0||first-last<8||scan_out.x[first]>.49||scan_out.x[last]-scan_out.x[first]<.13)return;
    double slope=fmax(-1.5,fmin(1.5,(center[first]-center[first-4])*.25));
    Point_uint8 path[IMG_H];int n=0;
    for(int row=IMG_H-1;row>=0;row--){
        int r=(2*row+1)*60/(2*IMG_H);
        if(r<last)break;
        double mid=r>first?center[first]+slope*(r-first):center[r];
        int col=(int)lround(mid);
        if(col<0||col>=80||pixels[r*80+col]<128)return;
        path[n++]=(Point_uint8){(uint8_t)row,(uint8_t)((2*col+1)*IMG_W/160)};
    }
    if(n>=8){memcpy(mid_point,path,(size_t)n*sizeof(path[0]));mid_point_num=n;}
}
