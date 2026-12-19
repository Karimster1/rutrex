/* Pdal (antes Rutrex) — registro de rutas en bici (PWA). Todo se guarda en el dispositivo (IndexedDB). */
'use strict';
window.addEventListener('error', e => { const t = document.getElementById('toast'); if (t) { t.textContent = 'Error: ' + e.message; t.hidden = false; } console.error('RUTREX', e.message, e.filename, e.lineno); });
window.addEventListener('unhandledrejection', e => console.error('RUTREX promesa', e.reason && (e.reason.message || e.reason)));

// ---------- utilidades ----------
const $ = id => document.getElementById(id);
const nf = (n, d = 0) => (isFinite(n) ? n : 0).toLocaleString('es-CL', { minimumFractionDigits: d, maximumFractionDigits: d });
const fmtTime = ms => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const fmtPace = (ms, km) => { if (km <= 0) return '–'; const s = ms / 1000 / km; return `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`; };
const fmtDate = t => new Date(t).toLocaleString('es-CL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const R = 6371008.8;
function haversine(a, b) {
  const toR = Math.PI / 180, dLat = (b.lat - a.lat) * toR, dLon = (b.lon - a.lon) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function toast(msg, ms = 2600) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}
function rideName(t) {
  const h = new Date(t).getHours();
  return h < 5 ? 'Ruta nocturna' : h < 12 ? 'Ruta de la mañana' : h < 14 ? 'Ruta del mediodía' : h < 20 ? 'Ruta de la tarde' : 'Ruta nocturna';
}

// ---------- ajustes ----------
const DEF = { nick: '', bike: '', weight: 75, autoPause: true, wake: true, eco: true, sim: false, acc: 30, clip3d: true };
// Las claves internas (rutrex_*, base 'rutrex') se mantienen: cambiarlas borraría las rutas y ajustes guardados.
const S = Object.assign({}, DEF, JSON.parse(localStorage.getItem('rutrex_settings') || '{}'));
if (S.acc < 15) S.acc = DEF.acc;
const saveSettings = () => localStorage.setItem('rutrex_settings', JSON.stringify(S));

// ---------- base de datos (IndexedDB) ----------
const DB = {
  _db: null,
  open() {
    if (this._db) return Promise.resolve(this._db);
    return new Promise((res, rej) => {
      const r = indexedDB.open('rutrex', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('rides', { keyPath: 'id' }); r.result.createObjectStore('kv'); };
      r.onsuccess = () => res(this._db = r.result);
      r.onerror = () => rej(r.error);
    });
  },
  async tx(store, mode, fn) {
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction(store, mode), st = t.objectStore(store);
      const req = fn(st);
      t.oncomplete = () => res(req && req.result);
      t.onerror = () => rej(t.error);
    });
  },
  allRides() { return this.tx('rides', 'readonly', s => s.getAll()); },
  getRide(id) { return this.tx('rides', 'readonly', s => s.get(id)); },
  putRide(r) { return this.tx('rides', 'readwrite', s => s.put(r)); },
  delRide(id) { return this.tx('rides', 'readwrite', s => s.delete(id)); },
  clearRides() { return this.tx('rides', 'readwrite', s => s.clear()); },
  get(k) { return this.tx('kv', 'readonly', s => s.get(k)); },
  set(k, v) { return this.tx('kv', 'readwrite', s => s.put(v, k)); },
  del(k) { return this.tx('kv', 'readwrite', s => s.delete(k)); },
};

// ---------- cálculo de métricas ----------
// MET aproximados para ciclismo según velocidad (Compendium of Physical Activities)
function met(kmh) { return kmh < 10 ? 4 : kmh < 16 ? 6 : kmh < 19 ? 6.8 : kmh < 22 ? 8 : kmh < 25 ? 10 : kmh < 30 ? 12 : 15.8; }

class Tracker {
  constructor() {
    Object.assign(this, { points: [], dist: 0, moving: 0, gain: 0, loss: 0, maxSpd: 0, kcal: 0, splits: [],
      seg: 0, eleS: null, eleRef: null, spd: 0, grade: 0, stillSince: null, rejected: 0 });
  }
  static from(o) { const t = Object.assign(new Tracker(), o); t.seg++; return t; }
  newSegment() { this.seg++; }
  get last() { return this.points[this.points.length - 1]; }
  // p = {lat, lon, ele, t, acc, speed(m/s|null)} → devuelve true si el punto se guardó
  feed(p, weightKg, maxAcc = 30) {
    if (p.acc != null && p.acc > maxAcc) { this.rejected++; return false; }
    const prev = this.last && this.last.g === this.seg ? this.last : null;
    let d = 0, dt = 0, v = 0;
    if (prev) {
      d = haversine(prev, p); dt = (p.t - prev.t) / 1000;
      if (dt <= 0) return false;
      v = d / dt;
      if (v > 25) { this.rejected++; return false; }                       // salto imposible (>90 km/h)
      const gpsV = p.speed != null && p.speed >= 0 ? p.speed : v;
      this.spd = this.spd * 0.4 + gpsV * 3.6 * 0.6;
      if (d < Math.max(3, (p.acc || 0) * 0.25) && dt < 5) return false;    // ruido estando detenido
    }
    // altura suavizada + histéresis de 3 m para el desnivel acumulado
    let ele = null;
    if (p.ele != null && isFinite(p.ele)) {
      this.eleS = this.eleS == null ? p.ele : this.eleS + 0.3 * (p.ele - this.eleS);
      if (this.eleRef == null) this.eleRef = this.eleS;
      const de = this.eleS - this.eleRef;
      if (de >= 3) { this.gain += de; this.eleRef = this.eleS; }
      else if (de <= -3) { this.loss -= de; this.eleRef = this.eleS; }
      ele = Math.round(this.eleS * 10) / 10;
    }
    if (prev) {
      this.dist += d;
      const segKmh = v * 3.6;
      if (segKmh >= 3 && dt < 30) {                                        // en movimiento
        this.moving += dt * 1000;
        this.kcal += met(segKmh) * weightKg * dt / 3600;
        if (this.spd > this.maxSpd && (p.acc == null || p.acc <= 20)) this.maxSpd = Math.min(this.spd, segKmh * 1.3);
      }
    }
    const pt = { lat: p.lat, lon: p.lon, ele, t: p.t, s: Math.round(this.spd * 10) / 10, d: Math.round(this.dist), g: this.seg };
    this.points.push(pt);
    // pendiente sobre los últimos ~80 m
    if (ele != null) {
      for (let i = this.points.length - 2; i >= 0; i--) {
        const q = this.points[i];
        if (this.dist - q.d >= 80) { if (q.ele != null) this.grade = (ele - q.ele) / (this.dist - q.d) * 100; break; }
      }
    }
    // parciales por km
    while (Math.floor(this.dist / 1000) > this.splits.length) {
      this.splits.push({ km: this.splits.length + 1, moving: this.moving, gain: this.gain, ele });
    }
    return true;
  }
  summary() {
    const eles = this.points.map(p => p.ele).filter(e => e != null);
    const ext = f => eles.length ? eles.reduce((a, b) => f(a, b)) : null;
    return { dist: this.dist, moving: this.moving, gain: this.gain, loss: this.loss, maxSpd: this.maxSpd, kcal: this.kcal,
      eleMin: ext(Math.min), eleMax: ext(Math.max), splits: this.splits };
  }
}

