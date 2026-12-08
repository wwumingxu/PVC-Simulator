import {TRACK_BLUE,zebraOffsets} from './pvc-scene.js';

const ROAD = '#f5f5f7';
const LONG_EDGE = 2048;

function boardExtent(map, roadWidth) {
  const board = map.source?.board_m;
  if (board?.length === 2 && board.every(n => Number.isFinite(n) && n > 0)) {
    const [w, h] = board;
    const [cx, cy] = map.source.board_centre_m ?? [w / 2, h / 2];
    return [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const paths = map.boundary_rings ?? [map.points ?? []];
  for (const path of [...paths, map.room ?? []]) {
    for (const [x, y] of path) {
      x0 = Math.min(x0, x); y0 = Math.min(y0, y);
      x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
  }
  if (!Number.isFinite(x0)) throw new Error('赛道缺少可导出的路面。');
  const margin = roadWidth / 2 + .3;
  return [x0 - margin, y0 - margin, x1 + margin, y1 + margin];
}

function addRing(ctx, ring) {
  if (!ring.length) return;
  ctx.moveTo(...ring[0]);
  for (let i = 1; i < ring.length; i++) ctx.lineTo(...ring[i]);
  ctx.closePath();
}

function drawCentreline(ctx, map, settings, width) {
  const points = map.points;
  const gap = settings.gap_length ?? 0;
  const gate = map.gate;
  const tx = Math.cos(gate?.heading ?? 0), ty = Math.sin(gate?.heading ?? 0);
  ctx.beginPath();
  let connect = false;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (gap > 0 && gate) {
      // Use the same segment-midpoint test as the simulator mesh at an interruption.
      const x = (a[0] + b[0]) / 2 - gate.centre[0];
      const y = (a[1] + b[1]) / 2 - gate.centre[1];
      if (Math.abs(x * tx + y * ty) < gap / 2 && Math.abs(y * tx - x * ty) < .26) {
        connect = false;
        continue;
      }
    }
    if (!connect) ctx.moveTo(...a);
    ctx.lineTo(...b);
    connect = true;
  }
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = ROAD;
  ctx.stroke();
}

function drawFeatures(ctx, map) {
  for (const f of map.features ?? []) {
    if (!['ramp', 'brick', 'obstacle', 'zebra'].includes(f.kind)) continue;
    ctx.save();
    ctx.translate(...f.centre);
    ctx.rotate(f.heading ?? 0);
    if (f.kind === 'zebra') {
      ctx.fillStyle = f.color;
      for (const offset of zebraOffsets(f)) ctx.fillRect(-f.length/2,offset-f.stripe_width/2,f.length,f.stripe_width);
      ctx.restore();
      continue;
    }
    if (f.kind === 'ramp') {
      const gradient = ctx.createLinearGradient(-f.length / 2, 0, f.length / 2, 0);
      const run = (f.length - (f.platform ?? 0)) / (2 * f.length);
      gradient.addColorStop(0, '#ccd0d6');
      gradient.addColorStop(run, ROAD);
      gradient.addColorStop(1 - run, ROAD);
      gradient.addColorStop(1, '#ccd0d6');
      ctx.fillStyle = gradient;
    } else {
      ctx.fillStyle = f.color ?? (f.kind === 'brick' ? '#ae5039' : '#5e6570');
    }
    ctx.fillRect(-f.length / 2, -f.width / 2, f.length, f.width);
    ctx.restore();
  }
}

function drawStart(ctx, map, roadWidth) {
  if (!['closed', 'reference_2026', 'room'].includes(map.kind)) return;
  const marker = map.markers?.find(m => m.name === '起终点');
  if (!marker) return;
  const reference = map.kind === 'reference_2026';
  const room = map.kind === 'room';
  const count = room ? 8 : reference ? 11 : 7;
  const spacing = room ? .035 : reference ? .025 : .05;
  const width = room ? .0175 : reference ? .018 : .05;
  ctx.save();
  ctx.translate(...(reference ? map.points[0] : [marker.x, marker.y]));
  if (reference) ctx.rotate(Math.PI / 2);
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = room ? TRACK_BLUE : i % 2 ? '#1263c6' : ROAD;
    ctx.fillRect((i - (count - 1) / 2) * spacing - width / 2, -roadWidth / 2, width, roadWidth);
  }
  ctx.restore();
}

// Course payloads use metres with +Y pointing up. The board, lanes, holes and
// fixtures all use this one transform, independent of the interactive camera.
export async function renderTrackPng(map, settings = {}) {
  if (!map) throw new Error('请先选择赛道。');
  const width = settings.road_width ?? .45;
  const [x0, y0, x1, y1] = boardExtent(map, width);
  const scale = LONG_EDGE / Math.max(x1 - x0, y1 - y0);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round((x1 - x0) * scale));
  canvas.height = Math.max(1, Math.round((y1 - y0) * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器无法生成赛道图。');
  ctx.fillStyle = TRACK_BLUE;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale, 0, 0, -scale, -x0 * scale, y1 * scale);
  if (map.room?.length) {
    ctx.beginPath();
    addRing(ctx, map.room);
    ctx.strokeStyle = '#8c9da5';
    ctx.lineWidth = 1.5 / scale;
    ctx.stroke();
  }
  const polygons = map.road_polygons ?? (map.road_polygon ? [map.road_polygon] :
    map.boundary_rings ? [map.boundary_rings] : null);
  if (polygons) {
    ctx.fillStyle = ROAD;
    for (const rings of polygons) {
      ctx.beginPath();
      for (const ring of rings) addRing(ctx, ring);
      ctx.fill('evenodd');
    }
  } else {
    drawCentreline(ctx, map, settings, width);
  }
  drawStart(ctx, map, width);
  drawFeatures(ctx, map);
  if (settings.mode === 'gate') {
    const gates = map.gates ?? (map.gate ? [map.gate] : []);
    const span = settings.gate_width ?? .6;
    for (const gate of gates) {
      ctx.save();
      ctx.translate(...gate.centre);
      ctx.rotate(gate.heading);
      ctx.fillStyle = '#19828c';
      ctx.fillRect(-.012, -span / 2, .024, span);
      ctx.restore();
    }
  }
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (blob) resolve(blob);
    else reject(new Error('浏览器生成 PNG 失败。'));
  }, 'image/png'));
}
