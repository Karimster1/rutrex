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

## Enlaces públicos
- **Descargar la app Android (siempre la última versión):** https://github.com/Karimster1/rutrex/releases/latest/download/Rutrex.apk
- **Versión web (sirve también en iPhone):** https://karimster1.github.io/rutrex/

## App Android
Cada `git push` a `main` compila la APK en GitHub Actions ([workflow](.github/workflows/android.yml)) y la publica en **Releases**. El mensaje del commit aparece como «novedades» en el aviso de actualización.
La app revisa GitHub cada 3 horas al abrirse (o con *Ajustes → Buscar actualizaciones*) y muestra un aviso con el botón **Actualizar**.
- Para instalarla con el celular conectado por USB:
  `gh release download -R Karimster1/rutrex --pattern Rutrex.apk -D apk --clobber; adb install -r apk/Rutrex.apk`
- La APK se firma con `keystore/rutrex.jks`, que no se sube a git y queda guardada como secreto en GitHub. **Respáldala**: sin esa llave no se puede actualizar la app sin desinstalarla, y al desinstalarla se borran las rutas.
- En Samsung, configura la batería de Rutrex como «Sin restricciones» para que Android no corte la grabación.
