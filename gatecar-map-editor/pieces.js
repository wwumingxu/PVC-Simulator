/* PVC 拼装赛道：米制图元、对接端口和行车顺序；不依赖 DOM 或地图真值。 */
var TrackPieces = (() => {
  'use strict';
  const RAD = Math.PI / 180;
  const ROAD_WIDTH = .45;
  const JOIN_M = .00001; // Connections result from an actual snap, not a nearby road.
  const JOIN_DEG = .05;
  const MAX_PIECES = 200;
  const MAX_LENGTH = 300;
  const coordinateLimit = 1000;
  const catalog = {
    straight:      {label:'直道',     defaults:{length:1},                limits:{length:[.25,20]}},
    'curve-left':  {label:'左弯',     defaults:{radius:.8,angle:90},     limits:{radius:[.5,8],angle:[5,270]}},
    'curve-right': {label:'右弯',     defaults:{radius:.8,angle:90},     limits:{radius:[.5,8],angle:[5,270]}},
    'ring-left':   {label:'左环岛',   defaults:{length:1.2,radius:.65},  limits:{length:[.5,20],radius:[.5,8]}},
    'ring-right':  {label:'右环岛',   defaults:{length:1.2,radius:.65},  limits:{length:[.5,20],radius:[.5,8]}},
    figure8:       {label:'八字环岛', defaults:{length:1.2,radius:.65},  limits:{length:[.5,20],radius:[.5,8]}},
    cross:         {label:'十字路口', defaults:{length:1.2},             limits:{length:[1,20]}},
    'cross-ring':  {label:'十字圆环', defaults:{length:.375,radius:.65,side:'left'}, limits:{length:[0,20],radius:[.5,8]}}
  };
  const fields = {length:'长度',radius:'半径',angle:'转角'};
  const norm = a => ((a % 360 + 540) % 360) - 180;
  const dist = (a,b) => Math.hypot(a.x - b.x, a.y - b.y);
  const finite = a => typeof a === 'number' && Number.isFinite(a);
  const own = (o,k) => Object.prototype.hasOwnProperty.call(o,k);
  const pairId = p => JSON.stringify([String(p.pieceId),p.key]);
  let ordinal = 0;
  const featureDefaults = {ramp:{height:.08,angle:15,radius:.1,platform:.24},brick:{},zebra:{}};
  const BRICK_LENGTH=.24, BRICK_WIDTH=.115, CLEARANCE=.10, EPS=1e-7;
  const ZEBRA={length:.10,stripeWidth:.025,gap:.025};
  const ZEBRA_START_DISTANCE=.40; // Arc length from the vehicle origin to the tape centre.
  const stripePitch=ZEBRA.stripeWidth+ZEBRA.gap;
  const stripeCount=Math.floor((ROAD_WIDTH+ZEBRA.gap+EPS)/stripePitch);
  ZEBRA.width=stripeCount*stripePitch-ZEBRA.gap;
  ZEBRA.offsets=Array.from({length:stripeCount},(_,i)=>(i-(stripeCount-1)/2)*stripePitch);

  function rampLength(f) {
    if (![f.height,f.angle,f.radius,f.platform].every(finite) || !(f.height>0 && f.angle>0 && f.angle<=30 &&
        f.radius>=.1 && f.platform>0)) throw Error('坡高和平台长度须大于零，坡角须大于 0° 且不超过 30°，过渡半径至少 10 cm。');
    const a=f.angle*RAD;
    if (f.height+1e-12 < 4*Math.sin(a/2)**2*f.radius) throw Error('当前坡高不足以容纳两端圆弧，请提高坡高或减小坡角、过渡半径。');
    const length=f.platform + 2*(f.height/Math.tan(a) + 2*Math.tan(a/2)*f.radius);
    if (!finite(length)) throw Error('坡道占地超出可计算范围，请调整坡高或坡角。');
    return length;
  }

  function readFeature(f) {
    if (!f || !own(featureDefaults,f.kind) || typeof f.id!=='string' || !f.id.trim() || f.id.length>80 ||
        !Number.isSafeInteger(f.part) || f.part<0 || !finite(f.along) || f.along < -EPS) throw Error('附着物类型、编号或定位无效。');
    const out={id:f.id,kind:f.kind,part:f.part,along:f.along};
    if (f.kind==='ramp') {
      rampLength(f);
      for (const k of Object.keys(featureDefaults.ramp)) out[k]=f[k];
    } else if(f.kind==='brick') {
      if (!finite(f.offset)) throw Error('红砖横向偏移无效。');
      out.offset=f.offset;
    }
    return out;
  }

  function makePiece(type, options = {}) {
    if (!own(catalog,type)) throw Error('未知的赛道元件：' + type);
    const {label,defaults,limits} = catalog[type];
    const id = options.id === undefined ? `p${++ordinal}` : options.id;
    if (!((typeof id === 'string' && id.trim() && id.length <= 80) || Number.isSafeInteger(id))) {
      throw Error('元件编号无效');
    }
    const o = {id:String(id),type};
    for (const k of ['x','y','heading']) {
      const n = options[k] === undefined ? 0 : options[k];
      if (!finite(n) || (k !== 'heading' && Math.abs(n) > coordinateLimit)) throw Error(`${label}的位置或朝向无效`);
      o[k] = k === 'heading' ? norm(n) : n;
    }
    for (const [k,[min,max]] of Object.entries(limits)) {
      const n = options[k] === undefined ? defaults[k] : options[k];
      if (!finite(n) || n < min || n > max) throw Error(`${label}${fields[k]}须在 ${min}–${max} ${k === 'angle' ? '°' : 'm'} 之间`);
      o[k] = n;
    }
    // Only a reverse attachment needs an explicit hint. Older projects use
    // the entrance if both ends are joined and have no recorded pivot.
    if (type.startsWith('curve-') && options.shapeAnchor==='out') o.shapeAnchor='out';
    if(type==='cross-ring'){
      o.side=options.side===undefined?defaults.side:options.side;
      if(o.side!=='left'&&o.side!=='right')throw Error('十字圆环绕行方向无效');
    }
    if (options.features!==undefined) {
      if (!Array.isArray(options.features)) throw Error('道路附着物列表无效。');
      if (options.features.length) {
        o.features=options.features.map(readFeature);
        if (new Set(o.features.map(f=>f.id)).size!==o.features.length) throw Error('道路上的附着物编号重复。');
        const parts=type==='figure8'?4:type.startsWith('ring-')||type==='cross-ring'?3:type==='cross'?2:1;
        if (o.features.some(f=>f.part>=parts)) throw Error('附着物对应的道路段不存在。');
      }
    }
    return o;
  }

  function sample(p,t) {
    if (p.kind === 'line') return [p.a[0]+(p.b[0]-p.a[0])*t, p.a[1]+(p.b[1]-p.a[1])*t];
    const a = (p.start_deg + (p.end_deg-p.start_deg) * t) * RAD;
    return [p.centre[0] + p.radius*Math.cos(a), p.centre[1] + p.radius*Math.sin(a)];
  }
  function lengthOf(p) {
    return p.kind === 'line'
      ? Math.hypot(p.b[0]-p.a[0],p.b[1]-p.a[1])
      : p.radius * Math.abs(p.end_deg-p.start_deg) * RAD;
  }
  function tangent(p,atEnd) {
    if (p.kind === 'line') return Math.atan2(p.b[1]-p.a[1],p.b[0]-p.a[0]) / RAD;
    return (atEnd ? p.end_deg : p.start_deg) + Math.sign(p.end_deg-p.start_deg)*90;
  }

  // x,y is the axial entrance. A port's heading always points OUT of its part.
  function geometry(piece) {
    const p = makePiece(piece.type,piece);
    const c = Math.cos(p.heading*RAD), s = Math.sin(p.heading*RAD);
    const xy = (x,y) => [p.x+c*x-s*y,p.y+s*x+c*y];
    const line = (x1,y1,x2,y2,element='直道') => ({kind:'line',a:xy(x1,y1),b:xy(x2,y2),element});
    const arc = (cx,cy,r,from,sweep,element) => ({
      kind:'arc',centre:xy(cx,cy),radius:r,start_deg:p.heading+from,end_deg:p.heading+from+sweep,element
    });
    const sections = [];
    const section = (from,to,primitives) => sections.push({from,to,primitives});
    if (p.type === 'straight') {
      section('in','out',[line(0,0,p.length,0)]);
    } else if (p.type.startsWith('curve-')) {
      const side = p.type === 'curve-left' ? 1 : -1;
      section('in','out',[arc(0,side*p.radius,p.radius,-90*side,side*p.angle,side>0?'左弯':'右弯')]);
    } else if (p.type === 'cross') {
      const h = p.length/2;
      // Two independent through routes. Coincident road surface is not a turn.
      section('in','out',[line(0,0,p.length,0,'十字直行')]);
      section('side-in','side-out',[line(h,-h,h,h,'十字直行')]);
    } else if (p.type === 'cross-ring') {
      // The two straight passes meet at (lead,0). The 270° return arc is
      // tangent to both, so there are only two external connectors.
      const lead=p.length+ROAD_WIDTH/2,r=p.radius,side=p.side==='left'?1:-1;
      section('in','out',[
        line(0,0,lead+r,0,'十字直行'),
        arc(lead+r,side*r,r,-90*side,270*side,'十字圆环'),
        line(lead,side*r,lead,-side*lead,'十字直行')
      ]);
    } else {
      const h = p.length/2;
      const around = side => arc(h,side*p.radius,p.radius,-side*90,side*360,side>0?'左圆环':'右圆环');
      const sides = p.type === 'figure8' ? [1,-1] : [p.type === 'ring-left' ? 1 : -1];
      section('in','out',[line(0,0,h,0), ...sides.map(around), line(h,0,p.length,0)]);
    }
    const port = (key,prim,atEnd) => {
      const [x,y] = sample(prim,atEnd?1:0);
      return {pieceId:p.id,key,x,y,heading:norm(tangent(prim,atEnd)+(atEnd?0:180))};
    };
    const ports = sections.flatMap(t => [port(t.from,t.primitives[0],false),port(t.to,t.primitives[t.primitives.length-1],true)]);
    return {ports,sections,primitives:sections.flatMap(t => t.primitives)};
  }
  const ports = p => geometry(p).ports;

  function connect(piece,key,target) {
    const result = makePiece(piece.type,piece);
    if (!target || ![target.x,target.y,target.heading].every(finite)) throw Error('目标接口无效');
    const get = () => ports(result).find(q => q.key === key);
    const initial = get();
    if (!initial) throw Error('元件缺少接口：' + key);
    result.heading = norm(result.heading + norm(target.heading+180-initial.heading));
    const placed = get();
    result.x += target.x-placed.x;
    result.y += target.y-placed.y;
    return makePiece(result.type,{...result,shapeAnchor:key});
  }

  // Mirror the arc and its fixtures in the tangent through the pinned port.
  function flipCurve(piece,anchorKey='in') {
    if (piece?.type!=='curve-left' && piece?.type!=='curve-right') throw Error('请选择普通左弯或右弯。');
    if (anchorKey!=='in' && anchorKey!=='out') throw Error('请选择弯道的入口或出口。');
    const mirrored=makePiece(piece.type==='curve-left'?'curve-right':'curve-left',{...piece,shapeAnchor:anchorKey});
    for (const fixture of mirrored.features||[]) if (fixture.kind==='brick') fixture.offset=-fixture.offset;
    if (anchorKey==='in') return mirrored;
    const anchor=ports(piece).find(p=>p.key===anchorKey);
    return connect(mirrored,anchorKey,{...anchor,heading:anchor.heading+180});
  }

  // Group only coincident, oppositely directed ports. A crossing at a piece's
  // interior, or a tiny drag gap, never creates a synthetic bridge in a route.
  function matches(all) {
    const bins = new Map(), candidates = new Map();
    const bin = (x,y) => `${x},${y}`;
    const cell = n => Math.floor(n / JOIN_M);
    for (const p of all) {
      const k = bin(cell(p.x),cell(p.y));
      if (!bins.has(k)) bins.set(k,[]);
      bins.get(k).push(p);
    }
    for (const p of all) {
      const nearby = [];
      for (let dx=-1;dx<=1;dx++) for (let dy=-1;dy<=1;dy++) {
        for (const q of bins.get(bin(cell(p.x)+dx,cell(p.y)+dy)) || []) {
          if (p.pieceId !== q.pieceId && dist(p,q)<=JOIN_M && Math.abs(norm(q.heading-p.heading-180))<=JOIN_DEG) nearby.push(q);
        }
      }
      candidates.set(pairId(p),nearby);
    }
    const partners = new Map(), connections = [], openPorts = [];
    for (const p of all) {
      const k = pairId(p), peers = candidates.get(k);
      if (peers.length !== 1 || candidates.get(pairId(peers[0])).length !== 1) { openPorts.push(p); continue; }
      if (partners.has(k)) continue;
      const q = peers[0];
      connections.push({a:p,b:q});
      partners.set(k,q); partners.set(pairId(q),p);
    }
    return {connections,openPorts,partners,ambiguous:[...candidates.values()].some(v=>v.length>1)};
  }

  function snapToPorts(piece,openPorts,maxDistance=.28) {
    if (!(maxDistance>0)) return null;
    const sourcePorts = ports(piece), id=String(piece.id);
    let found = null;
    for (const source of sourcePorts) for (const target of openPorts) {
      if (String(target.pieceId)===id) continue;
      const d = dist(source,target);
      if (d>maxDistance) continue;
      const turn = Math.abs(norm(target.heading+180-source.heading));
      // Equidistant ports prefer the smaller rotation.
      const score = d+turn/180*maxDistance*.08;
      if (!found || score < found.score) found={source,target,score};
    }
    if (!found) return null;
    const fitted = connect(piece,found.source.key,found.target);
    return {piece:fitted,target:found.target,source:ports(fitted).find(p=>p.key===found.source.key)};
  }

  function snap(piece,others,maxDistance=.28) {
    if (!(maxDistance>0)) return null;
    const all = others.filter(p=>String(p.id)!==String(piece.id)).flatMap(ports);
    return snapToPorts(piece,matches(all).openPorts,maxDistance);
  }

  // Editing a bend changes its free end's position and tangent. Carry the
  // attached branch by the same rigid motion, keeping the pinned side still.
  function reshapeCurve(pieces,pieceId,changes,preferredKey) {
    const original=pieces.find(p=>String(p.id)===String(pieceId));
    if (!original?.type.startsWith('curve-')) throw Error('请选择普通弯道。');
    let curve=makePiece(original.type,{...original,
      angle:own(changes,'angle')?changes.angle:original.angle,
      radius:own(changes,'radius')?changes.radius:original.radius});
    const before=matches(pieces.flatMap(ports));
    const joined=ports(original).filter(p=>before.partners.has(pairId(p)));
    const anchor=joined.find(p=>p.key===(preferredKey??original.shapeAnchor??'in'))??joined[0];
    const anchorKey=anchor?.key??null;
    if (curve.angle===original.angle && curve.radius===original.radius)
      return {pieces,curve:original,anchorKey};
    if (anchor) curve=connect(curve,anchor.key,before.partners.get(pairId(anchor)));
    let next=pieces.map(p=>p===original?curve:p);
    const free=joined.find(p=>p!==anchor);
    if (free) {
      const fixedId=before.partners.get(pairId(anchor)).pieceId;
      const movingId=before.partners.get(pairId(free)).pieceId;
      const neighbors=new Map();
      for (const {a,b} of before.connections) {
        if (a.pieceId===curve.id || b.pieceId===curve.id) continue;
        if (!neighbors.has(a.pieceId)) neighbors.set(a.pieceId,[]);
        if (!neighbors.has(b.pieceId)) neighbors.set(b.pieceId,[]);
        neighbors.get(a.pieceId).push(b.pieceId);
        neighbors.get(b.pieceId).push(a.pieceId);
      }
      const moving=new Set([movingId]);
      for (const id of moving) {
        if (id===fixedId) throw Error('弯道两端通过其他元件构成闭环。请先断开一个接头，再调整弯道。');
        for (const neighbor of neighbors.get(id)??[]) moving.add(neighbor);
      }
      const tip=ports(curve).find(p=>p.key===free.key);
      const branch={roads:next.filter(p=>moving.has(String(p.id))),fixtures:[]};
      next=transformBundle(next,branch,{pivot:free,dx:tip.x-free.x,dy:tip.y-free.y,
        angle:norm(tip.heading-free.heading)}).pieces;
    } else {
      const problem=featureProblems(next)[0];
      if (problem) throw Error(problem);
    }
    const after=matches(next.flatMap(ports));
    for (const {a,b} of before.connections) {
      const partner=after.partners.get(pairId(a));
      if (!partner || pairId(partner)!==pairId(b))
        throw Error('调整后有接口重叠，无法保留原有连接。请先移开重叠的元件。');
    }
    return {pieces:next,curve,anchorKey};
  }

  // Both guides use the pointer's unadjusted position. Retain each guide
  // slightly beyond its acquisition distance so neighbouring roads don't flicker.
  function findAxisGuide(piece,sources,targets,axis,along,tolerance,previous) {
    const samePort=(a,b)=>b && a.key===b.key && String(a.pieceId)===String(b.pieceId);
    let best=null;
    for (const source of sources) {
      for (const target of targets) {
        if (String(target.pieceId)===source.pieceId || !finite(target.x) || !finite(target.y)) continue;
        const offset=target[axis]-source[axis], distance=Math.abs(offset);
        if (distance>1.5*tolerance || Math.abs(piece[axis]+offset)>coordinateLimit) continue;
        if (samePort(source,previous?.source) && samePort(target,previous?.target)) return {source,target,offset};
        if (distance>tolerance) continue;
        // On a shared guide, prefer the target closest along that line.
        const span=Math.abs(target[along]-source[along]);
        const tied=best && Math.abs(distance-best.distance)<=1e-10;
        if (!best || (!tied && distance<best.distance) ||
            (tied && (span<best.span || (span===best.span && pairId(target)<pairId(best.target))))) {
          best={source,target,offset,distance,span};
        }
      }
    }
    return best;
  }

  function alignAxes(piece,targets,enabled,tolerance,previous=null) {
    if ((!enabled.horizontal && !enabled.vertical) || !finite(tolerance) || tolerance<=0 || !targets.length ||
        !finite(piece.x) || !finite(piece.y) ||
        Math.abs(piece.x)>coordinateLimit || Math.abs(piece.y)>coordinateLimit) return null;
    const sources=ports(piece);
    const horizontal=enabled.horizontal && findAxisGuide(piece,sources,targets,'y','x',tolerance,previous?.horizontal);
    const vertical=enabled.vertical && findAxisGuide(piece,sources,targets,'x','y',tolerance,previous?.vertical);
    if (!horizontal && !vertical) return null;
    const fitted={...piece,x:piece.x+(vertical?.offset??0),y:piece.y+(horizontal?.offset??0)};
    const fittedPorts=ports(fitted);
    const guide=match=>match?{source:fittedPorts.find(p=>p.key===match.source.key),target:match.target}:null;
    return {piece:fitted,horizontal:guide(horizontal),vertical:guide(vertical)};
  }

  function alignHorizontal(piece,targets,tolerance,previous=null) {
    const fit=alignAxes(piece,targets,{horizontal:true},tolerance,{horizontal:previous});
    return fit?{piece:fit.piece,...fit.horizontal}:null;
  }

  // Test exposed ports at their dragged positions before transforming any road.
  function fitBundleDrag(sources,openPorts,guidePorts,dx,dy,pointer,options) {
    const {snapDistance,guideDistance,horizontal,vertical,previous}=options;
    const moved=sources.map(p=>({...p,x:p.x+dx,y:p.y+dy}));
    let joint=null;
    if(snapDistance>0){
      for(const [i,source] of moved.entries())for(const target of openPorts){
        const gap=dist(source,target);
        if(gap>snapDistance)continue;
        // When several ends are in range, prefer the one the user is holding.
        const local=dist(source,pointer)<=2*snapDistance;
        const angle=norm(target.heading+180-source.heading);
        const score=gap+Math.abs(angle)/180*snapDistance*.08;
        if(!joint || (local&&!joint.local) || (local===joint.local&&score<joint.score))
          joint={i,target,angle,local,score};
      }
    }
    if(joint){
      const pivot=sources[joint.i],target=joint.target;
      return {pivot,angle:joint.angle,dx:target.x-pivot.x,dy:target.y-pivot.y,target};
    }
    const fit={dx,dy,angle:0};
    if(!(guideDistance>0)||!(horizontal||vertical))return fit;
    const h=horizontal&&findAxisGuide(pointer,moved,guidePorts,'y','x',guideDistance,previous?.horizontal);
    const v=vertical&&findAxisGuide(pointer,moved,guidePorts,'x','y',guideDistance,previous?.vertical);
    if(h||v){
      const sx=v?.offset??0,sy=h?.offset??0;
      const guide=m=>m?{source:{...m.source,x:m.source.x+sx,y:m.source.y+sy},target:m.target}:null;
      fit.dx+=sx;fit.dy+=sy;
      fit.alignment={horizontal:guide(h),vertical:guide(v)};
    }
    return fit;
  }

  // Resize from the pose at pointer-down. Both the pointer and each candidate
  // port are projected onto the original tangent; never call connect() here,
  // since moving/rotating the entire piece would break the fixed joint.
  function stretchStraight(original,endKey,pointer,openPorts=[],snapDistance=0) {
    if (original?.type!=='straight' || (endKey!=='in' && endKey!=='out')) {
      throw Error('请拖动直道的入口或出口手柄');
    }
    if (!pointer || !finite(pointer.x) || !finite(pointer.y)) throw Error('手柄位置无效');
    const p=makePiece('straight',original), fromIn=endKey==='in';
    const ux=Math.cos(p.heading*RAD), uy=Math.sin(p.heading*RAD);
    const ax=fromIn?p.x+p.length*ux:p.x, ay=fromIn?p.y+p.length*uy:p.y;
    const dx=fromIn?-ux:ux, dy=fromIn?-uy:uy;
    const facing=norm(p.heading+(fromIn?180:0));
    const project=q=>(q.x-ax)*dx+(q.y-ay)*dy;
    const wanted=project(pointer), [min,max]=catalog.straight.limits.length;
    const clamp=n=>Math.max(min,Math.min(max,n));
    const freeLength=clamp(wanted), freeX=ax+dx*freeLength, freeY=ay+dy*freeLength;
    // Includes coordinate cancellation on large boards, not a layout tolerance.
    const roundoff=12*Number.EPSILON*Math.max(1,Math.abs(ax),Math.abs(ay),max);
    const atLength=n=>{
      const length=Math.abs(n-p.length)<=roundoff?p.length:n;
      return makePiece('straight',{...p,length,
        x:fromIn?p.x+(p.length-length)*ux:p.x,
        y:fromIn?p.y+(p.length-length)*uy:p.y});
    };
    const opposes=(a,b)=>Math.abs(norm(a-b-180))<=JOIN_DEG;
    let best=null, bestLength=0, nearest=Infinity, nearMiss=null, missGap=Infinity;
    if (snapDistance>0) for (const q of openPorts) {
      if (String(q.pieceId)===p.id) continue;
      const along=project(q);
      if (along<min-roundoff || along>max+roundoff) continue;
      // At the length limit, the proposed moving tip must still reach the
      // port within the very same metric tolerance used for route closure.
      const length=clamp(along), angle=Math.abs(norm(q.heading-facing-180));
      if (angle>JOIN_DEG || Math.hypot(q.x-(ax+dx*length),q.y-(ay+dy*length))>JOIN_M) {
        // Report an obstruction only beside the physical tip, not merely a
        // nearby longitudinal projection of a far-away parallel lane.
        const gap=Math.hypot(q.x-freeX,q.y-freeY);
        if (gap<=snapDistance && gap<missGap) {
          nearMiss={target:q,lateral:Math.abs((q.x-ax)*dy-(q.y-ay)*dx),angle};
          missGap=gap;
        }
        continue;
      }
      const distance=Math.abs(wanted-along);
      if (distance>snapDistance || distance>=nearest) continue;
      best=q; bestLength=length; nearest=distance;
    }
    if (best) {
      const result=atLength(bestLength), tip=ports(result).find(q=>q.key===endKey);
      // Two stacked entrances have no unique match. An "open" port can also
      // have ambiguous neighbours in the unfinished layout; don't claim either.
      const blocked=openPorts.some(q=>q!==best && String(q.pieceId)!==p.id &&
        ((dist(q,tip)<=JOIN_M && opposes(q.heading,tip.heading)) ||
         (q.pieceId!==best.pieceId && dist(q,best)<=JOIN_M && opposes(q.heading,best.heading))));
      if (!blocked && dist(tip,best)<=JOIN_M && opposes(tip.heading,best.heading)) return {piece:result,target:best,nearMiss:null};
    }
    if (nearMiss && openPorts.some(q=>q.pieceId!==nearMiss.target.pieceId && String(q.pieceId)!==p.id &&
        dist(q,nearMiss.target)<=JOIN_M && opposes(q.heading,nearMiss.target.heading))) nearMiss=null;
    return {piece:atLength(freeLength),target:null,nearMiss};
  }

  // Fit the tangent circle to the straight's axis. Both remote ports keep their
  // position and heading, even when the pieces were originally built backwards.
  function fitCurveToStraight(pieces,curvePort,straightPort) {
    const curve=pieces.find(p=>String(p.id)===String(curvePort?.pieceId));
    const straight=pieces.find(p=>String(p.id)===String(straightPort?.pieceId));
    if (!['curve-left','curve-right'].includes(curve?.type) || straight?.type!=='straight' ||
        ![curvePort.key,straightPort.key].every(key=>key==='in'||key==='out')) {
      throw Error('请选择一个普通弯道开口和一个直道开口。');
    }
    const all=pieces.flatMap(ports), before=matches(all);
    const tips=[curvePort,straightPort].map(ref=>all.find(p=>pairId(p)===pairId(ref)));
    for (const tip of tips) {
      if (!before.openPorts.includes(tip) || all.some(p=>p.pieceId!==tip.pieceId &&
          dist(tip,p)<=JOIN_M && Math.abs(norm(tip.heading-p.heading-180))<=JOIN_DEG)) {
        throw Error('所选接口已连接或与其他接口重叠，请重新选择。');
      }
    }
    const fixedEnd=tip=>all.find(p=>p.pieceId===tip.pieceId&&p.key!==tip.key);
    const curveFixed=fixedEnd(tips[0]), straightFixed=fixedEnd(tips[1]);
    const side=curve.type==='curve-left'?1:-1;
    const turn=curveFixed.key==='in'?side:-side;
    const angle=(turn*(tips[1].heading-curveFixed.heading)+720)%360;
    // Only forgive arithmetic roundoff at an inclusive catalogue limit.
    function within(value,[min,max],label,unit) {
      if (value<min-1e-9 || value>max+1e-9)
        throw Error(`对接所需的${label}为 ${Number(value.toFixed(3))} ${unit}，允许范围为 ${min}–${max} ${unit}。`);
      return Math.max(min,Math.min(max,value));
    }
    const limits=catalog[curve.type].limits;
    const sweep=within(angle,limits.angle,'转角','°');
    const h=tips[1].heading*RAD, tx=Math.cos(h),ty=Math.sin(h);
    // For travel from the fixed curve end to the joint, the signed offset
    // normal to the straight is turn * radius * (1 - cos(sweep)).
    const offset=(straightFixed.y-curveFixed.y)*tx-(straightFixed.x-curveFixed.x)*ty;
    const radius=within(offset/(turn*2*Math.sin(sweep*RAD/2)**2),limits.radius,'弯道半径','m');
    const anchor=(piece,fixed)=>connect(piece,fixed.key,{...fixed,heading:fixed.heading+180});
    const fittedCurve=anchor({...curve,radius,angle:sweep},curveFixed);
    const joint=ports(fittedCurve).find(p=>p.key===curvePort.key);
    const length=within((joint.x-straightFixed.x)*tx+(joint.y-straightFixed.y)*ty,
      catalog.straight.limits.length,'直道长度','m');
    const fittedStraight=anchor({...straight,length},straightFixed);

    const next=pieces.map(p=>p===curve?fittedCurve:p===straight?fittedStraight:p);
    const after=matches(next.flatMap(ports));
    const paired=(a,b)=>{const other=after.partners.get(pairId(a));return other&&pairId(other)===pairId(b);};
    if (!paired(...tips) || after.connections.length!==before.connections.length+1 ||
        !before.connections.every(({a,b})=>paired(a,b))) {
      throw Error('对接处有重叠接口，无法单独连接这两个开口。');
    }
    const problems=featureProblems(next);
    if (problems.length) throw Error(problems.join(' '));
    return {pieces:next,curve:fittedCurve,straight:fittedStraight};
  }

  function reversePrimitive(p) {
    const element = ({'左弯':'右弯','右弯':'左弯','左圆环':'右圆环','右圆环':'左圆环'})[p.element] || p.element;
    return p.kind === 'line'
      ? {...p,a:p.b,b:p.a,element}
      : {...p,start_deg:p.end_deg,end_deg:p.start_deg,element};
  }

  // Find the nearest point on the finite primitive, including either arc end.
  function nearest(p,x,y) {
    let t;
    if (p.kind==='line') {
      const dx=p.b[0]-p.a[0],dy=p.b[1]-p.a[1];
      t=Math.max(0,Math.min(1,((x-p.a[0])*dx+(y-p.a[1])*dy)/(dx*dx+dy*dy)));
    } else {
      const sweep=p.end_deg-p.start_deg, angle=Math.atan2(y-p.centre[1],x-p.centre[0])/RAD;
      const delta=((Math.sign(sweep)*(angle-p.start_deg)%360)+360)%360;
      if (delta<=Math.abs(sweep)) t=delta/Math.abs(sweep);
      else {
        const a=sample(p,0),b=sample(p,1);
        t=Math.hypot(x-a[0],y-a[1])<=Math.hypot(x-b[0],y-b[1])?0:1;
      }
    }
    const [cx,cy]=sample(p,t);
    return {t,x:cx,y:cy,distance:Math.hypot(x-cx,y-cy)};
  }

  function centrePose(p,along) {
    const t=along/lengthOf(p), [x,y]=sample(p,t);
    const heading=p.kind==='line'?tangent(p,false):p.start_deg+(p.end_deg-p.start_deg)*t+Math.sign(p.end_deg-p.start_deg)*90;
    return {x,y,heading:norm(heading)};
  }

  function poseOn(p,f) {
    const pose=centrePose(p,f.along);
    if(f.kind==='zebra')return {...pose,length:ZEBRA.length,width:ZEBRA.width};
    if(f.kind==='brick'){
      const angle=pose.heading*RAD;
      return {...pose,x:pose.x-Math.sin(angle)*f.offset,y:pose.y+Math.cos(angle)*f.offset,length:BRICK_LENGTH,width:BRICK_WIDTH};
    }
    return {...pose,length:rampLength(f),width:ROAD_WIDTH};
  }

  function featurePose(piece,f) {
    const p=geometry(piece).primitives[f.part];
    if (!p) throw Error('找不到附着物对应的道路段。');
    return poseOn(p,f);
  }

  // A snapped straight on the approach side can supply the recommended 25 cm.
  // Closed routes can enter a piece through its nominal outlet.
  function zebraHasApproach(piece,f,pieces,analysis) {
    const passage=analysis.route.find(p=>p.piece_id===piece.id);
    const reverse=passage && Math.abs(norm(tangent(passage,false)-piece.heading))>90;
    const lead=(reverse?piece.length-f.along:f.along)-ZEBRA.length/2;
    if(lead>=.25-EPS)return true;
    const port=reverse?'out':'in';
    const isNear=p=>p.pieceId===piece.id && p.key===port;
    const joint=analysis.connections.find(({a,b})=>isNear(a)||isNear(b));
    if(!joint)return false;
    const prev=isNear(joint.a)?joint.b:joint.a;
    const neighbor=pieces.find(p=>p.id===prev.pieceId);
    const section=geometry(neighbor).sections.find(s=>s.from===prev.key||s.to===prev.key);
    const segment=section.from===prev.key?section.primitives[0]:section.primitives.at(-1);
    return segment.kind==='line' && lead+lengthOf(segment)>=.25-EPS;
  }

  function corners(box) {
    const a=box.heading*RAD,c=Math.cos(a),s=Math.sin(a),l=box.length/2,w=box.width/2;
    return [[-l,-w],[l,-w],[l,w],[-l,w]].map(([u,v])=>[box.x+c*u-s*v,box.y+s*u+c*v]);
  }

  function overlaps(one,two) {
    for (const angle of [one.heading,two.heading]) for (const d of [0,90]) {
      const a=(angle+d)*RAD,c=Math.cos(a),s=Math.sin(a);
      const reach=b=>(Math.abs(Math.cos(b.heading*RAD-a))*b.length+Math.abs(Math.sin(b.heading*RAD-a))*b.width)/2;
      if (Math.abs((one.x-two.x)*c+(one.y-two.y)*s)>=reach(one)+reach(two)-EPS) return false;
    }
    return true;
  }

  // Exact minimum distance from a finite line/arc to an oriented rectangle.
  // For an arc, extrema occur opposite a side or corner, at an arc endpoint,
  // or where the arc crosses a side of the box.
  function brickDistance(box,vertices,p) {
    const l=box.length/2,w=box.width/2,a=box.heading*RAD,c=Math.cos(a),s=Math.sin(a);
    const local=([x,y])=>[(x-box.x)*c+(y-box.y)*s,-(x-box.x)*s+(y-box.y)*c];
    const distance=([x,y])=>Math.hypot(Math.max(0,Math.abs(x)-l),Math.max(0,Math.abs(y)-w));
    const start=local(sample(p,0)), end=local(sample(p,1));
    let best=Math.min(distance(start),distance(end),...vertices.map(([x,y])=>nearest(p,x,y).distance));
    if (p.kind==='line') {
      let lo=0,hi=1;
      for (const [axis,half] of [[0,l],[1,w]]) {
        const delta=end[axis]-start[axis];
        if (Math.abs(delta)<1e-12) {
          if (Math.abs(start[axis])>half) return best;
        } else {
          const t0=(-half-start[axis])/delta,t1=(half-start[axis])/delta;
          lo=Math.max(lo,Math.min(t0,t1));hi=Math.min(hi,Math.max(t0,t1));
        }
      }
      return lo<=hi?0:best;
    }
    const [cx,cy]=local(p.centre),r=p.radius,angles=[0,Math.PI/2,Math.PI,-Math.PI/2];
    for (const x of [-l,l]) if (Math.abs(x-cx)<=r) {
      const v=Math.acos((x-cx)/r);angles.push(v,-v);
    }
    for (const y of [-w,w]) if (Math.abs(y-cy)<=r) {
      const v=Math.asin((y-cy)/r);angles.push(v,Math.PI-v);
    }
    for (const v of angles) {
      const sweep=p.end_deg-p.start_deg,delta=((Math.sign(sweep)*((v+a)/RAD-p.start_deg)%360)+360)%360;
      if (delta<=Math.abs(sweep)+1e-9) best=Math.min(best,distance([cx+r*Math.cos(v),cy+r*Math.sin(v)]));
    }
    return best;
  }

  function brickFits(box,primitives) {
    const r=Math.hypot(box.length,box.width)/2, vertices=corners(box);
    const near=primitives.filter(p=>nearest(p,box.x,box.y).distance<=r+ROAD_WIDTH/2+EPS);
    if (near.some(p=>brickDistance(box,vertices,p)<CLEARANCE-EPS)) return false;
    // The inner side of a bend also reaches its radial minimum between corners.
    // Check the outline where the supporting road changes at a piece junction.
    const onRoad=([x,y])=>near.some(p=>nearest(p,x,y).distance<=ROAD_WIDTH/2+EPS);
    for(let i=0;i<4;i++) {
      const a=vertices[i],b=vertices[(i+1)%4];
      for(let j=0;j<12;j++) if (!onRoad([a[0]+(b[0]-a[0])*j/12,a[1]+(b[1]-a[1])*j/12])) return false;
    }
    return true;
  }

  function featureLayout(pieces) {
    const primitives=[], sections=[],byPiece=new Map(),byPort=new Map(),allPorts=[];
    for (const piece of pieces) {
      const g=geometry(piece);
      const entries=g.primitives.map(p=>({p}));
      byPiece.set(piece.id,entries);primitives.push(...g.primitives);allPorts.push(...g.ports);
      let i=0;
      for (const section of g.sections) {
        const a=g.ports.find(q=>q.key===section.from), b=g.ports.find(q=>q.key===section.to);
        const t={a,b,parts:entries.slice(i,i+section.primitives.length)};
        sections.push(t);byPort.set(pairId(a),t);byPort.set(pairId(b),t);
        i+=t.parts.length;
      }
    }
    // Number each continuous chain even in an unfinished map. Distances wrap
    // only for closed chains; a cross tile contributes two independent passes.
    const {partners,openPorts}=matches(allPorts),seen=new Set();
    for (const first of [...openPorts,...sections.map(t=>t.a)]) {
      let enter=first, chain={length:0,closed:false};
      while (enter) {
        const t=byPort.get(pairId(enter));
        if (seen.has(t)) {chain.closed=pairId(first)===pairId(enter);break;}
        seen.add(t);
        const forward=enter.key===t.a.key;
        for (const entry of forward?t.parts:[...t.parts].reverse()) {
          entry.chain=chain;entry.start=chain.length;entry.forward=forward;
          chain.length+=lengthOf(entry.p);
        }
        enter=partners.get(pairId(forward?t.b:t.a));
      }
    }
    return {primitives,byPiece};
  }

  function validateFeatures(pieces,layout) {
    const problems=[],placed=[];
    for (const piece of pieces) for (const f of piece.features||[]) {
      const entry=layout.byPiece.get(piece.id)?.[f.part];
      if (!entry) {problems.push('附着物对应的道路段不存在。');continue;}
      const len=lengthOf(entry.p),box=poseOn(entry.p,f);
      if (f.kind==='ramp'||f.kind==='zebra') {
        const name=f.kind==='zebra'?'斑马线':'坡道';
        if (piece.type!=='straight') {problems.push(name+'只能放在直道元件上。');continue;}
        if (f.along-box.length/2 < -EPS || f.along+box.length/2 > len+EPS) {
          problems.push('直道长度或剩余空间不足以容纳完整'+name+'。');continue;
        }
      } else {
        if (f.along < -EPS || f.along > len+EPS || Math.abs(f.offset)>ROAD_WIDTH/2+EPS || !brickFits(box,layout.primitives)) {
          problems.push('红砖须整块位于白道内，砖边距赛道中心线至少 10 cm。');continue;
        }
      }
      const position=entry.start+(entry.forward?f.along:len-f.along);
      // On the inside of a bend the two near corners project farther apart on
      // the centreline than the brick's 24 cm length.
      const arc=entry.p;
      const halfSpan=f.kind==='brick' && arc.kind==='arc'
        ? arc.radius*Math.atan2(BRICK_LENGTH/2,arc.radius-Math.sign(arc.end_deg-arc.start_deg)*f.offset-BRICK_WIDTH/2)
        : box.length/2;
      for (const other of placed) {
        if (f.kind==='brick' && other.kind==='brick' && entry.chain===other.chain) {
          let delta=Math.abs(position-other.position);
          if (entry.chain.closed) delta=Math.min(delta,entry.chain.length-delta);
          if (delta-halfSpan-other.halfSpan < 1-EPS) {problems.push('两块红砖沿赛道的前后净间隔至少为 1 m。');break;}
        }
        if (overlaps(box,other.box)) {problems.push('路面设施的占地不能相互重叠。');break;}
      }
      placed.push({kind:f.kind,chain:entry.chain,position,halfSpan,box});
    }
    return [...new Set(problems)];
  }

  function featureProblems(pieces) {
    if (!pieces.some(p=>p?.features?.length)) return [];
    try {return validateFeatures(pieces,featureLayout(pieces));}
    catch (e) {return [e.message];}
  }

  function locateFeature(pieces,layout,kind,point,options,requiredHeading) {
    if (!own(featureDefaults,kind) || !point || !finite(point.x) || !finite(point.y)) throw Error('放置位置无效。');
    let best;
    for (const piece of pieces) for (const [part,{p}] of layout.byPiece.get(piece.id).entries()) {
      if (options.pieceId!=null && String(options.pieceId)!==piece.id) continue;
      if (options.part!=null && options.part!==part) continue;
      if ((kind==='ramp'||kind==='zebra') && piece.type!=='straight') continue;
      const q=nearest(p,point.x,point.y);
      if (q.distance>ROAD_WIDTH/2+EPS || (best && q.distance>=best.q.distance)) continue;
      if (requiredHeading!==undefined) {
        const length=lengthOf(p),along=q.t*length,pose=poseOn(p,{...options,kind,along});
        if (dist(pose,point)>JOIN_M || Math.abs(norm(pose.heading-requiredHeading))>JOIN_DEG) continue;
        if (kind!=='brick' && (along<pose.length/2-EPS || length-along<pose.length/2-EPS)) continue;
      }
      best={piece,part,p,q};
    }
    if (!best) {
      if (requiredHeading!==undefined) throw Error('旋转后设施的位置或朝向无法贴合路面，请连同承载它的道路一起选中。');
      if(kind==='zebra')throw Error('请在直道元件上放置发车斑马线。');
      throw Error(kind==='ramp'?'请在直道元件的白道上放置坡道。':'请在白道上点击要放红砖的一侧。');
    }
    const {piece,part,p,q}=best,len=lengthOf(p);
    const ids=new Set((piece.features||[]).map(f=>f.id));
    let i=1;while(ids.has('f'+i))i++;
    const id=options.id??('f'+i);
    if (ids.has(id)) throw Error('道路上的附着物编号重复。');
    const f={...featureDefaults[kind],...options,id,kind,part,along:q.t*len};
    if (kind==='ramp'||kind==='zebra') {
      const half=(kind==='zebra'?ZEBRA.length:rampLength(f))/2;
      if (2*half>len+EPS) throw Error('这段直道太短，放不下当前坡道。可降低坡高、缩短平台或拉长直道。');
      f.along=Math.max(half,Math.min(len-half,f.along));
    } else if (options.offset===undefined) {
      const a=poseOn(p,{...f,offset:0}).heading*RAD;
      const lateral=(point.y-q.y)*Math.cos(a)-(point.x-q.x)*Math.sin(a);
      const sign=lateral < -EPS ? -1 : 1, desired=Math.abs(lateral);
      let low=CLEARANCE+BRICK_WIDTH/2, high=(ROAD_WIDTH-BRICK_WIDTH)/2;
      if (p.kind==='arc') {
        const r=p.radius,l=BRICK_LENGTH/2,w=BRICK_WIDTH/2;
        if (Math.sign(p.end_deg-p.start_deg)===sign) low=r+w-Math.sqrt((r-CLEARANCE)**2-l*l);
        else high=Math.sqrt((r+ROAD_WIDTH/2)**2-l*l)-r-w;
      }
      // Prefer the click, with a small margin against simulation tessellation.
      const margin=Math.max(0,Math.min(.001,(high-low)/2));
      const preferred=Math.max(low+margin,Math.min(high-margin,desired));
      const offsets=[preferred,(low+high)/2,low,high];
      for (let v=low+.0005;v<high;v+=.0005) offsets.push(v);
      offsets.sort((a,b)=>Math.abs(a-preferred)-Math.abs(b-preferred));
      const found=low<=high+EPS && offsets.find(v=>brickFits(poseOn(p,{...f,offset:sign*v}),layout.primitives));
      if (!found) throw Error('此处放不下整块红砖并保持 10 cm 净距，请点另一侧或沿赛道移动。');
      f.offset=sign*found;
    }
    return {piece,feature:readFeature(f)};
  }

  function placeFeature(pieces,kind,point,options={}) {
    const layout=featureLayout(pieces);
    const {piece,feature}=locateFeature(pieces,layout,kind,point,options);
    const updated=pieces.map(item=>item===piece?{...piece,features:[...(piece.features||[]),feature]}:item);
    const problems=validateFeatures(updated,layout);
    if (problems.length) throw Error(problems[0]);
    return {pieceId:piece.id,feature};
  }

  function zebraStartPose(route,objects) {
    let first;
    for(const mark of objects){
      if(mark.kind==='zebra' && (!first || mark.primitive<first.primitive ||
         (mark.primitive===first.primitive && mark.along<first.along)))first=mark;
    }
    if(!first)return;
    let i=first.primitive,along=first.along-ZEBRA_START_DISTANCE;
    while(along<0){
      i=(i+route.length-1)%route.length;
      along+=lengthOf(route[i]);
    }
    return centrePose(route[i],along);
  }

  function normalizeLaunch(pieces,launch) {
    if (launch==null) return;
    if (launch.mode==='road') return {mode:'road'};
    if (launch.mode!=='zebra') throw Error('发车方式无效。');
    const host=pieces.find(p=>String(p?.id)===launch.pieceId);
    if (!host?.features?.some(f=>f.kind==='zebra' && f.id===launch.featureId)) throw Error('选定的发车斑马线不存在。');
    return {mode:'zebra',pieceId:host.id.toString(),featureId:launch.featureId};
  }

  function analyze(pieces,launch) {
    const result = {closed:false,openPorts:[],connections:[],problems:[],length:0,route:[],components:0};
    if (!Array.isArray(pieces) || !pieces.length) {result.problems.push('画布为空，先放一个元件。'); return result;}
    if (pieces.length>MAX_PIECES) {result.problems.push(`最多支持 ${MAX_PIECES} 个元件。`);return result;}
    const identities = new Set(), sections = [], allPorts = [];
    for (let i=0;i<pieces.length;i++) {
      try {
        const raw = pieces[i];
        if (!raw || raw.id == null) throw Error('缺少元件编号');
        const piece = makePiece(raw.type,raw);
        if (identities.has(piece.id)) throw Error('元件编号重复：'+piece.id);
        identities.add(piece.id);
        const g = geometry(piece);
        if (launch?.mode==='zebra' && piece.id===launch.pieceId) {
          const mark=piece.features?.find(f=>f.id===launch.featureId && f.kind==='zebra');
          if (mark) result.zebraStart=centrePose(g.primitives[mark.part],mark.along);
        }
        allPorts.push(...g.ports);
        result.length += g.primitives.reduce((n,p)=>n+lengthOf(p),0);
        let partBase=0;
        for (const s of g.sections) {
          sections.push({piece,from:g.ports.find(p=>p.key===s.from),to:g.ports.find(p=>p.key===s.to),primitives:s.primitives,partBase});
          partBase+=s.primitives.length;
        }
      } catch (e) {result.problems.push(`第 ${i+1} 个元件：${e.message}`);}
    }
    try {launch=normalizeLaunch(pieces,launch);} catch(e) {result.problems.push(e.message);}
    if (result.problems.length) return result;
    if (result.length>MAX_LENGTH) result.problems.push(`路线总长超过 ${MAX_LENGTH} m。`);
    const m = matches(allPorts);
    result.connections=m.connections; result.openPorts=m.openPorts;
    if (m.ambiguous) result.problems.push('有多个元件挤在同一个接口，请移开重叠的元件。');
    if (m.openPorts.length) result.problems.push(`还有 ${m.openPorts.length} 个接口没有接好。`);
    const channel = new Map();
    for (const t of sections) {channel.set(pairId(t.from),t); channel.set(pairId(t.to),t);}
    // Count route components by internal through channel, NOT merely by piece.
    // Thus two separate laps sharing the same four-way tile are not one course.
    const visited = new Set();
    for (const seed of sections) {
      if (visited.has(seed)) continue;
      result.components++;
      const stack = [seed];
      while (stack.length) {
        const t = stack.pop(); if (visited.has(t)) continue;
        visited.add(t);
        for (const port of [t.from,t.to]) {
          const opposite = m.partners.get(pairId(port));
          if (opposite) stack.push(channel.get(pairId(opposite)));
        }
      }
    }
    if (result.components>1) result.problems.push(`路线分成 ${result.components} 段，尚未串成同一圈。`);
    result.problems.push(...featureProblems(pieces));
    if (result.problems.length) return result;
    const first = sections[0].from;
    let enter = first;
    for (let i=0;i<sections.length;i++) {
      const t = channel.get(pairId(enter)), forward = pairId(enter)===pairId(t.from);
      const parts = forward?t.primitives:t.primitives.slice().reverse().map(reversePrimitive);
      for (const [i,p] of parts.entries()) {
        const primitive=result.route.length,part=t.partBase+(forward?i:parts.length-1-i);
        result.route.push({...p,id:primitive+1,piece_id:t.piece.id,piece_type:t.piece.type});
        for (const f of t.piece.features||[]) if (f.part===part) {
          const {id,part:localPart,along,...params}=f;
          if (!forward && f.kind==='brick') params.offset=-params.offset;
          const mark={...params,primitive,along:forward?along:lengthOf(p)-along};
          const count=(result.objects||=[]).push(mark);
          if (launch?.mode==='zebra' && launch.pieceId===t.piece.id && launch.featureId===id) {
            result.launch={mode:'zebra',object:count-1};
            result.zebraStart=centrePose(p,mark.along);
          }
        }
      }
      enter = m.partners.get(pairId(forward?t.to:t.from));
    }
    result.closed = pairId(enter)===pairId(first);
    if (!result.closed) {result.problems.push('路线没有回到起点。');result.route=[];}
    else if(launch?.mode==='road')result.launch={mode:'road'};
    else if(launch==null&&result.objects)result.zebraStart=zebraStartPose(result.route,result.objects);
    return result;
  }

  function bounds(pieces) {
    if (!pieces.length) return {minX:-2,minY:-2,maxX:2,maxY:2};
    let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
    const add = ([x,y]) => {minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);};
    for (const piece of pieces) for (const p of geometry(piece).primitives) {
      add(sample(p,0)); add(sample(p,1));
      if (p.kind==='arc') {
        const lo=Math.min(p.start_deg,p.end_deg), hi=Math.max(p.start_deg,p.end_deg);
        for(let a=Math.ceil(lo/90)*90;a<=hi;a+=90) add([p.centre[0]+p.radius*Math.cos(a*RAD),p.centre[1]+p.radius*Math.sin(a*RAD)]);
      }
    }
    const w = ROAD_WIDTH/2;
    return {minX:minX-w,minY:minY-w,maxX:maxX+w,maxY:maxY+w};
  }

  function exportTrack(pieces,name='我的拼装赛道',launch) {
    const result = analyze(pieces,launch);
    if (!result.closed) throw Error(result.problems.join(' '));
    const primitives = result.route.map(p => ({...p,length:lengthOf(p)}));
    const startPose = result.zebraStart ?? centrePose(primitives[0],0);
    const start = [startPose.x,startPose.y,startPose.heading*RAD];
    const b = bounds(pieces), pad=.55;
    const x0=b.minX-pad,x1=b.maxX+pad,y0=b.minY-pad,y1=b.maxY+pad;
    const rings = primitives.filter(p=>p.kind==='arc' && Math.abs(p.end_deg-p.start_deg)>359.99);
    const crosses = pieces.filter(p=>p.type==='cross'||p.type==='cross-ring').map(p=>{
      const first=geometry(p).primitives[0];
      return sample(first,p.type==='cross-ring'?(p.length+ROAD_WIDTH/2)/lengthOf(first):.5);
    });
    let gap=0,kink=0;
    for (let i=0;i<primitives.length;i++) {
      const a=primitives[i], b=primitives[(i+1)%primitives.length], e=sample(a,1), s=sample(b,0);
      gap=Math.max(gap,Math.hypot(e[0]-s[0],e[1]-s[1])); kink=Math.max(kink,Math.abs(norm(tangent(b,false)-tangent(a,true))));
    }
    return {
      version:'GateCar 元件赛道 v1',name:String(name||'我的拼装赛道').trim().slice(0,80)||'我的拼装赛道',
      units:'m',road_width:ROAD_WIDTH,start,centreline_length:result.length,
      room:{width:x1-x0,derived_depth:y1-y0,vertices:[[x0,y0],[x1,y0],[x1,y1],[x0,y1]]},
      circle_centres:rings.map(p=>p.centre),rings_info:rings.map(p=>({centre:p.centre,radius:p.radius,deg:p.end_deg-p.start_deg,piece_id:p.piece_id})),
      crosses,primitives,...(result.objects?{objects:result.objects}:{}),...(result.launch?{launch:result.launch}:{}),
      checks:{closed_error_mm:gap*1000,largest_join_error_mm:gap*1000,largest_tangent_join_error_deg:kink},
      editor:{version:1,pieces:pieces.map(p=>makePiece(p.type,p)),...(launch?{launch:{...launch}}:{})}
    };
  }

  // Keep independent fixture poses in world coordinates; fixtures on a selected
  // road already travel in its local coordinate system.
  function selectionBundle(pieces,selection) {
    const roads=[],fixtures=[];
    for(const p of pieces){
      const chosen=selection.filter(item=>item.pieceId===p.id);
      if(chosen.some(item=>!item.featureId)){roads.push(p);continue;}
      for(const f of p.features||[]){
        if(chosen.some(item=>item.featureId===f.id)){
          const {x,y,heading}=featurePose(p,f);
          fixtures.push({pieceId:p.id,feature:f,x,y,heading});
        }
      }
    }
    return {roads,fixtures};
  }

  function withoutSelection(pieces,selection) {
    return pieces.flatMap(p=>{
      const chosen=selection.filter(item=>item.pieceId===p.id);
      if(!chosen.length)return [p];
      if(chosen.some(item=>!item.featureId))return [];
      return [{...p,features:(p.features||[]).filter(f=>!chosen.some(item=>item.featureId===f.id))}];
    });
  }

  // Passing an ID allocator makes independent copies. Otherwise replace the
  // originals in document order, including the piece used as the starting line.
  function translateBundle(pieces,bundle,dx,dy,allocateId) {
    const {roads,fixtures}=bundle;
    if(!Array.isArray(roads)||!Array.isArray(fixtures)||!finite(dx)||!finite(dy))throw Error('组合元件数据无效。');
    if(allocateId&&pieces.length+roads.length>MAX_PIECES)throw Error(`最多可放 ${MAX_PIECES} 个道路元件。`);
    const sourceItems=[...roads.map(p=>({pieceId:p.id})),...fixtures.map(f=>({pieceId:f.pieceId,featureId:f.feature.id}))];
    let base=allocateId?pieces:withoutSelection(pieces,sourceItems);
    const selectedFixtures=[];
    const layout=fixtures.length?featureLayout(base):null;
    for(const item of fixtures){
      if(!finite(item.x)||!finite(item.y))throw Error('设施位置无效。');
      const {id,part,along,...settings}=readFeature(item.feature);
      const point={x:item.x+dx,y:item.y+dy};
      const {piece:host,feature}=locateFeature(base,layout,settings.kind,point,settings);
      const actual=featurePose(host,feature);
      if(selectedFixtures.length&&dist(actual,point)>JOIN_M)throw Error('目标路段无法保持这些设施的相对位置。');
      if(!selectedFixtures.length){dx=actual.x-item.x;dy=actual.y-item.y;}
      if(!allocateId&&!(host.features||[]).some(f=>f.id===id))feature.id=id;
      base=base.map(p=>p===host?{...p,features:[...(p.features||[]),feature]}:p);
      selectedFixtures.push({pieceId:host.id,featureId:feature.id});
    }
    const moved=roads.map(p=>makePiece(p.type,{...p,id:allocateId?allocateId():p.id,x:p.x+dx,y:p.y+dy}));
    let result;
    if(allocateId)result=[...base,...moved];
    else {
      const byId=new Map([...base,...moved].map(p=>[p.id,p]));
      result=pieces.map(p=>byId.get(p.id));
    }
    const problem=featureProblems(result)[0];
    if(problem)throw Error(problem);
    return {pieces:result,selection:[...moved.map(p=>({pieceId:p.id})),...selectedFixtures]};
  }

  function transformBundle(pieces,{roads,fixtures},{pivot={x:0,y:0},angle,dx,dy,target}) {
    const c=Math.cos(angle*RAD),s=Math.sin(angle*RAD);
    function turn(p) {
      const x=p.x-pivot.x,y=p.y-pivot.y;
      return {x:pivot.x+dx+x*c-y*s,y:pivot.y+dy+x*s+y*c,heading:norm(p.heading+angle)};
    }
    const roadIds=new Set(roads.map(p=>p.id));
    const loose=fixtures.map(f=>({pieceId:f.pieceId,featureId:f.feature.id}));
    let result=withoutSelection(pieces,loose).map(p=>{
      if (!roadIds.has(p.id)) return p;
      const pose=turn(p);
      if (target && p.id===pivot.pieceId) pose.shapeAnchor=pivot.key;
      return makePiece(p.type,{...p,...pose});
    });
    const selection=roads.map(p=>({pieceId:p.id}));
    const layout=fixtures.length?featureLayout(result):null;
    for (const item of fixtures) {
      const pose=turn(item),{id,part,along,...settings}=readFeature(item.feature);
      const {piece:host,feature}=locateFeature(result,layout,settings.kind,pose,settings,pose.heading);
      if (!host.features?.some(f=>f.id===id)) feature.id=id;
      result=result.map(p=>p===host?{...host,features:[...(host.features||[]),feature]}:p);
      selection.push({pieceId:host.id,featureId:feature.id});
    }
    const problem=featureProblems(result)[0];
    if (problem) throw Error(problem);
    return {pieces:result,selection};
  }

  function rotateBundle(pieces,bundle,angle) {
    const anchors=[...bundle.roads,...bundle.fixtures];
    if (!anchors.length || !finite(angle)) throw Error('缺少可旋转的元件或有效角度。');
    const x=anchors.reduce((sum,p)=>sum+p.x,0)/anchors.length;
    const y=anchors.reduce((sum,p)=>sum+p.y,0)/anchors.length;
    return transformBundle(pieces,bundle,{pivot:{x,y},angle,dx:0,dy:0});
  }

  // A closed route can be laid out from a moving end. No final closing chord.
  function example(which='club') {
    const list=[];
    function add(type,opts={}) {
      let p=makePiece(type,{...opts,id:`p${list.length+1}`});
      if (list.length) p=connect(p,'in',ports(list[list.length-1]).find(q=>q.key==='out'));
      list.push(p);
    }
    if (which==='oval') {
      add('straight',{length:3});add('curve-left',{angle:180,radius:.9});
      add('straight',{length:3});add('curve-left',{angle:180,radius:.9});
    } else if (which==='cross') {
      const r=1.05, cross=makePiece('cross',{id:'p1',length:2*r,x:-r});
      const at=k=>ports(cross).find(p=>p.key===k);
      list.push(cross,
        connect(makePiece('curve-left',{id:'p2',radius:r,angle:270}),'in',at('out')),
        connect(makePiece('curve-right',{id:'p3',radius:r,angle:270}),'in',at('side-in')));
    } else {
      // A long start, single outside roundabout and inset at the top right.
      const L=n=>add('straight',{length:n}), left=()=>add('curve-left'), right=()=>add('curve-right');
      add('straight',{x:.8,length:2.4});add('ring-right',{length:1.4,radius:.72});L(2);
      left();L(1.4);left();L(1.4);right();L(.45);left();L(2.8);left();L(3.45);left();
    }
    return list;
  }

  return {ROAD_WIDTH,MAX_PIECES,MAX_LENGTH,JOIN_M,JOIN_DEG,catalog,makePiece,sample,lengthOf,tangent,geometry,ports,
    connect,flipCurve,snap,snapToPorts,alignAxes,alignHorizontal,stretchStraight,reshapeCurve,fitCurveToStraight,analyze,bounds,exportTrack,example,
    selectionBundle,withoutSelection,translateBundle,rotateBundle,fitBundleDrag,transformBundle,normalizeLaunch,
    featureDefaults,readFeature,placeFeature,featurePose,featureProblems,rampLength,ZEBRA,zebraHasApproach};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TrackPieces;
