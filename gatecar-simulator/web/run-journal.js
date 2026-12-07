/* The controller never receives this module's course geometry: it is a lap judge and notebook. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MapRunJournal = api;
})(globalThis, function () {
  'use strict';

  const schemaVersion = 1, targetSpeed = 2.4, traceStep = .020, gateSpacing = .18;
  const terminal = new Set(['passed', 'incomplete', 'stopped', 'collision', 'off_track', 'timeout']);
  const ringNames = ['右圆环', '左圆环'], routeCache = new WeakMap();
  const numeric = x => typeof x === 'number' && Number.isFinite(x);
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const validXY = p => Array.isArray(p) && numeric(p[0]) && numeric(p[1]);
  const clone = x => JSON.parse(JSON.stringify(x));
  const stamp = () => new Date().toISOString();
  const median = a => { a = [...a].sort((x, y) => x - y); const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
  function canonical(value) {
    if (numeric(value)) return Number(value.toFixed(6));
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
    return value;
  }

  // A directional gate tests the swept segment between two successive observations. A car
  // taking the other arm at a crossing cannot advance past the next gate in sequence.
  function buildRoute(course) {
    if (!Array.isArray(course?.points) || course.points.length < 3) return null;
    if (routeCache.has(course)) return routeCache.get(course);
    const pts = course.points, tags = course.element_tags || [], segs = [], gates = [], grid = new Map();
    const radius = .40, cell = .40, bin = x => Math.floor(x / cell);
    let length = 0, hash = 2166136261;
    const mix = n => { hash = Math.imul(hash ^ n, 16777619) >>> 0; };
    for (let i = 0; i < pts.length; i++) {
      if (!validXY(pts[i])) return null;
      mix(Math.round(pts[i][0] * 1e5)); mix(Math.round(pts[i][1] * 1e5));
      mix(1 + ringNames.indexOf(tags[i]));
      if (!i) continue;
      const [x, y] = pts[i - 1], dx = pts[i][0] - x, dy = pts[i][1] - y, d = Math.hypot(dx, dy);
      if (d < 1e-8) continue;
      const seg = {x, y, dx, dy, d, invD2: 1 / (d * d), s: length, tag: tags[i] || ''};
      segs.push(seg); length += d;
      for (let ix = bin(Math.min(x, x + dx) - radius); ix <= bin(Math.max(x, x + dx) + radius); ix++) {
        for (let iy = bin(Math.min(y, y + dy) - radius); iy <= bin(Math.max(y, y + dy) + radius); iy++) {
          const key = `${ix},${iy}`;
          if (!grid.has(key)) grid.set(key, []);
          grid.get(key).push(seg);
        }
      }
    }
    if (length < .3) return null;
    const totals = {}, count = Math.ceil(length / gateSpacing);
    let j = 0;
    for (let i = 1; i <= count; i++) {
      // Simulator finish detection uses the nearest discrete route vertex. The last gate
      // is 3 cm before the seam; the actual terminal position is checked independently.
      const s = Math.min(length * i / count, length - .03);
      while (j + 1 < segs.length && s > segs[j].s + segs[j].d) j++;
      const v = segs[j], t = (s - v.s) / v.d;
      gates.push({x: v.x + t * v.dx, y: v.y + t * v.dy, tx: v.dx / v.d, ty: v.dy / v.d, tag: v.tag});
      if (ringNames.includes(v.tag)) totals[v.tag] = 1 + (totals[v.tag] || 0);
    }
    function minDist2(x, y, candidates) {
      let best = Infinity;
      for (const e of candidates) {
        const dx = x - e.x, dy = y - e.y;
        const u = clamp((dx * e.dx + dy * e.dy) * e.invD2, 0, 1);
        const ex = dx - u * e.dx, ey = dy - u * e.dy;
        best = Math.min(best, ex * ex + ey * ey);
      }
      return best;
    }
    const route = {
      gates, totals, length, end: pts[pts.length - 1], revision: `${course.kind || ''}:${hash.toString(16)}`,
      distance(x, y) {
        const candidates = grid.get(`${bin(x)},${bin(y)}`) || [];
        const local = minDist2(x, y, candidates);
        return Math.sqrt(local <= radius * radius ? local : minDist2(x, y, segs));
      }
    };
    routeCache.set(course, route);
    return route;
  }
  function crosses(ax, ay, bx, by, g, half) {
    const a = (ax - g.x) * g.tx + (ay - g.y) * g.ty;
    const b = (bx - g.x) * g.tx + (by - g.y) * g.ty;
    if (a > 1e-7 || b < -1e-7 || b - a < 1e-8) return false;
    const u = clamp(-a / (b - a), 0, 1);
    return Math.abs((ay + u * (by - ay) - g.y) * g.tx - (ax + u * (bx - ax) - g.x) * g.ty) <= half + 1e-5;
  }
  function metadata({state, course, targetMps = null, preset = null}) {
    const cfg = state?.config || {}, sha = state?.user_controller?.sha256 || null;
    // Other maps still get a launch log, complete trajectory and speeds. In particular the
    // photo map's real surface is a polygon; a centreline strip is not its white-road judge.
    const route = cfg.course === 'reference_2026' && course?.kind === cfg.course ? buildRoute(course) : null;
    const common = {...cfg};
    delete common.camera_pitch_deg; delete common.camera_hfov_deg;
    const cohort = JSON.stringify(canonical([schemaVersion, route?.revision || null, sha, preset, targetMps, common]));
    const goal = cfg.mode === 'vision' && cfg.course === 'reference_2026' && cfg.controller === 'user_code' &&
      cfg.start_mode === 'lap' && cfg.laps === 1 && preset === 'ustb-reference' && !!sha && !!route &&
      numeric(targetMps) && Math.abs(targetMps - targetSpeed) < .005 &&
      numeric(cfg.speed_scale) && Math.abs(.85 * cfg.speed_scale - targetSpeed) < .005;
    return {cfg, route, sha, cohort, goal};
  }

  class Attempt {
    constructor(options) {
      const {state, preset = null, targetMps = null, source = 'manual'} = options;
      const {cfg, route, sha, cohort, goal} = metadata(options);
      this.route = route; this.half = Number(cfg.road_width) / 2; this.laps = Math.max(1, Number(cfg.laps) || 1);
      this.seenConfig = canonical(cfg); this.seenConfigKey = JSON.stringify(this.seenConfig);
      this.record = {id: globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        startedAt: stamp(), checkpointAt: null, endedAt: null, course: cfg.course || null, preset,
        source, targetMps: numeric(targetMps) ? targetMps : null, config: clone(cfg), controllerSha: sha,
        routeRevision: route?.revision || null, cohort, goal, status: 'recording', reason: '', fault: null,
        lastVisionElement: null, lastCourseElement: null,
        mixed: false, changes: [], eligible: false, qualified: false};
      this.path = []; this.written = 0; this.cursor = 0; this.gateCount = 0; this.rings = {};
      this.distance = 0; this.inLane = 0; this.maxCenter = 0; this.peak = 0;
      this.last = null; this.lastCheckpoint = 0;
      this.gap = state.t !== 0 || !numeric(state.x) || !numeric(state.y);
      if (!this.gap) this.point(0, state.x, state.y, true);
      this.observe(state);
    }
    point(t, x, y, adjacent) {
      const prev = this.path.at(-1), route = this.route;
      if (prev && t <= prev[0] + 1e-7) return;
      if (prev && adjacent) {
        const d = Math.hypot(x - prev[1], y - prev[2]);
        // Disconnected or impossible movement never earns a passed gate, even if a
        // server accidentally marks such a path complete. The simulation caps motors at 8 m/s.
        if (d > 8.1 * (t - prev[0]) + .001) { this.gap = true; adjacent = false; }
        if (adjacent) {
          this.distance += d;
          while (route && this.gateCount < route.gates.length * this.laps) {
            const g = route.gates[this.gateCount % route.gates.length];
            if (!crosses(prev[1], prev[2], x, y, g, this.half)) break;
            this.gateCount++;
            if (ringNames.includes(g.tag)) this.rings[g.tag] = 1 + (this.rings[g.tag] || 0);
          }
        }
      }
      if (route) {
        const error = route.distance(x, y);
        if (error <= this.half + 1e-5) this.inLane++;
        this.maxCenter = Math.max(this.maxCenter, error);
      }
      this.path.push([t, x, y]);
    }
    changed(reason, values) {
      let settings;
      if (values && typeof values === 'object' && !Array.isArray(values)) {
        settings = Object.fromEntries(Object.entries(canonical(values)).filter(([k, v]) =>
          JSON.stringify(v) !== JSON.stringify(this.seenConfig[k])));
        if (!Object.keys(settings).length) return;
        this.seenConfig = canonical({...this.seenConfig, ...settings}); this.seenConfigKey = JSON.stringify(this.seenConfig);
      }
      const last = this.record.changes.at(-1), change = String(reason || '运行中更改参数');
      this.record.mixed = true;
      if (settings || !last || last.reason !== change)
        this.record.changes.push({timeS: this.last?.t || 0, reason: change, ...(settings ? {settings} : {})});
    }
    observe(s) {
      if (this.record.status !== 'recording' || !s || !numeric(s.t)) return;
      if (this.last && s.t < this.last.t) return; // stale snapshot after a reset
      if (s.config) {
        const next = canonical(s.config), key = JSON.stringify(next);
        if (key !== this.seenConfigKey) {
          const removed = Object.keys(this.seenConfig).filter(k => !(k in next)).map(k => [k, null]);
          this.changed('运行中配置已变化', {...next, ...Object.fromEntries(removed)});
          this.seenConfig = next; this.seenConfigKey = key;
        }
      }
      const vision = s.vision_debug?.element || s.vision_element;
      if (typeof vision === 'string' && vision) this.record.lastVisionElement = vision;
      if (typeof s.course_element === 'string' && s.course_element) this.record.lastCourseElement = s.course_element;
      this.last = {t: s.t, x: s.x, y: s.y, lap_progress: s.lap_progress, speed: s.speed,
        status: s.status, fault: s.fault, fault_label: s.fault_label, controller_error: s.controller_error};
      if (numeric(s.max_speed)) this.peak = Math.max(this.peak, s.max_speed);
      if (numeric(s.speed)) this.peak = Math.max(this.peak, Math.abs(s.speed));
      const delta = Array.isArray(s.trace_delta);
      const points = delta ? s.trace_delta : s.trace;
      const end = s.trace_end;
      const start = delta ? s.trace_start : (Array.isArray(points) ? end - points.length : NaN);
      if (!Array.isArray(points) || !Number.isInteger(end) || !Number.isInteger(start) ||
          start < 0 || end !== start + points.length || end < this.cursor ||
          Math.floor((s.t + 1e-7) / traceStep) !== end) {
        if (s.t > 0) this.gap = true;
      } else {
        if (start > this.cursor) this.gap = true;
        for (let i = Math.max(start, this.cursor); i < end; i++) {
          const p = points[i - start];
          if (!validXY(p)) { this.gap = true; continue; }
          const t = (i + 1) / 50, prev = this.path.at(-1);
          const adjacent = !!prev && t - prev[0] <= traceStep + 1e-7;
          if (!adjacent) this.gap = true;
          this.point(t, p[0], p[1], adjacent);
        }
        this.cursor = end;
      }
    }
    metrics() {
      const s = this.last || {}, n = this.path.length, route = this.route;
      const rings = {};
      if (route) for (const [name, total] of Object.entries(route.totals))
        rings[name] = (this.rings[name] || 0) / (total * this.laps);
      return {timeS: s.t || 0, meanMps: !this.gap && s.t > 0 ? this.distance / s.t : null,
        peakMps: this.peak, distanceM: this.distance, progress: clamp(s.lap_progress || 0, 0, this.laps) / this.laps,
        coverage: route ? this.gateCount / (route.gates.length * this.laps) : null,
        inside: route && n ? this.inLane / n : null, maxCenterM: route && n ? this.maxCenter : null,
        rings, traceContinuous: !this.gap, samples: n,
        gatesHit: this.gateCount, gatesTotal: route ? route.gates.length * this.laps : 0};
    }
    finish(status, reason) {
      if (this.record.status !== 'recording') return;
      const s = this.last || {}, r = this.record;
      if (numeric(s.x) && numeric(s.y) && numeric(s.t)) {
        const prev = this.path.at(-1), adjacent = !!prev && s.t - prev[0] <= traceStep + 1e-7;
        if (!adjacent) this.gap = true;
        this.point(s.t, s.x, s.y, adjacent);
      } else this.gap = true;
      r.status = status; r.endedAt = stamp(); r.fault = s.fault || null;
      r.reason = String(reason || s.controller_error || (s.fault ? s.fault_label : '') || '');
      r.eligible = !!(r.goal && terminal.has(status) && !this.gap && !r.mixed && s.t > 0 && s.fault !== 6 && s.fault !== 7);
      const m = this.metrics(), end = this.route?.end;
      r.qualified = !!(r.eligible && status === 'passed' && m.coverage === 1 && m.inside === 1 &&
        ringNames.every(name => m.rings[name] === 1) && Math.hypot(s.x - end[0], s.y - end[1]) <= this.half + .01 &&
        m.peakMps >= targetSpeed * .98 && m.peakMps <= targetSpeed * 1.02);
      if (r.goal && !r.qualified && status === 'passed') {
        const detail = [];
        if (r.mixed) detail.push('中途改参，不参与排名');
        if (this.gap) detail.push('轨迹缺样，无法核实完整路线');
        else {
          if (m.coverage !== 1) {
            const missing = ringNames.filter(name => m.rings[name] !== 1);
            detail.push(`有序检查线 ${m.gatesHit}/${m.gatesTotal}${missing.length ? '，未核实走全：' + missing.join('、') : ''}`);
          }
          if (m.inside !== 1) detail.push(`车心越过白道边缘，最大偏离 ${m.maxCenterM.toFixed(3)} m`);
          if (Math.hypot(s.x - end[0], s.y - end[1]) > this.half + .01) detail.push('终点处未观测到车心');
          if (m.peakMps < targetSpeed * .98 || m.peakMps > targetSpeed * 1.02)
            detail.push(`实测峰值 ${m.peakMps.toFixed(2)} m/s，目标 ${targetSpeed.toFixed(2)} m/s ±2%`);
        }
        r.reason = [r.reason, ...detail].filter(Boolean).join('；');
      } else if (!r.reason && status !== 'passed') {
        r.reason = ({incomplete: '仿真报告路线未走全', collision: '发生碰撞',
          off_track: '驶离测试区', stopped: '车辆停车', timeout: '超出仿真时限'})[status] || '试跑中断';
      }
    }
    header() { return {...this.record, changes: this.record.changes.slice(), metrics: this.metrics()}; }
  }

  // Compare only the same route, firmware, launch, grip, target, etc. The only excluded
  // configuration fields are the two camera settings that this experiment is actually tuning.
  function recommend(rows, options, {explore = false} = {}) {
    const {cohort, goal} = metadata(options), cfg=options.state?.config??{}, groups = new Map();
    // The first run uses the loaded preset's optics. Only an explicit
    // exploration run tries neighbours; ordinary starts use the UI settings.
    const seed=[cfg.camera_pitch_deg??45,cfg.camera_hfov_deg??75];
    const pair = r => [r.config.camera_pitch_deg, r.config.camera_hfov_deg];
    const candidates = goal ? rows.filter(r => r.eligible && !r.mixed && r.cohort === cohort) : [];
    for (const r of candidates) {
      const key = pair(r).join(',');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    const aggregate = [...groups.values()].map(runs => {
      const wins = runs.filter(r => r.qualified);
      return {rate: wins.length / runs.length, wins, runs, pair: pair(runs[0]),
        time: wins.length ? median(wins.map(r => r.metrics.timeS)) : Infinity,
        error: median((wins.length ? wins : runs).map(r => r.metrics.maxCenterM ?? Infinity)),
        progress: median(runs.map(r => r.metrics.coverage || 0))};
    }).sort((a, b) => b.rate - a.rate || a.time - b.time || b.progress - a.progress ||
      a.error - b.error || b.runs.length - a.runs.length);
    const top = aggregate[0], best = top?.wins.length ? [...top.wins].sort((a, b) =>
      a.metrics.timeS - b.metrics.timeS || a.metrics.maxCenterM - b.metrics.maxCenterM)[0] : null;
    const out = (p, reason) => ({camera_pitch_deg: p[0], camera_hfov_deg: p[1], reason, trials: candidates.length, best});
    if (!goal) return out(seed, `当前工况不属于地图 2 的 ${targetSpeed} m/s 训练`);
    if (!explore) return best ? out(pair(best), '采用可比记录中达标率优先、用时较短的参数') :
      out(seed, '此工况还没有达标记录，采用初始参数');
    if (!groups.has(seed.join(','))) return out(seed, '先测初始参数，建立可比成绩');
    // Search around the strongest measured result; on failure, ordered course coverage
    // is the signal. Coarse neighbours precede fine adjustments. Bounds are deliberate.
    const center = top?.pair || seed, [p, f] = center;
    const grid = [];
    for (let dp=-4;dp<=4;dp++)
      for (let df=-6;df<=6;df+=2) grid.push([seed[0]+dp,seed[1]+df]);
    const dist = ([a, b]) => Math.abs(a - p) + Math.abs(b - f) / 2;
    grid.sort((a, b) => dist(a) - dist(b));
    const neighbours = [[-2, 0], [2, 0], [0, -4], [0, 4], [-1, 0], [1, 0], [0, -2], [0, 2]]
      .map(([a, b]) => [p + a, f + b]);
    for (const q of [...neighbours, ...grid]) {
      if (Number.isInteger(q[0]) && q[0]>=10 && q[0]<=65 && Math.abs(q[0]-seed[0])<=4 &&
          Number.isInteger(q[1]) && q[1]>=40 && q[1]<=150 && Math.abs(q[1]-seed[1])<=6 &&
          (q[1]-seed[1])%2===0 && !groups.has(q.join(','))) {
        return out(q, best ? '在已达标参数附近试一个未测组合' : '从已测成绩中走得最远的组合附近继续试');
      }
    }
    return best ? out(pair(best), '候选参数已测完，复测达标组合') : out(seed, '候选参数已测完，尚无达标组合');
  }

  const getAll = (db, store) => new Promise((resolve, reject) => {
    const request = db.transaction(store).objectStore(store).getAll();
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
  function readArchive(db) {
    return new Promise((resolve, reject) => {
      // Concurrent tabs may be committing a lap. Read its header and points at the same revision.
      const tx = db.transaction(['runs', 'paths'], 'readonly');
      const runs = tx.objectStore('runs').getAll(), paths = tx.objectStore('paths').getAll();
      tx.oncomplete = () => resolve([runs.result, paths.result]);
      tx.onerror = tx.onabort = () => reject(tx.error || Error('读取历史轨迹已中止'));
    });
  }
  function persist(db, header, start, points) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['runs', 'paths'], 'readwrite');
      tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(tx.error || Error('写入已中止'));
      tx.objectStore('runs').put(header);
      if (points.length) tx.objectStore('paths').put({id: header.id, start, points});
    });
  }

  const oldName = 'gatecar-vision-journal-v1';
  async function projectRequest(payload) {
    const body = JSON.stringify(payload);
    const r = await fetch('/api/workspace/journal', {method:'POST', headers:{'Content-Type':'application/json'}, body,
      // Normal checkpoints are only ~50 new samples. Let the last one finish on navigation.
      keepalive: payload.op === 'save' && body.length < 15000});
    const result = await r.json().catch(()=>null);
    if (!r.ok || !result) throw Error(result?.error || `项目记录服务不可用（HTTP ${r.status}），请重新启动仿真服务。`);
    return result;
  }
  async function openLegacy(idb) {
    if (!idb) return null;
    // Opening a nonexistent IDB creates a browser-profile database. Look it up first.
    if (typeof idb.databases !== 'function') throw Error('此浏览器不能只读枚举旧记录库，未尝试创建浏览器数据库');
    if (!(await idb.databases()).some(b=>b.name===oldName)) return null;
    return new Promise((resolve,reject)=>{
      const r = idb.open(oldName);let finished=false;
      const end=(callback,value)=>{if(!finished){finished=true;clearTimeout(timer);callback(value);}};
      const timer=setTimeout(()=>end(reject,Error('旧发车记录库正被其他页面占用，可在下次打开时重试')),10000);
      // The user might remove the database between enumerate and open.
      r.onupgradeneeded=()=>r.transaction.abort();
      r.onerror=()=>end(reject,r.error);
      r.onblocked=()=>end(reject,Error('其他页面阻止了旧发车记录迁移'));
      r.onsuccess=()=>{if(finished)r.result.close();else end(resolve,r.result);};
    });
  }
  function exact(a,b){
    if(a===b)return true;
    if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
    if(Array.isArray(a))return a.length===b.length && a.every((v,i)=>exact(v,b[i]));
    const keys=Object.keys(a);
    return keys.length===Object.keys(b).length && keys.every(k=>Object.hasOwn(b,k)&&exact(a[k],b[k]));
  }
  function oldChunks(id, payload){return payload.filter(x=>x.id===id).sort((a,b)=>a.start-b.start);}
  function legacyPoints(header,chunks){
    const points=[];
    for(const chunk of chunks){
      if(chunk.start!==points.length||!Array.isArray(chunk.points))throw Error('旧轨迹存在缺块');
      for(const p of chunk.points)points.push(p);
    }
    if(points.length!==header.metrics?.samples)throw Error('旧轨迹的点数与发车记录不一致');
    return points;
  }
  // All compound keys starting with this exact string, including malformed old offsets.
  function since(id,range){return range?.bound([id],[id+'\0'],false,true);}
  function readLegacyRun(db,id,range) {
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(['runs','paths'],'readonly');
      const h=tx.objectStore('runs').get(id);
      const c=tx.objectStore('paths').getAll(since(id,range));
      tx.onerror=tx.onabort=()=>reject(tx.error || Error('旧记录读取中断'));
      tx.oncomplete=()=>{
        try {
          const header=h.result;if (!header) return resolve(null);
          resolve({header,points:legacyPoints(header,oldChunks(id,c.result))});
        } catch(e){ reject(e); }
      };
    });
  }
  function releaseVerified(db,id,range,verified){
    // A separate, older tab could append between the disk read-back and here.
    // Keep this compare-and-delete entirely inside one browser transaction.
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(['runs','paths'],'readwrite'),runs=tx.objectStore('runs'),paths=tx.objectStore('paths');
      const h=runs.get(id),c=paths.getAll(since(id,range));
      let left=2,removed=false,failure;
      function seen(){
        if(--left)return;
        try{
          const chunks=oldChunks(id,c.result);
          if(!h.result&&!chunks.length){removed=true;return;} // already handled by a concurrent tab
          if(!exact(h.result,verified.header)||!exact(legacyPoints(h.result,chunks),verified.points))return;
          for(const chunk of chunks)paths.delete([id,chunk.start]);
          runs.delete(id);removed=true;
        }catch(e){failure=e;tx.abort();}
      }
      h.onsuccess=c.onsuccess=seen;
      tx.oncomplete=()=>resolve(removed);
      tx.onerror=tx.onabort=()=>reject(failure||tx.error||Error('清理已迁入的旧轨迹时中断'));
    });
  }
  async function migrateLegacy(idb, range, project, snapshot) {
    const db=await openLegacy(idb);
    if(!db)return;
    try {
      const existing=new Map(snapshot.rows.map(h=>[h.id,h])), imported=new Set(snapshot.imported||[]);
      const failures=[];
      for(const h of await getAll(db,'runs')) {
        const old=existing.get(h.id);
        try {
          const run=await readLegacyRun(db,h.id,range);
          if(!run)continue;
          if(!old || (imported.has(h.id) && old.status==='recording' &&
             (old.metrics?.samples<run.points.length || old.checkpointAt<run.header.checkpointAt || run.header.status!=='recording'))){
            const ack=await project({op:'import',...run});
            if(ack.id!==h.id || !Number.isInteger(ack.samples) || (ack.imported&&ack.samples!==run.points.length))
              throw Error('项目目录没有确认接收整条记录');
          }
          const back=await project({op:'read',id:h.id});
          if(!exact(back.header,run.header)||!exact(back.points,run.points))throw Error('项目副本与旧记录不一致');
          if(!await releaseVerified(db,h.id,range,back))throw Error('旧页面正在更新这条记录');
        } catch(e){failures.push(`${h.startedAt}：${e.message}`);}
      }
      if(failures.length)throw Error(`${failures.length} 条仍保留在浏览器，${failures[0]}`);
    } finally { db.close(); }
  }

  class Journal {
    constructor(options) {
      this.options = options; this.db = null; this.pending = new Map(); this.current = null;
      this.lastFinished = null;
      this.storageStatus = 'opening'; this.storageError = null; this.migrationWarning=null; this.queue = Promise.resolve();
      this.cached = new Map();
      this.project = 'indexedDB' in options ? null : (options.projectRequest || projectRequest);
      let storageOpened;
      this.available=new Promise(resolve=>{storageOpened=resolve;});
      this.ready = Promise.resolve().then(async () => {
        if(this.project){
          const snapshot=await this.project({op:'list'});
          if(!Array.isArray(snapshot?.rows))throw Error('项目发车记录服务没有返回有效列表');
          this.cacheRows(snapshot.rows);this.storageStatus='persistent';storageOpened();
          try {
            const idb='legacyIndexedDB' in options ? options.legacyIndexedDB : globalThis.indexedDB;
            await migrateLegacy(idb,options.keyRange||globalThis.IDBKeyRange,this.project,snapshot);
          } catch(e) {
            this.migrationWarning=`旧发车记录未全部迁移或清理（${e.message}），新发车仍写入项目目录。`;
            options.onMigrationWarning?.(this.migrationWarning);
          }
          return;
        }
        // Explicit adapter injection is for isolated tests only.
        await new Promise((resolve, reject) => {
        const idb = options.indexedDB;
        if (!idb) throw Error('浏览器未提供 IndexedDB');
        const request = idb.open(oldName, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          db.createObjectStore('runs', {keyPath: 'id'});
          db.createObjectStore('paths', {keyPath: ['id', 'start']});
        };
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(Error('其他页面阻止了记录库打开'));
        request.onsuccess = () => {
          if (this.storageStatus === 'memory') { request.result.close(); return; }
          this.db = request.result;
          this.db.onversionchange = () => {
            this.db.close(); this.db = null; this.storageFailure(Error('记录库版本已变更，请刷新页面'));
          };
          this.storageStatus = 'persistent'; resolve();
        };
        });
      }).catch(e => this.storageFailure(e)).finally(storageOpened);
    }
    cacheRows(rows){this.cached=new Map(rows.map(h=>[h.id,h]));}
    storageFailure(e) {
      this.storageStatus = 'memory';
      const text = `发车记录未能持久保存到项目目录（${e?.message || e}）。新记录只留在此页面，离开可能丢失。`;
      if (this.storageError !== text) { this.storageError = text; this.options.onError?.(text); }
    }
    get active() { return this.current?.header() || null; }
    begin(options) {
      if (this.current || options.state?.config?.mode !== 'vision') return this.active;
      const a = new Attempt(options); this.current = a; this.lastFinished = null; this.pending.set(a.record.id, a);
      this.save(a); this.options.onChange?.(); return this.active;
    }
    observe(state) {
      const a = this.current;
      if (!a) return;
      a.observe(state);
      if (terminal.has(state.status)) { this.end(state.status); return; }
      if (state.t - a.lastCheckpoint >= 1) this.save(a);
    }
    changed(reason, values) {
      if (this.current) { this.current.changed(reason, values); this.save(this.current); this.options.onChange?.(); }
    }
    stop(reason = '手动中断') { this.end('interrupted', reason); }
    end(status, reason) {
      const a = this.current;
      if (!a) return;
      a.finish(status, reason); this.current = null;
      this.save(a); this.lastFinished = a.header(); this.options.onChange?.();
    }
    save(a) {
      a.record.checkpointAt = stamp(); a.lastCheckpoint = a.last?.t || 0;
      const header = a.header(), start = a.written, points = a.path.slice(start);
      // New transactions contain appended points only. The header and that chunk commit
      // atomically, so a hard refresh cannot leave behind a passing row with a partial path.
      a.written = a.path.length;
      this.queue = this.queue.then(async () => {
        await this.available;  // New checkpoints need not wait for an old browser archive to finish moving.
        if (this.storageStatus !== 'persistent') return;
        if(this.project){
          const ack=await this.project({op:'save',header,start,points});
          if(ack?.id!==header.id || !Number.isInteger(ack.samples) || ack.samples<start+points.length)
            throw Error('项目目录未确认保存发车轨迹');
          this.cached.set(header.id,header);
        }else await persist(this.db, header, start, points);
        if (header.status !== 'recording') this.pending.delete(header.id);
      }).catch(e => this.storageFailure(e));
    }
    async flush() { await this.ready; await this.queue; }
    async list() {
      await this.flush();
      let rows = [...this.cached.values()];
      if (this.project && this.storageStatus==='persistent') try {
        const result=await this.project({op:'list'});rows=result.rows;this.cacheRows(rows);
      } catch (e) { this.storageFailure(e); }
      else if (this.db) try { rows = await getAll(this.db, 'runs'); } catch (e) { this.storageFailure(e); }
      const map = new Map(rows.map(r => [r.id, r]));
      for (const [id, a] of this.pending) map.set(id, a.header());
      return [...map.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id));
    }
    async exportData() {
      await this.flush();
      let rows = [], chunks = [];
      if (this.project) try {
        ({rows,chunks}=await this.project({op:'archive'}));
        if(!Array.isArray(rows)||!Array.isArray(chunks))throw Error('项目记录库未返回完整轨迹');
        this.cacheRows(rows);
      } catch (e) {
        this.storageFailure(e);
        // Never report a partial archive as a successful export of known history.
        if([...this.cached.keys()].some(id=>!this.pending.has(id)) || !this.pending.size)
          throw Error('读取项目中的历史记录失败，未导出不完整记录。');
        rows=[];chunks=[];
      }
      else if (this.db) try { [rows, chunks] = await readArchive(this.db); } catch (e) {
        this.storageFailure(e);
        if (!this.pending.size) throw Error('历史记录库读取失败，未能导出完整记录。');
      }
      const byId = new Map(rows.map(r => [r.id, {...r, trajectory: []}]));
      for (const c of chunks.sort((a, b) => a.start - b.start)) {
        const row = byId.get(c.id); if (row) for (const p of c.points) row.trajectory.push(p);
      }
      for (const [id, a] of this.pending) byId.set(id, {...a.header(), trajectory: a.path.slice()});
      return {schemaVersion, exportedAt: stamp(), units: {trajectory: ['t_s', 'x_m', 'y_m'], speed: 'm/s',
        lastVisionElement: '最后一次相机算法上报的元素', lastCourseElement: '仿真裁判定位的最后一段赛道',
        coverage: '地图 2 有序检查线通过比例 (0..1)', inside: '地图 2 车心在白道内的样本比例 (0..1)'},
      storageWarning: [this.storageError,this.migrationWarning].filter(Boolean).join(' ') || null,
      runs: [...byId.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id))};
    }
  }
  return {create: (options = {}) => new Journal(options), recommend, targetSpeed};
});
