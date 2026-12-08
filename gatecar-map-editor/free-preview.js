import {mountPreviewPanel} from './preview-panel.js?v=1';
import {createPreviewScene} from './preview-scene.js?v=2';
import {courseLabel} from '/course-labels.js';

const $=id=>document.getElementById(id),dialog=$('freePreview');
const endpoint='/api/editor/preview';
const keys={arrowup:'forward',w:'forward',arrowdown:'back',s:'back',arrowleft:'left',a:'left',arrowright:'right',d:'right'};
const buttons={forward:'poseForward',back:'poseBack',left:'poseLeft',right:'poseRight'};
const viewButtons={orbit:'previewOrbit',top:'previewTop',follow:'previewFollow'};
let current=null,panel=null,panelPromise=null,scene=null;
let library=null;

function previewMap(pieces){
  const primitives=[],objects=[];
  for(const piece of pieces){
    const base=primitives.length;
    primitives.push(...window.TrackPieces.geometry(piece).primitives);
    for(const fixture of piece.features||[]){
      const {part,id,...fields}=fixture;
      objects.push({...fields,primitive:base+part});
    }
  }
  return {primitives,objects};
}
function status(message,error=false){
  $('previewStatus').textContent=message;$('previewStatus').dataset.error=String(error);
  $('previewRetry').hidden=!error;
}
function requestFrame(){
  const s=current;if(!s||!s.ready)return;
  s.dirty=true;
  if(s.loading||s.timer)return;
  s.timer=setTimeout(()=>{s.timer=0;void expose(s);},Math.max(0,60-performance.now()+s.sent));
}
async function expose(s){
  if(current!==s||s.loading||!s.dirty)return;
  s.loading=true;s.dirty=false;s.sent=performance.now();
  let pose=[...s.pose];
  const settings=panel.getSettings(),map=s.needMap;
  const initial=map&&s.course&&!s.home;
  const source=s.course?{course_id:s.course}:{map:s.map};
  try{
    const r=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({preview_id:s.id,...(initial?{}:{pose}),settings,...(map?source:{})}),
      signal:AbortSignal.timeout(map?60000:12000)});
    if(current!==s)return;
    if(r.status===409&&!map){s.needMap=true;s.dirty=true;return;}
    const frame=await r.json().catch(()=>({}));if(current!==s)return;
    if(!r.ok)throw Error(frame.error||'预览服务不可用，请重新启动地图编辑器。');
    if(map){
      if(initial){pose=frame.home;s.home=[...pose];setPose(...pose,false);}
      scene.setMap(frame.scene);s.scene=frame.scene;s.needMap=false;
      $('previewExportPng').disabled=!s.course&&!library.doc.pieces.length;
      dialog.querySelector('.pv-controls').inert=false;
    }
    const currentLens=panel.getSettings();
    const sameLens=Object.entries(settings).every(([k,v])=>currentLens[k]===v);
    const yawGap=Math.abs(((pose[2]-s.pose[2]+540)%360)-180);
    if(sameLens&&Math.hypot(pose[0]-s.pose[0],pose[1]-s.pose[1])<.5&&yawGap<45){
      panel.render(frame);s.height=frame.terrain_visual_height;s.pitch=frame.terrain_visual_pitch_deg;
      scene.setPose(s.pose,s.height,s.pitch);
    }
    status(scene.orbit?'点地面放车，拖动旋转自由视角，滚轮缩放。':'当前使用二维俯视图，点击场地可放置观察车。');
  }catch(err){
    if(current===s){s.dirty=false;panel.clear('取像失败');status(err.message,true);}
  }finally{
    s.loading=false;
    if(current===s&&s.dirty)requestFrame();
    if(current!==s)release(s);
  }
}
function setPose(x,y,heading,refresh=true){
  const s=current;if(!s||![x,y,heading].every(Number.isFinite))return;
  const wrapped=heading>=-180&&heading<=180?heading:((heading%360+540)%360)-180;
  s.pose=[x,y,wrapped];
  $('previewX').value=+x.toFixed(3);$('previewY').value=+y.toFixed(3);
  $('previewHeading').value=Math.round(wrapped);$('previewHeadingValue').value=Math.round(wrapped)+'°';
  scene?.setPose(s.pose,s.height,s.pitch);if(refresh)requestFrame();
}
function view(mode){
  if(!scene?.orbit)mode='top';
  for(const [k,id] of Object.entries(viewButtons))$(id).setAttribute('aria-pressed',String(k===mode));
  scene?.view(mode);
}
for(const [mode,id] of Object.entries(viewButtons))$(id).onclick=()=>view(mode);

