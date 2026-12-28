package org.maplibre.reactnative.location.engine;

import android.app.Activity;
import android.app.Application;
import android.app.PendingIntent;
import android.content.Context;
import android.location.GnssStatus;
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
import androidx.annotation.RequiresApi;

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
 * location at high accuracy to fill in until they are found (the network, where a
 * phone has no fused location). It must work at sea with satellites alone.
 *
 * Age is counted from when a position arrives, not from the time written in it: some
 * GPS chips get that clock wrong, and every good position was thrown away as too old.
 *
 * The dot and the screen share one request, and it stops while the app is out
 * of sight (track and survey recording have their own, in TrackService).
 * All state is touched on the main thread only.
 */
@SuppressWarnings("MissingPermission")
public final class PreciseLocationEngine implements LocationEngine {
    private static final String TAG = "PreciseLocationEngine";
    private static final long INTERVAL_MS = 1000;
    /** Names of the FixPicker sources. */
    private static final String[] SOURCES = {"gps", "fused", "network", "google"};
    /** A last known position older than this isn't shown as where you are. */
    private static final long LAST_KNOWN_MS = 2 * 60_000;
    /** Pressing locate settles for the last known position after this long, and gives up after the other. */
    private static final long LAST_KNOWN_AFTER_MS = 1_000;
    private static final long GIVE_UP_MS = 30_000;
    /** Without a single position for this long, pressing locate asks again from scratch. */
    private static final long RESTART_MS = 120_000;
    /** ...and already after this long when not one satellite is heard. */
    private static final long DEAD_MS = 10_000;

    private static PreciseLocationEngine instance;

    public static synchronized PreciseLocationEngine getInstance(Context context) {
        if (instance == null) instance = new PreciseLocationEngine(context.getApplicationContext());
        return instance;
    }

    private final Context context;
    private final LocationManager manager;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Set<LocationEngineCallback<LocationEngineResult>> callbacks = new LinkedHashSet<>();
    private FixPicker picker = new FixPicker();
    private final Set<Activity> started = new LinkedHashSet<>();
    private boolean visible = true;
    private boolean gpsOn;
    private boolean fusedOn;
    private boolean networkOn;
    private boolean googleOn;
    private final GoogleLocation google;
    /** Satellites the phone hears, and how many it uses for the position. */
    private int satellites;
    private int satellitesUsed;
    private long satellitesLoggedAt;
    /** Positions received since asking, per source; for the message when none can be shown. */
    private final int[] heard = new int[4];
    private volatile Location last;
    /** When {@link #last} arrived, ms since boot. */
    private volatile long lastAt;
    /** When the satellites were last asked for, ms since boot. */
    private long askedAt;

    private final LocationListener gps = new Listener(FixPicker.GPS);
    private final LocationListener fused = new Listener(FixPicker.FUSED);
    private final LocationListener network = new Listener(FixPicker.NETWORK);

    private PreciseLocationEngine(Context context) {
        this.context = context;
        manager = (LocationManager) context.getSystemService(Context.LOCATION_SERVICE);
        google = new GoogleLocation(context, l -> onFix(l, FixPicker.GOOGLE));
        if (context instanceof Application) {
            ((Application) context).registerActivityLifecycleCallbacks(new Visibility());
        }
    }

    @Override
    public void getLastLocation(@NonNull LocationEngineCallback<LocationEngineResult> callback) {
        if (last != null && SystemClock.elapsedRealtime() - lastAt < LAST_KNOWN_MS) {
            callback.onSuccess(LocationEngineResult.create(last));
            return;
        }
        Location best = lastKnown();
        if (best != null && age(best) < LAST_KNOWN_MS) {
            callback.onSuccess(LocationEngineResult.create(best));
        } else {
            callback.onFailure(new Exception("No recent position"));
        }
    }

    /** The newest position this or any other app got, however old; null when there is none. */
    private Location lastKnown() {
        Location best = last;
        for (String provider : new String[] {LocationManager.GPS_PROVIDER, "fused", LocationManager.NETWORK_PROVIDER}) {
            try {
                Location l = manager.getLastKnownLocation(provider);
                if (l != null && (best == null || takenAt(l) > takenAt(best))) best = l;
            } catch (RuntimeException e) {
                Log.d(TAG, "no last position from " + provider);
            }
        }
        return best;
    }

