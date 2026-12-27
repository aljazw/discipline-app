package org.maplibre.reactnative.location.engine;

import android.app.Activity;
import android.app.Application;
import android.app.PendingIntent;
import android.content.Context;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.location.LocationRequest;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;

import androidx.annotation.NonNull;

import org.maplibre.android.location.engine.LocationEngine;
import org.maplibre.android.location.engine.LocationEngineCallback;
import org.maplibre.android.location.engine.LocationEngineRequest;
import org.maplibre.android.location.engine.LocationEngineResult;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * The map's position source. The library's default engine asks Android's fused
 * provider through an old call that Android treats as "balanced power", which
 * need not turn the satellites on: the dot stayed approximate until some other
 * app asked for GPS. This one asks for the satellites itself, and for fused
 * location at high accuracy to fill in until they are found.
 *
 * The dot and the screen share one request, and it stops while the app is out
 * of sight (track and survey recording have their own, in TrackService).
 * All state is touched on the main thread only.
 */
@SuppressWarnings("MissingPermission")
public final class PreciseLocationEngine implements LocationEngine {
    private static final String TAG = "PreciseLocationEngine";
    private static final long INTERVAL_MS = 1000;
    /** A last known position older than this isn't shown as where you are. */
    private static final long LAST_KNOWN_MS = 2 * 60_000;
    /** Positions delivered later than this after being taken are dropped. */
    private static final long LATE_MS = 15_000;

    private static PreciseLocationEngine instance;

    public static synchronized PreciseLocationEngine getInstance(Context context) {
        if (instance == null) instance = new PreciseLocationEngine(context.getApplicationContext());
        return instance;
    }

    private final Context context;
    private final LocationManager manager;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Set<LocationEngineCallback<LocationEngineResult>> callbacks = new LinkedHashSet<>();
    private final FixPicker picker = new FixPicker();
    private final Set<Activity> started = new LinkedHashSet<>();
    private boolean visible = true;
    private boolean gpsOn;
    private boolean quickOn;
    private volatile Location last;

    private final LocationListener gps = new Listener(true);
    private final LocationListener quick = new Listener(false);

    private PreciseLocationEngine(Context context) {
        this.context = context;
        manager = (LocationManager) context.getSystemService(Context.LOCATION_SERVICE);
        if (context instanceof Application) {
            ((Application) context).registerActivityLifecycleCallbacks(new Visibility());
        }
    }

    @Override
    public void getLastLocation(@NonNull LocationEngineCallback<LocationEngineResult> callback) {
        Location best = last;
        for (String provider : new String[] {LocationManager.GPS_PROVIDER, "fused", LocationManager.NETWORK_PROVIDER}) {
            try {
                Location l = manager.getLastKnownLocation(provider);
                if (l != null && (best == null || takenAt(l) > takenAt(best))) best = l;
            } catch (SecurityException | IllegalArgumentException e) {
                Log.d(TAG, "no last position from " + provider);
            }
        }
        if (best != null && SystemClock.elapsedRealtime() - takenAt(best) < LAST_KNOWN_MS) {
            callback.onSuccess(LocationEngineResult.create(best));
        } else {
            callback.onFailure(new Exception("No recent position"));
        }
    }

    @Override
    public void requestLocationUpdates(@NonNull LocationEngineRequest request,
                                       @NonNull LocationEngineCallback<LocationEngineResult> callback, Looper looper) {
        main.post(() -> {
            callbacks.add(callback);
            update();
        });
    }

    @Override
    public void removeLocationUpdates(@NonNull LocationEngineCallback<LocationEngineResult> callback) {
        main.post(() -> {
            callbacks.remove(callback);
            update();
        });
    }

    @Override
    public void requestLocationUpdates(@NonNull LocationEngineRequest request, PendingIntent intent) {
        throw new UnsupportedOperationException("The map doesn't use pending intents");
    }

    @Override
    public void removeLocationUpdates(PendingIntent intent) { }

    /** Asks Android for positions exactly while someone wants them and the app can be seen. */
    private void update() {
        if (callbacks.isEmpty() || !visible) {
            if (gpsOn) manager.removeUpdates(gps);
            if (quickOn) manager.removeUpdates(quick);
            gpsOn = false;
            quickOn = false;
            return;
        }
        // One that failed (no permission yet) is tried again on the next request.
        if (!gpsOn) gpsOn = attempt("gps", () ->
            manager.requestLocationUpdates(LocationManager.GPS_PROVIDER, INTERVAL_MS, 0f, gps, Looper.getMainLooper()));
        if (!quickOn) quickOn = attempt("quick", this::requestQuick);
    }

    private void requestQuick() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && manager.hasProvider(LocationManager.FUSED_PROVIDER)) {
            LocationRequest request = new LocationRequest.Builder(INTERVAL_MS)
                .setQuality(LocationRequest.QUALITY_HIGH_ACCURACY)
                .build();
            manager.requestLocationUpdates(LocationManager.FUSED_PROVIDER, request, context.getMainExecutor(), quick);
        } else {
            manager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 5 * INTERVAL_MS, 0f, quick, Looper.getMainLooper());
        }
    }

    private static boolean attempt(String name, Runnable request) {
        try {
            request.run();
            return true;
        } catch (SecurityException | IllegalArgumentException e) {
            Log.w(TAG, name + " location unavailable", e);
            return false;
        }
    }

    private static long takenAt(Location l) {
        return l.getElapsedRealtimeNanos() / 1_000_000;
    }

    private void onFix(Location location, boolean fromGps) {
        long at = takenAt(location);
        if (SystemClock.elapsedRealtime() - at > LATE_MS) return;
        float accuracy = location.hasAccuracy() ? location.getAccuracy() : 1000f;
        if (!picker.accept(fromGps, accuracy, at)) return;
        last = location;
        LocationEngineResult result = LocationEngineResult.create(location);
        for (LocationEngineCallback<LocationEngineResult> c : new ArrayList<>(callbacks)) c.onSuccess(result);
    }

    private final class Listener implements LocationListener {
        private final boolean fromGps;

        Listener(boolean fromGps) {
            this.fromGps = fromGps;
        }

        @Override
        public void onLocationChanged(@NonNull Location location) {
            onFix(location, fromGps);
        }

        // Android before 11 calls these and crashes when they're missing.
        @Override
        public void onStatusChanged(String provider, int status, Bundle extras) { }

        @Override
        public void onProviderEnabled(@NonNull String provider) { }

        @Override
        public void onProviderDisabled(@NonNull String provider) { }
    }

    /** Knows whether any of the app's screens can be seen. */
    private final class Visibility implements Application.ActivityLifecycleCallbacks {
        @Override
        public void onActivityStarted(@NonNull Activity activity) {
            started.add(activity);
            visible = true;
            update();
        }

        @Override
        public void onActivityStopped(@NonNull Activity activity) {
            started.remove(activity);
            visible = !started.isEmpty();
            update();
        }

        @Override
        public void onActivityCreated(@NonNull Activity activity, Bundle state) { }

        @Override
        public void onActivityResumed(@NonNull Activity activity) {
            // The map's own screen started before this was listening. Without this, another of the
            // app's screens opening and closing on top of it would look like the app being hidden.
            if (started.add(activity)) {
                visible = true;
                update();
            }
        }

        @Override
        public void onActivityPaused(@NonNull Activity activity) {
            started.add(activity); // paused is still visible until it's stopped
        }

        @Override
        public void onActivitySaveInstanceState(@NonNull Activity activity, @NonNull Bundle state) { }

        @Override
        public void onActivityDestroyed(@NonNull Activity activity) { }
    }
}