// ---------- mapa (Leaflet; si no carga, dibujo simple en canvas) ----------
function makeMap(el) {
  if (window.L) {
    const m = L.map(el, { zoomControl: false, attributionControl: true }).setView([-33.4372, -70.6345], 13);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(m);
    const lines = L.layerGroup().addTo(m), cpg = L.layerGroup().addTo(m);
    let me = null, start = null, line = null, lineG = null, lineN = 0, drawn = 0;
    return {
      route(points) {
        // solo agrega los puntos nuevos, en tramos de 300: el costo no crece con el largo de la ruta
        while (drawn < points.length) {
          const p = points[drawn], prev = points[drawn - 1], add = [];
          const fresh = !line || p.g !== lineG || lineN >= 300;
          if (fresh) { lineG = p.g; lineN = 0; if (prev && prev.g === p.g) add.push([prev.lat, prev.lon]); }
          while (drawn < points.length && points[drawn].g === lineG && lineN < 300) { add.push([points[drawn].lat, points[drawn].lon]); drawn++; lineN++; }
          if (fresh) line = L.polyline(add, { color: '#ff6a1a', weight: 5 }).addTo(lines);
          else line.setLatLngs(line.getLatLngs().concat(add));
        }
        if (points.length) {
          const a = points[0];
          if (start) start.setLatLng([a.lat, a.lon]); else start = L.circleMarker([a.lat, a.lon], { radius: 6, color: '#fff', fillColor: '#22c55e', fillOpacity: 1, weight: 2 }).addTo(m);
        }
      },
      end(p) { L.circleMarker([p.lat, p.lon], { radius: 6, color: '#fff', fillColor: '#ef4444', fillOpacity: 1, weight: 2 }).addTo(lines); },
      me(lat, lon, follow) {
        if (!me) me = L.marker([lat, lon], { icon: L.divIcon({ className: '', html: '<div class="me-dot"></div>', iconSize: [16, 16], iconAnchor: [11, 11] }) }).addTo(m);
        else me.setLatLng([lat, lon]);
        if (follow) m.panTo([lat, lon], { animate: !ride });
      },
      center(lat, lon) { m.setView([lat, lon], Math.max(m.getZoom(), 15)); },
      fit(points) { if (points.length > 1) m.fitBounds(points.map(p => [p.lat, p.lon]), { padding: [20, 20] }); else if (points.length) m.setView([points[0].lat, points[0].lon], 15); },
      resize() { m.invalidateSize(); },
      reset() { lines.clearLayers(); line = null; drawn = 0; if (start) { m.removeLayer(start); start = null; } },
      cps(list, points, onTap) {                                            // banderas de checkpoint
        cpg.clearLayers();
        list.forEach((cp, i) => {
          const p = pointAtD(points, cp.d); if (!p) return;
          const html = `<div class="cp-flag${cp.auto ? ' auto' : ''}"><i></i><b></b></div>`;
          const mk = L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html, iconSize: [0, 0], iconAnchor: [0, 0] }) }).addTo(cpg);
          mk.getElement().querySelector('b').textContent = cp.name;
          if (onTap) mk.on('click', () => onTap(i));
        });
      },
      onPick(fn) { m.off('click'); if (fn) m.on('click', e => fn(e.latlng.lat, e.latlng.lng)); el.classList.toggle('picking', !!fn); },
    };
  }
  // respaldo sin internet: traza la ruta en un canvas
  const c = document.createElement('canvas'); c.className = 'map-fallback'; el.appendChild(c);
  let pts = [], meP = null;
  const draw = () => {
    const w = c.width = el.clientWidth * devicePixelRatio, h = c.height = el.clientHeight * devicePixelRatio;
    const g = c.getContext('2d'); g.clearRect(0, 0, w, h);
    const all = meP ? pts.concat([meP]) : pts; if (!all.length) return;
    const lat0 = all.reduce((a, p) => a + p.lat, 0) / all.length, k = Math.cos(lat0 * Math.PI / 180);
    const xs = all.map(p => p.lon * k), ys = all.map(p => p.lat);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const sc = Math.min((w - 40) / ((x1 - x0) || 1e-4), (h - 40) / ((y1 - y0) || 1e-4));
    const P = p => [w / 2 + (p.lon * k - (x0 + x1) / 2) * sc, h / 2 - (p.lat - (y0 + y1) / 2) * sc];
    g.strokeStyle = '#ff6a1a'; g.lineWidth = 4 * devicePixelRatio; g.lineJoin = 'round'; g.beginPath();
    pts.forEach((p, i) => { const [x, y] = P(p); (i && p.g === pts[i - 1].g) ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
    if (meP) { const [x, y] = P(meP); g.fillStyle = '#fff'; g.beginPath(); g.arc(x, y, 7 * devicePixelRatio, 0, 7); g.fill(); }
  };
  return { route(p) { pts = p; draw(); }, end() {}, me(lat, lon) { meP = { lat, lon }; draw(); }, center() {}, fit() { draw(); }, resize: draw, reset() { pts = []; draw(); }, cps() {}, onPick() {} };
}

// ---------- gráficos ----------
function drawSeries(canvas, xs, ys, { color = '#ff6a1a', unit = 'm', dec = 0 } = {}) {
  const w = canvas.width = canvas.clientWidth * devicePixelRatio, h = canvas.height = canvas.clientHeight * devicePixelRatio || 110 * devicePixelRatio;
  const g = canvas.getContext('2d'), dp = devicePixelRatio; g.clearRect(0, 0, w, h);
  const idx = ys.map((y, i) => i).filter(i => ys[i] != null);
  g.font = `${11 * dp}px system-ui`; g.fillStyle = '#8e9aa8';
  if (idx.length < 2) { g.fillText('Sin datos todavía', 8 * dp, h / 2); return; }
  let y0 = Infinity, y1 = -Infinity; idx.forEach(i => { y0 = Math.min(y0, ys[i]); y1 = Math.max(y1, ys[i]); });
  if (y1 - y0 < 10) { const m = (y0 + y1) / 2; y0 = m - 5; y1 = m + 5; }
  const x0 = xs[idx[0]], x1 = xs[idx[idx.length - 1]] || 1;
  const L = 40 * dp, T = 8 * dp, B = 18 * dp, W = w - L - 6 * dp, H = h - T - B;
  const X = x => L + (x - x0) / ((x1 - x0) || 1) * W, Y = y => T + (1 - (y - y0) / (y1 - y0)) * H;
  g.strokeStyle = '#2b333d'; g.lineWidth = 1;
  [y0, (y0 + y1) / 2, y1].forEach(v => { g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(w, Y(v)); g.stroke(); g.fillText(nf(v, dec), 2 * dp, Y(v) + 4 * dp); });
  g.fillText(unit, L + W / 2 - g.measureText(unit).width / 2, h - 4 * dp);
  g.fillText(nf(x0 / 1000, 1) + ' km', L, h - 4 * dp);
  const lbl = nf(x1 / 1000, 1) + ' km'; g.fillText(lbl, w - g.measureText(lbl).width - 4 * dp, h - 4 * dp);
  const grad = g.createLinearGradient(0, T, 0, T + H); grad.addColorStop(0, color + 'aa'); grad.addColorStop(1, color + '08');
  g.beginPath(); g.moveTo(X(xs[idx[0]]), T + H);
  idx.forEach(i => g.lineTo(X(xs[i]), Y(ys[i]))); g.lineTo(X(xs[idx[idx.length - 1]]), T + H); g.closePath();
  g.fillStyle = grad; g.fill();
  g.beginPath(); idx.forEach((i, k) => k ? g.lineTo(X(xs[i]), Y(ys[i])) : g.moveTo(X(xs[i]), Y(ys[i])));
  g.strokeStyle = color; g.lineWidth = 2 * dp; g.stroke();
}
function drawThumb(canvas, points) {
  const dp = devicePixelRatio, w = canvas.width = 72 * dp, h = canvas.height = 72 * dp, g = canvas.getContext('2d');
  if (points.length < 2) return;
  const k = Math.cos(points[0].lat * Math.PI / 180);
  const xs = points.map(p => p.lon * k), ys = points.map(p => p.lat);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const sc = Math.min((w - 12 * dp) / ((x1 - x0) || 1e-5), (h - 12 * dp) / ((y1 - y0) || 1e-5));
  g.strokeStyle = '#ff6a1a'; g.lineWidth = 2.5 * dp; g.lineJoin = 'round'; g.beginPath();
  points.forEach((p, i) => { const x = w / 2 + (xs[i] - (x0 + x1) / 2) * sc, y = h / 2 - (ys[i] - (y0 + y1) / 2) * sc; i ? g.lineTo(x, y) : g.moveTo(x, y); });
  g.stroke();
}

// ---------- fuente de posiciones: GPS real o simulación ----------
const Sim = {
  on: false, mult: 5, timer: null, t: 0, lastReal: 0, st: null,
  start() {
    this.on = true; this.t = Date.now(); this.lastReal = performance.now();
    this.st = { lat: -33.4372, lon: -70.6345, hd: 60, d: 0, stopLeft: 0, nextStop: 2500 + Math.random() * 1500 };
    const last = ride && ride.tr.last;                                     // ruta recuperada: seguir desde donde quedó
    if (last) { Object.assign(this.st, { lat: last.lat, lon: last.lon, d: last.d, nextStop: last.d + 2000 }); this.t = Math.max(this.t, last.t + 1000); }
    this.timer = setInterval(() => this.tick(), 200);
  },
  stop() { this.on = false; clearInterval(this.timer); },
  now() { return this.on ? this.t : Date.now(); },
  ele(d) { return 570 + 110 * Math.sin(d / 2600) + 35 * Math.sin(d / 650 + 1) + 8 * Math.sin(d / 170); },
  tick() {
    const nowR = performance.now(), steps = Math.round((nowR - this.lastReal) / 1000 * this.mult);
    if (steps < 1) return;
    this.lastReal += steps * 1000 / this.mult;
    for (let i = 0; i < steps; i++) {
      this.t += 1000;
      const s = this.st, riding = ride && ride.state === 'rec';
      let v = 0;
      if (riding) {
        if (s.stopLeft > 0) s.stopLeft--;                                   // semáforo
        else {
          const grade = (this.ele(s.d + 10) - this.ele(s.d)) / 10;
          v = Math.min(55, Math.max(7, 27 - grade * 260 + (Math.random() - .5) * 3)) / 3.6;
          s.d += v;
          s.hd += (Math.random() - .5) * 5 + 0.9 * Math.sin(s.d / 1400);
          const r = s.hd * Math.PI / 180;
          s.lat += v * Math.cos(r) / 111320;
          s.lon += v * Math.sin(r) / (111320 * Math.cos(s.lat * Math.PI / 180));
          if (s.d > s.nextStop) { s.stopLeft = 12 + Math.round(Math.random() * 20); s.nextStop = s.d + 2000 + Math.random() * 2500; }
        }
      }
      const jitter = () => (Math.random() - .5) * 2e-5;
      onPosition({ coords: { latitude: s.lat + jitter(), longitude: s.lon + jitter(), altitude: this.ele(s.d) + (Math.random() - .5) * 4,
        accuracy: 4 + Math.random() * 6, speed: v }, timestamp: this.t });
    }
  },
};
const now = () => Sim.now();

// En la app Android (Capacitor) se usa un servicio en primer plano: el GPS sigue con la pantalla bloqueada.
const NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
const plugin = name => NATIVE && ((window.Capacitor.registerPlugin && window.Capacitor.registerPlugin(name)) || (window.Capacitor.Plugins || {})[name]);
const BG = plugin('BackgroundGeolocation');
let watchId = null, bgId = null, srcGen = 0;
function startSource() {
  stopSource();
  $('simBanner').hidden = !S.sim;
  if (S.sim) { lastFix = null; Sim.mult = +$('simSpeed').value; Sim.start(); setBadge('good', 'GPS simulado'); return; }
  if (BG) {
    setBadge('fair', 'Buscando GPS…');
    // Grabando: servicio en primer plano y un aviso cada 5 m (detenido en un semáforo no despierta al procesador).
    const rec = ride && ride.state === 'rec', gen = srcGen;
    Promise.resolve(BG.addWatcher(Object.assign({ requestPermissions: true, stale: false, distanceFilter: rec ? 5 : 0 },
      rec ? { backgroundTitle: 'Pdal está grabando tu ruta', backgroundMessage: 'Toca para volver a la app.' } : {}), (loc, err) => {
      if (gen !== srcGen) return;
      if (err) {
        setBadge('bad', 'Sin permiso');
        if (err.code === 'NOT_AUTHORIZED' && confirm('Pdal necesita tu ubicación para registrar rutas. ¿Abrir los ajustes?')) BG.openSettings();
        return;
      }
      onPosition({ coords: { latitude: loc.latitude, longitude: loc.longitude, altitude: loc.altitude, accuracy: loc.accuracy, speed: loc.speed }, timestamp: loc.time });
    })).then(id => { if (gen === srcGen) bgId = id; else BG.removeWatcher({ id }); });   // si ya se reemplazó, no dejar dos GPS activos
    return;
  }
  if (!('geolocation' in navigator)) { setBadge('bad', 'Sin GPS'); hint('Este navegador no tiene geolocalización. Activa el modo simulación en Ajustes para probar.'); return; }
  setBadge('fair', 'Buscando GPS…');
  watchId = navigator.geolocation.watchPosition(onPosition, err => {
    setBadge('bad', err.code === 1 ? 'Sin permiso' : 'Sin señal');
    hint(err.code === 1 ? 'Debes permitir la ubicación para registrar rutas.' : 'No hay señal GPS. Al aire libre mejora.', true);
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
}
function stopSource() {
  srcGen++;
  if (watchId != null) navigator.geolocation.clearWatch(watchId); watchId = null;
  if (bgId != null) BG.removeWatcher({ id: bgId }); bgId = null;
  Sim.stop();
}
// En Android se apaga el GPS al salir de la app solo si no hay una ruta grabándose (ahorra batería).
if (NATIVE) document.addEventListener('visibilitychange', () => {
  if (S.sim) return;
  if (document.visibilityState === 'hidden' && !(ride && ride.state === 'rec')) stopSource();
  if (document.visibilityState === 'visible' && bgId == null) startSource();
});
function setBadge(cls, txt) { const b = $('gpsBadge'); b.className = 'gps ' + cls; b.querySelector('span').textContent = txt; }
function hint(txt, offerSim) {
  const h = $('hint'); h.textContent = txt;
  if (offerSim && !S.sim) {
    const a = document.createElement('a'); a.href = '#'; a.textContent = ' Probar con simulación'; a.style.color = 'var(--accent)';
    a.onclick = e => { e.preventDefault(); S.sim = true; saveSettings(); $('sSim').checked = true; startSource(); hint(''); };
    h.appendChild(a);
  }
}

// ---------- grabación ----------
let ride = null;          // {id, name, start, state:'rec'|'paused', activeMs, resumeAt, tr}
let lastFix = null, follow = true, liveMap, lastSave = 0;
// ¿Se está viendo la pantalla de grabación? Si no, no se toca mapa, gráfico ni números (ahorra batería).
const uiActive = () => document.visibilityState === 'visible' && !Eco.on && !$('view-record').hidden;

function onPosition(pos) {
  const c = pos.coords, before = lastFix;
  lastFix = { lat: c.latitude, lon: c.longitude, ele: c.altitude, acc: c.accuracy, t: S.sim ? pos.timestamp : Date.now(), speed: c.speed };
  const ui = uiActive();
  if (!S.sim && ui) setBadge(c.accuracy <= 10 ? 'good' : c.accuracy <= S.acc ? 'fair' : 'bad', `GPS ±${Math.round(c.accuracy)} m`);
  if (ui) liveMap.me(c.latitude, c.longitude, follow && (ride || !onPosition.centered));
  if (ui && !onPosition.centered) { liveMap.center(c.latitude, c.longitude); onPosition.centered = true; }
  if (!ride || ride.state !== 'rec') { if (ui && c.altitude != null) setText('mEle', nf(c.altitude)); return; }
  const ok = ride.tr.feed(lastFix, S.weight, S.acc);
  if (ok) {
    if (ui) liveMap.route(ride.tr.points);
    if (Math.abs(now() - lastSave) > 30000) { lastSave = now(); persistCurrent(); }
  }
  // El ahorro de energía de Android puede apagar el GPS junto con la pantalla: avisar si quedó un hueco
  if (NATIVE && !S.sim && before && before.t >= ride.resumeAt && lastFix.t - before.t > 60000 && haversine(before, lastFix) > 300) {
    const txt = `Faltan ${Math.round((lastFix.t - before.t) / 60000)} min de GPS. Si usas ahorro de energía, no apagues la pantalla: usa la pantalla de ahorro.`;
    hint(txt); toast(txt, 9000);
  }
}

// La ruta en curso se guarda por bloques de 500 puntos: cada vez se reescribe solo el último, no la ruta entera.
const CHUNK = 500, chunkKey = k => 'cur:' + String(k).padStart(6, '0'), chunkRange = () => IDBKeyRange.bound('cur:', 'cur:\uffff');
let savedN = 0;            // puntos ya guardados en bloques
const clearCurrent = () => { savedN = 0; RideLog.clear(); return DB.tx('kv', 'readwrite', s => { s.delete(chunkRange()); s.delete('current'); }); };
function persistCurrent() {
  if (!ride) return clearCurrent();
  RideLog.append();
  // Con la pantalla apagada Android congela IndexedDB: no encolar guardados, hacer uno solo al volver
  if (persistCurrent.busy) { persistCurrent.again = true; return; }
  persistCurrent.busy = true;
  const { tr, ...rest } = ride, { points, ...t } = tr, n = points.length, id = ride.id;
  return DB.tx('kv', 'readwrite', s => {
    for (let k = Math.floor(savedN / CHUNK); k * CHUNK < n; k++) s.put(points.slice(k * CHUNK, (k + 1) * CHUNK), chunkKey(k));
    s.put(Object.assign({}, rest, { tr: t, n }), 'current');
  }).then(() => { if (ride && ride.id === id) savedN = n; }, e => console.warn('respaldo', e)).then(() => {
    persistCurrent.busy = false;
    if (persistCurrent.again) { persistCurrent.again = false; if (ride) return persistCurrent(); }
  });
}
// Bitácora de la ruta en curso en un archivo del teléfono: a diferencia de IndexedDB, se escribe también con el teléfono bloqueado.
// Cada línea es {ride, tr, from, p}: el estado al momento y solo los puntos nuevos desde la línea anterior.
const RideLog = {
  file: { path: 'ruta-en-curso.jsonl', directory: 'DATA' }, id: null, n: 0, busy: false, q: Promise.resolve(),
  get fs() { return plugin('Filesystem'); },
  append() {
    if (!this.fs || !ride || this.busy) return;
    const { tr, ...rest } = ride, { points, ...t } = tr, id = ride.id, first = this.id !== id, from = first ? 0 : this.n;
    const data = JSON.stringify({ ride: rest, tr: t, from, p: points.slice(from) }) + '\n';
    this.id = id; this.n = points.length; this.busy = true;
    this.q = this.q.then(() => this.fs[first ? 'writeFile' : 'appendFile']({ ...this.file, data, encoding: 'utf8' }))
      .catch(e => { console.warn('bitácora', e); if (this.id === id) this.id = null; })          // la próxima vez se reescribe entera
      .then(() => { this.busy = false; });
  },
  clear() { this.id = null; if (this.fs) this.q = this.q.then(() => this.fs.deleteFile(this.file)).catch(() => {}); return this.q; },
  async read() {
    if (!this.fs) return null;
    try { return this.parse((await this.fs.readFile({ ...this.file, encoding: 'utf8' })).data); } catch (e) { return null; }
  },
  parse(txt) {
    let last = null, pts = [];
    for (const l of txt.split('\n')) {
      let r; try { r = JSON.parse(l); } catch (e) { continue; }                                    // línea cortada por el cierre
      if (r.from > pts.length) break;
      pts.length = r.from; for (const p of r.p) pts.push(p);
      last = r;
    }
    return last && Object.assign({}, last.ride, { tr: Object.assign({}, last.tr, { points: pts }) });
  },
};
async function loadCurrent() {
  const cur = await DB.get('current');
  if (cur && cur.tr && !cur.tr.points) cur.tr.points = (await DB.tx('kv', 'readonly', s => s.getAll(chunkRange()))).flat().slice(0, cur.n);
  // (las versiones ≤1.0.11 guardaban los puntos dentro de tr)
  const log = await RideLog.read(), size = c => c && c.tr && c.tr.points ? c.tr.points.length : 0;
  const best = log && (!cur || (log.id === cur.id ? size(log) > size(cur) : log.start > cur.start)) ? log : cur;
  if (best && await DB.getRide(best.id)) { await clearCurrent(); return null; }                     // ya se había guardado
  return best;
}

let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && (S.wake || S.eco || Eco.on) && 'wakeLock' in navigator && !wakeLock) {
      const w = await navigator.wakeLock.request('screen');
      if (wakeLock) await w.release(); else { wakeLock = w; w.onrelease = () => { if (wakeLock === w) wakeLock = null; }; }
    }
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (e) { /* sin wake lock */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { Eco.touch(); if (ride && ride.state === 'rec') keepAwake(true); refreshLive(); }
  if (ride) persistCurrent();
});

const syncAwake = () => keepAwake(!!((S.wake || S.eco) && ride && ride.state === 'rec'));

// ---------- pantalla de ahorro ----------
// Fondo negro (en pantallas AMOLED los píxeles negros están apagados) con solo los datos esenciales.
// Mantiene la pantalla activa para que el ahorro de energía de Android no corte el GPS.
const Eco = {
  on: false, last: Date.now(), AFTER: 30000,
  touch() { this.last = Date.now(); },
  open() {
    if (this.on || !ride || ride.state !== 'rec') return;
    this.on = true; $('eco').hidden = false; document.body.classList.add('eco-on'); keepAwake(true); this.draw();
  },
  close() {
    if (!this.on) return;
    this.on = false; this.touch(); $('eco').hidden = true; document.body.classList.remove('eco-on');
    if (!S.wake && !S.eco) keepAwake(false);
    refreshLive();
  },
  tick() {
    if (this.on) return ride && ride.state === 'rec' ? this.draw() : this.close();
    if (S.eco && ride && ride.state === 'rec' && Date.now() - this.last > this.AFTER) this.open();
  },
  draw() {
    const L = liveNumbers();
    setText('eSpd', nf(L.spd, 1)); setText('eDist', nf(ride.tr.dist / 1000, 2)); setText('eTime', fmtTime(L.main).replace(/:\d\d$/, ''));
    const m = Math.floor(Date.now() / 60000);                              // se corre un poco cada minuto para no marcar la pantalla
    $('ecoBox').style.transform = `translate(${(m * 7) % 25 - 12}px,${(m * 11) % 61 - 30}px)`;
  },
};

function startRide() {
  const t = now();
  ride = { id: 'r' + t, name: rideName(t), start: t, state: 'rec', activeMs: 0, resumeAt: t, tr: new Tracker() };
  savedN = 0; lastSave = t; Eco.touch();
  liveMap.reset(); follow = true;
  if (lastFix && (now() - lastFix.t) < 10000) ride.tr.feed(Object.assign({}, lastFix, { t }), S.weight, S.acc);
  keepAwake(true); persistCurrent(); updateButtons(); hint(NATIVE ? 'Grabando. Puedes bloquear el teléfono.' : 'Grabando. Deja la pantalla encendida y la app abierta.');
  sourceForRide(); render();
}
// en Android, cambia entre GPS de paseo (solo con la app abierta) y GPS de grabación (servicio en primer plano)
function sourceForRide() { if (BG && !S.sim) startSource(); }
function pauseRide() {
  ride.activeMs += now() - ride.resumeAt; ride.state = 'paused';
  keepAwake(false); persistCurrent(); updateButtons(); hint('En pausa.'); sourceForRide(); render();
}
function resumeRide() {
  ride.resumeAt = now(); ride.state = 'rec'; ride.tr.newSegment();
  keepAwake(true); persistCurrent(); updateButtons(); hint('Grabando.'); Eco.touch(); sourceForRide(); render();
}
async function stopRide() {
  if (ride.state === 'rec') pauseRide();
  const tr = ride.tr;
  if (tr.dist < 50) {
    if (!confirm('La ruta tiene menos de 50 m. ¿Descartarla?')) return;
    ride = null; await clearCurrent(); updateButtons(); resetLive(); hint(''); return;
  }
  if (!confirm('¿Terminar y guardar la ruta?')) return;
  const end = tr.last ? tr.last.t : now();
  const saved = Object.assign({ id: ride.id, name: ride.name, bike: S.bike, start: ride.start, end, active: ride.activeMs, elapsed: end - ride.start }, tr.summary(), { points: tr.points });
  await DB.putRide(saved);
  ride = null; await clearCurrent(); keepAwake(false); updateButtons(); resetLive(); hint('');
  toast('Ruta guardada ✔');
  show('detail', saved.id);
  setTimeout(() => openClip(saved), 400);
}
function updateButtons() {
  const st = ride ? ride.state : 'idle';
  $('btnStart').hidden = st !== 'idle';
  $('btnPause').hidden = st !== 'rec';
  $('btnResume').hidden = st !== 'paused';
  $('btnStop').hidden = st === 'idle';
  $('btnEco').hidden = st !== 'rec';
}
function resetLive() {
  ['mDist', 'mSpd', 'mAvg', 'mMax'].forEach(i => ($(i).textContent = '0,0'));
  $('mDist').textContent = '0,00'; ['mGain', 'mLoss', 'mGrade', 'mKcal'].forEach(i => ($(i).textContent = '0'));
  $('mTime').textContent = $('mElapsed').textContent = '0:00:00'; $('autoPause').hidden = true;
  liveMap.reset(); drawSeries($('profile'), [], []);
}

// refresco de pantalla: una vez por segundo y solo si se está viendo
const setText = (id, v) => { const e = $(id); if (e.textContent !== v) e.textContent = v; };
let lastProfile = 0;
function liveNumbers() {
  const tr = ride.tr, t = now(), rec = ride.state === 'rec';
  const active = ride.activeMs + (rec ? t - ride.resumeAt : 0);
  const stale = !lastFix || t - lastFix.t > 8000;
  return { t, spd: rec && !stale ? tr.spd : 0, main: S.autoPause ? tr.moving : active };
}
function tick() {
  if (document.visibilityState !== 'visible') return;
  Eco.tick(); render();
}
function refreshLive() {                                                   // ponerse al día al volver a la pantalla
  if (!liveMap || !uiActive()) return;
  if (lastFix) liveMap.me(lastFix.lat, lastFix.lon, follow && !!ride);
  if (ride) liveMap.route(ride.tr.points);
  lastProfile = 0; render();
}
function render() {
  if (ride && uiActive()) {
    const tr = ride.tr, { t, spd, main } = liveNumbers();
    setText('mTime', fmtTime(main));
    setText('mElapsed', fmtTime(t - ride.start));
    setText('mDist', nf(tr.dist / 1000, 2));
    setText('mSpd', nf(spd, 1));
    setText('mAvg', nf(main > 0 ? tr.dist / (main / 3600000) / 1000 : 0, 1));
    setText('mMax', nf(tr.maxSpd, 1));
    if (tr.eleS != null) setText('mEle', nf(tr.eleS));
    setText('mGrade', nf(spd > 3 ? tr.grade : 0));
    setText('mGain', nf(tr.gain)); setText('mLoss', nf(tr.loss));
    setText('mKcal', nf(tr.kcal));
    $('autoPause').hidden = !(S.autoPause && ride.state === 'rec' && spd < 3 && tr.points.length > 1);
    if (!lastProfile || performance.now() - lastProfile > 10000) {
      lastProfile = performance.now();
      const st = Math.ceil(tr.points.length / 400) || 1, pp = tr.points.filter((p, i) => i % st === 0 || i === tr.points.length - 1);
      drawSeries($('profile'), pp.map(p => p.d), pp.map(p => p.ele));
    }
  }
}

// ---------- historial ----------
async function renderHistory() {
  const rides = (await DB.allRides()).sort((a, b) => b.start - a.start);
  const km = rides.reduce((a, r) => a + r.dist, 0) / 1000, mov = rides.reduce((a, r) => a + r.moving, 0), gain = rides.reduce((a, r) => a + r.gain, 0);
  $('totals').innerHTML = `<div><b>${nf(km, km < 100 ? 1 : 0)}</b><span>km totales</span></div>
    <div><b>${fmtTime(mov).replace(/:\d\d$/, '')}</b><span>horas</span></div><div><b>${nf(gain)}</b><span>m de desnivel</span></div>`;
  const list = $('rideList'); list.innerHTML = '';
  if (!rides.length) { list.innerHTML = '<div class="empty">Aún no tienes rutas.<br>Sal a pedalear y presiona <b>Iniciar ruta</b>.</div>'; return; }
  rides.forEach(r => {
    const el = document.createElement('div'); el.className = 'ride';
    el.innerHTML = `<canvas></canvas><div class="info"><div class="name"></div><div class="when">${fmtDate(r.start)}</div>
      <div class="nums"><span><b>${nf(r.dist / 1000, 2)}</b> km</span><span>${fmtTime(r.moving)}</span><span>▲ ${nf(r.gain)} m</span></div></div>`;
    el.querySelector('.name').textContent = r.name;
    el.onclick = () => show('detail', r.id);
    list.appendChild(el); drawThumb(el.querySelector('canvas'), r.points);
  });
}

let detailMap = null, current = null;
async function renderDetail(id) {
  const r = await DB.getRide(id); if (!r) return show('history');
  current = r;
  $('dTitle').textContent = r.name; $('dDate').textContent = fmtDate(r.start) + (r.bike ? ' · ' + r.bike : '');
  const km = r.dist / 1000, avg = r.moving > 0 ? km / (r.moving / 3600000) : 0;
  const st = [['Distancia', nf(km, 2), 'km', 1], ['Tiempo en mov.', fmtTime(r.moving), '', 1], ['Vel. media', nf(avg, 1), 'km/h'], ['Vel. máxima', nf(r.maxSpd, 1), 'km/h'],
    ['Desnivel +', nf(r.gain), 'm', 0, 'up'], ['Desnivel −', nf(r.loss), 'm', 0, 'down'], ['Altitud máx.', r.eleMax == null ? '–' : nf(r.eleMax), 'm'], ['Altitud mín.', r.eleMin == null ? '–' : nf(r.eleMin), 'm'],
    ['Tiempo total', fmtTime(r.elapsed), ''], ['Ritmo', fmtPace(r.moving, km), 'min/km'], ['Calorías', nf(r.kcal), 'kcal'], ['Puntos GPS', nf(r.points.length), '']];
  $('dStats').innerHTML = st.map(([l, v, u, big, cls]) => `<div class="stat${big ? ' big' : ''}"><div class="lbl">${l}</div><div class="val ${cls || ''}"><b>${v}</b><small>${u}</small></div></div>`).join('');
  if (!detailMap) detailMap = makeMap($('dMap'));
  detailMap.reset(); detailMap.resize(); detailMap.route(r.points); if (r.points.length) detailMap.end(r.points[r.points.length - 1]); detailMap.fit(r.points);
  cpPick(false); renderCps();
  drawSeries($('dProfile'), r.points.map(p => p.d), r.points.map(p => p.ele));
  drawSeries($('dSpeed'), r.points.map(p => p.d), r.points.map(p => p.s), { color: '#38bdf8', unit: 'km/h' });
  // parciales
  const rows = r.splits.map((s, i) => {
    const prev = r.splits[i - 1] || { moving: 0, gain: 0 }, dt = s.moving - prev.moving;
    return { km: s.km, dt, kmh: dt > 0 ? 3600000 / dt : 0, gain: s.gain - prev.gain };
  });
  const lastKm = km - r.splits.length;
  if (lastKm > 0.05) { const p = r.splits[r.splits.length - 1] || { moving: 0, gain: 0 }, dt = r.moving - p.moving; rows.push({ km: nf(km, 2), dt, kmh: dt > 0 ? lastKm * 3600000 / dt : 0, gain: r.gain - p.gain }); }
  const fast = Math.max(1, ...rows.map(x => x.kmh));
  $('dSplits').innerHTML = rows.length ? '<tr><th>Km</th><th>Tiempo</th><th>km/h</th><th style="width:35%"></th><th>▲ m</th></tr>' + rows.map(x =>
    `<tr><td>${x.km}</td><td>${fmtTime(x.dt).replace(/^0:/, '')}</td><td>${nf(x.kmh, 1)}</td><td><div class="bar" style="width:${x.kmh / fast * 100}%"></div></td><td>${nf(x.gain)}</td></tr>`).join('')
    : '<tr><td class="hint">Ruta de menos de 1 km.</td></tr>';
}

// ---------- checkpoints ----------
// ride.cps = [{ d, name }] solo si el usuario los editó; si no existe, se sugiere el punto de retorno (no se guarda).
function pointAtD(points, d) {
  let lo = 0, hi = points.length - 1; if (hi < 0) return null;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (points[m].d < d) lo = m; else hi = m; }
  return Math.abs(points[hi].d - d) < Math.abs(points[lo].d - d) ? points[hi] : points[lo];
}
// Retorno: el punto más lejano de la partida, si después la ruta vuelve cerca de donde empezó (ida y vuelta o vuelta en círculo).
function turnaround(r) {
  const pts = (r.points || []).filter(p => p.lat != null); if (pts.length < 20 || !(r.dist > 1500)) return null;
  const a = pts[0]; let far = null, R = 0;
  for (const p of pts) { const k = haversine(a, p); if (k > R) { R = k; far = p; } }
  const back = haversine(a, pts[pts.length - 1]);
  if (R < 700 || back > R * 0.35 || far.d < r.dist * 0.15 || far.d > r.dist * 0.85) return null;
  return { d: far.d, name: 'Retorno', auto: true };
}
function checkpointsOf(r) {
  if (Array.isArray(r.cps)) return r.cps;
  const t = turnaround(r); return t ? [t] : [];
}
async function saveCps(list) {
  current.cps = list.map(({ d, name }) => ({ d, name })).sort((a, b) => a.d - b.d);
  await DB.putRide(current); renderCps();
}
function renderCps() {
  const r = current, list = checkpointsOf(r);
  detailMap.cps(list, r.points, i => editCp(i));
  $('cpList').innerHTML = '';
  if (!list.length) $('cpList').innerHTML = '<div class="hint">Sin checkpoints. Agrega uno tocando el mapa.</div>';
  list.forEach((cp, i) => {
    const row = document.createElement('div'); row.className = 'cp-row';
    row.innerHTML = `<span class="cp-ico">🚩</span><div class="cp-txt"><b></b><small>km ${nf(cp.d / 1000, 1)}${cp.auto ? ' · detectado solo' : ''}</small></div><button class="cp-b" aria-label="Renombrar">✎</button><button class="cp-b" aria-label="Quitar">✕</button>`;
    row.querySelector('b').textContent = cp.name;
    const [ren, del] = row.querySelectorAll('button');
    ren.onclick = () => editCp(i); del.onclick = () => { if (confirm(`¿Quitar el checkpoint «${cp.name}»?`)) saveCps(list.filter((x, j) => j !== i)); };
    $('cpList').appendChild(row);
  });
  $('btnCpAdd').disabled = list.length >= 10;
}
function editCp(i) {
  const list = checkpointsOf(current).slice(), n = prompt('Nombre del checkpoint', list[i].name);
  if (n == null) return; list[i] = { d: list[i].d, name: n.trim().slice(0, 30) || 'Checkpoint' }; saveCps(list);
}
function cpPick(on) {
  $('btnCpAdd').textContent = on ? 'Cancelar' : '🚩 Agregar checkpoint';
  $('btnCpAdd').classList.toggle('on', on);
  detailMap.onPick(on ? (lat, lon) => {
    const pts = current.points; let best = null, bd = Infinity;
    for (const p of pts) { if (p.lat == null) continue; const k = haversine({ lat, lon }, p); if (k < bd) { bd = k; best = p; } }
    // si la ruta pasa dos veces por ahí (ida y vuelta), se queda con el primer paso
    const first = best && pts.find(p => p.lat != null && haversine({ lat, lon }, p) <= bd + 25); if (first) best = first;
    cpPick(false);
    if (!best) return;
    const list = checkpointsOf(current).slice();
    const n = prompt('Nombre del checkpoint (ej.: Estatua, Mirador, Cumbre)', `Checkpoint ${list.length + 1}`);
    if (n == null) return;
    list.push({ d: best.d, name: n.trim().slice(0, 30) || 'Checkpoint' }); saveCps(list);
  } : null);
  if (on) toast('Toca la ruta en el mapa donde quieres el checkpoint.', 3500);
}

