import * as THREE from 'three';
import {GLTFLoader} from './vendor/GLTFLoader.js';
import {OrbitControls} from './vendor/OrbitControls.js';
import {buildPvcTrack,TRACK_BLUE} from './pvc-scene.js';
import {courseLabel} from './course-labels.js';
import {createTrail,createRecordedTrail,rampHeightSampler} from './live-view.js?v=13';
import {createVisionPanel,namedAngle,showLensCoverage as displayLensCoverage} from './vision-panel.js?v=1';
import {createMotionPlayback} from './motion-playback.js?v=4';
import {createVehicleDetail} from './vehicle-detail.js?v=1';
import {installParameterHelp,describeSpeedScale,describeParameter} from './parameter-help.js?v=7';
import {installTrainingPanel} from './training-panel.js?v=7';
import {installReplayPanel} from './replay-panel.js?v=6';

const $=id=>document.getElementById(id);
installParameterHelp();
const visual=true;
document.body.dataset.mode='vision';
$('modeTitle').textContent=document.title='PVC 视觉循迹';
if(visual){
 $('course').querySelector('[value="reference_2026"]').textContent='参考图复建 · 连续白道';
 $('offsetLabel').textContent='车心距中线';
 $('offsetLabel').title='车心到当前路线中心线的距离，仅用于评估，控制器不读取此值。';
 describeParameter($('visionElements'),'两种设置共用搜线、中线和转向。自动模式在十字、圆环等位置启用元素处理；关闭后只沿白道循迹。切换将从起点重新测试。');
 describeParameter($('brickObstacles'),'红砖尺寸 240 × 115 × 53 mm。开启后，相机会看见路面遮挡，车身碰砖即结束本次测试；切换后从起点重跑。');
 $('scenario').options[0].textContent='标准视觉循迹';
}
const sessionId=crypto.randomUUID();
function readBase64(blob){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result.split(',')[1]);
    reader.onerror=()=>reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
