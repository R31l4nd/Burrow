package io.github.r31l4nd.burrow

import net.schmizz.sshj.DefaultConfig
import net.schmizz.sshj.SSHClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.Socket
import kotlin.concurrent.thread

/** What a tunnel held in the background costs, and that it is really gone when it ended (2026-12-24). */
class TunnelBatteryTest {
    @Test
    fun aKeepaliveSetAfterConnectingIsSentToo() {
        val client = SSHClient(DefaultConfig())
        val beat = client.connection.keepAlive
        DirectSsh.beat(client, 0)
        assertFalse(beat.isAlive)
        DirectSsh.beat(client, DirectSsh.BEAT_SECONDS)
        try {
            assertTrue("the thread that sends them runs", beat.isAlive)
            assertEquals(300, beat.keepAliveInterval)
            // Changed again: the same thread goes on.
            DirectSsh.beat(client, 0)
            assertTrue(beat.isAlive)
        } finally {
            beat.interrupt()
        }
    }

    @Test
    fun aTunnelKnowsWhenItWasLastUsedBothWays() {
        var now = 1000L
        CountedServer { now }.use { server ->
            server.bind(java.net.InetSocketAddress("127.0.0.1", 0))
            assertEquals(1000L, server.last)
            var mine: Socket? = null
            val t = thread { mine = server.accept() }
            Socket("127.0.0.1", server.localPort).use { browser ->
                now = 2000
                t.join(5000)
                assertTrue(server.last >= 1000)
                val s = mine!!
                now = 3000
                browser.getOutputStream().write("GET /".toByteArray())
                val buf = ByteArray(16)
                assertEquals("GET /", String(buf, 0, s.getInputStream().read(buf)))
                assertEquals(3000L, server.last)
                now = 4000
                s.getOutputStream().write("200 OK".toByteArray())
                assertEquals("200 OK", String(buf, 0, browser.getInputStream().read(buf)))
                assertEquals(4000L, server.last)
                // Nothing more: time goes by without it.
                now = 9000
                assertEquals(4000L, server.last)
            }
        }
    }

    @Test
    fun endsAfterItsTimeWithoutTraffic() {
        assertEquals(1800L, Tunnels.idleLeft(last = 5000, now = 5000, limit = 1800))
        assertEquals(300L, Tunnels.idleLeft(last = 5000, now = 6500, limit = 1800))
        assertEquals(0L, Tunnels.idleLeft(last = 5000, now = 6800, limit = 1800))
        assertEquals(0L, Tunnels.idleLeft(last = 5000, now = 99_000, limit = 1800))
    }

    /** Away, the page is in the browser and the app out of sight: its WireGuard went down after a minute. */
    @Test
    fun wireGuardStaysUpForATunnelThroughIt() {
        fun r(wg: Boolean, s: String) = Tunnels.Running(1, "router", "nas", 8080, false).apply { viaWireGuard = wg; state = s }
        assertTrue(Tunnels.overWireGuard(listOf(r(false, "up"), r(true, "up"))))
        assertFalse(Tunnels.overWireGuard(listOf(r(false, "up"))))
        assertFalse(Tunnels.overWireGuard(listOf(r(true, "idle"), r(true, "failed"))))
        assertFalse(Tunnels.overWireGuard(emptyList()))
    }
}
