import * as THREE from 'three';
import {GLTFLoader} from '/vendor/GLTFLoader.js';
import {OrbitControls} from '/vendor/OrbitControls.js';
import {buildPvcTrack,TRACK_BLUE,zebraOffsets} from '/pvc-scene.js';

const $=id=>document.getElementById(id);
const ns='http://www.w3.org/2000/svg';
function svg(tag,attrs){
  const node=document.createElementNS(ns,tag);
  for(const [name,value] of Object.entries(attrs))node.setAttribute(name,value);
  return node;
}

// A click places the car. An orbit, pan, or pinch gesture never places it.
function onPick(surface,point,onPlace){
  let press=null;
  surface.addEventListener('pointerdown',e=>{
    if(press||e.button!==0||!e.isPrimary){press=null;return;}
    press={id:e.pointerId,x:e.clientX,y:e.clientY};
  });
  surface.addEventListener('pointermove',e=>{
    if(press&&press.id===e.pointerId&&Math.hypot(e.clientX-press.x,e.clientY-press.y)>4)press=null;
  });
  surface.addEventListener('pointercancel',()=>{press=null;});
  surface.addEventListener('pointerup',e=>{
    const click=press?.id===e.pointerId;press=null;
    if(!click)return;
    const p=point(e);if(p){onPlace(p.x,p.y);surface.focus({preventScroll:true});}
  });
}

// Retains point selection and the live camera on machines without WebGL.
function createPlan(onPlace){
  const plan=$('previewPlan');
  const marker=svg('path',{d:'M .21 0 L -.14 -.097 L -.09 0 L -.14 .097 Z',fill:'#ffce57',stroke:'#4b3520','stroke-width':.014});
  $('previewScene').hidden=true;plan.removeAttribute('hidden');
  onPick(plan,e=>{
    const matrix=plan.getScreenCTM();if(!matrix)return;
    const point=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());
    return {x:point.x,y:-point.y};
  },onPlace);
  function setMap(map){
    const [w,h]=map.source.board_m,[cx,cy]=map.source.board_centre_m;
    plan.setAttribute('viewBox',`${cx-w/2} ${-cy-h/2} ${w} ${h}`);
    plan.style.backgroundColor=TRACK_BLUE;plan.replaceChildren();
    for(const polygon of map.road_polygons){
      const d=polygon.map(r=>'M'+r.map(([x,y])=>x+' '+(-y)).join('L')+'Z').join('');
      plan.append(svg('path',{d,fill:'#f5f5f7','fill-rule':'evenodd'}));
    }
    for(const f of map.features){
      const [x,y]=f.centre;
      const transform=`translate(${x} ${-y}) rotate(${-f.heading*180/Math.PI})`;
      if(f.kind==='zebra'){
        const tape=svg('g',{transform,fill:f.color});
        for(const offset of zebraOffsets(f))
          tape.append(svg('rect',{x:-f.length/2,y:offset-f.stripe_width/2,width:f.length,height:f.stripe_width}));
        plan.append(tape);
        continue;
      }
      plan.append(svg('rect',{x:-f.length/2,y:-f.width/2,width:f.length,height:f.width,
        transform,fill:f.color||'#bdd2ca'}));
    }
    plan.append(marker);
  }
  return {orbit:false,setMap,view(){},show(){},hide(){plan.replaceChildren();},
    setPose([x,y,deg]){marker.setAttribute('transform',`translate(${x} ${-y}) rotate(${-deg})`);}};
}