async function trackPngPacket(){
  const {map,settings}=sceneSource();
  const name=$('courseTitle').textContent.trim()+'.png';
  const {renderTrackPng}=await import('./track-png.js');
  return {kind:'track-png',name,data:await readBase64(await renderTrackPng(map,settings))};
}
for(const button of document.querySelectorAll('[data-project-export]'))button.addEventListener('click',async()=>{
  button.disabled=true;
  button.setAttribute('aria-busy','true');
  try{
    const kind=button.dataset.projectExport;
    const packet=kind==='track-png'?await trackPngPacket():{kind};
    const result=await api('/api/workspace/export',packet);
    $('exportDestination').textContent=`已保存：${result.path}`;toast(`已保存：${result.path}`);
  }catch(e){$('exportDestination').textContent=`未能保存到项目：${e.message}`;toast($('exportDestination').textContent);}
  finally{
    button.removeAttribute('aria-busy');
    button.disabled=button.id==='exportTrackPng'&&(!courseData||changesPending>0);
  }
});
let info,state,config,courseData,running=false,inflight=false,viewMode='orbit',samples=[],replay=null,liveView=null;
let lastLiveImage=null,lastLivePanel=null,reviewImage=null,reviewConfig=null,reviewLens=null;
const motion=createMotionPlayback(), pendingViews=[],pendingImages=[];
let batchRun=null,finishing=false,changesPending=0,changeQueue=Promise.resolve(),panelLocked=false;
const playbackRate=()=>Number($('timeScale').value);
const leftGroups={
 manual:['manual_speed','manual_steer_deg'],
 vehicle:['speed_scale','start_y','start_yaw_deg'],
 ground:['vehicle_mass_kg','ground_mu','rolling_crr'],
 geometry:['servo_units_per_degree','counts_per_m','camera_delay_ms'],
};
const leftKeys=Object.values(leftGroups).flat();
const cameraKeys=['camera_h','camera_pitch_deg','camera_hfov_deg'];
const fields=['course','controller',...leftKeys,...cameraKeys];
let ustbPreset=null;
const visualPresets=new Map([
 ['ustb-reference',{button:'ustbReference',name:'北科大 · 视觉循迹',cruise:.85}],
]);
function selectedPreset(controller,manifest=state?.user_controller){
 if(controller!=='user_code'||!manifest)return null;
 if(visualPresets.has(manifest.preset))return manifest.preset;
 return ustbPreset && manifest.sha256===ustbPreset.sha?'ustb-reference':null;
}
const isUstb=(controller,manifest)=>selectedPreset(controller,manifest)==='ustb-reference';
function updateEditorLink(){
 const link=new URL('map-editor.html',location.href),c=state?.config??config;
 link.searchParams.set('from',visual?'vision':'gate');
 if(c?.course)link.searchParams.set('course',c.course);
 const preset=c&&selectedPreset(c.controller);
 if(preset)link.searchParams.set('preset',preset);
 link.searchParams.set('view',viewMode);
 $('openMapEditor').href=link.href;
}
$('openMapEditor').addEventListener('pointerdown',updateEditorLink);
$('openMapEditor').addEventListener('click',updateEditorLink);
const fallbackCourse='photo_whiteway';
let shelfRevision=0;
function syncDeleteCourse(){
 const key=$('course').value,b=$('deleteCourse'),known=Object.hasOwn(info?.editor_courses??{},key);
 b.disabled=!visual||!known||!info?.editor_course_delete||key!==state?.config.course||
   changesPending>0||panelLocked||!!replay?.reviewing;
 b.title=known?'删除当前拼装赛道的试跑副本':'选择自建的拼装赛道后可删除';
}
function courseURL(key){
 const url=new URL(location.href);url.searchParams.set('course',key);
 history.replaceState(history.state,'',url);
}
function updateShelf(names){
 const select=$('course');
 for(const opt of [...select.querySelectorAll('[data-editor]')]){
   // Another tab can finish driving the in-memory course after its shelf copy is removed.
   if(!Object.hasOwn(names,opt.value)&&opt.value!==state?.config.course)opt.remove();
 }
 const present=new Map([...select.options].map(opt=>[opt.value,opt]));
 for(const [id,name] of Object.entries(names)){
   const label='拼装 · '+courseLabel(id,name,names),opt=present.get(id);
   if(opt){opt.text=label;continue;}
   const added=new Option(label,id);added.dataset.editor='';select.add(added);
 }
 if(!replay?.reviewing && state?.config.course===select.value && Object.hasOwn(names,select.value))
   $('courseTitle').textContent=select.selectedOptions[0].text;
 info.editor_courses=names;syncDeleteCourse();
}
async function refreshShelf(){
 if(!visual||!info?.editor_course_delete||changesPending)return;
 const revision=++shelfRevision;
 try{
   const {courses}=await api('/api/editor/courses');
   if(revision===shelfRevision&&!changesPending)updateShelf(Object.fromEntries(courses.filter(c=>c.source==='editor').map(c=>[c.id,c.name])));
 }catch{/* Keep the known choices if the local service is temporarily offline. */}
}
window.addEventListener('focus',refreshShelf);
const USTB_CRUISE=visualPresets.get('ustb-reference').cruise;
function runContext(s=state){
 const c=s?.config,preset=selectedPreset(s?.controller,s?.user_controller);
 const target=preset ? visualPresets.get(preset).cruise*c.speed_scale : s?.controller==='manual' ? c.manual_speed : null;
 return {state:s,course:courseData,preset,targetMps:target==null?null:Number(target.toFixed(6))};
}
async function waitForStep(){while(inflight)await new Promise(r=>setTimeout(r,10));}
function syncRunButtons(){
 const busy=!state||panelLocked||changesPending>0,review=!!replay?.reviewing;
 const png=$('exportTrackPng');
 png.disabled=!courseData||changesPending>0||png.hasAttribute('aria-busy');
 for(const id of ['apply','start','reset','kill'])$(id).disabled=busy||review;
 $('step').disabled=busy;
 $('cameraSettings').disabled=busy||review||!info?.live_camera;
 document.querySelector('.settings').inert=panelLocked||review;
 $('trainingPanel').inert=review;
 replay?.lock(busy);
 syncDeleteCourse();
}
function changeSession(action){
 if(replay?.reviewing)replay.leave();
 changesPending++;pauseMotion();syncRunButtons();
 // Applying parameters, importing a controller and changing courses all
 // replace the same simulator. Never play an earlier run during that reset.
 const result=changeQueue.then(async()=>{await waitForStep();if(cameraTask)await cameraTask;return action();});
 changeQueue=result.catch(()=>{});
 return result.finally(()=>{changesPending--;syncRunButtons();});
}
function pauseMotion(){
 const now=performance.now();running=false;motion.pause(now);
 replay?.liveTiming?.pause(now);
 showPausedPose(motion.read(now),now);
}
function playMotion(){
 motion.play(playbackRate(),performance.now(),state?.controller==='user_code');
 pump();
}
function play(){
 if(changesPending)return;
 if(replay?.reviewing)return;
 running=true;$('start').textContent='暂停仿真';
 if(!document.hidden)playMotion();
}
function runBatchLap(){
 return new Promise((resolve,reject)=>{batchRun={resolve,reject};play();});
}
function settleBatch(error){
 if(!batchRun)return;
 const job=batchRun;batchRun=null;
 if(error)job.reject(error);else job.resolve();
}
function stopBatch(error){
 if(!batchRun)return;
 pauseMotion();$('start').textContent='重新测试';settleBatch(error);
}
const defaultTrainingTitle=$('trainingTitle').textContent;
const learning=visual?installTrainingPanel({
 context:runContext,
 hasReplay:id=>replay?.has(id),openReplay:id=>{void replay?.open(id);$('replayPanel').scrollIntoView({block:'center'});},
 async prepare(){
   pauseMotion();await changeQueue;await waitForStep();if(cameraTask)await cameraTask;
   if(state?.controller==='manual')throw Error('当前是手动试车；请点击地图下的「开始手动试车」。');
   // USTB uses the same controller on its photo and reference circuits.
   if(!ustbPreset||!isUstb('user_code'))await loadUstbReference('reference_2026');
   const target={...ustbPreset.defaults,course:'reference_2026',mode:'vision',controller:'user_code',laps:1,
     speed_scale:window.MapRunJournal.targetSpeed/USTB_CRUISE,vehicle_mass_kg:.9,ground_mu:.5,road_width:.45};
   delete target.brick_obstacles;delete target.brick_pick; // map 2 keeps its original training settings
   if(state.config.course!=='reference_2026')await reset(target,true);
   return runContext({...state,controller:target.controller,config:target});
 },
 async configure(base,choice){
   $('scenario').value='nominal';await reset({...base,...choice},true,true);resetView('top');
 },
 lock(on){
   document.querySelector('.settings').inert=on;$('cameraSettings').inert=on;
   panelLocked=on;syncRunButtons();
 },
 runBatchLap,stopBatch,play,kill:emergencyStop,idle:waitForStep,
 pause(){pauseMotion();$('start').textContent='重新测试';}
}):null;
let cruiseBase=0;
function speedShortcuts(){
 const profile=visualPresets.get(selectedPreset(config.controller));
 const normal=profile?.defaults?.speed_scale??1,limit=Number($('speed_scale').max);
 return [['speedNormal',normal,profile?'默认':'常速'],['speedFast',Math.min(limit,normal*1.6),'快速']];
}
function writeSpeedFields(scale){
 // Nominal straight-line commands in vision_controller.py and the bundled USTB adapter.
 // Other imported controllers may ignore speed_scale or command wheel PWM directly.
 const ctl=config.controller, manual=ctl==='manual';
 cruiseBase=visualPresets.get(selectedPreset(ctl))?.cruise??0;
 $('cruiseField').hidden=!cruiseBase;$('manualControls').hidden=!manual;
 $('speed_scale').closest('label').hidden=!!cruiseBase||manual;
 $('speedNormal').parentElement.hidden=manual;
 for(const [id,factor,name] of speedShortcuts()){
   const target=cruiseBase?`${(cruiseBase*factor).toFixed(3).replace(/(\.\d\d)0$/,'$1')} m/s`:`${factor}×`;
   $(id).textContent=`${name} ${target}`;
   describeParameter($(id),`${cruiseBase?'将直道巡航目标':'将车速倍率'}设为 ${target}，立即复位到起点。`);
 }
 if(cruiseBase){
   const input=$('cruiseSpeed');
   input.min=(cruiseBase*Number($('speed_scale').min)).toFixed(3);
   input.max=(cruiseBase*Number($('speed_scale').max)).toFixed(3);
   input.value=String(Number((cruiseBase*scale).toFixed(3)));
 }
}
const visionPanel=createVisionPanel(document);
const hfovField=$('camera_hfov_deg'),fovLimits=[40,110]; // Prior simulator versions had the narrower range.
let sensorAspect=4/3;
function showLensCoverage(){
 displayLensCoverage(hfovField,document.querySelector('[data-for="camera_hfov_deg"]'),$('cameraFovCoverage'),sensorAspect);
}
function setLensLimits(savedHfov){
 // A saved frame remains inspectable if opened on an older service.
 hfovField.min=Math.min(fovLimits[0],savedHfov??fovLimits[0]);
 hfovField.max=Math.max(fovLimits[1],savedHfov??fovLimits[1]);
}
function showCamera(image,debug){
 const w=image.camera_width??80,h=image.camera_height??60;
 if(w>0&&h>0&&sensorAspect!==w/h){sensorAspect=w/h;showLensCoverage();}
 visionPanel.showCamera(image,debug);
}
const exposureLens=image=>image.camera_lens;
let pendingCamera=null,cameraTask=null;
async function flushCamera(){
 while(pendingCamera){
   const {settings,restore}=pendingCamera;pendingCamera=null;
   while(inflight)await new Promise(r=>setTimeout(r,5));
   try{
     const preview=!running&&motion.buffered>1e-7?motion.read(performance.now()):null;
     const payload=preview&&info.paused_camera_preview?
       {...settings,preview_pose:[preview.x,preview.y,preview.yaw_deg]}:settings;
     const r=await api('/api/camera',payload);
     const changed=cameraKeys.filter(k=>k in r.settings && Number(state.config[k])!==Number(r.settings[k]));
     if(changed.length)learning?.changed('行驶中调整了相机参数',Object.fromEntries(changed.map(k=>[k,r.settings[k]])));
     Object.assign(config,r.settings);Object.assign(state.config,r.settings);
     if(!pendingCamera && restore){
       const {camera_hfov_deg:fov,camera_h:h,camera_pitch_deg:pitch}=r.settings;
       $('cameraFeedback').textContent=`已恢复默认：水平视野共 ${namedAngle(fov)}，高度 ${Number((h*100).toFixed(1))} cm，俯角 ${pitch}°。`;
     }
     if(!running){
       pendingImages.length=0; // already-produced images used the earlier lens
       if(preview&&!info.paused_camera_preview)showVision(null,'参数已更新 · 继续后看新画面');
       else{
         showCamera(r);showVision(null,'相机预览 · 继续后看线');lastLiveImage={image:r,s:state,preview:true};
         // If the lens was changed before the very first launch, the initial
         // recording must start with this preview, not the previous lens's mask.
         if(state.status==='ready')Object.assign(state,{camera_bits:r.camera_bits,camera:null,camera_width:r.camera_width,
           camera_height:r.camera_height,camera_lens:r.camera_lens??cameraKeys.map(k=>r.settings[k]),vision_debug:null});
       }
     }
   }catch(e){
     if(!pendingCamera){for(const key of cameraKeys)writeField(key,config[key]);$('cameraFeedback').textContent='相机参数未更新：'+e.message;}
     toast(e.message);
   }
 }
}
function queueCameraChange(restore=false){
 $('cameraFeedback').textContent=restore?'正在恢复相机参数…':'';
 pendingCamera={settings:Object.fromEntries(cameraKeys.map(k=>[k,Number($(k).value)])),restore};
 if(!cameraTask)cameraTask=flushCamera().finally(()=>{cameraTask=null;});
}
for(const key of cameraKeys)$(key).addEventListener('change',()=>queueCameraChange());
const terminal=new Set(['passed','incomplete','collision','off_track','stopped','timeout']);
const names={ready:'准备测试',running:'仿真运行',passed:'通过当前测试段',incomplete:'返回起点 · 有必经路段未走完',collision:'门框碰撞',off_track:'驶离测试区',stopped:'故障停车',timeout:'仿真超时'};
const visionEvents=[];
let previousVision='';
function showVision(debug,fallback,s,at=s?.t,paint=true,trackEvents=true,exposure=null){
 const manifest=s?.user_controller===undefined?state?.user_controller:s.user_controller;
 const ustb=s&&isUstb(s.controller,manifest);
 // Only old recordings/services used names relative to the printed drawing.
 // New USTB output identifies the side seen by the driver on any course.
 const named=ustb&&manifest?.preset!=='ustb-reference'&&['reference_2026','photo_whiteway'].includes(s.config.course);
 const ringNames={'相切圆环':'左圆环 · 相切','交叉圆环':'右圆环 · 交叉'};
 const label=(named&&debug&&ringNames[debug.element])||debug?.element||fallback;
 const phase=debug?.phase?` · 阶段 ${debug.phase}`:'';
 if(paint){
   visionPanel.showObservation(debug,{message:fallback,exposure,label,cameraWidth:s?.camera_width,
     stateText:ustb&&s.config.vision_elements===false?`仅循迹 · ${label}`:debug?`${label}${phase}`:fallback});
 }
 if(!trackEvents)return;
 if(s?.status==='ready'){visionEvents.length=0;previousVision='';}
 if(s&&debug){
   const transition=label+phase;
   if(transition!==previousVision && /圆环|八字|十字|坡道|丢线/.test(label)){
     visionEvents.unshift({t:at,event:transition});
     if(visionEvents.length>24)visionEvents.pop();
   }
   previousVision=transition;
 }
}
let toastTimer;
function toast(text){$('toast').textContent=text;$('toast').classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').classList.remove('visible'),5000);}
async function api(path,data){const headers={'X-Sim-Session':sessionId};const r=await fetch(path,data===undefined?{headers}:{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(data)});const j=await r.json();if(!r.ok)throw Error(j.error||r.statusText);return j;}
const manualAngle=value=>value>0?`左 +${value}°`:value<0?`右 ${value}°`:'回正 0°';
function manualChanged(){
 return state?.controller==='manual'&&leftGroups.manual.some(id=>$(id).valueAsNumber!==state.config[id]);
}
function updateManualHint(){
 if($('controller').value!=='manual')return;
 $('manualApplyHint').textContent=manualChanged()?'手动指令已修改。点「应用参数并复位」或按 Enter，再开始试车。':
   '点「开始手动试车」按这组值行驶。不会自动循迹；改值后须应用并回到起点。';
}
function manualReady(){
 if(!manualChanged())return true;
 if($('manual_speed').reportValidity())toast('手动指令已修改，请先点「应用参数并复位」或按 Enter。');
 return false;
}
function updateFieldOutput(id,value){
 if(id==='camera_hfov_deg'){showLensCoverage();return;}
 const o=document.querySelector(`[data-for="${id}"]`);if(o)o.value=id==='manual_steer_deg'?manualAngle(Number(value)):String(value);
 if(id==='manual_steer_deg')$(id).setAttribute('aria-valuetext',manualAngle(Number(value)));
 if(leftGroups.manual.includes(id))updateManualHint();
}
function writeField(id,value){$(id).value=value;updateFieldOutput(id,value);if(id==='speed_scale')writeSpeedFields(value);}
function showFields(){
 updateEditorLink();
 const manual=config.controller==='manual';
 for(const id of fields)writeField(id,config[id]);
 syncDeleteCourse();
 if(visual){
   $('autoTrainingTools').hidden=manual;$('manualTrainingHint').hidden=!manual;
   $('trainingTitle').textContent=manual?'手动试车 · 发车记录':defaultTrainingTitle;
 }
 $('cameraFeedback').textContent='';
 $('brickField').hidden=!(visual && config.course==='photo_weave' && info?.brick_placement);
 $('brickLegacyNote').hidden=!(visual && config.course==='photo_weave' && !info?.brick_placement);
 $('brickObstacles').value=config.brick_obstacles===false?'off':'on';
 $('brickTools').hidden=$('brickField').hidden||!info?.brick_placement;
 $('placeBrick').disabled=!config.brick_obstacles;
 $('defaultBrick').disabled=!config.brick_obstacles||!config.brick_pick;
 if(!placingBrick)$('brickHint').textContent=config.brick_pick?'当前使用自选砖位。':'默认砖位在顶部直道。';
 const unified=isUstb(config.controller);
 $('elementModeField').hidden=!unified;
 const legacy=unified && !('vision_elements' in config);
 $('visionElements').disabled=legacy;
 $('legacyVisionNote').hidden=!legacy;
 $('visionElements').value=config.vision_elements===false?'off':'on';
 describeSpeedScale(config.controller);
 $('ustbReference').textContent='加载北科大 · 当前赛道';}
function collect(){const c={...config};for(const id of fields){
 // A hidden field or an abandoned draft must not alter the other controller.
 if(leftGroups.manual.includes(id)&&($('controller').value!=='manual'||$('manualControls').hidden))continue;
 // This hidden range rounds to tenths; some automatic presets use an exact
 // scale such as 2.4 / .85. Manual commands never change that saved scale.
 if(id==='speed_scale'&&(config.controller==='manual'||$('controller').value==='manual'))continue;
 c[id]=['controller','course','gate_mode','field_mode','start_mode'].includes(id)?$(id).value:Number($(id).value);
 }
 if(!$('brickField').hidden && c.course==='photo_weave')c.brick_obstacles=$('brickObstacles').value==='on';
 if(info?.brick_placement && c.course==='photo_weave' && !('brick_pick' in c))c.brick_pick=savedPick();
 if(isUstb(c.controller) && 'vision_elements' in c)c.vision_elements=$('visionElements').value==='on';
 if(cruiseBase&&c.controller!=='manual'){
   const input=$('cruiseSpeed');
   c.speed_scale=input.validity.valid?Number((input.valueAsNumber/cruiseBase).toFixed(8)):config.speed_scale;
 }
 return c;}
const loadUstbReference=course=>loadVisualPreset(course,'ustb-reference');
async function loadVisualPreset(course,preset,resolution){
 const profile=visualPresets.get(preset),btn=$(profile.button);btn.disabled=true;
 try{await changeSession(async()=>{
   const settings={course};
   if(course==='photo_weave' && config.course===course && 'brick_obstacles' in config)settings.brick_obstacles=config.brick_obstacles;
   if(course==='photo_weave' && info.brick_placement)settings.brick_pick=config.course===course?config.brick_pick:savedPick();
   state=await api('/api/presets/'+preset,settings);
   config=state.config;samples=[];
   profile.defaults={...config};
   if(preset==='ustb-reference')ustbPreset={sha:state.user_controller.sha256,defaults:profile.defaults};
   $('scenario').value='nominal';
   courseData=await api('/api/course');update(state);showFields();buildTrack();
   $('courseTitle').textContent=$('course').selectedOptions[0].textContent;
   $('start').textContent='开始代码测试';resetView('top');
 });}finally{btn.disabled=false;}
}
for(const [key,{button}] of visualPresets)$(button).onclick=()=>loadVisualPreset(config.course,key).catch(e=>toast(e.message));
const scenarioOverrides={nominal:{},offset:{start_y:.08,start_yaw_deg:7},camera:{camera_dropout_s:2},kill:{kill_s:2}};
function parameterDefaults(name){
 const controller=$('controller').value;
 const profile=visualPresets.get(selectedPreset(controller));
 return {...(profile?.defaults??info.defaults),...scenarioOverrides[name],...('brick_obstacles' in config?{brick_obstacles:config.brick_obstacles,brick_pick:config.brick_pick}:{}),
   ...(profile && 'vision_elements' in config?{vision_elements:config.vision_elements}:{}),
   controller,course:$('course').value};
}
function scenario(name){config=parameterDefaults(name);showFields();}
for(const button of document.querySelectorAll('[data-restore]')){
 const group=button.dataset.restore;
 const keys=group==='left'?leftKeys:group==='camera'?cameraKeys:leftGroups[group];
 describeParameter(button,group==='camera'?'还原镜头水平视野范围、高度和俯角，立即生效，保留车辆位置。':group==='left'?
   '还原左侧各组数值，保留赛道、控制器、工况和相机设置。点击「应用参数并复位」后生效。':
   '按当前工况和控制器预设还原本组参数。点击「应用参数并复位」后生效。');
 button.addEventListener('click',()=>{
   if(!info||!config)return;
   const defaults=parameterDefaults($('scenario').value);
   for(const id of keys)writeField(id,defaults[id]);
   if(group==='camera')queueCameraChange(true);
   else toast('已填入默认值，点击「应用参数并复位」后生效。');
 });
}
for(const id of fields)$(id).addEventListener('input',()=>updateFieldOutput(id,$(id).value));
$('scenario').addEventListener('change',()=>{scenario($('scenario').value);reset();});
$('controller').addEventListener('change',async()=>{
 const next=collect();
 if(!await reset(next))showFields();
});
$('visionElements').addEventListener('change',()=>reset());
$('brickObstacles').addEventListener('change',()=>reset());
$('course').addEventListener('change',async()=>{
 const selected=$('course').selectedOptions[0];
 if(selected?.matches('[data-rule],[data-editor]'))viewMode='top';
 if(selected?.hasAttribute('data-photo')){
   if(!(info?.photo_courses??['photo_whiteway']).includes(selected.value)){
     $('course').value=config.course;toast('当前服务尚未加载这张地图。请关闭旧仿真服务，再重新启动。');return;
   }
   viewMode='top';
 }
 if(!await reset()){showFields();void refreshShelf();}
 else if(info.editor_course_delete)updateShelf(info.editor_courses);
});
$('deleteCourse').addEventListener('click',async()=>{
 const key=$('course').value,name=info?.editor_courses?.[key];
 if(!name||$('deleteCourse').disabled)return;
 const label=courseLabel(key,name,info.editor_courses);
 if(!window.confirm(`从仿真列表删除「${label}」并切回内置赛道？拼装工程、草稿和回放会保留。`))return;
 try{
   await changeSession(async()=>{
     const {removed}=await api('/api/editor/course/delete',{course:key});
     ++shelfRevision;delete info.editor_courses[key];
     courseURL(fallbackCourse);
     await applyReset({...state.config,course:fallbackCourse});
     toast(removed?`已删除「${label}」的试跑地图。`:'这份试跑地图已删除。');
   });
 }catch(e){toast(e.message);}
 finally{updateShelf(info.editor_courses);void refreshShelf();}
});
for(const id of ['speedNormal','speedFast'])$(id).addEventListener('click',()=>{
 const scale=speedShortcuts().find(([key])=>key===id)[1];config=collect();config.speed_scale=scale;showFields();reset(config);
});
$('timeScale').addEventListener('change',()=>{
 if(!document.hidden&&running)playMotion();
});
document.addEventListener('visibilitychange',()=>{
 if(document.hidden){const now=performance.now();motion.pause(now);replay?.liveTiming?.pause(now);}
 else if(running)playMotion();
});
$('mapStyle').addEventListener('change',()=>{buildTrack();$('mapLegend').textContent=$('mapStyle').value==='bluewhite'?'蓝底白道':'黑白线图';});
$('apply').addEventListener('click',()=>{if(!cruiseBase||$('cruiseSpeed').reportValidity())reset();});$('reset').addEventListener('click',()=>reset());
document.querySelector('.settings').addEventListener('keydown',e=>{
 if(e.key==='Enter'&&!e.isComposing&&!e.repeat&&e.target.matches('input[type="number"],input[type="range"]')){
   e.preventDefault();if(e.target.reportValidity())$('apply').click();
 }
});
$('start').addEventListener('click',async()=>{
 try{
   if(!state||changesPending)return;
   if(running){pauseMotion();$('start').textContent='继续仿真';return;}
   if(!manualReady())return;
   if(finishing&&!motion.drained){play();return;}
   if((terminal.has(state.status)||learning?.needsRestart) && !await reset())return;
   learning?.begin();play();
 }catch(e){toast(e.message);}
});
$('step').addEventListener('click',async()=>{
 if(replay?.reviewing){replay.step(1);return;}
 if(!manualReady())return;
 pauseMotion();if(!state||changesPending)return;await waitForStep();if(changesPending)return;
 if(learning?.needsRestart && !await reset())return;
 const ticks=motion.ticksForStep(info.dt_ms/1000);
 if(ticks && !terminal.has(state.status)){
   if(motion.drained){
     // Display and solver coincide: the response is the desired snapshot.
     $('start').textContent='继续仿真';await advance(ticks);return;
   }
   if(!await advance(ticks,true))return;
 }
 showPausedPose(motion.step(),performance.now());
 $('start').textContent=terminal.has(state.status)&&motion.drained?'重新测试':'继续仿真';
});
async function emergencyStop(){
 pauseMotion();await changeQueue;await waitForStep();
 if(!state)return;
 if(terminal.has(state.status)){snapTo(state,performance.now());$('start').textContent='重新测试';return;}
 beginRecording();learning?.changed('手动急停');
 const r=await api('/api/kill',{});state=r.state;samples.push(...r.samples);
 replay?.append(state,null,null,r.samples,terminal.has(state.status));update(state);$('start').textContent='重新测试';
}
$('kill').addEventListener('click',async()=>{
 if(learning?.requestStop(true))return;
 try{await emergencyStop();}catch(e){toast(e.message);}
});
let renderer,scene,camera,controls,car,frontLeft,frontRight,roadGroup,fieldGroup,traceLine,gateGroup,platform,recordedTrail;
let modelLoaded=false,vehicleDetail=null,viewportHeight=1,updateTrail,lastPanel=-Infinity,lastEvents=null;
let trailHeight;
const canvas=$('scene'),qaMode=new URLSearchParams(location.search).has('qa');
const brickStore='gatecar:photo_weave:brick:v1';
let placingBrick=false,writingBrick=false,projectPick=null;
const savedPick=()=>projectPick;
async function restoreBrick(){
 let legacy=null,raw;try{raw=localStorage.getItem(brickStore);const p=raw&&JSON.parse(raw);if(Array.isArray(p)&&p.length===2&&p.every(Number.isFinite))legacy=p;}catch{}
 projectPick=legacy;
 if(!info.workspace_storage)return;
 try{
   const r=await api('/api/workspace/brick',{op:'open',pick:legacy});projectPick=r.pick;
   if(legacy&&JSON.stringify(legacy)===JSON.stringify(r.pick))try{if(localStorage.getItem(brickStore)===raw)localStorage.removeItem(brickStore);}catch{}
 }catch(e){toast(`未能读取项目砖位：${e.message}`);}
}
function placementMode(on){
 placingBrick=on;
 if(controls)controls.enabled=!on;
 canvas.style.cursor=on?'crosshair':'';
 $('placeBrick').textContent=on?'取消放置':'在图上放砖';
 $('brickHint').textContent=on?'点白道偏左或偏右的一侧。合法位置会替换原砖并复位；Esc 取消。':(config?.brick_pick?'当前使用自选砖位。':'默认砖位在顶部直道。');
}
async function moveBrick(pick){
 if(writingBrick)return;writingBrick=true;
 try{
   if(await reset({...collect(),brick_pick:pick,brick_obstacles:true},true)){
     projectPick=pick;
     await api('/api/workspace/brick',{op:'save',pick});
     placementMode(false);toast(pick?'砖位已更新，车辆已回到起点。':'已恢复顶部直道的默认砖位。');
   }
 }catch(e){$('brickHint').textContent=e.message;toast(e.message);}
 finally{writingBrick=false;}
}
$('placeBrick').onclick=()=>{if(placingBrick){placementMode(false);return;}pauseMotion();resetView('top');placementMode(true);};
$('defaultBrick').onclick=()=>moveBrick(null);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&placingBrick)placementMode(false);});
canvas.addEventListener('click',e=>{
 if(!placingBrick||writingBrick||replay?.reviewing)return;
 const r=canvas.getBoundingClientRect(),ray=new THREE.Raycaster();
 ray.setFromCamera(new THREE.Vector2(2*(e.clientX-r.left)/r.width-1,1-2*(e.clientY-r.top)/r.height),camera);
 const p=ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0,1,0),-.003),new THREE.Vector3());
 if(p)void moveBrick([p.x,-p.z]);
});
try{
 renderer=new THREE.WebGLRenderer({canvas,antialias:true,alpha:false,powerPreference:'high-performance'});renderer.setPixelRatio(qaMode?.8:Math.min(devicePixelRatio,1.25));renderer.setClearColor(0xe8edf2);renderer.outputColorSpace=THREE.SRGBColorSpace;
 scene=new THREE.Scene();scene.fog=new THREE.Fog(0xe8edf2,25,60);camera=new THREE.PerspectiveCamera(43,1,.01,80);controls=new OrbitControls(camera,canvas);controls.enableDamping=true;controls.minDistance=.5;controls.maxDistance=28;controls.maxPolarAngle=Math.PI*.49;
 scene.add(new THREE.HemisphereLight(0xf4faff,0x536878,2.7));const sun=new THREE.DirectionalLight(0xffffff,3.1);sun.position.set(2,7,3);sun.castShadow=true;sun.shadow.mapSize.set(1024,1024);sun.shadow.camera.left=-6;sun.shadow.camera.right=6;sun.shadow.camera.top=6;sun.shadow.camera.bottom=-6;scene.add(sun);scene.add(sun.target);
 const floor=new THREE.Mesh(new THREE.PlaneGeometry(60,60),new THREE.MeshStandardMaterial({color:0xe8edf2,roughness:1}));floor.rotation.x=-Math.PI/2;floor.position.y=-.006;floor.receiveShadow=true;scene.add(floor);
 platform=new THREE.Mesh(new THREE.BoxGeometry(19,.035,13),new THREE.MeshBasicMaterial({color:TRACK_BLUE}));platform.position.set(8,-.02,-4);scene.add(platform);
 car=new THREE.Group();scene.add(car);roadGroup=new THREE.Group();fieldGroup=new THREE.Group();gateGroup=new THREE.Group();scene.add(roadGroup,fieldGroup,gateGroup);
 traceLine=new THREE.Line(new THREE.BufferGeometry(),new THREE.LineBasicMaterial({color:0xffd23f}));scene.add(traceLine);
 updateTrail=createTrail(THREE,traceLine);
 recordedTrail=createRecordedTrail(THREE,scene,traceLine.material);
 new GLTFLoader().load('./assets/vehicle.glb',g=>{car.add(g.scene);g.scene.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;}if(o.name==='front_wheel_left')frontLeft=o;if(o.name==='front_wheel_right')frontRight=o;});vehicleDetail=createVehicleDetail(THREE,g.scene);modelLoaded=true;$('modelState').textContent='最新车模已载入';window.__simTest.modelLoaded=true;},undefined,e=>{toast('车模载入失败，请检查完整模型包');console.error(e);});
 new ResizeObserver(()=>{const r=$('viewport').getBoundingClientRect();viewportHeight=r.height;renderer.setSize(r.width,r.height,false);camera.aspect=r.width/r.height;camera.updateProjectionMatrix();if((replay?.tape?.meta.course??courseData)?.source?.board_m&&viewMode==='top')framePhoto('top');}).observe($('viewport'));
 renderer.domElement.addEventListener('webglcontextlost',e=>{e.preventDefault();pauseMotion();stopBatch(new Error('3D 画面中断'));toast('WebGL上下文丢失，请刷新页面');});
}catch(e){$('webglError').hidden=false;$('webglError').textContent='3D显示不可用：'+e.message;console.error(e);}

