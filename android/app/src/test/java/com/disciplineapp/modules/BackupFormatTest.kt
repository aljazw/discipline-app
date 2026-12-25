package com.disciplineapp.modules

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.StringReader
import java.io.StringWriter

class BackupFormatTest {
    private val lists = setOf("tracks", "surveys")

    private fun read(text: String): Pair<JSONObject, List<Pair<String, JSONObject>>> {
        val items = mutableListOf<Pair<String, JSONObject>>()
        val base = BackupFormat.read(StringReader(text), lists) { list, item -> items.add(list to JSONObject(item)) }
        return JSONObject(base) to items
    }

    private fun write(base: String, tracks: List<String>, surveys: List<String>) = StringWriter().also {
        BackupFormat.write(it, base, listOf("tracks" to tracks.asSequence(), "surveys" to surveys.asSequence()))
    }.toString()

    private fun track(id: String = "t1") = JSONObject()
        .put("id", id).put("name", "A \"quoted\" } ] name \\").put("startedAt", 1L).put("endedAt", 2L).put("distance", 3.5)
        .put("points", JSONArray("[[46.1,14.2,0,1,0],[46.2,14.3,0,2,0]]"))

    @Test
    fun roundTripsTheBaseAndEveryTrackAndSurvey() {
        val base = """{ "format": "discipline-app-backup", "data": {"notes": [{"body": "tracks\": [ {"}], "tracks": [1]}, "n": -1.5e3, "z": null }"""
        val text = write(base, listOf(track().toString(), track("t2").toString()), listOf("""{"id":"s1"}"""))
        assertEquals(2, JSONObject(text).getJSONArray("tracks").length()) // one valid JSON file
        val (back, items) = read(text)
        assertTrue(JSONObject(base).similar(back)) // "tracks" inside data is left alone
        assertEquals(listOf("tracks", "tracks", "surveys"), items.map { it.first })
        assertTrue(track().similar(items[0].second))
    }

    @Test
    fun readsOldBackupsAndEmptyLists() {
        val (old, none) = read("\uFEFF{\"format\":\"gaman-backup\",\"version\":1,\"data\":{}}\n")
        assertEquals("gaman-backup", old.getString("format"))
        assertTrue(none.isEmpty())
        assertTrue(read(write("{}", emptyList(), emptyList())).second.isEmpty())
        assertEquals(0, read("{}").first.length())
    }

    @Test
    fun handlesABigFileAcrossReadBuffers() {
        val many = List(3000) { track("t$it").toString() }
        val (_, items) = read(write("""{"a":"${"x".repeat(200_000)}"}""", many, emptyList()))
        assertEquals(3000, items.size)
        assertEquals("t2999", items.last().second.getString("id"))
    }

    @Test
    fun refusesCutOffAndForeignFiles() {
        val whole = write("""{"data":{}}""", listOf(track().toString()), emptyList()).trimEnd()
        for (cut in listOf(whole.dropLast(1), whole.take(60), "", "hello", "[1]", "{\"a\"}", "{\"a\":}", "{\"a\":1 \"b\":2}")) {
            assertThrows(cut, IllegalArgumentException::class.java) { read(cut) }
        }
    }

    @Test
    fun checksTracksAndSurveysBeforeTheyAreSaved() {
        assertTrue(BackupFormat.isTrack(track()))
        assertFalse("would replace the list file", BackupFormat.isTrack(track("index")))
        assertFalse(BackupFormat.isTrack(track("../../x")))
        assertFalse(BackupFormat.isTrack(track().put("points", JSONArray("[[95,14]]"))))
        assertFalse(BackupFormat.isTrack(track().put("points", JSONArray())))
        val survey = JSONObject().put("format", "water-wolf-survey").put("id", "s1").put("name", "S").put("startedAt", 1)
            .put("totalElapsedMs", 2).put("activeMovementMs", 2).put("distance", 0).put("events", JSONArray())
            .put("points", JSONArray("""[{"lat":45,"lon":14,"lineOutM":30}]"""))
        assertTrue(BackupFormat.isSurvey(survey))
        assertFalse(BackupFormat.isSurvey(JSONObject(survey.toString()).put("format", "x")))
        assertFalse(BackupFormat.isSurvey(JSONObject(survey.toString()).apply { remove("points") }))
    }
}
