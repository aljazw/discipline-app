package com.disciplineapp.map

import android.util.Xml
import com.disciplineapp.modules.BackupFormat
import com.disciplineapp.modules.BackupFormat.validPosition
import org.json.JSONArray
import org.json.JSONObject
import org.xmlpull.v1.XmlPullParser
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.StringReader
import java.nio.charset.Charset
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.util.zip.GZIPInputStream
import java.util.zip.ZipInputStream

/**
 * Reads the files other map and sports apps export (GPX, KML, KMZ, TCX,
 * GeoJSON, zipped or gzipped ones too) into one shape the app understands:
 *   { marks: [{name, lat, lon, note}], routes: [{name, points: [[lat, lon]]}],
 *     tracks: [{name, points: [[lat, lon, alt, time]]}] }
 * GPX waypoints / KML and GeoJSON points become marks, GPX routes become
 * routes, GPX tracks and every line string become tracks. This app's own
 * survey JSON is passed on whole, in `surveys`.
 */
object GeoImport {

    /** Swapped in unit tests, where Android's parser doesn't exist. */
    internal var newParser: () -> XmlPullParser = { Xml.newPullParser() }

    private const val MAX_BYTES = 100 * 1024 * 1024
    private val READABLE = setOf("gpx", "kml", "kmz", "tcx", "geojson", "json", "xml", "gz")

    /** The stream's bytes, or an error before a huge file fills the memory. */
    fun readLimited(input: InputStream, limit: Int = MAX_BYTES): ByteArray {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(1 shl 16)
        while (true) {
            val n = input.read(buffer)
            if (n < 0) return out.toByteArray()
            if (out.size() + n > limit) throw IllegalStateException("That file is too large (over ${MAX_BYTES / (1024 * 1024)} MB).")
            out.write(buffer, 0, n)
        }
    }

    /** One file as picked, packed or not: {marks, routes, tracks, surveys}. */
    fun parseFile(bytes: ByteArray, fileName: String): JSONObject {
        val out = empty().put("surveys", JSONArray())
        var failure: Exception? = null
        fun read(data: ByteArray, name: String, depth: Int) {
            fun starts(vararg b: Int) = data.size > b.size && b.indices.all { data[it] == b[it].toByte() }
            when {
                starts(0x50, 0x4B) && depth < 3 -> ZipInputStream(data.inputStream()).use { zip ->
                    var left = MAX_BYTES
                    while (true) {
                        val entry = zip.nextEntry ?: break
                        val inner = entry.name.substringAfterLast('/')
                        if (entry.isDirectory || inner.startsWith(".") || inner.substringAfterLast('.', "").lowercase() !in READABLE) continue
                        val content = readLimited(zip, left)
                        left -= content.size
                        // One unreadable file in the archive must not stop the others.
                        try { read(content, inner, depth + 1) } catch (e: Exception) { failure = e }
                    }
                }
                starts(0x1F, 0x8B) && depth < 3 -> read(readLimited(GZIPInputStream(data.inputStream())), name.removeSuffix(".gz"), depth + 1)
                starts(0x0E) && String(data, 0, minOf(12, data.size), Charsets.ISO_8859_1).endsWith(".FIT") ->
                    throw IllegalArgumentException("FIT files can't be read. Export it as GPX or TCX instead.")
                else -> {
                    val text = decode(data)
                    val json = if (text.trimStart('\uFEFF', ' ', '\n', '\r', '\t').startsWith("{")) runCatching { JSONObject(text.trimStart('\uFEFF')) }.getOrNull() else null
                    when {
                        json?.optString("format") == "water-wolf-survey" -> {
                            if (!BackupFormat.isSurvey(json)) throw IllegalArgumentException("That survey file is damaged.")
                            out.getJSONArray("surveys").put(json)
                        }
                        json?.optString("format")?.endsWith("-backup") == true ->
                            throw IllegalArgumentException("That is a backup of the whole app. Import it in Settings, under Import data.")
                        else -> parse(text, name).let { part ->
                            for (key in listOf("marks", "routes", "tracks")) {
                                val from = part.getJSONArray(key)
                                for (i in 0 until from.length()) out.getJSONArray(key).put(from.get(i))
                            }
                        }
                    }
                }
            }
        }
        read(bytes, fileName, 0)
        if (listOf("marks", "routes", "tracks", "surveys").all { out.getJSONArray(it).length() == 0 }) {
            throw failure ?: IllegalArgumentException("No places, routes or tracks found in that file.")
        }
        return out
    }

