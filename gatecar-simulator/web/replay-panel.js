import {createLapReplay,createReplayArchive,REPLAY_LIMIT} from './lap-replay.js?v=5';
import {createLivePlaybackTiming} from './live-playback-timing.js';

const $=id=>document.getElementById(id);
const statuses={passed:'完赛',incomplete:'未走完整圈',collision:'碰撞',off_track:'驶离赛道',stopped:'停车',timeout:'超时',interrupted:'中断'};
const clamp=(n,end)=>Math.max(0,Math.min(end,n));

// Recording follows solver time. Reviewing has a separate, read-only clock;
// it never calls /api/step, enters the run journal, or changes controller state.
export function installReplayPanel(sim) {
  const mode=sim.mode, panel=$('replayPanel'), slider=$('replaySeek'), picker=$('replayList');
  let live=null,liveTiming=null,selected=null,review=null,observed=null,seekTarget=null,position=0,playing=false,wall=0;
  let enabled=false,locked=false,loading=false,closed=false,token=0,revision=0,rows=[],lastDraw=-Infinity;
  let message='',warning='',lastControls='',pending=null;
  let libraryReady=false,editing=false,editJob=null,libraryCount='',notice='';
  const archive=createReplayArchive({onError:text=>{warning=String(text);sync(true);},onMigration:({released,remaining})=>{
    notice=`已核对并释放 ${released} 份浏览器旧回放。`+(remaining?`还有 ${remaining} 份旧副本未释放。`:'');
    sync(true);
  }});
  let channel=null;
  try{channel=new BroadcastChannel(`gatecar-replay-archive:${mode}`);}catch{/* Focus refresh also works without it. */}
  if(channel)channel.onmessage=()=>{if(libraryReady)void refresh();};
  const source=()=>review??selected??live;
  const idOf=t=>t?.id??null;
  const rowFor=t=>rows.find(r=>r.id===idOf(t));
  const stamp=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const label=row=>{
    const date=[row.endedAt,row.startedAt].filter(t=>t!=null).map(t=>new Date(t)).find(t=>Number.isFinite(+t));
    return (row.favorite?'★ ':'')+[row.persistent===false?'仅本页':null,date?stamp.format(date):null,
      row.courseName,row.label||row.preset,statuses[row.status]||row.status,`${Number(row.duration).toFixed(2)} s`].filter(Boolean).join(' · ');
  };
  $('replayArchiveRule').textContent=`保存新录像时也会自动清理。本模式保留 ${REPLAY_LIMIT} 个：收藏优先，其余按保存时间保留最新的。收藏超过 ${REPLAY_LIMIT} 个也全部保留。`;
  function selectLive(){
    selected=null;picker.querySelector('option[data-detached]')?.remove();picker.value='';
  }
  function syncPicker(){
    const options=[new Option('本次发车',''),...rows.map(r=>new Option(label(r),r.id))];
    // Keep the loaded tape and scrub position when its stored copy ages out.
    if(selected&&!rowFor(selected)){
      const option=new Option('正在回看 · 已移出存档',selected.id);
      option.dataset.detached='';options.push(option);
    }
    picker.replaceChildren(...options);picker.value=selected?.id??'';
  }
  function sync(force=false,now=performance.now()){
    if(!force&&now-lastDraw<90)return;lastDraw=now;
    const tape=source(),end=tape?.duration??0,cap=Math.max(0,end);
    const t=seekTarget&&seekTarget.tape===tape?clamp(seekTarget.t,cap):review?position:live?clamp(sim.liveTime(),cap):0;
    const unavailable=!tape||cap<=0;
    const currentSaved=rowFor(tape);
    const text=warning||(!enabled?'此服务还不能录制新发车。重新运行「一键打开仿真」可启用，已保存的回放仍可查看。':
      loading?'正在打开回放…':review?'回放中。拖动定位，或用回退、单步各移动 50 ms；返回现场后可继续仿真。':
      message||(live?'正在记录本次发车。可暂停回看，整圈结束后自动保存。':'发车后可拖动进度条；也可以选择以前保存的发车。'));
    const detached=!!selected&&!rowFor(selected);
    const archiveText=[libraryCount,notice,detached?'当前回放已移出存档，退出前仍可拖动查看。':''].filter(Boolean).join('　');
    const stateKey=[locked,loading,editing,libraryReady,!!seekTarget,unavailable,!!review,playing,currentSaved?.id,
      !!currentSaved?.favorite,t<=.00001,text,archiveText].join('|');
    if(force||lastControls!==stateKey){
      // Never disable the thumb during its first drag from the live view:
      // Edge drops pointer capture if an in-flight simulation reply is pending.
      lastControls=stateKey;slider.disabled=locked||(loading&&!seekTarget)||unavailable;
      $('backStep').disabled=locked||loading||unavailable||t<=.00001;
      $('replayPlay').disabled=locked||loading||unavailable;$('replayPlay').textContent=playing?'暂停回放':'播放回放';
      $('replayLive').hidden=!review;$('replayBadge').textContent=review?'回放':live&&!closed?'录制中':'实时';
      panel.toggleAttribute('data-review',!!review);picker.disabled=locked||editing||(!rows.length&&!selected);
      const favorite=$('replayFavorite'),starred=!!currentSaved?.favorite;
      favorite.textContent=starred?'★ 已收藏':'☆ 收藏';favorite.setAttribute('aria-pressed',String(starred));
      favorite.title=!currentSaved?'选择一份已保存的回放，或等待本次发车结束。':starred?'取消收藏':'收藏这份回放，自动和手动清理时都保留。';
      favorite.disabled=locked||loading||editing||!currentSaved;
      $('replayPrune').disabled=locked||loading||editing||!libraryReady;
      $('replayRemove').hidden=!currentSaved;$('replayRemove').disabled=locked||loading||editing;
      if(archiveText&&$('replayArchiveStatus').textContent!==archiveText)$('replayArchiveStatus').textContent=archiveText;
      $('replayHint').textContent=text;
    }
    const total=cap.toFixed(3);
    if(slider.max!==total)slider.max=total;
    if(slider.valueAsNumber!==t)slider.value=String(t);
    const clock=`${t.toFixed(3)} / ${total} s`;
    if($('replayClock').textContent!==clock)$('replayClock').textContent=clock;
  }
  async function refresh(){
    const own=++revision;
    try{
      const all=await archive.list({mode});
      if(own!==revision)return;
      rows=all;libraryReady=true;
      const stored=rows.filter(r=>r.persistent!==false),favorites=stored.filter(r=>r.favorite).length;
      const excess=Math.max(0,stored.length-Math.max(REPLAY_LIMIT,favorites));
      libraryCount=`已存 ${stored.length} 个 · 收藏 ${favorites} 个`+
        (excess?` · 可清理 ${excess} 个`:'')+(rows.length>stored.length?' · 另有 1 个仅本页可用':'');
      syncPicker();
      sim.historyChanged?.();
    }catch(e){warning='未能读取回放列表：'+e.message;}
    sync(true);
  }
  function closeReview(){
    ++token;loading=false;playing=false;seekTarget=null;
    if(review){review=null;observed=null;sim.exit();}
  }
  function finish(status){
    if(!live||closed||live.duration<=0)return;
    const tape=live;closed=true;message='正在保存本次回放…';sync(true);
    tape.meta.livePlaybackTiming=liveTiming.finish();
    const job=archive.save(tape,{status,endedAt:new Date().toISOString(),label:tape.meta.label});
    pending=Promise.resolve(job).then(r=>{
      if(live===tape){
        if(r.persistent!==false){warning='';message=`本次${statuses[status]||status}回放已保存，可拖动进度条查看。`;}
        else if(r.retentionBlocked){warning='';message='存档名额已被收藏占满。本次回放暂留本页，点「收藏」可以保存。';}
      }
      if(r.removedIds?.length)notice=`自动清理了 ${r.removedIds.length} 个旧回放。`;
      if(r.persistent!==false||r.removedIds?.length)channel?.postMessage('changed');
      return refresh();
    }).catch(e=>{warning='本次回放未能保存到备赛目录：'+e.message;sync(true);});
  }
  function reset(){
    closeReview();if(live&&!closed)finish('interrupted');
    live=liveTiming=null;selectLive();closed=false;message='';notice='';sync(true);
  }
  function begin(meta,s){
    if(!enabled||live||s?.status!=='ready')return;
    live=createLapReplay(meta,s);liveTiming=createLivePlaybackTiming();closed=false;message='';notice='';selectLive();sync(true);
  }
  function append(s,poses,images,samples,terminal){
    if(!live||closed)return;
    live.append(s,poses,images,samples);if(terminal)finish(s.status);
  }
  function paintAt(t,force=true){
    if(!review)return;
    position=clamp(t,review.duration);
    observed=review.at(position);
    if(observed)sim.display(observed,review,position,force);
  }
  async function enter(tape,start,autoplay=false,viaSlider=false){
    if(!tape||locked||!tape.duration)return;
    const mine=++token,requested=viaSlider?{tape,t:start}:null;
    seekTarget=requested;loading=true;playing=false;sync(true);
    try{
      await sim.pause();
      if(mine!==token||locked)return;
      if(review!==tape){review=tape;sim.enter(tape);}
      paintAt(requested?.t??start);wall=performance.now();playing=autoplay&&position<tape.duration;
    }finally{if(mine===token){loading=false;seekTarget=null;sync(true);}}
  }
  function seek(time,keepPlaying=false){
    const tape=source();if(locked||!tape)return;
    if(seekTarget?.tape===tape){seekTarget.t=time;sync(true);return;}
    if(review===tape){if(!keepPlaying)playing=false;paintAt(time);wall=performance.now();sync(true);return;}
    return enter(tape,time,keepPlaying,true);
  }
  async function open(id){
    if(locked)return false;
    if(!id){closeReview();selectLive();sync(true);return true;}
    const mine=++token;seekTarget=null;loading=true;playing=false;sync(true);
    try{
      await sim.pause();if(mine!==token)return false;
      const tape=live?.id===id?live:await archive.load(id);
      if(mine!==token)return false;
      if(!tape)throw Error('没有找到这次发车的回放。');
      selected=tape;syncPicker();await enter(tape,0);return true;
    }catch(e){if(mine===token){picker.value=selected?.id??'';warning=e.message;}return false;}
    finally{if(mine===token){loading=false;sync(true);}}
  }
  const step=async sign=>{
    const tape=source();if(!tape||locked)return;
    if(!review&&tape===live){await sim.pause();if(locked||tape!==source())return;}
    const t=review?position:live===tape?sim.liveTime():tape.duration;
    return seek(Math.round((t+sign*.05)*100000)/100000);
  };
  $('backStep').onclick=()=>step(-1);
  $('replayPlay').onclick=()=>{
    const tape=source();if(!tape||locked)return;
    if(playing){playing=false;sync(true);return;}
    if(review){if(position>=tape.duration-.00001)paintAt(0);wall=performance.now();playing=true;sync(true);}
    else void enter(tape,0,true);
  };
  $('replayLive').onclick=()=>open('');
  slider.addEventListener('input',()=>seek(slider.valueAsNumber));
  picker.addEventListener('change',()=>open(picker.value));
  function editArchive(action){
    if(locked||loading||editing||!libraryReady)return;
    editing=true;notice='';sync(true);
    editJob=(async()=>{
      try{await action();}
      catch(e){notice='回放存档操作失败：'+(e?.message??e);}
      finally{await refresh();editing=false;sync(true);}
    })();
    return editJob;
  }
  $('replayFavorite').onclick=()=>editArchive(async()=>{
    const row=rowFor(source());if(!row)return;
    const want=!row.favorite,r=await archive.setFavorite(row.id,want);
    if(!r){notice='这份回放已不在存档中。';return;}
    if(r.removedIds.includes(row.id))notice='已取消收藏；这份旧回放已按保存时间清理。';
    else if(r.persistent===false)notice=want?'已在本页标记收藏，但未写入备赛目录。':'已取消本页收藏。';
    else {
      warning='';notice=want?'已收藏，清理时保留。':'已取消收藏。';
      if(r.removedIds.length)notice+=` 已清理 ${r.removedIds.length} 个旧回放。`;
      if(want&&row.retentionBlocked&&source()===live)message='本次回放已收藏并保存。';
    }
    if(r.persistent||r.removedIds.length)channel?.postMessage('changed');
  });
  $('replayPrune').onclick=()=>editArchive(async()=>{
    const r=await archive.prune({mode});
    notice=r.removedIds.length?`已清理 ${r.removedIds.length} 个最早保存的未收藏回放。`:
      r.favorites>=REPLAY_LIMIT?'没有可清理的旧回放，收藏全部保留。':'无需清理，未超过保留上限。';
    if(r.removedIds.length)channel?.postMessage('changed');
  });
  $('replayRemove').onclick=()=>editArchive(async()=>{
    const row=rowFor(source());if(!row)return;
    if(!confirm(`删除${row.favorite?'这次已收藏的':'这次保存的'}回放？发车成绩和轨迹记录会保留。`))return;
    await archive.remove(row.id);await open('');message=notice='已删除这次回放。';channel?.postMessage('changed');
  });
  document.addEventListener('visibilitychange',()=>{wall=performance.now();if(!document.hidden&&libraryReady)void refresh();});
  window.addEventListener('pagehide',()=>{if(live&&!closed)finish('interrupted');});
  return {
    begin,append,reset,open,step,
    get liveTiming(){return live&&!closed&&!review?liveTiming:null;},
    leave(){closeReview();selectLive();sync(true);},
    configure(on){enabled=!!on;void refresh();sync(true);},
    lock(on){locked=!!on;sync(true);},
    has(id){return rows.some(r=>r.id===id);},
    get reviewing(){return !!review;},get tape(){return review;},
    get current(){return observed;},get time(){return position;},
    get liveId(){return live?.id;},get saved(){return rows;},
    async flush(){await Promise.all([pending,editJob]);},
    tick(now){
      if(review&&playing&&!document.hidden){
        const dt=Math.max(0,(now-wall)/1000);wall=now;
        const next=position+dt*sim.rate();paintAt(next,next>=review.duration);
        if(position>=review.duration)playing=false;
      }
      sync(false,now);return observed?.pose??null;
    }
  };
}
