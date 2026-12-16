/* Pdal — relieve real en 3D para el clip (WebGL2, sin librerías).
   Alturas: Terrain Tiles (Mapzen/AWS, formato Terrarium). Textura: el mapa de OpenStreetMap, oscurecido.
   El terreno se dibuja en un lienzo WebGL aparte; la ruta se proyecta a píxeles y los efectos 2D van encima. */
'use strict';

const T3D = { N: 200, FOV: 40 * Math.PI / 180, SWEEP: 70 * Math.PI / 180, CY: 665 };
const terrainUrl = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const osmUrl = (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;

// Teselas que cubren un cuadrado (cx, cy, side en coordenadas Mercator 0–1). Las esquinas, que se desvanecen, no se piden.
async function tileMosaic(url, z, cx, cy, side, needAll) {
  const n = 2 ** z, t0x = Math.floor((cx - side / 2) * n), t1x = Math.floor((cx + side / 2) * n);
  const t0y = Math.max(0, Math.floor((cy - side / 2) * n)), t1y = Math.min(n - 1, Math.floor((cy + side / 2) * n));
  const jobs = [];
  for (let y = t0y; y <= t1y; y++) for (let x = t0x; x <= t1x; x++) {
    const dx = Math.max(0, Math.abs((x + .5) / n - cx) - .5 / n), dy = Math.max(0, Math.abs((y + .5) / n - cy) - .5 / n);
    if (!needAll && Math.hypot(dx, dy) > side / 2) continue;
    const src = url(z, ((x % n) + n) % n, y);
    jobs.push(loadImg(src).then(img => img || loadImg(src)).then(img => ({ img, x: x - t0x, y: y - t0y })));
  }
  const tiles = await Promise.all(jobs);
  return { tiles, ok: tiles.filter(t => t.img).length / tiles.length, w: (t1x - t0x + 1) * 256, h: (t1y - t0y + 1) * 256, ox: t0x * 256, oy: t0y * 256, scale: n * 256 };
}

// Devuelve el terreno listo para animar, o lanza Error('red') si faltan datos por conexión.
async function prepareTerrain(r) {
  if (!window.WebGL2RenderingContext) throw new Error('webgl');
  const pts = r.points.filter(p => p.lat != null);
  let x0 = 1, x1 = 0, y0 = 1, y1 = 0;
  const X = p => mercX(p.lon, 0) / 256, Y = p => mercY(p.lat, 0) / 256;
  pts.forEach(p => { const x = X(p), y = Y(p); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); });
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, lat = pts[pts.length >> 1].lat;
  const M = 40075016.7 * Math.cos(lat * Math.PI / 180);                    // metros por unidad Mercator
  const side = Math.min(.5, Math.max(Math.hypot(x1 - x0, y1 - y0) * 2.8, 6000 / M));
  const zoomFor = (px, max) => Math.max(1, Math.min(max, Math.floor(Math.log2(px / 256 / side))));
  const dem = await tileMosaic(terrainUrl, zoomFor(760, 14), cx, cy, side, true);
  if (dem.ok < 1) throw new Error('red');
  const map = await tileMosaic(osmUrl, zoomFor(2048, 17), cx, cy, side, false);
  if (map.ok < .9) throw new Error('red');

  // alturas en metros, suavizadas para quitar los escalones del modelo de elevación
  const c = document.createElement('canvas'); c.width = dem.w; c.height = dem.h;
  const g = c.getContext('2d', { willReadFrequently: true });
  dem.tiles.forEach(t => g.drawImage(t.img, t.x * 256, t.y * 256));
  const px = g.getImageData(0, 0, dem.w, dem.h).data;
  let H = new Float32Array(dem.w * dem.h);
  for (let i = 0; i < H.length; i++) H[i] = Math.max(0, px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768);
  for (let pass = 0; pass < 2; pass++) {
    const B = new Float32Array(H.length), w = dem.w, h = dem.h;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const l = y * w + Math.max(0, x - 1), q = y * w + Math.min(w - 1, x + 1), u = Math.max(0, y - 1) * w + x, d = Math.min(h - 1, y + 1) * w + x;
      B[y * w + x] = (H[y * w + x] * 4 + H[l] + H[q] + H[u] + H[d]) / 8;
    }
    H = B;
  }
  const heightM = (mx, my) => {                                            // bilineal en coordenadas Mercator
    const fx = Math.min(dem.w - 1.001, Math.max(0, mx * dem.scale - dem.ox - .5)), fy = Math.min(dem.h - 1.001, Math.max(0, my * dem.scale - dem.oy - .5));
    const i = Math.floor(fx), j = Math.floor(fy), a = fx - i, b = fy - j, k = j * dem.w + i;
    return (H[k] * (1 - a) + H[k + 1] * a) * (1 - b) + (H[k + dem.w] * (1 - a) + H[k + dem.w + 1] * a) * b;
  };

  // malla: cuadrado de lado 1 centrado en el origen; y = altura con exageración moderada (1× a 2,5×)
  const N = T3D.N, V = N + 1, hs = new Float32Array(V * V), inside = [];
  for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
    const u = i / N - .5, v = j / N - .5, h = heightM(cx + u * side, cy + v * side);
    hs[j * V + i] = h; if (u * u + v * v < .2) inside.push(h);
  }
  inside.sort((a, b) => a - b);
  const lo = inside[Math.floor(inside.length * .02)], hi = inside[Math.floor(inside.length * .98)], sideM = side * M;
  const exag = Math.min(2.5, Math.max(1, .15 / Math.max(1e-6, (hi - lo) / sideM))), k = exag / sideM;
  const hAt = (u, v) => (heightM(cx + u * side, cy + v * side) - lo) * k;

  // textura: mapa oscurecido
  const tex = document.createElement('canvas'), TS = 2048; tex.width = tex.height = TS;
  const tg = tex.getContext('2d'), f = TS / (side * map.scale);
  tg.fillStyle = '#141a20'; tg.fillRect(0, 0, TS, TS);
  tg.filter = 'invert(0.92) hue-rotate(180deg) brightness(0.8) contrast(0.95) saturate(0.45)';
  map.tiles.forEach(t => t.img && tg.drawImage(t.img, (map.ox + t.x * 256 - (cx - side / 2) * map.scale) * f, (map.oy + t.y * 256 - (cy - side / 2) * map.scale) * f, 256 * f + .5, 256 * f + .5));
  tg.filter = 'none';

  const T = { exag, relief: hi - lo, sideM, hAt, toUV: p => ({ u: (X(p) - cx) / side, v: (Y(p) - cy) / side }) };
  initTerrainGL(T, hs, lo, hi, k, tex);
  return T;
}