export function createPreviewScene(onPlace){
  const canvas=$('previewScene'),viewport=$('previewViewport');
  let renderer;
  try{renderer=new THREE.WebGLRenderer({canvas,antialias:true,powerPreference:'high-performance'});}
  catch{return createPlan(onPlace);}
  const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(43,1,.01,1000);
  renderer.setClearColor(0xe8edf2);renderer.setPixelRatio(Math.min(window.devicePixelRatio,1.25));
  const controls=new OrbitControls(camera,canvas);
  controls.maxPolarAngle=Math.PI*.49;controls.minDistance=.35;controls.enableDamping=false;
  scene.add(new THREE.HemisphereLight(0xf4faff,0x536878,2.7));
  const light=new THREE.DirectionalLight(0xffffff,3.1);light.position.set(2,7,3);scene.add(light);
  const roadGroup=new THREE.Group(),car=new THREE.Group();
  const platform=new THREE.Mesh(new THREE.BoxGeometry(1,.012,1),new THREE.MeshBasicMaterial({color:TRACK_BLUE}));
  const pointer=new THREE.ArrowHelper(new THREE.Vector3(1,0,0),new THREE.Vector3(0,.13,0),.38,0xdc8f21,.10,.09);
  car.add(pointer);scene.add(roadGroup,platform,car);
  let active=false,frame=0,map=null,mode='orbit',pose=[0,0,0],height=0,pitch=0;
  function paint(){
    if(active&&!frame)frame=requestAnimationFrame(()=>{frame=0;if(active)renderer.render(scene,camera);});
  }
  new GLTFLoader().load('/assets/vehicle.glb',g=>{car.add(g.scene);paint();},undefined,()=>paint());
  controls.addEventListener('change',paint);
  function clearRoad(){
    for(const o of [...roadGroup.children]){roadGroup.remove(o);o.geometry?.dispose();o.material?.dispose();}
  }
  function resize(){
    if(!active)return;
    const w=viewport.clientWidth,h=viewport.clientHeight;if(!w||!h)return;
    renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();
    if(mode==='top'&&map)frameMap();else paint();
  }
  new ResizeObserver(resize).observe(viewport);
  function frameMap(){
    const [w,h]=map.source.board_m,[cx,cy]=map.source.board_centre_m;
    const extent=Math.max(h,w/camera.aspect);
    const distance=(mode==='top'?extent:Math.max(extent,w,h))*1.08/(2*Math.tan(THREE.MathUtils.degToRad(camera.fov/2)));
    controls.maxDistance=Math.max(28,distance*4);
    camera.far=Math.max(80,controls.maxDistance*2);camera.updateProjectionMatrix();
    controls.target.set(cx,0,-cy);
    camera.position.set(cx, distance,-cy+.00001);
    if(mode==='orbit')camera.position.add(new THREE.Vector3(.30*w,.03*distance,.70*h));
    controls.update();paint();
  }
  function setPose(next,z=0,degrees=0){
    pose=next;height=z;pitch=degrees;
    const [x,y,yaw]=pose,a=THREE.MathUtils.degToRad(yaw);
    car.position.set(x,.015077+height,-y);car.rotation.set(0,a,THREE.MathUtils.degToRad(pitch),'YXZ');
    if(mode==='follow'){
      controls.target.set(x+.22*Math.cos(a),height+.10,-y-.22*Math.sin(a));
      camera.position.set(x-1.0*Math.cos(a),height+.83,-y+1.0*Math.sin(a));controls.update();
    }
    paint();
  }
  function view(next){
    mode=next;controls.enableRotate=next==='orbit';controls.enablePan=next!=='follow';
    controls.mouseButtons.LEFT=next==='top'?THREE.MOUSE.PAN:THREE.MOUSE.ROTATE;
    if(next==='follow')setPose(pose,height,pitch);else if(map)frameMap();
  }
  const caster=new THREE.Raycaster(),plane=new THREE.Plane(new THREE.Vector3(0,1,0),0);
  onPick(canvas,e=>{
    if(!map||!active)return;
    const rect=canvas.getBoundingClientRect();
    caster.setFromCamera(new THREE.Vector2(2*(e.clientX-rect.left)/rect.width-1,1-2*(e.clientY-rect.top)/rect.height),camera);
    const hit=caster.intersectObjects(roadGroup.children,false)[0]?.point||caster.ray.intersectPlane(plane,new THREE.Vector3());
    return hit&&{x:hit.x,y:-hit.z};
  },onPlace);
  return {orbit:true,view,setPose,show(){active=true;resize();},
    setMap(data){map=data;clearRoad();buildPvcTrack(THREE,platform,roadGroup,map,true);resize();view(mode);},
    hide(){active=false;cancelAnimationFrame(frame);frame=0;map=null;clearRoad();}};
}
