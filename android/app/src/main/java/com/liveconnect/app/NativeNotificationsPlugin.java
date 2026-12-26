package com.liveconnect.app;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "NativeNotifications")
public class NativeNotificationsPlugin extends Plugin {

    private static final int CALL_NOTIFICATION_BASE_ID = 91000;
    private static final int CALL_NOTIFICATION_MAX_ID = 91999;
    private int nextAlertNotificationId = 92000;
    private int nextCallNotificationId = CALL_NOTIFICATION_BASE_ID;
    private final java.util.Map<Integer, String> activeCallNotifications = new java.util.HashMap<>();

    private String getChannelId(boolean isCall, boolean playSound, boolean vibrate) {
        String prefix = isCall ? "liveconnect_calls_" : "liveconnect_alerts_";
        String suffix = (playSound ? "s" : "") + (vibrate ? "v" : "");
        if (suffix.isEmpty()) suffix = "silent";
        return prefix + suffix + "_v2";
    }

    private void ensureChannel(NotificationManager nm, boolean isCall, boolean playSound, boolean vibrate) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || nm == null) {
            return;
        }

        String channelId = getChannelId(isCall, playSound, vibrate);
        if (nm.getNotificationChannel(channelId) != null) {
            return;
        }

        String channelName = isCall ? "Incoming Calls" : "Messages & Friend Alerts";
        if (!playSound && !vibrate) {
            channelName += " (Silent)";
        } else if (!playSound) {
            channelName += " (Vibrate Only)";
        } else if (!vibrate) {
            channelName += " (Sound Only)";
        }

        NotificationChannel channel = new NotificationChannel(
            channelId,
            channelName,
            NotificationManager.IMPORTANCE_HIGH
        );
        channel.setDescription(isCall
            ? "Alerts for incoming voice and video calls"
            : "Alerts for new messages, friend requests, and updates");
        channel.setLockscreenVisibility(android.app.Notification.VISIBILITY_PUBLIC);
        channel.enableLights(true);

        if (playSound) {
            String rawName = isCall ? "liveconnect_ringtone" : "liveconnect_notify";
            Uri soundUri = Uri.parse("android.resource://" + getContext().getPackageName() + "/raw/" + rawName);
            AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(isCall ? AudioAttributes.USAGE_NOTIFICATION_RINGTONE : AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
            channel.setSound(soundUri, attrs);
        } else {
            channel.setSound(null, null);
        }

        if (vibrate) {
            channel.enableVibration(true);
            channel.setVibrationPattern(isCall
                ? new long[] { 0, 500, 300, 500 }
                : new long[] { 0, 140, 70, 140 });
        } else {
            channel.enableVibration(false);
        }

        nm.createNotificationChannel(channel);
    }

    @SuppressWarnings("deprecation")
    private Vibrator getVibrator() {
        Context ctx = getContext();
        if (ctx == null) return null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            VibratorManager vm = (VibratorManager) ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
            return vm != null ? vm.getDefaultVibrator() : null;
        }
        return (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
    }

    @PluginMethod
    public void showNotification(final PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.resolve(new JSObject().put("shown", false));
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
                call.resolve(new JSObject().put("shown", false).put("reason", "permission_denied"));
                return;
            }
        }

        String title = call.getString("title", "LiveConnect");
        String body = call.getString("body", "");
        String category = call.getString("category", "message");
        boolean isCall = "call".equals(category);
        boolean playSound = call.getBoolean("playSound", true);
        boolean vibrate = call.getBoolean("vibrate", true);
        String tag = call.getString("tag", null);

        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) {
            call.resolve(new JSObject().put("shown", false));
            return;
        }

        ensureChannel(nm, isCall, playSound, vibrate);
        String channelId = getChannelId(isCall, playSound, vibrate);

        Intent launchIntent = new Intent(ctx, MainActivity.class);
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (tag != null) {
            launchIntent.putExtra("notification_tag", tag);
        }

        int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(ctx, isCall ? 1001 : 1002, launchIntent, pendingFlags);

        int iconRes = R.drawable.ic_stat_liveconnect;
        if (iconRes == 0) {
            iconRes = ctx.getApplicationInfo().icon;
        }
        if (iconRes == 0) {
            iconRes = android.R.drawable.sym_def_app_icon;
        }

        NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, channelId)
            .setSmallIcon(iconRes)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(!isCall)
            .setOngoing(isCall)
            .setContentIntent(contentIntent)
            .setCategory(isCall
                ? NotificationCompat.CATEGORY_CALL
                : ("friend".equals(category) ? NotificationCompat.CATEGORY_SOCIAL : NotificationCompat.CATEGORY_MESSAGE));

        if (!playSound && !vibrate) {
            builder.setSilent(true);
        }

        int notifId;
        if (isCall) {
            if (tag != null) {
                notifId = CALL_NOTIFICATION_BASE_ID + Math.abs(tag.hashCode() % 900);
            } else {
                notifId = nextCallNotificationId++;
                if (nextCallNotificationId > CALL_NOTIFICATION_MAX_ID) {
                    nextCallNotificationId = CALL_NOTIFICATION_BASE_ID;
                }
            }
            synchronized (activeCallNotifications) {
                activeCallNotifications.put(notifId, tag);
            }
        } else {
            if (tag != null) {
                notifId = 92000 + Math.abs(tag.hashCode() % 7000);
            } else {
                notifId = nextAlertNotificationId++;
                if (nextAlertNotificationId > 99999) {
                    nextAlertNotificationId = 92000;
                }
            }
        }

        if (tag != null) {
            nm.notify(tag, notifId, builder.build());
        } else {
            nm.notify(notifId, builder.build());
        }

        JSObject ret = new JSObject();
        ret.put("shown", true);
        ret.put("id", notifId);
        call.resolve(ret);
    }

    @PluginMethod
    public void cancelCallNotifications(final PluginCall call) {
        Context ctx = getContext();
        if (ctx != null) {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                synchronized (activeCallNotifications) {
                    for (java.util.Map.Entry<Integer, String> entry : activeCallNotifications.entrySet()) {
                        if (entry.getValue() != null) {
                            nm.cancel(entry.getValue(), entry.getKey());
                        } else {
                            nm.cancel(entry.getKey());
                        }
                    }
                    activeCallNotifications.clear();
                }
                for (int id = CALL_NOTIFICATION_BASE_ID; id <= CALL_NOTIFICATION_MAX_ID; id++) {
                    nm.cancel(id);
                }
            }
        }
        call.resolve(new JSObject().put("cancelled", true));
    }

    @SuppressWarnings("deprecation")
    @PluginMethod
    public void vibratePattern(final PluginCall call) {
        try {
            Vibrator vibrator = getVibrator();
            if (vibrator == null || !vibrator.hasVibrator()) {
                call.resolve(new JSObject().put("vibrated", false));
                return;
            }

            JSArray arr = call.getArray("pattern");
            long[] pattern;
            if (arr != null && arr.length() > 0) {
                pattern = new long[arr.length()];
                for (int i = 0; i < arr.length(); i++) {
                    pattern[i] = arr.getLong(i);
                }
            } else {
                pattern = new long[] { 0, 140, 70, 140 };
            }

            int repeat = call.getInt("repeat", -1);

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(VibrationEffect.createWaveform(pattern, repeat));
            } else {
                vibrator.vibrate(pattern, repeat);
            }

            call.resolve(new JSObject().put("vibrated", true));
        } catch (Exception e) {
            call.resolve(new JSObject().put("vibrated", false).put("error", e.getMessage()));
        }
    }

    @PluginMethod
    public void stopVibration(final PluginCall call) {
        try {
            Vibrator vibrator = getVibrator();
            if (vibrator != null) {
                vibrator.cancel();
            }
        } catch (Exception ignored) {
        }
        call.resolve(new JSObject().put("stopped", true));
    }
}
