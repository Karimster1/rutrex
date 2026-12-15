# Rutrex

App para registrar rutas en bici, sin anuncios, sin cuentas y sin suscripciones. Todo queda guardado en el teléfono.

## Qué registra
- Tiempo en movimiento (con pausa automática) y tiempo total
- Distancia, velocidad actual, media y máxima, y ritmo
- Altitud, pendiente, desnivel positivo y negativo, y altitud máxima y mínima
- Calorías estimadas según tu peso
- Mapa de la ruta, perfil de altura, gráfico de velocidad y parciales por km
- Exportación e importación de GPX (compatible con Strava, Komoot, Garmin, etc.)
- Recuperación automática si la app se cierra en medio de una ruta

## Probar en el computador
```powershell
python -m http.server 8765 --directory www
```
Abre http://localhost:8765 y activa **Ajustes → Modo simulación** para recorrer una ruta de prueba por Santiago (×1 a ×60).

## Estructura
- `www/index.html`, `www/style.css`, `www/app.js`: la app
- `www/manifest.webmanifest`, `www/sw.js`: instalable (PWA) y funciona sin conexión

## Próximos pasos
1. **GitHub Pages**: subir el repo y publicar `www/`. Desde el celular se abre la URL y se usa "Agregar a pantalla de inicio".
2. **APK Android con GitHub Actions**: empaquetar `www/` con Capacitor y agregar un plugin de geolocalización en segundo plano. La versión web deja de recibir GPS cuando se apaga la pantalla. Una app nativa puede seguir grabando con la pantalla bloqueada.
