package io.github.r31l4nd.burrow

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Burrow's own push: what reaches the phone is shown, and a tap opens only a page of Burrow's. */
class PushTest {
    @Test
    fun onlyAMessageEncryptedForThisPhone() {
        val json = """{"title":"Disk full","body":"nas: / at 97%"}""".toByteArray()
        assertEquals("Disk full", Push.message(true, json)!!.getString("title"))
        assertNull("not encrypted for this phone", Push.message(false, json))
        assertNull("not JSON", Push.message(true, "plain text".toByteArray()))
    }

    @Test
    fun aNoticeSaysWhatBurrowSent() {
        val n = Push.notice(JSONObject("""{"topic":"alerts","page":"/logs?t=3:web","title":"Container down","body":"web exited","priority":5}"""))
        assertEquals("#/logs?t=3:web", n.page)
        assertEquals("alerts:/logs?t=3:web", n.tag)
        assertEquals("Container down", n.title)
        assertEquals("web exited", n.body)
        assertTrue(n.high)
        assertFalse(Push.notice(JSONObject("""{"priority":3}""")).high)
        assertTrue(Push.notice(JSONObject("""{"priority":4}""")).high)
        assertEquals("alerts", n.channel)
    }

    /** A terminal calling (3.0) comes on a channel of its own, opening that session. */
    @Test
    fun aSessionThatCallsHasItsOwnChannel() {
        val n = Push.notice(JSONObject("""{"topic":"sessions","page":"/term/abc_-1","title":"web: waiting for you","body":"Claude needs your permission","priority":4}"""))
        assertEquals("sessions", n.channel)
        assertEquals("#/term/abc_-1", n.page)
        assertEquals("sessions:/term/abc_-1", n.tag)
        assertTrue(n.high)
    }

    /** Taken away by the tag it was shown with: Burrow's word (topic and page), and a session's id. */
    @Test
    fun aNotificationIsTakenAwayByTheTagItHad() {
        val shown = Push.notice(JSONObject("""{"topic":"sessions","page":"/term/abc_-1","title":"web"}""")).tag
        assertEquals(shown, Push.tag(JSONObject("""{"topic":"sessions","page":"/term/abc_-1"}""")))
        assertEquals(shown, Push.sessionTag("abc_-1"))
    }

    /** A page that is not Burrow's own (another site, a scheme) opens Burrow's start instead. */
    @Test
    fun aTapOpensOnlyBurrowsOwnPages() {
        for (bad in listOf("https://evil.example/", "//evil.example/x", "javascript:alert(1)", "logs")) {
            assertEquals(bad, "#/", Push.notice(JSONObject().put("page", bad)).page)
        }
        val plain = Push.notice(JSONObject())
        assertEquals("#/", plain.page)
        assertEquals("Burrow", plain.title)
        assertEquals("", plain.body)
        assertEquals(":", plain.tag)
        assertFalse(plain.high)
    }

    @Test
    fun theEndpointCarriesTheKeys() {
        val e = JSONObject(Push.endpoint("https://ntfy.example/up123", "BPub", "auth1"))
        assertEquals("https://ntfy.example/up123", e.getString("url"))
        assertEquals("BPub", e.getString("p256dh"))
        assertEquals("auth1", e.getString("auth"))
    }
}
