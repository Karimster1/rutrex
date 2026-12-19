/* Pdal — clip animado de la ruta (video vertical 9:16 para redes sociales) */
'use strict';

const CLIP = { W: 720, H: 1280, INTRO: 1800, DRAW: 8000, HOLD: 2000, ZOOM: 2000, FPS: 30 };   // 11,8 s, o 13,8 s con el zoom a la velocidad máxima
let clipState = null;   // {ride, canvas, blob, mime, raf, recording}

function clipUI() {
  if ($('clipModal')) return;
  document.body.insertAdjacentHTML('beforeend', `
  <div id="clipModal" class="clip-modal" hidden>
    <div class="clip-box">
      <canvas id="clipCanvas" width="${CLIP.W}" height="${CLIP.H}"></canvas>
      <div id="clipStatus" class="clip-status"></div>
      <div class="clip-actions">
        <button id="clipSave" class="btn go" disabled>⤓ Guardar video</button>
        <button id="clipShare" class="btn ghost" disabled>Compartir</button>
      </div>
      <div class="clip-actions">
        <button id="clipReplay" class="btn ghost">↻ Repetir</button>
        <button id="clipMode" class="btn ghost"></button>
        <button id="clipClose" class="btn ghost">Cerrar</button>
      </div>
    </div>
  </div>`);
  $('clipClose').onclick = closeClip;
  $('clipReplay').onclick = () => playClip(false);
  $('clipMode').onclick = () => { const r = clipState && clipState.ride; if (!r) return; S.clip3d = !S.clip3d; saveSettings(); openClip(r); };
  $('clipSave').onclick = () => saveClip(false);
  $('clipShare').onclick = () => saveClip(true);
}

// ---- proyección Web Mercator ----
const mercX = (lon, z) => (lon + 180) / 360 * 256 * 2 ** z;
const mercY = (lat, z) => { const s = Math.sin(lat * Math.PI / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 256 * 2 ** z; };

function loadTile(z, x, y) { const n = 2 ** z; return loadImg(`https://tile.openstreetmap.org/${z}/${((x % n) + n) % n}/${y}.png`); }
function loadImg(src) {
  return new Promise(res => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const t = setTimeout(() => res(null), 6000);
    img.onload = () => { clearTimeout(t); res(img); };
    img.onerror = () => { clearTimeout(t); res(null); };
    img.src = src;
  });
}

// T = terreno 3D ya preparado (terrain.js); sin él, el clip usa el mapa plano
async function prepareClip(r, T) {
  const { W, H } = CLIP, pts = r.points.filter(p => p.lat != null);
  // zona del mapa donde debe caber la ruta
  const box = { x: 70, y: 400, w: W - 140, h: 500 };
  const ext = (f, k) => pts.reduce((a, p) => f(a, p[k]), pts[0][k]);
  const la0 = ext(Math.min, 'lat'), la1 = ext(Math.max, 'lat'), lo0 = ext(Math.min, 'lon'), lo1 = ext(Math.max, 'lon');
  let z = 17;
  while (z > 3 && (mercX(lo1, z) - mercX(lo0, z) > box.w || mercY(la0, z) - mercY(la1, z) > box.h)) z--;
  // zoom fraccionario: la ruta llena el recuadro (hasta 2× el tamaño de la tesela)
  const sc = Math.min(2, box.w / Math.max(1, mercX(lo1, z) - mercX(lo0, z)), box.h / Math.max(1, mercY(la0, z) - mercY(la1, z)));
  const TS = 256 * sc;
  const cx = (mercX(lo0, z) + mercX(lo1, z)) / 2 * sc, cy = (mercY(la0, z) + mercY(la1, z)) / 2 * sc;
  const ox = cx - (box.x + box.w / 2), oy = cy - (box.y + box.h / 2);
  const proj = pts.map(p => ({ x: mercX(p.lon, z) * sc - ox, y: mercY(p.lat, z) * sc - oy, d: p.d, g: p.g, ele: p.ele, s: p.s, lat: p.lat, lon: p.lon }));
  // teselas que cubren todo el lienzo
  const tiles = [], tx0 = Math.floor(ox / TS), tx1 = Math.floor((ox + W) / TS), ty0 = Math.floor(oy / TS), ty1 = Math.floor((oy + H) / TS);
  if (!T) for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    if (ty < 0 || ty >= 2 ** z) continue;
    tiles.push(loadTile(z, tx, ty).then(img => ({ img, x: tx * TS - ox, y: ty * TS - oy })));
  }
  const loaded = (await Promise.all(tiles)).filter(t => t.img);
  // fondo del mapa ya oscurecido, dibujado una sola vez
  const bg = document.createElement('canvas'); bg.width = W; bg.height = H;
  let b = bg.getContext('2d');
  b.fillStyle = '#141a20'; b.fillRect(0, 0, W, H);
  if (T) {                                                                 // cielo de atardecer detrás de los cerros
    const sky = b.createLinearGradient(0, 180, 0, 900);
    sky.addColorStop(0, '#0b1018'); sky.addColorStop(.28, '#1a1f2b'); sky.addColorStop(.42, '#4a2a20'); sky.addColorStop(.5, '#241b1c'); sky.addColorStop(1, '#0f1216');
    b.fillStyle = sky; b.fillRect(0, 0, W, H);
  } else if (loaded.length) {
    b.filter = 'invert(0.92) hue-rotate(180deg) brightness(0.62) contrast(0.95) saturate(0.4)';
    loaded.forEach(t => b.drawImage(t.img, t.x, t.y, TS + 0.5, TS + 0.5));
    b.filter = 'none';
  } else {
    b.strokeStyle = '#1f2830'; b.lineWidth = 1;
    for (let i = 0; i < W; i += 48) { b.beginPath(); b.moveTo(i, 0); b.lineTo(i, H); b.stroke(); }
    for (let i = 0; i < H; i += 48) { b.beginPath(); b.moveTo(0, i); b.lineTo(W, i); b.stroke(); }
  }
  // velos para que se lean los textos; en 3D van en una capa aparte, sobre el terreno
  const over = T && document.createElement('canvas');
  if (T) { over.width = W; over.height = H; b = over.getContext('2d'); }
  let gr = b.createLinearGradient(0, 0, 0, 420); gr.addColorStop(0, 'rgba(15,18,22,.97)'); gr.addColorStop(.75, 'rgba(15,18,22,.85)'); gr.addColorStop(1, 'rgba(15,18,22,0)');
  b.fillStyle = gr; b.fillRect(0, 0, W, 420);
  gr = b.createLinearGradient(0, 900, 0, H); gr.addColorStop(0, 'rgba(15,18,22,0)'); gr.addColorStop(.3, 'rgba(15,18,22,.88)'); gr.addColorStop(1, 'rgba(15,18,22,.98)');
  b.fillStyle = gr; b.fillRect(0, 900, W, H - 900);
  // desnivel acumulado por punto (misma histéresis de 3 m que la grabación), escalado al total guardado
  const cum = []; let ref = null, g = 0;
  proj.forEach(p => { if (p.ele != null) { if (ref == null) ref = p.ele; if (p.ele - ref >= 3) { g += p.ele - ref; ref = p.ele; } else if (ref - p.ele >= 3) ref = p.ele; } cum.push(g); });
  const k = g > 0 ? r.gain / g : 0;
  const logo = new Image(); logo.src = 'icon.svg';
  await new Promise(res => { logo.onload = logo.onerror = res; setTimeout(res, 1500); });
  const step = Math.max(1, r.dist / 700), path = [];
  proj.forEach((p, j) => { const q = path[path.length - 1]; if (!q || p.g !== q.g || p.d - q.d >= step || j === proj.length - 1) path.push(p); });
  if (T) attachRoute(T, path);
  return { proj, path, bg, T, over, cum: cum.map(v => v * k), logo, mapOk: !!T || loaded.length > 0, boost: topSpeed(r), cps: checkpointsOf(r) };
}

