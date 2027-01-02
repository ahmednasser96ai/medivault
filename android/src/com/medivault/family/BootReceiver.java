package com.medivault.family;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/**
 * Restores all scheduled medication & appointment alarms after verified
 * system broadcasts (reboot, clock/timezone change, or package upgrade).
 */
public class BootReceiver extends BroadcastReceiver {
    private static final Set<String> ALLOWED_ACTIONS = new HashSet<>(Arrays.asList(
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_LOCKED_BOOT_COMPLETED,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED,
            Intent.ACTION_MY_PACKAGE_REPLACED
    ));

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        if (!ALLOWED_ACTIONS.contains(intent.getAction())) return;
        AlarmScheduler.rescheduleAll(context);
    }
}
