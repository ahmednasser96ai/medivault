package com.medivault.family;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Schedules exact wake-up medication & appointment alarms via AlarmManager
 * (setAlarmClock for highest reliability across Doze mode).
 */
public class AlarmScheduler {
    public static void rescheduleAll(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        // Cancel previously scheduled alarms cleanly
        JSONArray oldCodes = AlarmStore.getRequestCodes(ctx);
        for (int i = 0; i < oldCodes.length(); i++) {
            int code = oldCodes.optInt(i, -1);
            if (code >= 0) {
                Intent ci = new Intent(ctx, MedAlarmReceiver.class);
                PendingIntent pi = PendingIntent.getBroadcast(ctx, code, ci,
                        PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE);
                if (pi != null) {
                    am.cancel(pi);
                    pi.cancel();
                }
            }
        }

        JSONArray newCodes = new JSONArray();
        scheduleMedList(ctx, am, AlarmStore.getMedAlarms(ctx), newCodes);
        scheduleApptList(ctx, am, AlarmStore.getApptAlarms(ctx), newCodes);
        AlarmStore.saveRequestCodes(ctx, newCodes);
    }

    private static void scheduleMedList(Context ctx, AlarmManager am, String json, JSONArray codes) {
        try {
            JSONArray arr = new JSONArray(json);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject med = arr.getJSONObject(i);
                JSONArray times = med.optJSONArray("times");
                if (times == null || times.length() == 0) continue;

                String medId = med.optString("id", "");
                String medName = med.optString("name", "");
                String memberName = med.optString("memberName", "");
                String dosage = med.optString("dosage", "");
                String sound = med.optString("sound", "bell");
                String lang = med.optString("lang", "ar");
                String startDate = med.optString("startDate", "");
                String endDate = med.optString("endDate", "");
                Set<Integer> allowedDays = parseDays(med.optJSONArray("daysOfWeek"));

                for (int j = 0; j < times.length(); j++) {
                    String tm = times.optString(j, "08:00");
                    long triggerAt = computeNextMedTrigger(tm, allowedDays, startDate, endDate);
                    if (triggerAt <= 0) continue;

                    int reqCode = Math.abs(("med_" + medId + "_" + tm).hashCode() % 1000000) + 1000;
                    Intent intent = new Intent(ctx, MedAlarmReceiver.class);
                    intent.setAction(MedAlarmReceiver.ACTION_MED_ALARM);
                    intent.putExtra("medId", medId);
                    intent.putExtra("medName", medName);
                    intent.putExtra("memberName", memberName);
                    intent.putExtra("dosage", dosage);
                    intent.putExtra("time", tm);
                    intent.putExtra("slot", timeToSlot(tm));
                    intent.putExtra("sound", sound);
                    intent.putExtra("lang", lang);
                    intent.putExtra("notifId", reqCode);

                    scheduleExact(ctx, am, reqCode, triggerAt, intent);
                    codes.put(reqCode);
                }
            }
        } catch (Exception ignored) {}
    }

    private static void scheduleApptList(Context ctx, AlarmManager am, String json, JSONArray codes) {
        try {
            JSONArray arr = new JSONArray(json);
            SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.US);
            long now = System.currentTimeMillis();

            for (int i = 0; i < arr.length(); i++) {
                JSONObject a = arr.getJSONObject(i);
                String id = a.optString("id", "");
                String date = a.optString("date", "");
                String time = a.optString("time", "09:00");
                int leadMins = a.optInt("leadMins", 120);
                if (date.isEmpty()) continue;

                Date visit = sdf.parse(date + " " + (time.length() >= 5 ? time.substring(0, 5) : "09:00"));
                if (visit == null) continue;
                long triggerAt = visit.getTime() - (leadMins * 60_000L);
                if (triggerAt <= now + 5_000L) continue;

                int reqCode = Math.abs(("appt_" + id).hashCode() % 1000000) + 2_000_000;
                Intent intent = new Intent(ctx, MedAlarmReceiver.class);
                intent.setAction(MedAlarmReceiver.ACTION_APPT_ALARM);
                intent.putExtra("title", a.optString("title", ""));
                intent.putExtra("memberName", a.optString("memberName", ""));
                intent.putExtra("time", time);
                intent.putExtra("location", a.optString("location", ""));
                intent.putExtra("lang", a.optString("lang", "ar"));
                intent.putExtra("notifId", reqCode);

                scheduleExact(ctx, am, reqCode, triggerAt, intent);
                codes.put(reqCode);
            }
        } catch (Exception ignored) {}
    }

    public static void scheduleSnooze(Context ctx, Intent srcIntent, int minutes) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        int reqCode = Math.abs(("snooze_" + srcIntent.getStringExtra("medId") + "_" + System.currentTimeMillis()).hashCode() % 900000) + 3_000_000;
        Intent next = new Intent(ctx, MedAlarmReceiver.class);
        next.setAction(MedAlarmReceiver.ACTION_MED_ALARM);
        next.putExtras(srcIntent);
        next.putExtra("notifId", reqCode);
        long triggerAt = System.currentTimeMillis() + minutes * 60_000L;
        scheduleExact(ctx, am, reqCode, triggerAt, next);
    }

    private static void scheduleExact(Context ctx, AlarmManager am, int reqCode, long triggerAt, Intent intent) {
        PendingIntent pi = PendingIntent.getBroadcast(ctx, reqCode, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent openIntent = new Intent(ctx, MainActivity.class);
        PendingIntent showPi = PendingIntent.getActivity(ctx, reqCode, openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !am.canScheduleExactAlarms()) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi);
            } else {
                // setAlarmClock wakes Doze reliably and shows alarm icon on lockscreen
                AlarmManager.AlarmClockInfo info = new AlarmManager.AlarmClockInfo(triggerAt, showPi);
                am.setAlarmClock(info, pi);
            }
        } catch (SecurityException se) {
            try { am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi); } catch (Exception ignored) {}
        }
    }

    private static Set<Integer> parseDays(JSONArray arr) {
        Set<Integer> out = new HashSet<>();
        if (arr == null || arr.length() == 0) return out;
        for (int i = 0; i < arr.length(); i++) {
            int d = arr.optInt(i, -1);
            if (d >= 0 && d <= 6) out.add(d);
        }
        return out;
    }

    private static long computeNextMedTrigger(String hhmm, Set<Integer> allowedDays, String startDate, String endDate) {
        try {
            String[] parts = hhmm.split(":");
            int hour = Integer.parseInt(parts[0]);
            int min = Integer.parseInt(parts[1]);
            SimpleDateFormat dayFmt = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
            long now = System.currentTimeMillis();

            for (int offset = 0; offset <= 14; offset++) {
                Calendar cal = Calendar.getInstance();
                cal.add(Calendar.DAY_OF_YEAR, offset);
                cal.set(Calendar.HOUR_OF_DAY, hour);
                cal.set(Calendar.MINUTE, min);
                cal.set(Calendar.SECOND, 0);
                cal.set(Calendar.MILLISECOND, 0);

                if (cal.getTimeInMillis() <= now + 1500L) continue;
                String ds = dayFmt.format(cal.getTime());
                if (!startDate.isEmpty() && ds.compareTo(startDate) < 0) continue;
                if (!endDate.isEmpty() && ds.compareTo(endDate) > 0) return -1;

                // JS Sunday=0..Saturday=6 ; Calendar.DAY_OF_WEEK Sunday=1..Saturday=7
                int jsDay = cal.get(Calendar.DAY_OF_WEEK) - 1;
                if (!allowedDays.isEmpty() && !allowedDays.contains(jsDay)) continue;
                return cal.getTimeInMillis();
            }
        } catch (Exception ignored) {}
        return -1;
    }

    private static String timeToSlot(String tm) {
        try {
            int h = Integer.parseInt(tm.substring(0, 2));
            if (h >= 5 && h < 12) return "morning";
            if (h >= 12 && h < 17) return "afternoon";
            if (h >= 17 && h < 21) return "evening";
        } catch (Exception ignored) {}
        return "night";
    }
}
