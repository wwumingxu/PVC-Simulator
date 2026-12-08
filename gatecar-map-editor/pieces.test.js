'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const G = require('./pieces.js');
const radians = d => d * Math.PI/180;
const approx = (a,b,tol=1e-9) => assert.ok(Math.abs(a-b)<tol,`${a} ≠ ${b}`);
const angleDiff = (a,b) => Math.atan2(Math.sin(radians(a-b)),Math.cos(radians(a-b)))/radians(1);
const at = (p,key) => G.ports(p).find(q=>q.key===key);

test('clipboard copies retain road and fixture parameters independently of the source',()=>{
  const ramp={id:'ramp',kind:'ramp',part:0,along:.86,height:.11,angle:20,radius:.15,platform:.33};
  const brick={id:'brick',kind:'brick',part:0,along:2.96,offset:-.162};
  const road=G.makePiece('straight',{id:'original',length:3.6,heading:18,features:[ramp,brick]});
  const copy=G.makePiece(road.type,{...road,id:'copy',x:1,y:-1});
  assert.deepEqual(copy,{...road,id:'copy',x:1,y:-1});
  copy.features[0].height=.14;
  assert.deepEqual(road.features,[ramp,brick]);
  const copiedBrick=G.readFeature(brick);
  assert.deepEqual(copiedBrick,brick);
  assert.notStrictEqual(copiedBrick,brick);
});

test('flipping a curve mirrors the road and its brick around the pinned port tangent',()=>{
  const brick={id:'red',kind:'brick',part:0,along:.53,offset:.164};
  for(const type of ['curve-left','curve-right']) for(const key of ['in','out']) {
    const piece=G.makePiece(type,{id:'bend',x:2.4,y:-3.2,heading:153,radius:1.13,angle:162,features:[brick]});
    const snapshot=structuredClone(piece), anchor=at(piece,key);
    const mirrored=G.flipCurve(piece,key), pinned=at(mirrored,key);
    assert.notEqual(mirrored.type,type);assert.equal(mirrored.id,piece.id);
    assert.equal(mirrored.angle,piece.angle);assert.equal(mirrored.radius,piece.radius);
    approx(pinned.x,anchor.x);approx(pinned.y,anchor.y);approx(angleDiff(pinned.heading,anchor.heading),0);
    const ux=Math.cos(radians(anchor.heading)),uy=Math.sin(radians(anchor.heading));
    function checkMirror(x,y,mx,my){
      const along=(x-anchor.x)*ux+(y-anchor.y)*uy;
      approx(mx,2*(anchor.x+along*ux)-x);approx(my,2*(anchor.y+along*uy)-y);
    }
    const arc=G.geometry(piece).primitives[0], reflected=G.geometry(mirrored).primitives[0];
    for(const t of [0,.25,.5,.75,1])checkMirror(...G.sample(arc,t),...G.sample(reflected,t));
    const before=G.featurePose(piece,brick),after=G.featurePose(mirrored,mirrored.features[0]);
    checkMirror(before.x,before.y,after.x,after.y);
    assert.deepEqual(mirrored.features,[{...brick,offset:-brick.offset}]);
    const twice=G.flipCurve(mirrored,key);
    approx(twice.x,piece.x);approx(twice.y,piece.y);approx(angleDiff(twice.heading,piece.heading),0);
    assert.equal(twice.type,type);assert.deepEqual(twice.features,piece.features);
    assert.deepEqual(piece,snapshot);
  }
});

test('resizing either hand of bend keeps whichever end is joined, including an exit-to-exit join',()=>{
  const fixed=G.makePiece('curve-right',{id:'fixed',x:4,y:-1,heading:37,angle:52});
  for(const type of ['curve-left','curve-right'])for(const key of ['in','out'])for(const targetKey of ['in','out']){
    const bend=G.connect(G.makePiece(type,{id:'bend',angle:73,radius:1.05}),key,at(fixed,targetKey));
    const original=[bend,fixed], snapshot=structuredClone(original);
    const opposite=key==='in'?'out':'in', pinned=at(bend,key);
    let pieces=original;
    for(const changes of [{angle:121.25},{radius:.85},{angle:58}]){
      const result=G.reshapeCurve(pieces,'bend',changes,opposite);
      assert.equal(result.anchorKey,key);
      const tip=at(result.curve,key);
      approx(tip.x,pinned.x);approx(tip.y,pinned.y);approx(angleDiff(tip.heading,pinned.heading),0);
      assert.equal(G.analyze(result.pieces).connections.length,1);
      assert.deepEqual(result.pieces[1],fixed);
      for(const [k,v] of Object.entries(changes))approx(result.curve[k],v);
      pieces=result.pieces;
    }
    assert.deepEqual(original,snapshot);
  }
});

test('an edit in an open chain carries all branches on the moving side and their markings',()=>{
  const bend=G.makePiece('curve-right',{id:'bend',heading:150,angle:60});
  for(const anchor of ['in','out']){
    const other=anchor==='in'?'out':'in';
    const fixed=G.connect(G.makePiece('straight',{id:'fixed'}),'out',at(bend,anchor));
    const cross=G.connect(G.makePiece('cross',{id:'cross'}),'in',at(bend,other));
    const marking={id:'start',kind:'zebra',part:0,along:.6};
    const straight=G.connect(G.makePiece('straight',{id:'straight',length:1.6,features:[marking]}),'in',at(cross,'out'));
    const branch=G.connect(G.makePiece('curve-left',{id:'branch',angle:43}),'out',at(cross,'side-in'));
    const isolated=G.makePiece('straight',{id:'isolated',x:10,y:-7});
    const pieces=[isolated,branch,fixed,straight,cross,bend],snapshot=structuredClone(pieces);
    const {pieces:after,curve,anchorKey}=G.reshapeCurve(pieces,bend.id,{angle:103},anchor);
    assert.equal(anchorKey,anchor);assert.deepEqual(pieces,snapshot);
    assert.deepEqual(after.map(p=>p.id),pieces.map(p=>p.id));
    assert.deepEqual(after[0],isolated);assert.deepEqual(after[2],fixed);
    approx(at(curve,anchor).x,at(bend,anchor).x);approx(at(curve,anchor).y,at(bend,anchor).y);
    const joints=items=>G.analyze(items).connections.map(({a,b})=>[a.pieceId+'/'+a.key,b.pieceId+'/'+b.key].sort().join(' ')).sort();
    assert.equal(joints(pieces).length,4);assert.deepEqual(joints(after),joints(pieces));
    assert.deepEqual(after[3].features,straight.features);
    assert.ok(Math.abs(angleDiff(after[3].heading,straight.heading))>40);
  }
});

test('reopening an outlet-first build remembers the fixed side and legacy double-ended bends default to the inlet',()=>{
  const base=G.makePiece('curve-right',{id:'base',angle:51,heading:27});
  const bend=G.connect(G.makePiece('curve-left',{id:'bend',angle:70}),'out',at(base,'in'));
  const tail=G.connect(G.makePiece('straight',{id:'tail',length:1.6}),'in',at(bend,'in'));
  const saved=JSON.stringify([base,bend,tail]);
  for(const legacy of [false,true]){
    const restored=JSON.parse(saved).map(p=>G.makePiece(p.type,p));
    if(legacy)delete restored[1].shapeAnchor;
    const result=G.reshapeCurve(restored,'bend',{angle:105});
    assert.equal(result.anchorKey,legacy?'in':'out');
    const fixedIndex=legacy?2:0;
    assert.deepEqual(result.pieces[fixedIndex],restored[fixedIndex]);
    assert.equal(G.analyze(result.pieces).connections.length,2);
  }
});