function disposeGroup(g){for(const c of [...g.children]){g.remove(c);c.traverse(o=>{o.geometry?.dispose();if(o.material){for(const m of Array.isArray(o.material)?o.material:[o.material])m.dispose();}});}}
function resetView(mode){
 const {map:courseData,settings:config}=sceneSource();viewMode=mode;
 document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view===mode));
 if(!camera)return;
 // A plan view must keep its perpendicular ground axes when dragged or zoomed.
 const top=mode==='top';
 controls.enableRotate=!top;
 controls.maxPolarAngle=top?0:Math.PI*.49;
 controls.minAzimuthAngle=top?0:-Infinity;
 controls.maxAzimuthAngle=top?0:Infinity;
 controls.mouseButtons.LEFT=top?THREE.MOUSE.PAN:THREE.MOUSE.ROTATE;
 controls.touches.ONE=top?THREE.TOUCH.PAN:THREE.TOUCH.ROTATE;
 if(courseData?.road_polygon&&courseData.source?.board_m){framePhoto(mode);return;}const x=config?.gate_x||3.8;if(config?.course==='room'){const r=courseData&&courseData.room;let x0=0,x1=8.93,y0=0,y1=4.99;if(Array.isArray(r)&&r.length){const xs=r.map(p=>p[0]),ys=r.map(p=>p[1]);x0=Math.min(...xs);x1=Math.max(...xs);y0=Math.min(...ys);y1=Math.max(...ys);}const cx=(x0+x1)/2,cz=-(y0+y1)/2,rw=Math.max(x1-x0,1),rd=Math.max(y1-y0,1),rh=Math.max(1.85*rd,.95*rw,6);if(mode==='top'){camera.position.set(cx,rh,cz);controls.target.set(cx,0,cz-.001);}else{camera.position.set(cx+rw*.30,rh*1.15,cz+rd*.85);controls.target.set(cx,.05,cz);}}else if(config?.course==='reference_2026'){if(mode==='top'){camera.position.set(3.2,10,-2.72);controls.target.set(3.2,0,-2.721);}else{camera.position.set(6.8,7.2,5.7);controls.target.set(3.2,.05,-2.7);}}else if(config?.course==='closed'){if(mode==='top'){camera.position.set(8,20,-4.2);controls.target.set(8,0,-4.201);}else{camera.position.set(10,14,10);controls.target.set(8,0,-3.6);}}else if(mode==='top'){camera.position.set(x*.66,6.1,.001);controls.target.set(x*.66,0,0);}else{camera.position.set(x*.6+1.1,3.4,3.5);controls.target.set(x*.63,.05,0);}controls.update();}