const held=new Map();let motion=0,lastTime=0;
function advance(forward,turn){
  if(!current||current.needMap)return;
  const [x,y,heading]=current.pose, a=(heading+turn/2)*Math.PI/180;
  setPose(x+forward*Math.cos(a),y+forward*Math.sin(a),heading+turn);
}
function step(action){
  advance(action==='forward'?.10:action==='back'?-.10:0,action==='left'?5:action==='right'?-5:0);
}
function move(now){
  motion=0;if(!current||!held.size)return;
  const dt=Math.min(.06,(now-lastTime)/1000);lastTime=now;
  const down=a=>[...held.values()].some(v=>v.action===a&&now>=v.since+180);
  const forward=(down('forward')-down('back'))*1.25*dt, turn=(down('left')-down('right'))*85*dt;
  if(forward||turn)advance(forward,turn);
  motion=requestAnimationFrame(move);
}
function press(token,action){
  if(held.has(token))return;
  held.set(token,{action,since:performance.now()});step(action);
  if(!motion){lastTime=performance.now();motion=requestAnimationFrame(move);}
}
function stop(){held.clear();cancelAnimationFrame(motion);motion=0;}
for(const [action,id] of Object.entries(buttons)){
  const b=$(id);
  b.onpointerdown=e=>{if(e.button!==0)return;b.setPointerCapture(e.pointerId);press(e.pointerId,action);};
  b.onpointerup=b.onpointercancel=b.onlostpointercapture=e=>held.delete(e.pointerId);
  b.onclick=e=>{if(e.detail===0)step(action);}; // keyboard and assistive-technology activation
}
dialog.addEventListener('keydown',e=>{
  const action=keys[e.key.toLowerCase()];
  if(!action||e.ctrlKey||e.metaKey||e.altKey||e.composedPath().some(n=>n.matches?.('input,select,textarea')))return;
  e.preventDefault();press(e.code,action);
});
dialog.addEventListener('keyup',e=>held.delete(e.code));
window.addEventListener('blur',stop);
document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});
for(const id of ['previewX','previewY']){
  const field=$(id);
  field.onchange=()=>{
    const x=$('previewX').valueAsNumber,y=$('previewY').valueAsNumber;
    if(Number.isFinite(x)&&Number.isFinite(y))setPose(x,y,current.pose[2]);else setPose(...current.pose);
  };
  field.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();($('previewScene').hidden?$('previewPlan'):$('previewScene')).focus({preventScroll:true});}};
}
$('previewHeading').oninput=e=>setPose(current.pose[0],current.pose[1],e.target.valueAsNumber);
$('previewHome').onclick=()=>setPose(...current.home);
$('previewRetry').onclick=()=>{if(current?.ready){status('正在取像…');requestFrame();}else if(current)void initialize(current);};

