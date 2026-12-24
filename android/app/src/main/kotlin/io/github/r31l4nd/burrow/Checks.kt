package io.github.r31l4nd.burrow

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject

/**
 * Burrow asked now and then instead of push (3.0), for a phone without a UnifiedPush app (ntfy): the
 * sessions waiting for this person and new alerts become notifications, and the widget gets its
 * numbers from the same answer. At home straight, away through the tunnel for a moment. Android runs
 * it at the chosen interval at best (15 minutes at the least), later while the phone sleeps.
 */
object Checks {
    private const val JOB = 3001

    /** The intervals offered, in minutes. */
    val EVERY = listOf(15, 30, 60, 180)

    /** Notifications by checking: on, signed in to a Burrow, and its push not on this phone (else each came twice). */
    fun on(prefs: Prefs): Boolean = prefs.checkNotify && prefs.pushEndpoint == null && prefs.origin != null

    /**
     * The job at the chosen interval, or none: no widget placed and no notifications by checking. One
     * interval for both: each answer carries the widget's numbers and what to notify.
     */
    fun schedule(context: Context) {
        Live.sync(context)
        val prefs = Prefs(context)
        val js = context.getSystemService(JobScheduler::class.java) ?: return
        if (!Widget.placed(context) && !on(prefs)) {
            js.cancel(JOB)
            return
        }
        val every = prefs.checkEvery.coerceAtLeast(15) * 60_000L
        // The same already: left alone, its timer not started over.
        if (js.getPendingJob(JOB)?.intervalMillis == every) return
        js.schedule(
            JobInfo.Builder(JOB, ComponentName(context, CheckJob::class.java))
                .setPeriodic(every)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true)
                .build(),
        )
    }

    /** The most sessions Burrow names in an answer (WIDGET_CALLS there): with that many, one not named can still wait. */
    private const val MOST_CALLS = 5

    /**
     * What to tell from an answer of Burrow's: sessions waiting not told yet, the ones told that no
     * longer wait (seen elsewhere: their notification goes), and the unread alerts when more than last time.
     */
    class Decision(val calls: List<JSONObject>, val gone: List<String>, val alerts: Int?, val told: String)

    fun decide(o: JSONObject, told: String?): Decision {
        val before = runCatching { JSONObject(told ?: "{}") }.getOrDefault(JSONObject())
        val seen = before.optJSONArray("calls")?.let { a -> (0 until a.length()).map { a.getString(it) }.toSet() } ?: emptySet()
        val keys = JSONArray()
        val fresh = mutableListOf<JSONObject>()
        val calls = o.optJSONArray("calls") ?: JSONArray()
        for (i in 0 until calls.length()) {
            val c = calls.getJSONObject(i)
            val key = c.optString("id") + " " + c.optString("at")
            keys.put(key)
            if (key !in seen) fresh += c
        }
        val waiting = (0 until calls.length()).map { calls.getJSONObject(it).optString("id") }.toSet()
        val gone = if (!o.has("calls") || calls.length() >= MOST_CALLS) emptyList() else seen.map { it.substringBefore(' ') }.filter { it !in waiting }.distinct()
        val alerts = o.optInt("alerts", 0)
        // The first answer counts them, it tells nothing: they were there before the checks began.
        val last = before.optInt("alerts", -1)
        return Decision(fresh, gone, alerts.takeIf { last in 0 until it }, JSONObject().put("calls", keys).put("alerts", alerts).toString())
    }

    /** An answer of Burrow's (checks on only): its notifications shown, what was told kept. One at a time: the live connection and a check can answer together. */
    @Synchronized
    fun answered(context: Context, o: JSONObject) {
        val prefs = Prefs(context)
        if (!on(prefs)) return
        val d = decide(o, prefs.checkTold)
        for (id in d.gone) Push.close(context, Push.sessionTag(id))
        for (c in d.calls) {
            val text = if (c.isNull("text")) null else c.optString("text").ifEmpty { null }
            Push.show(
                context,
                JSONObject()
                    .put("topic", "sessions")
                    .put("page", "/term/" + c.optString("id"))
                    .put("priority", 4)
                    .put("title", context.getString(R.string.call_title, c.optString("name")))
                    .put("body", if (text != null) context.getString(R.string.call_says, text) else context.getString(R.string.call_bell)),
            )
        }
        d.alerts?.let { n ->
            Push.show(
                context,
                JSONObject()
                    .put("topic", "alerts")
                    .put("page", "/alerts")
                    .put("priority", 4)
                    .put("title", context.resources.getQuantityString(R.plurals.alerts_new, n, n))
                    .put("body", context.getString(R.string.alerts_new_body)),
            )
        }
        prefs.checkTold = d.told
    }
}

/** The check itself, on Android's schedule (Checks.schedule). */
class CheckJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        Thread {
            try {
                val prefs = Prefs(this)
                // Away: as set for the widget, for the notifications too (one setting for both, 3.1).
                // Connected at home (Live.kt): all of it came over that connection already.
                if (!Live.holds(Live.heard, SystemClock.elapsedRealtime())) Widget.refresh(this, tunnelAway = prefs.widgetAway == "tunnel")
                // Still running when it should (Android stopped it, or could not start it from the background).
                Live.sync(this)
            } finally {
                jobFinished(params, false)
            }
        }.start()
        return true
    }

    // Stopped by Android (the network went): tried again later.
    override fun onStopJob(params: JobParameters): Boolean = true
}
