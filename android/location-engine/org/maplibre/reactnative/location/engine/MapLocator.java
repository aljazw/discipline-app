package org.maplibre.reactnative.location.engine;

import android.content.Context;
import android.location.Location;

/** The app's way to the map's engine, whose own type needs the map SDK that the app module can't see. */
public final class MapLocator {
    /** A position, or why there is none. */
    public interface Answer {
        /** [ageMs]: 0 for a live position, else how old the last known one is. */
        void found(Location location, long ageMs);
        void failed(String why);
    }

    private MapLocator() { }

    public static void locate(Context context, Answer answer) {
        PreciseLocationEngine.getInstance(context).locate(answer);
    }
}