function toGpx(r) {
  const esc = s => s.replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  const segs = {}; r.points.forEach(p => (segs[p.g] = segs[p.g] || []).push(p));
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Pdal" xmlns="http://www.topografix.com/GPX/1/1">
<metadata><name>${esc(r.name)}</name><time>${new Date(r.start).toISOString()}</time></metadata>
<trk><name>${esc(r.name)}</name><type>cycling</type>
${Object.values(segs).map(s => '<trkseg>\n' + s.map(p => `<trkpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}">${p.ele != null ? `<ele>${p.ele}</ele>` : ''}<time>${new Date(p.t).toISOString()}</time></trkpt>`).join('\n') + '\n</trkseg>').join('\n')}
</trk>
</gpx>`;
}
async function exportGpx() {
  const r = current, name = `${r.name} ${new Date(r.start).toISOString().slice(0, 10)}.gpx`.replace(/[\\/:*?"<>|]/g, '');
  const file = new File([toGpx(r)], name, { type: 'application/gpx+xml' });
  if (navigator.canShare && navigator.canShare({ files: [file] }) && /Android|iPhone|iPad/i.test(navigator.userAgent)) {
    try { await navigator.share({ files: [file], title: r.name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function importGpx(file) {
  const xml = new DOMParser().parseFromString(await file.text(), 'application/xml');
  const tr = new Tracker(); let n = 0;
  const segs = xml.getElementsByTagName('trkseg');
  [...(segs.length ? segs : [xml])].forEach(seg => {
    tr.newSegment();
    [...seg.getElementsByTagName('trkpt')].forEach((p, i) => {
      const t = p.getElementsByTagName('time')[0], e = p.getElementsByTagName('ele')[0];
      if (tr.feed({ lat: +p.getAttribute('lat'), lon: +p.getAttribute('lon'), ele: e ? +e.textContent : null,
        t: t ? Date.parse(t.textContent) : Date.now() + i * 1000, acc: null, speed: null }, S.weight, 1e9)) n++;
    });
  });
  if (n < 2) return toast('El archivo no tiene puntos de ruta.');
  const name = (xml.querySelector('trk > name') || xml.querySelector('name') || {}).textContent || file.name.replace(/\.gpx$/i, '');
  const start = tr.points[0].t, end = tr.last.t;
  const r = Object.assign({ id: 'r' + start + 'i', name, start, end, active: end - start, elapsed: end - start }, tr.summary(), { points: tr.points });
  await DB.putRide(r); toast('Ruta importada ✔'); show('detail', r.id);
}

// ---------- estadísticas ----------
const ST = { p: 'month', off: 0, m: 'km' };
const MES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const DIA = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
function periodInfo(p, off, rides) {
  const t = new Date(), y = t.getFullYear(), m = t.getMonth();
  if (p === 'week') {
    const s = addDays(new Date(y, m, t.getDate()), -((t.getDay() + 6) % 7) + 7 * off), e = addDays(s, 7), l = addDays(e, -1);
    const title = s.getMonth() === l.getMonth() ? `Semana del ${s.getDate()} al ${l.getDate()} de ${MES[l.getMonth()]}`
      : `Semana del ${s.getDate()} ${MES[s.getMonth()]} al ${l.getDate()} ${MES[l.getMonth()]}`;
    return { s, e, title, buckets: DIA.map((lb, i) => ({ lb, s: addDays(s, i), e: addDays(s, i + 1) })) };
  }
  if (p === 'month') {
    const s = new Date(y, m + off, 1), e = new Date(y, m + off + 1, 1), n = (e - s) / 864e5 | 0;
    return { s, e, title: s.toLocaleDateString('es-CL', { month: 'long', year: 'numeric' }),
      buckets: Array.from({ length: Math.round((e - s) / 864e5) }, (_, i) => ({ lb: (i + 1) % 5 === 0 || i === 0 ? String(i + 1) : '', s: addDays(s, i), e: addDays(s, i + 1) })) };
  }
  if (p === 'year') {
    const s = new Date(y + off, 0, 1), e = new Date(y + off + 1, 0, 1);
    return { s, e, title: String(y + off), buckets: MES.map((lb, i) => ({ lb: lb[0].toUpperCase(), s: new Date(y + off, i, 1), e: new Date(y + off, i + 1, 1) })) };
  }
  const first = rides.length ? new Date(Math.min(...rides.map(r => r.start))) : t;
  const s = new Date(first.getFullYear(), first.getMonth(), 1), e = new Date(y, m + 1, 1);
  const months = (e.getFullYear() - s.getFullYear()) * 12 + e.getMonth() - s.getMonth();
  const buckets = months > 24
    ? Array.from({ length: e.getFullYear() - s.getFullYear() + 1 }, (_, i) => ({ lb: String(s.getFullYear() + i), s: new Date(s.getFullYear() + i, 0, 1), e: new Date(s.getFullYear() + i + 1, 0, 1) }))
    : Array.from({ length: Math.max(months, 1) }, (_, i) => { const d = new Date(s.getFullYear(), s.getMonth() + i, 1); return { lb: MES[d.getMonth()], s: d, e: new Date(d.getFullYear(), d.getMonth() + 1, 1) }; });
  return { s, e, title: 'Desde tu primera ruta', buckets };
}
function agg(rides) {
  const a = { n: rides.length, km: 0, time: 0, gain: 0, kcal: 0, max: 0, days: new Set() };
  rides.forEach(r => { a.km += r.dist / 1000; a.time += r.moving; a.gain += r.gain; a.kcal += r.kcal; a.max = Math.max(a.max, r.maxSpd); a.days.add(new Date(r.start).toDateString()); });
  a.avg = a.time > 0 ? a.km / (a.time / 3600000) : 0;
  return a;
}
const metricVal = (rides, m) => m === 'km' ? rides.reduce((a, r) => a + r.dist, 0) / 1000 : m === 'time' ? rides.reduce((a, r) => a + r.moving, 0) / 3600000
  : m === 'gain' ? rides.reduce((a, r) => a + r.gain, 0) : rides.length;
function drawBars(canvas, buckets, vals, m) {
  const dp = devicePixelRatio, w = canvas.width = canvas.clientWidth * dp, h = canvas.height = 170 * dp, g = canvas.getContext('2d');
  g.clearRect(0, 0, w, h); g.font = `${11 * dp}px system-ui`;
  const max = Math.max(...vals, 0), top = max > 0 ? max * 1.12 : 1, T = 22 * dp, B = 18 * dp, H = h - T - B, n = vals.length, bw = w / n;
  const dec = m === 'km' ? 1 : m === 'time' ? 1 : 0, avgBar = vals.filter(v => v > 0);
  g.strokeStyle = '#2b333d'; g.beginPath(); g.moveTo(0, T + H + .5); g.lineTo(w, T + H + .5); g.stroke();
  vals.forEach((v, i) => {
    const bh = v / top * H, x = i * bw + bw * .18, ww = bw * .64;
    g.fillStyle = v > 0 ? '#ff6a1a' : '#2b333d';
    const y = T + H - Math.max(bh, v > 0 ? 2 * dp : 1 * dp);
    g.beginPath(); g.roundRect ? g.roundRect(x, y, ww, T + H - y, Math.min(4 * dp, ww / 2)) : g.rect(x, y, ww, T + H - y); g.fill();
    g.fillStyle = '#8e9aa8';
    if (buckets[i].lb) { const tw = g.measureText(buckets[i].lb).width; g.fillText(buckets[i].lb, i * bw + bw / 2 - tw / 2, h - 4 * dp); }
    if (v > 0 && n <= 14) { const s = nf(v, v >= 100 ? 0 : dec), tw = g.measureText(s).width; g.fillStyle = '#eef2f6'; g.fillText(s, i * bw + bw / 2 - tw / 2, y - 4 * dp); }
  });
  if (avgBar.length > 1) {
    const av = avgBar.reduce((a, b) => a + b, 0) / avgBar.length, y = T + H - av / top * H;
    g.setLineDash([4 * dp, 4 * dp]); g.strokeStyle = '#ffb02e'; g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); g.setLineDash([]);
    g.fillStyle = '#ffb02e'; const s = 'prom. ' + nf(av, dec); g.fillText(s, 2 * dp, y - 4 * dp);
  }
  if (max === 0) { g.fillStyle = '#8e9aa8'; const s = 'Sin rutas en este período'; g.fillText(s, w / 2 - g.measureText(s).width / 2, T + H / 2); }
}
async function renderStats() {
  const rides = (await DB.allRides()).sort((a, b) => b.start - a.start);
  const P = periodInfo(ST.p, ST.off, rides);
  const inP = (r, s, e) => r.start >= +s && r.start < +e;
  const cur = rides.filter(r => inP(r, P.s, P.e)), A = agg(cur);
  let B = null;
  if (ST.p !== 'all') { const Q = periodInfo(ST.p, ST.off - 1, rides); B = agg(rides.filter(r => inP(r, Q.s, Q.e))); }
  const cap = x => x.charAt(0).toUpperCase() + x.slice(1);
  $('stTitle').textContent = cap(P.title);
  $('stPrev').disabled = ST.p === 'all'; $('stNext').disabled = ST.p === 'all' || ST.off >= 0;
  const delta = (a, b) => {
    if (!B) return '';
    if (!b) return a > 0 ? '<div class="delta pos">nuevo vs. período anterior</div>' : '<div class="delta zero">igual que el período anterior</div>';
    const pc = (a - b) / b * 100;
    return `<div class="delta ${pc > 0.5 ? 'pos' : pc < -0.5 ? 'neg' : 'zero'}">${pc > 0 ? '▲' : pc < 0 ? '▼' : '='} ${nf(Math.abs(pc))} % vs. período anterior</div>`;
  };
  const card = (l, v, u, big, d = '') => `<div class="stat${big ? ' big' : ''}"><div class="lbl">${l}</div><div class="val"><b>${v}</b><small>${u}</small></div>${d}</div>`;
  $('stSummary').innerHTML =
    card('Distancia', nf(A.km, A.km < 100 ? 1 : 0), 'km', 1, delta(A.km, B && B.km)) +
    card('Tiempo en mov.', fmtTime(A.time).replace(/:\d\d$/, ''), 'h', 1, delta(A.time, B && B.time)) +
    card('Rutas', nf(A.n), '', 0, delta(A.n, B && B.n)) +
    card('Días activos', nf(A.days.size), '') +
    card('Desnivel +', nf(A.gain), 'm', 0, delta(A.gain, B && B.gain)) +
    card('Vel. media', nf(A.avg, 1), 'km/h') +
    card('Distancia media', nf(A.n ? A.km / A.n : 0, 1), 'km/ruta') +
    card('Vel. máxima', nf(A.max, 1), 'km/h') +
    card('Calorías', nf(A.kcal), 'kcal') +
    card('Ruta más larga', nf(cur.reduce((a, r) => Math.max(a, r.dist), 0) / 1000, 1), 'km');
  drawBars($('stChart'), P.buckets, P.buckets.map(b => metricVal(cur.filter(r => inP(r, b.s, b.e)), ST.m)), ST.m);
  // recorridos agrupados por mes
  const list = $('stList'); list.innerHTML = '';
  if (!cur.length) list.innerHTML = '<div class="hint">No hay recorridos en este período.</div>';
  let lastMonth = '';
  cur.forEach(r => {
    const d = new Date(r.start), mk = d.toLocaleDateString('es-CL', { month: 'long', year: 'numeric' });
    if (mk !== lastMonth && ST.p !== 'week') { lastMonth = mk; list.insertAdjacentHTML('beforeend', `<div class="month-h">${cap(mk)}</div>`); }
    const el = document.createElement('div'); el.className = 'trip';
    const avg = r.moving > 0 ? r.dist / 1000 / (r.moving / 3600000) : 0;
    el.innerHTML = `<div class="day"><b>${d.getDate()}</b><span>${d.toLocaleDateString('es-CL', { weekday: 'short' }).replace('.', '')}</span></div>
      <div style="min-width:0"><div class="nm"></div><div class="mt">${d.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })} · ${fmtTime(r.moving)} · ${nf(avg, 1)} km/h · ▲ ${nf(r.gain)} m</div></div>
      <div class="km">${nf(r.dist / 1000, 1)}<small> km</small></div>`;
    el.querySelector('.nm').textContent = r.name; el.onclick = () => show('detail', r.id);
    list.appendChild(el);
  });
  // récords de todas las rutas
  const best = f => rides.reduce((b, r) => (!b || f(r) > f(b) ? r : b), null);
  const recs = [['Ruta más larga', r => r.dist / 1000, v => nf(v, 1) + ' km'], ['Mayor desnivel', r => r.gain, v => nf(v) + ' m'],
    ['Más tiempo', r => r.moving, v => fmtTime(v)], ['Mejor vel. media', r => r.dist >= 3000 && r.moving > 0 ? r.dist / 1000 / (r.moving / 3600000) : 0, v => nf(v, 1) + ' km/h'],
    ['Vel. máxima', r => r.maxSpd, v => nf(v, 1) + ' km/h'], ['Más calorías', r => r.kcal, v => nf(v) + ' kcal']];
  const rc = $('stRecords'); rc.innerHTML = '';
  if (!rides.length) rc.innerHTML = '<div class="hint">Tus récords aparecerán aquí.</div>';
  else recs.forEach(([l, f, fm]) => {
    const r = best(f); if (!r || f(r) <= 0) return;
    const el = document.createElement('div'); el.className = 'rec';
    el.innerHTML = `<div class="lbl">${l}</div><b>${fm(f(r))}</b><span>${new Date(r.start).toLocaleDateString('es-CL', { day: 'numeric', month: 'short', year: 'numeric' })}</span>`;
    el.onclick = () => show('detail', r.id); rc.appendChild(el);
  });
}
function initStats() {
  document.querySelectorAll('#stPeriod button').forEach(b => (b.onclick = () => {
    ST.p = b.dataset.p; ST.off = 0; document.querySelectorAll('#stPeriod button').forEach(x => x.classList.toggle('on', x === b)); renderStats();
  }));
  document.querySelectorAll('#stMetric button').forEach(b => (b.onclick = () => {
    ST.m = b.dataset.m; document.querySelectorAll('#stMetric button').forEach(x => x.classList.toggle('on', x === b)); renderStats();
  }));
  $('stPrev').onclick = () => { ST.off--; renderStats(); };
  $('stNext').onclick = () => { if (ST.off < 0) { ST.off++; renderStats(); } };
}

// ---------- actualizaciones (app Android) ----------
const REPO = 'Karimster1/rutrex';
async function checkUpdate(manual) {
  const AppP = plugin('App'); if (!AppP) return;
  if (!manual && Date.now() - (+localStorage.getItem('rutrex_updchk') || 0) < 3 * 3600e3) return;
  try {
    const info = await AppP.getInfo();
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    const rel = await r.json(), latest = +(rel.tag_name.split('.').pop());
    localStorage.setItem('rutrex_updchk', Date.now());
    $('appVersion').textContent = `Versión instalada: ${info.version}`;
    if (latest > +info.build) {
      const b = $('updBanner');
      b.querySelector('.upd-txt').innerHTML = `<b>Nueva versión ${rel.tag_name.slice(1)}</b><span></span>`;
      b.querySelector('.upd-txt span').textContent = (rel.body || '').split('\n')[0].replace(/[*_#]/g, '');
      b.hidden = false;
    } else {
      const U = updPlugin(); if (U) U.clear().catch(() => {});                 // borra la APK de una actualización ya instalada
      if (manual) toast('Tienes la última versión ✔');
    }
  } catch (e) { if (manual) toast('No se pudo revisar (¿sin internet?)'); }
}
// Desde la 1.0.17 la app descarga la APK ella misma y abre el instalador de Android (plugin nativo ApkUpdater, en native/).
const Upd = { busy: false, ready: false };
const updPlugin = () => NATIVE && window.Capacitor.isPluginAvailable && window.Capacitor.isPluginAvailable('ApkUpdater') && plugin('ApkUpdater');
async function installUpdate() {
  const url = `https://github.com/${REPO}/releases/latest/download/Pdal.apk`, U = updPlugin();
  if (!U) { toast('Descargando… al terminar, toca la notificación para instalar.', 5000); location.href = url; return; }
  if (ride) return toast('Termina tu ruta antes de actualizar.', 4000);
  if (Upd.busy) return;
  const b = $('updBanner'), btn = $('btnUpdate'), sub = b.querySelector('.upd-txt span');
  b.hidden = false;
  if (!Upd.ready) {
    Upd.busy = true; btn.disabled = true; btn.textContent = '0 %'; b.classList.add('loading'); b.style.setProperty('--p', '0%');
    if (sub) sub.textContent = 'Descargando la versión nueva…';
    const h = await U.addListener('progress', e => { if (e.pct >= 0) { btn.textContent = e.pct + ' %'; b.style.setProperty('--p', e.pct + '%'); } });
    try { await U.download({ url }); Upd.ready = true; }
    catch (e) { console.warn('actualización', e); toast('No se pudo descargar la actualización. Revisa tu conexión e inténtalo de nuevo.', 5000); }
    finally { h.remove(); Upd.busy = false; btn.disabled = false; b.classList.remove('loading'); }
    if (!Upd.ready) { btn.textContent = 'Actualizar'; if (sub) sub.textContent = ''; return; }
  }
  btn.textContent = 'Instalar';
  if (sub) sub.textContent = 'Toca «Instalar» en la ventana de Android. Tus rutas se mantienen.';
  if (!(await U.canInstall()).value) toast('La primera vez, Android te pedirá permitir que Pdal instale actualizaciones: actívalo y vuelve atrás.', 7000);
  try { await U.install(); } catch (e) { Upd.ready = false; btn.textContent = 'Actualizar'; toast('No se pudo abrir el instalador. Inténtalo de nuevo.'); }
}