document.querySelectorAll('[data-view]').forEach(b=>b.addEventListener('click',()=>resetView(b.dataset.view)));
function framePhoto(mode){
 const {map:courseData}=sceneSource();
 const [w,h]=courseData.source.board_m,[cx,cy]=courseData.source.board_centre_m??[w/2,h/2],cz=-cy;
 const dist=1.05*Math.max(h,w/Math.max(.1,camera.aspect))/(2*Math.tan(THREE.MathUtils.degToRad(camera.fov/2)));
 controls.target.set(cx,0,cz);
 if(mode==='top')camera.position.set(cx,dist,cz+.00001);
 else camera.position.set(cx+.30*w,.92*dist,cz+.70*h);
 controls.update();
}
function buildPhotoTrack(courseData){
 buildPvcTrack(THREE,platform,roadGroup,courseData,$('mapStyle').value==='bluewhite');
}
function sceneSource(){return {map:replay?.tape?.meta.course??courseData,settings:replay?.tape?.meta.config??config};}
function buildTrack(){const {map:courseData,settings:c}=sceneSource();if(!scene||!courseData)return;disposeGroup(roadGroup);disposeGroup(gateGroup);
 trailHeight=rampHeightSampler(courseData.features);
 if(courseData.road_polygon){buildPhotoTrack(courseData);return;}
 if(c.course==='room'){buildRoomTrack(courseData,c);return;}
 platform.rotation.set(0,0,0);platform.material.color.set(TRACK_BLUE);
 const roadHeight=(x,y)=>{let h=0;for(const f of courseData.features||[]){if(f.kind!=='ramp')continue;const dx=x-f.centre[0],dy=y-f.centre[1],u=dx*Math.cos(f.heading)+dy*Math.sin(f.heading),v=-dx*Math.sin(f.heading)+dy*Math.cos(f.heading);if(Math.abs(u)<f.length/2&&Math.abs(v)<f.width/2+.01)h=f.height*(1+Math.cos(Math.PI*u/(f.length/2)))/2;}return h;};
 const white=new THREE.MeshBasicMaterial({color:0xf8faf6,side:THREE.DoubleSide});const ps=courseData.points,vertices=[];
 const normalAt=i=>{const a=ps[Math.max(0,i-1)],b=ps[Math.min(ps.length-1,i+1)],dx=b[0]-a[0],dy=b[1]-a[1],len=Math.hypot(dx,dy)||1;return [-dy/len*c.road_width/2,dx/len*c.road_width/2];};
 for(let i=0;i<ps.length-1;i++){const a=ps[i],b=ps[i+1],mid=[(a[0]+b[0])/2,(a[1]+b[1])/2];const na=normalAt(i),nb=normalAt(i+1);const v=[[a[0]+na[0],.005+roadHeight(...a),-a[1]-na[1]],[a[0]-na[0],.005+roadHeight(...a),-a[1]+na[1]],[b[0]+nb[0],.005+roadHeight(...b),-b[1]-nb[1]],[b[0]-nb[0],.005+roadHeight(...b),-b[1]+nb[1]]];for(const j of [0,1,2,2,1,3])vertices.push(...v[j]);}
 const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));geometry.computeVertexNormals();const track=new THREE.Mesh(geometry,white);track.receiveShadow=true;roadGroup.add(track);
 platform.geometry.dispose();platform.geometry=new THREE.BoxGeometry(c.course==='reference_2026'?7.2:c.course==='closed'?19:9,.035,c.course==='reference_2026'?6.3:c.course==='closed'?13:2);platform.position.set(c.course==='reference_2026'?3.2:c.course==='closed'?8:3.7,-.02,c.course==='reference_2026'?-2.725:c.course==='closed'?-4:0);
 for(const marker of courseData.markers){const cv=document.createElement('canvas');cv.width=256;cv.height=64;const ctx=cv.getContext('2d');ctx.fillStyle='#d5e2e6';ctx.font='29px Microsoft YaHei';ctx.textAlign='center';ctx.fillText(marker.name,128,43);const texture=new THREE.CanvasTexture(cv);const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:texture,transparent:true,depthTest:false}));sprite.position.set(marker.x,.04,-marker.y-(c.course==='reference_2026'?.18:.45));sprite.scale.set(c.course==='reference_2026'?.65:1.65,c.course==='reference_2026'?.1625:.41,1);roadGroup.add(sprite);}
 if(c.course==='closed'){for(let i=0;i<7;i++){const stripe=new THREE.Mesh(new THREE.PlaneGeometry(.05,c.road_width),new THREE.MeshBasicMaterial({color:i%2?0x1263c6:0xffffff,side:THREE.DoubleSide}));stripe.rotation.x=-Math.PI/2;stripe.position.set(1.2+(i-3)*.05,.009,0);roadGroup.add(stripe);}}
 if(c.course==='reference_2026'){for(let i=0;i<11;i++){const stripe=new THREE.Mesh(new THREE.PlaneGeometry(c.road_width,.018),new THREE.MeshBasicMaterial({color:i%2?0x1263c6:0xffffff,side:THREE.DoubleSide}));stripe.rotation.x=-Math.PI/2;stripe.position.set(courseData.points[0][0],.009,-courseData.points[0][1]+(i-5)*.025);roadGroup.add(stripe);}}
 for(const f of courseData.features||[]){if(f.kind==='obstacle'){const obstacle=new THREE.Mesh(new THREE.BoxGeometry(f.length,f.height,f.width),new THREE.MeshStandardMaterial({color:0xe14e40}));obstacle.position.set(f.centre[0],f.height/2,-f.centre[1]);roadGroup.add(obstacle);}else if(f.kind==='ramp'){const patch=new THREE.Mesh(new THREE.PlaneGeometry(f.length,f.width+.065),new THREE.MeshBasicMaterial({color:0x29c85d,side:THREE.DoubleSide}));patch.rotation.x=-Math.PI/2;patch.rotation.z=f.heading;patch.position.set(f.centre[0],.0038,-f.centre[1]);roadGroup.add(patch);}}
}
function buildRoomTrack(courseData,c){
 const shape=new THREE.Shape();courseData.room.forEach((p,i)=>i?shape.lineTo(p[0],p[1]):shape.moveTo(p[0],p[1]));shape.closePath();
 platform.geometry.dispose();platform.geometry=new THREE.ShapeGeometry(shape);platform.rotation.x=-Math.PI/2;platform.position.set(0,-.001,0);platform.material.color.set($('mapStyle').value==='bluewhite'?TRACK_BLUE:0xffffff);
 if($('mapStyle').value==='bluewhite')addFilledRoad(courseData.boundary_rings);
 for(const ring of courseData.boundary_rings){const pts=ring.map(([x,y])=>new THREE.Vector3(x,.006,-y));roadGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),new THREE.LineBasicMaterial({color:$('mapStyle').value==='bluewhite'?0xffffff:0x101820})));}
 const outline=courseData.room.concat([courseData.room[0]]).map(([x,y])=>new THREE.Vector3(x,.005,-y));roadGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(outline),new THREE.LineBasicMaterial({color:0x8c9da5})));
 for(let i=0;i<8;i++){const stripe=new THREE.Mesh(new THREE.PlaneGeometry(.0175,.45),new THREE.MeshBasicMaterial({color:$('mapStyle').value==='bluewhite'?TRACK_BLUE:0x101820,side:THREE.DoubleSide}));stripe.rotation.x=-Math.PI/2;stripe.position.set(2.4+(i-3.5)*.035,.008,-.4);roadGroup.add(stripe);}
 for(const marker of courseData.markers){addMapLabel(marker.name,marker.x,marker.y,.58);}
 for(const f of courseData.features||[]){if(f.kind==='obstacle'){const mesh=new THREE.Mesh(new THREE.BoxGeometry(f.length,f.height,f.width),new THREE.MeshStandardMaterial({color:0x5e6570}));mesh.position.set(f.centre[0],f.height/2,-f.centre[1]);roadGroup.add(mesh);}else{for(const side of [-1,1]){const pts=[new THREE.Vector3(f.centre[0]-.6,.01,-f.centre[1]+side*.23),new THREE.Vector3(f.centre[0]+.6,.01,-f.centre[1]+side*.23)];roadGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),new THREE.LineBasicMaterial({color:0x737b84})));}}}
}
function addFilledRoad(rings){
 const signed=ring=>ring.reduce((sum,p,i)=>{const q=ring[(i+1)%ring.length];return sum+p[0]*q[1]-q[0]*p[1];},0)/2;
 const contains=(ring,p)=>{let inside=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const a=ring[i],b=ring[j];if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])inside=!inside;}return inside;};
 const outside=rings.filter(r=>signed(r)<0),inside=rings.filter(r=>signed(r)>=0);
 for(const ring of outside){const shape=new THREE.Shape(ring.map(([x,y])=>new THREE.Vector2(x,y)));for(const hole of inside){if(contains(ring,hole[0]))shape.holes.push(new THREE.Path(hole.map(([x,y])=>new THREE.Vector2(x,y))));}const mesh=new THREE.Mesh(new THREE.ShapeGeometry(shape),new THREE.MeshBasicMaterial({color:0xffffff,side:THREE.DoubleSide}));mesh.rotation.x=-Math.PI/2;mesh.position.y=.004;roadGroup.add(mesh);}
}
function addMapLabel(name,x,y,width){const cv=document.createElement('canvas');cv.width=256;cv.height=64;const ctx=cv.getContext('2d');ctx.fillStyle=$('mapStyle').value==='bluewhite'?'#dbe4ff':'#304752';ctx.font='28px Microsoft YaHei';ctx.textAlign='center';ctx.fillText(name,128,43);const texture=new THREE.CanvasTexture(cv);const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:texture,transparent:true,depthTest:false}));sprite.position.set(x,.065,-y);sprite.scale.set(width,width/4,1);roadGroup.add(sprite);}