test('a closed cycle rejects an incompatible bend edit while an independent bend remains editable',()=>{
  const loop=G.example('oval'),snapshot=structuredClone(loop);
  assert.throws(()=>G.reshapeCurve(loop,loop[1].id,{angle:120},'out'),/闭环/);
  assert.deepEqual(loop,snapshot);assert.equal(G.analyze(loop).closed,true);
  const free=G.makePiece('curve-right',{id:'free',x:12,y:-4,heading:-71,angle:105});
  const result=G.reshapeCurve([...loop,free],'free',{angle:67});
  assert.equal(result.anchorKey,null);assert.deepEqual(result.pieces.slice(0,loop.length),loop);
  approx(result.curve.x,free.x);approx(result.curve.y,free.y);approx(result.curve.heading,free.heading);
});

test('flipping defaults to the entrance and accepts only ordinary bends and their ports',()=>{
  const piece=G.makePiece('curve-left',{radius:.7,angle:55});
  assert.deepEqual(G.flipCurve(piece),G.flipCurve(piece,'in'));
  assert.throws(()=>G.flipCurve(piece,'side-out'),/入口或出口/);
  assert.throws(()=>G.flipCurve(G.makePiece('cross-ring')),/左弯或右弯/);
});

test('horizontal guides translate the actual port vertically and preserve X, geometry and route connectivity',()=>{
  for(const [type,key] of [['curve-right','out'],['cross','side-out']]){
    const piece=G.makePiece(type,{id:'moving',x:2.3,y:-1.7,heading:37});
    const port=at(piece,key),target={pieceId:'guide',key:'in',x:port.x+3,y:port.y+.04,heading:16};
    const fit=G.alignHorizontal(piece,[...G.ports(piece),target],.06);
    assert.equal(fit.source.key,key);assert.equal(fit.target,target);
    assert.deepEqual(fit.piece,{...piece,y:fit.piece.y});
    approx(fit.piece.y,piece.y+.04);approx(at(fit.piece,key).y,target.y);
    approx(fit.source.x,port.x);assert.equal(fit.source.heading,port.heading);
    const remote=G.makePiece('straight',{id:'guide',x:target.x,y:target.y,heading:16});
    assert.equal(G.analyze([fit.piece,remote]).connections.length,0);
    assert.equal(G.alignHorizontal(piece,G.ports(piece),.06),null);
  }
});

test('guide acquisition prefers closest Y, then X, with a stable anchor and a separate release threshold',()=>{
  const p=G.makePiece('straight',{id:'held',x:0,y:0,heading:90});
  const far={pieceId:'B',key:'in',x:12,y:.02}, near={...far,pieceId:'C',x:2};
  const tie={...near,pieceId:'A'};
  for(const order of [[far,near,tie],[tie,far,near]])
    assert.equal(G.alignHorizontal(p,order,.05).target,tie);
  const other={pieceId:'next',key:'out',x:9,y:.065};
  const previous=G.alignHorizontal(p,[other,near],.05);
  assert.equal(previous.target,near);
  const shifted={...p,y:.085};
  assert.equal(G.alignHorizontal(shifted,[other,near],.05,previous).target,near);
  assert.equal(G.alignHorizontal(shifted,[other],.05,previous).target,other);
  assert.equal(G.alignHorizontal({...p,y:.10},[near,other],.05,previous).target,other);
  assert.equal(G.alignHorizontal(shifted,[{...near,y:.5}],.05,previous),null);
});

test('guides return no candidate outside the acquisition radius or usable board bounds',()=>{
  const p=G.makePiece('straight',{id:'held',x:6,y:999.99});
  const limit={pieceId:'other',key:'out',x:-4,y:1000.01};
  assert.equal(G.alignHorizontal(p,[limit],.05),null);
  const beyond={...limit,y:p.y-.15},inside={...limit,y:p.y-.03};
  assert.equal(G.alignHorizontal(p,[beyond],.05),null);
  assert.equal(G.alignHorizontal(p,[inside],0),null);
  assert.equal(G.alignHorizontal(p,[],.05),null);
  assert.equal(G.alignHorizontal({...p,x:1001},[inside],.05),null);
  assert.equal(G.alignHorizontal(p,[limit,inside],.05).target,inside);
});

test('vertical guides align X for a bend and a cross while preserving free Y travel',()=>{
  for(const [type,key] of [['curve-right','out'],['cross','side-in']]){
    const p=G.makePiece(type,{id:'moving',x:-4.1,y:2.7,heading:33});
    const source=at(p,key),target={pieceId:'guide',key:'in',x:source.x-.03,y:source.y-5};
    const targets=[...G.ports(p),target], enabled={vertical:true};
    const fit=G.alignAxes(p,targets,enabled,.05);
    assert.equal(fit.horizontal,null);
    assert.equal(fit.vertical.target,target);
    approx(fit.piece.x,p.x-.03);
    assert.deepEqual(fit.piece,{...p,x:fit.piece.x});
    assert.deepEqual(fit.vertical.source,at(fit.piece,key));
    approx(fit.vertical.source.x,target.x);
    const slide=G.alignAxes({...p,y:p.y+1.6},targets,enabled,.05,fit);
    approx(slide.vertical.source.x,target.x);approx(slide.vertical.source.y,source.y+1.6);
    assert.equal(G.alignAxes(p,G.ports(p),enabled,.05),null);
  }
});

test('simultaneous guides can align different ports and report their final translated poses',()=>{
  const p=G.makePiece('curve-left',{id:'moving',x:-1,y:-2,radius:.7,angle:75,heading:17});
  const entry=at(p,'in'),exit=at(p,'out');
  const h={pieceId:'top',key:'out',x:entry.x+4,y:entry.y+.03};
  const v={pieceId:'left',key:'in',x:exit.x-.025,y:exit.y-4};
  const both=G.alignAxes(p,[v,h],{vertical:true,horizontal:true},.05);
  approx(both.piece.x,p.x-.025);approx(both.piece.y,p.y+.03);
  assert.deepEqual(both.horizontal,{source:at(both.piece,'in'),target:h});
  assert.deepEqual(both.vertical,{source:at(both.piece,'out'),target:v});
  const onlyY=G.alignAxes(p,[v,h],{horizontal:true},.05,both);
  assert.equal(onlyY.vertical,null);assert.equal(onlyY.piece.x,p.x);
  const onlyX=G.alignAxes(p,[v,h],{vertical:true},.05,both);
  assert.equal(onlyX.horizontal,null);assert.equal(onlyX.piece.y,p.y);
  assert.equal(G.alignAxes(p,[v,h],{},.05,both),null);
});

test('axes release independently and a rejected X at the board boundary permits Y alignment',()=>{
  const p=G.makePiece('straight',{id:'moving'}), enabled={horizontal:true,vertical:true};
  const v={pieceId:'v',key:'in',x:.02,y:-3},h={pieceId:'h',key:'out',x:5,y:.02};
  const laterV={...v,pieceId:'v2',x:.065},laterH={...h,pieceId:'h2',y:.065};
  const targets=[v,h,laterV,laterH], first=G.alignAxes(p,targets,enabled,.05);
  const next=G.alignAxes({...p,x:.08,y:.10},targets,enabled,.05,first);
  assert.equal(next.vertical.target,v);assert.equal(next.horizontal.target,laterH);
  const released=G.alignAxes({...p,x:.11,y:.12},targets,enabled,.05,next);
  assert.equal(released.vertical.target,laterV);assert.equal(released.horizontal.target,laterH);
  const edge={...p,x:999.99};
  const edgeFit=G.alignAxes(edge,[h,{...v,x:1000.01}],enabled,.05);
  assert.equal(edgeFit.vertical,null);assert.equal(edgeFit.horizontal.target,h);
  assert.equal(edgeFit.piece.x,edge.x);
});

function attach(pieces,kind,point,opts={}) {
  const {pieceId,feature}=G.placeFeature(pieces,kind,point,opts);
  const piece=pieces.find(p=>p.id===pieceId);
  piece.features=[...(piece.features||[]),feature];
  return feature;
}

