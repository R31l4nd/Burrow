package io.github.r31l4nd.burrow

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import android.webkit.CookieManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import org.json.JSONObject

/**
 * Staying connected at home (3.1), for a phone without ntfy or with a widget: while Burrow answers
 * this phone directly (at home), the app holds one connection open to it (/api/widget/live) and
 * gets the widget's numbers, the sessions waiting and new alerts within seconds. Away from home it
 * holds none: then the checks of Checks.kt go on as set (through the tunnel, or not at all).
 * Android wants a notification for as long as it runs: a quiet one that says which of the two it is.
 * Prior art: the Home Assistant app's "persistent connection" only on the home network, and ntfy's
 * "instant delivery", both a foreground service with a notification.
 */
object Live {
    /** Whether the service is to run: chosen, signed in to a Burrow, and something to keep up (a widget, notifications by checking). */
    fun wanted(home: String, origin: String?, widget: Boolean, notify: Boolean): Boolean = home == "live" && origin != null && (widget || notify)

    fun wanted(context: Context): Boolean {
        val prefs = Prefs(context)
        return wanted(prefs.checkHome, prefs.origin, Widget.placed(context), Checks.on(prefs))
    }

    /** Started or stopped as the settings now say (the app in front, a setting changed, the phone started). */
    fun sync(context: Context) {
        val intent = Intent(context, LiveService::class.java)
        if (!wanted(context)) {
            context.stopService(intent)
            return
        }
        // From the background Android may refuse (Android 12 and later): it starts at the next chance then.
        runCatching { context.startForegroundService(intent) }
    }

    /**
     * Server-sent events, line by line: a "data:" line is the event's data (one per event here), an
     * empty line ends the event, a line starting with ":" is only a sign of life.
     */
    class Events(private val onData: (String) -> Unit) {
        private val data = StringBuilder()

        fun line(l: String) {
            when {
                l.isEmpty() -> {
                    if (data.isNotEmpty()) onData(data.toString())
                    data.setLength(0)
                }
                l.startsWith(":") -> Unit
                l.startsWith("data:") -> {
                    if (data.isNotEmpty()) data.append('\n')
                    data.append(l.removePrefix("data:").removePrefix(" "))
                }
            }
        }
    }

    /** Waits after a connection ended, in seconds: soon at first, then less often (a Burrow restarting). */
    fun backoff(failures: Int): Int = listOf(2, 5, 15, 30, 60).getOrElse(failures) { 60 }

    /**
     * Seconds between Burrow's signs of life. Each one wakes the phone, all day and night: every 45 s
     * was some two thousand a day (2026-12-24). Few proxies keep a connection quiet for minutes
     * though (nginx itself: 60 s; SWAG: 240 s), so seldom first, and often where that is cut.
     */
    const val SELDOM = 200
    const val OFTEN = 45

    /**
     * A connection that ended by itself while Burrow still answers: quiet for close to a minute or
     * more, a proxy closed it for that. Shorter, it is something else (Burrow restarting, the Wi-Fi).
     */
    fun cutWhileQuiet(quietMs: Long, beat: Int): Boolean = beat == SELDOM && quietMs in 50_000L..(SELDOM * 1000L)

    /** When something last came over the connection held now (SystemClock.elapsedRealtime); 0: none held. */
    @Volatile
    var heard = 0L

    /** Connected and heard of within one sign of life and a bit: what a check would ask is known already. */
    fun holds(heard: Long, now: Long): Boolean = heard > 0 && now - heard < (SELDOM + 60) * 1000L

    /** The notification's line for each state. */
    enum class State { CONNECTING, HOME, AWAY }
}

