package com.medivault.family;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

/**
 * Plays ringing alarm audio using USAGE_ALARM channel (audible even when media
 * is muted) with an automatic safety timeout and immediate stop support.
 */
public class AlarmSoundPlayer {
    private static Ringtone currentRingtone;
    private static final Handler handler = new Handler(Looper.getMainLooper());
    private static Runnable stopRunnable;

    public static synchronized void play(Context ctx, String soundType, long maxMs) {
        stop();
        try {
            int type = RingtoneManager.TYPE_ALARM;
            if ("chime".equals(soundType)) type = RingtoneManager.TYPE_NOTIFICATION;
            else if ("bell".equals(soundType)) type = RingtoneManager.TYPE_RINGTONE;

            Uri uri = RingtoneManager.getDefaultUri(type);
            if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (uri == null) return;

            Ringtone r = RingtoneManager.getRingtone(ctx.getApplicationContext(), uri);
            if (r == null) return;

            AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();
            r.setAudioAttributes(attrs);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                r.setLooping(!"chime".equals(soundType));
            }
            currentRingtone = r;
            r.play();

            stopRunnable = AlarmSoundPlayer::stop;
            handler.postDelayed(stopRunnable, maxMs > 0 ? maxMs : 45000L);
        } catch (Exception ignored) {}
    }

    public static synchronized void stop() {
        try {
            if (stopRunnable != null) {
                handler.removeCallbacks(stopRunnable);
                stopRunnable = null;
            }
            if (currentRingtone != null) {
                if (currentRingtone.isPlaying()) currentRingtone.stop();
                currentRingtone = null;
            }
        } catch (Exception ignored) {}
    }
}