const TERRAIN_VS = `#version 300 es
in vec3 p; in vec3 n; uniform mat4 m; out vec3 vp; out vec3 vn;
void main(){ vp=p; vn=n; gl_Position=m*vec4(p,1.); }`;
const TERRAIN_FS = `#version 300 es
precision highp float; in vec3 vp; in vec3 vn; uniform sampler2D t; uniform float top; uniform float mh; uniform float stepM; out vec4 o;
void main(){
  vec3 n=normalize(vn), L=normalize(vec3(-.62,.55,-.45));
  float d=max(dot(n,L),0.), h=clamp(vp.y/top,0.,1.), slope=1.-n.y;
  vec3 c=texture(t,vp.xz+.5).rgb*(.48+1.3*d);
  c+=mix(vec3(.05,.08,.12),vec3(.62,.30,.13),smoothstep(.08,1.,h))*(.18+d)*(.25+1.6*slope)*.75;   // cumbres cálidas, valles fríos
  float e=vp.y/mh/stepM, w=fwidth(e), l=abs(fract(e-.5)-.5);                                        // curvas de nivel
  c+=vec3(1.,.55,.25)*(1.-smoothstep(0.,1.4*w,l))*.16*smoothstep(.02,.12,slope)*(1.-smoothstep(.25,.6,w));
  float r=length(vp.xz)*2.; c=mix(c,vec3(.06,.07,.09),smoothstep(.55,1.,r));
  float a=1.-smoothstep(.8,.99,r); o=vec4(c*a,a);
}`;

