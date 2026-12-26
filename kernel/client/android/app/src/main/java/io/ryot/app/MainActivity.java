package io.ryot.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(WindowColorsPlugin.class);
        super.onCreate(savedInstanceState);
        // The WebView is white until the page paints.
        getBridge().getWebView().setBackgroundColor(getColor(R.color.window_background));
    }
}
