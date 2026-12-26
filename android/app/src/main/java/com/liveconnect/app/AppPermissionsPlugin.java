package com.liveconnect.app;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(
    name = "AppPermissions",
    permissions = {
        @Permission(
            alias = "microphone",
            strings = { Manifest.permission.RECORD_AUDIO }
        ),
        @Permission(
            alias = "camera",
            strings = { Manifest.permission.CAMERA }
        ),
        @Permission(
            alias = "contacts",
            strings = { Manifest.permission.READ_CONTACTS }
        ),
        @Permission(
            alias = "location",
            strings = { Manifest.permission.ACCESS_COARSE_LOCATION }
        ),
        @Permission(
            alias = "notifications",
            strings = { Manifest.permission.POST_NOTIFICATIONS }
        ),
        @Permission(
            alias = "bluetooth",
            strings = { Manifest.permission.BLUETOOTH_CONNECT }
        )
    }
)
public class AppPermissionsPlugin extends Plugin {

    private String resolveAliasState(String alias) {
        if ("notifications".equals(alias) && Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return "granted";
        }
        if ("bluetooth".equals(alias) && Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            return "granted";
        }

        String manifestPerm = getManifestPermissionForAlias(alias);
        if (manifestPerm != null && ContextCompat.checkSelfPermission(getContext(), manifestPerm) == PackageManager.PERMISSION_GRANTED) {
            return "granted";
        }

        PermissionState state = getPermissionState(alias);
        if (state == PermissionState.GRANTED) {
            return "granted";
        }
        if (state == PermissionState.DENIED) {
            return "denied";
        }
        return "prompt";
    }

    private String getManifestPermissionForAlias(String alias) {
        switch (alias) {
            case "microphone":
                return Manifest.permission.RECORD_AUDIO;
            case "camera":
                return Manifest.permission.CAMERA;
            case "contacts":
                return Manifest.permission.READ_CONTACTS;
            case "location":
                return Manifest.permission.ACCESS_COARSE_LOCATION;
            case "notifications":
                return Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                    ? Manifest.permission.POST_NOTIFICATIONS
                    : null;
            case "bluetooth":
                return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                    ? Manifest.permission.BLUETOOTH_CONNECT
                    : null;
            default:
                return null;
        }
    }

    private JSObject buildStatusMap() {
        JSObject status = new JSObject();
        status.put("notifications", resolveAliasState("notifications"));
        status.put("microphone", resolveAliasState("microphone"));
        status.put("camera", resolveAliasState("camera"));
        status.put("contacts", resolveAliasState("contacts"));
        status.put("location", resolveAliasState("location"));
        status.put("bluetooth", resolveAliasState("bluetooth"));
        return status;
    }

    @PluginMethod
    public void checkAllPermissions(final PluginCall call) {
        call.resolve(buildStatusMap());
    }

    @PluginMethod
    public void requestAllPermissions(final PluginCall call) {
        List<String> toRequest = new ArrayList<>();
        String[] aliases = new String[] {
            "notifications",
            "microphone",
            "camera",
            "contacts",
            "location",
            "bluetooth"
        };

        for (String alias : aliases) {
            if (!"granted".equals(resolveAliasState(alias))) {
                if ("notifications".equals(alias) && Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                    continue;
                }
                if ("bluetooth".equals(alias) && Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
                    continue;
                }
                toRequest.add(alias);
            }
        }

        if (toRequest.isEmpty()) {
            call.resolve(buildStatusMap());
            return;
        }

        requestPermissionForAliases(
            toRequest.toArray(new String[0]),
            call,
            "allPermissionsCallback"
        );
    }

    @PermissionCallback
    private void allPermissionsCallback(final PluginCall call) {
        call.resolve(buildStatusMap());
    }

    @PluginMethod
    public void requestSinglePermission(final PluginCall call) {
        String alias = call.getString("permission", "");
        if (alias == null || alias.trim().isEmpty()) {
            call.reject("permission is required");
            return;
        }

        if ("granted".equals(resolveAliasState(alias))) {
            JSObject ret = new JSObject();
            ret.put("status", "granted");
            ret.put("all", buildStatusMap());
            call.resolve(ret);
            return;
        }

        if ("notifications".equals(alias) && Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            JSObject ret = new JSObject();
            ret.put("status", "granted");
            ret.put("all", buildStatusMap());
            call.resolve(ret);
            return;
        }

        if ("bluetooth".equals(alias) && Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            JSObject ret = new JSObject();
            ret.put("status", "granted");
            ret.put("all", buildStatusMap());
            call.resolve(ret);
            return;
        }

        requestPermissionForAlias(alias, call, "singlePermissionCallback");
    }

    @PermissionCallback
    private void singlePermissionCallback(final PluginCall call) {
        String alias = call.getString("permission", "");
        JSObject ret = new JSObject();
        ret.put("status", resolveAliasState(alias));
        ret.put("all", buildStatusMap());
        call.resolve(ret);
    }

    @PluginMethod
    public void openAppSettings(final PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            Uri uri = Uri.fromParts("package", getContext().getPackageName(), null);
            intent.setData(uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
        } catch (Exception e) {
            JSObject ret = new JSObject();
            ret.put("opened", false);
            ret.put("error", e.getMessage());
            call.resolve(ret);
        }
    }
}
