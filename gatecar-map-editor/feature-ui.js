/* Inspector and plan symbols for fixtures attached to road pieces. Dimensions in the model are metres. */
window.TrackFeatureUI = (() => {
  'use strict';
  const M = window.TrackPieces;
  const names = { ramp:'坡道', brick:'红砖', zebra:'发车斑马线' };
  const tips = {
    ramp:'点直道放置，坡道会沿直道居中。两端需要容得下完整的上坡、平台和下坡。',
    brick:'点白道左侧或右侧放砖。砖的长边随路面方向对齐，最近砖边距中心线至少 10 cm。',
    zebra:'点直道放置斑马线，建议来车侧留 25 cm 以上直道。放好后，点一条黑色胶带可将这处标线设为发车点。'
  };
  function glyph(kind) {
    if(kind==='zebra')return '<svg class="tile-icon" aria-hidden="true" viewBox="0 0 56 34"><path d="M4 6h48v22H4z" fill="#e6eeeb"/><path d="M4 6h48M4 28h48" fill="none" stroke="#8ba3a0"/><path d="M23 7h9M23 12h9M23 17h9M23 22h9M23 27h9" stroke="#161b1d" stroke-width="2.5"/></svg>';
    const image = kind === 'brick'
      ? '<path d="m6 14 11-7h32l-10 7z" fill="#ce7960"/><path d="M6 14h33v12H6z" fill="#ac513d"/><path d="m39 14 10-7v12l-10 7z" fill="#813e31"/>'
      : '<path d="M3 25q3 0 5-2l9-12q1-2 5-2h11q4 0 6 3l9 11q2 2 5 2" fill="#cce3df" stroke="#437b71" stroke-width="2.5"/><path d="M3 26h50" stroke="#74918a" stroke-width="2"/>';
    return '<svg class="tile-icon" aria-hidden="true" viewBox="0 0 56 34">'+image+'</svg>';
  }
  function symbol(piece, feature, el, selected=false) {
    const pose = M.featurePose(piece, feature);
    const g = el('g', {transform:`translate(${pose.x} ${-pose.y}) rotate(${-pose.heading})`,
      'data-feature-id':feature.id, 'data-host-id':piece.id});
    g.append(el('title', {}, names[feature.kind]+' · 点选或拖动'));
    const brick = feature.kind === 'brick';
    const l = pose.length, w = pose.width, body = {x:-l/2,y:-w/2,width:l,height:w};
    if(feature.kind==='zebra'){
      for(const offset of M.ZEBRA.offsets)g.append(el('rect',{x:-l/2,y:offset-M.ZEBRA.stripeWidth/2,
        width:l,height:M.ZEBRA.stripeWidth,fill:'#141414'}));
      if(selected)g.append(el('rect',{...body,fill:'none',stroke:'#e09c29','stroke-width':.018,'pointer-events':'none'}));
      return g;
    }
    g.append(el('rect', {...body,fill:brick?'#b45a42':'#c2dcd5',stroke:brick?'#713726':'#4b7b70','stroke-width':.009}));
    if (brick) {
      g.append(el('path', {d:`M${-.46*l} ${.36*w} V${-.36*w} H${.46*l}`,fill:'none',stroke:'#df9b7f','stroke-width':.009}));
    } else {
      for (const side of [-1,1]) {
        const plateau = side*feature.platform/2;
        g.append(el('path',{d:`M${plateau} ${-w/2} v${w}`,stroke:'#508678','stroke-width':.012}));
        for (const fraction of [.27,.57]) {
          const x = plateau + side*(l-feature.platform)*fraction/2;
          const n = Math.min(.045,(l-feature.platform)*.08);
          g.append(el('path',{d:`M${x} ${-.27*w} l${-side*n} ${.27*w} l${side*n} ${.27*w}`,fill:'none',stroke:'#629384','stroke-width':.012}));
        }
      }
    }
    if (selected) g.append(el('rect',{...body,fill:'none',stroke:'#e09c29','stroke-width':.026}));
    return g;
  }
  function profile(f) {
    const a=f.angle*Math.PI/180, r=f.radius, h=f.height, dx=r*Math.sin(a), dz=r*(1-Math.cos(a));
    const length=M.rampLength(f), run=(length-f.platform)/2;
    const path=`M0 0 A${r} ${r} 0 0 0 ${dx} ${-dz} L${run-dx} ${dz-h}
      A${r} ${r} 0 0 1 ${run} ${-h} h${f.platform} A${r} ${r} 0 0 1 ${run+f.platform+dx} ${dz-h}
      L${length-dx} ${-dz} A${r} ${r} 0 0 0 ${length} 0 Z`;
    const pad=Math.max(length,h)*.04;
    return `<figure class="ramp-profile"><svg role="img" aria-label="坡道纵向剖面" viewBox="${-pad} ${-h-pad} ${length+2*pad} ${h+2*pad}">
      <path d="${path}" fill="#c2dcd5" stroke="#48796c" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>
      <figcaption>纵向剖面 · 总长 ${+(length*100).toFixed(2)} cm</figcaption></figure>`;
  }
  const fields = {
    along:['距本段起点','cm',100,0], height:['坡高','cm',100,0],
    angle:['斜面角度','°',1,0,30], radius:['过渡圆弧半径','cm',100,10], platform:['平台长度','cm',100,0]
  };
  function inspector(holder, f, placing, change, remove, done, hasApproach=true, launchMark) {
    const keys = [...(placing?[]:['along']), ...(f.kind==='ramp'?['height','angle','radius','platform']:[])];
    const inputs = keys.map(k=>{
      const [label,unit,scale,min,max] = fields[k];
      return `<label class="property-row" for="feature-${k}"><span>${label}</span><span class="field-unit">
        <input id="feature-${k}" type="number" step="any" min="${min}" ${max===undefined?'':`max="${max}"`} value="${+(f[k]*scale).toFixed(5)}"><small>${unit}</small></span></label>`;
    }).join('');
    const side = !placing && f.kind==='brick'
      ? `<label class="property-row" for="feature-side"><span>元件上的一侧</span><select id="feature-side"><option value="1">左侧</option><option value="-1">右侧</option></select></label>` : '';
    const dimensions=f.kind==='ramp'?profile(f):f.kind==='brick'?'<p class="brick-dimensions">240 × 115 × 53 mm</p>':
      '<p class="brick-dimensions">9 条黑胶带，每条 10 × 2.5 cm，间隙 2.5 cm。</p>';
    holder.innerHTML=`<div class="selected-lead">${glyph(f.kind)}<div><small>${placing?'待放置设施':'已选中设施'}</small><strong id="propertyTitle">${names[f.kind]}</strong></div></div>
      <div class="property-form">${inputs}${side}</div>${dimensions}
      ${f.kind==='zebra'&&!placing&&!hasApproach?'<p class="property-tip">来车侧直道不足建议的 25 cm，仍可保存和试跑。</p>':''}
      <p class="property-tip">${placing?tips[f.kind]:'拖动可换位置，也可输入距所在路段起点的距离。'}${f.kind==='brick'?' 相邻两砖沿赛道至少留出 1 m。':''}</p>
      <div class="property-buttons">${launchMark?`<button class="start-at" id="startOnZebra" ${launchMark.selected?'disabled':''}>${launchMark.selected?'当前发车点 · 标线中心':'从这条斑马线发车'}</button>`:''}<button class="start-at ${placing?'':'danger'}" id="${placing?'donePlacing':'delete'}">${placing?'结束放置':'删除'+names[f.kind]}</button></div>`;
    for (const k of keys) {
      const input=holder.querySelector('#feature-'+k);
      input.onchange=()=>change(k,input.valueAsNumber/fields[k][2]);
      input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();input.blur();}};
    }
    const select=holder.querySelector('#feature-side');
    if(select){select.value=String(Math.sign(f.offset));select.onchange=()=>change('offset',Number(select.value)*Math.abs(f.offset));}
    holder.querySelector(placing?'#donePlacing':'#delete').onclick=placing?done:remove;
    if(launchMark)holder.querySelector('#startOnZebra').onclick=launchMark.choose;
  }
  return {names,tips,glyph,symbol,inspector};
})();
