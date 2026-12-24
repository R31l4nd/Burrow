package io.github.r31l4nd.burrow

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import org.json.JSONArray
import org.json.JSONObject
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Saved tunnels (3.2) as they run on this phone: a host's port (or one of a
 * machine it reaches) on the phone's 127.0.0.1, each on its own SSH
 * connection with the direct route's key, held in the background by
 * [TunnelService] while one is open. The key needs a fingerprint for each
 * login, so a tunnel that dropped is not started again by itself: it stays
 * listed as dropped, and starting it again asks once more. One nobody uses
 * ends by itself after half an hour (3.3): it holds a connection, and away
 * the app's WireGuard, on the battery.
 */
object Tunnels {
    class Running(val id: Long, val name: String, val hostName: String, val localPort: Int, val https: Boolean) {
        @Volatile var state = "starting"
        @Volatile var message: String? = null
        @Volatile var viaWireGuard = false
        @Volatile var forward: Forward? = null
        val key get() = "tunnel-$id"
    }

    private val running = ConcurrentHashMap<Long, Running>()
    val listeners = CopyOnWriteArrayList<() -> Unit>()

    private const val IDLE_MS = 30 * 60_000L

    /** How long without traffic before a tunnel ends by itself (tests shorten it). */
    @androidx.annotation.VisibleForTesting
    @Volatile
    var idleMs = IDLE_MS

    /** How long a tunnel last used at [last] still has; 0: its time is up. */
    fun idleLeft(last: Long, now: Long, limit: Long): Long = (last + limit - now).coerceAtLeast(0)

    /** One of [all] goes through the app's WireGuard: that stays up for it, also with the app out of sight. */
    fun overWireGuard(all: List<Running> = open()): Boolean = all.any { it.viaWireGuard && it.state == "up" }

    fun json(): JSONArray = BridgeProtocol.array(
        running.values.sortedBy { it.name }.map {
            BridgeProtocol.obj("id" to it.id, "state" to it.state, "message" to it.message, "viaWireGuard" to it.viaWireGuard, "localPort" to it.localPort)
        },
    )

    /** Open ones (and ones still starting): what the notification counts. */
    fun open(): List<Running> = running.values.filter { it.state == "up" || it.state == "starting" }.sortedBy { it.name }

    /** Ones that ended without being stopped: dropped, or nobody used them. */
    fun dropped(): List<Running> = running.values.filter { it.state == "failed" || it.state == "idle" }.sortedBy { it.name }

    fun get(id: Long): Running? = running[id]

    /** Where the phone's browser opens it. */
    fun url(r: Running): String = "${if (r.https) "https" else "http"}://127.0.0.1:${r.localPort}/"

    /** The host keys this phone trusts for [h]: Burrow's, and ones trusted here. */
    fun known(store: DirectStore, h: JSONObject): List<HostKeys.Known> {
        val a = h.optJSONArray("hostKeys") ?: JSONArray()
        val fromBurrow = (0 until a.length()).map { a.getJSONObject(it).let { k -> HostKeys.Known(k.getString("keyType"), k.getString("keyB64")) } }
        val here = store.trustedHere(h.getLong("id")).map { HostKeys.Known(SshWire.keyType(Base64.getDecoder().decode(it)), it) }
        return HostKeys.known(fromBurrow, here)
    }

