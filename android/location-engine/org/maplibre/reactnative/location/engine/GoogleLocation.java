package org.maplibre.reactnative.location.engine;

import android.annotation.SuppressLint;
import android.content.Context;
import android.location.Location;
import android.os.Looper;

import androidx.annotation.NonNull;

import com.google.android.gms.common.ConnectionResult;
import com.google.android.gms.common.GoogleApiAvailability;
import com.google.android.gms.location.LocationCallback;
import com.google.android.gms.location.LocationRequest;
import com.google.android.gms.location.LocationResult;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.Priority;

/**
 * Positions from Google Play services, which most other apps use: when they know where
 * you are, so does this. Works without internet. Used next to the phone's own GPS, never
 * instead of it; phones without Play services just don't have it.
 */
@SuppressLint("MissingPermission")
public final class GoogleLocation {
    public interface Receiver {
        void onLocation(Location location);
    }

    private final Context context;
    private final Receiver receiver;
    private boolean on;

    private final LocationCallback callback = new LocationCallback() {
        @Override
        public void onLocationResult(@NonNull LocationResult result) {
            Location l = result.getLastLocation();
            if (l != null && on) receiver.onLocation(l);
        }
    };

    public GoogleLocation(Context context, Receiver receiver) {
        this.context = context.getApplicationContext();
        this.receiver = receiver;
    }

    /** Positions about once a second on the main thread; false when Play services aren't there. */
    public boolean start() {
        if (on) return true;
        try {
            if (GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context) != ConnectionResult.SUCCESS) return false;
            LocationRequest request = new LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 1000)
                .setMinUpdateIntervalMillis(1000)
                .build();
            on = true;
            LocationServices.getFusedLocationProviderClient(context)
                .requestLocationUpdates(request, callback, Looper.getMainLooper())
                .addOnFailureListener(e -> MapLog.add(context, "google location refused: " + e));
            return true;
        } catch (Throwable e) {
            on = false;
            MapLog.add(context, "google location unavailable: " + e);
            return false;
        }
    }

    public void stop() {
        if (!on) return;
        on = false;
        try {
            LocationServices.getFusedLocationProviderClient(context).removeLocationUpdates(callback);
        } catch (Throwable e) {
            MapLog.add(context, "google location stop failed: " + e);
        }
    }

    /** One brand-new position, not a remembered one; answers later, on the main thread. */
    public void fresh(Receiver answer) {
        try {
            LocationServices.getFusedLocationProviderClient(context)
                .getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, null)
                .addOnSuccessListener(l -> { if (l != null) answer.onLocation(l); })
                .addOnFailureListener(e -> MapLog.add(context, "google fresh position failed: " + e));
        } catch (Throwable e) {
            MapLog.add(context, "google fresh position unavailable: " + e);
        }
    }

    /** The last position Google knows, if any; answers later, on the main thread. */
    public void last(Receiver answer) {
        try {
            LocationServices.getFusedLocationProviderClient(context).getLastLocation()
                .addOnSuccessListener(l -> { if (l != null) answer.onLocation(l); })
                .addOnFailureListener(e -> MapLog.add(context, "google last position failed: " + e));
        } catch (Throwable e) {
            MapLog.add(context, "google last position unavailable: " + e);
        }
    }
}