async function reset(given,strict=false,reuseReference=false){
 try{
   if(!given&&$('controller').value==='manual'&&!$('manualControls').hidden&&!$('manual_speed').reportValidity())return false;
   const desired=given?{...given}:collect();
   if(placingBrick&&!writingBrick)placementMode(false);
   return await changeSession(()=>applyReset(desired,reuseReference));
 }catch(e){if(strict)throw e;toast(e.message);return false;}
}
async function applyReset(desired,reuseReference=false){
 $('start').textContent=desired.controller==='manual'?'开始手动试车':'开始仿真';
 const keepTrack=reuseReference && courseData?.kind==='reference_2026' && visual && desired.course==='reference_2026' && desired.road_width===state.config.road_width;
 state=await api('/api/reset',desired);config=state.config;
 if(!keepTrack)courseData=await api('/api/course');
 samples=[];showFields();if(!keepTrack){buildTrack();}update(state);
 $('courseTitle').textContent=$('course').selectedOptions[0].textContent;
 if(viewMode!=='follow')resetView(viewMode);return true;
}
let requestCostMs=20;
function pump(){
 if(!running||replay?.reviewing||changesPending||document.hidden||inflight||cameraTask||!state||terminal.has(state.status))return;
 const rate=playbackRate();
 if(motion.buffered+1e-7>=motion.targetLead)return;
 // A fast local link yields frequent camera frames. If requests take longer,
 // ask for a longer slice so the renderer can keep following the trajectory.
 const normalSpan=Math.max(.060,Math.min(.120,requestCostMs*.0015+.014))*rate;
 const missing=motion.targetLead-motion.buffered;
 const span=state.controller==='user_code'?Math.max(normalSpan,Math.min(.18*rate,missing)):normalSpan;
 const ticks=4*Math.min(50,Math.max(1,Math.ceil(span/.020)));
 void advance(ticks,true);
}
function beginRecording(){
 learning?.begin();
 if(!replay||!info?.replay_frames||state?.status!=='ready'||replay.liveId)return;
 const ctx=runContext();
 replay.begin({id:learning?.runId??crypto.randomUUID(),mode:state.config.mode,config:state.config,
   user_controller:state.user_controller,course:courseData,courseName:$('courseTitle').textContent,preset:ctx.preset,
   targetMps:ctx.targetMps,label:visualPresets.get(ctx.preset)?.name??$('controller').selectedOptions[0]?.textContent},state);
}
async function advance(ticks,animated=false){
 if(inflight||replay?.reviewing||!state||terminal.has(state.status))return false;
 inflight=true;
 try{
   beginRecording();
   const sent=performance.now();
   const capture=info.replay_frames&&replay?.liveId;
   const timing=animated&&running&&!document.hidden&&!qaMode?replay?.liveTiming:null;
   const r=await api('/api/step',{ticks,trace_from:state.trace_end??0,...(animated||capture?{poses:true,camera_frames:true}:{}),
     ...(capture?{replay_frames:true}:{}),...(timing?{timings:true}:{})});
   if(timing&&timing===replay?.liveTiming&&running&&!document.hidden)timing.step(sent,performance.now(),r.state.t,r.timings);
   if(animated)requestCostMs+=.24*(Math.min(350,performance.now()-sent)-requestCostMs);
   state={config:state.config,user_controller:state.user_controller,...r.state};
   samples.push(...r.samples);if(samples.length>1200)samples=samples.slice(-1200);
   replay?.append(state,r.poses,r.camera_frames,r.samples,terminal.has(state.status));
   update(state,animated,r.poses,r.camera_frames);
   if(terminal.has(state.status)){
     if(animated){finishing=true;motion.finish();}
     else{running=false;$('start').textContent='重新测试';}
   }
   return true;
 }catch(e){pauseMotion();learning?.interrupt('请求失败：'+e.message);settleBatch(e);$('start').textContent='重新测试';toast(e.message);return false;}
 finally{inflight=false;if(animated)pump();}
}
function update(s,animated=false,poses,images){
 if(!s)return;window.__simTest.state=s;
 if(s.status==='ready'){requestCostMs=20;replay?.reset();}
 // Grading uses every original engine sample, independently of screen refresh.
 learning?.observe(s);
 const now=performance.now();updateTrail?.(s,trailHeight);
 if(animated){
   motion.push(s,poses,now);pendingViews.push(s);
   if(Array.isArray(images)){
     for(const image of images)pendingImages.push({image,s});
     if((!running||terminal.has(s.status))&&images.at(-1)?.t!==s.t)pendingImages.push({image:s,s});
   }else pendingImages.push({image:s,s}); // older servers provide one matched mask/overlay per reply
   updateTrail?.showThrough(motion.time);return;
 }
 snapTo(s,now);
}
function snapTo(s,now){
 pendingViews.length=0;pendingImages.length=0;motion.reset(s,now);finishing=running=false;
 drawPose(motion.read(now));updateTrail?.showThrough(s.t);presentImage(s,s);present(s,now,true);
}
function presentImage(image,s,paint=true,historical=false){
 const d=image.vision_debug,lens=exposureLens(image);
 if(!historical&&lens&&!cameraKeys.every((key,i)=>Math.abs(lens[i]-state.config[key])<1e-6)){
   if(paint)showVision(null,'视野已更新，等待新镜头画面',s,image.t,true,false);
   return;
 }
 if(paint){
   if(!historical)lastLiveImage={image,s};
   showCamera(image,d&&selectedPreset(s.controller,s.user_controller)?{...d,edge_rows:true}:d);
 }
 showVision(d,s.controller_error?'控制器运行错误':s.controller==='manual'?'手动模式 · 无搜线':
   s.status==='ready'||image.t<=s.config.camera_delay_ms/1000?'等待相机帧 · 开始或单步':
   s.controller==='user_code'?'导入代码未输出画线':'无搜线输出',s,image.t,paint,!historical,image);
}
function present(s,now,force=false,recording=null){
 if(!force && s.status==='running' && now-lastPanel<95)return;
 lastPanel=now;
 if(!recording)lastLivePanel=s;
 // Same signed two-wheel target supplied to GroundContact.step; it is zero when drive is disabled.
 const target=s.enabled?(s.left_pwm+s.right_pwm)*s.config.motor_max_speed/20000:0;
 $('driveTarget').textContent=`${target.toFixed(2)} m/s`;
 $('twinJudge').hidden=!s.twin_status;if(s.twin_status)$('twinJudgeText').textContent=s.twin_status;
 $('gripForce').textContent=`${s.ground_force_n.toFixed(2)} / ${s.grip_limit_n.toFixed(2)} N`;
 $('gripState').textContent=s.grip_limited?'达到附着上限':'未受限';
 if(!recording){
   const imported=s.user_controller, userOpt=$('controller').querySelector('[value=user_code]');userOpt.disabled=!imported;
   const userName=visualPresets.get(selectedPreset('user_code',imported))?.name??'用户导入代码';
   if(userOpt.textContent!==userName)userOpt.textContent=userName;
   $('controllerImportStatus').textContent=s.controller_error?'运行错误：'+s.controller_error:imported?`已导入 ${imported.name} · ${imported.language} · SHA256 ${imported.sha256.slice(0,12)}`:'尚未导入。代码在本机运行，请选择你信任的源文件。';
 }
 $('runStatus').textContent=(!recording&&learning?.finishLabel(s)) || (s.status==='collision'&&s.events.some(e=>e.fault==='车身接触红砖')?'红砖碰撞':
   s.status==='passed'&&!s.local_gate_test&&s.config.course!=='gate_only'?'完成闭环整圈':names[s.status]||s.status);
 $('maxSpeed').textContent=s.max_speed.toFixed(2)+' m/s';
 $('time').innerHTML=`${s.t.toFixed(3)} <small>s</small>`;$('speed').innerHTML=`${s.speed.toFixed(2)} <small>m/s</small>`;$('steer').innerHTML=`${s.steer_deg.toFixed(1)} <small>°</small>`;$('offset').innerHTML=`${visual?(s.center_distance_m==null?'—':(s.center_distance_m*100).toFixed(1)):s.y.toFixed(3)} <small>${visual?'cm':'m'}</small>`;$('fault').textContent=s.fault_label;$('fault').style.color=s.fault?'#b06553':'#23495a';
 $('lineValid').textContent=s.line_valid?'是':'否';$('targets').textContent=`${s.target_l} / ${s.target_r}`;$('fanCmd').textContent=s.fan_command;
 $('courseElement').textContent=s.course_element;$('lapProgress').textContent=(s.lap_progress*100).toFixed(1)+'%';
 $('controlCoverage').textContent=s.controller==='user_code'?'北科大控制器 · 传感器输入':`手动试车 · ${s.config.manual_speed.toFixed(2)} m/s`;
 const events=visual?[...(recording?recording.visionEventsThrough(s.t):visionEvents),...s.events].sort((a,b)=>b.t-a.t):s.events;
 const signature=JSON.stringify(events);
 if(signature!==lastEvents){
   lastEvents=signature;const list=$('events'),items=[];
   if(!events.length){const li=document.createElement('li');li.textContent='等待状态切换';items.push(li);}
   for(const ev of events){const li=document.createElement('li'),t=document.createElement('time');t.textContent=ev.t.toFixed(3)+'s';li.append(t,document.createTextNode(ev.event+(ev.fault&&ev.fault!=='无'?' / '+ev.fault:'')));items.push(li);}
   list.replaceChildren(...items);
 }
 let visible;
 if(recording){
   const rows=recording.samples;
   let lo=0,hi=rows.length;
   while(lo<hi){const mid=(lo+hi)>>>1;if(rows[mid].t<=s.t+1e-7)lo=mid+1;else hi=mid;}
   visible=rows.slice(Math.max(0,lo-601),lo);
 }else visible=samples.length&&samples.at(-1).t>s.t?samples.filter(r=>r.t<=s.t):samples;
 plot($('motion'),visible,[['steer_deg','#6f88a2'],['speed','#b99452']],35,-35);
}
function plot(canvas,rows,series,max,min){const ctx=canvas.getContext('2d'),w=canvas.width,h=canvas.height;ctx.clearRect(0,0,w,h);ctx.font='12px Microsoft YaHei';ctx.fillStyle='#91a3ad';ctx.strokeStyle='#dce5eb';ctx.lineWidth=1;const left=32,top=7,bottom=h-20,span=bottom-top;for(let j=0;j<4;j++){const y=top+span*j/3;ctx.beginPath();ctx.moveTo(left,y);ctx.lineTo(w,y);ctx.stroke();ctx.fillText((max-(max-min)*j/3).toFixed(max>100?0:1),0,y+5);}if(!rows.length)return;const end=rows.at(-1).t,start=Math.max(0,end-12);for(const [key,col] of series){ctx.strokeStyle=col;ctx.lineWidth=2;ctx.beginPath();let first=true;for(const r of rows){if(r.t<start)continue;const x=left+(r.t-start)/Math.max(1,end-start)*(w-left),y=bottom-(r[key]-min)/(max-min)*span;if(first){ctx.moveTo(x,y);first=false;}else ctx.lineTo(x,y);}ctx.stroke();}ctx.fillText(start.toFixed(1)+' s',left,h-2);ctx.fillText(end.toFixed(1)+' s',w-45,h-2);}

