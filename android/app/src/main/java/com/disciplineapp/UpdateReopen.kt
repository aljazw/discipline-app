package com.disciplineapp

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationCompat

/**
 * Android closes the app to install an update. This opens the new version again
 * right after, or offers it in a notification when the app may not open itself
 * (no "display over other apps" permission) or the screen is off.
 */
object UpdateReopen {
    private const val CHANNEL = "app_updated"
    private const val NOTIF_ID = 7201
    private const val REQUEST_OPEN = 7202

    fun run(context: Context) {
        val open = Intent(context, MainActivity::class.java)
            .setAction(Intent.ACTION_MAIN)
            .addCategory(Intent.CATEGORY_LAUNCHER)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val screenOn = context.getSystemService(PowerManager::class.java)?.isInteractive == true
        val mayOpen = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || Settings.canDrawOverlays(context)
        if (screenOn && mayOpen) {
            try {
                context.startActivity(open)
                return
            } catch (_: Exception) { }
        }
        notify(context, open)
    }

    private fun notify(context: Context, open: Intent) {
        try {
            val manager = context.getSystemService(NotificationManager::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                manager.createNotificationChannel(
                    NotificationChannel(CHANNEL, "App updated", NotificationManager.IMPORTANCE_HIGH),
                )
            }
            val tap = PendingIntent.getActivity(
                context, REQUEST_OPEN, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            manager.notify(
                NOTIF_ID,
                NotificationCompat.Builder(context, CHANNEL)
                    .setSmallIcon(R.drawable.ic_stat_app)
                    .setContentTitle("${context.getString(R.string.app_name)} was updated")
                    .setContentText("Tap to open the new version.")
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setAutoCancel(true)
                    .setContentIntent(tap)
                    .build(),
            )
        } catch (_: Exception) { }
    }
}
