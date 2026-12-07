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
  assert.ok(G.analyze([G.makePiece('figure8',{id:'f1'}),G.makePiece('figure8',{id:'f2',x:10})]).problems.some(t=>t.includes('最多放一个八字')));
  assert.throws(()=>G.makePiece('curve-left',{radius:.4}),/半径/);
  assert.throws(()=>G.makePiece('cross',{length:.4}),/长度/);
});