test('a selection moves or copies attached facilities and preserves order, parameters and joints',()=>{
  const pieces=G.example('oval');
  const host=pieces[0],bend=pieces[1];
  const zebra=attach(pieces,'zebra',{x:.3,y:0});
  const ramp=attach(pieces,'ramp',{x:1.8,y:0},{height:.1,angle:16,radius:.13,platform:.34});
  const saved=structuredClone(pieces);
  const bundle=G.selectionBundle(pieces,[{pieceId:bend.id},{pieceId:host.id,featureId:zebra.id},{pieceId:host.id}]);
  assert.deepEqual(bundle.roads.map(p=>p.id),[host.id,bend.id]);
  assert.equal(bundle.fixtures.length,0);
  const moved=G.translateBundle(pieces,bundle,4,6);
  assert.deepEqual(moved.pieces.map(p=>p.id),pieces.map(p=>p.id));
  let n=0;
  const copied=G.translateBundle(pieces,bundle,4,6,()=>`clone${++n}`);
  assert.deepEqual(copied.selection,[{pieceId:'clone1'},{pieceId:'clone2'}]);
  for(const [a,b] of [[moved.pieces[0],moved.pieces[1]],[copied.pieces[4],copied.pieces[5]]]) {
    assert.deepEqual(a,{...host,id:a.id,x:host.x+4,y:host.y+6});
    assert.deepEqual(b,{...bend,id:b.id,x:bend.x+4,y:bend.y+6});
    assert.deepEqual(a.features,[zebra,ramp]);
    assert.notEqual(a.features[0],zebra);
    approx(at(a,'out').x,at(b,'in').x);approx(at(a,'out').y,at(b,'in').y);
  }
  assert.deepEqual(pieces,saved);
});

test('group drag snaps a member port at an arbitrary angle without disturbing internal joints or tape',()=>{
  const first=G.makePiece('straight',{id:'first',length:1});
  const bend=G.connect(G.makePiece('curve-left',{id:'bend',angle:90,radius:.7}),'in',at(first,'out'));
  const end=at(bend,'out');
  const fixed=G.makePiece('straight',{id:'fixed',x:end.x+2,y:end.y+3,heading:157,length:2});
  const pieces=[first,bend,fixed],zebra=attach(pieces,'zebra',{x:.4,y:0});
  const saved=structuredClone(pieces);
  const bundle=G.selectionBundle(pieces,[{pieceId:'first'},{pieceId:'bend'}]);
  const sources=G.analyze(bundle.roads).openPorts,targets=G.ports(fixed),entry=at(fixed,'in');
  const fit=G.fitBundleDrag(sources,targets,targets,1.97,3.02,end,{
    snapDistance:.15,guideDistance:.04,horizontal:true,vertical:true
  });
  assert.equal(fit.pivot.pieceId,'bend');assert.equal(fit.pivot.key,'out');
  assert.equal(fit.target.key,'in');approx(fit.angle,67);
  const result=G.transformBundle(pieces,bundle,fit);
  const tip=at(result.pieces[1],'out');
  approx(tip.x,entry.x);approx(tip.y,entry.y);approx(angleDiff(tip.heading,entry.heading+180),0);
  assert.deepEqual(result.pieces[0].features,[zebra]);assert.equal(result.pieces[2],fixed);
  assert.deepEqual(G.analyze(result.pieces).connections.map(({a,b})=>[a.pieceId,b.pieceId]),[['first','bend'],['bend','fixed']]);
  const edit=G.reshapeCurve(result.pieces,bend.id,{angle:115});
  assert.equal(edit.anchorKey,'out');
  assert.deepEqual(edit.pieces[2],fixed);
  assert.deepEqual(edit.pieces[0].features,[zebra]);
  assert.equal(G.analyze(edit.pieces).connections.length,2);
  assert.deepEqual(pieces,saved);
});

test('group drag prioritizes the held end and aligns different members on each guide',()=>{
  const a={pieceId:'a',key:'in',x:0,y:0,heading:0},b={...a,pieceId:'b',x:10,y:2};
  const targets=[{...a,pieceId:'fixedA',x:2.01,y:3},{...b,pieceId:'fixedB',x:12.06,y:5}];
  const pointer={x:12,y:5};
  const joint=G.fitBundleDrag([a,b],targets,targets,2,3,pointer,{snapDistance:.1});
  assert.equal(joint.pivot,b);assert.equal(joint.target,targets[1]);
  const refs=[{...targets[0],x:-4,y:3.03},{...targets[1],x:12.02,y:9}];
  const guides=G.fitBundleDrag([a,b],[],refs,2,3,pointer,{guideDistance:.05,horizontal:true,vertical:true});
  approx(guides.dx,2.02);approx(guides.dy,3.03);
  assert.equal(guides.alignment.horizontal.source.pieceId,'a');assert.equal(guides.alignment.vertical.source.pieceId,'b');
  approx(guides.alignment.horizontal.source.y,refs[0].y);approx(guides.alignment.vertical.source.x,refs[1].x);
  assert.deepEqual(G.fitBundleDrag([a,b],targets,refs,2,3,pointer,{snapDistance:0,guideDistance:0}),{dx:2,dy:3,angle:0});
});

test('a group quarter-turn is rigid, reversible and keeps the same attachment parameters',()=>{
  const pieces=G.example('oval'),road=pieces[0],bend=pieces[1];
  attach(pieces,'ramp',{x:1.8,y:0},{height:.1,angle:16,radius:.13,platform:.34});
  const saved=structuredClone(pieces),selection=[{pieceId:road.id},{pieceId:bend.id}];
  const rotate=(rows,angle)=>G.rotateBundle(rows,G.selectionBundle(rows,selection),angle);
  const cx=(road.x+bend.x)/2,cy=(road.y+bend.y)/2;
  for(const sign of [1,-1]){
    const {pieces:turned,selection:next}=rotate(pieces,sign*90);
    assert.deepEqual(next,selection);
    for(const [i,original] of [road,bend].entries()){
      approx(turned[i].x,cx-sign*(original.y-cy));approx(turned[i].y,cy+sign*(original.x-cx));
      approx(angleDiff(turned[i].heading,original.heading+sign*90),0);
      assert.deepEqual(turned[i].features,original.features);
    }
    approx(at(turned[0],'out').x,at(turned[1],'in').x);approx(at(turned[0],'out').y,at(turned[1],'in').y);
    assert.equal(turned[2],pieces[2]);assert.equal(turned[3],pieces[3]);
    const back=rotate(turned,-sign*90).pieces;
    let four=turned;
    for(let n=1;n<4;n++)four=rotate(four,sign*90).pieces;
    for(const rows of [back,four])for(const [i,p] of rows.entries()){
      approx(p.x,pieces[i].x);approx(p.y,pieces[i].y);approx(p.heading,pieces[i].heading);
    }
  }
  assert.deepEqual(pieces,saved);
});

test('rotating loose facilities preserves their world pose on valid roads or rejects the entire change',()=>{
  const origin=G.makePiece('straight',{id:'east',x:-2,y:0,length:4});
  const north=G.makePiece('straight',{id:'north',x:0,y:-2,length:4,heading:90});
  const curve=G.makePiece('curve-right',{id:'curve',x:0,y:-1,heading:23,radius:.9});
  const pieces=[origin,north,curve];
  const ramp=attach(pieces,'ramp',{x:1,y:0},{height:.07,angle:14,radius:.14,platform:.2});
  // The ramp starts on a horizontal road. Its group pivot with the bend is (.5,-.5).
  // Turning right puts it at (1,-1), where the original horizontal support is too far away.
  const loose={pieceId:origin.id,featureId:ramp.id},mixed=[loose,{pieceId:curve.id}];
  const snapshot=structuredClone(pieces);
  assert.throws(()=>G.rotateBundle(pieces,G.selectionBundle(pieces,mixed),-90),/设施的位置或朝向/);
  assert.deepEqual(pieces,snapshot);
  // Turning left puts the ramp precisely at (0,0), at the intersection of both roads.
  // Only the northbound road has the rotated heading.
  const out=G.rotateBundle(pieces,G.selectionBundle(pieces,mixed),90);
  assert.deepEqual(out.selection,[{pieceId:curve.id},{pieceId:north.id,featureId:ramp.id}]);
  const placed=out.pieces[1].features[0];
  assert.deepEqual(placed,{...ramp,along:2});
  const pose=G.featurePose(out.pieces[1],placed);
  approx(pose.x,0);approx(pose.y,0);approx(pose.heading,90);
  approx(out.pieces[2].x,1);approx(out.pieces[2].y,-1);approx(out.pieces[2].heading,113);
  assert.deepEqual(out.pieces[0].features,[]);
  assert.deepEqual(pieces,snapshot);
});