// ---------- navegación ----------
function show(view, arg) {
  document.querySelectorAll('.view').forEach(v => (v.hidden = v.id !== 'view-' + view));
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === view || (view === 'detail' && b.dataset.view === 'history')));
  window.scrollTo(0, 0);
  if (view === 'history') renderHistory();
  if (view === 'detail') renderDetail(arg);
  if (view === 'stats') renderStats();
  if (view === 'record') setTimeout(() => { liveMap.resize(); refreshLive(); }, 50);
}

// ---------- arranque ----------
async function init() {
  liveMap = makeMap($('map')); initStats();
  document.querySelectorAll('.tabs button').forEach(b => (b.onclick = () => show(b.dataset.view)));
  $('btnStart').onclick = startRide; $('btnPause').onclick = pauseRide; $('btnResume').onclick = resumeRide; $('btnStop').onclick = stopRide;
  $('btnCenter').onclick = () => { follow = true; if (lastFix) liveMap.center(lastFix.lat, lastFix.lon); };
  $('map').addEventListener('pointerdown', () => { if (ride) follow = false; });
  $('btnEco').onclick = () => Eco.open(); $('eco').onclick = () => Eco.close();
  ['pointerdown', 'keydown', 'scroll'].forEach(ev => document.addEventListener(ev, () => Eco.touch(), { passive: true, capture: true }));
  $('btnBack').onclick = () => show('history');
  $('btnGpx').onclick = exportGpx;
  $('btnClip').onclick = () => openClip(current);
  $('btnDelete').onclick = async () => { if (confirm(`¿Eliminar "${current.name}"? No se puede deshacer.`)) { await DB.delRide(current.id); toast('Ruta eliminada'); show('history'); } };
  $('btnCpAdd').onclick = () => cpPick(!$('btnCpAdd').classList.contains('on'));
  $('btnRename').onclick = async () => { const n = prompt('Nombre de la ruta', current.name); if (n && n.trim()) { current.name = n.trim(); await DB.putRide(current); $('dTitle').textContent = current.name; } };
  $('btnImport').onclick = () => $('fileGpx').click();
  $('fileGpx').onchange = e => { if (e.target.files[0]) importGpx(e.target.files[0]); e.target.value = ''; };
  $('btnWipe').onclick = async () => { if (confirm('¿Borrar TODAS las rutas guardadas? No se puede deshacer.')) { await DB.clearRides(); toast('Historial borrado'); } };
  $('simSpeed').onchange = e => (Sim.mult = +e.target.value);

  // ajustes
  [['sNick', 'nick'], ['sBike', 'bike']].forEach(([id, k]) => {
    $(id).value = S[k];
    $(id).oninput = e => { S[k] = e.target.value.trim().replace(/\s+/g, ' '); saveSettings(); };
  });
  $('sWeight').value = S.weight; $('sAutoPause').checked = S.autoPause; $('sWake').checked = S.wake; $('sEco').checked = S.eco; $('sSim').checked = S.sim; $('sAcc').value = S.acc;
  $('sWeight').onchange = e => { S.weight = Math.min(200, Math.max(30, +e.target.value || DEF.weight)); saveSettings(); };
  $('sAcc').onchange = e => { S.acc = Math.min(100, Math.max(15, +e.target.value || DEF.acc)); e.target.value = S.acc; saveSettings(); };
  $('sAutoPause').onchange = e => { S.autoPause = e.target.checked; saveSettings(); };
  $('sWake').onchange = e => { S.wake = e.target.checked; saveSettings(); syncAwake(); };
  $('sEco').onchange = e => { S.eco = e.target.checked; saveSettings(); syncAwake(); };
  if (BG) { $('batCard').hidden = false; $('btnBattery').onclick = () => BG.openSettings(); }
  $('sSim').onchange = e => {
    if (ride) { e.target.checked = S.sim; return toast('Termina la ruta actual antes de cambiar de modo.'); }
    S.sim = e.target.checked; saveSettings(); startSource();
  };

  // recuperar una ruta que quedó a medias (cierre de la app, batería, etc.)
  try {
    const cur = await loadCurrent();
    if (cur && cur.tr && cur.tr.points && cur.tr.points.length) {
      ride = Object.assign(cur, { tr: Tracker.from(cur.tr) });
      if (ride.state === 'rec') { ride.activeMs += Math.max(0, (cur.tr.points[cur.tr.points.length - 1].t) - ride.resumeAt); ride.state = 'paused'; }
      liveMap.route(ride.tr.points);
      toast('Se recuperó tu ruta en curso. Presiona Reanudar.', 4000);
    }
  } catch (e) { console.warn(e); }

  updateButtons(); startSource(); drawSeries($('profile'), [], []);
  setInterval(tick, 1000); render();
  // botón Atrás de Android: navega dentro de la app y nunca la cierra (para no cortar la grabación)
  const AppP = plugin('App');
  if (AppP) AppP.addListener('backButton', () => {
    const v = [...document.querySelectorAll('.view')].find(x => !x.hidden).id.replace('view-', '');
    if (!$('clipModal') || $('clipModal').hidden) {} else return closeClip();
    if (Eco.on) return Eco.close();
    if (v === 'detail') show('history'); else if (v !== 'record') show('record'); else AppP.minimizeApp();
  });
  $('btnUpdate').onclick = installUpdate; $('btnUpdLater').onclick = () => ($('updBanner').hidden = true);
  $('btnCheckUpd').onclick = () => checkUpdate(true);
  setTimeout(() => Clip3D.check(), 4000);
  if (NATIVE) { $('updCard').hidden = false; setTimeout(checkUpdate, 3000); }
  if (!NATIVE && 'serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
init();
