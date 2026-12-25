package com.liveconnect.app;

import android.Manifest;
import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.List;

@CapacitorPlugin(
    name = "AudioRoute",
    permissions = {
        @Permission(
            alias = "audio",
            strings = { Manifest.permission.RECORD_AUDIO }
        ),
        @Permission(
            alias = "camera",
            strings = { Manifest.permission.CAMERA }
        )
    }
)
public class AudioRoutePlugin extends Plugin {

    private AudioFocusRequest activeAudioFocusRequest = null;

    @PluginMethod
    public void ensureCallPermissions(final PluginCall call) {
        boolean needVideo = call.getBoolean("video", false);
        PermissionState audioState = getPermissionState("audio");
        PermissionState cameraState = getPermissionState("camera");

        boolean needAudioReq = audioState != PermissionState.GRANTED;
        boolean needCameraReq = needVideo && cameraState != PermissionState.GRANTED;

        if (!needAudioReq && !needCameraReq) {
            JSObject ret = new JSObject();
            ret.put("audioGranted", true);
            ret.put("cameraGranted", cameraState == PermissionState.GRANTED);
            call.resolve(ret);
            return;
        }

        if (needAudioReq && needCameraReq) {
            requestPermissionForAliases(new String[] { "audio", "camera" }, call, "callPermissionsCallback");
        } else if (needAudioReq) {
            requestPermissionForAlias("audio", call, "callPermissionsCallback");
        } else {
            requestPermissionForAlias("camera", call, "callPermissionsCallback");
        }
    }

    @PermissionCallback
    private void callPermissionsCallback(final PluginCall call) {
        PermissionState audioState = getPermissionState("audio");
        PermissionState cameraState = getPermissionState("camera");
        JSObject ret = new JSObject();
        ret.put("audioGranted", audioState == PermissionState.GRANTED);
        ret.put("cameraGranted", cameraState == PermissionState.GRANTED);
        call.resolve(ret);
    }

    @SuppressWarnings("deprecation")
    private void applyAudioRoute(AudioManager audioManager, boolean speakerOn) {
        if (audioManager == null) return;

        // Request voice communication audio focus so Android gives mic & playback priority
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (activeAudioFocusRequest == null) {
                    AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build();
                    activeAudioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                        .setAudioAttributes(attrs)
                        .setAcceptsDelayedFocusGain(false)
                        .setWillPauseWhenDucked(false)
                        .build();
                }
                audioManager.requestAudioFocus(activeAudioFocusRequest);
            } else {
                audioManager.requestAudioFocus(
                    null,
                    AudioManager.STREAM_VOICE_CALL,
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
                );
            }
        } catch (Exception ignored) {
        }

        try {
            audioManager.setMode(AudioManager.MODE_IN_COMMUNICATION);
        } catch (Exception ignored) {
        }

        try {
            audioManager.setMicrophoneMute(false);
        } catch (Exception ignored) {
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                List<AudioDeviceInfo> devices = audioManager.getAvailableCommunicationDevices();
                AudioDeviceInfo preferredDevice = null;
                AudioDeviceInfo bluetoothDevice = null;
                AudioDeviceInfo wiredDevice = null;

                int desiredType = speakerOn
                    ? AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
                    : AudioDeviceInfo.TYPE_BUILTIN_EARPIECE;

                for (AudioDeviceInfo device : devices) {
                    int type = device.getType();
                    if (type == AudioDeviceInfo.TYPE_WIRED_HEADSET || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || type == AudioDeviceInfo.TYPE_USB_HEADSET) {
                        wiredDevice = device;
                    } else if (type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || type == AudioDeviceInfo.TYPE_BLE_HEADSET) {
                        bluetoothDevice = device;
                    } else if (type == desiredType) {
                        preferredDevice = device;
                    }
                }

                AudioDeviceInfo target = preferredDevice;
                if (!speakerOn && wiredDevice != null) {
                    target = wiredDevice;
                } else if (!speakerOn && bluetoothDevice != null) {
                    target = bluetoothDevice;
                }

                if (target != null) {
                    boolean ok = audioManager.setCommunicationDevice(target);
                    if (!ok) {
                        audioManager.setSpeakerphoneOn(speakerOn);
                    }
                } else {
                    audioManager.setSpeakerphoneOn(speakerOn);
                }
                return;
            } catch (Exception ignored) {
            }
        }

        try {
            audioManager.setSpeakerphoneOn(speakerOn);
        } catch (Exception ignored) {
        }
    }

    @PluginMethod
    public void setSpeakerphoneOn(final PluginCall call) {
        try {
            final boolean on = call.getBoolean("on", true);
            final AudioManager audioManager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            if (audioManager != null) {
                applyAudioRoute(audioManager, on);
            }
            JSObject ret = new JSObject();
            ret.put("success", true);
            ret.put("speakerphoneOn", on);
            call.resolve(ret);
        } catch (Exception e) {
            JSObject ret = new JSObject();
            ret.put("success", false);
            ret.put("error", e.getMessage());
            call.resolve(ret);
        }
    }

    @SuppressWarnings("deprecation")
    @PluginMethod
    public void resetAudioMode(final PluginCall call) {
        try {
            AudioManager audioManager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            if (audioManager != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    try {
                        audioManager.clearCommunicationDevice();
                    } catch (Exception ignored) {
                    }
                }
                try {
                    audioManager.setSpeakerphoneOn(false);
                } catch (Exception ignored) {
                }
                try {
                    audioManager.setMicrophoneMute(false);
                } catch (Exception ignored) {
                }
                try {
                    audioManager.setMode(AudioManager.MODE_NORMAL);
                } catch (Exception ignored) {
                }
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        if (activeAudioFocusRequest != null) {
                            audioManager.abandonAudioFocusRequest(activeAudioFocusRequest);
                            activeAudioFocusRequest = null;
                        }
                    } else {
                        audioManager.abandonAudioFocus(null);
                    }
                } catch (Exception ignored) {
                }
            }
            JSObject ret = new JSObject();
            ret.put("success", true);
            call.resolve(ret);
        } catch (Exception e) {
            JSObject ret = new JSObject();
            ret.put("success", false);
            ret.put("error", e.getMessage());
            call.resolve(ret);
        }
    }
}
