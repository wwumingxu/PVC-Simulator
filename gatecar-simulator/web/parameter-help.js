// The label is the hover target, including its readout and nested input.
export function describeParameter(control, text) {
  if(!control)return;
  control.setAttribute('aria-description', text);
  // A range label contains an <output> before the input. Without an explicit
  // 'for', the browser associates the label with that output instead of the slider.
  const wrapper = control.closest('label');
  if (wrapper && !wrapper.htmlFor && control.id) wrapper.htmlFor = control.id;
  const labels = control.labels;
  if (labels?.length) {
    for (const label of labels) label.dataset.paramHelp = text;
  }
  if (!wrapper) control.dataset.paramHelp = text;
}

export function installTooltip(root=document,signal) {
  const tip = root.getElementById('parameterTooltip');
  const hostOf = node => node instanceof Element ? node.closest('[data-param-help]') : null;
  let active = null;
  function hide() { active = null; tip.hidden = true; }
  function place() {
    if (!active) return;
    const box = active.getBoundingClientRect(), gap = 8;
    const w = document.documentElement.clientWidth, h = document.documentElement.clientHeight;
    if (!box.width || !box.height || box.bottom <= 0 || box.top >= h) return hide();
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let x = box.left, y = box.top + (box.height - th) / 2;
    if (box.right + gap + tw <= w - gap) x = box.right + gap;
    else if (box.left - gap - tw >= gap) x = box.left - gap - tw;
    else y = box.bottom + gap + th <= h - gap ? box.bottom + gap : box.top - gap - th;
    tip.style.left = `${Math.max(gap, Math.min(x, w - gap - tw))}px`;
    tip.style.top = `${Math.max(gap, Math.min(y, h - gap - th))}px`;
  }
  function show(host) {
    if (!host) return hide();
    active = host;
    tip.textContent = host.dataset.paramHelp;
    tip.hidden = false;
    place();
  }
  root.addEventListener('pointerover', e => {
    if (e.pointerType !== 'touch' && hostOf(e.target) !== hostOf(e.relatedTarget)) show(hostOf(e.target));
  },{signal});
  root.addEventListener('pointerout', e => {
    if (active && active === hostOf(e.target) && active !== hostOf(e.relatedTarget)) hide();
  },{signal});
  root.addEventListener('focusin', e => show(hostOf(e.target)),{signal});
  root.addEventListener('focusout', e => { if (active === hostOf(e.target)) hide(); },{signal});
  root.addEventListener('keydown', e => { if (e.key === 'Escape') hide(); },{signal});
  document.addEventListener('scroll', place, {capture:true, passive:true,signal});
  window.addEventListener('resize', place,{signal});
  window.addEventListener('blur', hide,{signal});
  return hide;
}

const apply = '调整后点「应用参数并复位」生效。';
const lens = '松开滑块即生效，无需复位。';

export function describeLensParameters(root) {
  const meanings={
    camera_hfov_deg:'按镜头标注的水平总视角设置。例如 120° 表示相对镜头中心左、右各 60°。换广角会让横向和纵向都看得更广，同一段白道占的像素会变少。镜头仍朝正前方，俯角单独调节。',
    camera_h:'镜头到地面的高度。俯角相同时，装得越高，同一行像素看到的地面越远。',
    camera_pitch_deg:'镜头向下倾斜的角度。调大看车前近处，调小看得更远。',
  };
  for(const [id,text] of Object.entries(meanings)) describeParameter(root.getElementById(id),text+lens);
}

export function installParameterHelp() {
  const groups = [
    [apply, {
      cruiseSpeed: '以米/秒输入直道巡航目标。控制器可按弯道或丢线情况主动降速；右侧「当前驱动目标」显示这一刻给电机的速度，实际车速还受惯性和抓地力影响。',
      start_y: '设置起跑时相对原起点的横向偏移。沿起跑方向看，正值向左，负值向右。',
      start_yaw_deg: '设置起跑时车头偏离赛道方向的角度。正值朝左，负值朝右；可用来测试车辆能否回正。',
      manual_steer_deg: '整次发车保持这个前轮转角。+15° 表示前轮向左偏 15°，不是车头只转 15°；负值向右，0° 回正。倒车时同一舵角会让车头向相反方向转。',
      manual_speed: '整次发车使用这个目标速度：正值前进，负值倒车，0 停车。单位是米/秒，不是油门百分比。地图下方的实际车速还受惯性、摩擦和滚动阻力影响。',
      vehicle_mass_kg: '含电池的整车质量，900 g 填 0.90。质量越大，同样的净推力产生的加速度越小。',
      ground_mu: '轮胎与地面的抓地系数。调大可提高加速、制动和转弯共用的抓地上限；900 g、μ = 0.5 时约为 4.41 N。',
      rolling_crr: '轮胎滚动时的阻力系数。调大后滑行减速更快，同样速度下维持行驶需要更大推力。',
      servo_units_per_degree: '每转 1° 所对应的舵机指令单位数。同样的原始舵机指令差值，数值越大，换算出的转角越小。',
      counts_per_m: '车轮每走 1 米对应的编码器计数。数值越大，相同路程反馈给控制器的计数越多。',
      camera_delay_ms: '从拍摄到控制器收到图像的延迟。调大后，车辆会依据更早的画面转向。',
    }],
    ['选择后自动复位。', {
      course: '选择车辆要跑的赛道。',
      controller: '自动控制器会根据输入决定速度和转角。选「手动转向与车速」可用固定指令试车，观察直行、转弯或倒车。',
      scenario: '载入一组预设测试条件，例如起步偏移或相机帧中断。会替换当前手调的工况参数。',
    }],
    ['', {
      step: '从画面中的当前位置向前走 50 毫秒（0.05 秒）后暂停，相当于 10 个控制周期。播放倍率不影响单步。',
      reset: '按当前参数把车辆放回起点，时间归零。要还原镜头设置，请在右侧点击「恢复相机默认参数」。',
      speedNormal: '把车速倍率设为 1×，立即复位到起点。',
      speedFast: '把车速倍率设为 1.6×，立即复位到起点。',
      timeScale: '改变仿真时间的播放快慢。2× 表示按两倍速度推进仿真，不会把车辆的目标车速翻倍。选择后立即生效。',
      mapStyle: '切换中央地图的配色，只影响显示，不改变车载相机的输入。选择后立即生效。',
    }],
  ];
  for (const [when, fields] of groups)
    for (const [id, meaning] of Object.entries(fields)) describeParameter(document.getElementById(id), meaning + when);
  describeLensParameters(document);
  installTooltip();
}

export function describeSpeedScale(controller) {
  const meaning = {
    manual: '手动模式直接使用「手动车速」，车速倍率在此模式下不起作用。',
    user_code: '北科大控制器把基础巡航速度乘以这个倍率，实际车速还受电机与地面抓地力限制。',
  }[controller] || '将控制器的目标车速乘以此倍率。例如 0.8 m/s 在 1.5× 下变为 1.2 m/s；实际车速还受电机和抓地力限制。';
  describeParameter(document.getElementById('speed_scale'), meaning + (controller === 'manual' ? '' : apply));
}
