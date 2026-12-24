package io.github.r31l4nd.burrow

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Staying connected at home (3.1): when it runs, how Burrow's stream is read, how long it waits. */
class LiveTest {
    @Test
    fun runsOnlyWhenChosenSignedInAndSomethingToKeepUp() {
        assertTrue(Live.wanted("live", "https://burrow.example", widget = true, notify = false))
        assertTrue(Live.wanted("live", "https://burrow.example", widget = false, notify = true))
        // Nothing to keep up: no widget, and notifications come by ntfy (or are off).
        assertFalse(Live.wanted("live", "https://burrow.example", widget = false, notify = false))
        assertFalse(Live.wanted("ask", "https://burrow.example", widget = true, notify = true))
        assertFalse(Live.wanted("live", null, widget = true, notify = true))
    }

    @Test
    fun eachEventsDataOnceItEndsSignsOfLifeLeftOut() {
        val got = mutableListOf<String>()
        val e = Live.Events { got += it }
        listOf("data: {\"alerts\":0}", "", ": still here", "", "data:{\"alerts\":1}", "data: \"more\"", "").forEach(e::line)
        assertEquals(listOf("{\"alerts\":0}", "{\"alerts\":1}\n\"more\""), got)
        // Not ended yet: not given.
        e.line("data: {\"alerts\":2}")
        assertEquals(2, got.size)
    }

    @Test
    fun waitsLongerAfterEachFailureUpToAMinute() {
        assertEquals(listOf(2, 5, 15, 30, 60, 60, 60), (0..6).map(Live::backoff))
    }

    /** Each sign of life wakes the phone: seldom, unless a proxy closes a connection quiet that long. */
    @Test
    fun aProxyThatClosesAQuietConnectionIsToldApart() {
        // nginx as it comes: a minute; another at 100 s.
        assertTrue(Live.cutWhileQuiet(60_300, Live.SELDOM))
        assertTrue(Live.cutWhileQuiet(100_000, Live.SELDOM))
        // Burrow restarted, or the Wi-Fi went, soon after something came.
        assertFalse(Live.cutWhileQuiet(3_000, Live.SELDOM))
        // Often already: nothing more to learn.
        assertFalse(Live.cutWhileQuiet(60_300, Live.OFTEN))
    }

    @Test
    fun aCheckIsNeedlessOnlyWhileConnectedAndHeardOf() {
        assertFalse(Live.holds(heard = 0, now = 5_000_000))
        assertTrue(Live.holds(heard = 5_000_000, now = 5_000_000 + 200_000))
        // Nothing for longer than a sign of life: perhaps gone, so asked.
        assertFalse(Live.holds(heard = 5_000_000, now = 5_000_000 + 270_000))
    }
}
