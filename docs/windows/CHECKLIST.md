# Windows Microsoft Store Pre-Submission Checklist

Verify each item before packaging with PWABuilder and submitting to Microsoft Partner Center:

- [ ] **Hosted Production HTTPS Site**: LiveConnect is deployed on HTTPS (`npm run build` + `npm start`) with a valid TLS certificate and zero mixed-content `http://` assets or API requests.
- [ ] **Real Screenshots Replaced**: The 5 placeholder files in `public/screenshots/` (`desktop-chats-1920x1080.png`, `desktop-calls-family-1920x1080.png`, `mobile-chats-1080x1920.png`, `mobile-calls-1080x1920.png`, `mobile-family-1080x1920.png`) have been replaced with real LiveConnect screenshots before final build and Store submission.
- [ ] **PWABuilder Audit Clean**: `manifest.webmanifest` passes validation (all 12 PNG icon sizes including `maskable`, `store-logo-300x300.png`, `store-logo-50x50.png`, shortcuts, screenshots, `display_override` with `window-controls-overlay`, `launch_handler`).
- [ ] **Service Worker Verified**: `public/sw.js` returns `Cache-Control: no-cache, no-store, must-revalidate`, precaches `/offline.html` + `/icons/*`, keeps push `notificationclick`, never intercepts `/api/*`, Firebase, Cloudinary, or WebRTC, and displays `/offline.html` with Retry when offline.
- [ ] **Public Privacy & Terms**: `https://<domain>/privacy` and `https://<domain>/terms` open directly with HTTP `200` and are linked from the unauthenticated login screen (`AuthPage.tsx`) without requiring login.
- [ ] **Support Email Reviewed**: Confirm `supportliveconnect@gmail.com` (in `PrivacyPolicy.tsx`, `TermsConditions.tsx`, `HelpCenter.tsx`) is your actively monitored support inbox before certification.
- [ ] **Account Deletion Tested**: Self-service deletion (`Profile -> Settings & Privacy -> Delete Account` typing `DELETE`) and `/delete-account` work end-to-end.
- [ ] **18+ Age Requirement Tested**: Signup and onboarding enforce the 18+ age check (`age >= 18` and confirmation checkbox).
- [ ] **Windows UI Checked**: Tested standalone installed window on Windows 11 with Window Controls Overlay enabled — no header controls sit behind Windows minimize/maximize/close buttons, and **"Install LiveConnect"** works in web browsers (hidden when already installed or inside Android Capacitor).
- [ ] **Demo Account Ready**: Active test account credentials provided in Microsoft Partner Center **Notes for certification**.
- [ ] **Version Format Checked**: Store MSIX version set to `1.0.0.0` (4-part numeric with `0` as the 4th segment).
- [ ] **Post-Approval Store Link**: After Microsoft Store approval, set `MICROSOFT_STORE_URL` in `src/components/auth/AuthPage.tsx` and redeploy.
