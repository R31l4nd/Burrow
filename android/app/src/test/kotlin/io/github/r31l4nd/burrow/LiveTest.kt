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
}
