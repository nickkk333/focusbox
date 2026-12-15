package com.nickkk333.focusbox;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

/**
 * AlarmManager 到点后弹出系统通知。
 *
 * 计划内容全部来自本机：页面把提醒计划交给 {@link Reminders} 保存，
 * 这里只负责在到点时调用系统通知，不需要应用保持运行。
 */
public class ReminderReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        Log.i("FocusBoxNotify", "receive action=" + action
                + " id=" + intent.getStringExtra(Reminders.EXTRA_ID)
                + " title=" + intent.getStringExtra(Reminders.EXTRA_TITLE));
        if (Reminders.ACTION_REMINDER.equals(action) || Reminders.ACTION_TIMER.equals(action)) {
            Reminders.showFromIntent(context, intent);
        }
    }
}
