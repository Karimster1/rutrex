/* Rutrex — clip animado de la ruta (video vertical 9:16 para redes sociales) */
'use strict';

const CLIP = { W: 720, H: 1280, DRAW: 8000, HOLD: 2000, FPS: 30 };   // 10 s en total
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
        <button id="clipClose" class="btn ghost">Cerrar</button>
      </div>
    </div>
  </div>`);
  $('clipClose').onclick = closeClip;
  $('clipReplay').onclick = () => playClip(false);
  $('clipSave').onclick = () => saveClip(false);
  $('clipShare').onclick = () => saveClip(true);
}

// ---- proyección Web Mercator ----
const mercX = (lon, z) => (lon + 180) / 360 * 256 * 2 ** z;
const mercY = (lat, z) => { const s = Math.sin(lat * Math.PI / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 256 * 2 ** z; };

function loadTile(z, x, y) {
  return new Promise(res => {
    const n = 2 ** z, img = new Image();
    img.crossOrigin = 'anonymous';
    const t = setTimeout(() => res(null), 6000);
    img.onload = () => { clearTimeout(t); res(img); };
    img.onerror = () => { clearTimeout(t); res(null); };
    img.src = `https://tile.openstreetmap.org/${z}/${((x % n) + n) % n}/${y}.png`;
  });
}

async function prepareClip(r) {
  const { W, H } = CLIP, pts = r.points.filter(p => p.lat != null);
  // zona del mapa donde debe caber la ruta
  const box = { x: 70, y: 400, w: W - 140, h: 500 };
  const lats = pts.map(p => p.lat), lons = pts.map(p => p.lon);
  const la0 = Math.min(...lats), la1 = Math.max(...lats), lo0 = Math.min(...lons), lo1 = Math.max(...lons);
  let z = 17;
  while (z > 3 && (mercX(lo1, z) - mercX(lo0, z) > box.w || mercY(la0, z) - mercY(la1, z) > box.h)) z--;
  // zoom fraccionario: la ruta llena el recuadro (hasta 2× el tamaño de la tesela)
  const sc = Math.min(2, box.w / Math.max(1, mercX(lo1, z) - mercX(lo0, z)), box.h / Math.max(1, mercY(la0, z) - mercY(la1, z)));
  const T = 256 * sc;
  const cx = (mercX(lo0, z) + mercX(lo1, z)) / 2 * sc, cy = (mercY(la0, z) + mercY(la1, z)) / 2 * sc;
  const ox = cx - (box.x + box.w / 2), oy = cy - (box.y + box.h / 2);
  const proj = pts.map(p => ({ x: mercX(p.lon, z) * sc - ox, y: mercY(p.lat, z) * sc - oy, d: p.d, g: p.g, ele: p.ele, s: p.s }));
  // teselas que cubren todo el lienzo
  const tiles = [], tx0 = Math.floor(ox / T), tx1 = Math.floor((ox + W) / T), ty0 = Math.floor(oy / T), ty1 = Math.floor((oy + H) / T);
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    if (ty < 0 || ty >= 2 ** z) continue;
    tiles.push(loadTile(z, tx, ty).then(img => ({ img, x: tx * T - ox, y: ty * T - oy })));
  }
  const loaded = (await Promise.all(tiles)).filter(t => t.img);
  // fondo del mapa ya oscurecido, dibujado una sola vez
  const bg = document.createElement('canvas'); bg.width = W; bg.height = H;
  const b = bg.getContext('2d');
  b.fillStyle = '#141a20'; b.fillRect(0, 0, W, H);
  if (loaded.length) {
    b.filter = 'invert(0.92) hue-rotate(180deg) brightness(0.62) contrast(0.95) saturate(0.4)';
    loaded.forEach(t => b.drawImage(t.img, t.x, t.y, T + 0.5, T + 0.5));
    b.filter = 'none';
  } else {
    b.strokeStyle = '#1f2830'; b.lineWidth = 1;
    for (let i = 0; i < W; i += 48) { b.beginPath(); b.moveTo(i, 0); b.lineTo(i, H); b.stroke(); }
    for (let i = 0; i < H; i += 48) { b.beginPath(); b.moveTo(0, i); b.lineTo(W, i); b.stroke(); }
  }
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
  return { proj, path, bg, cum: cum.map(v => v * k), logo, mapOk: loaded.length > 0 };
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
function drawRouteFx(g, P, total, tMs) {
  const pts = P.path, n = pts.length, D = clipD(tMs, total), done = tMs >= CLIP.DRAW, since = tMs - CLIP.DRAW;
  const L = Math.max(total * 0.1, 100);                         // largo de la estela (m)
  const burnEnd = done ? total : Math.max(0, D - L * 0.35);      // lo que ya quedó quemado
  const cool = total * 0.3;                                     // distancia en que la brasa se enfría
  g.lineJoin = g.lineCap = 'round';
  // 0) ruta por recorrer: apenas insinuada
  g.beginPath(); for (let j = 0; j < n; j++) { const p = pts[j]; (j && p.g === pts[j - 1].g) ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y); }
  g.setLineDash([2, 10]); g.strokeStyle = 'rgba(200,225,255,.22)'; g.lineWidth = 3; g.stroke(); g.setLineDash([]);
  // 1) ruta carbonizada: carbón, grietas y brasas que se enfrían
  const seg = (from, to, fn) => { for (let j = 1; j < n; j++) { const a = pts[j - 1], b = pts[j]; if (b.g !== a.g || b.d > to || b.d < from) continue; fn(a, b, j); } };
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
    if (!done) {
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

function drawClipFrame(g, r, P, prog, hold, tMs = performance.now()) {
  const { W, H } = CLIP, pts = P.proj, total = r.dist, D = prog * total;
  g.drawImage(P.bg, 0, 0);
  let i = 1; while (i < pts.length - 1 && pts[i].d < D) i++;
  drawRouteFx(g, P, total, tMs);
  // cabecera
  if (P.logo.complete && P.logo.naturalWidth) g.drawImage(P.logo, 48, 52, 64, 64);
  g.fillStyle = '#eef2f6'; g.font = '800 40px system-ui, sans-serif'; g.fillText('Rutrex', 128, 98);
  g.font = '700 38px system-ui, sans-serif'; g.fillText(clipFit(g, r.name, W - 96), 48, 180);
  g.fillStyle = '#8e9aa8'; g.font = '26px system-ui, sans-serif';
  g.fillText(new Date(r.start).toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), 48, 222);
  // contadores
  const km = D / 1000, time = r.moving * prog, gain = P.cum[Math.min(i, P.cum.length - 1)] || 0;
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
  g.fillStyle = '#5d6875'; g.font = '22px system-ui, sans-serif';
  const foot = 'Registrado con Rutrex · sin anuncios';
  g.fillText(foot, W / 2 - g.measureText(foot).width / 2, H - 56);
  if (!P.mapOk) { g.fillStyle = '#5d6875'; g.font = '18px system-ui'; g.fillText('(mapa no disponible sin conexión)', 48, 960); }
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
  const total = Math.round((CLIP.DRAW + CLIP.HOLD) / 1000 * CLIP.FPS), us = 1e6 / CLIP.FPS;
  for (let f = 0; f < total; f++) {
    if (fail) throw fail;
    if (!clipState) { enc.close(); return null; }      // se cerró el clip
    const t = f * 1000 / CLIP.FPS;
    drawClipFrame(g, r, P, easeInOut(Math.min(1, t / CLIP.DRAW)), t >= CLIP.DRAW, t);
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
  clipUI();
  const canvas = $('clipCanvas'), g = canvas.getContext('2d');
  g.fillStyle = '#0f1216'; g.fillRect(0, 0, CLIP.W, CLIP.H);
  g.fillStyle = '#8e9aa8'; g.font = '30px system-ui'; g.fillText('Cargando mapa…', 250, 640);
  $('clipSave').textContent = '⤓ Guardar video';
  $('clipModal').hidden = false; $('clipSave').disabled = $('clipShare').disabled = true;
  $('clipStatus').textContent = 'Preparando la animación…';
  clipState = { ride: r, canvas, blob: null, mime: pickMime() };
  clipState.P = await prepareClip(r);
  if (!clipState) return;   // se cerró mientras cargaba
  const st = clipState;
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
  $('clipStatus').textContent = `Video listo · ${nf(blob.size / 1048576, 1)} MB`;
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
    const t = now - t0, prog = easeInOut(Math.min(1, t / CLIP.DRAW)), hold = t >= CLIP.DRAW;
    drawClipFrame(g, st.ride, st.P, prog, hold, t);
    if (t < CLIP.DRAW + CLIP.HOLD) st.raf = requestAnimationFrame(frame);
    else if (rec && rec.state === 'recording') rec.stop();
  };
  st.raf = requestAnimationFrame(frame);
}

