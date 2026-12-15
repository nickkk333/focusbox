package com.nickkk333.focusbox;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.service.notification.StatusBarNotification;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Calendar;

/**
 * 本机系统通知与定时提醒。
 *
 * 页面把未来几天的提醒计划（绝对时间戳 + 标题 / 正文 / 跳转链接）通过
 * sync() 交给这里。这里只把「最近的一条」交给系统闹钟（setAlarmClock），
 * 闹钟触发并显示通知后再安排下一条，避免部分 Android 定制系统在息屏 /
 * 后台时把普通精确闹钟延后。数据始终来自手机的本地存储，不经过任何服务器。
 */
final class Reminders {

    static final String CHANNEL_ID = "focusbox_reminders";
    static final String CHANNEL_NAME = "专注盒子提醒";
    static final String ACTION_REMINDER = "com.nickkk333.focusbox.action.REMINDER";
    static final String ACTION_TIMER = "com.nickkk333.focusbox.action.TIMER";

    static final String EXTRA_ID = "reminder_id";
    static final String EXTRA_TITLE = "reminder_title";
    static final String EXTRA_BODY = "reminder_body";
    static final String EXTRA_LINK = "reminder_link";
    static final String EXTRA_AT = "reminder_at";

    private static final String TAG = "FocusBoxNotify";
    private static final String PREFS = "focusbox.reminders";
    private static final String KEY_PLAN = "plan";
    private static final String KEY_TIMER = "timer";

    private static final int ALARM_CLOCK_REQUEST = 0x464F4352; // "FOCR"
    private static final int ALARM_CLOCK_SHOW_REQUEST = 0x464F4353;
    private static final int MAX_PLAN_ENTRIES = 64;
    private static final long LATE_GRACE_MS = 60000L;
    private static final long IMMEDIATE_DELAY_MS = 500L;