test('mixed selections reattach independent fixtures to the destination road as a unit',()=>{
  const host=G.makePiece('straight',{id:'from',length:5}),dest=G.makePiece('straight',{id:'to',length:5,y:4});
  const curve=G.makePiece('curve-right',{id:'curve',x:8,y:3,angle:65,radius:1.3,heading:21});
  const pieces=[curve,host,dest];
  const ramp=attach(pieces,'ramp',{x:1,y:0},{height:.07,angle:14,radius:.14,platform:.2});
  const brick=attach(pieces,'brick',{x:3,y:-.16});
  const bundle=G.selectionBundle(pieces,[{pieceId:curve.id},...[ramp,brick].map(f=>({pieceId:host.id,featureId:f.id}))]);
  const saved=structuredClone(pieces);
  for(const copy of [false,true]){
    const {pieces:out,selection}=G.translateBundle(pieces,bundle,.5,4.03,copy?()=>'new-curve':undefined);
    const shifted=out.find(p=>p.id===(copy?'new-curve':'curve'));
    approx(shifted.x,curve.x+.5);approx(shifted.y,curve.y+4);
    assert.equal(shifted.heading,curve.heading);
    assert.deepEqual(out[1].features,copy?host.features:[]);
    const incoming=out[2].features;
    assert.equal(incoming.length,2);
    for(const [i,ref] of [ramp,brick].entries()){
      assert.deepEqual(incoming[i],{...ref,id:incoming[i].id,along:ref.along+.5});
      assert.deepEqual(selection[i+1],{pieceId:dest.id,featureId:incoming[i].id});
    }
  }
  assert.throws(()=>G.translateBundle(pieces,bundle,.5,8),/直道/);
  assert.deepEqual(pieces,saved);
});

test('mixed move validates facilities against the final translated road geometry',()=>{
  const straight=(id,x,y=0)=>G.makePiece('straight',{id,x,y,length:2});
  const pieces=[straight('road',0),straight('old-support',2),straight('new-support',2,-2),
    straight('from',0,10),straight('to',0,12)];
  attach(pieces,'brick',{x:1.98,y:.16},{pieceId:'road'});
  const zebra=attach(pieces,'zebra',{x:.8,y:10});
  const selection=[{pieceId:'old-support'},{pieceId:'new-support'},{pieceId:'from',featureId:zebra.id}];
  const result=G.translateBundle(pieces,G.selectionBundle(pieces,selection),0,2);
  assert.deepEqual(G.featureProblems(result.pieces),[]);
  assert.deepEqual(result.pieces[4].features,[zebra]);
});

test('a rejected group does not leave a partial copy or remove an original fixture',()=>{
  const host=G.makePiece('straight',{id:'from',length:6});
  const dest=G.makePiece('straight',{id:'to',length:6,y:3});
  const ring=G.makePiece('figure8',{id:'eight',x:10});
  const pieces=[host,dest,ring];
  const first=attach(pieces,'zebra',{x:.5,y:0}),second=attach(pieces,'zebra',{x:2,y:0});
  attach(pieces,'ramp',{x:2,y:3});
  const pair=[first,second].map(f=>({pieceId:host.id,featureId:f.id}));
  const saved=structuredClone(pieces);
  for(const copy of [false,true]){
    assert.throws(()=>G.translateBundle(pieces,G.selectionBundle(pieces,pair),0,3,copy?()=>'duplicate':undefined),/重叠/);
    assert.deepEqual(pieces,saved);
  }
  assert.throws(()=>G.translateBundle(pieces,G.selectionBundle(pieces,[{pieceId:ring.id},...pair]),0,3,()=>'duplicate'),/重叠/);
  assert.deepEqual(pieces,saved);
});

test('start stripes are centred black tape on a straight and short approaches still export',()=>{
  const lap=G.example('oval'),host=lap[0],plainTrack=G.exportTrack(lap);
  assert.deepEqual(plainTrack.start,[0,0,0]);assert.equal(G.analyze(lap).zebraStart,undefined);
  const f=attach(lap,'zebra',{x:0,y:.14},{pieceId:host.id});
  assert.deepEqual(f,{id:'f1',kind:'zebra',part:0,along:.05});
  const geom=G.featurePose(host,f),mark=G.ZEBRA;
  approx(geom.length,.1);approx(geom.width,.425);approx(geom.y,0);
  approx(mark.stripeWidth,.025);assert.equal(mark.offsets.length,9);
  mark.offsets.forEach((center,i)=>approx(center,(i-4)*.05));
  assert.equal(G.zebraHasApproach(host,f,lap,G.analyze(lap)),false);
  const track=G.exportTrack(lap);
  // 0.05 m along the first straight puts the start 0.35 m back on the final arc.
  const radius=lap.at(-1).radius,turn=.35/radius;
  approx(track.start[0],-radius*Math.sin(turn));approx(track.start[1],radius*(1-Math.cos(turn)));
  approx(track.start[2],-turn);
  assert.deepEqual(track.primitives,plainTrack.primitives);
  assert.deepEqual(track.objects,[{kind:'zebra',primitive:0,along:.05}]);
  assert.deepEqual(G.exportTrack(JSON.parse(JSON.stringify(track)).editor.pieces).objects,track.objects);
  assert.throws(()=>G.placeFeature(lap,'zebra',{x:3.9,y:.9}),/直道/);
  assert.ok(G.featureProblems([{...host,features:[{...f,along:.01}]}]).length);
  const approach=G.makePiece('straight',{id:'upstream',x:-.4,length:.4}),chain=[approach,host];
  assert.ok(G.zebraHasApproach(host,f,chain,G.analyze(chain)));
  assert.equal(G.analyze(chain).zebraStart,undefined);
  // The second long straight in an oval can be connected with its outlet first.
  const back=G.connect(G.makePiece('straight',{id:lap[2].id,length:lap[2].length}),'out',at(lap[1],'out'));
  lap[2]=back;
  const reverse=attach(lap,'zebra',{x:.3,y:1.8},{pieceId:back.id}),analysis=G.analyze(lap);
  const obj=analysis.objects.find(o=>o.primitive===2);
  approx(obj.along,back.length-reverse.along);assert.ok(G.zebraHasApproach(back,reverse,lap,analysis));
});

test('an explicit zebra launches at its centre on the selected traversal and survives export',()=>{
  const lap=G.example('oval');
  const back=G.connect(G.makePiece('straight',{id:lap[2].id,length:lap[2].length}),'out',at(lap[1],'out'));
  lap[2]=back;
  const other=attach(lap,'zebra',{x:1.1,y:0},{pieceId:lap[0].id});
  const mark=attach(lap,'zebra',{x:.75,y:1.8},{pieceId:back.id});
  assert.equal(mark.id,other.id); // Identifiers are local to each host.
  attach(lap,'zebra',{x:2.5,y:1.8},{pieceId:back.id});
  const selected={mode:'zebra',pieceId:back.id,featureId:mark.id};
  const open=G.analyze([back],selected);
  assert.equal(open.closed,false);
  approx(open.zebraStart.x,.75);approx(open.zebraStart.y,1.8);approx(angleDiff(open.zebraStart.heading,back.heading),0);
  const track=G.exportTrack(lap,'定点发车',selected);
  approx(track.start[0],.75);approx(track.start[1],1.8);approx(Math.abs(track.start[2]),Math.PI);
  assert.deepEqual(track.editor.launch,selected);
  assert.equal(track.objects[track.launch.object].primitive,2);
  approx(track.objects[track.launch.object].along,2.25);
  const {pieces,launch}=JSON.parse(JSON.stringify(track)).editor;
  assert.deepEqual(G.exportTrack(pieces,'重开',launch).start,track.start);
  const road=G.exportTrack(pieces,'从道路入口',{mode:'road'});
  assert.deepEqual(road.start,[0,0,0]);assert.deepEqual(road.launch,{mode:'road'});
  assert.equal(G.analyze(pieces,road.launch).zebraStart,undefined);
  approx(G.exportTrack(pieces).start[0],.7);
  assert.throws(()=>G.exportTrack(lap,'失效选择',{...selected,featureId:'missing'}),/斑马线/);
});