// ---------- efectos: estela eléctrica + ruta carbonizada ----------
const hash = n => { const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); };
const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;
const mix = (a, b, t) => a + (b - a) * t;
const rgb = (c1, c2, t) => `rgb(${Math.round(mix(c1[0], c2[0], t))},${Math.round(mix(c1[1], c2[1], t))},${Math.round(mix(c1[2], c2[2], t))})`;
const clipD = (t, total) => easeInOut(clamp01(t / CLIP.DRAW)) * total;
function pointAt(path, D) {
  let lo = 0, hi = path.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (path[m].d < D) lo = m; else hi = m; }
  const a = path[lo], b = path[hi], f = b.d > a.d ? clamp01((D - a.d) / (b.d - a.d)) : 0;
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, i: hi, dx: b.x - a.x, dy: b.y - a.y };
}
function drawRouteFx(g, P, total, tMs, noHead) {
  const pts = P.path, n = pts.length, D = clipD(tMs, total), done = tMs >= CLIP.DRAW, since = tMs - CLIP.DRAW;
  const L = Math.max(total * 0.1, 100);                         // largo de la estela (m)
  const burnEnd = done ? total : Math.max(0, D - L * 0.35);      // lo que ya quedó quemado
  const cool = total * 0.3;                                     // distancia en que la brasa se enfría
  g.lineJoin = g.lineCap = 'round';
  // 0) ruta por recorrer: apenas insinuada
  g.beginPath(); for (let j = 0; j < n; j++) { const p = pts[j]; (j && p.g === pts[j - 1].g && !(p.hid && pts[j - 1].hid)) ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y); }
  g.setLineDash([2, 10]); g.strokeStyle = 'rgba(200,225,255,.22)'; g.lineWidth = 3; g.stroke(); g.setLineDash([]);
  // 1) ruta carbonizada: carbón, grietas y brasas que se enfrían
  const seg = (from, to, fn) => { for (let j = 1; j < n; j++) { const a = pts[j - 1], b = pts[j]; if (b.g !== a.g || b.d > to || b.d < from || (a.hid && b.hid)) continue; fn(a, b, j); } };
  const strokeAll = (to, style, w, blur, col) => {
    g.beginPath(); seg(0, to, (a, b) => { g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); });
    g.strokeStyle = style; g.lineWidth = w; g.shadowBlur = blur || 0; g.shadowColor = col || 'transparent'; g.stroke(); g.shadowBlur = 0;
  };
  if (burnEnd > 0) {
    strokeAll(burnEnd, 'rgba(8,5,4,.95)', 22);                 // carbón
    strokeAll(burnEnd, '#2a1810', 13);                            // costra
    // brasas: por tramos según "calor" (recién quemado = naranjo brillante, viejo = rojo oscuro)
    const buckets = 7;
    for (let k = 0; k < buckets; k++) {
      const h0 = k / buckets, h1 = (k + 1) / buckets, heatMid = (h0 + h1) / 2;
      g.beginPath(); let any = false;
      seg(0, burnEnd, (a, b) => {
        const heat = done ? clamp01(0.35 - since / 6000 + 0.25 * (b.d / total)) : clamp01(1 - (burnEnd - b.d) / cool);
        if (heat >= h0 && (heat < h1 || (k === buckets - 1 && heat >= h1))) { g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); any = true; }
      });
      if (!any) continue;
      const flick = 0.85 + 0.15 * Math.sin(tMs / 70 + k * 1.7);
      g.strokeStyle = heatMid > 0.5 ? rgb([255, 90, 20], [255, 214, 120], (heatMid - 0.5) * 2) : rgb([70, 18, 8], [255, 90, 20], heatMid * 2);
      g.globalAlpha = (0.45 + 0.55 * heatMid) * flick;
      g.lineWidth = 2.5 + 7 * heatMid; g.shadowColor = heatMid > 0.6 ? '#ff9a2a' : '#ff4a10'; g.shadowBlur = 6 + 30 * heatMid; g.stroke();
      g.shadowBlur = 0; g.globalAlpha = 1;
    }
    // grietas incandescentes y chispas de brasa sobre el carbón
    seg(0, burnEnd, (a, b, j) => {
      const heat = done ? 0.3 : clamp01(1 - (burnEnd - b.d) / cool);
      if (hash(j) < 0.6) {
        const fl = 0.5 + 0.5 * Math.sin(tMs / (60 + 90 * hash(j + 3)) + j);
        const side = (hash(j + 7) - 0.5) * 9, len = Math.hypot(b.x - a.x, b.y - a.y) || 1, nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len;
        g.fillStyle = `rgba(255,${Math.round(120 + 100 * heat)},40,${(0.25 + 0.75 * heat) * fl})`;
        g.beginPath(); g.arc(a.x + nx * side, a.y + ny * side, 1.2 + 2.6 * hash(j + 11) * (0.4 + heat), 0, 7); g.fill();
      }
      if (hash(j + 19) < 0.18) { g.fillStyle = 'rgba(160,150,140,.35)'; g.fillRect(b.x + (hash(j + 5) - .5) * 12, b.y + (hash(j + 9) - .5) * 12, 1.5, 1.5); }   // ceniza
    });
    // humo tenue sobre lo recién quemado
    if (!done) for (let k = 0; k < 6; k++) {
      const age = ((tMs / 900 + hash(k)) % 1), p = pointAt(pts, Math.max(0, burnEnd - L * (0.4 + 1.6 * hash(k + 40))));
      g.fillStyle = `rgba(120,110,105,${0.10 * (1 - age)})`;
      g.beginPath(); g.arc(p.x + (hash(k + 1) - .5) * 20, p.y - age * 40, 8 + age * 22, 0, 7); g.fill();
    }
  }
  // 2) estela eléctrica azul (se desvanece al llegar)
  const fade = done ? clamp01(1 - since / 450) : 1;
  if (fade > 0 && D > 0) {
    const tail = Math.max(0, D - L), samples = 26, tp = [];
    for (let k = 0; k <= samples; k++) tp.push(pointAt(pts, tail + (D - tail) * k / samples));
    // núcleo: tramos cada vez más anchos y brillantes hacia la cabeza
    for (let k = 1; k < tp.length; k++) {
      const u = k / samples, a = tp[k - 1], b = tp[k];
      g.globalAlpha = fade * u;
      g.strokeStyle = '#1d7dff'; g.lineWidth = 6 + 16 * u; g.shadowColor = '#2fa8ff'; g.shadowBlur = 30 * u;
      g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
      g.shadowBlur = 0; g.strokeStyle = u > 0.6 ? '#ffffff' : '#9fe3ff'; g.lineWidth = 2 + 4 * u;
      g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
    }
    g.globalAlpha = 1;
    // rayos zigzagueantes alrededor de la estela (cambian ~20 veces por segundo)
    const tick = Math.floor(tMs / 50);
    for (let bolt = 0; bolt < 4; bolt++) {
      g.beginPath();
      tp.forEach((p, k) => {
        if (k % 2) return;
        const u = k / samples, len = Math.hypot(p.dx, p.dy) || 1, nx = -p.dy / len, ny = p.dx / len;
        const off = (hash(tick * 31 + bolt * 7 + k) - 0.5) * (10 + 26 * u);
        k ? g.lineTo(p.x + nx * off, p.y + ny * off) : g.moveTo(p.x + nx * off, p.y + ny * off);
      });
      g.strokeStyle = bolt % 2 ? '#d8f6ff' : '#63c7ff'; g.lineWidth = bolt % 2 ? 1.6 : 2.4;
      g.globalAlpha = fade * (0.55 + 0.45 * hash(tick + bolt)); g.shadowColor = '#4cc3ff'; g.shadowBlur = 14; g.stroke();
    }
    // ramas de rayo que saltan desde la cabeza
    const head = tp[tp.length - 1];
    for (let br = 0; br < 3; br++) {
      if (hash(tick * 5 + br) < 0.35) continue;
      let x = head.x, y = head.y, ang = hash(tick * 13 + br) * Math.PI * 2;
      g.beginPath(); g.moveTo(x, y);
      for (let s2 = 0; s2 < 4; s2++) { ang += (hash(tick * 17 + br * 5 + s2) - 0.5) * 1.6; const l = 10 + 14 * hash(tick + s2 + br); x += Math.cos(ang) * l; y += Math.sin(ang) * l; g.lineTo(x, y); }
      g.strokeStyle = '#e6faff'; g.lineWidth = 1.5; g.globalAlpha = fade * 0.9; g.stroke();
    }
    g.shadowBlur = 0; g.globalAlpha = 1;
    // chispas: nacen en la posición de la cabeza en cuadros anteriores y salen disparadas
    const dt = 1000 / CLIP.FPS;
    for (let jf = 0; jf < 16; jf++) {
      const tb = tMs - jf * dt; if (tb < 0 || tb > CLIP.DRAW) continue;
      const o = pointAt(pts, clipD(tb, total)), fr = Math.floor(tb / dt), age = jf * dt / 1000;
      for (let m = 0; m < 6; m++) {
        const sd = fr * 11 + m, ang = hash(sd) * Math.PI * 2, sp = 70 + 220 * hash(sd + 1);
        const vx = Math.cos(ang) * sp, vy = Math.sin(ang) * sp, x = o.x + vx * age, y = o.y + vy * age + 60 * age * age;
        const life = 1 - age / (0.25 + 0.3 * hash(sd + 2)); if (life <= 0) continue;
        g.strokeStyle = hash(sd + 3) < 0.5 ? '#ffffff' : '#7fd8ff'; g.globalAlpha = life * fade; g.lineWidth = 1.2 + 1.4 * hash(sd + 4);
        g.beginPath(); g.moveTo(x, y); g.lineTo(x - vx * 0.035, y - vy * 0.035); g.stroke();
      }
    }
    g.globalAlpha = 1;
    // cabeza: orbe de energía
    if (!done && !noHead) {
      const pulse = 0.8 + 0.2 * Math.sin(tMs / 45);
      const rg = g.createRadialGradient(head.x, head.y, 0, head.x, head.y, 34 * pulse);
      rg.addColorStop(0, 'rgba(255,255,255,1)'); rg.addColorStop(0.25, 'rgba(160,230,255,.95)'); rg.addColorStop(0.6, 'rgba(40,140,255,.35)'); rg.addColorStop(1, 'rgba(40,140,255,0)');
      g.fillStyle = rg; g.beginPath(); g.arc(head.x, head.y, 34 * pulse, 0, 7); g.fill();
    }
  }
  // 3) explosión de chispas al llegar a la meta + marcadores
  const last = pts[n - 1];
  if (done && since < 900) {
    for (let m = 0; m < 46; m++) {
      const ang = hash(m + 500) * Math.PI * 2, sp = 90 + 320 * hash(m + 600), a = since / 1000, life = 1 - since / (500 + 400 * hash(m + 700));
      if (life <= 0) continue;
      const x = last.x + Math.cos(ang) * sp * a, y = last.y + Math.sin(ang) * sp * a + 80 * a * a;
      g.strokeStyle = m % 3 ? '#9fe3ff' : '#ffd27a'; g.globalAlpha = life; g.lineWidth = 2;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x - Math.cos(ang) * sp * 0.04, y - Math.sin(ang) * sp * 0.04); g.stroke();
    }
    g.globalAlpha = 1;
  }
  const ring = (x, y, c) => { g.beginPath(); g.arc(x, y, 9, 0, 7); g.fillStyle = '#0d0f12'; g.fill(); g.lineWidth = 4; g.strokeStyle = c; g.stroke(); };
  ring(pts[0].x, pts[0].y, '#22c55e');
  if (done) ring(last.x, last.y, '#ff5a14');
}

