package com.disciplineapp

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SiteMatchTest {

    @Test
    fun nameOnlyEntries() {
        assertEquals("piratebay", SiteMatch.nameOnly("piratebay"))
        assertEquals("piratebay", SiteMatch.nameOnly(" PirateBay.* "))
        assertNull(SiteMatch.nameOnly("piratebay.org"))
        assertNull(SiteMatch.nameOnly("youtube.com/shorts"))
        assertNull(SiteMatch.nameOnly("-bad"))
    }

    @Test
    fun hostsFromUrlBarText() {
        assertEquals("www.piratebay.to", SiteMatch.hostOf("https://www.piratebay.to/search?q=x"))
        assertEquals("piratebay.org", SiteMatch.hostOf("piratebay.org"))
        assertEquals("piratebay.org", SiteMatch.hostOf("piratebay.org:8080/a"))
        assertNull(SiteMatch.hostOf("piratebay tips"))
        assertNull(SiteMatch.hostOf("piratebay"))
    }

    @Test
    fun nameMatchesAnyEnding() {
        assertTrue(SiteMatch.hostHasName("piratebay.to", "piratebay"))
        assertTrue(SiteMatch.hostHasName("www.piratebay.org.", "piratebay"))
        assertTrue(SiteMatch.hostHasName("piratebay.co.uk", "piratebay"))
        assertFalse(SiteMatch.hostHasName("notpiratebay.org", "piratebay"))
        assertFalse(SiteMatch.hostHasName("google.com", "piratebay"))
        // The ending itself is never the name.
        assertFalse(SiteMatch.hostHasName("example.to", "to"))
    }
}
