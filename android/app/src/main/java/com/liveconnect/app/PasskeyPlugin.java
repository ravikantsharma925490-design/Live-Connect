package com.liveconnect.app;

import android.app.Activity;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;
import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import androidx.credentials.CreateCredentialResponse;
import androidx.credentials.CreatePublicKeyCredentialRequest;
import androidx.credentials.CreatePublicKeyCredentialResponse;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.GetPublicKeyCredentialOption;
import androidx.credentials.PublicKeyCredential;
import androidx.credentials.exceptions.CreateCredentialCancellationException;
import androidx.credentials.exceptions.CreateCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.security.MessageDigest;

@CapacitorPlugin(name = "Passkey")
public class PasskeyPlugin extends Plugin {

    @PluginMethod
    public void isSupported(final PluginCall call) {
        JSObject ret = new JSObject();
        boolean supported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P;
        ret.put("supported", supported);
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        call.resolve(ret);
    }

    @PluginMethod
    public void getDeviceInfo(final PluginCall call) {
        String manufacturer = Build.MANUFACTURER != null ? Build.MANUFACTURER.trim() : "";
        String model = Build.MODEL != null ? Build.MODEL.trim() : "";
        String deviceName = model;
        if (!manufacturer.isEmpty() && !model.toLowerCase().startsWith(manufacturer.toLowerCase())) {
            String capMfg = manufacturer.substring(0, 1).toUpperCase() + manufacturer.substring(1);
            deviceName = capMfg + " " + model;
        }
        if (deviceName.isEmpty()) {
            deviceName = "Android Device";
        }
        JSObject ret = new JSObject();
        ret.put("manufacturer", manufacturer);
        ret.put("model", model);
        ret.put("deviceName", deviceName);
        ret.put("platform", "android");
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        call.resolve(ret);
    }

    @PluginMethod
    public void getSigningFingerprint(final PluginCall call) {
        try {
            PackageManager pm = getContext().getPackageManager();
            String pkgName = getContext().getPackageName();
            Signature[] signatures = null;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageInfo info = pm.getPackageInfo(pkgName, PackageManager.GET_SIGNING_CERTIFICATES);
                if (info.signingInfo != null) {
                    if (info.signingInfo.hasMultipleSigners()) {
                        signatures = info.signingInfo.getApkContentsSigners();
                    } else {
                        signatures = info.signingInfo.getSigningCertificateHistory();
                    }
                }
            } else {
                @SuppressWarnings("deprecation")
                PackageInfo info = pm.getPackageInfo(pkgName, PackageManager.GET_SIGNATURES);
                signatures = info.signatures;
            }

            if (signatures == null || signatures.length == 0) {
                call.reject("Signing certificate not found.");
                return;
            }

            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(signatures[0].toByteArray());
            StringBuilder hex = new StringBuilder();
            for (int i = 0; i < digest.length; i++) {
                if (i > 0) hex.append(':');
                hex.append(String.format("%02X", digest[i]));
            }

            JSObject ret = new JSObject();
            ret.put("fingerprint", hex.toString());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not read signing fingerprint: " + e.getMessage());
        }
    }

    @PluginMethod
    public void createPasskey(final PluginCall call) {
        String optionsJson = call.getString("optionsJson");
        if (optionsJson == null || optionsJson.trim().isEmpty()) {
            JSObject optObj = call.getObject("options");
            if (optObj != null) {
                optionsJson = optObj.toString();
            }
        }
        if (optionsJson == null || optionsJson.trim().isEmpty()) {
            call.reject("Passkey registration options are required.");
            return;
        }

        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Android activity is not available.");
            return;
        }

        try {
            CredentialManager credentialManager = CredentialManager.create(activity);
            CreatePublicKeyCredentialRequest request = new CreatePublicKeyCredentialRequest(optionsJson);
            credentialManager.createCredentialAsync(
                activity,
                request,
                null,
                ContextCompat.getMainExecutor(getContext()),
                new CredentialManagerCallback<CreateCredentialResponse, CreateCredentialException>() {
                    @Override
                    public void onResult(@NonNull CreateCredentialResponse result) {
                        if (result instanceof CreatePublicKeyCredentialResponse) {
                            String responseJson = ((CreatePublicKeyCredentialResponse) result).getRegistrationResponseJson();
                            JSObject ret = new JSObject();
                            ret.put("responseJson", responseJson);
                            call.resolve(ret);
                        } else {
                            call.reject("Unexpected passkey response type from device.");
                        }
                    }

                    @Override
                    public void onError(@NonNull CreateCredentialException e) {
                        if (e instanceof CreateCredentialCancellationException) {
                            call.reject("Passkey setup was cancelled.", "CANCELLED");
                            return;
                        }
                        CharSequence msg = e.getErrorMessage();
                        call.reject(
                            msg != null && msg.length() > 0
                                ? msg.toString()
                                : "Could not create passkey on this device. Make sure screen lock and Google Play services are enabled.",
                            e.getType()
                        );
                    }
                }
            );
        } catch (Exception e) {
            call.reject("Passkey setup failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void getPasskey(final PluginCall call) {
        String optionsJson = call.getString("optionsJson");
        if (optionsJson == null || optionsJson.trim().isEmpty()) {
            JSObject optObj = call.getObject("options");
            if (optObj != null) {
                optionsJson = optObj.toString();
            }
        }
        if (optionsJson == null || optionsJson.trim().isEmpty()) {
            call.reject("Passkey sign-in options are required.");
            return;
        }

        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Android activity is not available.");
            return;
        }

        try {
            CredentialManager credentialManager = CredentialManager.create(activity);
            GetPublicKeyCredentialOption option = new GetPublicKeyCredentialOption(optionsJson);
            GetCredentialRequest request = new GetCredentialRequest.Builder()
                .addCredentialOption(option)
                .build();

            credentialManager.getCredentialAsync(
                activity,
                request,
                null,
                ContextCompat.getMainExecutor(getContext()),
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override
                    public void onResult(@NonNull GetCredentialResponse result) {
                        Credential credential = result.getCredential();
                        if (credential instanceof PublicKeyCredential) {
                            String responseJson = ((PublicKeyCredential) credential).getAuthenticationResponseJson();
                            JSObject ret = new JSObject();
                            ret.put("responseJson", responseJson);
                            call.resolve(ret);
                        } else {
                            call.reject("Unexpected credential returned from device.");
                        }
                    }

                    @Override
                    public void onError(@NonNull GetCredentialException e) {
                        if (e instanceof GetCredentialCancellationException) {
                            call.reject("Passkey sign-in was cancelled.", "CANCELLED");
                            return;
                        }
                        CharSequence msg = e.getErrorMessage();
                        call.reject(
                            msg != null && msg.length() > 0
                                ? msg.toString()
                                : "No matching passkey found on this device.",
                            e.getType()
                        );
                    }
                }
            );
        } catch (Exception e) {
            call.reject("Passkey sign-in failed: " + e.getMessage());
        }
    }
}