function drawClipFrame(g, r, P, prog, hold, tMs = performance.now(), u = -1, ui = -1) {
  const { W, H } = CLIP, pts = P.proj, total = r.dist, D = prog * total;
  g.drawImage(P.bg, 0, 0);
  let Q = P;
  if (P.T) { Q = { path: drawTerrain(P.T, P.path, tMs) }; g.drawImage(P.T.cv, 0, 0); }
  let i = 1; while (i < pts.length - 1 && pts[i].d < D) i++;
  const zc = u >= 0 ? zoomCurve(u) : ui >= 0 ? introCurve(ui) : null, zoom = zc && zc.w > 0.002;
  drawRouteFx(g, Q, total, tMs, zoom);
  drawCheckpoints(g, P, Q, total, tMs);
  const F = zoom && drawBoostZoom(g, P, Q, total, tMs, zc);
  if (P.T) g.drawImage(P.over, 0, 0);
  if (F && u >= 0) drawAtoms(g, F, u * CLIP.ZOOM / 1000, zc.w);
  if (ui >= 0) drawCharge(g, F, ui, ui * CLIP.INTRO / 1000, zc.w, Q.path[0]);
  // cabecera
  if (P.logo.complete && P.logo.naturalWidth) g.drawImage(P.logo, 48, 52, 64, 64);
  g.fillStyle = '#eef2f6'; g.font = '800 40px system-ui, sans-serif'; g.fillText('Pdal', 128, 98);
  // quién y en qué bici, a la derecha
  const bike = r.bike || S.bike, right = (txt, y) => { txt = clipFit(g, txt, 400); g.fillText(txt, W - 48 - g.measureText(txt).width, y); };
  if (S.nick) { g.font = '700 30px system-ui, sans-serif'; right(S.nick, bike ? 78 : 95); }
  if (bike) { g.fillStyle = '#ff6a1a'; g.font = '600 24px system-ui, sans-serif'; right(bike, S.nick ? 112 : 93); g.fillStyle = '#eef2f6'; }
  g.font = '700 38px system-ui, sans-serif'; g.fillText(clipFit(g, r.name, W - 96), 48, 180);
  g.fillStyle = '#8e9aa8'; g.font = '26px system-ui, sans-serif';
  g.fillText(new Date(r.start).toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), 48, 222);
  // contadores
  const km = D / 1000 || 0, time = r.moving * prog, gain = P.cum[Math.min(i, P.cum.length - 1)] || 0;
  const avg = r.moving > 0 ? (r.dist / 1000) / (r.moving / 3600000) : 0;
  const cols = [['DISTANCIA', nf(km, 2), 'km'], ['TIEMPO', fmtTime(time), ''], [hold ? 'VEL. MEDIA' : 'DESNIVEL +', hold ? nf(avg, 1) : nf(gain), hold ? 'km/h' : 'm']];
  cols.forEach(([l, v, u], c) => {
    const x = 48 + c * 220;
    g.fillStyle = '#8e9aa8'; g.font = '600 20px system-ui, sans-serif'; g.fillText(l, x, 290);
    g.fillStyle = c === 0 ? '#ff6a1a' : '#eef2f6'; g.font = `800 ${c === 1 ? 44 : 50}px system-ui, sans-serif`; g.fillText(v, x, 344);
    if (u) { const w = g.measureText(v).width; g.fillStyle = '#8e9aa8'; g.font = '24px system-ui, sans-serif'; g.fillText(u, x + w + 6, 344); }
  });
  // perfil de altura
  const ep = pts.filter(p => p.ele != null);
  if (ep.length > 1) {
    const x0 = 48, x1 = W - 48, y0 = 1010, y1 = 1150, e0 = Math.min(...ep.map(p => p.ele)), e1 = Math.max(...ep.map(p => p.ele), e0 + 10);
    const X = d => x0 + d / (total || 1) * (x1 - x0), Y = e => y1 - (e - e0) / (e1 - e0) * (y1 - y0);
    const area = (lim, fill) => {
      g.beginPath(); g.moveTo(X(ep[0].d), y1);
      for (const p of ep) { if (p.d > lim) break; g.lineTo(X(p.d), Y(p.ele)); }
      g.lineTo(X(Math.min(lim, ep[ep.length - 1].d)), y1); g.closePath(); g.fillStyle = fill; g.fill();
    };
    area(Infinity, 'rgba(255,255,255,.08)');
    const grd = g.createLinearGradient(0, y0, 0, y1); grd.addColorStop(0, 'rgba(255,106,26,.85)'); grd.addColorStop(1, 'rgba(255,106,26,.15)');
    area(D, grd);
    g.fillStyle = '#8e9aa8'; g.font = '20px system-ui, sans-serif';
    g.fillText(`${nf(e1)} m`, x0, y0 - 10); g.fillText(`▲ ${nf(r.gain)} m · ▼ ${nf(r.loss)} m`, x1 - 230, y0 - 10);
  }
  if (P.mapOk) {                                                           // crédito que exigen las licencias de los mapas
    g.fillStyle = 'rgba(142,154,168,.55)'; g.font = '15px system-ui, sans-serif';
    const cr = '© OpenStreetMap' + (P.T ? ' · relieve Mapzen' : ''); g.fillText(cr, W - 48 - g.measureText(cr).width, H - 40);
  }
  if (!P.mapOk) { g.fillStyle = '#5d6875'; g.font = '18px system-ui'; g.fillText('(mapa no disponible sin conexión)', 48, 960); }
  if (u >= 0) drawSpeedBadge(g, P, P.boost.kmh, u, u * CLIP.ZOOM / 1000);
}

