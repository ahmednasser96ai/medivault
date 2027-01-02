package com.medivault.family;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Persists medication alarms, appointment alarms, and notification-checked
 * dose logs across app kills and device reboots.
 */
public class AlarmStore {
    private static final String PREF = "medivault_alarms_v2";
    private static final String KEY_MEDS = "med_alarms_json";
    private static final String KEY_APPTS = "appt_alarms_json";
    private static final String KEY_REQ_CODES = "req_codes_json";
    private static final String KEY_PENDING_TAKEN = "pending_taken_json";

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREF, Context.MODE_PRIVATE);
    }

    public static void saveMedAlarms(Context ctx, String json) {
        prefs(ctx).edit().putString(KEY_MEDS, json != null ? json : "[]").apply();
    }

    public static String getMedAlarms(Context ctx) {
        return prefs(ctx).getString(KEY_MEDS, "[]");
    }

    public static void saveApptAlarms(Context ctx, String json) {
        prefs(ctx).edit().putString(KEY_APPTS, json != null ? json : "[]").apply();
    }

    public static String getApptAlarms(Context ctx) {
        return prefs(ctx).getString(KEY_APPTS, "[]");
    }

    public static void saveRequestCodes(Context ctx, JSONArray codes) {
        prefs(ctx).edit().putString(KEY_REQ_CODES, codes.toString()).apply();
    }

    public static JSONArray getRequestCodes(Context ctx) {
        try {
            return new JSONArray(prefs(ctx).getString(KEY_REQ_CODES, "[]"));
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    public static void addPendingTaken(Context ctx, String medId, String slot, String dateStr) {
        try {
            JSONArray arr = new JSONArray(prefs(ctx).getString(KEY_PENDING_TAKEN, "[]"));
            JSONObject obj = new JSONObject();
            obj.put("medId", medId);
            obj.put("slot", slot);
            obj.put("date", dateStr);
            arr.put(obj);
            prefs(ctx).edit().putString(KEY_PENDING_TAKEN, arr.toString()).apply();
        } catch (Exception ignored) {}
    }

    public static String consumePendingTaken(Context ctx) {
        String data = prefs(ctx).getString(KEY_PENDING_TAKEN, "[]");
        prefs(ctx).edit().putString(KEY_PENDING_TAKEN, "[]").apply();
        return data;
    }

    public static void clearAll(Context ctx) {
        prefs(ctx).edit().clear().apply();
    }
}
