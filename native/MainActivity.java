package cl.rutrex.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ApkUpdater.class);   // plugin propio: se registra antes de crear el puente
        super.onCreate(savedInstanceState);
    }
}
