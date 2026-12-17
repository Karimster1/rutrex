package cl.rutrex.app;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Descarga la APK nueva dentro de la app y abre el instalador de Android (sin pasar por el navegador). */
@CapacitorPlugin(name = "ApkUpdater")
public class ApkUpdater extends Plugin {
    private static final String ORIGIN = "https://github.com/Karimster1/rutrex/releases/";
    private volatile boolean busy = false;

    private File apkFile() {
        File d = new File(getContext().getCacheDir(), "update");
        d.mkdirs();
        return new File(d, "Pdal.apk");
    }

    @PluginMethod
    public void canInstall(PluginCall call) {
        JSObject r = new JSObject();
        r.put("value", Build.VERSION.SDK_INT < 26 || getContext().getPackageManager().canRequestPackageInstalls());
        call.resolve(r);
    }

    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url", "");
        if (!url.startsWith(ORIGIN)) { call.reject("origen no permitido"); return; }
        if (busy) { call.reject("ya se está descargando"); return; }
        busy = true;
        new Thread(() -> {
            File out = apkFile(), tmp = new File(out.getPath() + ".part");
            HttpURLConnection c = null;
            try {
                URL u = new URL(url);
                for (int i = 0; ; i++) {                    // GitHub redirige al servidor de archivos (siempre https)
                    if (i > 6) throw new IOException("demasiadas redirecciones");
                    c = (HttpURLConnection) u.openConnection();
                    c.setInstanceFollowRedirects(false);
                    c.setConnectTimeout(20000);
                    c.setReadTimeout(30000);
                    int code = c.getResponseCode();
                    if (code >= 300 && code < 400) {
                        u = new URL(u, c.getHeaderField("Location"));
                        c.disconnect();
                        if (!"https".equals(u.getProtocol())) throw new IOException("redirección insegura");
                        continue;
                    }
                    if (code != 200) throw new IOException("HTTP " + code);
                    break;
                }
                long total = c.getContentLengthLong(), done = 0;
                int last = -2;
                try (InputStream in = c.getInputStream(); OutputStream os = new FileOutputStream(tmp)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        os.write(buf, 0, n);
                        done += n;
                        int pct = total > 0 ? (int) (done * 100 / total) : -1;
                        if (pct != last) {
                            last = pct;
                            JSObject p = new JSObject();
                            p.put("pct", pct);
                            p.put("bytes", done);
                            notifyListeners("progress", p);
                        }
                    }
                }
                if (total > 0 && done != total) throw new IOException("descarga incompleta");
                // solo se acepta una APK de esta misma app y más nueva que la instalada
                PackageManager pm = getContext().getPackageManager();
                PackageInfo nueva = pm.getPackageArchiveInfo(tmp.getPath(), 0);
                PackageInfo actual = pm.getPackageInfo(getContext().getPackageName(), 0);
                if (nueva == null || !getContext().getPackageName().equals(nueva.packageName)) throw new IOException("el archivo no es Pdal");
                if (PackageInfoCompat.getLongVersionCode(nueva) <= PackageInfoCompat.getLongVersionCode(actual)) throw new IOException("no es una versión más nueva");
                if (out.exists()) out.delete();
                if (!tmp.renameTo(out)) throw new IOException("no se pudo guardar");
                JSObject r = new JSObject();
                r.put("bytes", done);
                r.put("version", nueva.versionName);
                call.resolve(r);
            } catch (Exception e) {
                tmp.delete();
                call.reject(e.getMessage() == null ? "error" : e.getMessage());
            } finally {
                if (c != null) c.disconnect();
                busy = false;
            }
        }).start();
    }

    @PluginMethod
    public void install(PluginCall call) {
        File f = apkFile();
        if (!f.exists()) { call.reject("no hay descarga"); return; }
        Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
        Intent i = new Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        getActivity().startActivity(i);
        call.resolve();
    }

    @PluginMethod
    public void clear(PluginCall call) {
        File d = new File(getContext().getCacheDir(), "update");
        File[] fs = d.listFiles();
        if (fs != null) for (File f : fs) f.delete();
        call.resolve();
    }
}