// ---------- zoom en cámara lenta a la velocidad máxima ----------
// Velocidad máxima sostenida (≥4 s): un salto del GPS de un solo punto no cuenta.
function topSpeed(r) {
  const p = (r.points || []).filter(q => q.t != null && q.d != null); let best = null;
  for (let i = 1, j = 0; i < p.length; i++) {
    if (p[i].g !== p[i - 1].g || p[i].t - p[i - 1].t > 15000) { j = i; continue; }       // pausa o corte de GPS
    while (j < i - 1 && p[i].t - p[j + 1].t >= 4000) j++;
    const dt = (p[i].t - p[j].t) / 1000; if (dt < 4 || dt > 30) continue;
    const v = (p[i].d - p[j].d) / dt * 3.6;
    if (!best || v > best.kmh) best = { kmh: v, D: (p[i].d + p[j].d) / 2 };
  }
  if (!best || best.kmh < 5 || best.kmh > 150 || !(r.dist > 0)) return null;
  if (r.maxSpd > 0) best.kmh = Math.min(best.kmh, r.maxSpd);
  best.t = Math.acos(1 - 2 * clamp01(best.D / r.dist)) / Math.PI * CLIP.DRAW;   // cuándo pasa la chispa por ahí
  return best;
}
// La ruta casi se detiene durante el zoom, frenando y acelerando de a poco (sin saltos de velocidad).
const SLOW_A = 0.12, SLOW_K = 0.03;
function slowT(x) {
  const A = SLOW_A, K = SLOW_K, ramp = y => y * (1 - (1 - K) * y / (2 * A)), r0 = ramp(A);
  if (x <= A) return CLIP.ZOOM * ramp(x);
  if (x <= 1 - A) return CLIP.ZOOM * (r0 + (x - A) * K);
  const y = Math.min(A, x - (1 - A)); return CLIP.ZOOM * (r0 + (1 - 2 * A) * K + K * y + (1 - K) * y * y / (2 * A));
}
const clipLen = P => CLIP.INTRO + CLIP.DRAW + CLIP.HOLD + (P.boost ? CLIP.ZOOM : 0);
// tiempo del video → tiempo de la ruta, y avance del zoom (u: 0..1, o −1 fuera de él)
function clipAt(P, v) {
  if (v < CLIP.INTRO) return { t: 0, u: -1, ui: v / CLIP.INTRO };            // la chispa carga energía antes de partir
  v -= CLIP.INTRO;
  const b = P.boost; if (!b || v < b.t) return { t: v, u: -1, ui: -1 };
  const e = v - b.t; if (e < CLIP.ZOOM) return { t: b.t + slowT(e / CLIP.ZOOM), u: e / CLIP.ZOOM, ui: -1 };
  return { t: v - CLIP.ZOOM + slowT(1), u: -1, ui: -1 };
}
function drawClipAt(g, r, P, v) {
  const { t, u, ui } = clipAt(P, v);
  drawClipFrame(g, r, P, easeInOut(Math.min(1, t / CLIP.DRAW)), t >= CLIP.DRAW, t, u, ui);
}
function zoomCurve(u) {
  const inn = easeInOut(clamp01(u / 0.22)), out = easeInOut(clamp01((u - 0.8) / 0.2)), w = inn * (1 - out);
  return { w, z: 1 + w * (2.5 + 0.6 * clamp01((u - 0.22) / 0.58)), rush: Math.sin(Math.PI * clamp01(u / 0.22)) + Math.sin(Math.PI * clamp01((u - 0.8) / 0.2)) };
}
const layer = (P, k) => P[k] || (P[k] = Object.assign(document.createElement('canvas'), { width: CLIP.W, height: CLIP.H }));
// El mapa se acerca a la chispa (solo la zona del mapa: cabecera y perfil quedan fijos). Devuelve dónde quedó la chispa.
function drawBoostZoom(g, P, Q, total, tMs, zc) {
  const { W, H } = CLIP, D = clipD(tMs, total), h = pointAt(Q.path, D);
  const b = D > 0 ? pointAt(Q.path, Math.max(0, D - total * 0.01)) : (q => ({ x: 2 * h.x - q.x, y: 2 * h.y - q.y }))(pointAt(Q.path, total * 0.01));   // al partir: hacia dónde va
  const L = layer(P, 'zl'), lg = L.getContext('2d');
  lg.drawImage(g.canvas, 0, 0);                                            // el cuadro ya dibujado (mapa + estela, sin textos)
  const M = layer(P, 'zm'), mg = M.getContext('2d'), { z, w } = zc;
  const F = { x: mix(h.x, W / 2, w) + (zc.jx || 0), y: mix(h.y, zc.ty || 810, w) + (zc.jy || 0) };
  mg.setTransform(1, 0, 0, 1, 0, 0); mg.globalCompositeOperation = 'source-over'; mg.globalAlpha = 1; mg.clearRect(0, 0, W, H);
  const passes = zc.rush > 0.05 ? 4 : 1;                                     // desenfoque de velocidad mientras se acerca o se aleja
  for (let k = 0; k < passes; k++) {
    const zk = z * (1 - k * 0.045 * zc.rush); mg.globalAlpha = k ? 0.32 : 1;
    mg.setTransform(zk, 0, 0, zk, F.x - h.x * zk, F.y - h.y * zk); mg.drawImage(L, 0, 0);
  }
  mg.setTransform(1, 0, 0, 1, 0, 0); mg.globalAlpha = 1;
  const vg = mg.createRadialGradient(F.x, F.y, 60, F.x, F.y, 520);          // viñeta: todo se oscurece menos la chispa
  vg.addColorStop(0, 'rgba(5,8,14,0)'); vg.addColorStop(1, `rgba(5,8,14,${0.75 * w})`); mg.fillStyle = vg; mg.fillRect(0, 0, W, H);
  // bordes suaves arriba y abajo
  const m = mg.createLinearGradient(0, 380, 0, 1000);
  m.addColorStop(0, 'rgba(0,0,0,0)'); m.addColorStop(0.16, '#000'); m.addColorStop(0.84, '#000'); m.addColorStop(1, 'rgba(0,0,0,0)');
  mg.globalCompositeOperation = 'destination-in'; mg.fillStyle = m; mg.fillRect(0, 0, W, H); mg.globalCompositeOperation = 'source-over';
  g.globalAlpha = Math.min(1, w * 1.6); g.drawImage(M, 0, 0);
  g.globalAlpha = 1;
  const dl = Math.hypot(h.x - b.x, h.y - b.y) || 1;
  return { x: F.x, y: F.y, dx: (h.x - b.x) / dl, dy: (h.y - b.y) / dl };
}
// ---------- carga de energía antes de partir (como un «spin dash») ----------
function introCurve(u) {
  const inn = easeInOut(clamp01(u / 0.25)), out = easeInOut(clamp01((u - 0.86) / 0.14)), w = inn * (1 - out);
  const ch = clamp01((u - 0.12) / 0.72), sh = ch > 0.55 && u < 0.86 ? (ch - 0.55) * 9 : 0;       // tiembla al final de la carga
  return { w, z: 1 + w * (2.3 + 0.6 * clamp01((u - 0.25) / 0.6)), ty: 700,
    rush: 0.6 * Math.sin(Math.PI * clamp01(u / 0.25)) + 1.4 * Math.sin(Math.PI * clamp01((u - 0.86) / 0.14)),
    jx: (hash(Math.floor(u * 400)) - 0.5) * sh, jy: (hash(Math.floor(u * 400) + 7) - 0.5) * sh };
}
function drawCharge(g, F, u, s, w, start) {
  const ch = clamp01((u - 0.12) / 0.72), rel = clamp01((u - 0.84) / 0.12);
  const c = F || { x: start.x, y: start.y, dx: 1, dy: 0 }, bx = -(c.dx || 1), by = -(c.dy || 0);
  g.save(); g.beginPath(); g.rect(0, 380, CLIP.W, 620); g.clip();
  g.globalCompositeOperation = 'lighter';
  // energía que entra en espiral hacia la chispa
  for (let i = 0; i < 320; i++) {
    const life = 0.35 + 0.5 * hash(i + 1100), age = ((s + hash(i + 1101) * 3) / life) % 1, r0 = 110 + 260 * hash(i + 1102);
    const r = r0 * (1 - age) ** 1.6, a = hash(i + 1103) * Math.PI * 2 + (1 - age) * 3.2 * (hash(i + 1104) < 0.5 ? 1 : -1);
    const x = c.x + Math.cos(a) * r, y = c.y + Math.sin(a) * r * 0.8, al = (0.25 + 0.75 * age) * w * (0.3 + 0.7 * ch) * (1 - rel);
    g.strokeStyle = age > 0.7 ? `rgba(255,255,255,${al})` : `rgba(110,210,255,${al})`; g.lineWidth = 1 + 2 * age;
    const tx = -Math.sin(a), ty = Math.cos(a), k = 6 + 16 * (1 - age);
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + (c.x - x) * 0.08 + tx * k * 0.3, y + (c.y - y) * 0.08 + ty * k * 0.3); g.stroke();
  }
  // polvo que levanta hacia atrás mientras gira en su lugar
  g.globalCompositeOperation = 'source-over';
  for (let i = 0; i < 36; i++) {
    const life = 0.5 + 0.5 * hash(i + 1200), age = ((s + hash(i + 1201) * 2) / life) % 1, sp = (60 + 160 * hash(i + 1202)) * ch;
    const ang = Math.atan2(by, bx) + (hash(i + 1203) - 0.5) * 1.4, d = 26 + sp * age * life * 2;
    const x = c.x + Math.cos(ang) * d, y = c.y + Math.sin(ang) * d - 30 * age * age;
    g.fillStyle = `rgba(190,200,215,${0.22 * (1 - age) * w * ch})`; g.beginPath(); g.arc(x, y, 6 + 22 * age, 0, 7); g.fill();
  }
  g.globalCompositeOperation = 'lighter';
  // anillos de energía inclinados que giran cada vez más rápido
  const phi = Math.PI * 2 * (1.2 * s + 1.6 * s * s), R = 40 + 30 * ch + 5 * Math.sin(s * 50);
  for (let k = 0; k < 3; k++) {
    const rot = phi * (k % 2 ? -0.6 : 1) + k * 1.1, rr = R * (1.5 + 0.55 * k);
    g.strokeStyle = `rgba(${k ? '90,170,255' : '170,235,255'},${(0.55 - 0.12 * k) * w * (0.3 + 0.7 * ch) * (1 - rel)})`; g.lineWidth = 3 - 0.6 * k;
    g.beginPath(); g.ellipse(c.x, c.y, rr, rr * 0.38, rot * 0.25 + k, phi * (1 + k * 0.3), phi * (1 + k * 0.3) + 4.2); g.stroke();
  }
  // la bola girando: aspas de luz con estela (como Sonic en su propio eje)
  const rg = g.createRadialGradient(c.x, c.y, 0, c.x, c.y, R * 3.2);
  rg.addColorStop(0, `rgba(255,255,255,${0.8 * w})`); rg.addColorStop(0.1, `rgba(120,210,255,${0.45 * w})`); rg.addColorStop(0.4, `rgba(30,90,255,${0.22 * w})`); rg.addColorStop(1, 'rgba(40,110,255,0)');
  g.fillStyle = rg; g.beginPath(); g.arc(c.x, c.y, R * 3.2, 0, 7); g.fill();
  for (let k = 0; k < 5; k++) {
    const a0 = phi * 1.8 + k * Math.PI * 2 / 5, len = 0.6 + 1.3 * ch;
    for (let j = 0; j < 4; j++) {                                             // la misma aspa repetida = desenfoque de giro
      g.strokeStyle = `rgba(${j ? '40,140,255' : '220,245,255'},${(0.95 - j * 0.2) * w})`; g.lineWidth = 9 - j * 1.6;
      g.beginPath(); g.arc(c.x, c.y, R * (0.75 + 0.14 * j), a0 - j * 0.22, a0 - j * 0.22 + len); g.stroke();
    }
  }
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = `rgba(255,255,255,${w})`; g.beginPath(); g.arc(c.x, c.y, R * (0.32 + 0.1 * ch), 0, 7); g.fill();
  // ¡sale disparada!: destello y onda expansiva
  if (rel > 0) {
    g.globalCompositeOperation = 'lighter';
    g.strokeStyle = `rgba(170,235,255,${(1 - rel) * 0.9})`; g.lineWidth = 14 * (1 - rel) + 2; g.beginPath(); g.arc(c.x, c.y, 30 + 620 * rel, 0, 7); g.stroke();
    const fl = g.createRadialGradient(c.x, c.y, 0, c.x, c.y, 300); fl.addColorStop(0, `rgba(255,255,255,${(1 - rel) * 0.85})`); fl.addColorStop(0.5, `rgba(150,215,255,${(1 - rel) * 0.3})`); fl.addColorStop(1, 'rgba(120,200,255,0)');
    g.fillStyle = fl; g.beginPath(); g.arc(c.x, c.y, 300, 0, 7); g.fill();
    for (let k = 0; k < 40; k++) {
      const a = hash(k + 1300) * Math.PI * 2, r0 = 40 + 700 * rel * (0.6 + 0.4 * hash(k + 1301));
      g.strokeStyle = `rgba(220,245,255,${(1 - rel) * 0.8})`; g.lineWidth = 2;
      g.beginPath(); g.moveTo(c.x + Math.cos(a) * r0, c.y + Math.sin(a) * r0); g.lineTo(c.x + Math.cos(a) * (r0 + 90), c.y + Math.sin(a) * (r0 + 90)); g.stroke();
    }
  }
  g.restore();
}

