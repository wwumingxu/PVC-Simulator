// A recording is made from the packets used to draw the live simulation. Reading
// it never steps physics, looks up the road or calls a vision controller.
const EPS=1e-7, PERIOD=.020, FORMAT=1;
const finite=Number.isFinite;
const copy=value=>value==null?value:structuredClone(value);
const last=a=>a[a.length-1];
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
const second=row=>row.t;
const first=row=>row[0];
function through(rows,t,key=first){
  let a=0,b=rows.length;
  while(a<b){const m=(a+b)>>>1;if(key(rows[m])<=t+EPS)a=m+1;else b=m;}
  return a-1;
}
function uniqueLatest(rows,value,cache,key){
  const text=JSON.stringify(value);
  if(rows.length && cache[key]===text)return rows.length-1;
  rows.push(copy(value));cache[key]=text;return rows.length-1;
}

// Hundreds of individual JS [x,y] objects per IPM frame are much larger than
// the measurements themselves. Integer pixels fit in two bytes. Fractional
// measurements from imported controllers are kept without rounding.
function packPoints(points){
  if(!Array.isArray(points))return copy(points);
  let text='';
  for(const p of points){
    if(!Array.isArray(p)||p.length!==2||!p.every(v=>Number.isInteger(v)&&v>=0&&v<=255))return copy(points);
    text+=String.fromCharCode(p[0],p[1]);
  }
  return text;
}
function unpackPoints(value){
  if(typeof value!=='string')return copy(value);
  const a=Array(value.length/2);
  for(let i=0;i<a.length;i++)a[i]=[value.charCodeAt(2*i),value.charCodeAt(2*i+1)];
  return a;
}
function mapDebug(src,points){
  if(!src)return null;
  const result={};
  for(const [k,v] of Object.entries(src)){
    if(['left','middle','right'].includes(k))result[k]=points(v);
    else result[k]=copy(v);
  }
  return result;
}
function packImage(s){
  let bits=s.camera_bits,rows=null;
  const w=s.camera_width??80,h=s.camera_height??60;
  if(bits==null && Array.isArray(s.camera)){
    // The current simulator's actual intensities are 24 and 240. Don't
    // threshold arbitrary grayscale input from future sensors or old exports.
    const bytes=new Uint8Array(Math.ceil(w*h/8));
    let i=0,exact=s.camera.length===h;
    for(const row of s.camera){
      if(!exact||!Array.isArray(row)||row.length!==w){exact=false;break;}
      for(const v of row){
        if(v!==24&&v!==240){exact=false;break;}
        if(v===240)bytes[i>>3]|=128>>(i&7);
        i++;
      }
    }
    if(exact)bits=btoa(Array.from(bytes,n=>String.fromCharCode(n)).join(''));
    else rows=copy(s.camera);
  }
  return {camera_bits:bits??null,...(rows?{camera:rows}:{}),camera_width:w,camera_height:h,
    camera_exposure_t:s.camera_exposure_t??null,...(s.camera_lens?{camera_lens:[...s.camera_lens]}:{}),
    vision_debug:mapDebug(s.vision_debug,packPoints)};
}
const imageKeys=new Set(['camera','camera_bits','camera_width','camera_height','camera_exposure_t','camera_lens','vision_debug']);
function hasImage(s){return Object.hasOwn(s,'camera_bits')||Object.hasOwn(s,'camera');}
// Each time row stores scalars plus indices into (usually constant) settings,
// event and controller records. Large map geometry is stored once per run.
function dataFor(meta){
  return {meta:copy(meta),frames:[],images:[],poses:[],samples:[],trail:[],configs:[],controllers:[],events:[],transitions:[]};
}
function poseFromState(s){
  if(![s?.t,s?.x,s?.y].every(finite))return null;
  return [s.t,s.x,s.y,s.yaw_deg??0,s.steer_deg??0,s.terrain_visual_height??0,s.terrain_visual_pitch_deg??0];
}
function addPose(rows,input){
  if(!input||![input[0],input[1],input[2]].every(finite))return;
  const prev=last(rows);
  if(prev && input[0]<prev[0]-EPS)return;
  const p=Array.from({length:7},(_,i)=>finite(input[i])?input[i]:prev?.[i]??0);
  if(prev && Math.abs(prev[0]-p[0])<=EPS)rows[rows.length-1]=p;
  else rows.push(p);
}
function samplePose(rows,t){
  const i=through(rows,t),a=rows[i],b=rows[i+1];
  if(!a)return null;
  // Hold across a genuinely missing packet; never draw a fictitious shortcut
  // between unobserved ends of a bend. A normal pose arrives every 20 ms.
  const f=b && (b[0]-a[0]<=PERIOD+EPS)?clamp((t-a[0])/(b[0]-a[0]),0,1):0;
  const p=i=>f?a[i]+f*(b[i]-a[i]):a[i];
  const angle=f?b[3]-a[3]:0;
  return {t,x:p(1),y:p(2),yaw_deg:a[3]+f*(angle-360*Math.floor((angle+180)/360)),
    steer_deg:p(4),terrain_visual_height:p(5),terrain_visual_pitch_deg:p(6)};
}
function addTrace(d,s,poses){
  const src=s.trace_delta??s.trace;
  if(Array.isArray(src)){
    const start=s.trace_start??(s.trace_end??src.length)-src.length;
    if(start<=d.trail.length)for(let i=Math.max(0,d.trail.length-start);i<src.length;i++){
      const p=src[i];if(!p||!finite(p[0])||!finite(p[1]))break;d.trail.push([p[0],p[1]]);
    }
  }else for(const p of poses??[]){
    if(Math.abs(p[0]-(d.trail.length+1)*PERIOD)<=EPS)d.trail.push([p[1],p[2]]);
  }
}

