package io.ryot.app;

import android.content.res.Configuration;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorFilter;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.drawable.Drawable;
import android.view.Window;
import androidx.core.view.ViewCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Colours what shows around the WebView where it does not draw behind the system bars. */
@CapacitorPlugin(name = "WindowColors")
public class WindowColorsPlugin extends Plugin {

    private Integer top;
    private Integer bottom;

    @PluginMethod
    public void paint(PluginCall call) {
        final int topColor = Color.parseColor(call.getString("top"));
        final int bottomColor = Color.parseColor(call.getString("bottom"));
        getBridge().executeOnMainThread(() -> {
            top = topColor;
            bottom = bottomColor;
            apply();
            call.resolve();
        });
    }

    @Override
    protected void handleOnConfigurationChanged(Configuration newConfig) {
        super.handleOnConfigurationChanged(newConfig);
        // Capacitor's SystemBars resets the window background on this same change, so this goes after it.
        getActivity().getWindow().getDecorView().post(this::apply);
    }

    @SuppressWarnings("deprecation")
    private void apply() {
        if (top == null || bottom == null) {
            return;
        }
        Window window = getActivity().getWindow();
        window.setBackgroundDrawable(new Halves(top, bottom));
        // Changing the background clears the padding that keeps the WebView clear of the system bars.
        ViewCompat.requestApplyInsets(window.getDecorView());
        // Android 15 ignores these; earlier versions draw the bars over the window in these colours.
        window.setStatusBarColor(top);
        window.setNavigationBarColor(bottom);
    }

    private static final class Halves extends Drawable {

        private final Paint paint = new Paint();
        private final int top;
        private final int bottom;

        Halves(int top, int bottom) {
            this.top = top;
            this.bottom = bottom;
        }

        @Override
        public void draw(Canvas canvas) {
            canvas.drawColor(top);
            paint.setColor(bottom);
            canvas.drawRect(0, getBounds().exactCenterY(), getBounds().right, getBounds().bottom, paint);
        }

        @Override
        public void setAlpha(int alpha) {}

        @Override
        public void setColorFilter(ColorFilter colorFilter) {}

        @Override
        public int getOpacity() {
            return PixelFormat.OPAQUE;
        }
    }
}