// ---------- checkpoints: se encienden cuando la chispa pasa por ellos ----------
function drawCheckpoints(g, P, Q, total, tMs) {
  const cps = P.cps; if (!cps || !cps.length) return;
  const D = clipD(tMs, total), done = tMs >= CLIP.DRAW, reach = d => Math.acos(1 - 2 * clamp01(d / (total || 1))) / Math.PI * CLIP.DRAW;
  for (const [ci, cp] of cps.entries()) {
    const p = pointAt(Q.path, cp.d), lit = done || D >= cp.d;
    const tReach = Math.acos(1 - 2 * clamp01(cp.d / (total || 1))) / Math.PI * CLIP.DRAW, age = tMs - tReach;
    const pop = lit ? clamp01(age / 260) : 0, H = 44 * (lit ? 0.7 + 0.3 * easeOutBack(pop) : 0.7);
    g.save(); g.translate(p.x, p.y);
    if (lit && age < 700) {                                                     // destello dorado al alcanzarlo
      const k = clamp01(age / 700); g.globalCompositeOperation = 'lighter';
      g.strokeStyle = `rgba(255,210,90,${1 - k})`; g.lineWidth = 6 * (1 - k) + 1; g.beginPath(); g.arc(0, 0, 10 + 90 * k, 0, 7); g.stroke();
      for (let m = 0; m < 14; m++) { const a = hash(m + cp.d) * 7, r = 14 + 80 * k; g.fillStyle = `rgba(255,230,140,${1 - k})`; g.fillRect(Math.cos(a) * r - 2, Math.sin(a) * r - 2, 4, 4); }
      g.globalCompositeOperation = 'source-over';
    }
    // poste y bandera que flamea
    g.strokeStyle = lit ? '#f2f2f2' : 'rgba(200,210,220,.55)'; g.lineWidth = 3; g.lineCap = 'round';
    g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -H); g.stroke();
    g.beginPath(); g.moveTo(1, -H);
    for (let k = 0; k <= 6; k++) { const x = k * 5, wv = Math.sin(tMs / 120 - k * 0.9) * (lit ? 3 : 1.2) * k / 6; g.lineTo(x, -H + wv); }
    for (let k = 6; k >= 0; k--) { const x = k * 5, wv = Math.sin(tMs / 120 - k * 0.9) * (lit ? 3 : 1.2) * k / 6; g.lineTo(x, -H + 18 + wv); }
    g.closePath();
    if (lit) { g.shadowColor = '#ffb020'; g.shadowBlur = 14; }
    g.fillStyle = lit ? '#ffc21a' : 'rgba(160,170,180,.45)'; g.fill(); g.shadowBlur = 0;
    g.fillStyle = lit ? '#ffc21a' : 'rgba(200,210,220,.55)'; g.beginPath(); g.arc(0, 0, 4, 0, 7); g.fill();
    g.restore();
    // cartel «CHECKPOINT / nombre» al alcanzarlo, y después solo el nombre
    if (!lit) continue;
    const nx = cps[ci + 1], till = Math.min(1900, nx ? reach(nx.d) - tReach : 1900);       // el cartel se va cuando llega el siguiente
    const show = age < till && !done ? clamp01(age / 200) * (1 - clamp01((age - (till - 400)) / 400)) : 0;
    g.save(); g.textAlign = 'center';
    const name = clipFit(g, cp.name || 'Checkpoint', 300);
    if (show > 0) {
      const sc = 0.6 + 0.4 * easeOutBack(clamp01(age / 280)), bx = Math.min(CLIP.W - 170, Math.max(170, p.x)), by = Math.max(470, p.y - H - 58);
      g.globalAlpha = show; g.translate(bx, by); g.scale(sc, sc);
      g.font = '800 30px system-ui, sans-serif'; const tw = Math.max(200, g.measureText(name).width + 40);
      g.fillStyle = 'rgba(12,14,18,.82)'; g.strokeStyle = '#ffc21a'; g.lineWidth = 3;
      g.beginPath(); g.roundRect(-tw / 2, -46, tw, 84, 14); g.fill(); g.stroke();
      g.fillStyle = '#ffc21a'; g.font = '800 20px system-ui, sans-serif'; if ('letterSpacing' in g) g.letterSpacing = '5px';
      g.fillText('CHECKPOINT', 0, -16); if ('letterSpacing' in g) g.letterSpacing = '0px';
      g.fillStyle = '#ffffff'; g.font = '800 30px system-ui, sans-serif'; g.fillText(name, 0, 22);
    } else if (age >= till || done) {
      g.font = '700 17px system-ui, sans-serif'; g.lineWidth = 4; g.strokeStyle = 'rgba(10,12,16,.85)'; g.fillStyle = '#ffe08a';
      const lx = Math.min(CLIP.W - 70, Math.max(70, p.x + 18)); g.strokeText(name, lx, p.y + 22); g.fillText(name, lx, p.y + 22);
    }
    g.restore();
  }
}
// La chispa se desintegra: átomos que se desprenden hacia atrás por la velocidad.
function drawAtoms(g, F, s, w) {
  const bx = F.dx || -1, by = F.dy || 0, back = Math.atan2(-by, -bx), nx = by, ny = -bx;
  g.save(); g.beginPath(); g.rect(0, 380, CLIP.W, 620); g.clip();
  g.globalCompositeOperation = 'lighter';
  // líneas de velocidad desde la chispa
  for (let k = 0; k < 46; k++) {
    const a = hash(k + 900) * Math.PI * 2, r0 = 90 + ((s * (700 + 500 * hash(k + 901)) + hash(k + 902) * 600) % 620), len = 40 + 140 * hash(k + 903);
    g.strokeStyle = `rgba(190,230,255,${0.22 * w * (1 - r0 / 720)})`; g.lineWidth = 1 + 1.5 * hash(k + 904);
    g.beginPath(); g.moveTo(F.x + Math.cos(a) * r0, F.y + Math.sin(a) * r0); g.lineTo(F.x + Math.cos(a) * (r0 + len), F.y + Math.sin(a) * (r0 + len)); g.stroke();
  }
  const R = 26 + 3 * Math.sin(s * 47);
  let rg = g.createRadialGradient(F.x, F.y, 0, F.x, F.y, R * 5);
  rg.addColorStop(0, `rgba(255,255,255,${w})`); rg.addColorStop(0.14, `rgba(160,235,255,${0.75 * w})`); rg.addColorStop(0.4, `rgba(40,120,255,${0.28 * w})`); rg.addColorStop(1, 'rgba(40,120,255,0)');
  g.fillStyle = rg; g.beginPath(); g.arc(F.x, F.y, R * 5, 0, 7); g.fill();
  // átomos: blanco → celeste → azul → violeta a medida que se enfrían
  const cols = [[255, 255, 255], [140, 230, 255], [50, 120, 255], [140, 80, 255]];
  for (let i = 0; i < 900; i++) {
    const life = 0.5 + 0.9 * hash(i * 3 + 1), age = ((s + hash(i) * 7) / life) % 1, T = age * life;
    const ang = back + (hash(i * 7 + 2) - 0.5) * Math.PI * (0.6 + 1.2 * hash(i + 31)), rr = R * (0.4 + 0.7 * hash(i + 9));
    const sp = 60 + 640 * hash(i * 5 + 3) ** 2, dist = sp * T * (1 + 1.5 * T), side = (hash(i * 11 + 4) - 0.5) * 2;
    const wob = Math.sin(T * 11 + i) * 16 * T + side * 70 * T * T;
    const x = F.x + Math.cos(ang) * rr - bx * dist + nx * wob, y = F.y + Math.sin(ang) * rr - by * dist + ny * wob;
    const c = age * 3, k0 = Math.min(2, Math.floor(c)), f = c - k0, A = cols[k0], B = cols[k0 + 1];
    const al = (1 - age) ** 1.4 * w * (0.5 + 0.5 * hash(i + 55));
    g.fillStyle = g.strokeStyle = `rgba(${Math.round(mix(A[0], B[0], f))},${Math.round(mix(A[1], B[1], f))},${Math.round(mix(A[2], B[2], f))},${al})`;
    const sz = (1 + 4.2 * (1 - age)) * (0.5 + hash(i + 77));
    if (hash(i + 13) < 0.4) { g.lineWidth = sz * 0.6; g.beginPath(); g.moveTo(x, y); g.lineTo(x + bx * sp * 0.08, y + by * sp * 0.08); g.stroke(); }
    else g.fillRect(x - sz / 2, y - sz / 2, sz, sz);
  }
  // fragmentos que se desprenden girando
  for (let i = 0; i < 26; i++) {
    const life = 0.9 + 0.6 * hash(i + 300), age = ((s + hash(i + 301) * 5) / life) % 1, T = age * life;
    const ang = back + (hash(i + 302) - 0.5) * 2.2, d = R * 0.6 + (60 + 260 * hash(i + 303)) * T * (1 + T);
    const x = F.x + Math.cos(ang) * d, y = F.y + Math.sin(ang) * d, sz = 3 + 6 * hash(i + 304) * (1 - age);
    g.save(); g.translate(x, y); g.rotate(T * (4 + 8 * hash(i + 305))); g.fillStyle = `rgba(150,225,255,${(1 - age) * 0.8 * w})`; g.fillRect(-sz / 2, -sz / 2, sz, sz * 0.6); g.restore();
  }
  // núcleo que se deshace: borde irregular que parpadea
  g.globalCompositeOperation = 'source-over';
  for (let k = 0; k < 28; k++) {
    const a = k / 28 * Math.PI * 2, rr = R * (0.42 + 0.22 * hash(k + Math.floor(s * 24) * 29));
    g.fillStyle = `rgba(235,250,255,${0.9 * w})`; g.beginPath(); g.arc(F.x + Math.cos(a) * rr * 0.6, F.y + Math.sin(a) * rr * 0.6, rr * 0.45, 0, 7); g.fill();
  }
  g.fillStyle = `rgba(255,255,255,${w})`; g.beginPath(); g.arc(F.x, F.y, R * 0.45, 0, 7); g.fill();
  g.restore();
}
// «Logro desbloqueado»: la velocidad máxima en rojo flameante
const easeOutBack = t => 1 + 2.7 * (t - 1) ** 3 + 1.7 * (t - 1) ** 2;
function drawSpeedBadge(g, P, kmh, u, s) {
  const a0 = 0.17, a1 = 0.8; if (u < a0 || u > a1 + 0.1) return;
  const p = clamp01((u - a0) / 0.09), out = clamp01((u - a1) / 0.1), alpha = clamp01(p * 3) * (1 - out);
  const { W } = CLIP, cy = 560 - 30 * out, sc = (0.35 + 0.65 * easeOutBack(p)) * (1 + 0.15 * out);
  g.save();
  // destello y anillo al desbloquearse
  if (p < 1) {
    g.globalCompositeOperation = 'lighter';
    g.strokeStyle = `rgba(255,140,40,${(1 - p) * 0.9})`; g.lineWidth = 10 * (1 - p) + 2; g.beginPath(); g.arc(W / 2, cy + 60, 40 + 340 * p, 0, 7); g.stroke();
    const fl = g.createRadialGradient(W / 2, cy + 60, 0, W / 2, cy + 60, 300); fl.addColorStop(0, `rgba(255,200,120,${(1 - p) * 0.6})`); fl.addColorStop(1, 'rgba(255,80,20,0)');
    g.fillStyle = fl; g.fillRect(0, cy - 240, W, 600); g.globalCompositeOperation = 'source-over';
  }
  // texto en una capa aparte, para deformarlo como el aire sobre el fuego
  const C = layer(P, 'zt'), c = C.getContext('2d'), num = nf(kmh, 1);
  c.clearRect(0, 0, W, 300); c.textAlign = 'center'; c.textBaseline = 'alphabetic';
  c.font = '800 132px system-ui, sans-serif'; const nw = c.measureText(num).width; c.font = '800 46px system-ui, sans-serif'; const uw = c.measureText(' km/h').width;
  const x0 = W / 2 - (nw + uw) / 2, base = 230, fl = 0.85 + 0.15 * Math.sin(s * 31) * Math.sin(s * 17 + 1);
  // llamas que salen de las cifras
  c.globalCompositeOperation = 'lighter';
  const tongue = (x, w, hh, sway, c0, c1) => {
    const b0 = base - 22, top = b0 - hh, fg = c.createLinearGradient(0, b0, 0, top);
    fg.addColorStop(0, 'rgba(255,60,10,0)'); fg.addColorStop(0.18, c0); fg.addColorStop(0.6, c1); fg.addColorStop(1, 'rgba(255,200,90,0)');
    c.fillStyle = fg; c.beginPath(); c.moveTo(x - w, b0);
    c.bezierCurveTo(x - w * 1.1, b0 - hh * 0.45, x - w * 0.2 + sway * 0.5, b0 - hh * 0.7, x + sway, top);
    c.bezierCurveTo(x + w * 0.3 + sway * 0.5, b0 - hh * 0.65, x + w * 1.1, b0 - hh * 0.4, x + w, b0); c.fill();
  };
  for (let k = 0; k < 34; k++) {
    const x = x0 + 6 + (nw + uw * 0.5) * hash(k + 60), f1 = 0.5 + 0.5 * Math.sin(s * (8 + 9 * hash(k)) + k * 2.3), f2 = 0.5 + 0.5 * Math.sin(s * (13 + 7 * hash(k + 9)) + k);
    const hh = (40 + 120 * hash(k + 61) ** 1.5) * (0.55 + 0.45 * f1), w = 9 + 16 * hash(k + 62), sway = (f2 - 0.5) * 26;
    tongue(x, w, hh, sway, 'rgba(255,60,10,.8)', 'rgba(255,120,20,.4)');
    if (hash(k + 63) < 0.6) tongue(x + sway * 0.2, w * 0.5, hh * 0.55, sway * 0.6, 'rgba(255,230,140,.75)', 'rgba(255,170,50,.35)');
  }
  c.globalCompositeOperation = 'source-over';
  const tg = c.createLinearGradient(0, base - 100, 0, base + 8);
  tg.addColorStop(0, '#fff4b8'); tg.addColorStop(0.3, '#ffb020'); tg.addColorStop(0.62, '#ff3a10'); tg.addColorStop(1, '#a00c06');
  c.shadowColor = '#ff2a0a'; c.shadowBlur = 34 * fl; c.lineWidth = 8; c.strokeStyle = 'rgba(60,0,0,.75)'; c.textAlign = 'left';
  c.font = '800 132px system-ui, sans-serif'; c.strokeText(num, x0, base); c.fillStyle = tg; c.fillText(num, x0, base);
  c.font = '800 46px system-ui, sans-serif'; c.strokeText(' km/h', x0 + nw, base); c.fillText(' km/h', x0 + nw, base);
  c.shadowBlur = 0;
  // brillo que cruza las cifras al aparecer
  const sh = clamp01((u - a0 - 0.05) / 0.14);
  if (sh > 0 && sh < 1) {
    const sx = x0 - 100 + (nw + uw + 200) * sh, sg = c.createLinearGradient(sx - 60, 0, sx + 60, 0);
    sg.addColorStop(0, 'rgba(255,255,255,0)'); sg.addColorStop(0.5, 'rgba(255,255,230,.85)'); sg.addColorStop(1, 'rgba(255,255,255,0)');
    c.globalCompositeOperation = 'source-atop'; c.fillStyle = sg; c.fillRect(0, 0, W, 300); c.globalCompositeOperation = 'source-over';
  }
  c.fillStyle = '#ffe6c8'; c.font = '800 28px system-ui, sans-serif'; c.textAlign = 'center'; c.shadowColor = '#ff5a14'; c.shadowBlur = 16;
  if ('letterSpacing' in c) c.letterSpacing = '6px'; c.fillText('VELOCIDAD MÁXIMA', W / 2, 52); if ('letterSpacing' in c) c.letterSpacing = '0px'; c.shadowBlur = 0;
  // la capa va a la pantalla en franjas que ondulan (calor)
  g.globalAlpha = alpha; g.translate(W / 2, cy); g.scale(sc, sc); g.translate(-W / 2, -150);
  for (let y = 0; y < 300; y += 4) {
    const off = Math.sin(y * 0.09 + s * 15) * (y < 110 ? 2 : 1.2 + 3.5 * (1 - y / 300)) * (0.5 + 0.5 * p);
    g.drawImage(C, 0, y, W, 4, off, y, W, 4);
  }
  // brasas que suben
  g.globalCompositeOperation = 'lighter';
  for (let k = 0; k < 40; k++) {
    const life = 0.7 + 0.8 * hash(k + 400), age = ((s + hash(k + 401) * 3) / life) % 1;
    const x = x0 + (nw + uw) * hash(k + 402) + Math.sin(age * 8 + k) * 10, y = base - 60 - age * (120 + 120 * hash(k + 403));
    g.fillStyle = `rgba(255,${Math.round(120 + 100 * (1 - age))},40,${(1 - age) * 0.9})`; g.beginPath(); g.arc(x, y, 1.2 + 2.5 * (1 - age) * hash(k + 404), 0, 7); g.fill();
  }
  g.restore();
}
function clipFit(g, s, w) { if (g.measureText(s).width <= w) return s; while (s.length > 3 && g.measureText(s + '…').width > w) s = s.slice(0, -1); return s + '…'; }
const easeInOut = t => -(Math.cos(Math.PI * t) - 1) / 2;

