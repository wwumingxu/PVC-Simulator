/* GateCar host adapter. The other translation units contain the team's visual
   search, line weighting, vehicle calibration table and position PID. */
#include "gatecar_api.h"
#include "gatecar_vision.h"
#include "public.h"
#include "pid.h"
#include <math.h>
#include <string.h>

uint8_t image_copy[IMG_H][IMG_W];
const uint8_t *image_copy_head[IMG_H];
uint16_t bridge_length=1000;
extern void restore_search_state(void);
static PID_pos steering;
static double last_frame;
static unsigned missing;
static int has_line;
static double odometer_fraction;
extern uint8_t element_excross;
static const double cruise_speed=.85, bend_speed=.78;
static const double fast_cruise_min=1.60, fast_bend_speed=1.51; /* m/s */
static double cross_age,turn_sum,quiet_time;
static double preview_bend,pace,trim;
typedef struct {int first_x,first_h,last_x,last_h,count,miss;} TangentCue;
static TangentCue tangent[2];
static uint8_t last_raw,ring_form,began_at_cross,turning,tangent_done;
int ustb_elements_enabled=1;
#include "figure8.h"
#include "scan_lane.h"
GATECAR_EXPORT void gatecar_set_elements_v1(int enabled){ustb_elements_enabled=!!enabled;}

static double lane_width[IMG_H];
/* Apparent width of a straight, parallel lane at each image row, in search
   pixels. The host sends the lens settings captured with the delivered frame. */
GATECAR_EXPORT void gatecar_camera_calibration_v1(double height,double pitch,double hfov,double width){
    const double rad=3.141592653589793/180., f=GATECAR_CAMERA_WIDTH/(2*tan(hfov*rad/2));
    if(lens8(height,pitch*rad,f,width)){
        memset(tangent,0,sizeof(tangent)); /* corner coordinates in old pixels */
        scan_out.evidence=0;               /* require fresh consecutive images */
    }
    scan_lens(height,pitch*rad,f,width);
    for(int r=0;r<IMG_H;r++){
        int y=(2*r+1)*GATECAR_CAMERA_HEIGHT/(2*IMG_H);
        lane_width[r]=width/height*(f*sin(pitch*rad)+(y+.5-GATECAR_CAMERA_HEIGHT*.5)*cos(pitch*rad))*IMG_W/GATECAR_CAMERA_WIDTH;
    }
}

static int white_span(int row,int first,int last){
    for(int c=first;c<=last;c++)if(!IS_WHITE(row,c))return 0;
    return 1;
}
static int paired(int i){
    if(i>=edge_l_num || i>=edge_r_num)return 0;
    int l=edge_l[i],r=edge_r[i],row=LINETOX(i);
    if(l<=0 || r>=IMG_R || r-l<4)return 0;
    return white_span(row,l+1,r-1);
}
static void center_lane(void){
    if(element_cross || element_cross_addLine || element_excross || element_ring_l || element_ring_r ||
       block_dist_l || block_dist_r)return;
    double centre[IMG_H];int near=IMG_H;
    for(int i=0;i<IMG_H;i++)centre[i]=NAN;
    for(int k=0;k<mid_point_num;k++){
        int row=mid_point[k].x,i=XTOLINE(row);
        if(i<0 || i>=IMG_H || i>=edge_l_num || i>=edge_r_num)continue;
        double w=lane_width[row];int l=edge_l[i],r=edge_r[i];
        if(paired(i))centre[i]=(l+r)*.5;
        else if(i>turn_height && !element_turn_l && !element_turn_r && l>0 && r<IMG_R && r-l>=4){
            /* The far borders enclose two different white branches. */
            mid_point_num=k;break;
        }
        else if(w>=4 && l>0 && r==IMG_R && l+w>=IMG_R-2)centre[i]=l+w*.5;
        else if(w>=4 && r<IMG_R && l==0 && r-w<=2)centre[i]=r-w*.5;
        if(isfinite(centre[i]) && i<near)near=i;
    }
    for(int k=0;k<mid_point_num;k++){
        int i=XTOLINE(mid_point[k].x);
        if(i<0 || i>=IMG_H)continue;
        double x=centre[i];
        /* Both borders clipped near the bumper: extend the nearest measured
           midline only down through a fully white lane, never across a gap. */
        if(i<near && near+4<IMG_H && isfinite(centre[near+4]) &&
           i<edge_l_num && i<edge_r_num && !edge_l[i] && edge_r[i]==IMG_R &&
           white_span(LINETOX(i),0,IMG_R)){
            double slope=fmax(-1.5,fmin(1.5,(centre[near+4]-centre[near])*.25));
            x=centre[near]+(i-near)*slope;
        }
        if(isfinite(x))mid_point[k].y=(uint8_t)lround(fmax(0.,fmin(IMG_R,x)));
    }
}