class LapReplay {
  constructor(meta,initial,saved){
    this._d=saved??dataFor({...meta,id:meta.id??globalThis.crypto?.randomUUID?.()??String(Date.now()),startedAt:meta.startedAt??new Date().toISOString()});
    this._keys={};this._lastTransition='';this._decoded=null;this._decodedIndex=-2;
    if(initial)this.append(initial);
  }
  get id(){return this._d.meta.id;}
  get meta(){return this._d.meta;}
  get duration(){return last(this._d.frames)?.[0]??0;}
  get frameCount(){return this._d.images.length;}
  get trail(){return this._d.trail;}
  get samples(){return this._d.samples;}
  append(s,poses=[],images=[],samples=[]){
    const d=this._d;
    if(!s||!finite(s.t)||(d.frames.length&&s.t<=this.duration+EPS))return;
    const cfg=s.config??last(d.configs)??d.meta.config??{}, ctl=s.user_controller===undefined?
      (last(d.controllers)??d.meta.user_controller??null):s.user_controller;
    const ci=uniqueLatest(d.configs,cfg,this._keys,'cfg'),ui=uniqueLatest(d.controllers,ctl,this._keys,'ctl');
    const start=this.duration;
    for(const row of samples??[])if(finite(row?.t)&&row.t<=s.t+EPS&&(!d.samples.length||row.t>last(d.samples).t+EPS)){
      const sample={t:row.t};
      for(const k of ['speed','steer_deg','adc_l','adc_r'])if(finite(row[k]))sample[k]=row[k];
      d.samples.push(sample);
    }
    addTrace(d,s,poses);
    // Merge the two sorted clocks. More detailed display snapshots supply
    // terrain and heading at their exact instant, including the final tick.
    let pi=0,endpoint=s;
    const placeBefore=t=>{
      while(pi<(poses?.length??0)&&poses[pi][0]<=t+EPS){
        if(poses[pi][0]>start+EPS)addPose(d.poses,poses[pi]);pi++;
      }
    };
    for(const img of images??[]){
      if(!finite(img?.t)||img.t<=start+EPS||img.t>s.t+EPS)continue;
      if(Math.abs(img.t-s.t)<=EPS){endpoint={...img,...s};continue;}
      placeBefore(img.t);addPose(d.poses,poseFromState(img));this._frame(img,ci,ui);
    }
    placeBefore(s.t);addPose(d.poses,poseFromState(endpoint));this._frame(endpoint,ci,ui);
  }
  _frame(s,ci,ui){
    const d=this._d,prior=last(d.frames);
    let ii=prior?.[4]??-1;
    if(hasImage(s)){
      const prev=ii<0?null:d.images[ii][1];
      // The backend explicitly identifies the analyzed exposure. A packet
      // endpoint may repeat that same image; store its bytes and paths once.
      const same=prev && finite(s.camera_exposure_t)&&s.camera_exposure_t===prev.camera_exposure_t &&
        s.camera_bits!=null && s.camera_bits===prev.camera_bits &&
        (s.camera_width??80)===prev.camera_width && (s.camera_height??60)===prev.camera_height &&
        (s.camera_lens?s.camera_lens.every((v,i)=>v===prev.camera_lens?.[i]):!prev.camera_lens) &&
        Boolean(s.vision_debug)===Boolean(prev.vision_debug);
      if(!same){d.images.push([s.t,packImage(s)]);ii=d.images.length-1;}
      const debug=s.vision_debug;
      if(debug){
        const cfg=d.configs[ci];let label=debug.element??'';
        if(d.meta.preset==='ustb-reference'&&d.meta.user_controller?.preset!=='ustb-reference'&&['reference_2026','photo_whiteway'].includes(cfg.course))
          label=({'相切圆环':'左圆环 · 相切','交叉圆环':'右圆环 · 交叉'})[label]??label;
        const transition=label+(debug.phase?` · 阶段 ${debug.phase}`:'');
        if(transition!==this._lastTransition&&/圆环|八字|十字|坡道|丢线|环岛|进环|出环|内环/.test(label))
          d.transitions.push({t:s.t,event:transition});
        this._lastTransition=transition;
      }
    }
    const e=s.events??(prior?d.events[prior[3]]:[]);
    const ei=uniqueLatest(d.events,e,this._keys,'events');
    const scalars={...prior?.[1]};
    for(const [k,v] of Object.entries(s))if(!imageKeys.has(k)&&k!=='t'&&
      !['events','config','user_controller','trace','trace_delta','trace_start','trace_end'].includes(k) &&
      (v===null||['boolean','number','string'].includes(typeof v)))scalars[k]=v;
    d.frames.push([s.t,scalars,ci,ei,ii,ui]);
  }
  visionEventsThrough(t){
    const a=this._d.transitions,i=through(a,t,second);
    return a.slice(Math.max(0,i-23),i+1).reverse().map(e=>({...e}));
  }
  at(time){
    const d=this._d;if(!d.frames.length)return null;
    const t=clamp(finite(time)?time:0,d.frames[0][0],this.duration);
    const [when,values,ci,ei,ii,ui]=d.frames[through(d.frames,t)];
    if(ii!==this._decodedIndex){
      if(ii<0)this._decoded={t:when,camera_bits:null,camera_width:80,camera_height:60,vision_debug:null};
      else {const [t,p]=d.images[ii];this._decoded={...p,t,vision_debug:mapDebug(p.vision_debug,unpackPoints)};}
      this._decodedIndex=ii;
    }
    const image=this._decoded,pose=samplePose(d.poses,t);
    const sample=d.samples[through(d.samples,t,second)];
    const state={...values,...(sample&&sample.t>=when-EPS?sample:{}),...image,...pose,t,
      config:d.configs[ci],user_controller:d.controllers[ui],events:d.events[ei].filter(e=>e.t<=t+EPS),
      trace_end:Math.min(d.trail.length,Math.floor(t/PERIOD+EPS))};
    return {t,pose,image,state};
  }
}

