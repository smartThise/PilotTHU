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
import android.provider.Settings
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import org.json.JSONArray
import org.json.JSONObject
import java.text.DateFormat
import java.text.NumberFormat
import java.util.Date
import java.util.Locale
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
    private const val CAMPUS_OFFSET = 8 * HOUR
    private const val TARGET = "app.pilotthu.device.target"
    private const val REFRESH = "app.pilotthu.device.REFRESH"
    private const val DISMISS = "app.pilotthu.device.DISMISS_CAPSULE"
    private const val DISMISS_KEY = "capsuleDismissKey"
    private const val STARTS_SOON = 15 * MINUTE
    private const val CLASS_SOON = 30 * MINUTE
    // Android 16 reads this extra, but SDK 36 omits the named constant.
    private const val REQUEST_PROMOTED_ONGOING = "android.requestPromotedOngoing"
    private val homeworkTarget = Regex("^homework:[A-Za-z0-9._:-]{1,160}$")
    private val calendarTarget = Regex("^calendar:[0-9]{4}-[0-9]{2}-[0-9]{2}$")
    private val shortcuts = setOf("card", "ddl", "ifgo", "messages", "timetable")

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("pilot_home_surfaces", Context.MODE_PRIVATE)
    private fun snapshot(ctx: Context) = runCatching { JSONObject(prefs(ctx).getString("snapshot", "{}") ?: "{}") }
        .getOrElse { JSONObject() }
    private fun members(array: JSONArray?): List<JSONObject> = if (array == null) emptyList()
        else (0 until array.length()).mapNotNull { array.optJSONObject(it) }
    private fun due(data: JSONObject, now: Long) =
        members(data.optJSONArray("deadlines")).filter { it.optLong("at") > now }.sortedBy { it.optLong("at") }
    private fun events(data: JSONObject, now: Long) = members(data.optJSONArray("events"))
        .filter { it.optLong("start") in 1L until it.optLong("end") && it.optLong("end") > now }
        .sortedBy { it.optLong("start") }
    private fun manager(ctx: Context) = ctx.getSystemService(NotificationManager::class.java)
    private fun validTarget(target: String) = target in shortcuts || homeworkTarget.matches(target) || calendarTarget.matches(target)
    private fun deadlineTarget(item: JSONObject) = item.optString("target").takeIf(::validTarget) ?: "ddl"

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
        if (validTarget(target)) {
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

    fun capsuleStatus(ctx: Context): String {
        val data = snapshot(ctx)
        if (!data.optBoolean("capsule")) return "off"
        if (!notificationsAllowed(ctx)) return "notifications-off"
        val nm = manager(ctx)
        if (nm.getNotificationChannel(CAPSULE)?.importance == NotificationManager.IMPORTANCE_NONE) return "channel-off"
        val active = nm.activeNotifications.firstOrNull { it.id == CAPSULE_ID }?.notification
        if (Build.VERSION.SDK_INT >= 36) {
            if (active != null && active.flags and Notification.FLAG_PROMOTED_ONGOING != 0) return "promoted"
            if (!nm.canPostPromotedNotifications() && promotionSettings(ctx) != null) return "promotion-off"
        }
        if (active != null) return "standard"
        return if (data.optBoolean("active")) "waiting" else "sign-in"
    }

    fun promotionSettings(ctx: Context): Intent? =
        if (Build.VERSION.SDK_INT >= 36) Intent(Settings.ACTION_APP_NOTIFICATION_PROMOTION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
            .takeIf { it.resolveActivity(ctx.packageManager) != null }
        else null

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
        val events = events(data, now)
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
            val upcoming = events.firstOrNull { it.optLong("start") in (now + 1)..(now + STARTS_SOON) }
            val urgent = deadlines.firstOrNull { it.optLong("at") <= now + HOUR }
            val item = inProgress ?: upcoming ?: urgent
            if (item != null) {
                postCapsule(ctx, item, now, inProgress != null, inProgress != null || upcoming != null)
            } else nm.cancel(CAPSULE_ID)
            boundaries += events.flatMap { listOf(it.optLong("start") - STARTS_SOON, it.optLong("start"), it.optLong("end")) }
            boundaries += deadlines.map { it.optLong("at") - HOUR }
        } else nm.cancel(CAPSULE_ID)
        val widgets = AppWidgetManager.getInstance(ctx)
        if (widgets.getAppWidgetIds(ComponentName(ctx, NextClassWidget::class.java)).isNotEmpty()) {
            val classes = events.filter { it.optString("kind") == "course" }
            classes.firstOrNull { it.optLong("start") > now }?.let {
                val start = it.optLong("start")
                boundaries += listOf(start - CLASS_SOON, start, (campusDay(now) + 1) * DAY - CAMPUS_OFFSET)
            }
            classes.firstOrNull { it.optLong("start") <= now }?.let { boundaries += it.optLong("end") }
        }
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
            event -> at - STARTS_SOON
            else -> at - HOUR
        }
        val title = item.optString("title").trim().ifEmpty { ctx.getString(R.string.pilot_live) }
        val target = if (event) "timetable" else deadlineTarget(item)
        val key = if (event) "event:${item.optLong("start")}:${item.optLong("end")}:${title.take(120)}"
            else "$target:$at:${title.take(120)}"
        val nm = manager(ctx)
        if (prefs(ctx).getString(DISMISS_KEY, null) == key) {
            nm.cancel(CAPSULE_ID)
            return
        }
        val dismiss = PendingIntent.getBroadcast(ctx, CAPSULE_ID,
            Intent(ctx, PilotSurfaceReceiver::class.java).setAction(DISMISS).putExtra(DISMISS_KEY, key),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val progress = (100 * (now - begin) / (at - begin).coerceAtLeast(1)).coerceIn(0, 100).toInt()
        val label = ctx.getString(when {
            running -> R.string.pilot_in_progress
            event -> R.string.pilot_upcoming
            else -> R.string.pilot_due_soon
        })
        val detail = listOf(label, item.optString("detail")).filter { it.isNotBlank() }.joinToString(" · ")
        val n = builder(ctx, CAPSULE, title, detail, target, CAPSULE_ID)
            .setOngoing(true).setWhen(at).setShowWhen(true).setUsesChronometer(true).setChronometerCountDown(true)
            .setDeleteIntent(dismiss)
            .addAction(Notification.Action.Builder(null, ctx.getString(R.string.pilot_stop_tracking), dismiss).build())
        if (Build.VERSION.SDK_INT >= 36) {
            n.addExtras(Bundle().apply { putBoolean(REQUEST_PROMOTED_ONGOING, true) })
                .setStyle(Notification.ProgressStyle()
                    .setProgressSegments(listOf(Notification.ProgressStyle.Segment(100).setColor(0xFF536F9F.toInt())))
                    .setProgress(progress).setStyledByProgress(true))
        } else n.setProgress(100, progress, false)
        n.setTimeoutAfter((at - now).coerceAtLeast(1L))
        post(nm, CAPSULE_ID, n.build())
    }

    @Synchronized fun onBroadcast(ctx: Context, intent: Intent) {
        if (intent.action == DISMISS) {
            val key = intent.getStringExtra(DISMISS_KEY) ?: return
            prefs(ctx).edit().putString(DISMISS_KEY, key).apply()
        }
        refresh(ctx)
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
        val intent = Intent(ctx, PilotSurfaceReceiver::class.java).setAction(REFRESH)
        val pi = PendingIntent.getBroadcast(ctx, 1704, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        if (at == null) alarms.cancel(pi) else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at + 1000L, pi)
    }

    fun refreshWidgets(ctx: Context) {
        val widgets = AppWidgetManager.getInstance(ctx)
        mapOf(CampusCardWidget::class.java to "card", DeadlineWidget::class.java to "ddl",
            IfgoWidget::class.java to "ifgo", NextClassWidget::class.java to "timetable")
            .forEach { (type, kind) -> widgets.getAppWidgetIds(ComponentName(ctx, type)).forEach { render(ctx, widgets, it, kind) } }
    }

    private data class WidgetContent(
        val main: String,
        val detail: String = "",
        val badge: String = "",
        val secondary: String = "",
        val target: String,
        val action: Int = R.string.pilot_widget_open,
        val secondaryTarget: String? = null,
        val secondaryAction: Int = R.string.pilot_open_schedule,
        val urgent: Boolean = false,
    )

    private fun campusTime(at: Long, includeDate: Boolean): String =
        (if (includeDate) DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT)
         else DateFormat.getTimeInstance(DateFormat.SHORT)).apply {
            timeZone = TimeZone.getTimeZone("Asia/Shanghai")
        }.format(Date(at))

    private fun widgetContent(ctx: Context, data: JSONObject, now: Long, kind: String): WidgetContent {
        if (!data.optBoolean("active") && !data.optBoolean("demo")) {
            return WidgetContent(ctx.getString(R.string.pilot_widget_open), target = kind)
        }
        if (kind == "timetable") {
            val classes = events(data, now).filter { it.optString("kind") == "course" }
            val next = classes.firstOrNull { it.optLong("start") > now }
            val item = next ?: classes.firstOrNull()
                ?: return WidgetContent(ctx.getString(R.string.pilot_no_next_class), target = kind, action = R.string.pilot_open_schedule)
            val start = item.optLong("start")
            val urgent = next != null && start - now <= CLASS_SOON
            val day = when (campusDay(start) - campusDay(now)) {
                0L -> ctx.getString(R.string.pilot_campus_today)
                1L -> ctx.getString(R.string.pilot_campus_tomorrow)
                else -> ""
            }
            val time = if (day.isBlank()) campusTime(start, true) else "$day ${campusTime(start, false)}"
            val target = "calendar:${item.optString("date")}".takeIf(::validTarget) ?: kind
            return WidgetContent(
                main = item.optString("title"), detail = time, secondary = item.optString("detail"),
                badge = when {
                    urgent -> ctx.getString(R.string.pilot_upcoming)
                    next == null -> ctx.getString(R.string.pilot_in_progress)
                    else -> ""
                },
                target = target, action = R.string.pilot_open_day,
                secondaryTarget = kind, secondaryAction = R.string.pilot_open_schedule, urgent = urgent,
            )
        }
        if (kind == "card") {
            val balance = data.optString("balance").ifBlank { ctx.getString(R.string.pilot_connect_card) }
            if (!data.optBoolean("balanceReady", data.has("balance"))) return WidgetContent(balance, target = kind)
            val transaction = data.optDouble("lastTransaction")
            val amount = if (transaction.isFinite()) NumberFormat.getCurrencyInstance(Locale.CHINA).format(transaction) else ""
            val updated = data.optLong("fetchedAt").takeIf { it > 0 }?.let {
                ctx.getString(R.string.pilot_widget_updated, campusTime(it, now - it >= DAY))
            }.orEmpty()
            return WidgetContent(
                main = balance,
                detail = if (amount.isEmpty()) updated else ctx.getString(R.string.pilot_last_transaction, amount),
                secondary = if (amount.isEmpty()) "" else updated,
                target = kind,
                action = R.string.pilot_card_details,
            )
        }
        if (kind == "ddl") {
            val deadlines = due(data, now)
            val first = deadlines.firstOrNull() ?: return WidgetContent(ctx.getString(R.string.pilot_no_due),
                target = kind, action = R.string.pilot_all_homework)
            val at = first.optLong("at")
            val urgent = at <= now + HOUR
            val upcoming = deadlines.count { it.optLong("at") <= now + 2 * DAY }
            val dueTime = campusTime(at, !sameCampusDay(at, now))
            val detail = listOf(dueTime, first.optString("detail")).filter { it.isNotBlank() }.joinToString(" · ")
            val second = deadlines.getOrNull(1)
            return WidgetContent(
                main = first.optString("title"), detail = detail,
                badge = if (data.optBoolean("staleLearn")) ctx.getString(R.string.pilot_widget_cached)
                    else if (upcoming > 0) ctx.getString(R.string.pilot_pending_short, upcoming) else "",
                secondary = second?.let { ctx.getString(R.string.pilot_next_assignment, it.optString("title")) }.orEmpty(),
                target = deadlineTarget(first), action = R.string.pilot_open_homework,
                secondaryTarget = "ddl", secondaryAction = R.string.pilot_all_homework, urgent = urgent,
            )
        }
        val suggestions = members(data.optJSONArray("suggestions"))
        val nextEvent = events(data, now).firstOrNull()
        val first = suggestions.firstOrNull()
        val suggestion = first?.optString("title").orEmpty().ifBlank { data.optString("suggestion") }
        val detail = first?.optString("detail").orEmpty().ifBlank { data.optString("suggestionHint") }
        return WidgetContent(
            main = suggestion.ifBlank { nextEvent?.optString("title") ?: ctx.getString(R.string.pilot_open_ifgo) },
            detail = detail.ifBlank { nextEvent?.let { campusTime(it.optLong("start"), false) + " · " + it.optString("detail") }.orEmpty() },
            secondary = suggestions.getOrNull(1)?.optString("title").orEmpty(),
            target = "ifgo", action = R.string.pilot_open_ifgo, secondaryTarget = "timetable",
        )
    }

    private fun campusDay(at: Long) = (at + CAMPUS_OFFSET) / DAY
    private fun sameCampusDay(at: Long, now: Long) = campusDay(at) == campusDay(now)

    fun render(ctx: Context, widgets: AppWidgetManager, id: Int, kind: String) {
        val data = snapshot(ctx)
        val content = widgetContent(ctx, data, System.currentTimeMillis(), kind)
        val options = widgets.getAppWidgetOptions(id)
        val width = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH)
        val height = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT)
        val title = when (kind) {
            "card" -> R.string.pilot_card
            "ddl" -> R.string.pilot_ddl
            "timetable" -> R.string.pilot_next_class
            else -> R.string.pilot_ifgo
        }
        val icon = when (kind) {
            "card" -> R.drawable.pilot_widget_card
            "ddl" -> R.drawable.pilot_widget_deadline
            "timetable" -> R.drawable.pilot_widget_schedule
            else -> R.drawable.pilot_widget_ifgo
        }
        val code = 10000 + 4 * id
        val badge = content.badge.takeIf { width >= 132 }.orEmpty()
        val secondary = content.secondary.takeIf { height >= if (kind == "timetable") 108 else 150 }.orEmpty()
        val showActions = height >= 144
        val views = RemoteViews(ctx.packageName, R.layout.pilot_widget).apply {
            fun display(view: Int, text: String) {
                setTextViewText(view, text)
                setViewVisibility(view, if (text.isBlank()) View.GONE else View.VISIBLE)
            }
            val urgent = ctx.getColor(R.color.pilot_widget_urgent)
            val accent = ctx.getColor(R.color.pilot_widget_accent)
            setImageViewResource(R.id.pilot_widget_icon, icon)
            setTextViewText(R.id.pilot_widget_label, if (data.optBoolean("demo")) ctx.getString(R.string.pilot_preview, ctx.getString(title)) else ctx.getString(title))
            setTextViewText(R.id.pilot_widget_main, content.main)
            val titleLines = when {
                (kind == "ddl" || kind == "timetable") && height < 192 -> 1
                height < 96 || (showActions && height < 164) -> 1
                showActions && secondary.isNotEmpty() && height < 186 -> 1
                else -> 2
            }
            setInt(R.id.pilot_widget_main, "setMaxLines", titleLines)
            val titleSize = if ((kind == "ddl" || kind == "timetable") && titleLines == 1) 16f else 19f
            setTextViewTextSize(R.id.pilot_widget_main, TypedValue.COMPLEX_UNIT_SP, titleSize)
            setTextColor(R.id.pilot_widget_badge, if (content.urgent) urgent else accent)
            setTextColor(R.id.pilot_widget_detail, if (content.urgent) urgent else ctx.getColor(R.color.pilot_widget_secondary))
            display(R.id.pilot_widget_badge, badge)
            val detail = if (kind == "timetable" && secondary.isEmpty())
                listOf(content.detail, content.secondary).filter(String::isNotBlank).joinToString(" · ") else content.detail
            display(R.id.pilot_widget_detail, detail)
            display(R.id.pilot_widget_secondary, secondary)
            setOnClickPendingIntent(R.id.pilot_widget_root, launch(ctx, content.target, code))
            setViewVisibility(R.id.pilot_widget_actions, if (showActions) View.VISIBLE else View.GONE)
            if (showActions) {
                display(R.id.pilot_widget_action, ctx.getString(content.action))
                setOnClickPendingIntent(R.id.pilot_widget_action, launch(ctx, content.target, code + 1))
                val target = content.secondaryTarget?.takeIf { width >= 172 }
                display(R.id.pilot_widget_action_secondary, target?.let { ctx.getString(content.secondaryAction) }.orEmpty())
                if (target != null) setOnClickPendingIntent(R.id.pilot_widget_action_secondary, launch(ctx, target, code + 2))
            }
        }
        widgets.updateAppWidget(id, views)
    }
}

class PilotSurfaceReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) { PilotSurfaces.onBroadcast(context, intent) }
}

abstract class PilotWidget(private val kind: String) : AppWidgetProvider() {
    override fun onUpdate(ctx: Context, manager: AppWidgetManager, ids: IntArray) {
        ids.forEach { PilotSurfaces.render(ctx, manager, it, kind) }
    }
    override fun onAppWidgetOptionsChanged(ctx: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
        PilotSurfaces.render(ctx, manager, id, kind)
    }
}
class CampusCardWidget : PilotWidget("card")
class DeadlineWidget : PilotWidget("ddl")
class IfgoWidget : PilotWidget("ifgo")
class NextClassWidget : PilotWidget("timetable") {
    override fun onUpdate(ctx: Context, manager: AppWidgetManager, ids: IntArray) = PilotSurfaces.refresh(ctx)
    override fun onDisabled(ctx: Context) = PilotSurfaces.refresh(ctx)
}