function closeClip() {
  if (clipState) cancelAnimationFrame(clipState.raf);
  clipState = null; $('clipModal').hidden = true;
}

const blobToB64 = blob => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result.split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob); });

async function saveClip(share) {
  const st = clipState; if (!st || !st.blob) return;
  const ext = st.blob.type.includes('mp4') ? 'mp4' : 'webm';
  const dt = new Date(st.ride.start), ymd = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  const name = `Rutrex_${ymd}_${nf(st.ride.dist / 1000, 1).replace(',', '-')}km.${ext}`;
  const FS = plugin('Filesystem'), btn = $('clipSave'), label = btn.textContent;
  const saved = msg => { if (clipState === st) { btn.textContent = '✔ Guardado'; $('clipStatus').textContent = msg; } toast(msg, 3500); };
  btn.disabled = $('clipShare').disabled = true;
  if (!share) btn.textContent = 'Guardando…';
  try {
    if (FS) {
      const data = await blobToB64(st.blob);
      if (share) {
        const w = await FS.writeFile({ path: name, data, directory: 'CACHE' });
        await plugin('Share').share({ title: st.ride.name, text: `${st.ride.name} · ${nf(st.ride.dist / 1000, 1)} km con Rutrex`, files: [w.uri], dialogTitle: 'Compartir ruta' });
      } else {
        try { await FS.writeFile({ path: `Movies/Rutrex/${name}`, data, directory: 'EXTERNAL_STORAGE', recursive: true }); saved('Video guardado en la Galería (Movies/Rutrex) ✔'); }
        catch (e) { await FS.writeFile({ path: `Rutrex/${name}`, data, directory: 'DOCUMENTS', recursive: true }); saved('Video guardado en Documentos/Rutrex ✔'); }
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
    if (clipState === st) { btn.disabled = $('clipShare').disabled = false; if (btn.textContent === 'Guardando…') btn.textContent = label; }
  }
}
