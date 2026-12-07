import {cameraPainter} from './live-view.js?v=13';

export const namedAngle = value => `${Number(value.toFixed(1))}°`;

export function showLensCoverage(input, output, description, aspect) {
  const hfov=input.valueAsNumber, half=namedAngle(hfov/2);
  const vertical=2*Math.atan(Math.tan(hfov*Math.PI/360)/aspect)*180/Math.PI;
  const span=`左 ${half} ～ 右 ${half}`;
  output.value=`共 ${namedAngle(hfov)}`;
  description.textContent=`${span} · 垂直 ${namedAngle(vertical)}`;
  input.setAttribute('aria-valuetext',`水平共 ${namedAngle(hfov)}，${span}`);
}

// Both the simulator and the workshop observe the sensor exposure and its
// matching controller output. A paused, unprocessed exposure has no overlay.
export function createVisionPanel(root) {
  const byId=id=>root.querySelector('#'+id);
  const cameraSize=byId('cameraSize'),element=byId('visionElement'),state=byId('visionState');
  const legend=byId('visionLegend'),guide=byId('lookaheadGuide'),target=byId('lookaheadTarget');
  const drawCamera=cameraPainter(byId('cameraMask'));

  function showCamera(image,debug) {
    const w=image.camera_width??80,h=image.camera_height??60;
    const label=`${w} × ${h}`;
    if(cameraSize.textContent!==label)cameraSize.textContent=label;
    drawCamera(image.camera_bits,image.camera,debug,w,h);
  }
  function showObservation(debug,{message,exposure,label=debug?.element??message,stateText,cameraWidth}) {
    element.textContent=label;
    state.textContent=stateText??(debug?.phase?`${label} · 阶段 ${debug.phase}`:label);
    element.title=debug?`搜线原判：${debug.raw}${debug.phase?' · 阶段 '+debug.phase:''}`:'';
    legend.hidden=!debug;
    guide.hidden=!debug?.lookahead;
    target.hidden=!debug?.lookahead||debug.lookahead.x<0||debug.lookahead.x>=(cameraWidth??exposure?.camera_width??80);
  }
  return {showCamera,showObservation};
}
