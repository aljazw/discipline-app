package com.disciplineapp.map

import android.Manifest
import android.app.ActivityManager
import android.content.Context
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Build
import android.os.PowerManager
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.disciplineapp.BuildConfig
import org.maplibre.reactnative.location.engine.MapOnline

/**
 * The head of the problem report. Not in [MapModule]: React Native lists a module's
 * methods when it loads, and on an Android without one of the types they mention
 * (even in a lambda that never runs there) that alone crashed the app.
 */
object PhoneState {

    /** What the phone allows right now, and why Android last closed the app; heads the problem report. */
    fun describe(ctx: Context): String {
        val lines = mutableListOf(
            "App ${BuildConfig.VERSION_NAME}, Android ${Build.VERSION.RELEASE}, ${Build.MANUFACTURER} ${Build.MODEL}",
        )
        fun line(name: String, value: () -> Any?) = lines.add("$name: ${runCatching(value).getOrElse { "unknown ($it)" }}")
        fun allowed(permission: String) =
            if (ContextCompat.checkSelfPermission(ctx, permission) == PackageManager.PERMISSION_GRANTED) "allowed" else "NOT allowed"
        val power = ctx.getSystemService(PowerManager::class.java)
        line("Precise location") { allowed(Manifest.permission.ACCESS_FINE_LOCATION) }
        line("Location switch") {
            val lm = ctx.getSystemService(LocationManager::class.java)
            "gps ${if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) "on" else "OFF"}, sources ${lm.allProviders}"
        }
        line("Notifications") { if (NotificationManagerCompat.from(ctx).areNotificationsEnabled()) "allowed" else "NOT allowed" }
        line("Battery saver") { if (power.isPowerSaveMode) "ON" else "off" }
        line("Battery limits for this app") { if (power.isIgnoringBatteryOptimizations(ctx.packageName)) "none" else "on" }
        line("Internet") { if (MapOnline.isOnline()) "on" else "off" }
        line("Recording") { TrackService.state(ctx).optString("status") }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            line("Last closed by Android") {
                ExitReasons.recent(ctx)
            }
        }
        return lines.joinToString("\n")
    }
}

/** Android 11+: why Android closed the app the last few times. A class of its own, so older ones never load it. */
@RequiresApi(Build.VERSION_CODES.R)
private object ExitReasons {
    fun recent(ctx: Context): String {
        val lines = mutableListOf<String>()
        for (info in ctx.getSystemService(ActivityManager::class.java).getHistoricalProcessExitReasons(null, 0, 5)) {
            lines.add("${java.util.Date(info.timestamp)} reason ${info.reason} ${info.description ?: ""}")
        }
        return lines.joinToString("; ")
    }
}
