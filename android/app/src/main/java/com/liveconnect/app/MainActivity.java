package com.liveconnect.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Bundle;
import android.view.Window;
import android.webkit.PermissionRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;

import java.util.ArrayList;
import java.util.List;

public class MainActivity extends BridgeActivity {
    private static final int WEBVIEW_MEDIA_PERMISSION_REQ_CODE = 9401;
    private PermissionRequest pendingWebViewPermissionRequest = null;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AdMobInterstitialPlugin.class);
        registerPlugin(AudioRoutePlugin.class);
        registerPlugin(PasskeyPlugin.class);
        registerPlugin(GoogleAuthPlugin.class);
        super.onCreate(savedInstanceState);

        int darkBg = Color.parseColor("#03050C");
        Window window = getWindow();
        if (window != null) {
            window.setStatusBarColor(darkBg);
            window.setNavigationBarColor(darkBg);
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
            if (controller != null) {
                controller.setAppearanceLightStatusBars(false);
                controller.setAppearanceLightNavigationBars(false);
            }
        }

        // Configure WebView for WebRTC audio/video calling while preserving Capacitor bridge features
        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            webView.setBackgroundColor(darkBg);

            WebSettings settings = webView.getSettings();
            if (settings != null) {
                // Allow incoming WebRTC call audio & video elements to autoplay without requiring extra taps
                settings.setMediaPlaybackRequiresUserGesture(false);
            }

            webView.setWebChromeClient(new BridgeWebChromeClient(this.bridge) {
                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    runOnUiThread(() -> handleWebViewPermissionRequest(request));
                }

                @Override
                public void onPermissionRequestCanceled(PermissionRequest request) {
                    if (pendingWebViewPermissionRequest == request) {
                        pendingWebViewPermissionRequest = null;
                    }
                    super.onPermissionRequestCanceled(request);
                }
            });
        }
    }

    private void handleWebViewPermissionRequest(final PermissionRequest request) {
        String[] requestedResources = request.getResources();
        if (requestedResources == null || requestedResources.length == 0) {
            request.deny();
            return;
        }

        List<String> androidPermsNeeded = new ArrayList<>();
        boolean wantsAudio = false;
        boolean wantsVideo = false;

        for (String resource : requestedResources) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                wantsAudio = true;
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                    != PackageManager.PERMISSION_GRANTED) {
                    androidPermsNeeded.add(Manifest.permission.RECORD_AUDIO);
                }
            } else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) {
                wantsVideo = true;
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                    != PackageManager.PERMISSION_GRANTED) {
                    androidPermsNeeded.add(Manifest.permission.CAMERA);
                }
            }
        }

        if (!wantsAudio && !wantsVideo) {
            try {
                request.grant(requestedResources);
            } catch (Exception ignored) {
                request.deny();
            }
            return;
        }

        if (androidPermsNeeded.isEmpty()) {
            grantApprovedWebViewResources(request);
            return;
        }

        if (pendingWebViewPermissionRequest != null) {
            try {
                pendingWebViewPermissionRequest.deny();
            } catch (Exception ignored) {
            }
        }
        pendingWebViewPermissionRequest = request;
        ActivityCompat.requestPermissions(
            this,
            androidPermsNeeded.toArray(new String[0]),
            WEBVIEW_MEDIA_PERMISSION_REQ_CODE
        );
    }

    private void grantApprovedWebViewResources(final PermissionRequest request) {
        String[] requested = request.getResources();
        List<String> approved = new ArrayList<>();
        for (String res : requested) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                    == PackageManager.PERMISSION_GRANTED) {
                    approved.add(res);
                }
            } else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                    == PackageManager.PERMISSION_GRANTED) {
                    approved.add(res);
                }
            } else {
                approved.add(res);
            }
        }

        try {
            if (approved.isEmpty()) {
                request.deny();
            } else {
                request.grant(approved.toArray(new String[0]));
            }
        } catch (Exception ignored) {
            try {
                request.deny();
            } catch (Exception ignored2) {
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(
        int requestCode,
        @NonNull String[] permissions,
        @NonNull int[] grantResults
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == WEBVIEW_MEDIA_PERMISSION_REQ_CODE) {
            final PermissionRequest pending = pendingWebViewPermissionRequest;
            pendingWebViewPermissionRequest = null;
            if (pending != null) {
                runOnUiThread(() -> grantApprovedWebViewResources(pending));
            }
        }
    }
}