/** The service of Live: a thread that connects while at home, and the notification that says what it does. */
class LiveService : Service() {
    @Volatile
    private var running = false
    // What the notification says now: shown again as it is when the service is started again (a setting changed).
    @Volatile
    private var state = Live.State.CONNECTING
    private var thread: Thread? = null
    private val lock = Object()
    private var callback: ConnectivityManager.NetworkCallback? = null
    // The connection held now: closed when the service stops (a read waits up to two minutes otherwise).
    @Volatile
    private var conn: java.net.HttpURLConnection? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Started with startForegroundService: in the foreground first, always (stopped before that,
        // Android ends the whole app); then gone again if no longer wanted.
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(state), type)
        if (!Live.wanted(this)) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (!running) start()
        return START_STICKY
    }

    private fun start() {
        running = true
        // Another network (home Wi-Fi, mobile data): looked at again at once, not after the wait.
        val cm = getSystemService(ConnectivityManager::class.java)
        callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = wake()
            override fun onLost(network: Network) = wake()
        }.also { cb -> runCatching { cm.registerDefaultNetworkCallback(cb) } }
        thread = Thread({ loop() }, "burrow-live").also { it.start() }
    }

    private fun wake() = synchronized(lock) { lock.notifyAll() }

    private fun pause(seconds: Int) = synchronized(lock) { if (running) lock.wait(seconds * 1000L) }

    private fun loop() {
        var failures = 0
        var cuts = 0
        val show = { s: Live.State ->
            if (s != state) {
                state = s
                getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification(s))
            }
        }
        while (running) {
            val prefs = Prefs(this)
            val origin = prefs.origin ?: break
            if (!WireGuard.reachable(origin)) {
                // Away (or Burrow down): nothing held open; looked at again on another network, or in a while.
                show(Live.State.AWAY)
                failures = 0
                cuts = 0
                pause(15 * 60)
                continue
            }
            val beat = if (prefs.liveOften == origin) Live.OFTEN else Live.SELDOM
            val connected = listen(origin, beat) { show(Live.State.HOME) }
            val quiet = if (Live.heard > 0) SystemClock.elapsedRealtime() - Live.heard else 0
            Live.heard = 0
            if (!running) break
            // Twice in a row, and Burrow there at once: its proxy does not wait that long.
            cuts = if (connected && Live.cutWhileQuiet(quiet, beat) && WireGuard.reachable(origin)) cuts + 1 else 0
            if (cuts >= 2) prefs.liveOften = origin
            if (connected) failures = 0 else failures++
            show(Live.State.CONNECTING)
            pause(Live.backoff(failures))
        }
        // Signed out of this Burrow: nothing to keep up.
        if (running) stopSelf()
    }

    /** One connection, until it ends: true when it got as far as an answer. */
    private fun listen(origin: String, beat: Int, onOpen: () -> Unit): Boolean {
        val prefs = Prefs(this)
        val cookie = runCatching { CookieManager.getInstance().getCookie(origin) }.getOrNull()
        val withCookie = !prefs.widgetSignIn && cookie != null
        val path = if (withCookie) "/api/widget/live" else "/api/widget/device/live"
        val header = if (withCookie) null else prefs.deviceId?.let { id -> runCatching { WidgetKey.header(origin, id, System.currentTimeMillis()) }.getOrNull() } ?: return false
        var answered = false
        runCatching {
            // An older Burrow does not know "beat" and says it is there every 45 s.
            val c = Hops.open("$origin$path?beat=$beat", null) { c, _ ->
                c.connectTimeout = 10_000
                // Nothing for longer than that and a bit: the connection is gone.
                c.readTimeout = (beat + 60) * 1000
                c.setRequestProperty("Accept", "text/event-stream")
                if (withCookie) c.setRequestProperty("Cookie", cookie) else c.setRequestProperty("X-Burrow-Widget", header)
            }
            conn = c
            try {
                when (c.responseCode) {
                    200 -> {
                        answered = true
                        Live.heard = SystemClock.elapsedRealtime()
                        onOpen()
                        val events = Live.Events { data -> runCatching { Widget.took(this, JSONObject(data)) } }
                        c.inputStream.bufferedReader().use { r ->
                            while (running) {
                                val l = r.readLine() ?: break
                                Live.heard = SystemClock.elapsedRealtime()
                                events.line(l)
                            }
                        }
                    }
                    // Its sign-in ran out (seven days unused): the widget's own key next time.
                    401 -> prefs.widgetSignIn = true
                }
            } finally {
                conn = null
                c.disconnect()
            }
        }
        return answered
    }

    private fun notification(state: Live.State): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.live_channel), NotificationManager.IMPORTANCE_MIN))
        val open = Intent(Intent.ACTION_VIEW, Uri.parse("burrow://open?to=" + Uri.encode("/settings"))).setPackage(packageName)
        val tap = PendingIntent.getActivity(this, NOTIFICATION_ID, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val text = when (state) {
            Live.State.HOME -> getString(R.string.live_home)
            Live.State.CONNECTING -> getString(R.string.live_connecting)
            Live.State.AWAY -> getString(
                when (Prefs(this).widgetAway) {
                    "tunnel" -> R.string.live_away_tunnel
                    "push" -> R.string.live_away_push
                    else -> R.string.live_away_last
                },
            )
        }
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_burrow)
            .setContentTitle(getString(R.string.live_title))
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setContentIntent(tap)
            .build()
    }

    override fun onDestroy() {
        running = false
        wake()
        callback?.let { cb -> runCatching { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(cb) } }
        callback = null
        conn?.let { c -> Thread { runCatching { c.disconnect() } }.start() }
        thread?.interrupt()
        Live.heard = 0
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL = "live"
        private const val NOTIFICATION_ID = 4
    }
}

/** The phone started, or the app was updated: the connection at home as before. */
class LiveStart : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            Live.sync(context)
            Checks.schedule(context)
        }
    }
}
