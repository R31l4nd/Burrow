package io.github.r31l4nd.burrow

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Burrow asked now and then instead of push (3.0): each session waiting told once, alerts when there are more. */
class ChecksTest {
    private fun answer(alerts: Int, vararg calls: Pair<String, String>) = JSONObject(
        """{"alerts":$alerts,"calls":[${calls.joinToString(",") { """{"id":"${it.first}","name":"web","at":"${it.second}","text":null}""" }}]}""",
    )

    @Test
    fun eachSessionWaitingIsToldOnceAndAgainWhenItCallsAgain() {
        val first = Checks.decide(answer(0, "a" to "t1"), null)
        assertEquals(listOf("a"), first.calls.map { it.getString("id") })
        // The same call at the next check: not again.
        val second = Checks.decide(answer(0, "a" to "t1", "b" to "t2"), first.told)
        assertEquals(listOf("b"), second.calls.map { it.getString("id") })
        // Answered, then calling again later: told again.
        val third = Checks.decide(answer(0, "a" to "t3"), second.told)
        assertEquals(listOf("a"), third.calls.map { it.getString("id") })
    }

    /** Looked at on another device: its notification goes from the phone too (3.3.0). */
    @Test
    fun aSessionThatNoLongerWaitsLosesItsNotification() {
        val first = Checks.decide(answer(0, "a" to "t1", "b" to "t2"), null)
        assertEquals(emptyList<String>(), first.gone)
        val second = Checks.decide(answer(0, "b" to "t2"), first.told)
        assertEquals(listOf("a"), second.gone)
        // Once; and the same session calling anew keeps the one it has.
        assertEquals(emptyList<String>(), Checks.decide(answer(0, "b" to "t9"), second.told).gone)
        // Five named: a sixth can wait unnamed. An older Burrow names none at all.
        val five = arrayOf("c" to "t", "d" to "t", "e" to "t", "f" to "t", "g" to "t")
        assertEquals(emptyList<String>(), Checks.decide(answer(0, *five), first.told).gone)
        assertEquals(emptyList<String>(), Checks.decide(JSONObject("""{"alerts":0}"""), first.told).gone)
    }

    @Test
    fun alertsAreToldWhenThereAreMoreThanLastTimeNotAtTheFirstCheck() {
        val first = Checks.decide(answer(3), null)
        assertNull(first.alerts)
        val more = Checks.decide(answer(5), first.told)
        assertEquals(5, more.alerts)
        val read = Checks.decide(answer(0), more.told)
        assertNull(read.alerts)
        assertEquals(1, Checks.decide(answer(1), read.told).alerts)
    }

    @Test
    fun anAnswerOfAnOlderBurrowWithoutCallsTellsNoSession() {
        assertEquals(0, Checks.decide(JSONObject("""{"alerts":0}"""), null).calls.size)
    }
}