    /**
     * Starts [t] (a saved tunnel from the direct route's cache) to [h]; blocks
     * (a background thread) until it is up or failed. [authorize] asks for the
     * fingerprint the key needs. Started again when it ran: the old one ends first.
     */
    fun start(app: BurrowApp, t: JSONObject, h: JSONObject, known: List<HostKeys.Known>, authorize: () -> Boolean): Running {
        val id = t.getLong("id")
        stop(app, id, quietly = true)
        val r = Running(id, t.getString("name"), h.getString("name"), t.getInt("localPort"), t.optBoolean("https"))
        running[id] = r
        changed(app)
        val target = t.optString("targetHost").ifEmpty { "127.0.0.1" } to t.getInt("targetPort")
        val wg = app.wireguard
        val address = h.getString("address")
        val carried = wg.configured && address.lowercase() in wg.hosts
        var viaWg = carried && !reachable(address, h.getInt("port")) && wg.startFor(r.key)
        val open = { through: Boolean ->
            DirectSsh.connect(
                r.key, address, h.getInt("port"), h.getString("username"), known, 80, 24, Charsets.UTF_8,
                sockets = if (through) wg.socketFactory() else null,
                authorize = authorize,
                onOutput = {},
                onClosed = {},
                forwardTo = target,
                forwardPort = r.localPort,
            )
        }
        var c = open(viaWg)
        if (DirectPath.tryTunnelAfter(c is DirectSsh.Connected.HostKey, viaWg, carried) && wg.startFor(r.key)) {
            viaWg = true
            c = open(true)
        }
        if (c !is DirectSsh.Connected.Forwarding) wg.done(r.key)
        // Stopped meanwhile (Stop in the notification): not brought back.
        if (running[id] !== r) {
            if (c is DirectSsh.Connected.Forwarding) c.forward.close()
            return r
        }
        when (c) {
            is DirectSsh.Connected.Forwarding -> {
                val f = c.forward
                f.keepAlive(DirectSsh.BEAT_SECONDS)
                if (viaWg) wg.use(r.key)
                r.forward = f
                r.viaWireGuard = viaWg
                r.state = "up"
                f.onEnd = {
                    wg.done(r.key)
                    if (running[id] === r && r.state == "up") {
                        r.state = "failed"
                        r.message = app.getString(R.string.tunnel_dropped)
                        changed(app)
                    }
                }
                watchIdle(app, r, f)
            }
            is DirectSsh.Connected.HostKey -> fail(r, app.getString(R.string.tunnel_host_key))
            is DirectSsh.Connected.Failed -> if (c.status == "cancelled") running.remove(id, r) else fail(r, portMessage(app, c.message, r.localPort))
            is DirectSsh.Connected.Ok -> fail(r, "not a forward")
        }
        changed(app)
        return r
    }

    /** Looks again when [r] could have been without traffic long enough, and ends it then, said in a notification. */
    private fun watchIdle(app: BurrowApp, r: Running, f: Forward) {
        val left = idleLeft(f.lastTraffic, SystemClock.elapsedRealtime(), idleMs)
        if (left > 0) {
            Handler(Looper.getMainLooper()).postDelayed({ if (running[r.id] === r && r.state == "up") watchIdle(app, r, f) }, left)
            return
        }
        f.onEnd = null
        r.state = "idle"
        r.message = app.getString(R.string.tunnel_idle)
        f.close()
        app.wireguard.done(r.key)
        changed(app)
    }

    private fun fail(r: Running, message: String) {
        r.state = "failed"
        r.message = message
    }

    /** The phone's port in use (another app, another tunnel): said so, not Java's words. */
    private fun portMessage(app: Context, message: String, port: Int): String =
        if (message.contains("EADDRINUSE", ignoreCase = true) || message.contains("Address already in use", ignoreCase = true)) app.getString(R.string.tunnel_port_used, port) else message

    /**
     * Starts saved tunnel [id] from the direct route's cache (also when Burrow is out of reach),
     * after the fingerprint the key needs, asked over [activity]. Blocks: call it off the main thread.
     */
    fun startSaved(app: BurrowApp, activity: FragmentActivity, id: Long): Running {
        val store = DirectStore(app)
        val cache = store.cache() ?: throw IllegalStateException("no cache")
        val t = cache.optJSONArray("tunnels")?.let { a -> (0 until a.length()).map { a.getJSONObject(it) } }?.firstOrNull { it.getLong("id") == id }
            ?: throw IllegalArgumentException("unknown tunnel")
        val hosts = cache.getJSONArray("hosts")
        val h = (0 until hosts.length()).map { hosts.getJSONObject(it) }.firstOrNull { it.getLong("id") == t.getLong("hostId") }
            ?: throw IllegalArgumentException("unknown host")
        return start(app, t, h, known(store, h)) { confirm(activity, h.getString("name")) }
    }

