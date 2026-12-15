/* Rutrex — clip animado de la ruta (video vertical 9:16 para redes sociales) */
'use strict';

const CLIP = { W: 720, H: 1280, DRAW: 5000, HOLD: 1500, FPS: 30 };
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
  const cx = (mercX(lo0, z) + mercX(lo1, z)) / 2, cy = (mercY(la0, z) + mercY(la1, z)) / 2;
  const ox = cx - (box.x + box.w / 2), oy = cy - (box.y + box.h / 2);
  const proj = pts.map(p => ({ x: mercX(p.lon, z) - ox, y: mercY(p.lat, z) - oy, d: p.d, g: p.g, ele: p.ele, s: p.s }));
  // teselas que cubren todo el lienzo
  const tiles = [], tx0 = Math.floor(ox / 256), tx1 = Math.floor((ox + W) / 256), ty0 = Math.floor(oy / 256), ty1 = Math.floor((oy + H) / 256);
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    if (ty < 0 || ty >= 2 ** z) continue;
    tiles.push(loadTile(z, tx, ty).then(img => ({ img, x: tx * 256 - ox, y: ty * 256 - oy })));
  }
  const loaded = (await Promise.all(tiles)).filter(t => t.img);
  // fondo del mapa ya oscurecido, dibujado una sola vez
  const bg = document.createElement('canvas'); bg.width = W; bg.height = H;
  const b = bg.getContext('2d');
  b.fillStyle = '#141a20'; b.fillRect(0, 0, W, H);
  if (loaded.length) {
    b.filter = 'invert(0.92) hue-rotate(180deg) brightness(0.8) contrast(0.9) saturate(0.5)';
    loaded.forEach(t => b.drawImage(t.img, t.x, t.y, 256, 256));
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
  return { proj, bg, cum: cum.map(v => v * k), logo, mapOk: loaded.length > 0 };
}

function drawClipFrame(g, r, P, prog, hold, tMs = performance.now()) {
  const { W, H } = CLIP, pts = P.proj, total = r.dist, D = prog * total;
  g.drawImage(P.bg, 0, 0);
  // punto de la cabeza (interpolado por distancia)
  let i = 1; while (i < pts.length - 1 && pts[i].d < D) i++;
  const a = pts[i - 1], b = pts[Math.min(i, pts.length - 1)], f = b.d > a.d ? Math.min(1, Math.max(0, (D - a.d) / (b.d - a.d))) : 1;
  const head = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
  const path = (upto, extra) => {
    g.beginPath();
    for (let j = 0; j < upto; j++) { const p = pts[j]; (j && p.g === pts[j - 1].g) ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y); }
    if (extra) g.lineTo(extra.x, extra.y);
  };
  g.lineJoin = g.lineCap = 'round';
  // ruta completa tenue
  path(pts.length); g.strokeStyle = 'rgba(255,255,255,.18)'; g.lineWidth = 7; g.stroke();
  // ruta recorrida con brillo
  path(i, head);
  g.shadowColor = '#ff6a1a'; g.shadowBlur = 22; g.strokeStyle = '#ff6a1a'; g.lineWidth = 10; g.stroke();
  g.shadowBlur = 0; g.strokeStyle = '#ffb27a'; g.lineWidth = 3; g.stroke();
  // inicio, fin y cabeza
  const dot = (x, y, r1, c) => { g.beginPath(); g.arc(x, y, r1 + 4, 0, 7); g.fillStyle = '#fff'; g.fill(); g.beginPath(); g.arc(x, y, r1, 0, 7); g.fillStyle = c; g.fill(); };
  dot(pts[0].x, pts[0].y, 9, '#22c55e');
  if (prog >= 1) dot(pts[pts.length - 1].x, pts[pts.length - 1].y, 9, '#ef4444');
  else {
    g.beginPath(); g.arc(head.x, head.y, 22 + 6 * Math.sin(tMs / 120), 0, 7); g.fillStyle = 'rgba(255,106,26,.25)'; g.fill();
    dot(head.x, head.y, 10, '#ff6a1a');
  }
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

const MUXER_URL = 'https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.min.js';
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
    drawClipFrame(g, st.ride, st.P, prog, hold);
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
  const FS = plugin('Filesystem');
  try {
    if (FS) {
      const data = await blobToB64(st.blob);
      if (share) {
        const w = await FS.writeFile({ path: name, data, directory: 'CACHE' });
        await plugin('Share').share({ title: st.ride.name, text: `${st.ride.name} · ${nf(st.ride.dist / 1000, 1)} km con Rutrex`, files: [w.uri], dialogTitle: 'Compartir ruta' });
      } else {
        try { await FS.writeFile({ path: `Movies/Rutrex/${name}`, data, directory: 'EXTERNAL_STORAGE', recursive: true }); toast('Video guardado en la Galería (Movies/Rutrex) ✔', 3500); }
        catch (e) { await FS.writeFile({ path: `Rutrex/${name}`, data, directory: 'DOCUMENTS', recursive: true }); toast('Video guardado en Documentos/Rutrex ✔', 3500); }
      }
      return;
    }
    const file = new File([st.blob], name, { type: st.blob.type });
    if (share && navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: st.ride.name }); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    toast(share ? 'Tu navegador no permite compartir: se descargó el video.' : 'Video descargado ✔');
  } catch (e) {
    if (e && (e.name === 'AbortError' || /cancel/i.test(e.message || ''))) return;
    console.error(e); toast('No se pudo guardar: ' + (e.message || e));
  }
}