    private Reminders() {
    }

    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID, CHANNEL_NAME, NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("任务截止、每日打卡、随记提醒、番茄钟与每日汇总");
        channel.enableLights(true);
        channel.enableVibration(true);
        manager.createNotificationChannel(channel);
    }

    static boolean canPostNotifications(Context context) {
        if (Build.VERSION.SDK_INT >= 33
                && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            return false;
        }
        NotificationManager manager = (NotificationManager)
                context.getSystemService(Context.NOTIFICATION_SERVICE);
        return manager == null || manager.areNotificationsEnabled();
    }

    static boolean canScheduleExactAlarms(Context context) {
        if (Build.VERSION.SDK_INT < 31) return true;
        AlarmManager manager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        return manager != null && manager.canScheduleExactAlarms();
    }

    static String statusJson(Context context) {
        JSONObject payload = new JSONObject();
        try {
            payload.put("notifications", canPostNotifications(context));
            payload.put("exactAlarms", canScheduleExactAlarms(context));
            payload.put("channel", CHANNEL_ID);
        } catch (Exception ignored) {
        }
        return payload.toString();
    }

    /** 立即显示一条系统通知（测试提醒、番茄结束等）。 */
    static void showNow(Context context, String id, String title, String body, String link) {
        if (title == null || title.trim().isEmpty()) return;
        ensureChannel(context);
        if (!canPostNotifications(context)) {
            Log.w(TAG, "show blocked: notifications disabled id=" + id);
            return;
        }
        // 通知栏只保留今天的提醒，避免昨天及更早的过期消息一直堆着。
        clearStaleNotifications(context);
        int code = requestCode(id == null || id.isEmpty() ? title : id);
        NotificationManager manager = (NotificationManager)
                context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        try {
            manager.notify(code, buildNotification(context, code, title, body, link));
            Log.i(TAG, "posted id=" + id + " code=" + code + " title=" + title);
        } catch (Exception error) {
            Log.w(TAG, "post failed id=" + id + " " + error);
        }
    }

    /** 清除今天之前发出的系统通知，应用打开或新提醒触发时调用。 */
    static void clearStaleNotifications(Context context) {
        if (Build.VERSION.SDK_INT < 23) return;
        NotificationManager manager = (NotificationManager)
                context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        Calendar calendar = Calendar.getInstance();
        calendar.set(Calendar.HOUR_OF_DAY, 0);
        calendar.set(Calendar.MINUTE, 0);
        calendar.set(Calendar.SECOND, 0);
        calendar.set(Calendar.MILLISECOND, 0);
        long startOfToday = calendar.getTimeInMillis();
        int removed = 0;
        try {
            for (StatusBarNotification active : manager.getActiveNotifications()) {
                if (active.getPostTime() < startOfToday) {
                    manager.cancel(active.getTag(), active.getId());
                    removed += 1;
                }
            }
        } catch (Exception error) {
            Log.w(TAG, "clear stale failed: " + error);
            return;
        }
        if (removed > 0) Log.i(TAG, "cleared stale notifications=" + removed);
    }

    static void showFromIntent(Context context, Intent intent) {
        if (intent == null) return;
        String id = intent.getStringExtra(EXTRA_ID);
        String action = intent.getAction();
        showNow(context,
                id,
                intent.getStringExtra(EXTRA_TITLE),
                intent.getStringExtra(EXTRA_BODY),
                intent.getStringExtra(EXTRA_LINK));
        long at = intent.getLongExtra(EXTRA_AT, 0L);
        if (ACTION_TIMER.equals(action) || "pomodoro".equals(id)) {
            clearTimer(context);
        } else if (id != null) {
            // 从本地计划中移除已送达的条目，避免稍后同步计划时重复提醒。
            removePlanEvent(context, id, at);
        }
        // 当前提醒已经送达，继续安排下一条，保证后台关闭应用后提醒链不会中断。
        scheduleNext(context, id, at);
    }

    /** 保存新的提醒计划，并把最近的一条安排成系统闹钟。 */
    static synchronized void sync(Context context, String planJson) {
        ensureChannel(context);
        JSONArray plan = parsePlan(planJson);
        if (plan == null) {
            savePlan(context, "[]");
            Log.w(TAG, "sync invalid plan");
        } else {
            savePlan(context, plan.toString());
        }
        scheduleNext(context, null, 0L);
    }

    /** 开机 / 应用更新 / 时间变化后，按上次保存的计划恢复提醒链。 */
    static synchronized void reschedule(Context context) {
        ensureChannel(context);
        scheduleNext(context, null, 0L);
    }

    /** 番茄钟结束时触发一次系统通知，暂停 / 停止时取消。 */
    static synchronized void scheduleTimer(Context context, long atMillis,
                                           String title, String body, String link) {
        ensureChannel(context);
        if (atMillis <= System.currentTimeMillis()) {
            clearTimer(context);
            scheduleNext(context, null, 0L);
            return;
        }
        try {
            JSONObject timer = new JSONObject();
            timer.put("at", atMillis);
            timer.put("title", title == null ? "专注完成" : title);
            timer.put("body", body == null ? "" : body);
            timer.put("link", link == null ? "#/pomodoro" : link);
            prefs(context).edit().putString(KEY_TIMER, timer.toString()).apply();
            Log.i(TAG, "timer saved at=" + atMillis);
        } catch (Exception ignored) {
        }
        scheduleNext(context, null, 0L);
    }

    static synchronized void cancelTimer(Context context) {
        clearTimer(context);
        scheduleNext(context, null, 0L);
        Log.i(TAG, "cancel timer");
    }

    /**
     * 只保留最近的一条提醒作为系统闹钟，触发后由 ReminderReceiver 再排下一条。
     * 系统闹钟不受部分定制系统的后台 / 息屏延迟策略影响。
     */
    private static void scheduleNext(Context context, String skipId, long skipAt) {
        AlarmManager manager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (manager == null) return;
        Event next = findNext(context, skipId, skipAt);
        if (next == null) {
            cancelAlarmClock(context);
            Log.i(TAG, "no next event");
            return;
        }
        long trigger = Math.max(next.at, System.currentTimeMillis() + IMMEDIATE_DELAY_MS);
        Intent operationIntent = new Intent(context, ReminderReceiver.class)
                .setAction(next.action)
                .putExtra(EXTRA_ID, next.id)
                .putExtra(EXTRA_TITLE, next.title)
                .putExtra(EXTRA_BODY, next.body)
                .putExtra(EXTRA_LINK, next.link)
                .putExtra(EXTRA_AT, next.at);
        PendingIntent operation = pendingBroadcast(context, operationIntent, ALARM_CLOCK_REQUEST);
        Intent show = new Intent(context, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(EXTRA_LINK, next.link);
        PendingIntent showIntent = PendingIntent.getActivity(
                context, ALARM_CLOCK_SHOW_REQUEST, show, pendingFlags());
        try {
            manager.setAlarmClock(new AlarmManager.AlarmClockInfo(trigger, showIntent), operation);
            Log.i(TAG, "alarm clock " + next.id + " at=" + trigger + " eventAt=" + next.at);
        } catch (SecurityException error) {
            Log.w(TAG, "alarm clock denied, fallback exact: " + error);
            setAlarm(context, trigger, operation);
        }
    }

    private static void cancelAlarmClock(Context context) {
        AlarmManager manager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (manager == null) return;
        for (String action : new String[]{ACTION_REMINDER, ACTION_TIMER}) {
            Intent intent = new Intent(context, ReminderReceiver.class).setAction(action);
            PendingIntent pending = PendingIntent.getBroadcast(
                    context, ALARM_CLOCK_REQUEST, intent, pendingFlags());
            manager.cancel(pending);
            pending.cancel();
        }
    }

    private static Event findNext(Context context, String skipId, long skipAt) {
        long now = System.currentTimeMillis();
        Event best = null;
        JSONArray plan = loadPlan(context);
        int count = Math.min(plan.length(), MAX_PLAN_ENTRIES);
        for (int index = 0; index < count; index += 1) {
            JSONObject row = plan.optJSONObject(index);
            if (row == null) continue;
            long at = row.optLong("at", 0L);
            String id = row.optString("id", "reminder-" + index);
            String title = row.optString("title", "");
            if (title.isEmpty() || at <= now - LATE_GRACE_MS) continue;
            if (skipId != null && skipId.equals(id) && at == skipAt) continue;
            if (best == null || at < best.at) {
                best = new Event(at, id, title, row.optString("body", ""),
                        row.optString("link", "#/today"), ACTION_REMINDER);
            }
        }
        JSONObject timer = loadTimer(context);
        if (timer != null) {
            long at = timer.optLong("at", 0L);
            if (at > now - LATE_GRACE_MS
                    && !(skipId != null && "pomodoro".equals(skipId) && at == skipAt)
                    && (best == null || at < best.at)) {
                best = new Event(at, "pomodoro", timer.optString("title", "专注完成"),
                        timer.optString("body", ""), timer.optString("link", "#/pomodoro"),
                        ACTION_TIMER);
            }
        }
        return best;
    }

    private static synchronized void removePlanEvent(Context context, String id, long at) {
        JSONArray plan = loadPlan(context);
        JSONArray next = new JSONArray();
        for (int index = 0; index < plan.length(); index += 1) {
            JSONObject row = plan.optJSONObject(index);
            if (row == null) continue;
            if (id.equals(row.optString("id", "")) && (at <= 0L || row.optLong("at", 0L) == at)) {
                continue;
            }
            next.put(row);
        }
        savePlan(context, next.toString());
    }

    private static JSONArray parsePlan(String planJson) {
        if (planJson == null || planJson.trim().isEmpty()) return new JSONArray();
        try {
            String text = planJson.trim();
            if (text.startsWith("{")) {
                JSONObject wrapper = new JSONObject(text);
                JSONArray plan = wrapper.optJSONArray("plan");
                return plan == null ? new JSONArray() : plan;
            }
            return new JSONArray(text);
        } catch (Exception ignored) {
            return null;
        }
    }

    private static JSONArray loadPlan(Context context) {
        return parsePlan(prefs(context).getString(KEY_PLAN, "[]"));
    }

    private static void savePlan(Context context, String planJson) {
        prefs(context).edit().putString(KEY_PLAN, planJson).apply();
    }

    private static JSONObject loadTimer(Context context) {
        String text = prefs(context).getString(KEY_TIMER, "");
        if (text == null || text.trim().isEmpty()) return null;
        try {
            return new JSONObject(text);
        } catch (Exception ignored) {
            return null;
        }
    }

    private static void clearTimer(Context context) {
        prefs(context).edit().remove(KEY_TIMER).apply();
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static void setAlarm(Context context, long atMillis, PendingIntent pending) {
        AlarmManager manager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (manager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= 31 && !manager.canScheduleExactAlarms()) {
                manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMillis, pending);
            } else if (Build.VERSION.SDK_INT >= 23) {
                manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMillis, pending);
            } else {
                manager.setExact(AlarmManager.RTC_WAKEUP, atMillis, pending);
            }
        } catch (SecurityException error) {
            manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, atMillis, pending);
        }
    }

    private static PendingIntent pendingBroadcast(Context context, Intent intent, int code) {
        return PendingIntent.getBroadcast(context, code, intent, pendingFlags());
    }

    private static int pendingFlags() {
        return PendingIntent.FLAG_UPDATE_CURRENT
                | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
    }

    private static int requestCode(String id) {
        return id == null ? 0 : (id.hashCode() & 0x7FFFFFFF);
    }

    private static Notification buildNotification(Context context, int code,
                                                   String title, String body, String link) {
        Intent open = new Intent(context, MainActivity.class)
                .setAction(Intent.ACTION_MAIN)
                .addCategory(Intent.CATEGORY_LAUNCHER)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                        | Intent.FLAG_ACTIVITY_SINGLE_TOP
                        | Intent.FLAG_ACTIVITY_CLEAR_TOP)
                .putExtra(EXTRA_LINK, link);
        PendingIntent content = PendingIntent.getActivity(context, code + 50000, open,
                pendingFlags());
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(context, CHANNEL_ID)
                : new Notification.Builder(context);
        builder.setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(title)
                .setContentText(body == null ? "" : body)
                .setStyle(new Notification.BigTextStyle().bigText(body == null ? "" : body))
                .setAutoCancel(true)
                .setCategory(Notification.CATEGORY_REMINDER)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setContentIntent(content);
        if (Build.VERSION.SDK_INT < 26) builder.setPriority(Notification.PRIORITY_DEFAULT);
        return builder.build();
    }

    private static final class Event {
        final long at;
        final String id;
        final String title;
        final String body;
        final String link;
        final String action;

        Event(long at, String id, String title, String body, String link, String action) {
            this.at = at;
            this.id = id;
            this.title = title;
            this.body = body;
            this.link = link;
            this.action = action;
        }
    }
}
