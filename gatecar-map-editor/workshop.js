/* Local track workshop. The document contains physical pieces, not a fixed list of room gates. */
(() => {
  'use strict';
  const M = window.TrackPieces, F = window.TrackFeatureUI, $ = id => document.getElementById(id);
  const NS = 'http://www.w3.org/2000/svg';
  const clone = x => JSON.parse(JSON.stringify(x));
  const rad = Math.PI / 180, num = n => +n.toFixed(6), norm = a => ((a + 180) % 360 + 360) % 360 - 180;
  const groups = [['基础路段',['straight','curve-left','curve-right']],['赛道元素',['ring-left','ring-right','figure8','cross','cross-ring']],['路面设施',['ramp','brick','zebra']]];
  const tips = {
    straight:'选中直道后，拖两端的黄色双箭头可伸缩。另一端固定，直道方向不变。',
    'curve-left':'从入口向左转。自由摆放时按 R 逆时针转 15°。吸到接口或参考线时，按 R 固定吸附端换为右弯。',
    'curve-right':'从入口向右转。自由摆放时按 R 逆时针转 15°。吸到接口或参考线时，按 R 固定吸附端换为左弯。',
    'ring-left':'沿直道进入，在左侧绕一整圈后直行驶出。',
    'ring-right':'沿直道进入，在右侧绕一整圈后直行驶出。',
    figure8:'每处按行车方向先绕左环，再绕右环。可在同一张地图上重复放置。',
    cross:'四个接口分属两条直道；车辆只能穿过正对的出口。',
    'cross-ring':'先直穿十字，沿外侧圆弧绕行 270°，再从垂直方向直穿原路口。「路口外直道」设为 0 m 时，两个接口都在路口边缘。'
  };
  const glyphs = {
    straight:'M5 17H51','curve-left':'M8 26H18A18 18 0 0 0 36 8V3','curve-right':'M8 8H18A18 18 0 0 1 36 26V31',
    'ring-left':'M6 27H29A10.5 10.5 0 1 1 29.01 27H50','ring-right':'M6 7H29A10.5 10.5 0 1 0 29.01 7H50',
    figure8:'M6 17H28A6.8 6.8 0 1 1 28.01 17A6.8 6.8 0 1 0 28.02 17H50',
    cross:'M5 17H51M28 2V32',
    'cross-ring':'M4 22H35A8 8 0 1 0 27 14V32'
  };
  function icon(name){return `<svg class="ic" aria-hidden="true"><use href="#i-${name}"/></svg>`;}
  function glyph(t,side){const d=glyphs[t],mirror=t==='cross-ring'&&side==='right'?' transform="translate(0 34) scale(1 -1)"':'';return `<svg class="tile-icon" aria-hidden="true" viewBox="0 0 56 34"><g${mirror}><path class="outer" d="${d}"/><path class="ribbon" d="${d}"/><path class="axis" d="${d}"/></g></svg>`;}
  function el(tag,attrs={},text){const n=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);if(text!=null)n.textContent=text;return n;}
  const keyOf = port => port ? JSON.stringify([String(port.pieceId),port.key]) : '';
  const kind = k => Object.hasOwn(M.catalog,k);
  const fresh = which => ({name:({blank:'未命名赛道',oval:'基础椭圆',cross:'十字练习场',club:'环岛练习场'})[which],pieces:which==='blank'?[]:M.example(which)});
  function clean(input) {
    if (!input || typeof input !== 'object') throw Error('文件内容无效。');
    const raw = input.format === 'gatecar-piece-project' && input.version === 1 ? input :
      input.editor?.version === 1 ? {...input.editor,name:input.name} : null;
    if (!raw) throw Error('请选择拼装台保存的工程（.gatecar.json），或带有元件信息的仿真地图（.track.json）。');
    if (!Array.isArray(raw.pieces) || raw.pieces.length>M.MAX_PIECES) throw Error('工程元件列表无效或超过上限。');
    const seen = new Set();
    const pieces=raw.pieces.map(p=>{if(!p || p.id==null)throw Error('元件缺少编号。'); const q=M.makePiece(p.type,p);if(seen.has(q.id))throw Error('存在重复的元件编号。');seen.add(q.id);return q;});
    // A draft can be open or have a clearance issue after a neighbouring road
    // was removed. It must still open so that the user can move the fixture.
    for(const p of pieces)for(const f of p.features||[])M.featurePose(p,f);
    const launch=M.normalizeLaunch(pieces,raw.launch);
    return {name:String(raw.name||'未命名赛道').trim().slice(0,80)||'未命名赛道',pieces,...(launch?{launch}:{})};
  }
  const envelope = d => ({format:'gatecar-piece-project',version:1,name:d.name,pieces:d.pieces,...(d.launch?{launch:d.launch}:{})});
  let doc=fresh('club');
  let selected=null,featureId=null,tool='select',focusPort='',findIndex=0,analysis=M.analyze(doc.pieces,doc.launch);
  let selection=[];
  function setSelection(items){
    selection=items;
    const primary=items.at(-1);
    selected=primary?.pieceId??null;featureId=primary?.featureId??null;
  }
  function selectOnly(pieceId,featureId=null){setSelection(pieceId?[{pieceId,featureId}]:[]);}
  function toggleSelection(pieceId,featureId){
    if(featureId&&selection.some(item=>item.pieceId===pieceId&&!item.featureId))return;
    const exact=selection.some(item=>item.pieceId===pieceId&&(item.featureId??null)===featureId);
    // A host and one of its own fixtures cannot be transformed twice.
    const rest=selection.filter(item=>item.pieceId!==pieceId||(featureId&&item.featureId&&item.featureId!==featureId));
    setSelection(exact?rest:[...rest,{pieceId,featureId}]);
    focusPort='';lastHint='';
  }
  function isLaunchMark(pieceId,featureId){
    return doc.launch?.mode==='zebra'&&doc.launch.pieceId===pieceId&&doc.launch.featureId===featureId;
  }
  function currentBundle(){
    const bundle=M.selectionBundle(doc.pieces,selection);
    // Keep the first picked road as the group's heading reference through moves and copies.
    const itemKey=(pieceId,featureId)=>JSON.stringify([pieceId,featureId??null]);
    const order=new Map(selection.map((s,i)=>[itemKey(s.pieceId,s.featureId),i]));
    const rank=(id,feature)=>order.get(itemKey(id,feature));
    bundle.roads.sort((a,b)=>rank(a.id)-rank(b.id));
    bundle.fixtures.sort((a,b)=>rank(a.pieceId,a.feature.id)-rank(b.pieceId,b.feature.id));
    return bundle;
  }
  function groupLaunch(result,movedFixtures){
    const index=movedFixtures.findIndex(f=>isLaunchMark(f.pieceId,f.feature.id));
    return index>=0?{mode:'zebra',...result.selection.filter(item=>item.featureId)[index]}:doc.launch;
  }
  function commitGroup(result,movedFixtures=[]){
    checkpoint();
    doc.launch=groupLaunch(result,movedFixtures);
    doc.pieces=result.pieces;setSelection(result.selection);
    tool='select';focusPort='';pointer=null;pasteFixture=copiedFeatures=null;remember();
  }
  const isFixture=t=>Object.hasOwn(F.names,t);
  const fixtureDefaults=clone(M.featureDefaults);
  const defaults=Object.fromEntries(Object.entries(M.catalog).map(([k,v])=>[k,{...v.defaults,heading:0}]));
  const history=[],future=[],view={cx:0,cy:0,w:8}, board=$('board');
  let pointer=null,ghost=null,gesture=null,paletteDrag=null,panKey=false,drawPending=false,trialBusy=false,exportingPng=false;
  let portMark=null,lastHint='',toastTimer,serial=1,draggedButton=null,geometryCache=new WeakMap();
  let ghostAlignment=null;
  let ghostJoint=null,placementTurn=null,lastPlacement=null;
  const selectedPiece=()=>doc.pieces.find(p=>p.id===selected);
  const selectedFixture=()=>selectedPiece()?.features?.find(f=>f.id===featureId);
  let fixturePreview=null,fixtureHint='',copiedFeatures=null;
  let pasteFixture=null,boardCursor=null;
  const fixtureSettings=()=>pasteFixture??fixtureDefaults[tool];
  const open=()=>analysis.openPorts;
  const activePort=()=>open().find(p=>keyOf(p)===focusPort);
  function nextPort(){return activePort()||open().find(p=>p.pieceId===selected&&p.key==='out')||open().filter(p=>p.key==='out').at(-1)||open().at(-1);}
  const files=window.GateCarFiles.create({normalize:x=>envelope(clean(x)),status:(text,path='')=>{
    $('saveState').textContent=text;$('saveState').title=path;
  },warn:text=>notify(text,true)});
  function draftMark(){files.save(envelope(doc));}
  function pkg(){return {doc:clone(doc),selection,focusPort};}
  function checkpoint(){history.push(pkg());if(history.length>70)history.shift();future.length=0;}
  function clearFixturePreview(){fixturePreview=null;fixtureHint='';}
  function remember(){
    if(doc.launch?.mode==='zebra'&&!doc.pieces.find(p=>p.id===doc.launch.pieceId)?.features?.some(f=>f.id===doc.launch.featureId&&f.kind==='zebra')){
      doc.launch={mode:'road'};
    }
    analysis=M.analyze(doc.pieces,doc.launch);ghost=ghostJoint=placementTurn=lastPlacement=null;
    clearFixturePreview();portMark=null;lastHint='';draftMark();renderUI();draw();
  }
  function restore(s){doc=s.doc;setSelection(s.selection);focusPort=s.focusPort;tool='select';pointer=null;remember();}
  function undo(){if(!history.length)return;future.push(pkg());restore(history.pop());notify('已撤销');}
  function redo(){if(!future.length)return;history.push(pkg());restore(future.pop());notify('已重做');}
  function notify(text,error=false){const n=$('notice');n.textContent=text;n.dataset.error=String(error);n.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>{n.hidden=true;},error?6600:2300);}
  function uid(){while(doc.pieces.some(p=>p.id===`p${serial}`))serial++;return `p${serial++}`;}
  function size(){const b=board.getBoundingClientRect();return {w:Math.max(1,b.width),h:Math.max(1,b.height)};}
  function metre(){return view.w/size().w;}
  function coords(e){const b=board.getBoundingClientRect(),u=view.w/(b.width||1);return{x:view.cx+(e.clientX-b.left-b.width/2)*u,y:view.cy-(e.clientY-b.top-b.height/2)*u};}
  function overBoard(e){const r=board.getBoundingClientRect();return e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom;}
  function fit(){const b=M.bounds(doc.pieces),s=size();view.cx=(b.minX+b.maxX)/2;view.cy=(b.minY+b.maxY)/2;
    view.w=doc.pieces.length?Math.max(2.7,(b.maxX-b.minX)*1.16+.52,(b.maxY-b.minY)*1.16*s.w/s.h+.7*s.w/s.h):Math.max(5,4.3*s.w/s.h);
    pointer=null;ghost=null;clearFixturePreview();portMark=null;draw();}
  function zoom(f,at={x:view.cx,y:view.cy}){const w=Math.max(1.15,Math.min(190,view.w*f)),scale=w/view.w;view.cx=at.x+(view.cx-at.x)*scale;view.cy=at.y+(view.cy-at.y)*scale;view.w=w;refreshGhost();draw();}
  function pathOf(q) {
    let d='';
    for(const p of M.geometry(q).primitives){
      const a=M.sample(p,0);d+=`M${num(a[0])},${num(-a[1])}`;
      if(p.kind==='line')d+=`L${num(p.b[0])},${num(-p.b[1])}`;
      else{const delta=p.end_deg-p.start_deg,steps=Math.ceil(Math.abs(delta)/180);for(let j=1;j<=steps;j++){const b=M.sample(p,j/steps);d+=`A${p.radius},${p.radius} 0 0 ${delta>0?0:1} ${num(b[0])},${num(-b[1])}`;}}
    }
    return d;
  }
  function shape(q){if(!geometryCache.has(q))geometryCache.set(q,pathOf(q));return geometryCache.get(q);}
  function draftPng(){
    const b=M.bounds(doc.pieces),pad=.55;
    const width=b.maxX-b.minX+2*pad,height=b.maxY-b.minY+2*pad;
    const scale=2048/Math.max(width,height);
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(width*scale));
    canvas.height=Math.max(1,Math.round(height*scale));
    const ctx=canvas.getContext('2d');
    if(!ctx)throw Error('浏览器无法生成赛道图。');
    ctx.fillStyle='#374373';ctx.fillRect(0,0,canvas.width,canvas.height);
    // shape() already converts world +Y to SVG -Y, including the arc sweep.
    ctx.setTransform(scale,0,0,scale,(pad-b.minX)*scale,(b.maxY+pad)*scale);
    const lanes=new Path2D();
    for(const piece of doc.pieces)lanes.addPath(new Path2D(shape(piece)));
    ctx.lineWidth=M.ROAD_WIDTH;ctx.strokeStyle='#f5f5f7';ctx.stroke(lanes);
    for(const piece of doc.pieces)for(const f of piece.features||[]){
      const pose=M.featurePose(piece,f),l=pose.length,w=pose.width;
      ctx.save();ctx.translate(pose.x,-pose.y);ctx.rotate(-pose.heading*rad);
      if(f.kind==='zebra'){
        ctx.fillStyle='#141414';
        for(const offset of M.ZEBRA.offsets)ctx.fillRect(-l/2,offset-M.ZEBRA.stripeWidth/2,l,M.ZEBRA.stripeWidth);
        ctx.restore();continue;
      }
      if(f.kind==='ramp'){
        const run=(l-f.platform)/(2*l),gradient=ctx.createLinearGradient(-l/2,0,l/2,0);
        gradient.addColorStop(0,'#ccd0d6');gradient.addColorStop(run,'#f5f5f7');
        gradient.addColorStop(1-run,'#f5f5f7');gradient.addColorStop(1,'#ccd0d6');
        ctx.fillStyle=gradient;
      }else ctx.fillStyle='#ae5039';
      ctx.fillRect(-l/2,-w/2,l,w);ctx.restore();
    }
    return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error('浏览器生成 PNG 失败。')),'image/png'));
  }
  function stroke(d,color,width,extra={}){return el('path',{d,fill:'none',stroke:color,'stroke-width':width,'stroke-linecap':'butt','stroke-linejoin':'round',...extra});}
  const appendFragment=(id,f)=>$(id).replaceChildren(f);
  const frag=()=>document.createDocumentFragment();
  // Moving the placement preview must not rebuild a large, otherwise unchanged layout.
  let roadStamp=[],portStamp=[],handleStamp=[],fixtureStamp=[];
  const same=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
  function drawRoads(pieces,u,guides,active,moved,start){
    const rs=frag(),fills=frag(),lines=frag(),hits=frag();
    const paths=pieces.map(p=>[p,shape(p)]);
    const picked=new Set(active?.filter(item=>!item.featureId).map(item=>item.pieceId));
    for(const [p,d] of paths)rs.append(stroke(d,picked.has(p.id)?'#49dba9':'#a4babc',picked.has(p.id)?.51:.455));
    for(const [p,d] of paths)fills.append(stroke(d,picked.has(p.id)?'#cdeddd':'#e6eeeb',.414));
    rs.append(fills);
    if(guides)for(const [p,d] of paths)lines.append(stroke(d,picked.has(p.id)?'#237c62':'#859a97',.012,{'stroke-dasharray':'.085 .065'}));
    rs.append(lines);
    if(!moved)for(const {a} of analysis.connections){
      const dx=-Math.sin(a.heading*rad)*.202,dy=Math.cos(a.heading*rad)*.202;
      rs.append(stroke(`M${a.x-dx} ${-a.y+dy}l${2*dx} ${-2*dy}`,'#adbebb',Math.max(.007,.67*u),{'pointer-events':'none'}));
    }
    if(start){
      const transform=`translate(${start.x} ${-start.y}) rotate(${-start.heading})`;
      const onTape=doc.launch?.mode==='zebra';
      if(onTape)rs.append(stroke('M-.055 -.22V-.34','#263d44',.009,{transform}));
      const flag=onTape?{y:-.34,height:.075}:{y:-.217,height:.434};
      rs.append(el('rect',{x:-.055,width:.11,...flag,fill:'url(#checks)',stroke:'#263d44','stroke-width':.007,transform}));
      const needle=el('g',{transform});
      needle.append(el('path',{d:'M.09 -.059L.20 0 .09 .059Z',fill:'#156b50'}));rs.append(needle);
    }
    for(const [p,d] of paths){const hit=stroke(d,'transparent',Math.max(.45,10*u),{'data-piece-id':p.id,'pointer-events':'stroke'});hit.append(el('title',{},M.catalog[p.type].label+' · 点选或拖动'));hits.append(hit);}
    appendFragment('roadsLayer',rs);appendFragment('hitsLayer',hits);
  }
  function drawPorts(visiblePorts,u,selectedVisible,moved){
    const ports=frag();
    if(!moved && selectedVisible && selection.length===1&&selectedPiece()&&!selectedFixture()){
      const target=selectedPiece(),list=M.ports(target);
      for(const p of list.filter(p=>!open().some(q=>keyOf(q)===keyOf(p))))ports.append(el('circle',{cx:p.x,cy:-p.y,r:4*u,fill:'#153f3b',stroke:'#aff5d6','stroke-width':1.5*u,'pointer-events':'none'}));
    }
    for(const p of visiblePorts){
      const hot=keyOf(p)===keyOf(portMark)||keyOf(p)===focusPort;
      const g=el('g',{'data-port-piece':p.pieceId,'data-port-key':p.key,transform:`translate(${p.x},${-p.y})`,style:'cursor:crosshair'});
      if(hot)g.append(el('circle',{r:11*u,fill:'none',stroke:'#f2c674','stroke-width':1.5*u}));
      g.append(el('circle',{r:8*u,fill:'#143c37',stroke:hot?'#f6cc76':'#80ddbe','stroke-width':1.5*u}));
      g.append(stroke(`M${-3.5*u} 0H${3.5*u}M0 ${-3.5*u}V${3.5*u}`,hot?'#ffe9ba':'#b6f4df',1.4*u));
      g.append(el('circle',{r:13*u,fill:'transparent'}));ports.append(g);
    }
    appendFragment('portsLayer',ports);
  }
  function resizeCursor(heading){
    return ['ew-resize','nesw-resize','ns-resize','nwse-resize'][(Math.round(heading/45)%4+4)%4];
  }
  function drawHandles(piece,u,activeEnd,snapped){
    const layer=frag();
    if(piece){
      const offset=Math.max(0,(39-piece.length/u)/2); // Keep both grips usable for a short, zoomed-out piece.
      for(const p of M.ports(piece)){
        const shift=offset*(p.key==='in'?-1:1);
        const g=el('g',{transform:`translate(${p.x},${-p.y}) rotate(${-piece.heading}) scale(${u})`});
        if(activeEnd&&p.key!==activeEnd){
          g.append(el('circle',{r:4.8,fill:'#1b3e3d',stroke:'#b6e6ce','stroke-width':1.8,'pointer-events':'none'}));
        }else{
          g.setAttribute('data-resize-end',p.key);g.setAttribute('data-resize-piece',piece.id);
          g.dataset.snapped=String(!!activeEnd&&snapped);g.style.cursor=resizeCursor(piece.heading);
          const label=`拖动${p.key==='in'?'入口':'出口'}伸缩直道，另一端固定`;
          g.setAttribute('aria-label',label);g.append(el('title',{},label));
          if(shift)g.append(stroke(`M0 0H${shift}`,'#ffd88b',1.3));
          const grip=el('g',{transform:`translate(${shift},0)`});
          grip.append(el('rect',{x:-10,y:-7,width:20,height:14,rx:4,class:'resize-grip'}),
            el('path',{d:'M-6 0H6M-6 0l3-3m-3 3 3 3M6 0 3-3m3 3-3 3',class:'resize-arrow'}),
            el('rect',{x:-13,y:-11,width:26,height:22,rx:5,fill:'transparent'}));
          g.append(grip);
        }
        layer.append(g);
      }
    }
    appendFragment('resizeLayer',layer);
  }
  function missHint(miss){
    if(!miss)return '';
    const parts=[];
    if(miss.lateral>M.JOIN_M)parts.push(`横向差 ${+((miss.lateral*1000).toFixed(2))} mm`);
    if(miss.angle>M.JOIN_DEG)parts.push(`方向差 ${+(miss.angle.toFixed(2))}°`);
    return parts.join('，');
  }
  function drawStretchInfo(g,u,preview){
    const tag=$('stretchReadout'),input=$('prop-length');
    if(!g){
      if(!tag.hidden){
        tag.hidden=true;
        if(input&&tool==='select'&&selectedPiece()?.type==='straight')input.value=num(selectedPiece().length);
      }
      return;
    }
    const q=g.preview||g.initial,a=M.ports(q).find(p=>p.key===g.end);
    const near=missHint(g.nearMiss),matched=!!g.target,along=g.end==='in'?-1:1;
    const ext=30*u*along,dx=ext*Math.cos(q.heading*rad),dy=ext*Math.sin(q.heading*rad);
    preview.append(stroke(`M${a.x} ${-a.y}l${dx} ${-dy}`,matched?'#93f3c5':'#f4cb79',1.3*u,{'stroke-dasharray':`${4*u} ${3*u}`}));
    if(matched)preview.append(el('circle',{cx:a.x,cy:-a.y,r:15*u,fill:'none',stroke:'#88efba','stroke-width':2*u}));
    tag.hidden=false;tag.dataset.snapped=String(matched);
    tag.textContent=`${q.length.toFixed(3)} m · ${g.problem|| (matched?'已吸附，松开接上':near||'沿原方向伸缩')}`;
    if(input)input.value=num(q.length);
  }
  function drawAlignmentGuide(preview,axis,{source,target},u){
    const margin=16*u;
    const ends=axis==='horizontal'
      ? {x1:Math.min(source.x,target.x)-margin,x2:Math.max(source.x,target.x)+margin,y1:-target.y,y2:-target.y}
      : {x1:target.x,x2:target.x,y1:-Math.max(source.y,target.y)-margin,y2:-Math.min(source.y,target.y)+margin};
    const line=el('line',{id:axis+'SnapGuide',...ends,
      'data-source-piece':source.pieceId,'data-source-key':source.key,'data-target-piece':target.pieceId,'data-target-key':target.key});
    const marks=el('g',{class:'alignment-guide'});
    marks.append(line);
    for(const p of [source,target])marks.append(el('circle',{cx:p.x,cy:-p.y,r:3.5*u}));
    preview.append(marks);
  }
  function draw(){
    const {w,h}=size(),vH=view.w*h/w,ux=view.cx-view.w/2,uy=-view.cy-vH/2;
    board.setAttribute('viewBox',`${ux} ${uy} ${view.w} ${vH}`);
    for(const [k,v] of Object.entries({x:ux,y:uy,width:view.w,height:vH}))$('gridPlane').setAttribute(k,v);
    const u=view.w/w,preview=frag();
    const stretch=gesture?.kind==='stretch'?gesture:null;
    const moved=(stretch||gesture?.kind==='move')&&gesture.moved?gesture.preview:null;
    const group=gesture?.kind==='group'&&gesture.moved?gesture:null;
    const displayed=group?.result?.pieces??doc.pieces;
    const guides=$('guides').checked,selectedVisible=tool==='select',active=selectedVisible?(group?.result?.selection??selection):null;
    board.dataset.mode=tool;
    const nextRoad=[displayed,analysis,moved,u,guides,active,!!group];
    if(!same(nextRoad,roadStamp)){
      roadStamp=nextRoad;
      const roads=moved?displayed.map(p=>p.id===moved.id?moved:p):displayed;
      const tapeStart=group?.result&&group.hasStartTape?
        M.analyze(roads,groupLaunch(group.result,group.bundle.fixtures)).zebraStart:analysis.zebraStart;
      drawRoads(roads,u,guides,active,moved||group,tapeStart??roads[0]);
    }
    const movingFixture=gesture?.kind==='fixtureMove'&&gesture.moved&&fixturePreview;
    const nextFixtures=[displayed,moved,active,!!movingFixture];
    if(!same(fixtureStamp,nextFixtures)){
      fixtureStamp=nextFixtures;
      const layer=frag();
      for(const original of displayed){
        const host=moved?.id===original.id?moved:original;
        for(const f of host.features||[]){
          const picked=active?.some(item=>item.pieceId===host.id&&item.featureId===f.id);
          if(picked&&movingFixture)continue;
          layer.append(F.symbol(host,f,el,picked));
        }
      }
      appendFragment('featuresLayer',layer);
    }
    const visiblePorts=group?group.freePorts:moved?(stretch?stretch.visiblePorts:gesture.freePorts):open();
    const nextPorts=[visiblePorts,u,active,!moved,focusPort,keyOf(portMark)];
    if(!same(nextPorts,portStamp)){portStamp=nextPorts;drawPorts(visiblePorts,u,selectedVisible,moved||group);}
    if(ghost){
      const d=shape(ghost);preview.append(stroke(d,'#76dab1',.47,{opacity:'.88'}),stroke(d,'#4d9789',.405,{opacity:'.82'}),stroke(d,'#c1ffe4',.018,{'stroke-dasharray':'.07 .048'}));
      const p=M.ports(ghost)[0];preview.append(el('circle',{cx:p.x,cy:-p.y,r:4*u,fill:'#fbc56e'}));
    }
    const alignment=group?(group.result&&group.fit.alignment):moved?gesture.alignment:ghost&&ghostAlignment;
    if(alignment?.horizontal)drawAlignmentGuide(preview,'horizontal',alignment.horizontal,u);
    if(alignment?.vertical)drawAlignmentGuide(preview,'vertical',alignment.vertical,u);
    if(fixturePreview){
      const symbol=F.symbol(fixturePreview.host,fixturePreview.feature,el,true);
      symbol.setAttribute('opacity','.76');preview.append(symbol);
    }
    if(isFixture(tool)||gesture?.kind==='fixtureMove')statusText();
    const choice=selectedVisible&&!$('multiSelect').checked&&selection.length===1&&!selectedFixture()&&(!moved||stretch)?(stretch?.preview||selectedPiece()):null;
    const handle=choice?.type==='straight'?choice:null, nextHandles=[handle,u,stretch?.end,!!stretch?.target];
    if(!same(handleStamp,nextHandles)){handleStamp=nextHandles;drawHandles(...nextHandles);}
    drawStretchInfo(stretch,u,preview);
    appendFragment('previewLayer',preview);
    const len=[.1,.25,.5,1,2,5,10,20].reduce((a,b)=>Math.abs(b/u-54)<Math.abs(a/u-54)?b:a,1);
    $('scaleRule').style.width=`${len/u}px`;$('scaleLabel').textContent=len<1?`${len*100} cm`:`${len} m`;
    $('canvasEmpty').hidden=!!doc.pieces.length||!!ghost;
    board.style.cursor=(stretch?resizeCursor(stretch.initial.heading):gesture?.kind==='pan'?'grabbing':panKey||tool==='pan'?'grab':kind(tool)||isFixture(tool)?'crosshair':['move','group','fixtureMove'].includes(gesture?.kind)?'grabbing':'default');
  }
  function schedule(){if(drawPending)return;drawPending=true;requestAnimationFrame(()=>{drawPending=false;draw();});}
  function buildPalette(){
    const root=$('palette');
    for(const [group,types] of groups){
      const container=document.createElement('section');container.className='palette-group';
      const title=document.createElement('h3');title.className='group-title';title.textContent=group;container.append(title);
      const row=document.createElement('div');row.className='tiles';container.append(row);
      for(const t of types){const b=document.createElement('button');b.className='tile';b.type='button';b.dataset.pieceType=t;b.setAttribute('aria-pressed','false');b.title=F.tips[t]||tips[t];b.innerHTML=isFixture(t)?`${F.glyph(t)}<span>${F.names[t]}</span>`:`${glyph(t)}<span>${M.catalog[t].label}</span>`;row.append(b);}
      root.append(container);
    }
  }
  function statusText(message){
    if(message)lastHint=message;
    const choice=kind(tool);
    const text=fixtureHint || lastHint || (isFixture(tool)?F.tips[tool]:choice?`正在放置${M.catalog[tool].label}：点画布自由摆放，点绿色接口续接。右键或 Esc 取消。`
      :tool==='pan'?'拖动画布平移；滚轮或右下角的 ＋ / − 可以缩放。'
      :selection.length>1?`已选 ${selection.length} 项，拖动选中项可整组移动，Ctrl+C / Ctrl+V 复制粘贴。`
      :$('multiSelect').checked?'点选元件加入选区，再点一次移出。拖动已选元件可移动选区。'
      :selectedFixture()?'拖动设施可重新放置，右侧可调整参数，Delete 删除。'
      :selectedPiece()?.type==='straight'?'拖黄色双箭头拉长或缩短，另一端固定。拖路面可搬移；右键或 Esc 取消选择。'
      :selectedPiece()?'拖路面可搬移元件；右键或 Esc 取消选择。'
      :doc.pieces.length?'点元件查看设置，或从元件库选一块放到画布上。':'先选左侧的一种元件，再点画布决定它的位置。');
    $('boardStatus').textContent=text;
  }
  function renderCurveJoints(){
    const tools=$('curveJointTools'),choice=$('curveJointChoice'),button=$('fitCurveJoint'),hint=$('curveJointHint');
    tools.hidden=true;
    if(tool!=='select'||selection.length>1||featureId||open().length<2)return;
    const order=new Map(doc.pieces.map((p,i)=>[p.id,i]));
    const host=p=>doc.pieces[order.get(p.pieceId)];
    const curves=open().filter(p=>host(p).type.startsWith('curve-'));
    const straights=open().filter(p=>host(p).type==='straight');
    const label=p=>`${order.get(p.pieceId)+1}号${M.catalog[host(p).type].label}${p.key==='in'?'入口':'出口'}`;
    const pairs=[];
    for(const curve of curves)for(const straight of straights){
      const gap=Math.hypot(curve.x-straight.x,curve.y-straight.y);
      if(gap<=.30)pairs.push({curve,straight,gap});
    }
    if(!pairs.length)return;
    tools.hidden=false;
    pairs.sort((a,b)=>a.gap-b.gap);
    choice.replaceChildren(new Option('选择要对齐的一处开口',''));
    for(const {curve,straight,gap} of pairs)
      choice.add(new Option(`${label(curve)} ↔ ${label(straight)} · ${+(gap*100).toFixed(1)} cm`));
    choice.hidden=pairs.length===1;
    const atPort=pairs.filter(({curve,straight})=>keyOf(curve)===focusPort||keyOf(straight)===focusPort);
    const atPiece=pairs.filter(({curve,straight})=>selected===curve.pieceId||selected===straight.pieceId);
    const matches=atPort.length?atPort:atPiece;
    choice.selectedIndex=pairs.length===1?1:matches.length===1?pairs.indexOf(matches[0])+1:0;
    function showChoice(){
      button.disabled=choice.selectedIndex<=0;
      hint.textContent=choice.hidden?choice.selectedOptions[0].text:'';
    }
    choice.onchange=showChoice;
    showChoice();
    button.onclick=()=>{
      const pair=pairs[choice.selectedIndex-1];
      if(!pair||gesture)return;
      try{
        const result=M.fitCurveToStraight(doc.pieces,pair.curve,pair.straight);
        checkpoint();doc.pieces=result.pieces;focusPort='';remember();
        const message=`接口已对齐。弯道半径 ${num(result.curve.radius)} m，直道长度 ${num(result.straight.length)} m。`;
        statusText(message);notify(message);
      }catch(error){hint.textContent=error.message;notify(error.message,true);}
    };
  }
  function renderUI(){
    if(document.activeElement!==$('docName'))$('docName').value=doc.name;
    $('docName').style.width=`${Math.max(6,Math.min(20,Array.from(doc.name).reduce((a,c)=>a+(c.codePointAt(0)>255?1.7:1),0)+1.3))}ch`;
    $('undo').disabled=!history.length;$('redo').disabled=!future.length;
    for(const b of document.querySelectorAll('[data-piece-type]'))b.setAttribute('aria-pressed',String(b.dataset.pieceType===tool));
    $('toolSelect').setAttribute('aria-pressed',String(tool==='select'));$('toolPan').setAttribute('aria-pressed',String(tool==='pan'));
    $('pieceCount').textContent=doc.pieces.reduce((n,p)=>n+1+(p.features?.length||0),0);$('trackLength').textContent=analysis.length.toFixed(2);
    const state=$('routeStatus');state.dataset.ok=String(analysis.closed);
    state.textContent=analysis.closed?'已闭合':!doc.pieces.length?'空画布':open().length?`${open().length} 个开口`:'待检查';
    $('routeDetail').textContent=analysis.closed?'所有接口已接入同一圈，可以试跑。':analysis.problems.join(' ');
    renderCurveJoints();
    $('findPort').hidden=!open().length;$('tryTrack').disabled=trialBusy||!analysis.closed;$('exportTrack').disabled=!analysis.closed;
    $('exportPng').disabled=!doc.pieces.length||exportingPng;
    $('tryTrack').title=analysis.closed?'用这张地图打开北科大视觉循迹仿真':'所有元件拼成一圈后即可试跑';
    $('statusDot').dataset.open=String(!analysis.closed);
    const mayAppend=kind(tool)&&(!doc.pieces.length||!!nextPort());
    $('append').disabled=!mayAppend;$('append').querySelector('span').textContent=doc.pieces.length?'接到开口':'放在画布中央';
    $('append').closest('.append-box').hidden=isFixture(tool);
    $('appendHelp').textContent=!kind(tool)?'先选一种元件，再快速续接。':!doc.pieces.length?'也可以点画布任意位置放下。':nextPort()?'连续点击，可从同一端向前拼。':'当前没有开口，可在空处另放一块。';
    const picker=$('piecePicker');$('pickerWrap').hidden=!doc.pieces.length;
    picker.replaceChildren(new Option('从列表选择…',''));
    for(const [i,p] of doc.pieces.entries()){
      picker.add(new Option(`${i+1} · ${M.catalog[p.type].label}${i===0&&!analysis.zebraStart?'（起点）':''}`,p.id));
      if(tool==='select'&&selected===p.id&&!featureId)picker.selectedIndex=picker.length-1;
      for(const f of p.features||[]){
        const opt=new Option(`　↳ ${F.names[f.kind]} · ${+(f.along*100).toFixed(1)} cm${isLaunchMark(p.id,f.id)?'（起点）':''}`,JSON.stringify([p.id,f.id]));
        opt.dataset.hostId=p.id;opt.dataset.featureId=f.id;picker.add(opt);
        if(tool==='select'&&selected===p.id&&featureId===f.id)picker.selectedIndex=picker.length-1;
      }
    }
    properties();statusText();
  }
  function addAutomaticStartOption(holder){
    if(!doc.launch||!doc.pieces.some(p=>p.features?.some(f=>f.kind==='zebra')))return;
    const button=document.createElement('button');
    button.type='button';button.className='start-at';button.textContent='恢复自动发车（首条标线前 40 cm）';
    button.onclick=()=>{checkpoint();delete doc.launch;remember();};
    holder.querySelector('.property-buttons').append(button);
  }
  function properties(){
    if(tool==='select'&&selection.length>1){
      const bundle=currentBundle(),road=bundle.roads[0],reference=road??bundle.fixtures[0];
      const host=road??doc.pieces.find(p=>p.id===reference.pieceId);
      const type=M.catalog[host.type].label;
      const basis=`第 ${doc.pieces.indexOf(host)+1} 块${type}`+(road?'的入口':`上的${F.names[reference.feature.kind]}`);
      $('properties').innerHTML=`<div class="selected-lead"><div id="propertyTitle"><small>已选 ${selection.length} 项</small><strong>组合元件</strong></div></div>
        <div class="property-form"><label class="property-row" for="groupHeading"><span>组合角度</span><span class="field-unit"><input id="groupHeading" type="number" step="any" required value="${num(reference.heading)}" aria-describedby="groupHeadingHint"><small>°</small></span></label>
        <p class="property-tip" id="groupHeadingHint">以${basis}为准。0° 向右，逆时针为正。</p></div>
        <div class="property-buttons"><button id="duplicate">${icon('copy')}复制一组</button><button class="danger" id="delete">${icon('trash')}删除所选</button></div>`;
      const field=$('groupHeading');
      field.onblur=()=>{
        if(!field.isConnected||field.value===field.defaultValue)return;
        const value=field.valueAsNumber;
        field.value=field.defaultValue;
        if(!Number.isFinite(value)){notify('请输入有效的组合角度。',true);return;}
        const delta=norm(value-reference.heading);
        if(Math.abs(delta)<1e-9)return;
        try{commitGroup(M.rotateBundle(doc.pieces,bundle,delta),bundle.fixtures);}
        catch(err){notify(err.message,true);}
      };
      field.onkeydown=e=>{
        if(e.key==='Enter'&&!e.isComposing){e.preventDefault();field.blur();}
      };
      $('duplicate').onclick=()=>{try{pasteGroup(bundle,null,null);}catch(err){notify(err.message,true);}};
      $('delete').onclick=removeSelected;return;
    }
    const holder=$('properties'),fixture=isFixture(tool)?{...fixtureSettings(),kind:tool}:tool==='select'&&selectedFixture();
    if(fixture){
      const hasApproach=fixture.kind!=='zebra'||isFixture(tool)||M.zebraHasApproach(selectedPiece(),fixture,doc.pieces,analysis);
      const launchMark=tool==='select'&&fixture.kind==='zebra'?{
        selected:isLaunchMark(selected,fixture.id),choose:()=>{
          checkpoint();doc.launch={mode:'zebra',pieceId:selected,featureId:fixture.id};remember();
          notify('已将发车点设在这条斑马线的中心。');
        }
      }:null;
      F.inspector(holder,fixture,isFixture(tool),changeFixtureProperty,removeSelected,()=>setTool('select'),hasApproach,launchMark);
      if(launchMark)addAutomaticStartOption(holder);
      return;
    }
    const placing=kind(tool),p=placing?{type:tool,...defaults[tool]}:tool==='select'?selectedPiece():null;
    if(!p){holder.innerHTML='<div class="intro-card"><strong id="propertyTitle">从画布选一块元件</strong><p>选中后可改长度、半径或朝向。</p></div><ol class="guide-steps"><li><b>01</b><span>选元件，点画布放下。</span></li><li><b>02</b><span>在绿色接口点一下，下一段会自动对齐。</span></li><li><b>03</b><span>接成一圈后，点「去仿真试跑」。</span></li></ol>';return;}
    const def=M.catalog[p.type],labels={length:p.type==='cross'?'两轴长度':p.type==='cross-ring'?'路口外直道':p.type.includes('ring')||p.type==='figure8'?'直道总长':'直道长度',radius:'中心线半径',angle:'弯道转角',heading:'入口朝向'};
    const ranges={...def.limits,heading:[-360,360]};
    let fields='';
    for(const [f,[lo,hi]] of Object.entries(ranges)){const isDeg=f==='heading'||f==='angle',v=num(p[f]);fields+=`<label class="property-row" for="prop-${f}"><span>${labels[f]}</span><span class="field-unit"><input id="prop-${f}" data-property="${f}" type="number" min="${lo}" max="${hi}" step="any" value="${v}" aria-label="${labels[f]}"><small>${isDeg?'°':'m'}</small></span></label>`;}
    if(p.type==='cross-ring')fields+=`<label class="property-row" for="prop-side"><span>从入口看</span><select id="prop-side"><option value="left"${p.side==='left'?' selected':''}>向左回绕</option><option value="right"${p.side==='right'?' selected':''}>向右回绕</option></select></label>`;
    const swapTypes=['straight','ring-left','ring-right','figure8'];
    const replacement=!placing&&swapTypes.includes(p.type)?`<label class="property-row" for="replaceType"><span>同长替换</span><select id="replaceType">${swapTypes.map(t=>`<option value="${t}"${t===p.type?' selected':''}>${M.catalog[t].label}</option>`).join('')}</select></label>`:'';
    const isStart=!placing&&doc.launch?.mode==='road'&&p===doc.pieces[0];
    const startLabel=isStart?'当前发车点 · 元件入口':'从这块元件发车';
holder.innerHTML=`<div class="selected-lead">${glyph(p.type,p.side)}<div><small>${placing?'待放置元件':'已选中元件'}</small><strong id="propertyTitle">${def.label}</strong></div></div><div class="property-form">${fields}${replacement}</div><div class="property-buttons"><button id="rotateLeft" title="绕入口逆时针旋转 15°">↺ 左转 15°</button><button id="rotateRight" title="绕入口顺时针旋转 15°">↻ 右转 15°</button>${placing?`<button class="start-at" id="donePlacing">${icon('cursor')}完成放置</button>`:`<button id="duplicate">${icon('copy')}复制</button><button class="danger" id="delete">${icon('trash')}删除</button><button class="start-at" id="startHere" ${isStart?'disabled':''}>⚑ ${startLabel}</button>`}</div><p class="property-tip">${tips[p.type]}</p>`;
    for(const input of holder.querySelectorAll('[data-property]'))input.addEventListener('change',()=>changeProperty(input.dataset.property,input.valueAsNumber));
    if($('prop-side'))$('prop-side').onchange=e=>changeProperty('side',e.target.value);
    $('rotateLeft').onclick=()=>rotate(15);$('rotateRight').onclick=()=>rotate(-15);
    if(placing)$('donePlacing').onclick=()=>setTool('select');
    if(!placing){
      $('delete').onclick=removeSelected;$('duplicate').onclick=duplicate;
      if($('replaceType'))$('replaceType').onchange=ev=>replaceSelected(ev.target.value);
      $('startHere').onclick=()=>{
        checkpoint();doc.pieces=[p,...doc.pieces.filter(z=>z!==p)];doc.launch={mode:'road'};remember();
        notify('发车点已移到这个元件的入口。');
      };
      addAutomaticStartOption(holder);
    }
  }
  function setTool(t,fixtureTemplate=null){
    $('multiSelect').checked=t==='multi-select';
    if(t==='multi-select')t='select';
    tool=t;gesture=null;ghost=null;copiedFeatures=null;pasteFixture=fixtureTemplate;clearFixturePreview();portMark=null;pointer=null;lastHint='';
    placementTurn=null;if(kind(t))lastPlacement=null;
    renderUI();draw();
  }
  function validateFixtures(pieces){
    if(!pieces.some(p=>p.features?.length))return;
    const problem=M.featureProblems(pieces)[0];
    if(problem)throw Error(problem);
  }
  function changeRoad(p,q){
    const pieces=doc.pieces.map(old=>old===p?q:old);
    validateFixtures(pieces);checkpoint();doc.pieces=pieces;remember();
  }
  function withoutFixture(pieces,host,id){
    return pieces.map(p=>p.id!==host?p:{...p,features:p.features.filter(f=>f.id!==id)});
  }
  function withFixture(pieces,host,f){
    return pieces.map(p=>p.id!==host?p:{...p,features:[...(p.features||[]),f]});
  }
  function changeFixtureProperty(key,value){
    const placing=isFixture(tool),f=placing?{kind:tool,...fixtureSettings()}:selectedFixture();
    if(!f)return;
    try{
      if(!Number.isFinite(value))throw Error('请输入有效数值。');
      if(placing){
        const updated={...f,[key]:value};
        M.rampLength(updated);
        fixtureSettings()[key]=value;refreshGhost();renderUI();draw();return;
      }
      const host=selectedPiece();
      let updated={...f,[key]:value};
      if(key==='offset'){
        const rest=withoutFixture(doc.pieces,host.id,f.id);
        const pose=M.featurePose(host,updated);
        updated=M.placeFeature(rest,'brick',pose,{id:f.id,pieceId:host.id,part:f.part}).feature;
      }
      const candidate=M.makePiece(host.type,{...host,features:host.features.map(old=>old===f?updated:old)});
      changeRoad(host,candidate);
    }catch(err){notify(err.message,true);properties();}
  }
  function candidateAt(point,drag,hostId){
    const kind=drag?drag.feature.kind:tool;
    const options={...(drag?drag.feature:fixtureSettings())};
    // Re-evaluate the side and lateral clearance at the new pointer position.
    if(drag){
      delete options.offset;
      delete options.part;
      if(drag.rest.some(p=>p.id!==drag.host.id&&p.features?.some(f=>f.id===options.id)))delete options.id;
    }
    if(hostId)options.pieceId=hostId;
    const pieces=drag?drag.rest:doc.pieces;
    const {pieceId,feature}=M.placeFeature(pieces,kind,point,options);
    return {host:pieces.find(p=>p.id===pieceId),feature};
  }
  function updateFixturePreview(at,drag,hostId){
    clearFixturePreview();
    try{fixturePreview=candidateAt(at,drag,hostId);}
    catch(err){fixtureHint=err.message;}
  }
  function commitFixture(at,drag,hostId){
    try{
      const {host,feature}=candidateAt(at,drag,hostId);
      const pieces=withFixture(drag?drag.rest:doc.pieces,host.id,feature);
      checkpoint();
      if(drag&&isLaunchMark(drag.host.id,drag.feature.id))doc.launch={mode:'zebra',pieceId:host.id,featureId:feature.id};
      doc.pieces=pieces;selectOnly(host.id,feature.id);focusPort='';
      const wasPasted=!!pasteFixture;
      tool='select';pasteFixture=null;pointer=null;remember();
      if(wasPasted)notify('已粘贴'+F.names[feature.kind]+'。');
      return true;
    }catch(err){notify(err.message,true);return false;}
  }
  function movePoint(g,e){
    const at=coords(e);
    return {x:g.origin.x+at.x-g.at.x,y:g.origin.y+at.y-g.at.y};
  }
  function changeProperty(k,v){
    const placing=kind(tool),p=placing?M.makePiece(tool,{...defaults[tool],id:'preview'}):selectedPiece();if(!p)return;
    try{
      if((k!=='side'&&!Number.isFinite(v))||k==='heading'&&Math.abs(v)>360)throw Error('请输入有效范围内的数值。');
      const q=M.makePiece(p.type,{...p,[k]:v});
      if(p[k]===q[k]){properties();return;}
      if(placing){defaults[tool][k]=q[k];placementTurn=null;refreshGhost();renderUI();draw();}
      else if(p.type.startsWith('curve-')&&(k==='angle'||k==='radius')){
        const last=lastPlacement?.piece===p?lastPlacement:null;
        const result=M.reshapeCurve(doc.pieces,p.id,{[k]:v},last?.anchorKey);
        checkpoint();doc.pieces=result.pieces;remember();
        if(result.anchorKey)lastPlacement={piece:result.curve,anchorKey:result.anchorKey};
      }
      else changeRoad(p,q);
    }catch(e){notify(e.message,true);properties();}
  }
  function rotate(by){if(isFixture(tool)||tool==='select'&&(selection.length>1||selectedFixture()))return;const p=kind(tool)?defaults[tool]:selectedPiece();if(p&&tool!=='pan')changeProperty('heading',norm(p.heading+by));}
  function duplicate(){const p=selectedPiece();if(!p)return;for(const k of [...Object.keys(M.catalog[p.type].defaults),'heading'])defaults[p.type][k]=p[k];setTool(p.type);copiedFeatures=p.features;statusText('点画布放置副本，或点一个绿色接口接上。');}
  function removeSelected(){
    if(!selection.length)return;
    const f=selectedFixture(),label=selection.length>1?`${selection.length} 项`:f?F.names[f.kind]:M.catalog[selectedPiece().type].label;
    checkpoint();doc.pieces=M.withoutSelection(doc.pieces,selection);setSelection([]);focusPort='';remember();
    notify(`已删除${label}，可以撤销。`);
  }
  function replaceSelected(type){const p=selectedPiece();if(!p||p.type===type)return;try{const q=M.makePiece(type,{...p,id:p.id});changeRoad(p,q);notify('已替换，原来的两个接口位置不变。');}catch(e){notify(e.message,true);properties();}}
  const snapRadius=()=>Math.min(.48,Math.max(.14,metre()*20));
  function nearPort(pt,tolerance=snapRadius()){let best=null,d=tolerance;for(const p of open()){const gap=Math.hypot(p.x-pt.x,p.y-pt.y);if(gap<=d){best=p;d=gap;}}return best;}
  function portFrom(node){const n=node?.closest('[data-port-key]');return n?open().find(p=>p.pieceId===n.dataset.portPiece&&p.key===n.dataset.portKey):null;}
  // analyze() already calculated all port poses. Keep the flat list until the layout changes.
  let guideLayout,guidePorts;
  function alignPiece(raw,alt,previous,tolerance=Math.min(.10,7*metre())){
    const axes={horizontal:$('horizontalSnap').checked,vertical:$('verticalSnap').checked};
    if(alt||!(axes.horizontal||axes.vertical))return null;
    if(guideLayout!==analysis){
      guidePorts=[...open(),...analysis.connections.flatMap(({a,b})=>[a,b])];
      guideLayout=analysis;
    }
    return M.alignAxes(raw,guidePorts,axes,tolerance,previous);
  }
  function turnAtSnap(piece,joint,alignment,at,angle,flipSnappedCurve,previous){
    const guides=['horizontal','vertical'].filter(axis=>alignment?.[axis]&&$(axis+'Snap').checked);
    // Different ends may each line up with an axis. Pivot about the one nearest the pointer.
    const candidates=guides.map(axis=>alignment[axis].source);
    const distance=p=>Math.hypot(p.x-at.x,p.y-at.y);
    const pinnedKey=joint?(joint.source?.key??'in'):
      (!guides.length||candidates.some(p=>p.key===previous?.pivotKey)?previous?.pivotKey:null);
    const ports=M.ports(piece);
    const pivot=ports.find(p=>p.key===pinnedKey)??
      candidates.reduce((best,p)=>!best||distance(p)<distance(best)?p:best,null)??ports[0];
    const flip=flipSnappedCurve&&(joint||guides.length)&&(piece.type==='curve-left'||piece.type==='curve-right');
    const turned=flip?M.flipCurve(piece,pivot.key):M.connect(piece,pivot.key,{...pivot,heading:pivot.heading+180+angle});
    const source=M.ports(turned).find(p=>p.key===pivot.key);
    const pinned={};
    for(const axis of guides){
      const guide=alignment[axis];
      if(guide.source.key===pivot.key)pinned[axis]={source,target:guide.target};
    }
    const holdPort=joint?.target??previous?.holdPort;
    const result={piece:turned,pivotKey:pivot.key,holdPort,alignment:pinned.horizontal||pinned.vertical?pinned:null};
    if(holdPort&&Math.abs(norm(source.heading-holdPort.heading-180))<=M.JOIN_DEG){
      result.source=source;result.target=holdPort;
    }
    return result;
  }
  // Keep the user's angle on release, even if it opens the joint.
  function holdTurn(turn,at,alt){
    if(!turn||!turn.at||alt)return false;
    if(turn.target&&!$('snap').checked)return false;
    if(['horizontal','vertical'].some(axis=>turn.alignment?.[axis]&&!$(axis+'Snap').checked))return false;
    const distance=Math.hypot(at.x-turn.at.x,at.y-turn.at.y);
    return distance<(turn.holdPort&&$('snap').checked?snapRadius():1e-7);
  }
  function translateFromTurn(turn,pt){
    const {piece,at}=turn;
    return M.makePiece(piece.type,{...piece,x:piece.x+(pt.x-at.x),y:piece.y+(pt.y-at.y)});
  }
  function previewAt(pt,alt=false,preferred=null){
    if(holdTurn(placementTurn,pt,alt))return placementTurn;
    const raw=placementTurn?translateFromTurn(placementTurn,pt):
      M.makePiece(tool,{...defaults[tool],id:'~preview',x:pt.x,y:pt.y,features:copiedFeatures??undefined});
    if(!alt&&$('snap').checked){
      const target=preferred||nearPort(pt);
      if(target)return {piece:M.connect(raw,'in',target),target};
      const fitted=M.snapToPorts(raw,open(),snapRadius());
      if(fitted)return fitted;
    }
    const alignment=alignPiece(raw,alt,ghost&&ghostAlignment);
    return {piece:alignment?.piece??raw,target:null,alignment};
  }
  function refreshGhost(){
    clearFixturePreview();portMark=null;
    if(pointer&&kind(tool)&&!panKey&&gesture?.kind!=='pan'){
      try{
        const fit=previewAt(pointer,pointer.alt,pointer.explicit);
        ghost=fit.piece;ghostAlignment=fit.alignment;ghostJoint=fit.target?fit:null;portMark=fit.target;return;
      }catch{ /* Pointer outside supported editing coordinates. */ }
    }
    ghost=ghostAlignment=ghostJoint=null;
    if(pointer&&isFixture(tool)&&gesture?.kind!=='pan')updateFixturePreview(pointer,null,pointer.hostId);
  }
  function add(piece,alignment=null,anchorKey=null,selectCopy=false){
    if(!piece)return false;
    if(doc.pieces.length>=M.MAX_PIECES){notify(`最多可放 ${M.MAX_PIECES} 个元件。`,true);return false;}
    const q=M.makePiece(piece.type,{...piece,id:uid()});
    const pieces=[...doc.pieces,q];try{validateFixtures(pieces);}catch(err){notify(err.message,true);return false;}
    checkpoint();doc.pieces=pieces;selectOnly(q.id);focusPort=keyOf(M.ports(q).find(p=>p.key==='out'));
    if(selectCopy){tool='select';copiedFeatures=null;pasteFixture=null;}
    pointer=null;remember();
    lastPlacement={piece:q,alignment,anchorKey};
    return true;
  }
  function placeAt(pt,alt,preferred){
    const fit=previewAt(pt,alt,preferred);
    return add(fit.piece,fit.alignment,fit.pivotKey??(fit.target?(fit.source?.key??'in'):null));
  }
  function append(){
    if(!kind(tool))return;
    const piece=M.makePiece(tool,{...defaults[tool],id:'~preview',features:copiedFeatures??undefined});
    if(!doc.pieces.length){add({...piece,x:view.cx,y:view.cy});return;}
    const target=nextPort();if(!target)return;
    const fitted=M.connect(piece,'in',target);
    if(add(fitted,null,'in')){const b=M.bounds([fitted]),sz=size(),h=view.w*sz.h/sz.w;
      if(b.minX<view.cx-view.w/2||b.maxX>view.cx+view.w/2||b.minY<view.cy-h/2||b.maxY>view.cy+h/2)fit();}
  }
  function revealPort(){
    const ports=open();if(!ports.length)return;
    const p=ports[findIndex++ % ports.length];focusPort=keyOf(p);view.cx=p.x;view.cy=p.y;view.w=Math.min(view.w,Math.max(3.2,3*size().w/size().h));pointer=null;ghost=null;portMark=null;
    renderCurveJoints();
    statusText(`已定位${M.catalog[doc.pieces.find(q=>q.id===p.pieceId).type].label}的开口。选择下一块后可点「接到开口」。`);draw();
  }
  function hitHost(node){return node?.closest('[data-host-id]')?.dataset.hostId||node?.closest('[data-piece-id]')?.dataset.pieceId;}
  function setPointer(e,explicit=null){
    if(!pointer)placementTurn=null;
    const at=coords(e),pressed=gesture?.kind==='place'&&gesture.explicit;
    if(pressed&&Math.hypot(pressed.x-at.x,pressed.y-at.y)<=snapRadius())explicit=pressed;
    pointer={...at,alt:e.altKey,explicit,hostId:hitHost(document.elementFromPoint(e.clientX,e.clientY))};
    refreshGhost();
  }
  function startStretch(e,p,end,at){
    const list=M.ports(p),tip=list.find(port=>port.key===end),fixed=list.find(port=>port.key!==end);
    const freePorts=M.analyze(doc.pieces.filter(q=>q!==p)).openPorts;
    const visiblePorts=freePorts.filter(q=>Math.hypot(q.x-fixed.x,q.y-fixed.y)>M.JOIN_M||Math.abs(norm(q.heading-fixed.heading-180))>M.JOIN_DEG);
    selectOnly(p.id);focusPort=keyOf(tip);lastHint='';
    gesture={kind:'stretch',id:e.pointerId,initial:p,end,tip,at,screen:[e.clientX,e.clientY],
      moved:false,preview:null,target:null,nearMiss:null,freePorts,visiblePorts};
    renderUI();
  }
  function updateStretch(g,e){
    const angle=g.initial.heading*rad;
    // Lateral mouse travel alone must not start a resize or snap across a tiny gap.
    const px=(e.clientX-g.screen[0])*Math.cos(angle)-(e.clientY-g.screen[1])*Math.sin(angle);
    g.moved ||= Math.abs(px)>(e.pointerType==='touch'?2.5:1.2);
    if(!g.moved)return;
    const at=coords(e),point={x:g.tip.x+at.x-g.at.x,y:g.tip.y+at.y-g.at.y};
    const reach=$('snap').checked&&!e.altKey?Math.min(.32,16*metre()):0;
    try{
      const result=M.stretchStraight(g.initial,g.end,point,g.freePorts,reach);
      g.preview=result.piece;g.target=result.target;g.nearMiss=result.nearMiss;g.problem='';portMark=result.target;
    }catch{
      // An imported layout can already sit at the editor's coordinate limit.
      g.preview=g.initial;g.target=g.nearMiss=portMark=null;g.problem='超出画布范围，已保留原长度';
    }
  }
  function updateMove(g,e){
    g.moved ||= Math.hypot(e.clientX-g.screen[0],e.clientY-g.screen[1])>3;
    if(!g.moved)return;
    g.lastPoint={clientX:e.clientX,clientY:e.clientY,altKey:e.altKey};
    const at=coords(e);
    if(!g.freePorts)g.freePorts=M.analyze(g.rest).openPorts;
    try{
      if(holdTurn(g.turn,at,e.altKey)){
        g.preview=g.turn.piece;g.alignment=g.turn.alignment;
        g.joint=g.turn.target?g.turn:null;portMark=g.turn.target??null;return;
      }
      const raw=g.turn?translateFromTurn(g.turn,at):{...g.initial,x:g.initial.x+at.x-g.at.x,y:g.initial.y+at.y-g.at.y};
      const joint=!e.altKey&&$('snap').checked?M.snapToPorts(raw,g.freePorts,snapRadius()):null;
      g.joint=joint;
      g.alignment=joint?null:alignPiece(raw,e.altKey,g.alignment);
      g.preview=joint?.piece??g.alignment?.piece??M.makePiece(raw.type,raw);
      portMark=joint?.target??null;lastHint='';
    }catch{g.preview=g.joint=g.alignment=portMark=null;}
  }
  function updateGroupMove(g,e){
    g.moved ||= Math.hypot(e.clientX-g.screen[0],e.clientY-g.screen[1])>3;
    if(!g.moved)return;
    g.lastPoint={clientX:e.clientX,clientY:e.clientY,altKey:e.altKey};
    const point=coords(e),dx=point.x-g.at.x,dy=point.y-g.at.y;
    g.fit=M.fitBundleDrag(g.sources,g.freePorts,g.guidePorts,dx,dy,point,{
      snapDistance:!e.altKey&&$('snap').checked?snapRadius():0,
      guideDistance:e.altKey?0:Math.min(.10,7*metre()),
      horizontal:$('horizontalSnap').checked,vertical:$('verticalSnap').checked,previous:g.fit?.alignment
    });
    try{
      g.result=g.fit.target||g.fit.alignment?M.transformBundle(doc.pieces,g.bundle,g.fit):M.translateBundle(doc.pieces,g.bundle,dx,dy);
      portMark=g.fit.target??null;g.problem='';
    }catch(error){g.result=null;portMark=null;g.problem=error.message;}
  }
  function finishGesture(e,cancel=false){
    const g=gesture;if(!g||g.id!==e.pointerId)return;
    if(!cancel&&g.kind==='stretch')updateStretch(g,e); // Include the actual release position even between paints.
    if(!cancel&&g.kind==='move')updateMove(g,e);
    if(!cancel&&g.kind==='group')updateGroupMove(g,e);
    gesture=null;
    if(board.hasPointerCapture(e.pointerId))board.releasePointerCapture(e.pointerId);
    if(!cancel&&g.kind==='group'){
      if(g.problem)notify(g.problem,true);
      else if(g.result&&(Math.hypot(g.fit.dx,g.fit.dy)>1e-7||Math.abs(g.fit.angle)>1e-7)){
        commitGroup(g.result,g.bundle.fixtures);
      }else if(!g.moved){
        if(g.removeOnClick)toggleSelection(g.hitId,g.hitFeature);
        else if(!g.additive){selectOnly(g.hitId,g.hitFeature);focusPort='';lastHint='';}
        renderUI();
      }
    }
    if(!cancel&&(g.kind==='move'||g.kind==='stretch')&&g.moved&&g.preview){
      if(g.preview.type!==g.initial.type||Math.hypot(g.preview.x-g.initial.x,g.preview.y-g.initial.y)>1e-7||Math.abs(norm(g.preview.heading-g.initial.heading))>.00001||
         (g.kind==='stretch'&&Math.abs(g.preview.length-g.initial.length)>1e-7)){
        let committed=false;
        try{
          changeRoad(g.initial,g.preview);committed=true;
          if(g.kind==='move')lastPlacement={piece:g.preview,alignment:g.alignment,anchorKey:g.joint?.source?.key??(g.preview===g.turn?.piece?g.turn.pivotKey:null)};
        }
        catch(err){notify(err.message,true);properties();}
        if(committed&&g.kind==='stretch'){
          const mismatch=missHint(g.nearMiss);
          if(g.target)statusText(`直道 ${g.preview.length.toFixed(3)} m，接口已接上。`);
          else if(mismatch){
            const nearCurve=doc.pieces.find(p=>p.id===g.nearMiss.target.pieceId)?.type.startsWith('curve-');
            const action=nearCurve&&!$('curveJointTools').hidden?' 可在右侧赛道检查点「对齐弯道和直道」。':'';
            statusText(`直道已伸缩，接口仍有${mismatch}。`+action);
          }else statusText('直道已伸缩，朝向和另一端的位置不变。');
        }
      }
    }
    if(!cancel&&g.kind==='stretch'&&!g.moved&&open().some(p=>keyOf(p)===keyOf(g.tip)))
      statusText('已选中这个开口。拖黄色双箭头可伸缩，也可以选另一块元件接上。');
    if(!cancel&&g.kind==='stretch'&&g.problem)statusText(g.problem);
    if(!cancel&&overBoard(e)&&(g.kind==='fixturePlace'||g.kind==='fixtureMove'&&g.moved)){
      const drag=g.kind==='fixtureMove'?g:null;
      const at=drag?movePoint(g,e):coords(e);
      commitFixture(at,drag,drag?null:hitHost(document.elementFromPoint(e.clientX,e.clientY)));
    }
    if(!cancel&&g.kind==='place'&&overBoard(e)){
      const at=coords(e),target=g.explicit&&Math.hypot(g.explicit.x-at.x,g.explicit.y-at.y)<=snapRadius()?g.explicit:null;
      try{placeAt(at,e.altKey,target);}catch(err){notify(err.message,true);}
    }
    if(!cancel&&g.kind==='pan'&&g.blank&&!g.moved){setSelection([]);focusPort='';lastHint='';renderUI();}
    portMark=null;clearFixturePreview();if(cancel){ghost=null;pointer=null;}draw();
  }
  board.addEventListener('pointerdown',e=>{
    boardCursor={clientX:e.clientX,clientY:e.clientY};
    if(gesture||paletteDrag||e.button>1)return;
    const pt=coords(e),explicit=portFrom(e.target),handle=e.target.closest('[data-resize-end]');
    const id=e.target.closest('[data-piece-id]')?.dataset.pieceId, fixtureNode=e.target.closest('#featuresLayer [data-feature-id]');
    const pan=panKey||tool==='pan'||e.button===1;
    board.focus({preventScroll:true});e.preventDefault();
    const hitId=fixtureNode?.dataset.hostId??handle?.dataset.resizePiece??explicit?.pieceId??id;
    const hitFeature=fixtureNode?.dataset.featureId??null;
    const additive=tool==='select'&&($('multiSelect').checked||e.ctrlKey||e.shiftKey||e.metaKey);
    const included=selection.some(s=>s.pieceId===hitId&&(!s.featureId||s.featureId===hitFeature));
    if(!pan&&additive&&!hitId)return;
    if(!pan&&tool==='select'&&(additive||(selection.length>1&&included))){
      if(additive&&!included){toggleSelection(hitId,hitFeature);renderUI();}
      const bundle=currentBundle(),roadIds=new Set(bundle.roads.map(p=>p.id));
      const rest=M.analyze(doc.pieces.filter(p=>!roadIds.has(p.id)));
      const hasStartTape=doc.launch?.mode!=='road'&&doc.pieces.some(p=>p.features?.some(f=>f.kind==='zebra'));
      // Delay deselecting a member until release, so dragging it moves the entire selection.
      gesture={kind:'group',id:e.pointerId,bundle,hitId,hitFeature,additive,hasStartTape,removeOnClick:additive&&included,
        at:pt,screen:[e.clientX,e.clientY],moved:false,sources:M.analyze(bundle.roads).openPorts,
        freePorts:rest.openPorts,guidePorts:[...rest.openPorts,...rest.connections.flatMap(({a,b})=>[a,b])]};
    }else if(!pan&&isFixture(tool)){
      gesture={kind:'fixturePlace',id:e.pointerId};setPointer(e);
    }else if(!pan&&kind(tool)){
      gesture={kind:'place',id:e.pointerId,explicit};setPointer(e,explicit);
    }else if(!pan&&fixtureNode){
      selectOnly(fixtureNode.dataset.hostId,fixtureNode.dataset.featureId);focusPort='';lastHint='';
      const host=selectedPiece(),feature=selectedFixture();renderUI();
      gesture={kind:'fixtureMove',id:e.pointerId,host,feature,origin:M.featurePose(host,feature),at:pt,
        screen:[e.clientX,e.clientY],moved:false,rest:withoutFixture(doc.pieces,selected,featureId)};
    }else if(!pan&&(handle||(explicit&&doc.pieces.find(q=>q.id===explicit.pieceId)?.type==='straight'))){
      const p=doc.pieces.find(q=>q.id===(handle?.dataset.resizePiece??explicit.pieceId));
      startStretch(e,p,handle?.dataset.resizeEnd??explicit.key,pt);
    }else if(!pan&&explicit){
      focusPort=keyOf(explicit);selectOnly(explicit.pieceId);lastHint='';renderUI();statusText('已选中这个开口。选择元件后，点「接到开口」可精确续接。');draw();return;
    }else if(!pan&&id){
      const p=doc.pieces.find(q=>q.id===id);if(!p)return;
      selectOnly(id);focusPort=keyOf(M.ports(p).find(q=>q.key==='out'));lastHint='';renderUI();
      gesture={kind:'move',id:e.pointerId,initial:p,at:pt,screen:[e.clientX,e.clientY],moved:false,rest:doc.pieces.filter(q=>q!==p)};
    }else{gesture={kind:'pan',id:e.pointerId,cx:view.cx,cy:view.cy,x:e.clientX,y:e.clientY,blank:!pan,moved:false};ghost=null;}
    board.setPointerCapture(e.pointerId);draw();
  });
  board.addEventListener('pointermove',e=>{
    boardCursor={clientX:e.clientX,clientY:e.clientY};
    if(paletteDrag)return;
    if(!gesture){
      if((kind(tool)||isFixture(tool))&&!panKey){setPointer(e,portFrom(e.target));schedule();}
      else if(tool==='select')board.style.cursor=panKey?'grab':e.target.closest('[data-resize-end]')?resizeCursor(selectedPiece().heading):e.target.closest('[data-piece-id],[data-feature-id]')?'grab':'default';
      return;
    }
    if(gesture.id!==e.pointerId)return;
    const g=gesture;
    if(g.kind==='pan'){const dx=e.clientX-g.x,dy=e.clientY-g.y;g.moved ||= Math.hypot(dx,dy)>3;view.cx=g.cx-dx*metre();view.cy=g.cy+dy*metre();schedule();}
    else if(g.kind==='place'||g.kind==='fixturePlace'){setPointer(e);schedule();}
    else if(g.kind==='fixtureMove'){
      g.moved ||= Math.hypot(e.clientX-g.screen[0],e.clientY-g.screen[1])>3;
      if(g.moved){updateFixturePreview(movePoint(g,e),g);schedule();}
    }
    else if(g.kind==='stretch'){updateStretch(g,e);schedule();}
    else if(g.kind==='move'){updateMove(g,e);schedule();}
    else if(g.kind==='group'){updateGroupMove(g,e);schedule();}
  });
  board.addEventListener('pointerup',e=>finishGesture(e));board.addEventListener('pointercancel',e=>finishGesture(e,true));
  board.addEventListener('lostpointercapture',e=>{if(gesture?.id===e.pointerId)finishGesture(e,true);});
  board.addEventListener('pointerleave',()=>{boardCursor=null;if(!gesture&&!paletteDrag){pointer=null;ghost=null;clearFixturePreview();portMark=null;schedule();}});
  board.addEventListener('wheel',e=>{e.preventDefault();if(!gesture)zoom(e.deltaY>0?1.14:1/1.14,coords(e));},{passive:false});
  const palette=$('palette');
  palette.addEventListener('click',e=>{
    const b=e.target.closest('[data-piece-type]');if(!b)return;
    const fromDrag=e.detail!==0&&b===draggedButton;draggedButton=null;
    if(!fromDrag)setTool(b.dataset.pieceType);
  });
  palette.addEventListener('pointerdown',e=>{
    const b=e.target.closest('[data-piece-type]');if(!b||e.button!==0||paletteDrag||gesture)return;
    draggedButton=null; // A new press is always an intentional choice, even on the same tile.
    paletteDrag={id:e.pointerId,type:b.dataset.pieceType,x:e.clientX,y:e.clientY,dragging:false,button:b};
  });
  window.addEventListener('pointermove',e=>{
    const g=paletteDrag;if(!g||g.id!==e.pointerId)return;
    if(!g.dragging&&Math.hypot(e.clientX-g.x,e.clientY-g.y)>7){
      g.dragging=true;g.button.setPointerCapture(e.pointerId);setTool(g.type);
    }
    if(!g.dragging)return;if(overBoard(e)){setPointer(e);schedule();}else{pointer=null;ghost=null;clearFixturePreview();portMark=null;schedule();}
  });
  function stopPalette(e,cancel=false){
    const g=paletteDrag;if(!g||g.id!==e.pointerId)return;paletteDrag=null;
    if(!g.dragging)return;
    draggedButton=g.button; // Ignore only the synthetic click belonging to this completed drag.
    if(g.button.hasPointerCapture(e.pointerId))g.button.releasePointerCapture(e.pointerId);
    if(!cancel&&overBoard(e))try{if(isFixture(tool))commitFixture(coords(e),null,hitHost(document.elementFromPoint(e.clientX,e.clientY)));else placeAt(coords(e),e.altKey);}catch(err){notify(err.message,true);}
    ghost=null;clearFixturePreview();pointer=null;portMark=null;draw();
  }
  function cancelSelection(){
    const field=document.activeElement;
    if(field?.id==='docName')field.value=doc.name;
    if(field?.matches('input[data-property]')){
      const original=kind(tool)?defaults[tool]:selectedPiece();
      if(original)field.value=num(original[field.dataset.property]);
    }
    if(gesture)finishGesture({pointerId:gesture.id},true);
    if(paletteDrag){const g=paletteDrag;stopPalette({pointerId:g.id},true);draggedButton=g.button;}
    if(field?.matches('#groupHeading, #properties input[id^="feature-"]'))field.value=field.defaultValue;
    menusOff();setSelection([]);focusPort='';panKey=false;setTool('select');
    board.focus({preventScroll:true});
  }
  function cancelOnBoard(e){
    e.preventDefault();
    if(gesture||paletteDrag||selected!==null||focusPort||tool!=='select'||$('multiSelect').checked)cancelSelection();
  }
  const frame=board.closest('.board-frame');
  // A second mouse button held during a left-button drag need not fire a second pointerdown.
  frame.addEventListener('mousedown',e=>{if(e.button===2)cancelOnBoard(e);});
  frame.addEventListener('contextmenu',cancelOnBoard);
  frame.closest('.workspace').addEventListener('contextmenu',e=>{
    if(!frame.contains(e.target)&&!e.target.closest('input,textarea,select,a,[contenteditable=true]')&&
       (paletteDrag||gesture||selected!==null||tool!=='select'||$('multiSelect').checked))cancelOnBoard(e);
  });
  window.addEventListener('pointerup',e=>stopPalette(e));window.addEventListener('pointercancel',e=>stopPalette(e,true));
  $('append').onclick=append;$('findPort').onclick=revealPort;$('fit').onclick=fit;$('zoomIn').onclick=()=>zoom(1/1.26);$('zoomOut').onclick=()=>zoom(1.26);
  $('toolSelect').onclick=()=>setTool('select');$('toolPan').onclick=()=>setTool('pan');$('undo').onclick=undo;$('redo').onclick=redo;
  $('multiSelect').onchange=e=>{setTool(e.target.checked?'multi-select':'select');board.focus({preventScroll:true});};
  $('piecePicker').onchange=e=>{const opt=e.target.selectedOptions[0];selectOnly(opt?.dataset.hostId||e.target.value,opt?.dataset.featureId);focusPort=keyOf(!featureId&&selectedPiece()&&M.ports(selectedPiece()).find(p=>p.key==='out'));setTool('select');};
  function refreshSnapping(alt){
    if((gesture?.kind==='move'||gesture?.kind==='group')&&gesture.lastPoint){
      const update=gesture.kind==='move'?updateMove:updateGroupMove;
      update(gesture,{...gesture.lastPoint,altKey:alt??gesture.lastPoint.altKey});
    }else{
      if(pointer&&alt!==undefined)pointer.alt=alt;
      refreshGhost();
    }
    draw();
  }
  for(const id of ['snap','horizontalSnap','verticalSnap'])$(id).onchange=()=>refreshSnapping();
  $('guides').onchange=draw;
  $('docName').addEventListener('change',e=>{const n=e.target.value.trim()||'未命名赛道';if(n!==doc.name){checkpoint();doc.name=n;remember();}e.target.value=n;});
  $('docName').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();e.currentTarget.blur();}});
  $('properties').addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.matches('[data-property]')){e.preventDefault();e.target.blur();}});
  function menusOff(){for(const m of document.querySelectorAll('details.menu'))m.open=false;}
  for(const m of document.querySelectorAll('details.menu'))m.addEventListener('toggle',()=>{if(m.open)for(const n of document.querySelectorAll('details.menu'))if(n!==m)n.open=false;});
  document.addEventListener('click',e=>{if(!e.target.closest('details.menu'))menusOff();});
  function openDoc(d){checkpoint();doc=d;setSelection([]);focusPort='';findIndex=0;tool='select';$('multiSelect').checked=false;pointer=null;gesture=null;menusOff();remember();fit();}
  for(const [id,which] of Object.entries({newEmpty:'blank',newExample:'club',newOval:'oval',newCross:'cross'}))$(id).onclick=()=>openDoc(fresh(which));
  function filename(){return doc.name.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').slice(0,70)||'我的赛道';}
  async function output(kind,suffix,make){
    menusOff();
    try{
      const dest=await window.GateCarFiles.output(kind,filename()+suffix,make);
      statusText(`已保存：${dest.path}`);notify(`已保存：${dest.path}`);
    }catch(e){if(e.name!=='AbortError'){statusText(e.message);notify(e.message,true);}}
  }
  $('saveDraft').onclick=()=>output('draft','.gatecar.json',()=>envelope(doc));
  $('loadDraft').onclick=()=>{menusOff();$('draftFile').click();};
  $('draftFile').onchange=async e=>{const f=e.target.files[0];if(!f)return;try{if(f.size>2*1024*1024)throw Error('工程文件不能超过 2 MB。');const d=clean(JSON.parse(await f.text()));openDoc(d);notify('工程已打开。');}catch(err){notify(err instanceof SyntaxError?'文件不是有效的 JSON。':err.message,true);}finally{e.target.value='';}};
  $('exportTrack').onclick=()=>output('track','.track.json',()=>M.exportTrack(doc.pieces,doc.name,doc.launch));
  $('exportPng').onclick=async()=>{
    if(exportingPng||!doc.pieces.length)return;
    exportingPng=true;$('exportPng').disabled=true;
    try{await output('track-png','.png',draftPng);}
    finally{exportingPng=false;$('exportPng').disabled=!doc.pieces.length;}
  };
  function simulatorUrl(course){
    const q=new URLSearchParams(location.search);
    const url=new URL('/simulator.html',files.online?location.origin:'http://127.0.0.1:8871');
    url.searchParams.set('mode','vision');
    url.searchParams.set('preset','ustb-reference');
    const key=course||q.get('course');
    if(key&&/^[a-z0-9_]+$/.test(key))url.searchParams.set('course',key);
    const view=course?'top':q.get('view');
    url.searchParams.set('view',['top','orbit','follow'].includes(view)?view:'top');
    return url;
  }
  const backLink=$('returnSimulation');backLink.href=simulatorUrl().href;
  if(!files.online){backLink.target='_blank';backLink.rel='noopener';}
  async function visitSimulator(course){
    await files.flush();
    if(!course){
      try{
        const original=window.opener;
        if(original&&!original.closed&&original.location.origin===location.origin&&original.location.pathname==='/simulator.html'){
          original.focus();window.close();if(window.closed)return;
        }
      }catch{/* The simulator may have closed or navigated to another origin. */}
    }
    location.assign(simulatorUrl(course).href);
  }
  backLink.onclick=e=>{
    if(!files.online||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
    e.preventDefault();visitSimulator().catch(err=>notify(err.message,true));
  };
  $('freePreviewButton').onclick=async()=>{
    if(!/^https?:$/.test(location.protocol)){
      notify('自由预览需要本地仿真服务。请双击「启动视觉仿真.cmd」，再从首页进入「地图编辑器」。',true);return;
    }
    const button=$('freePreviewButton');button.disabled=true;
    try{
      if(gesture)finishGesture({pointerId:gesture.id},true);
      const preview=await import('./free-preview.js?v=4');
      preview.openPreview(doc,visitSimulator,draftPng,analysis.zebraStart??doc.pieces[0]);
    }catch(err){notify('无法打开视觉预览。'+err.message,true);}
    finally{button.disabled=false;if($('freePreview').open)$('previewClose').focus({preventScroll:true});}
  };
  async function serviceBase(){
    if(!/^https?:$/.test(location.protocol))throw Error('当前是离线编辑。请先另存工程，再双击「启动视觉仿真.cmd」，从首页进入「地图编辑器」打开工程试跑。');
    if(location.pathname.startsWith('/editor/'))return location.origin;
    const local=/^(127\.0\.0\.1|localhost)$/.test(location.hostname), bases=[location.origin];
    if(local&&location.port==='8871')for(const port of [8881,8882,8883])bases.push(`http://127.0.0.1:${port}`);
    for(const base of bases)try{const r=await fetch(base+'/api/editor/status',{cache:'no-store',signal:AbortSignal.timeout(850)});if(r.ok&&(await r.json()).available)return base;}catch{}
    throw Error('未发现可试跑的本地服务。请双击「启动视觉仿真.cmd」，再从首页进入「地图编辑器」。');
  }
  $('tryTrack').onclick=async()=>{
    if(trialBusy||!analysis.closed)return;trialBusy=true;$('tryTrack').disabled=true;
    statusText('正在把这张闭合赛道送到仿真器…');
    try{const track=M.exportTrack(doc.pieces,doc.name,doc.launch),base=await serviceBase();draftMark();await files.flush();
      const response=await fetch(base+'/api/editor/course',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(track),signal:AbortSignal.timeout(10000)});
      const payload=await response.json().catch(()=>({}));if(!response.ok||typeof payload.url!=='string')throw Error(payload.error||'试跑服务未就绪，请重新打开地图编辑器启动器。');
      const destination=new URL(payload.url,base);if(destination.origin!==base)throw Error('试跑地址与本地仿真服务不一致。');
      location.assign(destination.href);
    }catch(err){const msg=err.message||'无法打开仿真服务。';statusText(msg);notify(msg,true);}
    finally{trialBusy=false;$('tryTrack').disabled=!analysis.closed;}
  };
  function changeSnapModifier(e){
    if(e.key!=='Alt'||$('freePreview').open||!((gesture?.kind==='move'||gesture?.kind==='group')&&gesture.lastPoint||pointer&&kind(tool)))return;
    e.preventDefault();
    if(!e.repeat)refreshSnapping(e.type==='keydown');
  }
  window.addEventListener('keydown',changeSnapModifier);
  window.addEventListener('keyup',changeSnapModifier);
  // Use the native clipboard events so the same shortcuts also work across editor tabs.
  const clipboardHeader='GateCar 赛道元件 v1\n';
  function canUsePieceClipboard(e){
    const target=e.target instanceof Element?e.target:null;
    return !!e.clipboardData&&board.dataset.ready==='true'&&!gesture&&!paletteDrag&&!$('freePreview').open&&
      (target===$('piecePicker')||!target?.closest('input:not([type=checkbox]),textarea,select,[contenteditable]:not([contenteditable=false])'));
  }
  document.addEventListener('copy',e=>{
    if(!canUsePieceClipboard(e)||tool!=='select'||!window.getSelection()?.isCollapsed)return;
    const fixture=selectedFixture(),piece=selectedPiece();
    if(!piece)return;
    const group=selection.length>1;
    const data=group?{group:currentBundle()}:fixture?{fixture}:{piece};
    e.clipboardData.setData('text/plain',clipboardHeader+JSON.stringify(data));
    e.preventDefault();
    notify('已复制'+(group?` ${selection.length} 项`:fixture?F.names[fixture.kind]:M.catalog[piece.type].label)+'，按 Ctrl+V 粘贴。');
  });
  function pasteRoad(piece,at,hostId){
    const source=doc.pieces.find(p=>p.id===piece.id);
    const overSource=source&&source.id===hostId&&source.x===piece.x&&source.y===piece.y;
    let position=at&&!overSource?at:piece;
    if(!at){
      const {w,h}=size();
      if(Math.abs(piece.x-view.cx)>view.w/2||Math.abs(piece.y-view.cy)>view.w*h/w/2)
        position={x:view.cx,y:view.cy};
    }
    let {x,y}=position;
    // Step forward and to the side in the road's frame, including on diagonal straights.
    const step=Math.max(M.ROAD_WIDTH+.08,metre()*20),angle=piece.heading*rad;
    const dx=step*(Math.cos(angle)+Math.sin(angle)),dy=step*(Math.sin(angle)-Math.cos(angle));
    while(doc.pieces.some(p=>p.type===piece.type&&p.heading===piece.heading&&Math.hypot(p.x-x,p.y-y)<1e-6)){
      x+=dx;y+=dy;
    }
    if(add({...piece,x,y},null,null,true))notify('已粘贴'+M.catalog[piece.type].label+'，可直接拖动副本。');
  }
  function pasteGroup(raw,at,hostId){
    if(!raw||!Array.isArray(raw.roads)||raw.roads.length>M.MAX_PIECES||!Array.isArray(raw.fixtures))throw Error('组合元件数据无效。');
    const roads=raw.roads.map(p=>M.makePiece(p.type,p));
    const fixtures=raw.fixtures.map(item=>{
      if(!item||![item.x,item.y,item.heading].every(Number.isFinite))throw Error('组合设施的位置或朝向无效。');
      return {...item,feature:M.readFeature(item.feature)};
    });
    const anchor=roads[0]||fixtures[0];
    if(!anchor)throw Error('组合中没有可粘贴的元件。');
    const onSource=roads.some(p=>p.id===hostId&&doc.pieces.some(q=>q.id===p.id&&q.x===p.x&&q.y===p.y));
    let position=at&&!onSource?at:anchor;
    if(!at){
      const {w,h}=size();
      if(Math.abs(anchor.x-view.cx)>view.w/2||Math.abs(anchor.y-view.cy)>view.w*h/w/2)position={x:view.cx,y:view.cy};
    }
    let {x,y}=position;
    const a=anchor.heading*rad;
    if(roads.length){
      const step=Math.max(M.ROAD_WIDTH+.08,metre()*20);
      while(doc.pieces.some(p=>p.type===anchor.type&&p.heading===anchor.heading&&Math.hypot(x-p.x,y-p.y)<1e-6)){
        x+=step*(Math.cos(a)+Math.sin(a));y+=step*(Math.sin(a)-Math.cos(a));
      }
    }else if(Math.hypot(x-anchor.x,y-anchor.y)<.05){
      // Keep loose facilities on the same road for a paste at their original position.
      const step=1.25;
      x+=step*Math.cos(a);y+=step*Math.sin(a);
    }
    commitGroup(M.translateBundle(doc.pieces,{roads,fixtures},x-anchor.x,y-anchor.y,uid));
    notify(`已粘贴 ${selection.length} 项，可拖动这一组副本。`);
  }
  document.addEventListener('paste',e=>{
    if(!canUsePieceClipboard(e))return;
    const text=e.clipboardData.getData('text/plain');
    if(!text.startsWith(clipboardHeader))return;
    e.preventDefault();
    try{
      const data=JSON.parse(text.slice(clipboardHeader.length));
      const at=boardCursor&&overBoard(boardCursor)?coords(boardCursor):null;
      const hostId=at&&hitHost(document.elementFromPoint(boardCursor.clientX,boardCursor.clientY));
      if(data.group){
        pasteGroup(data.group,at,hostId);
      }else if(data.piece){
        const piece=M.makePiece(data.piece.type,data.piece);
        pasteRoad(piece,at,hostId);
      }else{
        const fixture=M.readFeature(data.fixture);
        const settings=fixture.kind==='brick'?{offset:fixture.offset}:
          Object.fromEntries(Object.keys(M.featureDefaults[fixture.kind]).map(k=>[k,fixture[k]]));
        setTool(fixture.kind,settings);
        if(at&&hostId&&commitFixture(at,null,hostId))return;
        statusText('点目标白道放下'+F.names[fixture.kind]+'副本，按 Esc 取消。');
      }
    }catch(err){notify(err.message,true);}
  });
  function useToolPose(piece){
    if(piece.type!==tool){
      tool=piece.type;
      defaults[tool].radius=piece.radius;
      defaults[tool].angle=piece.angle;
      if(copiedFeatures)copiedFeatures=piece.features;
    }
    defaults[tool].heading=piece.heading;
  }
  function turnActivePiece(angle,flipSnappedCurve){
    if(panKey)return false;
    if(gesture?.kind==='move'){
      const g=gesture;
      if(!g.preview)return false;
      const at=coords(g.lastPoint);
      const previous=holdTurn(g.turn,at,g.lastPoint.altKey)?g.turn:null;
      const turn=turnAtSnap(g.preview,g.joint,g.alignment,at,angle,flipSnappedCurve,previous);
      g.turn={...turn,at};
      updateMove(g,g.lastPoint);draw();return true;
    }
    if(gesture&&gesture.kind!=='place')return false;
    if(kind(tool)&&ghost&&pointer){
      const previous=holdTurn(placementTurn,pointer,pointer.alt)?placementTurn:null;
      const turn=turnAtSnap(ghost,ghostJoint,ghostAlignment,pointer,angle,flipSnappedCurve,previous);
      placementTurn={...turn,at:pointer};
      useToolPose(turn.piece);
      refreshGhost();renderUI();draw();return true;
    }
    if(gesture||paletteDrag||selectedFixture()||tool==='select'&&selection.length>1)return false;
    const current=selectedPiece();
    if(!current||(tool!=='select'&&!(tool===current.type&&lastPlacement?.piece===current)))return false;
    const joined=analysis.connections.flatMap(({a,b})=>[a,b]).filter(p=>p.pieceId===current.id);
    const last=lastPlacement?.piece===current?lastPlacement:null;
    const source=joined.find(p=>p.key===(last?.anchorKey??'in'))??joined[0];
    // Only the placement or drag can establish a guide snap. Unrelated collinear ports do not flip a curve.
    const alignment=source?null:last?.alignment;
    const turn=turnAtSnap(current,source?{source}:null,alignment,boardCursor?coords(boardCursor):current,
      angle,flipSnappedCurve,last?.anchorKey?{pivotKey:last.anchorKey}:null);
    changeRoad(current,turn.piece);
    lastPlacement={piece:turn.piece,alignment:turn.alignment,anchorKey:turn.pivotKey};
    if(kind(tool)){useToolPose(turn.piece);renderUI();}
    return true;
  }
  window.addEventListener('keydown',e=>{
    if($('freePreview').open)return;
    const mod=e.ctrlKey||e.metaKey,key=e.key.toLowerCase(),editing=e.target instanceof Element&&e.target.closest('input:not([type=checkbox]),textarea,select,[contenteditable=true]');
    if(key==='escape'&&!e.isComposing){e.preventDefault();cancelSelection();return;}
    if(editing||e.isComposing)return;
    if(!mod&&!e.altKey&&['q','e','r'].includes(key)){
      const angle=key==='r'?(e.shiftKey?-15:15):(key==='e'?-90:90);
      e.preventDefault();
      if(e.repeat)return;
      try{
        if(turnActivePiece(angle,key==='r'&&!e.shiftKey)||gesture||paletteDrag||panKey)return;
        if(tool==='select'&&selection.length>1){
          const bundle=currentBundle();
          commitGroup(M.rotateBundle(doc.pieces,bundle,angle),bundle.fixtures);
        }else if(kind(tool))rotate(angle);
      }catch(err){notify(err.message,true);}
      return;
    }
    if(gesture||paletteDrag)return;
    if(mod&&key==='z'){e.preventDefault();if(e.shiftKey)redo();else undo();return;}
    if(mod&&key==='y'){e.preventDefault();redo();return;}
    if(mod&&key==='s'){e.preventDefault();$('saveDraft').click();return;}
    if(mod||e.altKey)return;
    if(key===' '){if(e.target.closest('button,summary,a,input[type=checkbox]'))return;e.preventDefault();panKey=true;ghost=null;draw();return;}
    if(key==='v')setTool('select');else if(key==='h')setTool('pan');else if(key==='f')fit();
    else if((key==='delete'||key==='backspace')&&tool==='select'&&selectedPiece()){e.preventDefault();removeSelected();}
    else if(key.startsWith('arrow')&&tool==='select'&&selectedPiece()&&(selection.length>1||!selectedFixture())){
      const d=({arrowup:[0,1],arrowdown:[0,-1],arrowleft:[-1,0],arrowright:[1,0]})[key];if(!d)return;e.preventDefault();
      const p=selectedPiece(),step=e.shiftKey?.25:.05,dx=d[0]*step,dy=d[1]*step;
      try{
        if(selection.length>1){
          const bundle=currentBundle();
          commitGroup(M.translateBundle(doc.pieces,bundle,dx,dy),bundle.fixtures);
        }else changeRoad(p,M.makePiece(p.type,{...p,x:p.x+dx,y:p.y+dy}));
      }catch(err){notify(err.message,true);}
    }
  });
  window.addEventListener('keyup',e=>{if(!$('freePreview').open&&e.key===' '){panKey=false;refreshGhost();draw();}});
  window.addEventListener('blur',()=>{boardCursor=null;panKey=false;paletteDrag=null;gesture=null;pointer=null;ghost=null;clearFixturePreview();portMark=null;schedule();});
  // Restore before allowing edits so a late service reply cannot replace a newly placed piece.
  const sections=[$('palette').closest('main'),$('newMenu').closest('nav')];
  for(const section of sections)section.inert=true;
  buildPalette();renderUI();fit();new ResizeObserver(schedule).observe(board);
  $('saveState').textContent='读取草稿…';
  void files.open().then(saved=>{
    if(saved){doc=clean(saved);analysis=M.analyze(doc.pieces,doc.launch);renderUI();fit();}
  }).finally(()=>{for(const section of sections)section.inert=false;board.dataset.ready='true';});
})();
