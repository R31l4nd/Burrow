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