export function createLapReplay(meta={},initialState){return new LapReplay(meta,initialState);}

// Nothing is compressed or serialized in the live render or scrub loop.
// On save, serialize roughly one simulation second at a time, yielding while
// the browser compresses it. On load, unpack only the selected run once.
const lists=['frames','images','poses','samples','trail'];
async function encode(tape){
  const d=tape._d,{meta,configs,events,controllers,transitions}=d;
  const codec=typeof CompressionStream==='function'&&typeof DecompressionStream==='function'?'gzip':'json';
  const chunks=[],idx=Object.fromEntries(lists.map(k=>[k,0]));
  const n=Math.max(1,Math.ceil(tape.duration));
  for(let sec=1;sec<=n;sec++){
    const group={};
    for(const k of lists){
      const a=d[k],start=idx[k];
      // Trail[0] is the position at 20 ms. The other lists carry timestamps.
      const end=sec===n?a.length:k==='trail'?Math.min(a.length,sec*50):through(a,sec,k==='samples'?second:first)+1;
      group[k]=a.slice(start,end);idx[k]=end;
    }
    const raw=new Blob([JSON.stringify(group)]);
    chunks.push(codec==='json'?raw:await new Response(raw.stream().pipeThrough(new CompressionStream('gzip'))).blob());
  }
  return {id:tape.id,format:FORMAT,codec,head:{meta,configs,events,controllers,transitions},chunks};
}
async function decode(record){
  if(record?.format!==FORMAT || !Array.isArray(record.chunks))throw Error('录像格式不受支持');
  const d={...record.head,...Object.fromEntries(lists.map(k=>[k,[]]))};
  if(record.codec!=='gzip'&&record.codec!=='json')throw Error('录像压缩格式不受支持');
  for(const chunk of record.chunks){
    const text=record.codec==='gzip'?await new Response(chunk.stream().pipeThrough(new DecompressionStream('gzip'))).text():await chunk.text();
    const g=JSON.parse(text);
    for(const k of lists)for(const item of g[k])d[k].push(item);
  }
  return new LapReplay(d.meta,null,d);
}