const MUXER_URL = 'vendor/mp4-muxer/mp4-muxer.js';
function loadMuxer() {
  if (window.Mp4Muxer) return Promise.resolve(true);
  return new Promise(res => { const sc = document.createElement('script'); sc.src = MUXER_URL; sc.onload = () => res(!!window.Mp4Muxer); sc.onerror = () => res(false); document.head.appendChild(sc); });
}
async function pickAvc() {
  if (!window.VideoEncoder) return null;
  for (const codec of ['avc1.42001f', 'avc1.4d001f', 'avc1.640028', 'avc1.42002a']) {
    const cfg = { codec, width: CLIP.W, height: CLIP.H, bitrate: 6e6, framerate: CLIP.FPS };
    try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg; } catch (e) { /* siguiente */ }
  }
  return null;
}
// Genera el video cuadro a cuadro (no depende de la velocidad del teléfono) en un lienzo aparte.
async function encodeMp4(r, P, onProgress) {
  const cfg = await pickAvc(); if (!cfg || !(await loadMuxer())) return null;
  const { Muxer, ArrayBufferTarget } = window.Mp4Muxer;
  const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: 'avc', width: CLIP.W, height: CLIP.H }, fastStart: 'in-memory' });
  let fail = null;
  const enc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: e => (fail = e) });
  enc.configure(cfg);
  const c = document.createElement('canvas'); c.width = CLIP.W; c.height = CLIP.H;
  const g = c.getContext('2d');
  const total = Math.round(clipLen(P) / 1000 * CLIP.FPS), us = 1e6 / CLIP.FPS;
  for (let f = 0; f < total; f++) {
    if (fail) throw fail;
    if (!clipState || clipState.P !== P) { enc.close(); return null; }      // se cerró o cambió el clip
    drawClipAt(g, r, P, f * 1000 / CLIP.FPS);
    const frame = new VideoFrame(c, { timestamp: Math.round(f * us), duration: Math.round(us) });
    enc.encode(frame, { keyFrame: f % CLIP.FPS === 0 });
    frame.close();
    if (enc.encodeQueueSize > 4) await new Promise(res => setTimeout(res, 5));
    if (f % 10 === 0) { onProgress(f / total); await new Promise(res => setTimeout(res, 0)); }
  }
  await enc.flush(); enc.close();
  if (fail) throw fail;
  muxer.finalize();
  return new Blob([muxer.target.buffer], { type: 'video/mp4' });
}

