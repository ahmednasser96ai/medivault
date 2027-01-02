package com.medivault.family;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Build;
import android.os.PowerManager;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Fires high-priority medication & appointment alarms with sound, vibration,
 * lockscreen visibility, and Taken / Snooze 10m / Stop action buttons.
 */
public class MedAlarmReceiver extends BroadcastReceiver {
    public static final String CHANNEL_ID = "medivault_meds_alarm_v2";
    public static final String ACTION_MED_ALARM = "com.medivault.family.ACTION_MED_ALARM";
    public static final String ACTION_APPT_ALARM = "com.medivault.family.ACTION_APPT_ALARM";
    public static final String ACTION_MARK_TAKEN = "com.medivault.family.ACTION_MARK_TAKEN";
    public static final String ACTION_SNOOZE_10 = "com.medivault.family.ACTION_SNOOZE_10";
    public static final String ACTION_DISMISS = "com.medivault.family.ACTION_DISMISS";

    public static void ensureChannel(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "منبّه الأدوية | Medication Alarms", NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("تنبيهات صوتية دقيقة لمواعيد الأدوية والكشوفات");
        ch.enableLights(true);
        ch.setLightColor(Color.parseColor("#0F766E"));
        ch.enableVibration(true);
        ch.setVibrationPattern(new long[]{0, 500, 250, 500, 250, 700});
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        AudioAttributes aa = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
        ch.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM), aa);
        ch.setBypassDnd(true);
        nm.createNotificationChannel(ch);
    }

    @Override
    public void onReceive(Context ctx, Intent intent) {
        String action = intent.getAction();
        if (action == null) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        int notifId = intent.getIntExtra("notifId", 9001);

        if (ACTION_DISMISS.equals(action)) {
            AlarmSoundPlayer.stop();
            if (nm != null) nm.cancel(notifId);
            return;
        }

        if (ACTION_MARK_TAKEN.equals(action)) {
            AlarmSoundPlayer.stop();
            if (nm != null) nm.cancel(notifId);
            String medId = intent.getStringExtra("medId");
            String slot = intent.getStringExtra("slot");
            String today = new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
            if (medId != null && !medId.isEmpty() && slot != null) {
                AlarmStore.addPendingTaken(ctx, medId, slot, today);
            }
            return;
        }

        if (ACTION_SNOOZE_10.equals(action)) {
            AlarmSoundPlayer.stop();
            if (nm != null) nm.cancel(notifId);
            AlarmScheduler.scheduleSnooze(ctx, intent, 10);
            return;
        }

        // Briefly wake screen CPU so notification + bell trigger immediately
        PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        PowerManager.WakeLock wl = pm != null ? pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "medivault:alarm") : null;
        if (wl != null) wl.acquire(10_000L);

        try {
            ensureChannel(ctx);
            String lang = intent.getStringExtra("lang");
            boolean isAr = !"en".equals(lang);

            if (ACTION_MED_ALARM.equals(action)) {
                String medName = intent.getStringExtra("medName");
                String memberName = intent.getStringExtra("memberName");
                String dosage = intent.getStringExtra("dosage");
                String time = intent.getStringExtra("time");
                String sound = intent.getStringExtra("sound");

                String title = (isAr ? "🔔 حان موعد الدواء" : "🔔 Time for medication") + (time != null ? " (" + time + ")" : "");
                String body = (medName != null ? medName : "")
                        + (memberName != null && !memberName.isEmpty() ? " • " + memberName : "")
                        + (dosage != null && !dosage.isEmpty() ? " — " + dosage : "");

                AlarmSoundPlayer.play(ctx, sound != null ? sound : "bell", 45_000L);
                showMedNotification(ctx, nm, notifId, title, body, intent, isAr);

                // Re-schedule next occurrence immediately
                AlarmScheduler.rescheduleAll(ctx);
            } else if (ACTION_APPT_ALARM.equals(action)) {
                String apptTitle = intent.getStringExtra("title");
                String memberName = intent.getStringExtra("memberName");
                String location = intent.getStringExtra("location");
                String time = intent.getStringExtra("time");

                String title = isAr ? "📅 تذكير بموعد طبي" : "📅 Appointment Reminder";
                String body = (apptTitle != null ? apptTitle : "")
                        + (memberName != null && !memberName.isEmpty() ? " • " + memberName : "")
                        + (time != null && !time.isEmpty() ? " (" + time + ")" : "")
                        + (location != null && !location.isEmpty() ? " — " + location : "");

                AlarmSoundPlayer.play(ctx, "chime", 18_000L);
                showApptNotification(ctx, nm, notifId, title, body);
            }
        } finally {
            if (wl != null && wl.isHeld()) wl.release();
        }
    }

    public static void showTestNotification(Context ctx, String sound, boolean isAr) {
        ensureChannel(ctx);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        AlarmSoundPlayer.play(ctx, sound != null ? sound : "bell", 6_000L);
        String title = isAr ? "🔔 تجربة منبّه ملفي الطبي" : "🔔 MediVault Alarm Test";
        String body = isAr ? "المنبّه الصوتي الأصلي يعمل بنجاح حتى والشاشة مقفولة!" : "Native Android alarm works even when screen is locked!";
        showApptNotification(ctx, nm, 77777, title, body);
    }

    private static void showMedNotification(Context ctx, NotificationManager nm, int notifId, String title, String body, Intent src, boolean isAr) {
        if (nm == null) return;
        Intent openIntent = new Intent(ctx, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openPi = PendingIntent.getActivity(ctx, notifId, openIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent takenIntent = new Intent(ctx, MedAlarmReceiver.class).setAction(ACTION_MARK_TAKEN).putExtras(src).putExtra("notifId", notifId);
        PendingIntent takenPi = PendingIntent.getBroadcast(ctx, notifId + 1, takenIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent snoozeIntent = new Intent(ctx, MedAlarmReceiver.class).setAction(ACTION_SNOOZE_10).putExtras(src).putExtra("notifId", notifId);
        PendingIntent snoozePi = PendingIntent.getBroadcast(ctx, notifId + 2, snoozeIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent dismissIntent = new Intent(ctx, MedAlarmReceiver.class).setAction(ACTION_DISMISS).putExtra("notifId", notifId);
        PendingIntent dismissPi = PendingIntent.getBroadcast(ctx, notifId + 3, dismissIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder nb = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(ctx, CHANNEL_ID)
                : new Notification.Builder(ctx);

        nb.setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setCategory(Notification.CATEGORY_ALARM)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setPriority(Notification.PRIORITY_MAX)
                .setAutoCancel(false)
                .setOngoing(true)
                .setColor(Color.parseColor("#0F766E"))
                .setContentIntent(openPi)
                .setFullScreenIntent(openPi, true)
                .setDeleteIntent(dismissPi)
                .addAction(new Notification.Action.Builder(0, isAr ? "✓ أخذت الجرعة" : "✓ Taken", takenPi).build())
                .addAction(new Notification.Action.Builder(0, isAr ? "⏰ تأجيل 10 د" : "⏰ Snooze 10m", snoozePi).build())
                .addAction(new Notification.Action.Builder(0, isAr ? "إيقاف" : "Stop", dismissPi).build());

        nm.notify(notifId, nb.build());
    }

    private static void showApptNotification(Context ctx, NotificationManager nm, int notifId, String title, String body) {
        if (nm == null) return;
        Intent openIntent = new Intent(ctx, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openPi = PendingIntent.getActivity(ctx, notifId, openIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder nb = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(ctx, CHANNEL_ID)
                : new Notification.Builder(ctx);

        nb.setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setCategory(Notification.CATEGORY_REMINDER)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setPriority(Notification.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setColor(Color.parseColor("#0F766E"))
                .setContentIntent(openPi);

        nm.notify(notifId, nb.build());
    }
}