function showRecordedCameraSettings(s){
 const lens=exposureLens(s),changed=lens?(!reviewLens||cameraKeys.some((_,i)=>lens[i]!==reviewLens[i])):!!reviewLens;
 if(reviewConfig===s.config&&!changed)return;
 reviewConfig=s.config;reviewLens=lens??null;
 setLensLimits(lens?.[2]??s.config.camera_hfov_deg);
 cameraKeys.forEach((k,i)=>writeField(k,lens?.[i]??s.config[k]));
 $('cameraFeedback').textContent=lens?'正在显示这帧画面曝光时的镜头设置。':'回放显示这次发车当时的相机设置。';
}
replay=installReplayPanel({
 mode:visual?'vision':'gate',liveTime:()=>motion.time,rate:playbackRate,
 async pause(){
   if(!liveView){
     if(running){pauseMotion();$('start').textContent=terminal.has(state.status)&&motion.drained?'重新测试':'继续仿真';}
     await waitForStep();if(cameraTask)await cameraTask;
   }
 },
 enter(tape){
   if(!liveView)liveView={title:$('courseTitle').textContent,feedback:$('cameraFeedback').textContent,
     view:viewMode,position:camera?.position.clone(),target:controls?.target.clone(),map:courseData,
     lens:cameraKeys.map(k=>$(k).value)};
   const previousMap=liveView.map;liveView.map=tape.id===replay.liveId?courseData:tape.meta.course;
   if(placingBrick)placementMode(false);
   if(traceLine)traceLine.visible=false;if(fieldGroup)fieldGroup.visible=false;
   lastEvents=null;reviewImage=reviewConfig=reviewLens=null;
   if(previousMap!==liveView.map){buildTrack();resetView(viewMode);}
   recordedTrail?.open(tape.trail,trailHeight);
   $('courseTitle').textContent=tape.meta.courseName??tape.meta.config.course;
   syncRunButtons();
 },
 display({pose,image,state:s},tape,time,force){
   const now=performance.now();drawPose(pose);recordedTrail?.showThrough(time);showRecordedCameraSettings(s);
   if(image!==reviewImage){presentImage(image,s,true,true);reviewImage=image;}
   present(s,now,force,tape);
 },
 exit(){
   if(!liveView)return;
   const saved=liveView;liveView=null;reviewImage=reviewConfig=reviewLens=null;lastEvents=null;
   recordedTrail?.close();if(traceLine)traceLine.visible=true;if(fieldGroup)fieldGroup.visible=true;
   if(saved.map!==courseData)buildTrack();
   resetView(saved.view);
   if(camera&&saved.position){camera.position.copy(saved.position);controls.target.copy(saved.target);controls.update();}
   $('courseTitle').textContent=saved.title;
   setLensLimits();cameraKeys.forEach((k,i)=>writeField(k,saved.lens[i]));
   $('cameraFeedback').textContent=saved.feedback;
   const now=performance.now(),p=motion.read(now);
   if(lastLiveImage?.preview){showCamera(lastLiveImage.image);showVision(null,'相机预览 · 继续后看线',lastLiveImage.s,undefined,true,false);}
   else if(lastLiveImage)presentImage(lastLiveImage.image,lastLiveImage.s,true,true);
   present(lastLivePanel??state,now,true);showPausedPose(p,now);syncRunButtons();
 },
 historyChanged:()=>learning?.refreshReplay(),
});
window.__simTest={sessionId,modelLoaded:false,state:null,suspendRender:false,reset:async cfg=>{config={...info.defaults,...cfg};showFields();await reset(config);return state;},advance:async n=>{await advance(n);return state;},
 fastRun:async ticks=>{
   if(replay.reviewing)return state;
   pauseMotion();await waitForStep();window.__simTest.suspendRender=true;
   try{
     if(info.replay_frames){
       for(let remaining=Math.min(60000,Math.max(1,Math.floor(ticks)));remaining>0&&!terminal.has(state.status);){
         const n=Math.min(160,remaining);if(!await advance(n))break;remaining-=n;
       }
     }else{learning?.begin();const r=await api('/api/run',{ticks});state=r.state;samples=r.samples;update(state);}
     return state;
   }finally{window.__simTest.suspendRender=false;}
 },
 replay:()=>({active:replay.reviewing,time:replay.time,liveId:replay.liveId,saved:replay.saved,frame:replay.current}),
 flushReplay:()=>replay.flush(),pause:pauseMotion,info:()=>info};