function pickMime() {
  if (!window.MediaRecorder) return null;
  return ['video/mp4;codecs=avc1.42E01F', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
    .find(m => MediaRecorder.isTypeSupported(m)) || null;
}

async function openClip(r) {
  if (!r || !r.points || r.points.length < 2) return toast('La ruta es muy corta para el clip.');
  releaseClip(); clipUI();
  const canvas = $('clipCanvas'), g = canvas.getContext('2d');
  g.fillStyle = '#0f1216'; g.fillRect(0, 0, CLIP.W, CLIP.H);
  g.fillStyle = '#8e9aa8'; g.font = '30px system-ui'; g.fillText('Cargando mapa…', 250, 640);
  $('clipSave').textContent = '⤓ Guardar video';
  $('clipModal').hidden = false; $('clipSave').disabled = $('clipShare').disabled = true;
  $('clipStatus').textContent = 'Preparando la animación…';
  $('clipMode').textContent = S.clip3d ? 'Ver plano' : 'Ver en 3D';
  const st = clipState = { ride: r, canvas, blob: null, mime: pickMime(), wait3d: false, note: '' };
  let T = null;
  if (S.clip3d) {
    $('clipStatus').textContent = 'Levantando los cerros…';
    try { T = await prepareTerrain(r); Clip3D.remove(r.id); }
    catch (e) {
      console.warn('Clip 3D:', e.message);
      if (e.message === 'red') { st.wait3d = true; Clip3D.add(r.id); st.note = 'Sin internet suficiente para los cerros: este es el clip plano. El 3D queda pendiente y te avisaré cuando vuelva la conexión.'; }
      else st.note = 'Este teléfono no pudo crear el 3D: este es el clip plano.';
    }
    if (clipState !== st) return freeTerrain(T);   // se cerró mientras cargaba
  }
  const P = await prepareClip(r, T);
  if (clipState !== st) return freeTerrain(T);
  st.P = P;
  playClip(false);
  let blob = null;
  try { blob = await encodeMp4(r, st.P, p => { if (clipState === st) $('clipStatus').textContent = `Creando video… ${Math.round(p * 100)} %`; }); }
  catch (e) { console.warn('WebCodecs falló, uso MediaRecorder', e); }
  if (clipState !== st) return;
  if (blob) clipReady(blob);
  else { $('clipStatus').textContent = 'Grabando el clip…'; setTimeout(() => clipState === st && playClip(true), 50); }
}
function clipReady(blob) {
  clipState.blob = blob;
  $('clipSave').disabled = $('clipShare').disabled = false;
  $('clipStatus').textContent = `Video listo · ${nf(blob.size / 1048576, 1)} MB` + (clipState.note ? ' · ' + clipState.note : '');
}

function playClip(record) {
  const st = clipState; if (!st || !st.P) return;
  cancelAnimationFrame(st.raf);
  const g = st.canvas.getContext('2d');
  let rec = null, chunks = [];
  if (record && st.mime) {
    try {
      const stream = st.canvas.captureStream(CLIP.FPS);
      rec = new MediaRecorder(stream, { mimeType: st.mime, videoBitsPerSecond: 5e6 });
      rec.ondataavailable = e => e.data.size && chunks.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        if (clipState !== st) return;
        clipReady(new Blob(chunks, { type: st.mime.split(';')[0] }));
      };
      rec.start(250);
      $('clipStatus').textContent = 'Grabando el clip…';
    } catch (e) { console.warn(e); rec = null; }
  }
  if (record && !rec) $('clipStatus').textContent = 'Este dispositivo no permite grabar el video, pero puedes ver la animación.';
  const t0 = performance.now();
  const frame = now => {
    const t = now - t0;
    drawClipAt(g, st.ride, st.P, t);
    if (t < clipLen(st.P)) st.raf = requestAnimationFrame(frame);
    else if (rec && rec.state === 'recording') rec.stop();
  };
  st.raf = requestAnimationFrame(frame);
}

