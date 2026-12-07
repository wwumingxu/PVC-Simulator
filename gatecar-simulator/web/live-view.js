
// One packed sensor byte always expands to the same eight opaque pixels.
// Obtain the RGBA words from their byte layout so this also works on big-endian hosts.
const greyWord=g=>new Uint32Array(Uint8Array.of(g,g,g,255).buffer)[0];
const light=greyWord(240),dark=greyWord(24);
const packedGreys=Array.from({length:256},(_,b)=>Uint32Array.from({length:8},(_,i)=>b&(128>>i)?light:dark));

// Decode at the sensor's native size. The annotated view has a separate,
// fixed display density so selecting a finer sensor doesn't multiply canvas work.
export function cameraPainter(canvas) {
  const ctx=canvas.getContext('2d'),raw=document.createElement('canvas');
  const source=raw.getContext('2d');
  let image,rgba;
  return function draw(bits,rows,debug,w=80,h=60) {
    if(!image||image.width!==w||image.height!==h){
      raw.width=w;raw.height=h;image=source.createImageData(w,h);image.data.fill(255);
      rgba=new Uint32Array(image.data.buffer,image.data.byteOffset,image.data.length/4);
    }
    if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
    ctx.resetTransform();
    const bytes=bits && atob(bits);
    if(bytes ? bytes.length!==Math.ceil(w*h/8) : rows?.length!==h || rows[0]?.length!==w){
      ctx.clearRect(0,0,canvas.width,canvas.height);return;
    }
    if(bytes){
      const full=rgba.length>>3;
      for(let i=0;i<full;i++)rgba.set(packedGreys[bytes.charCodeAt(i)],i*8);
      if(rgba.length%8)rgba.set(packedGreys[bytes.charCodeAt(full)].subarray(0,rgba.length%8),full*8);
    }else{
      for(let y=0,i=0;y<h;y++)for(let x=0;x<w;x++,i+=4)
        image.data[i]=image.data[i+1]=image.data[i+2]=rows[y][x];
    }
    ctx.putImageData(image,0,0);
    if(!debug)return;
    const target=debug.lookahead;
    if(target){
      ctx.fillStyle='#00bcca';
      for(const row of [target.top,target.bottom])ctx.fillRect(0,row,w,1);
    }
    for(const [key,color] of [['left','#1594ff'],['right','#ff811f'],['middle','#00bb68']]){
      const points=debug[key];if(!points?.length)continue;
      ctx.strokeStyle=ctx.fillStyle=color;ctx.lineWidth=key==='middle'?1.15:.85;
      ctx.beginPath();
      points.forEach(([x,y],i)=>{
        // Row-based detectors omit rejected rows and edges outside the lens.
        const connected=i && (debug.row_samples ? y===points[i-1][1]+1 :
          (!debug.edge_rows || key==='middle' || Math.abs(y-points[i-1][1])<=2));
        if(connected)ctx.lineTo(x+.5,y+.5);
        else {
          ctx.moveTo(x+.5,y+.5);
          ctx.fillRect(Math.round(x),Math.round(y),1,1);
        }
      });
      ctx.stroke();
    }
    if(target && target.x>=0 && target.x<w){
      ctx.fillStyle='#ba2874';
      ctx.fillRect(target.x-1,target.y,3,1);
      ctx.fillRect(target.x,target.y-1,1,3);
    }
  };
}

// Match the sampled solid mesh so trajectories remain visible across its plateau.
export function rampHeightSampler(features) {
  const ramps=(features??[]).filter(f=>f.kind==='ramp' && f.section)
    .map(f=>({...f,c:Math.cos(f.heading),s:Math.sin(f.heading)}));
  if(!ramps.length)return ()=>0;
  return (x,y)=>{
    for(const f of ramps){
      const dx=x-f.centre[0],dy=y-f.centre[1],u=dx*f.c+dy*f.s;
      if(Math.abs(u)>=f.length/2 || Math.abs(-dx*f.s+dy*f.c)>f.width/2)continue;
      let lo=0,hi=f.section.length-1;
      while(hi-lo>1){const mid=(lo+hi)>>1;if(f.section[mid][0]<=u)lo=mid;else hi=mid;}
      const [a,h]=f.section[lo],[b,k]=f.section[hi];
      return h+(k-h)*(u-a)/(b-a);
    }
    return 0;
  };
}

// Mirror a ring buffer so even a wrapped trail is one continuous GPU draw.
export function createTrail(THREE,line) {
  const cap=6000, buf=new THREE.BufferAttribute(new Float32Array(cap*2*3),3);
  buf.setUsage(THREE.DynamicDrawUsage);line.geometry.setAttribute('position',buf);
  line.geometry.setDrawRange(0,0);line.frustumCulled=false;
  let cursor=0, count=0;
  const update=(s,heightAt)=>{
    const points=s.trace_delta ?? s.trace ?? [];
    const end=s.trace_end ?? points.length, start=end-points.length;
    if(s.trace_delta===undefined || start!==cursor)count=0;
    for(let i=0;i<points.length;i++){
      const k=(start+i)%cap, [x,y]=points[i];
      const h=.011+(heightAt?.(x,y)??0);
      buf.setXYZ(k,x,h,-y);buf.setXYZ(k+cap,x,h,-y);
    }
    if(points.length){
      const first=start%cap, n=Math.min(cap-first,points.length);
      for(const offset of [0,cap]){
        buf.addUpdateRange(3*(offset+first),3*n);
        if(points.length>n)buf.addUpdateRange(3*offset,3*(points.length-n));
      }
      buf.needsUpdate=true;
    }
    cursor=end;count=Math.min(cap,count+points.length);
    line.geometry.setDrawRange((cursor-count)%cap,count);
  };
  // Index 0 is the first completed 20 ms trace interval. The engine may
  // already have sent the next bend; never draw the yellow trail ahead of the car.
  update.showThrough=time=>{
    const first=cursor-count, end=Math.min(cursor,Math.floor(time*50+1e-6));
    line.geometry.setDrawRange(first%cap,Math.max(0,end-first));
  };
  return update;
}

// Historical runs can be longer than the rolling live GPU buffer. Upload
// once when opening a run; scrubbing changes just the visible point count.
export function createRecordedTrail(THREE,scene,material){
  const line=new THREE.Line(new THREE.BufferGeometry(),material);
  line.visible=false;line.frustumCulled=false;scene.add(line);
  return {
    open(points,heightAt){
      const values=new Float32Array(points.length*3);
      for(let i=0;i<points.length;i++){
        const [x,y]=points[i];values[3*i]=x;values[3*i+1]=.011+(heightAt?.(x,y)??0);values[3*i+2]=-y;
      }
      line.geometry.dispose();
      line.geometry=new THREE.BufferGeometry();
      line.geometry.setAttribute('position',new THREE.BufferAttribute(values,3));
      line.geometry.setDrawRange(0,0);line.visible=true;
    },
    showThrough(t){const a=line.geometry.getAttribute('position');if(a)line.geometry.setDrawRange(0,Math.min(a.count,Math.floor(t*50+1e-6)));},
    close(){line.visible=false;line.geometry.dispose();line.geometry=new THREE.BufferGeometry();}
  };
}
