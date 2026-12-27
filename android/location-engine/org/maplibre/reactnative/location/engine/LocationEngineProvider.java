package org.maplibre.reactnative.location.engine;

import android.content.Context;

import org.maplibre.android.location.engine.LocationEngine;

/** Takes the place of the map library's own provider (see android/build.gradle): one shared, precise engine. */
public class LocationEngineProvider implements LocationEngineProvidable {
    @Override
    public LocationEngine getLocationEngine(Context context) {
        return PreciseLocationEngine.getInstance(context);
    }
}