const done=tx=>new Promise((resolve,reject)=>{
  tx.oncomplete=()=>resolve();tx.onabort=tx.onerror=()=>reject(tx.error??Error('录像事务中断'));
});
async function dbRead(db,store,id){
  const tx=db.transaction(store,'readonly'),completed=done(tx),table=tx.objectStore(store);
  const request=id===undefined?table.getAll():table.get(id);
  await completed;return request.result;
}
const dbName='gatecar-lap-replay-v1', summaryTable='summaries', dataTable='recordings';
export const REPLAY_LIMIT=20;
function saveTime(row){
  for(const t of [row.endedAt,row.startedAt]){
    const ms=typeof t==='number'?t:Date.parse(t);
    if(finite(ms))return ms;
  }
  return -Infinity;
}
function newestFirst(a,b){
  const x=saveTime(a),y=saveTime(b);
  if(x!==y)return x>y?-1:1;
  // Exact ID ordering stays deterministic across locales, tabs and upgrades.
  return a.id===b.id?0:a.id>b.id?-1:1;
}
function retention(rows,mode){
  const local=rows.filter(row=>row.mode===mode),ordinary=local.filter(row=>!row.favorite);
  const favorites=local.length-ordinary.length,slots=Math.max(0,REPLAY_LIMIT-favorites);
  const removedIds=ordinary.sort(newestFirst).slice(slots).map(row=>row.id);
  return {removedIds,before:local.length,kept:local.length-removedIds.length,favorites,limit:REPLAY_LIMIT};
}
function deleteRecord(tx,id){
  tx.objectStore(summaryTable).delete(id);tx.objectStore(dataTable).delete(id);
}
// Keep all reads, decisions and dependent writes in the same active native
// transaction. Other tabs touching the summary table must wait for the commit.
// In particular never await compression, application callbacks, or another tx
// between reading the favorites and issuing the corresponding deletes.
async function change(db,stores,lookup,apply){
  const tx=db.transaction(stores,'readwrite'),completed=done(tx);
  let result,failure;
  try{
    const req=lookup(tx.objectStore(summaryTable));
    req.onsuccess=()=>{
      try{result=apply(tx,req.result);}
      catch(e){failure=e;tx.abort();}
    };
  }catch(e){failure=e;tx.abort();}
  try{await completed;}catch(e){throw failure||e;}
  return result;
}
async function writeRecording(db,record,summary,favorite){
  return change(db,[summaryTable,dataTable],s=>s.getAll(),(tx,rows)=>{
    const previous=rows.find(r=>r.id===summary.id);
    const row={...summary,favorite:favorite??!!previous?.favorite,persistent:true};
    delete row.retentionBlocked;
    const plan=retention([...rows.filter(r=>r.id!==row.id),row],row.mode);
    const removedIds=plan.removedIds.filter(id=>id!==row.id||previous);
    for(const id of removedIds)deleteRecord(tx,id);
    const retained=!plan.removedIds.includes(row.id);
    if(retained){
      tx.objectStore(summaryTable).put(row);
      tx.objectStore(dataTable).put(record);
    }
    // If all slots are reserved, no write of a soon-to-be-deleted blob is
    // needed. Keep it in the page; the user can still favorite this exact run.
    return {summary:retained?row:{...row,persistent:false,retentionBlocked:true},removedIds};
  });
}
async function workspaceRequest(payload){
  const response=await fetch('/api/workspace/replays',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  if(!response.ok){const msg=await response.json().catch(()=>null);throw Error(msg?.error||`回放服务不可用 (${response.status})`);}
  return response.json();
}
async function wireRecord(record){
  const chunks=[];
  if(record.chunks.reduce((n,b)=>n+b.size,0)>52*1024*1024)throw Error('录像超过 52 MiB');
  for(const blob of record.chunks){
    const bytes=new Uint8Array(await blob.arrayBuffer()),parts=[];
    for(let i=0;i<bytes.length;i+=16384)parts.push(String.fromCharCode(...bytes.subarray(i,i+16384)));
    chunks.push(btoa(parts.join('')));
  }
  return {...record,chunks};
}
function unpackWire(r){
  if(!r)return null;
  return {...r,chunks:r.chunks.map(s=>new Blob([Uint8Array.from(atob(s),c=>c.charCodeAt(0))]))};
}
function sameRecord(a,b){
  return a?.id===b?.id && a?.format===b?.format && a?.codec===b?.codec &&
    JSON.stringify(a?.head)===JSON.stringify(b?.head) && Array.isArray(a?.chunks) && Array.isArray(b?.chunks) &&
    a.chunks.length===b.chunks.length && a.chunks.every((s,i)=>s===b.chunks[i]);
}
function coversSummary(saved,old){
  return saved && !!saved.favorite===!!old.favorite && Object.keys(old).every(k=>['persistent','bytes','favorite'].includes(k) ||
    JSON.stringify(saved[k])===JSON.stringify(old[k]));
}
function releaseVerified(db,row,wire,expires){
  // Recompare the source while both stores are write-locked. A tab changing
  // a star or replacing same-sized chunks during the upload must keep its copy.
  return new Promise((resolve,reject)=>{
    const tx=db.transaction([summaryTable,dataTable],'readwrite'),a=tx.objectStore(summaryTable),b=tx.objectStore(dataTable);
    const s=a.get(row.id),data=b.get(row.id);let released=false;
    tx.oncomplete=()=>resolve(released);tx.onerror=tx.onabort=()=>reject(tx.error||Error('旧回放库正忙'));
    data.onsuccess=()=>{
      if(!s.result||!data.result||JSON.stringify(s.result)!==JSON.stringify(row))return;
      let finished=false,match=false;
      // Even reading a Blob is asynchronous. Keep this single-record transaction
      // open until byte comparison finishes, and issue deletes from an IDB callback.
      wireRecord(data.result).then(current=>{match=sameRecord(current,wire);}).catch(()=>{}).finally(()=>{finished=true;});
      function keep(){
        a.count(row.id).onsuccess=()=>{
          if(!finished){keep();return;}
          // A suspended tab must revalidate on its next visit instead of
          // deleting after the remote copy's transfer protection expires.
          if(match&&Date.now()<expires-10000){a.delete(row.id);b.delete(row.id);released=true;}
        };
      }
      keep();
    };
  });
}
async function migrateLegacy(idb,rpc){
  // Listing first avoids even creating an empty browser database on a clean profile.
  if(!idb?.databases||!(await idb.databases()).some(d=>d.name===dbName))return;
  const db=await new Promise((resolve,reject)=>{
    const q=idb.open(dbName);
    q.onupgradeneeded=()=>q.transaction.abort(); // Database was deleted since inspection.
    q.onblocked=()=>reject(Error('请关闭使用旧回放库的其他标签页后重试'));
    q.onerror=()=>reject(q.error);q.onsuccess=()=>resolve(q.result);
  });
  try{
    const rows=await dbRead(db,summaryTable);
    let missed=0, released=0, issue='';
    for(let i=0;i<rows.length;i+=200){
      const group=rows.slice(i,i+200),known=new Set(await rpc({op:'known',ids:group.map(r=>r.id)}));
      for(const row of group){
        let confirmed;
        try{
          if(known.has(row.id))confirmed=await rpc({op:'verify',id:row.id,transfer:true});
          // Previously removed on D: don't resurrect it and don't erase a sole old copy.
          if(known.has(row.id)&&(!confirmed||!coversSummary(confirmed.summary,row)))continue;
          const body=await dbRead(db,dataTable,row.id);
          if(!body)throw Error('缺少历史录像画面');
          const wire=await wireRecord(body);
          if(!known.has(row.id))await rpc({op:'import',summary:row,record:wire});
          confirmed??=await rpc({op:'verify',id:row.id,transfer:true});
          if(!confirmed||!coversSummary(confirmed.summary,row)||!sameRecord(wire,confirmed.record))continue;
          if(confirmed.token&&Date.now()<confirmed.expires-10000&&await releaseVerified(db,row,wire,confirmed.expires))
            released++; // Never delete the whole database or other site data.
        }catch(e){missed++;issue=String(e?.message||e);}
        finally{if(confirmed?.token)try{await rpc({op:'finish-transfer',token:confirmed.token});}catch{/* Protected backup expires on disk. */}}
      }
    }
    if(missed)throw Error(`${missed} 份未迁移：${issue}`);
    if(rows.length)return {released,remaining:(await dbRead(db,summaryTable)).length};
  }finally{db.close();}
}
class ReplayArchive {
  constructor(options){
    this.onError=options.onError;this.storageStatus='opening';this.storageError='';this.fallback=null;
    this._queue=Promise.resolve();
    // Only a deliberately injected test database uses the old write path.
    // An offline page or temporarily unreachable server keeps the latest tape in memory.
    const testDB=Object.hasOwn(options,'indexedDB');
    this.disk=options.workspaceRequest??(!testDB&&/^https?:$/.test(globalThis.location?.protocol??'')?workspaceRequest:null);
    if(this.disk){
      this.ready=Promise.resolve().then(async()=>{
        await this.disk({op:'list'});this.storageStatus='persistent';
        try{
          const transfer=await migrateLegacy(options.legacyDB??globalThis.indexedDB,this.disk);
          if(transfer)options.onMigration?.(transfer);
        }
        catch(e){this.onError?.(`旧回放仍保留在原浏览器中，迁移未完成：${e?.message||e}`);}
      }).catch(e=>{this.storageStatus='memory';this._warn(e);});
      return;
    }
    this.ready=new Promise((resolve,reject)=>{
      const idb=testDB?options.indexedDB:null;
      if(!idb){reject(Error('浏览器未提供 IndexedDB'));return;}
      const req=idb.open(dbName,1);
      req.onupgradeneeded=()=>{
        req.result.createObjectStore(summaryTable,{keyPath:'id'});
        req.result.createObjectStore(dataTable,{keyPath:'id'});
      };
      req.onblocked=()=>reject(Error('其他页面阻止了录像库打开'));
      req.onerror=()=>reject(req.error);
      req.onsuccess=()=>{
        if(this.storageStatus!=='opening'){req.result.close();return;}
        this.db=req.result;this.storageStatus='persistent';
        this.db.onversionchange=()=>{this.db.close();this.db=null;this.storageStatus='memory';this._warn('录像库已变更，请刷新页面');};
        resolve();
      };
    }).catch(e=>{this.storageStatus='memory';this._warn(e);});
  }
  _warn(e){
    const message=`回放未能写入或读取备赛目录（${e?.message||e}）；未保存的录像仅在本页保留最近一份。`;
    if(message!==this.storageError){this.storageError=message;this.onError?.(message);}
  }
  _enqueue(action){
    const job=this._queue.then(action);
    this._queue=job.catch(()=>{});return job;
  }
  save(tape,extra={}){
    if(!(tape instanceof LapReplay)||!tape._d.frames.length)return Promise.reject(Error('没有可保存的发车过程'));
    // Snapshot the list boundaries now; storing a run never accidentally
    // collects a subsequent packet arriving while compression is in progress.
    const d={...tape._d};
    for(const k of [...lists,'configs','controllers','events','transitions'])d[k]=d[k].slice();
    const stable=new LapReplay(d.meta,null,d);
    const attributes={...extra,endedAt:extra.endedAt??new Date().toISOString()};
    return this._enqueue(()=>this._save(stable,attributes));
  }
  async _save(tape,extra){
    const m=tape.meta,endedAt=extra.endedAt??new Date().toISOString(),lastFrame=last(tape._d.frames)[1];
    const summary={id:tape.id,mode:m.mode??m.config?.mode,course:m.config?.course??(typeof m.course==='string'?m.course:null),
      courseName:extra.courseName??m.courseName??'',preset:extra.preset??m.preset??null,
      label:extra.label??m.label??'',startedAt:m.startedAt,endedAt,status:extra.status??lastFrame.status??'interrupted',
      targetMps:extra.targetMps??m.targetMps??null,duration:tape.duration,frameCount:tape.frameCount,
      favorite:extra.favorite===true,persistent:true};
    await this.ready;
    let record;
    if(this.disk||this.db)try{
      record=await encode(tape);
      summary.bytes=record.chunks.reduce((n,b)=>n+b.size,0);
      const saved=this.disk?await this.disk({op:'save',record:await wireRecord(record),summary,favorite:extra.favorite})
        :await writeRecording(this.db,record,summary,extra.favorite);
      if(!saved.summary.persistent)this.fallback={summary:saved.summary,tape,record};
      else if(this.fallback?.summary.id===summary.id)this.fallback=null;
      this.storageError='';return {...saved.summary,removedIds:saved.removedIds};
    }catch(e){this._warn(e);}
    summary.persistent=false;this.fallback={summary,tape,record};return {...summary,removedIds:[]};
  }
  async list({mode}={}){
    await this.ready;await this._queue;
    let rows=[];
    if(this.disk||this.db)try{rows=this.disk?await this.disk({op:'list',mode}):await dbRead(this.db,summaryTable);}catch(e){this._warn(e);}
    if(this.fallback)rows=[this.fallback.summary,...rows.filter(r=>r.id!==this.fallback.summary.id)];
    return rows.filter(r=>!mode||r.mode===mode).map(row=>({...row,favorite:!!row.favorite})).sort(newestFirst);
  }
  async load(id){
    await this.ready;await this._queue;
    if(this.fallback?.summary.id===id)return this.fallback.tape;
    if((!this.db&&!this.disk)||!id)return null;
    try{
      const r=this.disk?unpackWire(await this.disk({op:'load',id})):await dbRead(this.db,dataTable,id);return r?await decode(r):null;
    }catch(e){this._warn(e);throw Error(`无法读取这份录像：${e?.message||e}`);}
  }
  setFavorite(id,favorite){
    if(typeof favorite!=='boolean')return Promise.reject(Error('需要指定是否收藏'));
    return this._enqueue(async()=>{
      await this.ready;
      if(!id)return null;
      const local=this.fallback?.summary.id===id?this.fallback:null;
      if(local)local.summary={...local.summary,favorite};
      if(!this.db&&!this.disk)return local?{...local.summary,removedIds:[]}:null;
      try{
        // Only the summary is touched for a durable recording. Do not read
        // its potentially large blob. Unpinning may evict ordinary recordings;
        // in that case the two rows of each victim disappear together.
        const row=this.disk?await this.disk({op:'favorite',id,favorite}):await change(this.db,favorite?[summaryTable]:[summaryTable,dataTable],
          s=>favorite?s.get(id):s.getAll(),(tx,found)=>{
          const old=favorite?found:found.find(r=>r.id===id);
          if(!old)return null;
          const updated={...old,favorite};
          const removedIds=favorite?[]:retention(found.map(r=>r.id===id?updated:r),updated.mode).removedIds;
          for(const victim of removedIds)deleteRecord(tx,victim);
          if(!removedIds.includes(id)&&old.favorite!==favorite)tx.objectStore(summaryTable).put(updated);
          return {...updated,persistent:!removedIds.includes(id),removedIds};
        });
        if(row){
          if(local)this.fallback=null;
          return row;
        }
        if(!local||!favorite)return local?{...local.summary,removedIds:[]}:null;
        // There is no stored copy. Reuse the already-encoded page-only tape,
        // then apply the normal retention transaction with this one pinned.
        const rec=local.record??=await encode(local.tape);
        const summary={...local.summary,bytes:rec.chunks.reduce((n,b)=>n+b.size,0)};
        const saved=this.disk?await this.disk({op:'save',record:await wireRecord(rec),summary,favorite:true}):await writeRecording(this.db,rec,summary,true);
        this.fallback=null;this.storageError='';return {...saved.summary,removedIds:saved.removedIds};
      }catch(e){
        this._warn(e);
        if(local)return {...local.summary,removedIds:[]};
        throw e;
      }
    });
  }
  prune({mode}={}){
    if(typeof mode!=='string'||!mode.trim())return Promise.reject(Error('清理录像时必须指定当前模式'));
    return this._enqueue(async()=>{
      await this.ready;
      if(this.disk)return this.disk({op:'prune',mode});
      if(!this.db)return retention([],mode); // a page-only tape is not stored data
      return change(this.db,[summaryTable,dataTable],s=>s.getAll(),(tx,rows)=>{
        const plan=retention(rows,mode);
        for(const id of plan.removedIds)deleteRecord(tx,id);
        return plan;
      });
    });
  }
  remove(id){
    return this._enqueue(async()=>{
      await this.ready;
      if(!id)return;
      if(this.disk)await this.disk({op:'remove',id});
      else if(this.db){
        const tx=this.db.transaction([summaryTable,dataTable],'readwrite'),completed=done(tx);
        deleteRecord(tx,id);await completed;
      }
      if(this.fallback?.summary.id===id)this.fallback=null;
    });
  }
}
export function createReplayArchive(options={}){return new ReplayArchive(options);}
