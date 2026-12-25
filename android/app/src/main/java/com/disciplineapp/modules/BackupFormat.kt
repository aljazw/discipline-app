package com.disciplineapp.modules

import org.json.JSONObject
import java.io.Reader
import java.io.Writer

/**
 * The backup file's layout: one JSON object. The app's own data comes first
 * (`format`, `version`, `data`, written by storage/backup.ts), then `tracks`
 * and `surveys`: lists of whole track and survey files. Those can be far
 * bigger than the rest, so they are written and read one at a time and the
 * file is never in memory as a whole.
 */
object BackupFormat {
    const val TRACKS = "tracks"
    const val SURVEYS = "surveys"

    /** Writes [base] (a JSON object's text) with [lists] added to it; every item must be valid JSON text. */
    fun write(out: Writer, base: String, lists: List<Pair<String, Sequence<String>>>) {
        val body = base.trim()
        require(body.startsWith("{") && body.endsWith("}")) { "The backup data isn't a JSON object." }
        val open = body.dropLast(1).trimEnd()
        out.write(open)
        var comma = !open.endsWith("{")
        for ((name, items) in lists) {
            if (comma) out.write(",")
            comma = true
            out.write("\n\"$name\": [")
            items.forEachIndexed { i, item ->
                out.write(if (i == 0) "\n" else ",\n")
                out.write(item)
            }
            out.write("]")
        }
        out.write("\n}\n")
    }

    /**
     * Reads a backup: hands every item of the [lists] to [onItem] as text, and
     * returns the rest as one JSON object's text. Throws [IllegalArgumentException]
     * when the file isn't a whole JSON object.
     */
    fun read(input: Reader, lists: Set<String>, onItem: (list: String, item: String) -> Unit): String {
        val scan = Scanner(input)
        val base = StringBuilder("{")
        scan.expect('{')
        if (scan.next() == '}') scan.take()
        else while (true) {
            if (scan.next() != '"') bad()
            val key = scan.value()
            scan.expect(':')
            val name = key.substring(1, key.length - 1)
            if (name in lists && scan.next() == '[') {
                scan.take()
                if (scan.next() == ']') scan.take()
                else while (true) {
                    onItem(name, scan.value())
                    if (scan.separator(']')) break
                }
            } else {
                if (base.length > 1) base.append(',')
                base.append(key).append(':').append(scan.value())
                if (base.length > MAX_BASE) throw IllegalArgumentException("That file is too large to be a backup.")
            }
            if (scan.separator('}')) break
        }
        base.append('}')
        return base.toString()
    }

    private fun bad(): Nothing = throw IllegalArgumentException("This file isn't a complete backup.")

    /** Splits JSON into raw values without interpreting them. */
    private class Scanner(private val input: Reader) {
        private val buffer = CharArray(1 shl 16)
        private var at = 0
        private var end = 0

        private fun peek(): Int {
            if (at == end) {
                end = input.read(buffer).coerceAtLeast(0)
                at = 0
                if (end == 0) return -1
            }
            return buffer[at].code
        }

        fun take(): Char {
            if (peek() < 0) bad()
            return buffer[at++]
        }

        /** The next character that isn't blank, left in place. */
        fun next(): Char {
            while (true) {
                val c = peek()
                if (c < 0) bad()
                if (c.toChar().isWhitespace() || c == 0xFEFF) at++ else return c.toChar()
            }
        }

        fun expect(c: Char) { if (next() != c) bad(); at++ }

        /** After a value: true at [close], false at a comma. */
        fun separator(close: Char): Boolean = when (next()) {
            close -> { at++; true }
            ',' -> { at++; false }
            else -> bad()
        }

        /** One whole value (or key) as its text. */
        fun value(): String {
            val out = StringBuilder()
            when (next()) {
                '"' -> string(out)
                '{', '[' -> {
                    var depth = 0
                    do {
                        if (peek() == '"'.code) { string(out); continue }
                        val c = take()
                        out.append(c)
                        if (c == '{' || c == '[') depth++ else if (c == '}' || c == ']') depth--
                        if (out.length > MAX_ITEM) throw IllegalArgumentException("That file is too large to be a backup.")
                    } while (depth > 0)
                }
                else -> {
                    while (true) {
                        val c = peek()
                        if (c < 0 || c.toChar().let { it == ',' || it == '}' || it == ']' || it.isWhitespace() }) break
                        out.append(take())
                        if (out.length > 64) bad()
                    }
                    if (out.isEmpty()) bad()
                }
            }
            return out.toString()
        }

        private fun string(out: StringBuilder) {
            out.append(take())
            while (true) {
                val c = take()
                out.append(c)
                if (c == '\\') out.append(take()) else if (c == '"') return
                if (out.length > MAX_ITEM) throw IllegalArgumentException("That file is too large to be a backup.")
            }
        }
    }

    private val ID = Regex("[A-Za-z0-9_-]{1,64}")

    /** An id that is safe as a file name and can't replace a store's own files. */
    fun safeId(id: String) = ID.matches(id) && id != "index"

    /** True when [j] is a track this app can show. */
    fun isTrack(j: JSONObject): Boolean = runCatching {
        val points = j.getJSONArray("points")
        for (i in 0 until points.length()) {
            val p = points.getJSONArray(i)
            if (!validPosition(p.getDouble(0), p.getDouble(1))) return false
        }
        j.getLong("startedAt"); j.getLong("endedAt"); j.getDouble("distance")
        safeId(j.getString("id")) && j.getString("name").isNotEmpty() && points.length() > 0
    }.getOrDefault(false)

    /** True when [j] is a finished Water Wolf survey. */
    fun isSurvey(j: JSONObject): Boolean = runCatching {
        val points = j.getJSONArray("points")
        for (i in 0 until points.length()) {
            val p = points.getJSONObject(i)
            if (!validPosition(p.getDouble("lat"), p.getDouble("lon"))) return false
        }
        j.getJSONArray("events")
        listOf("startedAt", "totalElapsedMs", "activeMovementMs").forEach { j.getLong(it) }
        j.getDouble("distance")
        j.getString("format") == "water-wolf-survey" && safeId(j.getString("id")) && j.getString("name").isNotEmpty()
    }.getOrDefault(false)

    fun validPosition(lat: Double, lon: Double) = lat in -90.0..90.0 && lon in -180.0..180.0

    private const val MAX_BASE = 40 * 1024 * 1024
    private const val MAX_ITEM = 60 * 1024 * 1024
}