/* The upstream direct ring entry wants two border contacts in one frame.
   A small island spur can pass between camera frames. Keep the same inside
   corner across frames instead: it advances toward the bottom of the image
   and opens outwards while the opposite edge stays straight. Symmetric
   image tests re-enter the existing ring phase; no map or lap information. */
extern uint8_t edge_l_firstTurningPointOfType[6],edge_r_firstTurningPointOfType[6];
extern uint8_t adjoining_l_seg,adjoining_r_seg,adjoining_l_start[],adjoining_r_start[];
extern uint8_t boundary_hasAvailable_l,boundary_hasAvailable_r,boundary_firstAvailable_l,boundary_firstAvailable_r;
static void check_tangent_entry(void){
    if(element_ring_l || element_ring_r || cd_ring){memset(tangent,0,sizeof(tangent));return;}
    for(int side=0;side<2;side++){
        TangentCue *c=&tangent[side];
        int h=side?edge_r_firstTurningPointOfType[5]:edge_l_firstTurningPointOfType[0];
        int x=h<IMG_H?(side?edge_r[h]:IMG_R-edge_l[h]):0;
        if(h<=IMG_H*.62 || h>IMG_H-3 || x<IMG_W*.30 || x>IMG_W*.92){
            if(++c->miss>2)c->count=0;
            continue;
        }
        if(!c->count || x<c->last_x-2 || x>c->last_x+15 || h>c->last_h+2 || h<c->last_h-4){
            c->count=0;c->first_x=x;c->first_h=h;
        }
        c->last_x=x;c->last_h=h;c->miss=0;c->count++;
        if(c->count<4 || x<IMG_W*.71 || c->first_x>IMG_W*.60 ||
           x-c->first_x<IMG_W*.16 || c->first_h-h<2)continue;
        int straight=side?
            judge_edgeStraight(edge_l,edge_l_num,boundary_l,adjoining_l_seg,adjoining_l_start,boundary_hasAvailable_l,boundary_firstAvailable_l,h+3,15,3):
            judge_edgeStraight(edge_r,edge_r_num,boundary_r,adjoining_r_seg,adjoining_r_start,boundary_hasAvailable_r,boundary_firstAvailable_r,h+3,15,3);
        if(straight){
            if(side)element_ring_r=2;else element_ring_l=2;
            memset(tangent,0,sizeof(tangent));return;
        }
    }
}

static uint8_t raw_element(void){
    if(!has_line)return 8;
    if(element_ring_l)return 6;
    if(element_ring_r)return 7;
    if(element_excross)return 5;
    if(element_cross || element_cross_addLine)return 4;
    return element_turn_l?2:element_turn_r?3:1;
}
/* This is an observer only; it cannot change steering. A tangent island and a
   loop reached by crossing have different image histories even when both are
   driven clockwise. Integrate the measured gyro to reject ordinary corners.
   No lap clock, world coordinates, route progress, or map labels. */
