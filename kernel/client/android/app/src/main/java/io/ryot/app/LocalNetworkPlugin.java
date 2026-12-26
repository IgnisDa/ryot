package io.ryot.app;

import android.Manifest;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.Locale;

/** Android 17 blocks connections to the local network until the person allows them. */
@CapacitorPlugin(
    name = "LocalNetwork",
    permissions = @Permission(alias = LocalNetworkPlugin.ALIAS, strings = Manifest.permission.ACCESS_LOCAL_NETWORK)
)
public class LocalNetworkPlugin extends Plugin {

    static final String ALIAS = "localNetwork";

    @PluginMethod
    public void needsPermission(PluginCall call) {
        final String host = call.getString("host");
        if (host == null) {
            call.reject("A host is required");
            return;
        }
        if (isAllowed()) {
            resolve(call, "needed", false);
            return;
        }
        // Capacitor runs plugin methods off the main thread, so this lookup may block.
        resolve(call, "needed", isLocal(host));
    }

    @PluginMethod
    public void request(PluginCall call) {
        if (isAllowed()) {
            resolve(call, "granted", true);
            return;
        }
        requestPermissionForAlias(ALIAS, call, "requested");
    }

    @PermissionCallback
    private void requested(PluginCall call) {
        resolve(call, "granted", isAllowed());
    }

    private boolean isAllowed() {
        return Build.VERSION.SDK_INT < 37 || getPermissionState(ALIAS) == PermissionState.GRANTED;
    }

    private static void resolve(PluginCall call, String key, boolean value) {
        call.resolve(new JSObject().put(key, value));
    }

    private static boolean isLocal(String host) {
        // Finding a .local name already needs the permission.
        if (host.toLowerCase(Locale.ROOT).endsWith(".local")) {
            return true;
        }
        try {
            for (InetAddress address : InetAddress.getAllByName(host)) {
                if (address.isSiteLocalAddress() || address.isLinkLocalAddress() || isUniqueLocal(address)) {
                    return true;
                }
            }
        } catch (UnknownHostException error) {
            return false;
        }
        return false;
    }

    private static boolean isUniqueLocal(InetAddress address) {
        return address instanceof Inet6Address && (address.getAddress()[0] & 0xfe) == 0xfc;
    }
}
