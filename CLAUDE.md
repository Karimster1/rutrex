# Pdal (antes Rutrex) — app de rutas en bici (sin anuncios)

**Nombre:** desde la 1.0.14 la app se llama **Pdal** en todo lo visible. Siguen siendo «rutrex» y NO se deben cambiar: `appId` `cl.rutrex.app`, claves `rutrex_*` de localStorage, base IndexedDB `rutrex`, llave de firma, repo y URL de Pages
(cambiarlos borra las rutas de los usuarios, impide actualizar o rompe los enlaces). Cada release publica `Pdal.apk` y también `Rutrex.apk`, que es la que descargan las versiones ≤1.0.13.

Idioma de todo el contenido: español (Chile). Números con `toLocaleString('es-CL')` (helper `nf`).
Público: el autor y sus amigos/ciclistas. Estilo: oscuro, acento naranjo #ff6a1a, «toque artístico, efecto wow».

## Estructura
- `www/` = la app web (PWA) y lo que Capacitor empaqueta en Android.
  - `index.html`: vistas `section.view` (record, history, detail, stats, settings) + barra `.tabs`.
  - `app.js`: utilidades, ajustes `S` (localStorage `rutrex_settings`), IndexedDB `DB` (stores `rides`, `kv`: `current` = ruta en curso),
    clase `Tracker` (filtros GPS, distancia, desnivel con histéresis 3 m, parciales, kcal por MET), mapas Leaflet (`makeMap`, con respaldo en canvas),
    simulación `Sim` (ruta falsa por Santiago, ×1–×60), grabación, historial, detalle, GPX, estadísticas (`renderStats`), actualizaciones (`checkUpdate`), `init()`.
  - `clip.js`: clip animado 9:16 (720×1280, 10 s: `CLIP.DRAW` 8000 + `HOLD` 2000). Estela eléctrica azul + ruta carbonizada (`drawRouteFx`, aleatorio determinista con `hash`).
    Zoom a la velocidad máxima (`CLIP.ZOOM` 2000, clip de 12 s): `topSpeed` = máxima sostenida ≥4 s (filtra saltos del GPS, nunca sobre `ride.maxSpd`); `clipAt` convierte tiempo del video en tiempo de la ruta (cámara lenta con `slowT`, sin saltos de velocidad).
    Dibujar siempre con `drawClipAt(g, r, P, v)` y la duración con `clipLen(P)`. Solo se acerca el mapa (`drawBoostZoom`), con átomos (`drawAtoms`) y la cifra en rojo flameante (`drawSpeedBadge`). Rutas sin tiempos: 10 s sin zoom.
    Antes de partir, `CLIP.INTRO` 1800 ms: la chispa carga energía girando en su lugar (`introCurve` + `drawCharge`, reutiliza `drawBoostZoom`). `clipAt` devuelve `ui` (0..1) durante la intro.
    Checkpoints (`drawCheckpoints`): bandera gris que se enciende dorada al pasar la chispa, con cartel «CHECKPOINT / nombre»; el cartel se va cuando llega el siguiente.
  - Checkpoints (app.js): `ride.cps = [{ d, name }]` (d = metros recorridos) solo existe si el usuario los editó; si no, `checkpointsOf` sugiere el retorno (`turnaround`: punto más lejano de la partida cuando la ruta vuelve a ≤35 % de esa distancia), sin guardarlo.
    En el detalle: «Agregar checkpoint» → tocar el mapa (se pega al punto más cercano; si la ruta pasa dos veces, al primer paso) → nombre con `prompt`. Nunca modificar `points` al editar checkpoints.
    Video MP4 con WebCodecs + mp4-muxer local (`encodeMp4`, funciona sin internet); MediaRecorder solo como respaldo (da MP4 fragmentado con duración 0, evitarlo).
    Guardar: Filesystem → `Movies/Pdal` (Galería). Compartir: Share plugin. En web: descarga / `navigator.share`.
  - `terrain.js`: clip con relieve real en 3D (WebGL2 propio, sin librerías). Alturas: Terrain Tiles de Mapzen/AWS (Terrarium); textura: OSM oscurecido. `prepareTerrain` → `attachRoute` (cámara) → `drawTerrain` por cuadro,
    que devuelve la ruta proyectada (`hid` = tapada por un cerro) para los efectos 2D de `drawRouteFx`. Relieve exagerado entre 1× y 2,5×.
    Sin internet: se genera el clip plano y la ruta queda en `Clip3D` (localStorage `rutrex_clip3d`); al volver la conexión se rehace solo si el clip sigue abierto, o aparece el aviso `#clipBanner`. Ajuste `S.clip3d` (botón «Ver plano / Ver en 3D»).
    Los créditos «© OpenStreetMap · relieve Mapzen» del clip y de Ajustes son obligatorios por licencia: no quitarlos.
  - `vendor/`: Leaflet 1.9.4 y mp4-muxer 5.1.3 sin modificar, con su LICENSE. No usar CDN: la app debe funcionar sin internet (solo las teselas del mapa lo necesitan).
    Si se agrega o actualiza una librería, sumarla a `SHELL` y subir la versión de `CACHE` en `sw.js`.
  - `sw.js` (caché offline; se registra solo en web, no en nativo), `manifest.webmanifest`, `icon.svg`.
