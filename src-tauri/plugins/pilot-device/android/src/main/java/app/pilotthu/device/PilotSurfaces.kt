package app.pilotthu.device

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.widget.RemoteViews
import org.json.JSONArray
import org.json.JSONObject
import java.text.DateFormat
import java.util.Date
import java.util.TimeZone

internal object PilotSurfaces {
    private const val BADGE = "pilot_urgent_deadlines"
    private const val CAPSULE = "pilot_live_capsule"
    private const val TEST = "pilot_test_notifications"
    private const val BADGE_ID = 1701
    private const val CAPSULE_ID = 1702
    private const val MINUTE = 60_000L
    private const val HOUR = 60 * MINUTE
    private const val DAY = 24 * HOUR
    private const val TARGET = "app.pilotthu.device.target"
    private const val REQUEST_PROMOTED_ONGOING = "android.requestPromotedOngoing"

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("pilot_home_surfaces", Context.MODE_PRIVATE)
    private fun snapshot(ctx: Context) = runCatching { JSONObject(prefs(ctx).getString("snapshot", "{}") ?: "{}") }
        .getOrElse { JSONObject() }
    private fun members(array: JSONArray?): List<JSONObject> = if (array == null) emptyList()
        else (0 until array.length()).mapNotNull { array.optJSONObject(it) }
    private fun due(data: JSONObject, now: Long) =
        members(data.optJSONArray("deadlines")).filter { it.optLong("at") > now }.sortedBy { it.optLong("at") }
    private fun manager(ctx: Context) = ctx.getSystemService(NotificationManager::class.java)