function release(s){
  if(s.released||!s.loading&&!s.sent)return;
  s.released=true;
  void fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},keepalive:true,
    body:JSON.stringify({preview_id:s.id,close:true})}).catch(()=>{});
}
function finish(){
  const s=current;if(!s)return;
  current=null;stop();clearTimeout(s.timer);scene?.hide();
  if(!s.loading)release(s); // A pending first request may still be creating its session.
}
window.addEventListener('pagehide',()=>{if(current)release(current);});
$('previewClose').onclick=()=>dialog.close();
dialog.addEventListener('close',()=>{
  if(!dialog.open){finish();library=null;$('freePreviewButton').focus({preventScroll:true});}
});
async function initialize(s){
  status('正在载入车载相机和北科大循迹结果…');
  try{
    if(!panelPromise)panelPromise=mountPreviewPanel($('previewTelemetry'),{onSettings:requestFrame}).catch(err=>{panelPromise=null;throw err;});
    panel=await panelPromise;if(current!==s)return;
    if(!scene)scene=createPreviewScene((x,y)=>{if(current)setPose(x,y,current.pose[2]);});
    for(const id of ['previewOrbit','previewFollow'])$(id).disabled=!scene.orbit;
    panel.clear('正在取像…');scene.show();view(s.course?'top':'orbit');
    s.ready=true;setPose(...s.pose);
  }catch(err){if(current===s)status(err.message,true);}
}
function selectCourse(course){
  finish();
  const doc=library.doc;
  const start=library.draftStart,home=start?[start.x,start.y,start.heading]:[0,0,0];
  const s={id:crypto.randomUUID(),map:course?null:previewMap(doc.pieces),course,home:course?null:home,pose:[...home],height:0,pitch:0,
    needMap:true,dirty:false,loading:false,ready:false,released:false,timer:0,sent:0};
  current=s;$('previewOpenCourse').hidden=!course;dialog.querySelector('.pv-controls').inert=true;
  $('previewExportPng').disabled=!!course||!doc.pieces.length;
  setPose(...home);void initialize(s);
}
$('previewExportPng').onclick=async()=>{
  const s=current;
  if(!s||s.exporting||(s.course?!s.scene:!library.doc.pieces.length))return;
  const name=s.course?$('previewCourse').selectedOptions[0].text:library.doc.name;
  const make=s.course?async()=>{
    const {renderTrackPng}=await import('/track-png.js');
    return renderTrackPng(s.scene);
  }:library.draftPng;
  s.exporting=true;$('previewExportPng').disabled=true;
  try{
    const result=await window.GateCarFiles.output('track-png',name+'.png',make);
    if(current===s)status('已保存：'+result.path);
  }catch(err){if(current===s)status(err.message,true);}
  finally{if(current===s){s.exporting=false;$('previewExportPng').disabled=false;}}
};
$('previewOpenCourse').onclick=async()=>{
  const course=current?.course;if(!course)return;
  try{await library.visit(course);}catch(err){status(err.message,true);}
};
async function loadLibrary(session){
  try{
    const r=await fetch('/api/editor/courses',{cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(!r.ok)throw Error('未能读取赛道库');
    const {courses}=await r.json();if(library!==session)return;
    const picker=$('previewCourse');
    const names=Object.fromEntries(courses.filter(c=>c.source==='editor').map(c=>[c.id,c.name]));
    for(const [source,label] of [['builtin','内置赛道'],['editor','自建试跑赛道']]){
      const group=document.createElement('optgroup');group.label=label;
      for(const c of courses.filter(c=>c.source===source)){
        group.append(new Option(source==='editor'?courseLabel(c.id,c.name,names):c.name,c.id));
      }
      if(group.children.length)picker.append(group);
    }
  }catch(err){
    if(library===session){
      const item=new Option('赛道库未载入，点击重试','retry-library');
      $('previewCourse').append(item);
    }
  }
}
export function openPreview(doc,visit,draftPng,draftStart){
  if(dialog.open)return;
  library={doc,visit,draftPng,draftStart};
  const picker=$('previewCourse');
  picker.replaceChildren(new Option('当前草稿 · '+doc.name,''));
  picker.onchange=()=>{
    if(picker.value==='retry-library'){
      picker.selectedOptions[0].remove();picker.value=current?.course||'';void loadLibrary(library);
    }else selectCourse(picker.value);
  };
  dialog.showModal();selectCourse('');void loadLibrary(library);
}
