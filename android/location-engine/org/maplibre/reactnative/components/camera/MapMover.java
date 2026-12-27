package org.maplibre.reactnative.components.camera;

import android.view.View;
import android.view.ViewGroup;

import com.facebook.react.bridge.ReadableArray;
import com.facebook.react.bridge.ReadableMap;

import org.maplibre.android.geometry.LatLng;
import org.maplibre.android.geometry.LatLngBounds;
import org.maplibre.reactnative.components.camera.constants.CameraMode;
import org.maplibre.reactnative.components.mapview.MLRNMapView;

/**
 * Moves the map once. The library's own Camera.setCamera() keeps the move as a
 * property ("stop") of the view, and React Native's new architecture sends such
 * properties again whenever the map's children are laid out again (a pin added,
 * say): the map then jumped back to wherever it was last sent.
 */
public final class MapMover {
    private MapMover() { }

    /**
     * Main thread only. [to]: center [lon, lat] or bounds [w, s, e, n] with padding
     * [top, right, bottom, left] in dp; zoom; heading; duration in ms.
     *
     * @return false when no map is on screen yet.
     */
    public static boolean move(View root, ReadableMap to) {
        MLRNMapView map = find(root, true);
        if (map == null) map = find(root, false);
        if (map == null || map.getMapboxMap() == null) return false;
        CameraStop stop = new CameraStop();
        ReadableArray center = to.hasKey("center") ? to.getArray("center") : null;
        if (center != null) stop.setLatLng(new LatLng(center.getDouble(1), center.getDouble(0)));
        ReadableArray b = to.hasKey("bounds") ? to.getArray("bounds") : null;
        if (b != null) stop.setBounds(LatLngBounds.from(b.getDouble(3), b.getDouble(2), b.getDouble(1), b.getDouble(0)));
        ReadableArray p = to.hasKey("padding") ? to.getArray("padding") : null;
        if (p != null) {
            float dp = root.getResources().getDisplayMetrics().density;
            stop.setPadding((int) (p.getDouble(3) * dp), (int) (p.getDouble(1) * dp),
                (int) (p.getDouble(0) * dp), (int) (p.getDouble(2) * dp));
        }
        if (to.hasKey("zoom")) stop.setZoom(to.getDouble("zoom"));
        if (to.hasKey("heading")) stop.setBearing(to.getDouble("heading"));
        stop.setDuration(to.getInt("duration"));
        stop.setMode(CameraMode.EASE);
        stop.toCameraUpdate(map).run();
        return true;
    }

    private static MLRNMapView find(View view, boolean shown) {
        if (view instanceof MLRNMapView) return !shown || view.isShown() ? (MLRNMapView) view : null;
        if (!(view instanceof ViewGroup)) return null;
        ViewGroup group = (ViewGroup) view;
        for (int i = group.getChildCount() - 1; i >= 0; i--) {
            MLRNMapView found = find(group.getChildAt(i), shown);
            if (found != null) return found;
        }
        return null;
    }
}