test('the first stripe in actual travel order sets the spawn on a reverse-traversed straight',()=>{
  const lap=G.example('oval');
  const back=G.connect(G.makePiece('straight',{id:lap[2].id,length:lap[2].length}),'out',at(lap[1],'out'));
  lap[2]=back;
  attach(lap,'zebra',{x:1,y:1.8},{pieceId:back.id});
  attach(lap,'zebra',{x:2.4,y:1.8},{pieceId:back.id});
  const route=G.analyze(lap);
  approx(route.zebraStart.x,2.8);approx(route.zebraStart.y,1.8);approx(angleDiff(route.zebraStart.heading,180),0);
  const exported=G.exportTrack(lap);
  assert.deepEqual(exported.start,[route.zebraStart.x,route.zebraStart.y,radians(route.zebraStart.heading)]);
  assert.deepEqual(G.exportTrack(JSON.parse(JSON.stringify(exported)).editor.pieces).start,exported.start);
  // An earlier primitive takes priority even if its mark is farther along its own straight.
  attach(lap,'zebra',{x:2.6,y:0},{pieceId:lap[0].id});
  const earlier=G.analyze(lap).zebraStart;
  approx(earlier.x,2.2);approx(earlier.y,0);approx(earlier.heading,0);
});

test('ramp fits with four circular fillets, follows its straight and round-trips to the trial route', () => {
  const lap=G.example('oval'),f=attach(lap,'ramp',{x:.05,y:.1},{height:.20,angle:30,radius:.15,platform:.4});
  const length=.4+2*(.20/Math.tan(Math.PI/6)+.30*Math.tan(Math.PI/12));
  approx(G.rampLength(f),length);approx(f.along,length/2);
  const spec=G.exportTrack(lap);
  assert.deepEqual(spec.objects,[{kind:'ramp',primitive:0,along:f.along,height:.20,angle:30,radius:.15,platform:.4}]);
  const saved=JSON.parse(JSON.stringify(spec));
  assert.deepEqual(G.exportTrack(saved.editor.pieces).objects,spec.objects);
  assert.deepEqual(G.featureProblems([{...lap[0],length:length-.01}]).length,1);
  const moved=G.makePiece('straight',{...lap[0],x:5,y:2,heading:90});
  const pose=G.featurePose(moved,moved.features[0]);
  approx(pose.x,5);approx(pose.y,2+f.along);approx(pose.heading,90);approx(pose.width,.45);
  assert.throws(()=>G.placeFeature(lap,'ramp',{x:1.3,y:0},{angle:31}),/30/);
  assert.throws(()=>G.placeFeature(lap,'ramp',{x:1.3,y:0},{radius:.099}),/10/);
  assert.throws(()=>G.placeFeature(lap,'ramp',{x:1.3,y:0},{height:.001,angle:30}),/圆弧/);
  assert.throws(()=>G.placeFeature(lap,'ramp',{x:1.3,y:0},{height:2,angle:30}),/直道/);
  assert.ok(G.rampLength({height:100,platform:.4,radius:.1,angle:30})>300);
  assert.throws(()=>G.rampLength({...f,angle:Number.MIN_VALUE}),/计算范围/);
  assert.throws(()=>G.placeFeature(lap,'ramp',{x:3.9,y:.9}),/直道/);
  assert.throws(()=>G.placeFeature(lap,'brick',{x:f.along,y:.2}),/重叠/);
  assert.throws(()=>G.placeFeature(lap,'ramp',{x:f.along,y:0}),/重叠/);
  assert.ok(!('objects' in G.exportTrack(G.example('oval'))));
});

test('bricks snap wholly to the clicked side and check the full rectangle against all crossing lanes', () => {
  const road=G.makePiece('straight',{id:'s',length:3}),cross=G.makePiece('straight',{id:'t',x:1.5,y:-1.5,heading:90,length:3});
  const roads=[road,cross];
  assert.throws(()=>G.placeFeature(roads,'brick',{x:1.65,y:0},{pieceId:'s'}),/净距/);
  assert.throws(()=>G.placeFeature(roads,'brick',{x:1,y:.8}),/白道/);
  for(const y of [-.22,0,.22]) {
    const f=G.placeFeature(roads,'brick',{x:.7,y}).feature,box=G.featurePose(road,f);
    approx(box.length,.24);approx(box.width,.115);assert.equal(Math.sign(box.y),y<0?-1:1);
    assert.ok(Math.abs(box.y)-box.width/2>=.10-1e-7 && Math.abs(box.y)+box.width/2<=.225+1e-7);
  }
  assert.throws(()=>G.placeFeature(roads,'brick',{x:.7,y:0},{offset:.15}),/砖边/);
  const f=attach(roads,'brick',{x:.4,y:.1});
  assert.throws(()=>G.placeFeature(roads,'brick',{x:.4,y:0},{id:f.id}),/编号/);
  assert.throws(()=>G.makePiece('straight',{...road,features:[{...f,part:2}]}),/道路段/);
});

test('1 m brick spacing holds across open joins, the start seam and either direction of travel', () => {
  const road=G.makePiece('straight',{id:'A',length:2}),next=G.connect(G.makePiece('straight',{id:'B',length:2}),'out',at(road,'out'));
  const open=[road,next];
  attach(open,'brick',{x:1.2,y:.2});
  assert.throws(()=>G.placeFeature(open,'brick',{x:2.43,y:-.2}),/间隔/);
  attach(open,'brick',{x:2.44,y:-.2});
  assert.deepEqual(G.featureProblems(open),[]);
  const lap=G.example('oval'),last=lap.at(-1),prim=G.geometry(last).primitives[0],fraction=1-.5/G.lengthOf(prim);
  attach(lap,'brick',{x:.2,y:-.12});
  const [x,y]=G.sample(prim,fraction),heading=G.featurePose(last,{kind:'brick',part:0,along:fraction*G.lengthOf(prim),offset:0}).heading*radians(1);
  assert.throws(()=>G.placeFeature(lap,'brick',{x:x+.17*Math.sin(heading),y:y-.17*Math.cos(heading)}),/间隔/);
  const reverse=lap[2], flipped=G.connect(G.makePiece('straight',{id:reverse.id,length:reverse.length}),'out',at(lap[1],'out'));
  lap[2]=flipped;
  const f=attach(lap,'brick',{x:2.2,y:1.6},{pieceId:flipped.id});
  const wire=G.exportTrack(lap).objects.find(o=>o.primitive===2);
  approx(wire.along,flipped.length-f.along);approx(wire.offset,-f.offset);
});

