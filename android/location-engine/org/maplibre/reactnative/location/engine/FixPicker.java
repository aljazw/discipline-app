package org.maplibre.reactnative.location.engine;

/**
 * Decides which positions to show when satellites (GPS) and Android's fused
 * location both report. Satellites win; the fused one fills in while they are
 * missing or clearly worse, so the dot never jumps back to a rough position.
 */
public final class FixPicker {
    /** A fix older than this no longer holds back one from the other source. */
    static final long FRESH_MS = 5_000;
    /** Satellite fixes at least this accurate (meters) are always good enough. */
    static final float GOOD_M = 25f;

    private boolean any;
    private boolean lastGps;
    private float lastAccuracy;
    private long lastAt;

    /** @param at when the fix was taken, ms since boot. True = show it. */
    public boolean accept(boolean gps, float accuracy, long at) {
        if (any && !better(gps, accuracy, at)) return false;
        any = true;
        lastGps = gps;
        lastAccuracy = accuracy;
        lastAt = at;
        return true;
    }

    private boolean better(boolean gps, float accuracy, long at) {
        if (at < lastAt) return false;
        if (gps == lastGps || at - lastAt > FRESH_MS) return true;
        if (gps) return accuracy <= Math.max(lastAccuracy, GOOD_M);
        return lastAccuracy > GOOD_M && accuracy < lastAccuracy * 0.7f;
    }
}