- `capacitor.config.json` (appId `cl.rutrex.app`, webDir `www`, depuración WebView activada; `useLegacyBridge: true` es obligatorio: sin él Android corta el GPS a los 5 min en segundo plano; logging `debug` = la APK publicada no escribe cada punto GPS en logcat).
- `package.json`: Capacitor 6 + plugins app, filesystem, share, `@capacitor-community/background-geolocation` (GPS con pantalla bloqueada).
- `.github/workflows/android.yml`: en cada push a main crea el proyecto Android (`cap add android`), parcha permisos en el manifest,
  versionCode = run_number, versión `1.0.<run>`, íconos desde icon.svg, firma con secretos `KEYSTORE_B64`/`KEYSTORE_PASS`, publica Release con `Pdal.apk` y `Rutrex.apk`.
  Actualizar: el plugin nativo propio `ApkUpdater` (`native/`, se copia al proyecto en el workflow junto con `MainActivity` que lo registra) descarga la APK desde los releases del repo,
  verifica que sea `cl.rutrex.app` y más nueva, y abre el instalador de Android (permiso `REQUEST_INSTALL_PACKAGES`, FileProvider de Capacitor con `cache-path`). Android siempre pide tocar «Instalar»: no hay forma silenciosa fuera de Play Store.
  Para probar sin publicar: rama aparte + `gh workflow run android.yml --ref <rama>` (solo compila; la APK queda en Artifacts).
  Las notas del release = mensaje del commit (se muestran en el aviso «Nueva versión»). Usar `[skip ci]` en commits que no deben generar versión.
- `.github/workflows/pages.yml`: publica `www/` en https://karimster1.github.io/rutrex/
- `keystore/` (NO va a git): llave de firma. Si se pierde, no se puede actualizar sin desinstalar (se borran las rutas).

## Batería (prioridad del autor: rutas largas con ahorro de energía)
- Samsung/Android con ahorro de energía apaga el GPS al apagarse la pantalla (`gps_mode=1` en `adb shell dumpsys power`); ninguna app puede evitarlo.
  En el A50 del autor se cambió (15-12-2026) con `adb shell settings put global battery_saver_constants gps_mode=0`: bloqueado y con ahorro, el GPS sigue (probado 6,5 min). Deshacer: `settings delete global battery_saver_constants`.
  Para probar GPS bloqueado, iniciar la ruta con el teléfono DESBLOQUEADO: si no, Android niega la ubicación (`allowWhileInUsePermissionInFgs=false`).
  Por eso existe `Eco` (pantalla negra con wake lock, automática tras 30 s sin tocar: ajuste `S.eco`, que por sí solo mantiene la pantalla activa aunque `S.wake` esté apagado). Sin ahorro de energía, lo que menos gasta es bloquear el teléfono.
- Nada de `requestAnimationFrame` permanente: `tick()` corre 1 vez/s y solo dibuja si `uiActive()`. Con la pantalla oculta solo se registra el punto; `refreshLive()` pone al día al volver.
- El costo por punto no debe crecer con el largo de la ruta: `makeMap().route` agrega tramos de 300 y `persistCurrent` guarda bloques de 500 (`cur:NNNNNN`) cada 30 s. Leer siempre con `loadCurrent()`.
- **IndexedDB se congela cerca de 1 min después de bloquear el teléfono** (medido en el A50); Filesystem sí escribe. Por eso la ruta en curso va también a `RideLog` (`ruta-en-curso.jsonl` en DATA, una línea por guardado con solo los puntos nuevos)
  y `persistCurrent` nunca encola más de un guardado. `loadCurrent` elige el respaldo más completo. Cualquier cosa que deba guardarse bloqueado tiene que pasar por Filesystem.
- GPS: `distanceFilter` 5 m y servicio en primer plano solo al grabar (`sourceForRide`).
- Los avisos (`.toast`, z-index 4000) deben quedar sobre la ventana del clip (3000).

## Perfil
- `S.nick` y `S.bike` (Ajustes). La bici se copia a cada ruta al terminar (`ride.bike`); el clip muestra nick y bici arriba a la derecha.

## Plugins nativos desde JS
Sin bundler: `plugin(name)` usa `Capacitor.registerPlugin(name)` primero (las versiones legacy de `Capacitor.Plugins` devuelven ids en vez de promesas → rompía el arranque).

## Repositorio y distribución
- Repo público: https://github.com/Karimster1/rutrex (gh CLI ya autenticado).
- Enlace permanente a la última APK: https://github.com/Karimster1/rutrex/releases/latest/download/Pdal.apk
- La app (≥1.0.6) revisa la API de releases al abrir (cada 3 h) y muestra un aviso «Actualizar» que descarga la APK nueva.

## Probar
- Navegador: `.claude/launch.json` → servidor `rutrex` (python http.server en `www`, puerto 8765). Activar Ajustes → Modo simulación.
- Teléfono del autor: Samsung Galaxy A50 (Android 11), serial `R28M52AG8EB`, conectado por USB con adb autorizado.
  - Instalar: `gh release download -R Karimster1/rutrex --pattern Pdal.apk -D apk --clobber; adb install -r apk/Pdal.apk`
  - `install -r` no siempre mata el proceso viejo: hacer `adb shell am force-stop cl.rutrex.app` y relanzar con `monkey -p cl.rutrex.app 1`.
  - Controlar la WebView: `adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>` + un cliente CDP mínimo en Python (Runtime.evaluate).
    En Git Bash usar `MSYS_NO_PATHCONV=1` para rutas `/sdcard/...` y `PYTHONIOENCODING=utf-8` al imprimir.
  - Con la app en segundo plano y sin grabar, la WebView se congela y CDP no responde: limpiar con la app abierta y verificar el resultado.
  - Después de probar, borrar rutas y videos de prueba del teléfono y dejar `S.sim = false`.

## Pendiente / ideas
- Texto del ajuste de precisión GPS: aclarar que es «margen de error del GPS», no distancia recorrida (el usuario lo confundió).
- Posible Play Store (actualización 100 % automática; USD 25 y revisión del permiso de ubicación en segundo plano).