test('brick curvature and crossing branch survive export, including the narrow outer margin at 50 cm radius', () => {
  const long=G.makePiece('curve-left',{id:'wide',radius:2,angle:180});
  function clickInside(along) {
    const a=along/long.radius;
    return {x:(long.radius-.165)*Math.sin(a),y:long.radius-(long.radius-.165)*Math.cos(a)};
  }
  attach([long],'brick',clickInside(.7));
  assert.throws(()=>G.placeFeature([long],'brick',clickInside(.7+1.245)),/间隔/);
  assert.doesNotThrow(()=>G.placeFeature([long],'brick',clickInside(.7+1.28)));
  for(const type of ['curve-left','curve-right']) {
    const curve=G.makePiece(type,{id:'c',radius:.5,angle:180}),p=G.geometry(curve).primitives[0],side=type==='curve-left'?1:-1;
    const [x,y]=G.sample(p,.5);
    const {feature}=G.placeFeature([curve],'brick',{x:x+.2,y});
    approx(feature.along,.25*Math.PI);assert.equal(Math.sign(feature.offset),-side);
    assert.throws(()=>G.placeFeature([curve],'brick',{x:x-.2,y}),/另一侧/);
  }
  const lap=G.example('cross'),p=lap[0],g=G.geometry(p).primitives[1],[x,y]=G.sample(g,.81);
  const f=attach(lap,'brick',{x:x-.17,y},{pieceId:p.id});
  assert.equal(f.part,1);
  const spec=G.exportTrack(lap),w=spec.objects[0],prim=spec.primitives[w.primitive];
  assert.equal(prim.piece_id,p.id);approx(prim.a[0],prim.b[0]);
  const [cx,cy]=G.sample(prim,w.along/G.lengthOf(prim)),h=G.tangent(prim,false)*radians(1);
  const actual=G.featurePose(p,f);approx(cx-w.offset*Math.sin(h),actual.x);approx(cy+w.offset*Math.cos(h),actual.y);
});

test('rotating a bend keeps its metric radius; each attachment meets with opposed outward tangents', () => {
  for (const sourceKey of ['in','out']) {
    const base = G.makePiece('straight',{id:'a',x:1.2,y:-2.3,heading:137,length:2});
    const bend = G.makePiece('curve-right',{id:'b',x:-2,heading:26,radius:.68,angle:71});
    const target = at(base,'out'), fitted = G.connect(bend,sourceKey,target), port=at(fitted,sourceKey);
    approx(port.x,target.x);approx(port.y,target.y); approx(angleDiff(port.heading,target.heading+180),0);
    const prim=G.geometry(fitted).primitives[0];approx(prim.radius,.68);
    approx(G.lengthOf(prim),.68*radians(71));
    assert.equal(bend.x,-2);
  }
});

test('an unconnected draft can report lengths and snap, but cannot insert a made-up connector on export', () => {
  const p=G.example('oval'); p[2].x+=.0001; // 0.1 mm: nearly identical on screen, still a real gap.
  const a=G.analyze(p);
  assert.equal(a.closed,false);assert.equal(a.openPorts.length,4);
  approx(a.length,G.analyze(G.example('oval')).length);
  assert.throws(()=>G.exportTrack(p),/接口/);
  const s=G.snap(p[2],p,.02);
  assert.ok(s);
  p[2]=s.piece;assert.equal(G.analyze(p).closed,true);
});

test('snapping does not use an occupied connector or jump to a remote one', () => {
  const a=G.makePiece('straight',{id:'a'}), b=G.connect(G.makePiece('straight',{id:'b'}),'in',at(a,'out'));
  const c=G.makePiece('straight',{id:'c',x:1.01,length:.30});
  assert.equal(G.snap(c,[a,b],.15),null);
  const s=G.snap({...c,x:2.06,heading:20},[a,b],.15);
  assert.equal(s.target.pieceId,'b');assert.equal(s.target.key,'out');
  approx(s.source.x,2);approx(s.source.y,0);approx(angleDiff(s.source.heading,s.target.heading+180),0);
});

test('corner fit closes an offset bend and straight while keeping both existing neighbours',()=>{
  // The photographed gap had opposing horizontal ports about 90 mm apart
  // axially and 55 mm apart laterally. The pieces were built entrance-to-entrance.
  const c=G.makePiece('curve-left',{id:'bend',x:.8422102952632456,y:5.012947184521335,heading:-180,radius:.8,angle:90});
  const s=G.makePiece('straight',{id:'lane',x:.9320192376106806,y:4.957463011138008,length:.6819678621656093});
  const cNext=G.connect(G.makePiece('curve-right',{id:'cNext',angle:45}),'in',at(c,'out'));
  const sNext=G.connect(G.makePiece('straight',{id:'sNext'}),'out',at(s,'out'));
  const before=[cNext,c,s,sNext], result=G.fitCurveToStraight(before,at(c,'in'),at(s,'in'));
  approx(result.curve.radius,.7445158266166727);approx(result.curve.angle,90);
  approx(result.straight.length,.8272609778963717);
  assert.equal(G.analyze(result.pieces).connections.length,3);
  assert.equal(result.pieces[0],cNext);assert.equal(result.pieces[3],sNext);
  approx(c.radius,.8);approx(s.length,.6819678621656093);
  assert.throws(()=>G.fitCurveToStraight(result.pieces,at(c,'in'),at(s,'in')),/已连接/);
});

test('corner fit restores the tangent in either travel direction on rotated layouts',()=>{
  const anchor=(p,fixed)=>G.connect(p,fixed.key,{...fixed,heading:fixed.heading+180});
  for(const side of ['curve-left','curve-right'])for(const cKey of ['in','out'])for(const sKey of ['in','out']){
    const c=G.makePiece(side,{id:'c',x:-3.4,y:2.1,heading:131,radius:.8,angle:78});
    const s=G.connect(G.makePiece('straight',{id:'s',length:1.3}),sKey,at(c,cKey));
    const cFixed=at(c,cKey==='in'?'out':'in'),sFixed=at(s,sKey==='in'?'out':'in');
    const movedC=anchor({...c,angle:74,radius:.75},cFixed),movedS=anchor({...s,length:1.28},sFixed);
    const result=G.fitCurveToStraight([movedC,movedS],at(movedC,cKey),at(movedS,sKey));
    for(const [piece,expected] of [[result.curve,c],[result.straight,s]]){
      for(const key of ['in','out']){
        const a=at(piece,key),b=at(expected,key);
        approx(a.x,b.x);approx(a.y,b.y);approx(angleDiff(a.heading,b.heading),0);
      }
    }
  }
});

test('corner fit rejects impossible radius or length, blocked joints and cut-off ramps',()=>{
  const c=G.makePiece('curve-left',{id:'c',radius:.8,angle:90});
  const lane=(x,y)=>G.makePiece('straight',{id:'s',x,y,heading:90,length:1});
  const fit=(s,others=[])=>G.fitCurveToStraight([c,s,...others],at(c,'out'),at(s,'in'));
  assert.throws(()=>fit(lane(.3,.8)),/半径/);
  assert.throws(()=>fit(lane(.7,-2)),/长度/);
  assert.throws(()=>fit({...lane(.7,.9),heading:1}),/转角/);
  const extra=G.makePiece('straight',{id:'occupied',x:.7,y:-.3,heading:90,length:1});
  assert.throws(()=>fit(lane(.7,.6),[extra]),/重叠/);
  const s=lane(.7,.2);
  s.features=[{kind:'ramp',id:'r',part:0,along:.68,height:.03,angle:15,radius:.1,platform:.24}];
  assert.deepEqual(G.featureProblems([c,s]),[]);
  assert.throws(()=>fit(s),/坡道/);
});

test('cached vacant ports produce the same drag snap and never grab a copy of the moving piece', () => {
  const others=G.example('oval').slice(0,2);
  const open=G.analyze(others).openPorts;
  const target=at(others[1],'out');
  const moving=G.makePiece('curve-right',{id:'moving',x:target.x+.058,y:target.y-.01,heading:168});
  const own=G.ports(moving);
  assert.equal(G.snapToPorts(moving,own),null);
  const expected=G.snap(moving,[...others,moving]);
  assert.equal(expected.target.pieceId,others[1].id);
  assert.deepEqual(G.snapToPorts(moving,[...own,...open]),expected);
});

function aimOnAxis(piece,key,length,lateral=0) {
  const fixed=at(piece,key==='in'?'out':'in'),theta=radians(piece.heading+(key==='in'?180:0));
  return {x:fixed.x+length*Math.cos(theta)-lateral*Math.sin(theta),
          y:fixed.y+length*Math.sin(theta)+lateral*Math.cos(theta)};
}