    /** The text in the encoding its byte order mark or XML declaration names; UTF-8 otherwise. */
    private fun decode(data: ByteArray): String {
        val head = String(data, 0, minOf(200, data.size), Charsets.ISO_8859_1)
        val charset = when {
            head.startsWith("\u00FE\u00FF") || head.startsWith("\u00FF\u00FE") -> Charsets.UTF_16
            else -> Regex("""^\s*<\?xml[^>]*encoding=["']([A-Za-z0-9_.:-]+)["']""").find(head)
                ?.let { runCatching { Charset.forName(it.groupValues[1]) }.getOrNull() }
                ?.takeIf { !it.name().startsWith("UTF-16") } ?: Charsets.UTF_8
        }
        return String(data, charset)
    }

    /** "2026-05-14T10:00:00Z", with an offset, or without any (then UTC); null if it isn't a time. */
    private fun millis(value: String): Long? =
        runCatching { OffsetDateTime.parse(value).toInstant().toEpochMilli() }.getOrNull()
            ?: runCatching { LocalDateTime.parse(value).toInstant(ZoneOffset.UTC).toEpochMilli() }.getOrNull()

    fun parse(text: String, fileName: String): JSONObject {
        val trimmed = text.trimStart('﻿', ' ', '\n', '\r', '\t')
        val ext = fileName.substringAfterLast('.', "").lowercase()
        val result = when {
            trimmed.startsWith("{") || ext == "geojson" || ext == "json" -> geoJson(JSONObject(trimmed))
            ext == "kml" || trimmed.contains("<kml", ignoreCase = true) -> xml(trimmed, kml = true)
            ext == "tcx" || trimmed.contains("<TrainingCenterDatabase") -> tcx(trimmed)
            else -> xml(trimmed, kml = false)
        }
        // Many apps leave the name out; the file's own name says more than "Track".
        val stem = fileName.substringBeforeLast('.').trim()
        for ((key, plain) in listOf("routes" to "Route", "tracks" to "Track")) {
            val items = result.getJSONArray(key)
            for (i in 0 until items.length()) items.getJSONObject(i).let {
                if (it.getString("name").isBlank()) it.put("name", stem.ifEmpty { plain } + if (items.length() > 1) " ${i + 1}" else "")
            }
        }
        val count = listOf("marks", "routes", "tracks").sumOf { result.getJSONArray(it).length() }
        if (count == 0) throw IllegalArgumentException("No places, routes or tracks found in that file.")
        return result
    }

    private fun empty() = JSONObject().put("marks", JSONArray()).put("routes", JSONArray()).put("tracks", JSONArray())

    // ---- GPX and KML ----------------------------------------------------------

    private fun xml(text: String, kml: Boolean): JSONObject {
        val out = empty()
        val parser = newParser()
        parser.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, false)
        parser.setInput(StringReader(text))

        // The element being read: a GPX wpt/rte/trk or a KML Placemark.
        var feature: String? = null
        /** Depth of the feature element; its own name and description are its direct children. */
        var featureDepth = 0
        var name = ""
        var note = ""
        var point: DoubleArray? = null
        var time: Long? = null
        val points = JSONArray()
        val lines = mutableListOf<JSONArray>()
        var current: JSONArray? = null
        /** A KML gx:Track: its times and positions come as two lists. */
        val whens = mutableListOf<Long?>()
        val coords = mutableListOf<DoubleArray>()
        var text0 = StringBuilder()

        fun reset() {
            name = ""; note = ""; point = null; time = null
            lines.clear(); current = null
            while (points.length() > 0) points.remove(0)
        }