    private static long age(Location l) {
        return SystemClock.elapsedRealtime() - takenAt(l);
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
            stopAll();
            return;
        }
        // One that failed (no permission yet) is tried again on the next request.
        if (!gpsOn) {
            askedAt = SystemClock.elapsedRealtime();
            java.util.Arrays.fill(heard, 0);
            satellites = 0;
            satellitesUsed = 0;
            attempt("satellites", () -> manager.registerGnssStatusCallback(sky, main));
        }
        boolean starting = !gpsOn;
        if (!gpsOn) gpsOn = attempt("gps", () ->
            manager.requestLocationUpdates(LocationManager.GPS_PROVIDER, INTERVAL_MS, 0f, gps, Looper.getMainLooper()));
        if (!googleOn) googleOn = google.start();
        if (!googleOn && !fusedOn && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) fusedOn = attempt("fused", this::requestFused);
        if (!networkOn && !googleOn && !fusedAvailable()) networkOn = attempt("network", () ->
            manager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 2 * INTERVAL_MS, 0f, network, Looper.getMainLooper()));
        if (starting) MapLog.add(context, "looking for position: " + status());
    }

    private final GnssStatus.Callback sky = new GnssStatus.Callback() {
        @Override
        public void onSatelliteStatusChanged(@NonNull GnssStatus status) {
            int used = 0;
            for (int i = 0; i < status.getSatelliteCount(); i++) if (status.usedInFix(i)) used++;
            satellites = status.getSatelliteCount();
            satellitesUsed = used;
            long now = SystemClock.elapsedRealtime();
            if (now - satellitesLoggedAt < 60_000) return;
            satellitesLoggedAt = now;
            MapLog.add(context, status());
        }

        @Override
        public void onFirstFix(int ms) {
            MapLog.add(context, "satellites found the position after " + ms / 1000 + " s");
        }
    };

    private boolean fusedAvailable() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && fusedOn && manager.isProviderEnabled(LocationManager.FUSED_PROVIDER);
    }

    private void stopAll() {
        if (gpsOn) manager.removeUpdates(gps);
        if (fusedOn) manager.removeUpdates(fused);
        if (networkOn) manager.removeUpdates(network);
        if (googleOn) google.stop();
        if (gpsOn) {
            attempt("stop satellites", () -> manager.unregisterGnssStatusCallback(sky));
            MapLog.add(context, "stopped looking: " + status());
        }
        googleOn = false;
        gpsOn = false;
        fusedOn = false;
        networkOn = false;
    }

    /**
     * Someone pressed the locate button: makes sure every source is being asked,
     * and answers once with the first position, or the last known one if nothing comes quickly
     * (indoors, say). The search goes on for as long as the map wants positions.
     */
    void locate(MapLocator.Answer answer) {
        main.post(() -> {
            if (last != null && SystemClock.elapsedRealtime() - lastAt < FixPicker.FRESH_MS) {
                answer.found(last, 0);
                return;
            }
            boolean[] done = {false};
            LocationEngineCallback<LocationEngineResult> once = new LocationEngineCallback<LocationEngineResult>() {
                @Override
                public void onSuccess(LocationEngineResult result) {
                    Location l = result.getLastLocation();
                    if (done[0] || l == null) return;
                    done[0] = true;
                    removeLocationUpdates(this);
                    answer.found(l, 0);
                }

                @Override
                public void onFailure(@NonNull Exception e) { }
            };
            visible = true; // the button was just pressed
            Location[] googleLast = {null};
            google.last(l -> googleLast[0] = l);
            // A clean call every time. Only a satellite search that is under way is left alone:
            // restarting it on every press could keep it from ever finishing.
            long silent = SystemClock.elapsedRealtime() - Math.max(askedAt, lastAt);
            MapLog.add(context, "locate pressed, no position for " + silent / 1000 + " s; " + status());
            if (silent > RESTART_MS || (satellites == 0 && silent > DEAD_MS)) {
                stopAll();
            } else if (googleOn) {
                google.stop();
                googleOn = false;
            }
            google.fresh(l -> onFix(l, FixPicker.GOOGLE));
            picker = new FixPicker(); // the first position to come is shown, whatever came before
            callbacks.add(once);
            update();
            main.postDelayed(() -> {
                Location old = done[0] ? null : lastKnown();
                if (!done[0] && googleLast[0] != null && (old == null || takenAt(googleLast[0]) > takenAt(old))) old = googleLast[0];
                if (old == null) return;
                done[0] = true;
                removeLocationUpdates(once);
                LocationEngineResult result = LocationEngineResult.create(old);
                for (LocationEngineCallback<LocationEngineResult> c : new ArrayList<>(callbacks)) {
                    // The dot and its circle go there. The screen gets it below with its age: through
                    // the library it would look like a live position.
                    if (c != once && !(c instanceof org.maplibre.reactnative.location.LocationManager)) c.onSuccess(result);
                }
                MapLog.add(context, "locate: showing the last known position; " + status());
                answer.found(old, Math.max(1, old == last ? SystemClock.elapsedRealtime() - lastAt : age(old)));
            }, LAST_KNOWN_AFTER_MS);
            main.postDelayed(() -> {
                if (done[0]) return;
                done[0] = true;
                String why = status();
                removeLocationUpdates(once);
                MapLog.add(context, "locate: nothing found; " + why);
                answer.failed(why);
            }, GIVE_UP_MS);
        });
    }

    private String status() {
        return satellites + " satellites heard, " + satellitesUsed + " used; gps " + status(LocationManager.GPS_PROVIDER, gpsOn, heard[FixPicker.GPS])
            + ", fused " + status("fused", fusedOn, heard[FixPicker.FUSED])
            + ", google " + (googleOn ? heard[FixPicker.GOOGLE] + " received" : "missing")
            + ", network " + status(LocationManager.NETWORK_PROVIDER, networkOn, heard[FixPicker.NETWORK]);
    }

    private String status(String provider, boolean asked, int count) {
        if (!manager.getAllProviders().contains(provider)) return "missing";
        if (!manager.isProviderEnabled(provider)) return "off";
        return asked ? count + " received" : "not used";
    }

    @RequiresApi(Build.VERSION_CODES.S)
    private void requestFused() {
        LocationRequest request = new LocationRequest.Builder(INTERVAL_MS)
            .setQuality(LocationRequest.QUALITY_HIGH_ACCURACY)
            .build();
        manager.requestLocationUpdates(LocationManager.FUSED_PROVIDER, request, context.getMainExecutor(), fused);
    }

    /** Some phones, older ones above all, refuse a request in their own way: do without that source, never crash. */
    private boolean attempt(String name, Runnable request) {
        try {
            request.run();
            return true;
        } catch (RuntimeException | LinkageError e) {
            MapLog.add(context, name + " location unavailable: " + e);
            return false;
        }
    }

    private static long takenAt(Location l) {
        return l.getElapsedRealtimeNanos() / 1_000_000;
    }

    private void onFix(Location location, int source) {
        if (heard[source]++ == 0) {
            MapLog.add(context, "first position from " + SOURCES[source] + " after "
                + (SystemClock.elapsedRealtime() - askedAt) / 1000 + " s, accurate to " + Math.round(location.getAccuracy()) + " m");
        }
        long at = SystemClock.elapsedRealtime();
        float accuracy = location.hasAccuracy() ? location.getAccuracy() : 1000f;
        if (!picker.accept(source, accuracy, at)) return;
        last = location;
        lastAt = at;
        LocationEngineResult result = LocationEngineResult.create(location);
        for (LocationEngineCallback<LocationEngineResult> c : new ArrayList<>(callbacks)) c.onSuccess(result);
    }

    private final class Listener implements LocationListener {
        private final int source;

        Listener(int source) {
            this.source = source;
        }

        @Override
        public void onLocationChanged(@NonNull Location location) {
            onFix(location, source);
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