function closeClip() {
  releaseClip(); $('clipModal').hidden = true;
}
function releaseClip() {
  if (!clipState) return;
  cancelAnimationFrame(clipState.raf); freeTerrain(clipState.P && clipState.P.T); clipState = null;
}

const blobToB64 = blob => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result.split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob); });

async function saveClip(share) {
  const st = clipState; if (!st || !st.blob) return;
  const ext = st.blob.type.includes('mp4') ? 'mp4' : 'webm';
  const dt = new Date(st.ride.start), ymd = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  const name = `Pdal_${ymd}_${nf(st.ride.dist / 1000, 1).replace(',', '-')}km.${ext}`;
  const FS = plugin('Filesystem'), btn = $('clipSave'), label = btn.textContent;
  const saved = msg => { if (clipState === st) { btn.textContent = '✔ Guardado'; $('clipStatus').textContent = msg; } toast(msg, 3500); };
  btn.disabled = $('clipShare').disabled = true; st.saving = true;
  if (!share) btn.textContent = 'Guardando…';
  try {
    if (FS) {
      const data = await blobToB64(st.blob);
      if (share) {
        const w = await FS.writeFile({ path: name, data, directory: 'CACHE' });
        await plugin('Share').share({ title: st.ride.name, text: `${st.ride.name} · ${nf(st.ride.dist / 1000, 1)} km con Pdal`, files: [w.uri], dialogTitle: 'Compartir ruta' });
      } else {
        try { await FS.writeFile({ path: `Movies/Pdal/${name}`, data, directory: 'EXTERNAL_STORAGE', recursive: true }); saved('Video guardado en la Galería (Movies/Pdal) ✔'); }
        catch (e) { await FS.writeFile({ path: `Pdal/${name}`, data, directory: 'DOCUMENTS', recursive: true }); saved('Video guardado en Documentos/Pdal ✔'); }
      }
      return;
    }
    const file = new File([st.blob], name, { type: st.blob.type });
    if (share && navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: st.ride.name }); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    saved(share ? 'Tu navegador no permite compartir: se descargó el video.' : 'Video descargado ✔');
  } catch (e) {
    if (e && (e.name === 'AbortError' || /cancel/i.test(e.message || ''))) return;
    console.error(e); toast('No se pudo guardar: ' + (e.message || e), 5000);
  } finally {
    st.saving = false;
    if (clipState === st) { btn.disabled = $('clipShare').disabled = false; if (btn.textContent === 'Guardando…') btn.textContent = label; }
  }
}