async function boot(){try{
 info=await api('/api/info');
 if(visual)await restoreBrick();
 const limits=info.camera_hfov_range_deg;
 if(Array.isArray(limits)&&limits.length===2&&limits.every(Number.isFinite)&&limits[0]>0&&limits[0]<limits[1]&&limits[1]<180){
   fovLimits[0]=limits[0];fovLimits[1]=limits[1];
 }
 setLensLimits();$('cameraFovLegacy').hidden=!info.live_camera||fovLimits[1]>=150;
 replay.configure(info.replay_frames);
 if(visual){
   if(!('mode' in info.defaults))throw Error('请先关闭旧仿真服务，再重新打开仿真台');
   for(const [id,label] of Object.entries(info.rule_courses??{})){
     const option=new Option(label,id);option.dataset.rule='';option.dataset.vision='';$('course').add(option);
   }
   updateShelf(info.editor_courses??{});
 }
 config={...info.defaults};showFields();
 const query=new URLSearchParams(location.search);
 let requestedCourse=Array.from($('course').options).find(option=>option.value===query.get('course')
   && !option.disabled && !option.hidden && (!visual||!option.hasAttribute('data-gate'))
   && (!option.hasAttribute('data-photo')||(info.photo_courses??['photo_whiteway']).includes(option.value)))?.value;
 const missingTrial=visual&&query.get('course')?.startsWith('editor_')&&!requestedCourse;
 if(missingTrial){requestedCourse=fallbackCourse;config.course=requestedCourse;courseURL(requestedCourse);}
 $('coreState').textContent='正在加载北科大控制器';
 const bootCourse=requestedCourse??fallbackCourse;
 try{await loadUstbReference(bootCourse);}
 catch(error){
   await reset({...info.defaults,course:bootCourse,controller:'manual',manual_speed:0});
   $('coreState').textContent='北科大控制器待加载';
   $('controllerImportStatus').textContent=error.message;
   toast(error.message);
 }
 if(isUstb(state?.controller))$('coreState').textContent='本地仿真已就绪';
 syncRunButtons();
 const initialView=query.get('view');
 resetView(['top','orbit','follow'].includes(initialView)?initialView:'top');$('cameraSettings').disabled=!info.live_camera;
 if(missingTrial)toast('原试跑地图已移出列表，已打开内置赛道。');
 else if(!info.live_camera)toast('请重启仿真服务以启用相机调节');
 learning?.setEnabled(!!info.ustb_reference);window.__simTest.ready=true;
}catch(e){toast(e.message);$('coreState').textContent='连接失败';}}
boot();
function drawPose(p){
 if(!p||!car)return;
 car.position.set(p.x,.015077+p.terrain_visual_height,-p.y);
 car.rotation.y=p.yaw_deg*Math.PI/180;car.rotation.z=p.terrain_visual_pitch_deg*Math.PI/180;
 const steer=p.steer_deg*Math.PI/180;if(frontLeft)frontLeft.rotation.y=steer;if(frontRight)frontRight.rotation.y=steer;
}
const followTarget=new THREE.Vector3(),followEye=new THREE.Vector3();
let lastRender=0;
const rendered={t:0,x:0,y:0,yaw_deg:0,frame:0};
window.__simTest.renderedPose=()=>rendered.frame?{...rendered}:null;
function showDue(p,now,force=false){
 if(p){
   const due=p.t+1e-7;
   while(pendingImages.length&&pendingImages[0].image.t<=due){
     const {image,s}=pendingImages.shift();
     presentImage(image,s,!pendingImages.length||pendingImages[0].image.t>due);
   }
   let next;
   while(pendingViews.length && pendingViews[0].t<=due)next=pendingViews.shift();
   if(next)present(next,now,force);
   updateTrail?.showThrough(p.t);
 }
}
function showPausedPose(p,now){
 if(!p)return;
 showDue(p,now,true);drawPose(p);
 $('time').innerHTML=`${p.t.toFixed(3)} <small>s</small>`;
}
function frame(now){
 requestAnimationFrame(frame);
 const historical=replay?.tick(now),reviewing=!!replay?.reviewing;
 const p=reviewing?historical:motion.read(now);if(!reviewing)showDue(p,now);
 const done=!reviewing&&finishing&&motion.drained;
 // Use the display's refresh cadence; a strict 16 ms gate skips whole frames
 // on e.g. a 120/144 Hz monitor. The QA-only throttle never gates simulation.
 if(renderer&&!window.__simTest.suspendRender&&(!qaMode||now-lastRender>=160||done)){
   const dt=Math.min(.12,Math.max(0,(now-lastRender)*.001));lastRender=now;drawPose(p);
   if(viewMode==='follow'&&p){
     followTarget.set(car.position.x,.09,car.position.z);controls.target.lerp(followTarget,1-Math.exp(-12*dt));
     followEye.set(car.position.x-1.1,.9,car.position.z+1.1);camera.position.lerp(followEye,1-Math.exp(-8*dt));
   }
   controls.update();vehicleDetail?.update(camera,car,viewportHeight,frontLeft?.rotation.y??0);
   renderer.render(scene,camera);
   rendered.t=p?.t??0;rendered.x=car.position.x;rendered.y=-car.position.z;
   rendered.yaw_deg=THREE.MathUtils.radToDeg(car.rotation.y);rendered.frame++;
   if(running&&!reviewing&&!document.hidden&&!qaMode&&p)replay?.liveTiming?.frame(now,p.t,motion.buffered);
 }
 if(done){finishing=false;running=false;$('start').textContent='重新测试';settleBatch();}
 pump();
}
requestAnimationFrame(frame);
