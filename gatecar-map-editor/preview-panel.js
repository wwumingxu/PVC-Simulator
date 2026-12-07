import {createVisionPanel, showLensCoverage} from '/vision-panel.js?v=1';
import {describeLensParameters,installTooltip} from '/parameter-help.js?v=8';

const lensKeys=['camera_h','camera_pitch_deg','camera_hfov_deg'];

async function load(url) {
  const response=await fetch(url,{signal:AbortSignal.timeout(7000)});
  if(!response.ok)throw Error(`自由预览未能载入 ${url}（${response.status}）`);
  return response;
}

export async function mountPreviewPanel(host,{onSettings}){
  const [html,info]=await Promise.all([
    load('/simulator.html').then(r=>r.text()),
    load('/api/info').then(r=>r.json())
  ]);
  const lens=info.ustb_lens;
  const source=new DOMParser().parseFromString(html,'text/html');
  const telemetry=source.querySelector('.telemetry');
  const root=host.shadowRoot??host.attachShadow({mode:'open'});
  const content=document.createElement('section');
  content.className='telemetry';
  content.setAttribute('aria-label','自由预览车载视觉');
  // Use the simulator's own controls, canvas elements, legends and captions.
  // Import just the telemetry nodes; the simulator itself never starts here.
  for(const selector of ['.telemetry > h2:first-of-type','.camera-monitor',
    '#visionLegend','.kv:has(#visionState)','#cameraSettings']){
    const node=telemetry?.querySelector(selector);
    if(!node)throw Error('当前仿真页面缺少自由预览所需的视觉面板。');
    content.append(document.importNode(node,true));
  }
  const link=document.createElement('link');
  link.rel='stylesheet';
  link.href=new URL(source.querySelector('link[rel="stylesheet"]').getAttribute('href'),new URL('/simulator.html',location.href));
  const local=document.createElement('style');
  local.textContent=`:host{display:block;min-width:0;--line:#dce4e9;--teal:#146f78;font:13px/1.5 "Microsoft YaHei",system-ui,sans-serif;color:#203746}
    .telemetry{display:block;border:0;padding:0;min-width:0;background:transparent}
    .telemetry>h2:first-child{margin-top:0}
    .camera-monitor,.telemetry #cameraMask{max-width:none}
    #cameraSettings{min-width:0;margin-bottom:0}
    [hidden]{display:none!important}`;
  root.replaceChildren(link,local,content,document.importNode(source.getElementById('parameterTooltip'),true));

  const q=id=>root.getElementById(id),panel=createVisionPanel(root);
  q('cameraSettings').disabled=false;
  for(const key of lensKeys){
    const control=q(key);
    control.value=lens[key];
  }
  const lifetime=new AbortController();
  describeLensParameters(root);
  const hideTooltip=installTooltip(root,lifetime.signal);
  function labels(){
    const fov=q('camera_hfov_deg');
    showLensCoverage(fov,root.querySelector('[data-for="camera_hfov_deg"]'),q('cameraFovCoverage'),4/3);
    for(const key of ['camera_h','camera_pitch_deg'])root.querySelector(`[data-for="${key}"]`).value=q(key).value;
  }
  function getSettings(){
    return Object.fromEntries(lensKeys.map(k=>[k,q(k).valueAsNumber]));
  }
  function changed(){
    q('cameraFeedback').textContent='';
    onSettings(getSettings());
  }
  for(const key of lensKeys){
    q(key).addEventListener('input',labels);
    q(key).addEventListener('change',()=>{labels();changed();});
  }
  labels();
  q('restoreCamera').addEventListener('click',()=>{
    for(const k of lensKeys)q(k).value=lens[k];
    labels();changed();
  });
  function clear(message='等待预览图像'){
    hideTooltip();
    panel.showCamera({camera_width:80,camera_height:60});
    panel.showObservation(null,{active:false,message,label:'等待图像',stateText:message});
  }
  function render(frame){
    const debug=frame.vision_debug;
    panel.showCamera(frame,debug);
    panel.showObservation(debug,{active:false,exposure:frame,message:'等待北科大控制器观测'});
  }
  clear();
  return {getSettings,render,clear,destroy(){lifetime.abort();root.replaceChildren();}};
}