function initTerrainGL(T, hs, lo, hi, k, tex) {
  const cv = document.createElement('canvas'); cv.width = CLIP.W; cv.height = CLIP.H;
  const gl = cv.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: true });
  if (!gl) throw new Error('webgl');
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('webgl ' + gl.getShaderInfoLog(s)); return s; };
  const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, TERRAIN_VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, TERRAIN_FS));
  gl.linkProgram(pr); if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error('webgl ' + gl.getProgramInfoLog(pr));
  const N = T3D.N, V = N + 1, pos = new Float32Array(V * V * 6), idx = new Uint16Array(N * N * 6);
  const y = (i, j) => (hs[Math.min(N, Math.max(0, j)) * V + Math.min(N, Math.max(0, i))] - lo) * k;
  for (let j = 0, q = 0; j < V; j++) for (let i = 0; i < V; i++) {
    const nx = (y(i - 1, j) - y(i + 1, j)) * N / 2, nz = (y(i, j - 1) - y(i, j + 1)) * N / 2, l = Math.hypot(nx, 1, nz);
    pos[q++] = i / N - .5; pos[q++] = y(i, j); pos[q++] = j / N - .5; pos[q++] = nx / l; pos[q++] = 1 / l; pos[q++] = nz / l;
  }
  for (let j = 0, q = 0; j < N; j++) for (let i = 0; i < N; i++) { const a = j * V + i; idx.set([a, a + V, a + 1, a + 1, a + V, a + V + 1], q); q += 6; }
  gl.useProgram(pr);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
  [['p', 0], ['n', 12]].forEach(([a, o]) => { const at = gl.getAttribLocation(pr, a); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 3, gl.FLOAT, false, 24, o); });
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, tex); gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T].forEach(w => gl.texParameteri(gl.TEXTURE_2D, w, gl.CLAMP_TO_EDGE));
  const an = gl.getExtension('EXT_texture_filter_anisotropic'); if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  const relief = hi - lo;
  gl.uniform1f(gl.getUniformLocation(pr, 'top'), Math.max(relief * k, 1e-4)); gl.uniform1f(gl.getUniformLocation(pr, 'mh'), k);
  gl.uniform1f(gl.getUniformLocation(pr, 'stepM'), relief > 1200 ? 100 : relief > 400 ? 50 : 20);
  gl.enable(gl.DEPTH_TEST); gl.clearColor(0, 0, 0, 0); gl.viewport(0, 0, CLIP.W, CLIP.H);
  Object.assign(T, { gl, cv, um: gl.getUniformLocation(pr, 'm'), count: idx.length });
}