static void observe_turn(const GateCarInput *in){
    if(in->frame_new)last_raw=raw_element();
    if(last_raw!=6 && last_raw!=7)tangent_done=0;
    cross_age=(last_raw==4 || last_raw==5)?0.:cross_age+in->dt_s;
    const double rate=in->gyro_z_deg_s;
    if(!turning && fabs(rate)>35.){
        turning=1;turn_sum=0.;quiet_time=0.;began_at_cross=cross_age<1.5;
    }
    if(turning){
        quiet_time=fabs(rate)<23.?quiet_time+in->dt_s:0.;
        if(quiet_time>.15 || (fabs(turn_sum)>25. && rate*turn_sum<0. && fabs(rate)>35.)){
            if(ring_form==9)tangent_done=1;
            turning=ring_form=0;turn_sum=0.;return;
        }
        turn_sum+=rate*in->dt_s;
        if(!tangent_done && (last_raw==6 || last_raw==7) && fabs(turn_sum)>28.)ring_form=9;
        /* A normal hairpin may turn through 180 degrees next to a crossing. */
        else if(!ring_form && began_at_cross && fabs(turn_sum)>195.)ring_form=10;
    }
}
/* The upstream firmware's dynamic lookahead routine is unpublished.
   These are explicitly simulator settings, in rows and degrees/PWM count. */
#define LOOKAHEAD_ROWS 20
#define DEG_PER_COUNT (35./190.)

void gatecar_reset(void) {
    memset(&f8,0,sizeof(f8));
    memset(&scan_out,0,sizeof(scan_out));
    restore_search_state();
    gatecar_camera_calibration_v1(.30,45.,75.,.45);
    turn_height=LOOKAHEAD_ROWS;
    memset(image_copy,0,sizeof(image_copy));
    for(int r=0;r<IMG_H;r++) image_copy_head[r]=image_copy[r];
    steering=(PID_pos){.Kp=500,.Kd=1400,.target=IMG_W/2};
    last_frame=-1.; missing=0; has_line=0; odometer_fraction=0.;
    preview_bend=pace=trim=0.;
    memset(tangent,0,sizeof(tangent));
    last_raw=ring_form=began_at_cross=turning=tangent_done=0;cross_age=10.;turn_sum=quiet_time=0.;
}

