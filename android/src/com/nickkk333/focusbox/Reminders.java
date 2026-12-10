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

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * 本机系统通知与定时提醒。
 *
 * 页面把未来几天的提醒计划（绝对时间戳 + 标题 / 正文 / 跳转链接）通过
 * sync() 交给这里，由 AlarmManager 在应用退到后台或关闭后继续触发系统通知。
 * 数据始终来自手机的本地存储，不经过任何服务器。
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

    private static final String PREFS = "focusbox.reminders";
    private static final String KEY_PLAN = "plan";
    private static final String KEY_IDS = "ids";
    private static final int TIMER_REQUEST_CODE = 0x464F4354; // "FOCT"
    private static final int MAX_PLAN_ENTRIES = 64;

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
        if (!canPostNotifications(context)) return;
        int code = requestCode(id == null || id.isEmpty() ? title : id);
        NotificationManager manager = (NotificationManager)
                context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        try {
            manager.notify(code, buildNotification(context, code, title, body, link));
        } catch (Exception ignored) {
        }
    }

    static void showFromIntent(Context context, Intent intent) {
        if (intent == null) return;
        showNow(context,
                intent.getStringExtra(EXTRA_ID),
                intent.getStringExtra(EXTRA_TITLE),
                intent.getStringExtra(EXTRA_BODY),
                intent.getStringExtra(EXTRA_LINK));
    }

    /** 用新的计划替换全部已排期的提醒。 */
    static synchronized void sync(Context context, String planJson) {
        ensureChannel(context);
        JSONArray plan = parsePlan(planJson);
        cancelScheduled(context, loadIds(context));
        List<Integer> codes = new ArrayList<>();
        if (plan != null) {
            schedule(context, plan, codes);
            savePlan(context, plan.toString());
        } else {
            savePlan(context, "[]");
        }
        saveIds(context, codes);
    }

    /** 开机 / 应用更新 / 时间变化后，按上次保存的计划重新排期。 */
    static synchronized void reschedule(Context context) {
        ensureChannel(context);
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String raw = prefs.getString(KEY_PLAN, "[]");
        JSONArray plan = parsePlan(raw);
        cancelScheduled(context, loadIds(context));
        List<Integer> codes = new ArrayList<>();
        if (plan != null) schedule(context, plan, codes);
        saveIds(context, codes);
    }

    /** 番茄钟结束时触发一次系统通知，暂停 / 停止时取消。 */
    static synchronized void scheduleTimer(Context context, long atMillis,
                                           String title, String body, String link) {
        ensureChannel(context);
        cancelTimer(context);
        if (atMillis <= System.currentTimeMillis()) return;
        Intent intent = new Intent(context, ReminderReceiver.class)
                .setAction(ACTION_TIMER)
                .putExtra(EXTRA_ID, "pomodoro")
                .putExtra(EXTRA_TITLE, title == null ? "专注完成" : title)
                .putExtra(EXTRA_BODY, body == null ? "" : body)
                .putExtra(EXTRA_LINK, link == null ? "#/pomodoro" : link);
        setAlarm(context, atMillis, pendingBroadcast(context, intent, TIMER_REQUEST_CODE));
    }

    static synchronized void cancelTimer(Context context) {
        Intent intent = new Intent(context, ReminderReceiver.class).setAction(ACTION_TIMER);
        PendingIntent pending = PendingIntent.getBroadcast(context, TIMER_REQUEST_CODE, intent,
                pendingFlags());
        AlarmManager manager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (manager != null) manager.cancel(pending);
        pending.cancel();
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

    private static void schedule(Context context, JSONArray plan, List<Integer> codes) {
        int count = Math.min(plan.length(), MAX_PLAN_ENTRIES);
        long now = System.currentTimeMillis();
        for (int index = 0; index < count; index += 1) {
            JSONObject row = plan.optJSONObject(index);
            if (row == null) continue;
            long at = row.optLong("at", 0L);
            if (at <= now + 5000L) continue;
            String id = row.optString("id", "reminder-" + index);
            String title = row.optString("title", "");
            if (title.isEmpty()) continue;
            String body = row.optString("body", "");
            String link = row.optString("link", "#/today");
            int code = requestCode(id);
            Intent intent = new Intent(context, ReminderReceiver.class)
                    .setAction(ACTION_REMINDER)
                    .putExtra(EXTRA_ID, id)
                    .putExtra(EXTRA_TITLE, title)
                    .putExtra(EXTRA_BODY, body)
                    .putExtra(EXTRA_LINK, link);
            setAlarm(context, at, pendingBroadcast(context, intent, code));
            codes.add(code);
        }
    }

    private static void cancelScheduled(Context context, List<Integer> codes) {
        AlarmManager manager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (manager == null) return;
        for (int code : codes) {
            Intent intent = new Intent(context, ReminderReceiver.class).setAction(ACTION_REMINDER);
            PendingIntent pending = PendingIntent.getBroadcast(context, code, intent, pendingFlags());
            manager.cancel(pending);
            pending.cancel();
        }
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

    private static List<Integer> loadIds(Context context) {
        List<Integer> ids = new ArrayList<>();
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        try {
            JSONArray rows = new JSONArray(prefs.getString(KEY_IDS, "[]"));
            for (int index = 0; index < rows.length(); index += 1) {
                ids.add(rows.optInt(index));
            }
        } catch (Exception ignored) {
        }
        return ids;
    }

    private static void saveIds(Context context, List<Integer> ids) {
        JSONArray rows = new JSONArray();
        for (int id : ids) rows.put(id);
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit().putString(KEY_IDS, rows.toString()).apply();
    }

    private static void savePlan(Context context, String planJson) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit().putString(KEY_PLAN, planJson).apply();
    }
}
