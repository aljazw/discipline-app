package org.maplibre.reactnative.location.engine;

/**
 * Decides which positions to show when satellites (GPS), Android's fused location
 * and the Wi-Fi / mobile network all report. Satellites win; the others fill in while
 * they are missing or clearly worse, so the dot never jumps back to a rough position.
 */
public final class FixPicker {
    /** A fix older than this no longer holds back one from the other source. */
    static final long FRESH_MS = 5_000;
    /** Satellite fixes at least this accurate (meters) are always good enough. */
    static final float GOOD_M = 25f;

    static final int GPS = 0;
    static final int FUSED = 1;
    static final int NETWORK = 2;
    static final int GOOGLE = 3;

    private boolean any;
    private int lastSource;
    private float lastAccuracy;
    private long lastAt;

    /** @param at when the fix was taken, ms since boot. True = show it. */
    public boolean accept(int source, float accuracy, long at) {
        if (any && !better(source, accuracy, at)) return false;
        any = true;
        lastSource = source;
        lastAccuracy = accuracy;
        lastAt = at;
        return true;
    }

    private boolean better(int source, float accuracy, long at) {
        if (at < lastAt) return false;
        if (source == lastSource || at - lastAt > FRESH_MS) return true;
        if (source == GPS) return accuracy <= Math.max(lastAccuracy, GOOD_M);
        if (lastSource != GPS) return accuracy <= lastAccuracy;
        return lastAccuracy > GOOD_M && accuracy < lastAccuracy * 0.7f;
    }
}
