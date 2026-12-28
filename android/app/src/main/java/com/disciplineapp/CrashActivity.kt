package com.disciplineapp

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import org.maplibre.reactnative.location.engine.MapLog
import java.io.File

/**
 * Shown when the app crashes while it's open: what went wrong, ready to share. The
 * report is otherwise only reachable inside the app, which is no help when it won't
 * open. Runs in its own process ([PROCESS]), since the app's own one is gone.
 */
class CrashActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val error = intent.getStringExtra(EXTRA_ERROR).orEmpty()
        AppScreen.show(
            this,
            AppScreen.Spec(
                iconRes = R.drawable.ic_stat_app,
                tone = AppScreen.Tone.DANGER,
                eyebrow = "Something broke",
                title = "$appName crashed",
                body = "Your data is still on this phone. Share the report so it can be fixed. It has no positions in it.",
                quote = error.lineSequence().firstOrNull()?.take(300),
                primaryLabel = "Share report",
                onPrimary = { share(error) },
                secondaryLabel = "Close",
                onSecondary = { finish() },
            ),
        )
    }

    private fun share(error: String) {
        val report = "App ${BuildConfig.VERSION_NAME}, Android ${Build.VERSION.RELEASE} (${Build.VERSION.SDK_INT}), " +
            "${Build.MANUFACTURER} ${Build.MODEL}, ${Build.SUPPORTED_ABIS.joinToString()}\n\n$error\n\n${MapLog.read(this).takeLast(40_000)}"
        try {
            startActivity(
                Intent.createChooser(
                    Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, report),
                    "Share report",
                ),
            )
        } catch (_: Exception) { }
    }

    companion object {
        private const val EXTRA_ERROR = "error"
        private const val PROCESS = ":crash"

        /** Whether the app is starting or its main screen is showing; a crash in the background stays quiet. */
        @Volatile
        var appOpen = false

        /** True in the process that only shows this page: nothing else of the app is started there. */
        fun isCrashProcess(app: Application): Boolean = try {
            val name = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) Application.getProcessName()
            else File("/proc/self/cmdline").readText().trim('\u0000', ' ')
            name == app.packageName + PROCESS
        } catch (_: Exception) {
            false
        }

        fun report(context: Context, error: Throwable) {
            MapLog.crash(context, error)
            if (!appOpen) return
            try {
                context.startActivity(
                    Intent(context, CrashActivity::class.java)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                        .putExtra(EXTRA_ERROR, android.util.Log.getStackTraceString(error).ifEmpty { error.toString() }.take(20_000)),
                )
            } catch (_: Throwable) { }
        }
    }
}
