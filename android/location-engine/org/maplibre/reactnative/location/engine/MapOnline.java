package org.maplibre.reactnative.location.engine;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Handler;
import android.os.Looper;

import androidx.annotation.NonNull;

import org.maplibre.android.MapLibre;
import org.maplibre.android.offline.OfflineManager;

/**
 * Lets offline maps load without internet. With no network the map library stops making
 * any tile request at all, also to the tile server on this phone that charts come from:
 * out at sea with mobile data off the chart stayed blank. It is told it's always connected;
 * online tiles then simply fail, and are asked for again when the internet comes back.
 */
public final class MapOnline {
    private static final long CACHE_BYTES = 500L * 1024 * 1024;
    private static boolean set;
    /** On until known, so "no internet" never flashes while the map opens. */
    private static volatile boolean online = true;

    private MapOnline() { }

    /** Main thread only, before the first map file is shown. */
    public static void keepLoading(Context context) {
        if (set) return;
        Context app = context.getApplicationContext();
        MapLibre.getInstance(app);
        MapLibre.setConnected(true);
        set = true;
        // Online maps looked at with internet stay on the phone; the default 50 MB is soon overwritten.
        MapLog.add(app, "preparing offline maps");
        OfflineManager.getInstance(app).setMaximumAmbientCacheSize(CACHE_BYTES, null);
        ConnectivityManager cm = (ConnectivityManager) app.getSystemService(Context.CONNECTIVITY_SERVICE);
        online = cm.getActiveNetwork() != null;
        MapLog.add(app, "map ready to load, internet " + (online ? "on" : "off"));
        cm.registerDefaultNetworkCallback(new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(@NonNull Network network) {
                if (online) return;
                online = true;
                MapLog.add(app, "internet on");
                // Off and on again is the library's signal to retry failed tiles now.
                new Handler(Looper.getMainLooper()).post(() -> {
                    MapLibre.setConnected(false);
                    MapLibre.setConnected(true);
                });
            }

            @Override
            public void onLost(@NonNull Network network) {
                online = false;
                MapLog.add(app, "internet off");
            }
        });
    }

    public static boolean isOnline() {
        return online;
    }
}
