package com.disciplineapp.map

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.kxml2.io.KXmlParser
import java.io.ByteArrayOutputStream
import java.time.Instant
import java.util.zip.GZIPOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class GeoImportTest {
    @Before fun parser() { GeoImport.newParser = { KXmlParser() } }

    private fun parse(text: String, name: String) = GeoImport.parseFile(text.toByteArray(), name)
    private fun JSONObject.item(key: String, i: Int = 0) = getJSONArray(key).getJSONObject(i)
    private fun JSONObject.count(key: String) = getJSONArray(key).length()
    private val t0 = Instant.parse("2026-05-14T10:00:00Z").toEpochMilli()

    private val gpx = """<?xml version="1.0" encoding="UTF-8"?>
        <gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><metadata><time>2020-01-01T00:00:00Z</time></metadata>
        <wpt lat="45.1" lon="14.2"><name>Reef &amp; rock</name><desc>deep</desc></wpt><wpt lat="99" lon="14"><name>Bad</name></wpt>
        <rte><name>Out</name><rtept lat="45" lon="14"/><rtept lat="45.1" lon="14.1"/></rte>
        <trk><trkseg><trkpt lat="46" lon="14.5"><ele>300.5</ele><time>2026-05-14T12:00:00+02:00</time></trkpt>
        <trkpt lat="46.1" lon="14.5"><ele>NaN</ele><time>2026-05-14T10:00:05.250Z</time></trkpt></trkseg>
        <trkseg><trkpt lat="46.2" lon="14.5"/></trkseg></trk></gpx>"""

    @Test
    fun readsGpxAndNamesTracksAfterTheFile() {
        val r = parse(gpx, "Morning ride.gpx")
        assertEquals(1, r.count("marks"))
        assertEquals("Reef & rock", r.item("marks").getString("name"))
        assertEquals("deep", r.item("marks").getString("note"))
        assertEquals(2, r.item("routes").getJSONArray("points").length())
        assertEquals("Morning ride", r.item("tracks").getString("name"))
        val p = r.item("tracks").getJSONArray("points")
        assertEquals(3, p.length())
        assertEquals(t0, p.getJSONArray(0).getLong(3))
        assertEquals(t0 + 5250, p.getJSONArray(1).getLong(3))
        assertEquals(300.5, p.getJSONArray(0).getDouble(2), 0.0)
    }

    @Test
    fun readsKmlLinesPointsAndTimedTracks() {
        val r = parse(
            """<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document><name>Doc</name>
            <Placemark><name>Spot</name><Point><coordinates>14.5,46.1,0</coordinates></Point></Placemark>
            <Placemark><name>Path</name><LineString><coordinates>14,46,0 14.1,46.1,5
               14.2,46.2,6</coordinates></LineString></Placemark>
            <Placemark><name>Walk</name><gx:Track><when>2026-05-14T10:00:00Z</when><when>2026-05-14T10:00:10Z</when>
            <gx:coord>14 46 100</gx:coord><gx:coord>14.1 46.1 110</gx:coord></gx:Track></Placemark></Document></kml>""", "x.kml",
        )
        assertEquals("Spot", r.item("marks").getString("name"))
        assertEquals(3, r.item("tracks").getJSONArray("points").length())
        assertEquals("Walk", r.item("tracks", 1).getString("name"))
        val p = r.item("tracks", 1).getJSONArray("points").getJSONArray(1)
        assertEquals(46.1, p.getDouble(0), 0.0)
        assertEquals(14.1, p.getDouble(1), 0.0)
        assertEquals(t0 + 10_000, p.getLong(3))
    }

    @Test
    fun readsGarminTcxAndSkipsPointsWithoutPosition() {
        val point = { lat: String -> "<Trackpoint><Time>2026-05-14T10:00:00Z</Time><Position><LatitudeDegrees>$lat</LatitudeDegrees><LongitudeDegrees>14</LongitudeDegrees></Position><AltitudeMeters>5</AltitudeMeters></Trackpoint>" }
        val r = parse(
            "<TrainingCenterDatabase><Activities><Activity Sport=\"Biking\"><Id>x</Id><Lap><Track>${point("46")}<Trackpoint><Time>2026-05-14T10:00:01Z</Time></Trackpoint></Track></Lap>" +
                "<Lap><Track>${point("46.1")}</Track></Lap><Creator><Name>Edge</Name></Creator></Activity></Activities></TrainingCenterDatabase>", "ride.tcx",
        )
        assertEquals("ride", r.item("tracks").getString("name"))
        assertEquals("[46.1,14,5,$t0]", r.item("tracks").getJSONArray("points").getJSONArray(1).let { JSONArray(listOf(it.getDouble(0), it.getInt(1), it.getInt(2), it.getLong(3))).toString() })
        assertEquals(2, r.item("tracks").getJSONArray("points").length())
    }

    private fun zip(vararg files: Pair<String, ByteArray>) = ByteArrayOutputStream().also { out ->
        ZipOutputStream(out).use { z -> files.forEach { (n, b) -> z.putNextEntry(ZipEntry(n)); z.write(b); z.closeEntry() } }
    }.toByteArray()

    @Test
    fun readsArchivesAndKeepsGoingPastABadFile() {
        val gz = ByteArrayOutputStream().also { o -> GZIPOutputStream(o).use { it.write(gpx.toByteArray()) } }.toByteArray()
        val r = GeoImport.parseFile(
            zip("a/one.gpx" to gpx.toByteArray(), "two.gpx.gz" to gz, "__MACOSX/._one.gpx" to byteArrayOf(1), "photo.jpg" to byteArrayOf(2),
                "bad.gpx" to "<gpx><trk".toByteArray()), "export.zip",
        )
        assertEquals(2, r.count("tracks"))
        assertEquals(listOf("one", "two"), (0..1).map { r.item("tracks", it).getString("name") })
        val kmz = zip("doc.kml" to "<kml><Placemark><Point><coordinates>14,46</coordinates></Point></Placemark></kml>".toByteArray())
        assertEquals(1, GeoImport.parseFile(kmz, "places.kmz").count("marks"))
    }

    @Test
    fun readsGeoJsonAndThisAppsSurveys() {
        val r = parse("""{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"name":"P"},"geometry":{"type":"Point","coordinates":[14,46]}},
            {"type":"Feature","properties":null,"geometry":{"type":"LineString","coordinates":[[14,46],[15,46]]}}]}""", "a.json")
        assertEquals("P", r.item("marks").getString("name"))
        assertEquals("a", r.item("tracks").getString("name"))
        val survey = """{"format":"water-wolf-survey","id":"s1","name":"S","startedAt":1,"totalElapsedMs":2,"activeMovementMs":2,"distance":0,"events":[],"points":[]}"""
        assertEquals("s1", parse(survey, "s.json").item("surveys").getString("id"))
    }

    @Test
    fun explainsFilesItCannotUse() {
        fun message(bytes: ByteArray, name: String) = assertThrows(Exception::class.java) { GeoImport.parseFile(bytes, name) }.message!!
        assertTrue(message("""{"format":"discipline-app-backup","version":1,"data":{}}""".toByteArray(), "b.json").contains("Settings"))
        assertTrue(message(byteArrayOf(0x0E, 0x10, 1, 2, 3, 4, 5, 6) + ".FIT".toByteArray() + ByteArray(8), "r.fit").contains("GPX or TCX"))
        assertTrue(message("<gpx></gpx>".toByteArray(), "e.gpx").contains("No places"))
        assertThrows(IllegalStateException::class.java) { GeoImport.readLimited(ByteArray(100).inputStream(), 50) }
    }

    @Test
    fun honoursTheDeclaredEncoding() {
        val text = """<?xml version="1.0" encoding="windows-1250"?><gpx><wpt lat="46" lon="14"><name>Škofja Loka</name></wpt></gpx>"""
        assertEquals("Škofja Loka", GeoImport.parseFile(text.toByteArray(charset("windows-1250")), "a.gpx").item("marks").getString("name"))
    }
}