// cámara en órbita alrededor del centro de la ruta
function terrainCam(T, ang, pitch, dist) {
  const cp = Math.cos(pitch), sp = Math.sin(pitch), ca = Math.cos(ang), sa = Math.sin(ang), [tx, ty, tz] = T.target;
  const eye = [tx + dist * cp * sa, ty + dist * sp, tz + dist * cp * ca];
  const rx = [ca, 0, -sa], up = [-sp * sa, cp, -sp * ca], bk = [cp * sa, sp, cp * ca];
  const F = 1 / Math.tan(T3D.FOV / 2), A = F * CLIP.H / CLIP.W, oy = 1 - 2 * T3D.CY / CLIP.H;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return { eye, A, F, oy, rx, up, bk, tr: [-dot(rx, eye), -dot(up, eye), -dot(bk, eye)],
    project(p) {
      const x = dot(rx, p) + this.tr[0], y = dot(up, p) + this.tr[1], w = -(dot(bk, p) + this.tr[2]);
      return { x: (A * x / w + 1) / 2 * CLIP.W, y: (1 - (F * y / w + oy)) / 2 * CLIP.H, w };
    } };
}
// ¿un cerro tapa este punto de la ruta?
function terrainHidden(T, eye, p) {
  for (let s = 1; s <= 24; s++) {
    const f = (s / 24) ** 1.6 * .8, x = p[0] + (eye[0] - p[0]) * f, y = p[1] + (eye[1] - p[1]) * f, z = p[2] + (eye[2] - p[2]) * f;
    if (Math.abs(x) > .5 || Math.abs(z) > .5) return false;
    if (T.hAt(x, z) > y + .002) return true;
  }
  return false;
}
// apoya la ruta sobre el terreno y busca la cámara más baja que la deje ver completa
function attachRoute(T, path) {
  T.pts = path.map(p => { const { u, v } = T.toUV(p); return [u, T.hAt(u, v) + .0025, v]; });
  const ys = T.pts.map(p => p[1]).sort((a, b) => a - b);
  T.target = [0, ys[ys.length >> 1], 0];
  const angs = Array.from({ length: 9 }, (_, i) => (i / 8 - .5) * T3D.SWEEP), some = T.pts.filter((p, i) => i % Math.ceil(T.pts.length / 90) === 0);
  for (let deg = 30; deg <= 62; deg += 4) {
    const pitch = deg * Math.PI / 180;
    let a = .15, b = 6;
    for (let it = 0; it < 22; it++) {
      const d = (a + b) / 2;
      const fits = angs.every(g => { const cam = terrainCam(T, g, pitch, d); return T.pts.every(p => { const q = cam.project(p); return q.w > .05 && q.x > 75 && q.x < CLIP.W - 75 && q.y > 425 && q.y < 900; }); });
      if (fits) b = d; else a = d;
    }
    T.pitch = pitch; T.dist = b;
    let hid = 0, clear = true;
    angs.forEach(g => { const { eye } = terrainCam(T, g, pitch, b); some.forEach(p => (hid += terrainHidden(T, eye, p))); if (Math.abs(eye[0]) < .5 && Math.abs(eye[2]) < .5 && T.hAt(eye[0], eye[2]) > eye[1] - .04) clear = false; });
    if (clear && hid / (some.length * angs.length) < .08) break;
  }
}
// dibuja un cuadro y devuelve la ruta proyectada {x, y, d, g, hid}
function drawTerrain(T, path, tMs) {
  const t = Math.min(1, tMs / (CLIP.DRAW + CLIP.HOLD)), ang = (easeInOut(t) - .5) * T3D.SWEEP, cam = terrainCam(T, ang, T.pitch, T.dist);
  const { gl } = T, { A, F, oy, rx, up, bk, tr } = cam, nr = .02, fr = 12, c = (fr + nr) / (nr - fr), e = 2 * fr * nr / (nr - fr);
  const col = i => [A * rx[i], F * up[i] - oy * bk[i], c * bk[i], -bk[i]];
  gl.uniformMatrix4fv(T.um, false, [...col(0), ...col(1), ...col(2), A * tr[0], F * tr[1] - oy * tr[2], c * tr[2] + e, -tr[2]]);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.drawElements(gl.TRIANGLES, T.count, gl.UNSIGNED_SHORT, 0);
  return path.map((p, i) => { const q = cam.project(T.pts[i]); return { x: q.x, y: q.y, d: p.d, g: p.g, hid: terrainHidden(T, cam.eye, T.pts[i]) }; });
}
function freeTerrain(T) { const x = T && T.gl && T.gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); }

// ---------- clips 3D en espera de internet ----------
const Clip3D = {
  list: () => JSON.parse(localStorage.getItem('rutrex_clip3d') || '[]'),
  save(l) { localStorage.setItem('rutrex_clip3d', JSON.stringify(l.slice(-10))); },
  add(id) { this.save(this.list().filter(x => x !== id).concat(id)); },
  remove(id) { this.save(this.list().filter(x => x !== id)); if (!this.list().length) $('clipBanner').hidden = true; },
  async online() { if (!navigator.onLine) return false; return !!(await loadImg(terrainUrl(0, 0, 0) + '?t=' + Date.now())); },
  // ofrece crear el clip pendiente apenas vuelve la conexión (nunca mientras se graba)
  async check() {
    if (!this.list().length || ride || this.busy || document.visibilityState !== 'visible') return;
    this.busy = true;
    try {
      if (!(await this.online())) return;
      const open = clipState && clipState.wait3d && clipState.ride;
      if (open) { if (!clipState.saving) openClip(open); return; }
      if (clipState) return;
      let r = null;
      for (const id of this.list().reverse()) { r = await DB.getRide(id); if (r) break; this.remove(id); }
      if (!r) return;
      $('clipBannerTxt').textContent = r.name; $('clipBanner').hidden = false;
      $('btnClip3d').onclick = async () => { $('clipBanner').hidden = true; await show('detail', r.id); openClip(r); };
      $('btnClip3dLater').onclick = () => { this.remove(r.id); $('clipBanner').hidden = true; };
    } finally { this.busy = false; }
  },
};
window.addEventListener('online', () => setTimeout(() => Clip3D.check(), 1500));
document.addEventListener('visibilitychange', () => Clip3D.check());
setInterval(() => Clip3D.list().length && Clip3D.check(), 60000);
