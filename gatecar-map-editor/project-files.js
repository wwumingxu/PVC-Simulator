/* The integrated editor writes through the local service. No browser storage fallback. */
(() => {
  'use strict';
  const online=/^https?:$/.test(location.protocol)&&['localhost','127.0.0.1','[::1]'].includes(location.hostname);
  const legacyKey='gatecar.workshop.v1';
  async function request(part, payload, keepalive=false){
    if(!online)throw Error('要使用项目目录，请双击「启动视觉仿真.cmd」，再从首页进入「地图编辑器」。');
    const body=JSON.stringify(payload);
    const r=await fetch('/api/workspace/'+part,{method:'POST',headers:{'Content-Type':'application/json'},body,
      keepalive:keepalive&&new Blob([body]).size<55_000,cache:'no-store',signal:AbortSignal.timeout(8000)});
    const result=await r.json().catch(()=>null);
    if(!r.ok||!result)throw Error(result?.error||'未连上项目存储。请重新打开地图编辑器启动器。');
    return result;
  }
  function create({normalize,status,warn}){
    let revision=null,branch='',pending=null,active=null,lastError='';
    const tab=crypto.randomUUID();
    function failure(e){status('未保存到项目',e.message);if(lastError!==e.message){lastError=e.message;warn(e.message);}}
    async function open(){
      let old=null,raw=null;
      try{raw=localStorage.getItem(legacyKey);if(raw)old=normalize(JSON.parse(raw));}
      catch{warn('未能读取原浏览器草稿，保留了原件。');}
      if(!online){status(old?'旧草稿 · 离线编辑':'离线 · 仅本页');return old;}
      try{
        const r=await request('draft',{op:'open',legacy:old});
        const saved=r.draft&&normalize(r.draft);
        revision=r.revision;
        if(old&&r.legacySaved&&(JSON.stringify(saved)===JSON.stringify(old)||r.importedPath)){
          try{if(localStorage.getItem(legacyKey)===raw)localStorage.removeItem(legacyKey);}catch{/* Keep source if it cannot be removed. */}
        }
        if(r.importedPath)warn(`项目已有草稿，另一个浏览器版本已保存在：${r.importedPath}`);
        status(saved?'已恢复项目草稿':'示例工程',r.path);return saved;
      }catch(e){failure(e);return old;}
    }
    function pump(){
      if(!pending&&!active)return Promise.resolve();
      if(!active){
        active=(async()=>{
          while(pending){
            const draft=pending;pending=null;
            try{
              const r=await request('draft',{op:'save',draft,revision,branch,tab},true);
              if(r.branch&&!branch)warn(`另一窗口已更新原草稿；本页设计另存在：${r.path}`);
              branch=r.branch;revision=r.revision;lastError='';
              if(!pending)status(branch?'已另存草稿':'已保存到项目',r.path);
            }catch(e){if(!pending)pending=draft;failure(e);throw e;}
          }
        })().finally(()=>{active=null;});
      }
      return active;
    }
    function save(draft){
      if(!online){status('离线 · 尚未另存');return;}
      pending=structuredClone(draft);status('正在保存…');void pump().catch(()=>{});
    }
    async function flush(){do{await pump();}while(pending||active);}
    window.addEventListener('pagehide',()=>{
      // A newer edit may still be queued behind an in-flight write. Its base revision
      // protects the main draft; a conflicting last edit survives in drafts/copies.
      if(pending&&online)void request('draft',{op:'save',draft:pending,revision,branch,tab},true).catch(()=>{});
    });
    return {open,save,flush,online};
  }
  function base64(blob){
    return new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result.split(',')[1]);
      reader.onerror=()=>reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }
  async function output(kind,name,make){
    const png=kind==='track-png';
    if(online){
      const content=await make();
      return request('export',{kind,name,data:png?await base64(content):content});
    }
    if(!window.showSaveFilePicker)throw Error('此离线浏览器不能选择保存目录。请用编辑器启动器打开项目，或使用支持「另存为」的浏览器。');
    const type=png?{description:'赛道 PNG',accept:{'image/png':['.png']}}:{description:'拼装台 JSON',accept:{'application/json':['.json']}};
    const handle=await showSaveFilePicker({suggestedName:name,types:[type]});
    const content=await make();
    const stream=await handle.createWritable();
    try{await stream.write(png?content:JSON.stringify(content,null,2)+'\n');await stream.close();}catch(e){await stream.abort().catch(()=>{});throw e;}
    return {filename:handle.name,path:handle.name};
  }
  window.GateCarFiles={create,output};
})();