test('drag either handle: only the length changes, with the opposite joint and heading fixed', () => {
  const p=G.makePiece('straight',{id:'r',x:-7.4,y:3.2,heading:-117.3,length:1.7}), original={...p};
  for (const key of ['in','out']) for (const [distance,lateral,length] of [
    [3.83,1.77,3.83],[.8,-2.34,.8],[27,.6,20],[-.7,1,.25]
  ]) {
    const {piece:q,target}=G.stretchStraight(p,key,aimOnAxis(p,key,distance,lateral));
    assert.equal(target,null);assert.equal(q.id,p.id);assert.equal(q.heading,p.heading);approx(q.length,length);
    const fixed=key==='in'?'out':'in';approx(at(q,fixed).x,at(p,fixed).x);approx(at(q,fixed).y,at(p,fixed).y);
    const expected=aimOnAxis(p,key,length);approx(at(q,key).x,expected.x);approx(at(q,key).y,expected.y);
  }
  assert.deepEqual(G.stretchStraight(p,'in',at(p,'in')).piece,p);
  assert.deepEqual(p,original);
});

test('stretch snapping accepts actual join tolerance but never shifts or turns to meet a misaligned port', () => {
  const p=G.makePiece('straight',{id:'road'}), aim={x:2.04,y:.7},r=.12;
  const neighbour=G.makePiece('straight',{id:'receiver',x:2,y:G.JOIN_M*.8,heading:G.JOIN_DEG*.8});
  const good=at(neighbour,'in'),snap=G.stretchStraight(p,'out',aim,[good],r);
  assert.equal(snap.target,good);assert.equal(snap.piece.heading,0);assert.equal(snap.piece.x,0);
  assert.equal(at(snap.piece,'out').y,0);approx(snap.piece.length,2);
  assert.equal(G.analyze([snap.piece,neighbour]).connections.length,1);
  const reject=target=>{
    const free=G.stretchStraight(p,'out',aim,[target],r);assert.equal(free.target,null);approx(free.piece.length,aim.x);
  };
  reject({...good,y:G.JOIN_M*1.1});reject({...good,heading:-180+G.JOIN_DEG*1.1});
  reject({...good,heading:0});reject({...good,pieceId:p.id});reject({...good,x:2.2});
  assert.equal(G.stretchStraight(p,'out',{x:-2,y:0},[{...good,x:-2}],r).target,null);
  assert.equal(G.stretchStraight(p,'out',{x:21,y:0},[{...good,x:21}],r).target,null);
  assert.equal(G.stretchStraight(p,'out',aim,[good],0).target,null);
  const duplicate={...good,pieceId:'another'};
  assert.equal(G.stretchStraight(p,'out',aim,[good,duplicate],r).target,null);
  const joined=G.connect(G.makePiece('straight',{id:'other',length:.4}),'out',good);
  assert.equal(G.stretchStraight(p,'out',aim,G.analyze([neighbour,joined]).openPorts,r).target,null);
});

test('dragging either end of a shortened, rotated oval straight back to its mate really closes the lap', () => {
  const theta=radians(38),c=Math.cos(theta),s=Math.sin(theta);
  const lap=G.example('oval').map(p=>G.makePiece(p.type,{...p,
    x:-3.2+c*p.x-s*p.y,y:8.3+s*p.x+c*p.y,heading:p.heading+38}));
  const original=lap[0],others=lap.slice(1),candidates=G.analyze(others).openPorts;
  assert.equal(G.analyze(lap).closed,true);
  for(const key of ['in','out']){
    const short=G.stretchStraight(original,key,aimOnAxis(original,key,2.5)).piece;
    assert.equal(G.analyze([short,...others]).closed,false);
    const aim=aimOnAxis(short,key,original.length-.06,-.34);
    const fixed=G.stretchStraight(short,key,aim,candidates,.1);
    assert.ok(fixed.target);approx(fixed.piece.length,original.length);assert.equal(fixed.piece.heading,original.heading);
    const rebuilt=[fixed.piece,...others];
    assert.equal(G.analyze(rebuilt).closed,true);
    assert.ok(G.exportTrack(rebuilt).checks.largest_join_error_mm<1e-7);
  }
});

test('a near miss reports cross-track distance and angle at the physical tip without creating a joint', () => {
  const p=G.makePiece('straight',{id:'vertical',x:2,y:3,length:2,heading:-90});
  for (const key of ['in','out']) {
    const outward=at(p,key).heading, aim=aimOnAxis(p,key,2.45,-.8);
    const port={...aimOnAxis(p,key,2.50,-.008),heading:outward+180+3.4,pieceId:'next',key:'in'};
    const miss=G.stretchStraight(p,key,aim,[port],.09);
    assert.equal(miss.target,null);approx(miss.piece.length,2.45);assert.equal(miss.nearMiss.target,port);
    approx(miss.nearMiss.lateral,.008);approx(miss.nearMiss.angle,3.4);
    const outside={...port,...aimOnAxis(p,key,2.45,.1)};
    assert.equal(G.stretchStraight(p,key,aim,[outside],.09).nearMiss,null);
    assert.equal(G.stretchStraight(p,key,aim,[port],0).nearMiss,null);
    const reachable={...port,...aimOnAxis(p,key,2.49),heading:outward+180,pieceId:'reachable'};
    const snap=G.stretchStraight(p,key,aim,[port,reachable],.09);
    assert.equal(snap.target,reachable);assert.equal(snap.nearMiss,null);
  }
});

test('starter tracks have a single smooth native course, real room bounds and meaningful starts', () => {
  for (const [template,l] of [['oval',6+1.8*Math.PI],['cross',4.2+3.15*Math.PI],['club',27.363715789784806]]) {
    const p=G.example(template), m=G.exportTrack(p,'试跑'), a=G.analyze(p);
    assert.equal(a.closed,true);assert.equal(a.components,1);assert.equal(a.openPorts.length,0);
    approx(m.centreline_length,l);approx(m.centreline_length,m.primitives.reduce((n,e)=>n+e.length,0));
    assert.equal(m.road_width,.45);assert.equal(m.name,'试跑');assert.deepEqual(m.editor.pieces,p);
    assert.deepEqual(m.start.slice(0,2),G.sample(m.primitives[0],0));
    approx(m.start[2],radians(G.tangent(m.primitives[0],false)));
    assert.ok(m.checks.closed_error_mm<1e-7);assert.ok(m.checks.largest_tangent_join_error_deg<1e-8);
    assert.deepEqual(m.primitives.map(x=>x.id),m.primitives.map((_,i)=>i+1));
    for (const prim of m.primitives) for (let i=0;i<=40;i++) {
      const [x,y]=G.sample(prim,i/40),[[xmin,ymin],,[xmax,ymax]]=m.room.vertices;
      assert.ok(x-xmin>.225 && xmax-x>.225 && y-ymin>.225 && ymax-y>.225);
    }
    assert.equal(m.circle_centres.length,template==='club'?1:0);
    assert.equal(m.crosses.length,template==='cross'?1:0);
  }
});

test('a reversed single ring and eight still drive full tangent circles with sides relative to travel', () => {
  function stadium(type) {
    const a=G.makePiece('straight',{id:'start',length:2});
    const r=G.connect(G.makePiece(type,{id:'r',length:1.2,radius:.55}),'out',at(a,'out'));
    const b=G.connect(G.makePiece('curve-left',{id:'b',angle:180,radius:1}),'in',at(r,'in'));
    const c=G.connect(G.makePiece('straight',{id:'c',length:3.2}),'in',at(b,'out'));
    const d=G.connect(G.makePiece('curve-left',{id:'d',angle:180,radius:1}),'in',at(c,'out'));
    return G.exportTrack([a,d,c,r,b]); // layout array is explicitly not driving order
  }
  const f=stadium('figure8');
  assert.deepEqual(f.rings_info.map(x=>x.deg),[360,-360]);
  assert.deepEqual(f.primitives.filter(p=>p.piece_id==='r').map(p=>p.element),['直道','左圆环','右圆环','直道']);
  assert.ok(f.circle_centres[0][1]>0 && f.circle_centres[1][1]<0);
  assert.deepEqual(stadium('ring-left').rings_info.map(x=>x.deg),[-360]);
  const rings=stadium('ring-right').primitives.filter(p=>p.kind==='arc'&&p.piece_id==='r');
  assert.equal(rings[0].element,'左圆环');
  assert.ok(f.checks.largest_tangent_join_error_deg<1e-8);
});