        while (parser.eventType != XmlPullParser.END_DOCUMENT) {
            val tag = parser.name?.substringAfter(':')?.lowercase()
            when (parser.eventType) {
                XmlPullParser.START_TAG -> {
                    text0 = StringBuilder()
                    when {
                        !kml && tag in setOf("wpt", "rte", "trk") && feature == null -> {
                            feature = tag; featureDepth = parser.depth; reset()
                            if (tag == "wpt") point = latLon(parser)
                        }
                        kml && tag == "track" -> { whens.clear(); coords.clear() }
                        kml && tag == "placemark" -> { feature = "placemark"; featureDepth = parser.depth; reset() }
                        !kml && (tag == "rtept" || tag == "trkpt") -> { point = latLon(parser); time = null }
                        !kml && tag == "trkseg" -> current = JSONArray().also(lines::add)
                    }
                }
                XmlPullParser.TEXT -> text0.append(parser.text)
                XmlPullParser.END_TAG -> {
                    val value = text0.toString().trim()
                    when {
                        feature != null && parser.depth == featureDepth + 1 && tag == "name" -> name = value
                        feature != null && parser.depth == featureDepth + 1 && note.isEmpty() &&
                            (tag == "desc" || tag == "cmt" || tag == "description") -> note = value
                        tag == "time" -> time = millis(value)
                        kml && tag == "when" -> whens.add(millis(value))
                        kml && tag == "coord" -> {
                            val n = value.split(Regex("\\s+")).mapNotNull { it.toDoubleOrNull() }
                            // Kept even when unusable, so times and positions stay side by side.
                            coords.add(doubleArrayOf(n.getOrElse(1) { Double.NaN }, n.getOrElse(0) { Double.NaN }, n.getOrElse(2) { 0.0 }))
                        }
                        kml && tag == "track" -> {
                            val line = JSONArray()
                            coords.forEachIndexed { i, c ->
                                if (validPosition(c[0], c[1])) line.put(JSONArray(listOf(c[0], c[1], c[2], whens.getOrNull(i) ?: 0L)))
                            }
                            if (line.length() > 0) lines.add(line)
                        }
                        tag == "ele" -> point?.let { if (it.size > 2) it[2] = value.toDoubleOrNull()?.takeIf(Double::isFinite) ?: 0.0 }
                        !kml && tag == "rtept" -> point?.let { points.put(JSONArray(listOf(it[0], it[1]))) }
                        !kml && tag == "trkpt" -> point?.let { p ->
                            val target = current ?: JSONArray().also { lines.add(it); current = it }
                            target.put(JSONArray(listOf(p[0], p[1], p[2], time ?: 0L)))
                        }
                        kml && tag == "coordinates" -> {
                            val line = value.split(Regex("\\s+")).mapNotNull { c ->
                                val n = c.split(',').mapNotNull { it.toDoubleOrNull() }
                                if (n.size >= 2 && validPosition(n[1], n[0])) doubleArrayOf(n[1], n[0], n.getOrElse(2) { 0.0 }) else null
                            }
                            if (line.size == 1) point = line[0]
                            else if (line.size > 1) lines.add(JSONArray().apply {
                                line.forEach { put(JSONArray(listOf(it[0], it[1], it[2], 0L))) }
                            })
                        }
                        tag == feature || (kml && tag == "placemark") -> {
                            val label = name.ifEmpty { null }
                            when (feature) {
                                "wpt" -> point?.let { addMark(out, label, it, note) }
                                "rte" -> if (points.length() > 1) out.getJSONArray("routes").put(
                                    JSONObject().put("name", label ?: "").put("points", JSONArray(points.toString())),
                                )
                                "trk" -> addTrack(out, label, lines)
                                "placemark" -> {
                                    if (lines.isNotEmpty()) addTrack(out, label, lines)
                                    else point?.let { addMark(out, label, it, note) }
                                }
                            }
                            feature = null
                        }
                    }
                    text0 = StringBuilder()
                }
            }
            parser.next()
        }
        return out
    }

    /** Garmin's TCX: every activity or course is a track. */
    private fun tcx(text: String): JSONObject {
        val out = empty()
        val parser = newParser()
        parser.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, false)
        parser.setInput(StringReader(text))
        val value = StringBuilder()
        var line = JSONArray()
        var name = ""
        var lat = Double.NaN
        var lon = Double.NaN
        var alt = 0.0
        var time: Long? = null
        var itemDepth = -1
        while (parser.eventType != XmlPullParser.END_DOCUMENT) {
            val tag = parser.name?.substringAfter(':')?.lowercase()
            when (parser.eventType) {
                XmlPullParser.START_TAG -> {
                    value.setLength(0)
                    when (tag) {
                        "activity", "course" -> { line = JSONArray(); name = ""; itemDepth = parser.depth }
                        "trackpoint" -> { lat = Double.NaN; lon = Double.NaN; alt = 0.0; time = null }
                    }
                }
                XmlPullParser.TEXT -> value.append(parser.text)
                XmlPullParser.END_TAG -> {
                    val v = value.toString().trim()
                    when (tag) {
                        "name" -> if (parser.depth == itemDepth + 1) name = v
                        "latitudedegrees" -> lat = v.toDoubleOrNull() ?: Double.NaN
                        "longitudedegrees" -> lon = v.toDoubleOrNull() ?: Double.NaN
                        "altitudemeters" -> alt = v.toDoubleOrNull()?.takeIf(Double::isFinite) ?: 0.0
                        "time" -> time = millis(v)
                        // Indoor points have no position.
                        "trackpoint" -> if (validPosition(lat, lon)) line.put(JSONArray(listOf(lat, lon, alt, time ?: 0L)))
                        "activity", "course" -> addTrack(out, name, listOf(line))
                    }
                    value.setLength(0)
                }
            }
            parser.next()
        }
        return out
    }

    private fun latLon(parser: XmlPullParser): DoubleArray? {
        val lat = parser.getAttributeValue(null, "lat")?.toDoubleOrNull()
        val lon = parser.getAttributeValue(null, "lon")?.toDoubleOrNull()
        return if (lat != null && lon != null && validPosition(lat, lon)) doubleArrayOf(lat, lon, 0.0) else null
    }

    private fun addMark(out: JSONObject, name: String?, p: DoubleArray, note: String) {
        out.getJSONArray("marks").put(
            JSONObject().put("name", name ?: "Mark").put("lat", p[0]).put("lon", p[1]).put("note", note),
        )
    }

    /** All segments of a track joined into one line. */
    private fun addTrack(out: JSONObject, name: String?, lines: List<JSONArray>) {
        val joined = JSONArray()
        lines.forEach { line -> for (i in 0 until line.length()) joined.put(line.get(i)) }
        if (joined.length() > 1) out.getJSONArray("tracks").put(JSONObject().put("name", name ?: "").put("points", joined))
    }

    // ---- GeoJSON ------------------------------------------------------------

    private fun geoJson(root: JSONObject): JSONObject {
        val out = empty()
        val features = when (root.optString("type")) {
            "FeatureCollection" -> root.optJSONArray("features") ?: JSONArray()
            "Feature" -> JSONArray().put(root)
            else -> JSONArray().put(JSONObject().put("type", "Feature").put("geometry", root))
        }
        for (i in 0 until features.length()) {
            val f = features.optJSONObject(i) ?: continue
            val props = f.optJSONObject("properties")
            val name = props?.optString("name")?.takeIf { it.isNotBlank() } ?: props?.optString("title")?.takeIf { it.isNotBlank() }
            val note = props?.optString("description") ?: ""
            geometry(out, f.optJSONObject("geometry") ?: continue, name, note)
        }
        return out
    }

    private fun geometry(out: JSONObject, g: JSONObject, name: String?, note: String) {
        val coords = g.optJSONArray("coordinates")
        when (g.optString("type")) {
            "Point" -> coords?.let { position(it) }?.let { addMark(out, name, it, note) }
            "MultiPoint" -> coords?.let { for (i in 0 until it.length()) position(it.getJSONArray(i))?.let { p -> addMark(out, name, p, note) } }
            "LineString" -> coords?.let { addTrack(out, name, listOf(line(it))) }
            "MultiLineString", "Polygon" -> coords?.let { c -> addTrack(out, name, (0 until c.length()).map { line(c.getJSONArray(it)) }) }
            "GeometryCollection" -> g.optJSONArray("geometries")?.let { gs ->
                for (i in 0 until gs.length()) gs.optJSONObject(i)?.let { geometry(out, it, name, note) }
            }
        }
    }

    private fun position(a: JSONArray): DoubleArray? =
        if (a.length() >= 2 && validPosition(a.getDouble(1), a.getDouble(0))) doubleArrayOf(a.getDouble(1), a.getDouble(0), a.optDouble(2, 0.0)) else null

    private fun line(a: JSONArray) = JSONArray().apply {
        for (i in 0 until a.length()) position(a.getJSONArray(i))?.let { put(JSONArray(listOf(it[0], it[1], it[2], 0L))) }
    }
}
