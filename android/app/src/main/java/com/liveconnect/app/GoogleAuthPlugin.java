package com.liveconnect.app;

import android.app.Activity;
import android.os.Bundle;
import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import androidx.credentials.ClearCredentialStateRequest;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.ClearCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import com.google.android.libraries.identity.googleid.GoogleIdTokenParsingException;

@CapacitorPlugin(name = "GoogleAuth")
public class GoogleAuthPlugin extends Plugin {

    @PluginMethod
    public void signIn(final PluginCall call) {
        final String serverClientId = call.getString("serverClientId");
        if (serverClientId == null || serverClientId.trim().isEmpty()) {
            call.reject("Missing Google Web Client ID (serverClientId).", "CONFIG_ERROR");
            return;
        }

        final Activity activity = getActivity();
        if (activity == null) {
            call.reject("Android activity is not available.", "NO_ACTIVITY");
            return;
        }

        try {
            GetSignInWithGoogleOption signInOption = new GetSignInWithGoogleOption.Builder(serverClientId.trim())
                .build();

            GetCredentialRequest request = new GetCredentialRequest.Builder()
                .addCredentialOption(signInOption)
                .build();

            CredentialManager credentialManager = CredentialManager.create(activity);
            credentialManager.getCredentialAsync(
                activity,
                request,
                null,
                ContextCompat.getMainExecutor(getContext()),
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override
                    public void onResult(@NonNull GetCredentialResponse result) {
                        Credential credential = result.getCredential();
                        if (credential instanceof CustomCredential &&
                            GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
                            try {
                                Bundle data = credential.getData();
                                GoogleIdTokenCredential googleCred = GoogleIdTokenCredential.createFrom(data);
                                JSObject ret = new JSObject();
                                ret.put("idToken", googleCred.getIdToken());
                                ret.put("email", googleCred.getId());
                                if (googleCred.getDisplayName() != null) {
                                    ret.put("displayName", googleCred.getDisplayName());
                                }
                                if (googleCred.getProfilePictureUri() != null) {
                                    ret.put("profilePictureUri", googleCred.getProfilePictureUri().toString());
                                }
                                call.resolve(ret);
                            } catch (GoogleIdTokenParsingException e) {
                                call.reject("Invalid Google ID token received: " + e.getMessage(), "PARSE_ERROR");
                            }
                        } else {
                            call.reject("Unexpected credential type returned by Google.", "UNEXPECTED_CREDENTIAL");
                        }
                    }

                    @Override
                    public void onError(@NonNull GetCredentialException e) {
                        if (e instanceof GetCredentialCancellationException) {
                            call.reject("Google sign-in was cancelled.", "CANCELLED");
                            return;
                        }
                        if (e instanceof NoCredentialException) {
                            call.reject(
                                "No Google account available on this device or app SHA-1 is not registered in Firebase.",
                                "NO_CREDENTIAL"
                            );
                            return;
                        }
                        CharSequence msg = e.getErrorMessage();
                        call.reject(
                            msg != null && msg.length() > 0
                                ? msg.toString()
                                : "Google sign-in failed. Make sure Google Play services is updated and the app SHA-1 is registered in Firebase.",
                            e.getType()
                        );
                    }
                }
            );
        } catch (Exception e) {
            call.reject("Failed to launch native Google sign-in: " + e.getMessage(), "LAUNCH_ERROR");
        }
    }

    @PluginMethod
    public void signOut(final PluginCall call) {
        final Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        try {
            CredentialManager credentialManager = CredentialManager.create(activity);
            credentialManager.clearCredentialStateAsync(
                new ClearCredentialStateRequest(),
                null,
                ContextCompat.getMainExecutor(getContext()),
                new CredentialManagerCallback<Void, ClearCredentialException>() {
                    @Override
                    public void onResult(Void unused) {
                        call.resolve();
                    }

                    @Override
                    public void onError(@NonNull ClearCredentialException e) {
                        call.resolve();
                    }
                }
            );
        } catch (Exception e) {
            call.resolve();
        }
    }
}