void gatecar_step(const GateCarInput *in,GateCarOutput *out) {
    if(in->kill){out->fault=6;return;}
    scan_motion(in);
    /* Time and travel dependent state formerly advanced by the MCU's scheduler. */
    cd_ring=cd_ring>5?cd_ring-5:0;
    cd_zebra=cd_zebra>5?cd_zebra-5:0;
    odometer_fraction+=500.*(in->wheel_l+in->wheel_r)/in->counts_per_m;
    int mm=(int)odometer_fraction;
    odometer_fraction-=mm;
    if(mm>0){
        block_dist_l=MAX(0,block_dist_l-mm); block_dist_r=MAX(0,block_dist_r-mm);
        ring_1_bumpDist=MAX(0,ring_1_bumpDist-mm);
        if(element_bridge==1 && bridge_dist==0)bridge_dist=bridge_length;
        if(bridge_dist>0 && (bridge_dist=MAX(0,bridge_dist-mm))==0)element_bridge=0;
    }
    if(in->frame_new){
        int white_bottom=0;
        for(int r=0;r<IMG_H;r++) for(int c=0;c<IMG_W;c++) {
            int rr=(2*r+1)*GATECAR_CAMERA_HEIGHT/(2*IMG_H);
            int cc=(2*c+1)*GATECAR_CAMERA_WIDTH/(2*IMG_W);
            image_copy[r][c]=in->camera_gray[rr*GATECAR_CAMERA_WIDTH+cc];
            if(r==IMG_H-1 && image_copy[r][c]>=128)white_bottom++;
        }
        last_frame=in->time_s;
        if(white_bottom>=2) {
            search();
            if(ustb_elements_enabled && cruise_speed*in->speed_scale>=fast_cruise_min)check_tangent_entry();
            center_lane();apply_forward_exit(in);reacquire_visible_lane(in->camera_gray);calcTurnLine();
            preview_bend=0.;
            for(int k=0;cruise_speed*in->speed_scale>=fast_cruise_min && k<mid_point_num;k++){
                int ahead=HEIGHT(mid_point[k].x);
                if(ahead>=14 && ahead<=36)
                    preview_bend=fmax(preview_bend,.65*fabs(mid_point[k].y-(IMG_W-1)*.5));
            }
        }
        has_line=white_bottom>=2 && mid_point_num>=2;
        missing=has_line?0:missing+1;
    }
    if(last_frame<0 || in->time_s-last_frame>.12){if(in->time_s>.12)out->fault=2;return;}
    if(missing>=3){out->fault=3;return;}
    if(ustb_elements_enabled)observe_turn(in);
    steering.feedback=turn_line;
    PID_Calc_Pos(&steering);
    /* Real servo PWM/degree relationship isn't specified. Treat the calibrated
       board travel (+/-190 counts) as +/-35 simulated steering degrees. */
    out->steer_deg=fmax(-35.,fmin(35.,steering.output*DEG_PER_COUNT));
    out->speed_m_s=(has_line?(fabs(out->steer_deg)>18?bend_speed:cruise_speed):0.30)*in->speed_scale;
    /* At racing speed reserve lateral grip before the servo has turned.
       Only line pixels, steering demand and wheel encoders are inputs. */
    double cruise=cruise_speed*in->speed_scale;
    if(cruise>=fast_cruise_min && has_line){
        double bend=fmax(preview_bend,fabs(out->steer_deg));
        if(element_ring_l || element_ring_r)bend=fmax(bend,16.);
        double fraction=fmax(0.,fmin(1.,(bend-6.)/14.));
        double desired=cruise+(fast_bend_speed-cruise)*fraction;
        pace=fmin(desired,pace+2.8*in->dt_s);
        double wheel=(in->wheel_l+in->wheel_r)/(2.*in->counts_per_m*in->dt_s);
        /* Counter rolling resistance only when cruising; release the trim
           immediately when an upcoming bend demands braking. */
        trim=pace<cruise-.01?0.:fmax(0.,fmin(.020,trim+(pace-wheel)*in->dt_s));
        out->speed_m_s=pace+trim;
    }
    drive8(in,out);out->enabled=1;
}

/* Convert the actual points used by search()/calcTurnLine() back into the
   pixels sampled above. Row zero of edge_l/r is the bottom, unlike mid_point. */
static void append_point(GateCarPathV1 *path,int col,int row){
    if(path->count>=GATECAR_PATH_CAP || col<0 || col>=IMG_W || row<0 || row>=IMG_H)return;
    uint8_t *p=path->xy[path->count++];
    p[0]=(2*col+1)*GATECAR_CAMERA_WIDTH/(2*IMG_W);
    p[1]=(2*row+1)*GATECAR_CAMERA_HEIGHT/(2*IMG_H);
}
void gatecar_vision_v1(GateCarVisionV1 *out){
    memset(out,0,sizeof(*out));
    out->raw_element=raw_element();
    if(!has_line){out->element=8;return;}
    out->element=ring_form?ring_form:out->raw_element;
    if(!ring_form && (last_raw==6 || last_raw==7))
        out->element=tangent_done?(element_turn_l?2:element_turn_r?3:1):11;
    out->phase=element_ring_l?element_ring_l:element_ring_r;
    for(int i=0;i<edge_l_num && i<IMG_H;i++)
        if(edge_l[i]!=IMG_L)append_point(&out->left,edge_l[i],IMG_H-1-i);
    for(int i=0;i<edge_r_num && i<IMG_H;i++)
        if(edge_r[i]!=IMG_R)append_point(&out->right,edge_r[i],IMG_H-1-i);
    for(int i=0;i<mid_point_num && i<IMG_H*2;i++)
        append_point(&out->middle,mid_point[i].y,mid_point[i].x);
    if(scan_out.holding){out->element=4;out->phase=0;}
    if(f8.active){out->element=f8.mode==2?(f8.phase==1?12:13):(f8.side>0?6:7);out->phase=f8.phase;out->middle=f8.line;}
}