    /** Blocks the calling (background) thread until the fingerprint was given, or not (two minutes: no). */
    private fun confirm(activity: FragmentActivity, hostName: String): Boolean {
        val latch = CountDownLatch(1)
        var ok = false
        Handler(Looper.getMainLooper()).post {
            if (activity.isFinishing || activity.isDestroyed) return@post latch.countDown()
            Biometrics.confirm(activity, activity.getString(R.string.direct_confirm_title, hostName), activity.getString(R.string.direct_confirm_subtitle)) {
                ok = it
                latch.countDown()
            }
        }
        return latch.await(120, TimeUnit.SECONDS) && ok
    }

    fun stop(app: BurrowApp, id: Long, quietly: Boolean = false) {
        val r = running.remove(id) ?: return
        r.forward?.let { it.onEnd = null; it.close() }
        app.wireguard.done(r.key)
        if (!quietly) changed(app)
    }

    fun stopAll(app: BurrowApp) {
        running.keys.toList().forEach { stop(app, it, quietly = true) }
        changed(app)
    }

    private fun changed(app: Context) {
        TunnelService.update(app)
        listeners.forEach { runCatching { it() } }
    }

    private fun reachable(host: String, port: Int): Boolean = runCatching {
        java.net.Socket().use { it.connect(java.net.InetSocketAddress(host, port), 2000) }
        true
    }.getOrDefault(false)
}

/** Holds the app while a saved tunnel is open, with a notification that says which and can stop them all. */
class TunnelService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val app = application as BurrowApp
        if (intent?.action == ACTION_STOP) Tunnels.stopAll(app)
        // Started with startForegroundService: in the foreground first, always; then gone when nothing is open.
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(this), type)
        synchronized(TunnelService) { pending = false }
        if (Tunnels.open().isEmpty()) {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            stopSelf()
        }
        return START_NOT_STICKY
    }

    companion object {
        private const val CHANNEL = "tunnels"
        private const val NOTIFICATION_ID = 7
        private const val DROPPED_ID = 8
        const val ACTION_STOP = "io.github.r31l4nd.burrow.TUNNELS_STOP"
        private var pending = false
        private var foreground = false

        private fun channel(context: Context) {
            val nm = context.getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(NotificationChannel(CHANNEL, context.getString(R.string.tunnel_channel), NotificationManager.IMPORTANCE_LOW))
        }

        private fun openApp(context: Context) =
            PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)

        fun notification(context: Context): Notification {
            channel(context)
            val open = Tunnels.open()
            val stop = PendingIntent.getService(context, 1, Intent(context, TunnelService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
            return NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_burrow)
                .setContentTitle(context.resources.getQuantityString(R.plurals.tunnel_open, open.size, open.size))
                .setContentText(open.joinToString(", ") { "${it.name} (127.0.0.1:${it.localPort})" })
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(openApp(context))
                .addAction(0, context.getString(R.string.tunnel_stop_all), stop)
                .build()
        }

        /** In the foreground while one is open; a dropped one said in a notification of its own. */
        fun update(context: Context) {
            val app = context.applicationContext
            val nm = app.getSystemService(NotificationManager::class.java)
            val wanted = Tunnels.open().isNotEmpty()
            synchronized(TunnelService) {
                if (wanted && !foreground) {
                    runCatching { ContextCompat.startForegroundService(app, Intent(app, TunnelService::class.java)) }.onSuccess { pending = true; foreground = true }
                } else if (wanted) {
                    runCatching { nm.notify(NOTIFICATION_ID, notification(app)) }
                } else if (foreground) {
                    foreground = false
                    if (!pending) app.stopService(Intent(app, TunnelService::class.java))
                }
            }
            val dropped = Tunnels.dropped()
            if (dropped.isEmpty()) nm.cancel(DROPPED_ID)
            else runCatching {
                channel(app)
                nm.notify(
                    DROPPED_ID,
                    NotificationCompat.Builder(app, CHANNEL)
                        .setSmallIcon(R.drawable.ic_stat_burrow)
                        .setContentTitle(app.resources.getQuantityString(R.plurals.tunnel_dropped_title, dropped.size, dropped.size))
                        .setContentText(dropped.joinToString(", ") { "${it.name}: ${it.message ?: ""}" })
                        .setContentIntent(openApp(app))
                        .setAutoCancel(true)
                        .build(),
                )
            }
        }
    }
}
