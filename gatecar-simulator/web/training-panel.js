// The simulator supplies sensor runs. Course coordinates are used by the journal
// after a run to grade it, never to generate steering or speed commands.
const $ = id => document.getElementById(id);
const number = (x, digits=2) => Number.isFinite(x) ? x.toFixed(digits) : '—';
const courseNames = {reference_2026:'地图 2', photo_whiteway:'照片复建', photo_weave:'赛道2照片 · 四交叉', closed:'自由闭环', room:'房间地图'};
const sourceNames = {manual:'普通', recommended:'推荐', training:'自动'};
const statuses = {passed:'完赛', incomplete:'路线不完整', collision:'碰撞', off_track:'驶离赛道',
  stopped:'故障停车', timeout:'超时', interrupted:'中断', recording:'进行中 / 上次检查点'};

function resultText(row) {
  if (row.qualified) return '达标完赛';
  if (row.status === 'passed' && row.goal)
    return '回到终点 · 未达标';
  return statuses[row.status] || row.status;
}

export function installTrainingPanel(sim) {
  const lib=window.MapRunJournal;
  let enabled=false, busy=false, cancel=null, needsRestart=false, context=null, newest=0, lastMessage='';
  const readyMessage=()=>enabled?'可以按推荐发车，或自动试跑 3 次比较相机参数。':'请先加载北科大控制器。';
  const status=text=>{lastMessage=text;$('trainProgress').textContent=text;};
  // The automatic-training controls are hidden during manual driving; the export result still belongs beside the button.
  const exportResult=document.createElement('p');
  exportResult.id='runExportResult';exportResult.hidden=true;exportResult.setAttribute('role','status');
  exportResult.style.overflowWrap='anywhere';$('exportRuns').closest('.training-heading').after(exportResult);
  const exported=text=>{exportResult.textContent=text;exportResult.hidden=false;};
  function storageWarning(message) {
    $('runStorageWarning').textContent=message;$('runStorageWarning').hidden=!message;
    if(message){$('trainBatch').disabled=true;if(busy)sim.stopBatch(Error('无法继续保存成绩：'+message));}
  }
  const journal=lib.create({onError:storageWarning,
    onMigrationWarning(message){$('runStorageWarning').textContent=message;$('runStorageWarning').hidden=false;},
    onChange:()=>{ refresh().catch(e=>storageWarning(e.message)); }});
  function buttons() {
    $('trainBest').disabled=!enabled||busy;
    $('trainBatch').disabled=!enabled||busy||journal.storageStatus!=='persistent';
    $('trainStop').hidden=!busy && journal.active?.source!=='recommended';$('trainStop').disabled=!!cancel;
  }
  async function refresh() {
    const ticket=++newest;
    const rows=await journal.list();
    if(ticket!==newest)return;
    $('runHistoryCount').textContent=String(rows.length);
    $('exportRuns').disabled=!rows.length;
    const body=$('runHistoryRows');body.replaceChildren();
    for(const row of rows.slice(0,8)){
      const m=row.metrics||{}, tr=body.insertRow();
      const day=new Date(row.startedAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
      const cells=[`${day} · ${courseNames[row.config.course]||row.config.course} / ${sourceNames[row.source]||'普通'}`,
        [resultText(row), row.reason].filter((s,i)=>s && (!i||s!==resultText(row))).join('：'),
        row.config.course==='reference_2026' && m.gatesTotal ? `${m.gatesHit} / ${m.gatesTotal}` : '—',
        `${number(m.timeS)} s`,`${number(m.meanMps)} / ${number(m.peakMps)}`,
        `${number(row.config.camera_pitch_deg,0)}° / ${number(row.config.camera_hfov_deg,0)}°`];
      for(const text of cells)tr.insertCell().textContent=text;
      const replayCell=tr.insertCell();
      if(sim.hasReplay?.(row.id)){
        const btn=document.createElement('button');btn.type='button';btn.className='text-button';btn.textContent='回放';
        btn.setAttribute('aria-label',`回放 ${day} 的发车`);btn.onclick=()=>sim.openReplay(row.id);replayCell.append(btn);
      }else replayCell.textContent='—';
    }
    if(!rows.length){const c=body.insertRow().insertCell();c.colSpan=7;c.textContent='还没有发车记录。';}
    const best=context
      ?lib.recommend(rows,context,{explore:false}).best
      :rows.find(r=>r.qualified && r.config.course==='reference_2026' && r.targetMps===lib.targetSpeed && r.config.vehicle_mass_kg===.9 && r.config.ground_mu===.5);
    $('trainBestResult').textContent=best
      ?`${context?'当前条件最佳':'最近达标'}：${number(best.metrics.timeS)} s · 均速 ${number(best.metrics.meanMps)} / 峰值 ${number(best.metrics.peakMps)} m/s · 俯角 ${best.config.camera_pitch_deg}°，视场 ${best.config.camera_hfov_deg}°。`
      :'还没有可用的达标记录。首次按推荐发车使用基准相机参数。';
    buttons();
  }
  async function settled() {
    await journal.flush();await refresh();
  }
  function begin(source='manual') {
    if(journal.active)return;
    const ctx=sim.context();
    if(ctx.state?.status==='ready'){
      journal.begin({...ctx,source});
      if(source==='manual'&&!busy)status('正在记录本次普通发车。暂停后可以接着跑，复位会结束本次记录。');
    }
  }
  function observe(s) {
    if(s.status==='ready'){
      if(journal.active){
        journal.stop('复位或切换了测试');
        if(!busy)status('上一轮已结束，未完成的轨迹也已记录。');
      }
      needsRestart=false;
    }else if(journal.active){
      journal.observe(s);
      if(!journal.active&&!busy){
        const row=journal.lastFinished;
        if(row)status(`本次${resultText(row)}：${number(row.metrics.timeS)} s · 均速 ${number(row.metrics.meanMps)} / 峰值 ${number(row.metrics.peakMps)} m/s。${row.reason||''}`);
      }
    }
  }
  async function train(batch) {
    if(!enabled||busy)return;
    busy=true;cancel=null;buttons();sim.lock(true);
    let finished=0, qualified=0, restored=false;
    try {
      await journal.ready;
      if(batch && journal.storageStatus!=='persistent')throw Error('无法持久保存试跑，已停止自动试跑。');
      status('正在准备地图 2 和北科大视觉控制器…');
      // prepare freezes any ordinary run before switching tracks. Its samples
      // are closed by the subsequent successful reset, just like a UI reset.
      context=await sim.prepare();
      const count=batch?3:1;
      while(finished<count && !cancel) {
        await journal.flush();
        const rows=await journal.list();
        const next=lib.recommend(rows,context,{explore:batch});
        if(cancel)break;
        await sim.configure(context.state.config,{camera_pitch_deg:next.camera_pitch_deg,camera_hfov_deg:next.camera_hfov_deg});
        if(cancel)break;
        const pick=`俯角 ${next.camera_pitch_deg}°、水平视场 ${next.camera_hfov_deg}°`;
        begin(batch?'training':'recommended');
        if(!batch){
          status(`按推荐发车：${pick}。${next.reason}`);
          sim.lock(false);restored=true;sim.play();return;
        }
        status(`自动试跑 ${finished+1} / ${count}：${pick}。${next.reason}`);
        if(journal.storageStatus!=='persistent')throw Error('无法继续保存成绩，自动试跑已停止。');
        // Ordinary, recommended and automatic launches use the same on-screen
        // clock. Leave the last pose on screen before resetting for the next lap.
        await sim.runBatchLap();
        await sim.idle();
        if(!journal.active){
          await journal.flush();
          const row=journal.lastFinished;
          if(!row||row.status==='interrupted')break;
          finished++;if(row.qualified)qualified++;
        }
      }
      if(cancel){
        if(cancel==='kill' && journal.active)await sim.kill();
        if(journal.active){journal.stop('手动停止自动试跑');needsRestart=true;}
        status(`已停止。已完成 ${finished} 次，${qualified} 次达标。`);
      }else status(`本批完成 ${finished} 次，${qualified} 次达标。可查看下方记录，或按推荐发车复跑。`);
    }catch(e){
      await sim.idle();
      if(journal.active){journal.stop('试跑中断：'+e.message);needsRestart=true;}
      status('试跑未完成：'+e.message);
    }finally{
      if(!restored)sim.lock(false);
      busy=false;cancel=null;buttons();
      settled().catch(e=>storageWarning(e.message));
    }
  }
  function requestStop(emergency=false){
    if(!busy && !emergency && journal.active?.source==='recommended'){
      busy=true;cancel='stop';buttons();sim.lock(true);sim.pause();
      sim.idle().then(()=>{
        if(journal.active){journal.stop('手动停止推荐试跑');needsRestart=true;status('推荐试跑已停止，当前轨迹已记录。');}
      }).finally(()=>{
        busy=false;cancel=null;sim.lock(false);buttons();settled().catch(e=>storageWarning(e.message));
      });
      return true;
    }
    if(!busy)return false;
    cancel=emergency?'kill':'stop';sim.stopBatch();buttons();status('正在结束当前试跑并保存已收到的轨迹…');return true;
  }
  $('trainBest').onclick=()=>train(false);
  $('trainBatch').onclick=()=>train(true);
  $('trainStop').onclick=()=>requestStop();
  $('runHistory').addEventListener('toggle',()=>{
    if($('runHistory').open)refresh().catch(e=>storageWarning(e.message));
  });
  $('exportRuns').onclick=async()=>{
    $('exportRuns').disabled=true;
    try{
      await journal.flush();
      const data=await journal.exportData();
      const now=new Date(), pad=(n,w=2)=>String(n).padStart(w,'0');
      const fileTime=`${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${pad(now.getMilliseconds(),3)}`;
      const response=await fetch('/api/workspace/export',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({kind:'journal',name:`视觉发车记录-${fileTime}.json`,data})});
      const file=await response.json().catch(()=>null);
      if(!response.ok||typeof file?.path!=='string'||!file.path)throw Error(file?.error||`项目导出服务不可用（HTTP ${response.status}）`);
      exported(`发车记录已导出：${file.path}`);
    }catch(e){exported('发车记录未能导出到项目目录：'+e.message);}
    finally{$('exportRuns').disabled=!Number($('runHistoryCount').textContent);}
  };
  // pagehide covers navigation/reload. A crash still leaves the last committed
  // checkpoint visible without touching another open tab's run.
  window.addEventListener('pagehide',()=>{
    if(busy){cancel='stop';sim.stopBatch();}
    if(journal.active){sim.pause();journal.stop('页面退出');needsRestart=true;}
  });
  document.addEventListener('visibilitychange',()=>{
    if(document.visibilityState==='visible')refresh().catch(e=>storageWarning(e.message));
  });
  journal.ready.then(async()=>{
    if(!lastMessage && enabled)status(readyMessage());
    if(journal.storageError)storageWarning(journal.storageError);
    await refresh();
  }).catch(e=>storageWarning(e.message));
  return {
    begin,observe,requestStop,get needsRestart(){return needsRestart;},
    get runId(){return journal.active?.id;},
    refreshReplay(){refresh().catch(e=>storageWarning(e.message));},
    finishLabel(s){
      const row=journal.lastFinished;
      if(s.config.course!=='reference_2026'||s.status!=='passed'||!row||row.status!=='passed')return null;
      if(!row.metrics.traceContinuous)return '回到起点 · 轨迹未核实';
      if(row.metrics.coverage!==1)return '回到起点 · 路线未走全';
      if(row.metrics.inside!==1)return '完成整圈 · 车心曾越界';
      return row.qualified?'达标完赛':'完成闭环整圈';
    },
    changed:(why,values)=>{if(journal.active)journal.changed(why,values);},
    interrupt:why=>{if(journal.active){journal.stop(why);needsRestart=true;}},
    setEnabled(canTrain){
      enabled=canTrain;buttons();
      if(!journal.active&&!busy&&(!lastMessage||!canTrain))status(readyMessage());
    },
  };
}