test('a course with repeated figure eights keeps each left and right lap through export and copying', () => {
  const first=G.makePiece('figure8',{id:'first',length:4,radius:.55});
  const bend=G.makePiece('curve-left',{id:'east',angle:180,radius:2});
  const east=G.connect(bend,'in',at(first,'out'));
  const second=G.connect(G.makePiece('figure8',{...first,id:'second'}),'in',at(east,'out'));
  const west=G.connect({...bend,id:'west'},'in',at(second,'out'));
  const pieces=[first,east,second,west];
  const track=G.exportTrack(pieces);
  assert.deepEqual(track.rings_info.map(r=>[r.piece_id,r.deg]),[
    ['first',360],['first',-360],['second',360],['second',-360]]);
  assert.deepEqual(G.exportTrack(JSON.parse(JSON.stringify(track.editor)).pieces),track);
  const selection=G.selectionBundle(pieces,[{pieceId:first.id},{pieceId:second.id}]);
  let serial=0;
  const copies=G.translateBundle(pieces,selection,0,10,()=>'copy'+(++serial)).pieces.slice(pieces.length);
  assert.deepEqual(copies,[{...first,id:'copy1',y:first.y+10},{...second,id:'copy2',y:second.y+10}]);
});

test('a cross has two perpendicular, straight-through visits; two loops meeting only at a cross do not count as one lap', () => {
  const closed=G.exportTrack(G.example('cross'));
  const visits=closed.primitives.filter(e=>e.element==='十字直行');
  assert.equal(visits.length,2);assert.deepEqual(G.sample(visits[0],.5),G.sample(visits[1],.5));
  approx(Math.abs(angleDiff(G.tangent(visits[0]),G.tangent(visits[1]))),90);
  const cross=G.makePiece('cross',{id:'c',x:-1,length:2});
  function backToOpposite(start,id,r) {
    const turn1=G.connect(G.makePiece('curve-left',{id:'i'+id,radius:r,angle:180}),'in',at(cross,start));
    const line=G.connect(G.makePiece('straight',{id:'s'+id,length:2}),'in',at(turn1,'out'));
    const turn2=G.connect(G.makePiece('curve-left',{id:'o'+id,radius:r,angle:180}),'in',at(line,'out'));
    return [turn1,line,turn2];
  }
  const two=[cross,...backToOpposite('out',1,1),...backToOpposite('side-out',2,1.1)];
  const a=G.analyze(two);
  assert.equal(a.openPorts.length,0);assert.equal(a.components,2);assert.equal(a.closed,false);
  assert.throws(()=>G.exportTrack(two),/同一圈/);
});

test('a cross-ring crosses the same point twice via a tangent, mirrorable 270 degree return', () => {
  for(const side of ['left','right']){
    const p=G.makePiece('cross-ring',{id:'loop',x:1.4,y:-2,heading:32,length:.975,radius:.72,side});
    const sign=side==='left'?1:-1,lead=p.length+G.ROAD_WIDTH/2;
    const {ports,sections,primitives:[entry,loop,exit]}=G.geometry(p);
    assert.equal(ports.length,2);assert.equal(sections.length,1);
    assert.equal(loop.end_deg-loop.start_deg,sign*270);
    approx(angleDiff(G.tangent(exit),G.tangent(entry)),-sign*90);
    const crossing=G.sample(entry,lead/(lead+p.radius));
    const secondPass=G.sample(exit,p.radius/(lead+p.radius));
    approx(Math.hypot(crossing[0]-secondPass[0],crossing[1]-secondPass[1]),0);
    for(const [a,b] of [[entry,loop],[loop,exit]]){
      const end=G.sample(a,1),start=G.sample(b,0);
      approx(Math.hypot(end[0]-start[0],end[1]-start[1]),0);
      approx(angleDiff(G.tangent(a,true),G.tangent(b,false)),0);
    }
    const back=G.connect(G.makePiece(side==='left'?'curve-right':'curve-left',
      {id:'return',radius:lead,angle:270}),'in',at(p,'out'));
    const track=G.exportTrack([p,back]);
    approx(track.centreline_length,2*(lead+p.radius)+1.5*Math.PI*(lead+p.radius));
    assert.equal(track.crosses.length,1);approx(track.crosses[0][0],crossing[0]);approx(track.crosses[0][1],crossing[1]);
    assert.deepEqual(G.exportTrack(JSON.parse(JSON.stringify(track)).editor.pieces),track);
    assert.ok(track.checks.largest_tangent_join_error_deg<1e-8);
  }
  assert.throws(()=>G.makePiece('cross-ring',{side:'invalid'}),/方向/);
});

test('two default quarter turns join a default cross-ring to a default crossing', () => {
  for (const side of ['left','right']) {
    const ring = G.makePiece('cross-ring',{id:'ring',side,x:1.2,y:-2,heading:32});
    const bendType = side === 'left' ? 'curve-right' : 'curve-left';
    const first = G.connect(G.makePiece(bendType,{id:'first'}),'out',at(ring,'in'));
    const second = G.connect(G.makePiece(bendType,{id:'second'}),'in',at(ring,'out'));
    const cross = G.connect(G.makePiece('cross',{id:'cross'}),'out',at(second,'out'));
    const layout = G.analyze([ring,first,second,cross]);
    assert.equal(layout.connections.length,4);
    assert.equal(layout.components,1);
    const freeSide = side === 'left' ? 'side-in' : 'side-out';
    assert.deepEqual(layout.openPorts.map(p=>[p.pieceId,p.key]),[['cross','in'],['cross',freeSide]]);
  }
});

test('stacked, malformed and duplicate pieces never quietly become a valid course', () => {
  const [a,b]=G.example('oval');
  const dup=G.analyze([a,b,{...b,id:'b2'}]);assert.ok(dup.problems.some(t=>t.includes('重叠')));
  assert.ok(G.analyze([a,{...a}]).problems.some(t=>t.includes('编号重复')));
  assert.ok(G.analyze([{...a,x:NaN}]).problems.some(t=>t.includes('位置')));
  assert.throws(()=>G.makePiece('curve-left',{radius:.4}),/半径/);
  assert.throws(()=>G.makePiece('cross',{length:.4}),/长度/);
});

test('a cross-ring with zero outer straight connects at both crossing edges', () => {
  assert.equal(G.makePiece('cross-ring').length,.375);
  assert.throws(()=>G.makePiece('cross-ring',{length:-.001}),/长度/);
  for(const side of ['left','right']){
    const ring=G.makePiece('cross-ring',{id:'ring',length:0,side});
    const extension=.6;
    const after=G.connect(G.makePiece('straight',{id:'after',length:extension}),'in',at(ring,'out'));
    const bend=G.connect(G.makePiece(side==='left'?'curve-right':'curve-left',{
      id:'return',angle:270,radius:G.ROAD_WIDTH/2+extension}),'in',at(after,'out'));
    const before=G.connect(G.makePiece('straight',{id:'before',length:extension}),'in',at(bend,'out'));
    const track=G.exportTrack([ring,after,bend,before]);
    const [x,y]=track.crosses[0];
    for(const p of G.ports(ring))approx(Math.hypot(x-p.x,y-p.y),G.ROAD_WIDTH/2);
    assert.deepEqual(G.exportTrack(JSON.parse(JSON.stringify(track)).editor.pieces),track);
    assert.equal(track.editor.pieces[0].length,0);
  }
});
