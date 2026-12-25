package com.disciplineapp.modules

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import com.disciplineapp.appName
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.disciplineapp.map.TrackStore
import com.disciplineapp.survey.SurveyStore
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/**
 * Saves and opens backup files through Android's file picker, so the user
 * chooses where a backup goes (Downloads, Drive, ...) and no storage
 * permission is needed.
 *
 *  - save(fileName, content, tracks, surveys): adds the saved tracks and
 *    surveys if asked; resolves {tracks, surveys, unreadable}, null if cancelled.
 *  - open(): resolves {text, tracks, surveys}, null if cancelled. Tracks and
 *    surveys wait in the cache until importMaps() or discard().
 */
class BackupFileModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext), ActivityEventListener {

    private var pending: Promise? = null
    private var pendingContent: Content? = null
    private val io = Executors.newSingleThreadExecutor()

    private class Content(val text: String, val tracks: Boolean, val surveys: Boolean)

    init {
        reactContext.addActivityEventListener(this)
    }

    override fun getName(): String = "BackupFile"

    @ReactMethod
    fun save(fileName: String, content: String, tracks: Boolean, surveys: Boolean, promise: Promise) {
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("application/json")
            .putExtra(Intent.EXTRA_TITLE, fileName)
        launch(intent, REQUEST_SAVE, promise, Content(content, tracks, surveys))
    }

    @ReactMethod
    fun open(promise: Promise) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("*/*")
            // Some file managers label .json files as text or binary.
            .putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("application/json", "text/*", "application/octet-stream"))
        launch(intent, REQUEST_OPEN, promise, null)
    }

    private fun launch(intent: Intent, request: Int, promise: Promise, content: Content?) {
        val activity = currentActivity
        if (activity == null) {
            promise.reject("no_activity", "Open ${reactContext.appName} to use backups.")
            return
        }
        // A picker that never returned must not block the next attempt.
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
        if (requestCode != REQUEST_SAVE && requestCode != REQUEST_OPEN) return
        val promise = pending ?: return
        val content = pendingContent
        pending = null
        pendingContent = null

        val uri: Uri? = data?.data
        if (resultCode != Activity.RESULT_OK || uri == null) {
            promise.resolve(null)
            return
        }
        io.execute {
            try {
                val result = if (requestCode == REQUEST_SAVE) write(uri, content!!) else read(uri)
                promise.resolve(result.toString())
            } catch (e: Exception) {
                promise.reject("file_failed", e.message ?: "Could not use that file.", e)
            } catch (e: OutOfMemoryError) {
                promise.reject("file_failed", "That file is too large for this phone's memory.", e)
            }
        }
    }

    private fun write(uri: Uri, content: Content): JSONObject {
        var unreadable = 0
        val counts = mutableMapOf(BackupFormat.TRACKS to 0, BackupFormat.SURVEYS to 0)
        // Each is parsed first: one damaged file must not spoil the whole backup.
        fun items(list: String, files: List<File>) = list to files.asSequence().mapNotNull { file ->
            runCatching { JSONObject(file.readText()).toString() }
                .onSuccess { counts[list] = counts.getValue(list) + 1 }
                .onFailure { unreadable++ }
                .getOrNull()
        }
        val lists = listOfNotNull(
            if (content.tracks) items(BackupFormat.TRACKS, TrackStore.files(reactContext)) else null,
            if (content.surveys) items(BackupFormat.SURVEYS, SurveyStore.files(reactContext)) else null,
        )
        try {
            reactContext.contentResolver.openOutputStream(uri, "wt")?.bufferedWriter()?.use {
                BackupFormat.write(it, content.text, lists)
            } ?: throw IllegalStateException("Could not open the file for writing.")
        } catch (e: Exception) {
            // Half a backup must not look like a backup.
            runCatching { DocumentsContract.deleteDocument(reactContext.contentResolver, uri) }
            throw e
        }
        return JSONObject(counts as Map<*, *>).put("unreadable", unreadable)
    }

    private fun staging(list: String) = File(File(reactContext.cacheDir, "backup-import"), list)

    private fun read(uri: Uri): JSONObject {
        clearStaging()
        val counts = mutableMapOf(BackupFormat.TRACKS to 0, BackupFormat.SURVEYS to 0)
        val text = try {
            reactContext.contentResolver.openInputStream(uri)?.bufferedReader()?.use { input ->
                BackupFormat.read(input, counts.keys.toSet()) { list, item ->
                    val n = counts.getValue(list)
                    File(staging(list).apply { mkdirs() }, "$n.json").writeText(item)
                    counts[list] = n + 1
                }
            } ?: throw IllegalStateException("Could not open the file.")
        } catch (e: Exception) {
            clearStaging()
            throw e
        }
        return JSONObject(counts as Map<*, *>).put("text", text)
    }

    private fun clearStaging() = File(reactContext.cacheDir, "backup-import").deleteRecursively()

    /** Adds the opened backup's tracks and surveys; those already on the phone stay as they are. */
    @ReactMethod
    fun importMaps(promise: Promise) = io.execute {
        try {
            var unreadable = 0
            var total = 0
            fun items(list: String, valid: (JSONObject) -> Boolean) =
                (staging(list).listFiles() ?: emptyArray()).asSequence().mapNotNull { file ->
                    total++
                    runCatching { JSONObject(file.readText()) }.getOrNull()?.takeIf(valid) ?: null.also { unreadable++ }
                }
            val tracks = TrackStore.addAll(reactContext, items(BackupFormat.TRACKS, BackupFormat::isTrack))
            val surveys = SurveyStore.addAll(reactContext, items(BackupFormat.SURVEYS, BackupFormat::isSurvey))
            promise.resolve(
                JSONObject().put("tracks", tracks).put("surveys", surveys).put("unreadable", unreadable)
                    .put("kept", total - tracks - surveys - unreadable).toString(),
            )
        } catch (e: Exception) {
            promise.reject("import_failed", e.message ?: "The tracks and surveys could not be saved.", e)
        } finally {
            clearStaging()
        }
    }

    /** The opened backup wasn't imported: forget its tracks and surveys. */
    @ReactMethod
    fun discard() = io.execute { clearStaging() }

    override fun onNewIntent(intent: Intent?) { /* no-op */ }

    companion object {
        private const val REQUEST_SAVE = 0x6A01
        private const val REQUEST_OPEN = 0x6A02
    }
}
