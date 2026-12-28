package com.disciplineapp.map

import android.Manifest
import android.app.ActivityManager
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Build
import android.os.PowerManager
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.disciplineapp.BuildConfig
import android.app.Activity
import android.content.Intent
import android.location.Location
import android.net.Uri
import android.provider.OpenableColumns
import android.view.WindowManager
import com.disciplineapp.appName
import com.disciplineapp.survey.SurveyStore
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import org.json.JSONArray
import org.json.JSONObject
import org.maplibre.reactnative.components.camera.MapMover
import org.maplibre.reactnative.location.engine.MapLocator
import org.maplibre.reactnative.location.engine.MapLog
import org.maplibre.reactnative.location.engine.MapOnline
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * JS bridge for the map tool: offline map files and the local tile server,
 * GPX / KML / GeoJSON import and file export, and track
 * recording ([TrackService]). Results cross the bridge as JSON strings.
 *
 * Events: "MapImportProgress" {copied, total}.
 */
class MapModule(private val ctx: ReactApplicationContext) :
    ReactContextBaseJavaModule(ctx), ActivityEventListener {

    private val io = Executors.newSingleThreadExecutor()
    /** Copying a big map takes minutes; it gets its own thread so the rest stays responsive. */
    private val copier = Executors.newSingleThreadExecutor()
    private var pending: Promise? = null
    private var pendingContent: String? = null
    private val cancelImport = AtomicBoolean(false)

    init {
        ctx.addActivityEventListener(this)
    }

    override fun getName(): String = "MapNative"

    // ---- map files ----------------------------------------------------------

    @ReactMethod
    fun serverUrl(promise: Promise) = ctx.runOnUiQueueThread {
        // Before the first map file shows, or it would stay blank without internet.
        runCatching { MapOnline.keepLoading(ctx) }.onFailure { MapLog.add(ctx, "offline maps not prepared: $it") }
        background(promise) { TileServer.baseUrl(ctx) }
    }

    /** Whether the phone has a network; online maps can't load without. */
    @ReactMethod
    fun isOnline(promise: Promise) = promise.resolve(MapOnline.isOnline())

    /** Adds a line to the problem report (never a position), and reads it all. */
    @ReactMethod
    fun log(message: String) = MapLog.add(ctx, message)

    @ReactMethod
    fun readLog(promise: Promise) = background(promise) { phoneState() + "\n" + MapLog.read(ctx) }

    /** What the phone allows right now, and why Android last closed the app; heads the problem report. */
    private fun phoneState(): String {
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
                ctx.getSystemService(ActivityManager::class.java).getHistoricalProcessExitReasons(null, 0, 5)
                    .joinToString("; ") { "${java.util.Date(it.timestamp)} reason ${it.reason} ${it.description ?: ""}" }
            }
        }
        return lines.joinToString("\n")
    }

    @ReactMethod
    fun listMaps(promise: Promise) = background(promise) { MapFiles.list(ctx).toString() }

    @ReactMethod
    fun mapsFolder(promise: Promise) = respond(promise) { MapFiles.dir(ctx).absolutePath }

    @ReactMethod
    fun removeMap(id: String, promise: Promise) = background(promise) { MapFiles.remove(ctx, id) }

    @ReactMethod
    fun renameMap(id: String, name: String, promise: Promise) = background(promise) { MapFiles.rename(ctx, id, name) }

    /** Picks a map file and copies it into the maps folder; resolves its info, or null if cancelled. */
    @ReactMethod
    fun importMap(promise: Promise) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("*/*")
        launch(intent, REQUEST_MAP, promise, null)
    }

    @ReactMethod
    fun cancelImport() = cancelImport.set(true)

    private fun copyMap(uri: Uri, promise: Promise) {
        val name = displayName(uri) ?: "map.mbtiles"
        val ext = name.substringAfterLast('.', "").lowercase()
        if (ext !in MapFiles.EXTENSIONS) {
            promise.reject("unsupported", "Pick an .mbtiles or .pmtiles file. GPX, KML and GeoJSON go through Import places.")
            return
        }
        cancelImport.set(false)
        copier.execute {
            val target = MapFiles.target(ctx, name)
            val partial = File(target.parentFile, "${target.name}.part")
            try {
                val total = runCatching {
                    ctx.contentResolver.openAssetFileDescriptor(uri, "r")?.use { it.length }
                }.getOrNull() ?: -1L
                val free = target.parentFile?.usableSpace ?: Long.MAX_VALUE
                if (total > 0 && total + SPACE_MARGIN > free) {
                    throw IllegalStateException(
                        "Not enough space: the map needs ${gb(total)}, the phone has ${gb(free)} free.",
                    )
                }
                ctx.contentResolver.openInputStream(uri)?.use { input ->
                    partial.outputStream().use { output ->
                        val buffer = ByteArray(1 shl 20)
                        var copied = 0L
                        var lastEmit = 0L
                        while (true) {
                            if (cancelImport.get()) throw InterruptedException("cancelled")
                            val n = input.read(buffer)
                            if (n < 0) break
                            output.write(buffer, 0, n)
                            copied += n
                            if (copied - lastEmit > PROGRESS_STEP) {
                                lastEmit = copied
                                emit("MapImportProgress", JSONObject().put("copied", copied).put("total", total))
                            }
                        }
                    }
                } ?: throw IllegalStateException("Could not open that file.")
                if (!partial.renameTo(target)) throw IllegalStateException("Could not save the map.")
                val info = runCatching { MapFiles.info(target) }.getOrElse {
                    target.delete()
                    throw IllegalStateException("That file isn't a map ${ctx.appName} can read.")
                }
                promise.resolve(info.toString())
            } catch (_: InterruptedException) {
                partial.delete()
                promise.resolve(null)
            } catch (e: Exception) {
                partial.delete()
                promise.reject("import_failed", e.message ?: "Could not import that map.", e)
            }
        }
    }

    private fun gb(bytes: Long) = if (bytes >= 1L shl 30) "%.1f GB".format(bytes / (1024.0 * 1024 * 1024))
    else "%.0f MB".format(bytes / (1024.0 * 1024))

    // ---- places files (GPX / KML / GeoJSON) ------------------------------------

    /** Picks one or more place files; resolves [{uri, name}] for [readPlaces], or null if cancelled. */
    @ReactMethod
    fun pickPlaces(promise: Promise) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("*/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        launch(intent, REQUEST_PLACES, promise, null)
    }

    /**
     * Reads one picked file: resolves {marks, routes, tracks, surveys, surveysKept}. Surveys (this app's
     * own JSON export) are saved right here, since they are whole files already.
     */
    @ReactMethod
    fun readPlaces(uri: String, name: String, promise: Promise) = io.execute {
        try {
            val bytes = ctx.contentResolver.openInputStream(Uri.parse(uri))?.use { GeoImport.readLimited(it) }
                ?: throw IllegalStateException("Could not open that file.")
            val parsed = GeoImport.parseFile(bytes, name)
            val surveys = parsed.remove("surveys") as JSONArray
            val list = (0 until surveys.length()).map { surveys.getJSONObject(it) }
            val added = SurveyStore.addAll(ctx, list.asSequence())
            promise.resolve(parsed.put("surveys", added).put("surveysKept", list.size - added).toString())
        } catch (e: Exception) {
            promise.reject("places_failed", e.message ?: "Could not read that file.", e)
        } catch (e: OutOfMemoryError) {
            promise.reject("places_failed", "That file is too large for this phone's memory.", e)
        }
    }

    /** Saves text to a file the user picks, e.g. an exported GPX. Resolves false if cancelled. */
    @ReactMethod
    fun saveFile(fileName: String, mimeType: String, content: String, promise: Promise) {
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(mimeType)
            .putExtra(Intent.EXTRA_TITLE, fileName)
        launch(intent, REQUEST_SAVE, promise, content)
    }

    private fun launch(intent: Intent, request: Int, promise: Promise, content: String?) {
        val activity = currentActivity
        if (activity == null) {
            promise.reject("no_activity", "Open ${ctx.appName} to pick a file.")
            return
        }
        pending?.resolve(null)
        pending = promise
        pendingContent = content
        try {
            activity.startActivityForResult(intent, request)
        } catch (e: Exception) {
            pending = null
            pendingContent = null
            promise.reject("picker_failed", e)
        }
    }

    override fun onActivityResult(activity: Activity?, requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != REQUEST_MAP && requestCode != REQUEST_PLACES && requestCode != REQUEST_SAVE) return
        val promise = pending ?: return
        val content = pendingContent
        pending = null
        pendingContent = null
        if (requestCode == REQUEST_PLACES) {
            // Several files come as clip data, a single one often only as the intent's own uri.
            val clip = data?.clipData
            val uris = (0 until (clip?.itemCount ?: 0)).mapNotNull { clip?.getItemAt(it)?.uri }.ifEmpty { listOfNotNull(data?.data) }
            if (resultCode != Activity.RESULT_OK || uris.isEmpty()) promise.resolve(null)
            else io.execute {
                val files = JSONArray()
                uris.distinct().forEach { files.put(JSONObject().put("uri", it.toString()).put("name", displayName(it) ?: "places.gpx")) }
                promise.resolve(files.toString())
            }
            return
        }
        val uri = data?.data
        if (resultCode != Activity.RESULT_OK || uri == null) {
            promise.resolve(if (requestCode == REQUEST_SAVE) false else null)
            return
        }
        when (requestCode) {
            REQUEST_MAP -> copyMap(uri, promise)
            REQUEST_SAVE -> io.execute {
                try {
                    ctx.contentResolver.openOutputStream(uri, "wt")?.use { it.write((content ?: "").toByteArray(Charsets.UTF_8)) }
                        ?: throw IllegalStateException("Could not open the file for writing.")
                    promise.resolve(true)
                } catch (e: Exception) {
                    promise.reject("save_failed", e.message ?: "Could not save the file.", e)
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent?) { /* no-op */ }

    private fun displayName(uri: Uri): String? = runCatching {
        ctx.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        }
    }.getOrNull() ?: uri.lastPathSegment?.substringAfterLast('/')

    // ---- tracks -------------------------------------------------------------

    @ReactMethod
    fun startTrack(name: String, units: String, promise: Promise) = respond(promise) {
        TrackService.start(ctx, name, units)
        TrackService.state(ctx).toString()
    }

    @ReactMethod
    fun pauseTrack(promise: Promise) = respond(promise) { TrackService.pause(ctx); TrackService.state(ctx).toString() }

    @ReactMethod
    fun resumeTrack(promise: Promise) = respond(promise) { TrackService.resume(ctx); TrackService.state(ctx).toString() }

    /** Stops and saves; resolves the saved track's summary, or null if it had no points. */
    @ReactMethod
    fun stopTrack(promise: Promise) = background(promise) { TrackService.stop(ctx)?.toString() }

    @ReactMethod
    fun trackState(promise: Promise) = respond(promise) {
        TrackService.ensureRunning(ctx)
        TrackService.state(ctx).toString()
    }

    /** Points of the track being recorded, from index [from]. */
    @ReactMethod
    fun trackPoints(from: Int, promise: Promise) = background(promise) { TrackService.readPoints(ctx, from).toString() }

    @ReactMethod
    fun listTracks(promise: Promise) = background(promise) { TrackStore.list(ctx).toString() }

    @ReactMethod
    fun getTrack(id: String, promise: Promise) = background(promise) { TrackStore.get(ctx, id)?.toString() }

    @ReactMethod
    fun saveTrack(json: String, promise: Promise) = background(promise) { TrackStore.save(ctx, JSONObject(json)); true }

    @ReactMethod
    fun deleteTrack(id: String, promise: Promise) = background(promise) { TrackStore.delete(ctx, id) }

    @ReactMethod
    fun renameTrack(id: String, name: String, promise: Promise) = background(promise) { TrackStore.rename(ctx, id, name) }

    // ---- misc ---------------------------------------------------------------

    /** Where you are, asked afresh: JSON with lon, lat, accuracy, speed, course, ageMs; rejects with what each source is doing. */
    @ReactMethod
    fun locate(promise: Promise) {
        MapLocator.locate(ctx, object : MapLocator.Answer {
            override fun found(location: Location, ageMs: Long) {
                promise.resolve(
                    JSONObject()
                        .put("lon", location.longitude).put("lat", location.latitude)
                        .put("ageMs", ageMs)
                        .put("accuracy", if (location.hasAccuracy()) location.accuracy.toDouble() else JSONObject.NULL)
                        .put("speed", location.speed.toDouble()).put("course", location.bearing.toDouble())
                        .toString(),
                )
            }

            override fun failed(why: String) = promise.reject("no_position", why)
        })
    }

    /** Moves the map on screen once (false: there is no map yet); see [MapMover] for the fields and why the library's camera isn't used. */
    @ReactMethod
    fun moveCamera(to: ReadableMap, promise: Promise) {
        val activity = currentActivity ?: return promise.resolve(false)
        val root = activity.window.decorView
        // Coming back from another screen, the map is put on screen again a moment later: try for up to 1.5 s.
        fun attempt(left: Int) {
            try {
                if (MapMover.move(root, to)) promise.resolve(true)
                else if (left > 0) root.postDelayed({ attempt(left - 1) }, 50)
                else promise.resolve(false)
            } catch (e: Exception) {
                promise.reject("move", e.message ?: e.javaClass.simpleName, e)
            }
        }
        activity.runOnUiThread { attempt(30) }
    }

    /** Keeps the screen on while the map is open, if the user wants it. */
    @ReactMethod
    fun setKeepAwake(enabled: Boolean) {
        val activity = currentActivity ?: return
        activity.runOnUiThread {
            if (enabled) activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    // Required by NativeEventEmitter.
    @ReactMethod
    fun addListener(eventName: String) {}

    @ReactMethod
    fun removeListeners(count: Int) {}

    override fun invalidate() {
        super.invalidate()
    }

    private fun emit(event: String, json: JSONObject) {
        val map = Arguments.createMap()
        json.keys().forEach { key ->
            when (val v = json.get(key)) {
                is Number -> map.putDouble(key, v.toDouble())
                else -> map.putString(key, v.toString())
            }
        }
        ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(event, map)
    }

    private fun respond(promise: Promise, block: () -> Any?) {
        try {
            promise.resolve(block())
        } catch (e: IllegalStateException) {
            promise.reject("map_busy", e.message, e)
        } catch (e: Exception) {
            promise.reject("map_error", e.message, e)
        }
    }

    /** Runs file work off the UI thread. */
    private fun background(promise: Promise, block: () -> Any?) = io.execute { respond(promise, block) }

    companion object {
        private const val REQUEST_MAP = 0x6B01
        private const val REQUEST_PLACES = 0x6B02
        private const val REQUEST_SAVE = 0x6B03
        private const val PROGRESS_STEP = 8L * 1024 * 1024
        private const val SPACE_MARGIN = 200L * 1024 * 1024
    }
}