    fun notificationsAllowed(ctx: Context) =
        (Build.VERSION.SDK_INT < 33 || ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
            manager(ctx).areNotificationsEnabled()

    private fun channel(ctx: Context, id: String, name: Int, importance: Int, badge: Boolean) {
        val service = manager(ctx)
        if (service.getNotificationChannel(id) == null) service.createNotificationChannel(
            NotificationChannel(id, ctx.getString(name), importance).apply {
                setShowBadge(badge)
                if (id != TEST) { setSound(null, null); enableVibration(false) }
            }
        )
    }

    private fun launch(ctx: Context, target: String, code: Int): PendingIntent? {
        val intent = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: return null
        intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        intent.putExtra(TARGET, target)
        return PendingIntent.getActivity(ctx, code, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    fun rememberTarget(ctx: Context, intent: Intent?) {
        val target = intent?.getStringExtra(TARGET) ?: return
        if (target in setOf("card", "ddl", "ifgo", "messages", "timetable")) {
            prefs(ctx).edit().putString("openTarget", target).apply()
        }
        intent.removeExtra(TARGET)
    }

    fun takeTarget(ctx: Context): String? = prefs(ctx).getString("openTarget", null)?.also {
        prefs(ctx).edit().remove("openTarget").apply()
    }

    private fun builder(ctx: Context, id: String, title: String, text: String, target: String, code: Int): Notification.Builder =
        Notification.Builder(ctx, id)
            .setSmallIcon(R.drawable.pilot_notify)
            .setContentTitle(title)
            .setContentText(text)
            .setOnlyAlertOnce(true)
            .setLocalOnly(true)
            .setContentIntent(launch(ctx, target, code))
            .setVisibility(Notification.VISIBILITY_PRIVATE)

    fun testNotification(ctx: Context): Boolean {
        if (!notificationsAllowed(ctx)) return false
        channel(ctx, TEST, R.string.pilot_test_channel, NotificationManager.IMPORTANCE_DEFAULT, false)
        return runCatching {
            if (manager(ctx).getNotificationChannel(TEST).importance == NotificationManager.IMPORTANCE_NONE) return false
            manager(ctx).notify(1703, builder(ctx, TEST, "PilotTHU", ctx.getString(R.string.pilot_test_body), "messages", 1703)
                .setAutoCancel(true).build())
            true
        }.getOrDefault(false)
    }

    @Synchronized fun sync(ctx: Context, data: JSONObject) {
        val settings = prefs(ctx)
        val raw = data.toString()
        if (settings.getString("snapshot", "") != raw) settings.edit().putString("snapshot", raw).apply()
        refresh(ctx)
    }

    @Synchronized fun refresh(ctx: Context) {
        val data = snapshot(ctx)
        val now = System.currentTimeMillis()
        val deadlines = due(data, now)
        val events = members(data.optJSONArray("events")).filter { it.optLong("end") > now }.sortedBy { it.optLong("start") }
        val count = deadlines.count { it.optLong("at") <= now + 2 * DAY }
        val nm = manager(ctx)
        val notifications = data.optBoolean("active") && notificationsAllowed(ctx)
        if (notifications && count > 0) {
            channel(ctx, BADGE, R.string.pilot_ddl, NotificationManager.IMPORTANCE_LOW, true)
            val n = builder(ctx, BADGE, ctx.resources.getQuantityString(R.plurals.pilot_due_count, count, count),
                ctx.getString(R.string.pilot_due_body), "messages", BADGE_ID)
                .setNumber(count).setShowWhen(false).setTimeoutAfter(2 * DAY).build()
            post(nm, BADGE_ID, n)
        } else nm.cancel(BADGE_ID)

        val boundaries = deadlines.flatMap { listOf(it.optLong("at") - 2 * DAY, it.optLong("at")) }.toMutableList()
        if (notifications && data.optBoolean("capsule")) {
            val inProgress = events.firstOrNull { it.optLong("start") <= now }
            val upcoming = events.firstOrNull { it.optLong("start") in (now + 1)..(now + HOUR) }
            val urgent = deadlines.firstOrNull { it.optLong("at") <= now + DAY }
            val item = inProgress ?: upcoming ?: urgent
            if (item != null) {
                postCapsule(ctx, item, now, inProgress != null, inProgress != null || upcoming != null)
                boundaries += now + 5 * MINUTE
            } else nm.cancel(CAPSULE_ID)
            boundaries += events.flatMap { listOf(it.optLong("start") - HOUR, it.optLong("start"), it.optLong("end")) }
            boundaries += deadlines.map { it.optLong("at") - DAY }
        } else nm.cancel(CAPSULE_ID)
        schedule(ctx, boundaries.filter { it > now }.minOrNull())
        refreshWidgets(ctx)
    }

    private fun postCapsule(ctx: Context, item: JSONObject, now: Long, running: Boolean, event: Boolean) {
        channel(ctx, CAPSULE, R.string.pilot_live, NotificationManager.IMPORTANCE_DEFAULT, false)
        val at = when {
            running -> item.optLong("end")
            event -> item.optLong("start")
            else -> item.optLong("at")
        }
        val begin = when {
            running -> item.optLong("start")
            event -> at - HOUR
            else -> at - DAY
        }
        val remaining = ((at - now + MINUTE - 1) / MINUTE).coerceAtLeast(1)
        val progress = (100 * (now - begin) / (at - begin).coerceAtLeast(1)).coerceIn(0, 100).toInt()
        val shortText = if (remaining < 60) "${remaining}m" else "${(remaining + 59) / 60}h"
        val label = ctx.getString(when {
            running -> R.string.pilot_in_progress
            event -> R.string.pilot_upcoming
            else -> R.string.pilot_due_soon
        })
        val detail = listOf(label, item.optString("detail")).filter { it.isNotBlank() }.joinToString(" · ")
        val n = builder(ctx, CAPSULE, item.optString("title"), detail, if (event) "timetable" else "ddl", CAPSULE_ID)
            .setOngoing(true).setWhen(at).setShowWhen(true).setUsesChronometer(true).setChronometerCountDown(true)
        if (Build.VERSION.SDK_INT >= 36) {
            n.addExtras(Bundle().apply { putBoolean(REQUEST_PROMOTED_ONGOING, true) })
                .setShortCriticalText(shortText)
                .setStyle(Notification.ProgressStyle()
                    .setProgressSegments(listOf(Notification.ProgressStyle.Segment(100).setColor(0xFF536F9F.toInt())))
                    .setProgress(progress).setStyledByProgress(true))
        } else n.setProgress(100, progress, false)
        // Keep the countdown visible until the time boundary. The alarm replaces it or removes it.
        n.setTimeoutAfter((at - now).coerceAtLeast(MINUTE) + MINUTE)
        post(manager(ctx), CAPSULE_ID, n.build())
    }

    private fun post(manager: NotificationManager, id: Int, notification: Notification) {
        try {
            manager.notify(id, notification)
        } catch (_: SecurityException) {
            // The user may revoke notification access while we are replacing a card.
        }
    }

    private fun schedule(ctx: Context, at: Long?) {
        val alarms = ctx.getSystemService(AlarmManager::class.java)
        val intent = Intent(ctx, PilotSurfaceReceiver::class.java).setAction("app.pilotthu.device.REFRESH")
        val pi = PendingIntent.getBroadcast(ctx, 1704, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        if (at == null) alarms.cancel(pi) else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at + 1000L, pi)
    }

    fun refreshWidgets(ctx: Context) {
        val widgets = AppWidgetManager.getInstance(ctx)
        mapOf(CampusCardWidget::class.java to "card", DeadlineWidget::class.java to "ddl", IfgoWidget::class.java to "ifgo")
            .forEach { (type, kind) -> widgets.getAppWidgetIds(ComponentName(ctx, type)).forEach { render(ctx, widgets, it, kind) } }
    }

    fun render(ctx: Context, widgets: AppWidgetManager, id: Int, kind: String) {
        val data = snapshot(ctx)
        val demo = data.optBoolean("demo")
        val active = data.optBoolean("active") || demo
        val next = due(data, System.currentTimeMillis()).firstOrNull()
        val dateFormat = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).apply {
            timeZone = TimeZone.getTimeZone("Asia/Shanghai")
        }
        val title = when (kind) { "card" -> R.string.pilot_card; "ddl" -> R.string.pilot_ddl; else -> R.string.pilot_ifgo }
        val main = if (!active) ctx.getString(R.string.pilot_widget_open) else when (kind) {
            "card" -> data.optString("balance").ifBlank { ctx.getString(R.string.pilot_connect_card) }
            "ddl" -> next?.optString("title") ?: ctx.getString(R.string.pilot_no_due)
            else -> data.optString("suggestion").ifBlank { "IFGO" }
        }
        val subtitle = if (!active) "" else when (kind) {
            "card" -> ""
            "ddl" -> next?.let { dateFormat.format(Date(it.optLong("at"))) } ?: ""
            else -> data.optString("suggestionHint")
        }
        val views = RemoteViews(ctx.packageName, R.layout.pilot_widget).apply {
            setTextViewText(R.id.pilot_widget_label, if (demo) ctx.getString(R.string.pilot_preview, ctx.getString(title)) else ctx.getString(title))
            setTextViewText(R.id.pilot_widget_main, main)
            setTextViewText(R.id.pilot_widget_detail, subtitle)
            setViewVisibility(R.id.pilot_widget_detail, if (subtitle.isEmpty()) android.view.View.GONE else android.view.View.VISIBLE)
            setOnClickPendingIntent(R.id.pilot_widget_root, launch(ctx, kind, 10000 + id))
        }
        widgets.updateAppWidget(id, views)
    }
}

class PilotSurfaceReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) { PilotSurfaces.refresh(context) }
}

abstract class PilotWidget(private val kind: String) : AppWidgetProvider() {
    override fun onUpdate(ctx: Context, manager: AppWidgetManager, ids: IntArray) {
        ids.forEach { PilotSurfaces.render(ctx, manager, it, kind) }
    }
}
class CampusCardWidget : PilotWidget("card")
class DeadlineWidget : PilotWidget("ddl")
class IfgoWidget : PilotWidget("ifgo")
