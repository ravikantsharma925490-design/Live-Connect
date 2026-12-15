# Packaging LiveConnect for Microsoft Store with PWABuilder

LiveConnect is packaged for Windows 11 / Windows 10 using **PWABuilder** (`https://www.pwabuilder.com`) as a hosted Progressive Web App (`.msix` / `.msixbundle`). No Electron wrapper is used.

---

## 1. Prerequisites

1. **Live Production HTTPS URL**: Deploy your latest LiveConnect build (`npm run build` then `npm start`) to your production HTTPS domain (e.g., `https://your-liveconnect-domain.com`).
   - Verify `https://your-domain/manifest.webmanifest` returns HTTP `200` with `Content-Type: application/manifest+json`.
   - Verify `https://your-domain/sw.js` returns HTTP `200`.
   - Verify `https://your-domain/privacy` and `https://your-domain/terms` load cleanly **without logging in**.
2. **Replace Placeholder Screenshots**: Replace the 5 files inside `public/screenshots/` with real captures of the live app at exact dimensions (`1920x1080` wide x2, `1080x1920` narrow x3), rebuild (`npm run build`), and deploy **before** running PWABuilder.
3. **Microsoft Partner Center Developer Account**:
   - Register at [partner.microsoft.com](https://partner.microsoft.com) (Individual or Company account).
   - Reserve app name **LiveConnect** (or your chosen exact display name).
   - Open **Product management -> Product Identity** to retrieve the 3 identity fields below.

---

## 2. Microsoft Partner Center Identity Fields

Copy these 3 exact values from **Partner Center -> App -> Product Identity** into PWABuilder's Windows Package Options:

| Field in PWABuilder | Partner Center Location | Format Example |
|---|---|---|
| **Package / Identity Name** | Product Identity -> *Package/Identity/Name* | `12345PublisherName.LiveConnect` |
| **Publisher ID** | Product Identity -> *Package/Identity/Publisher* | `CN=XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX` |
| **Publisher Display Name** | Product Identity -> *Package/Properties/PublisherDisplayName* | `Your Verified Publisher Name` |

---

## 3. Package Version Format & Bumping

- Windows Store MSIX packages require **4-part numeric versions**: `MAJOR.MINOR.BUILD.REVISION` (e.g., `1.0.0.0`).
- **Rule for Microsoft Store**: The **4th digit (`REVISION`) is reserved by Microsoft Store and MUST stay `0`** when uploading (e.g., `1.0.0.0`, `1.0.1.0`, `1.1.0.0`).
- On every subsequent update uploaded to Partner Center, increment one of the first three parts (for example, `1.0.0.0` -> `1.0.1.0` or `1.1.0.0`).

---

## 4. Generating the Package on PWABuilder

1. Open [https://www.pwabuilder.com](https://www.pwabuilder.com) and enter your live HTTPS URL (e.g., `https://your-liveconnect-domain.com`).
2. Click **Start** and wait for the audit report card:
   - Confirm **Manifest**, **Service Worker**, and **Security (HTTPS)** all pass cleanly.
3. Click **Package For Stores**.
4. Under **Windows**, click **Generate Package** (choose Store-ready package options):
   - Paste **Package ID**, **Publisher ID**, and **Publisher Display Name** from Section 2.
   - Set **Package Version** to `1.0.0.0` and **Classic Package Version** (if requested for Windows 10) to `1.0.0.0` or lower compatible baseline.
   - Verify Manifest icon URLs and `store-logo-300x300.png` / `store-logo-50x50.png` (generated in `public/icons/`) look crisp.
5. Click **Download Package**. The downloaded `.zip` contains:
   - `*.msixbundle` / `*.msix` (Store upload package)
   - `Install.ps1` and test certificate (for local Windows sideload testing)
   - `readme.txt`

---

## 5. Domain / Identity Association File (Optional if requested by Partner Center / Edge WebView)

If Partner Center or your hosted origin verification requires Microsoft Identity Association:
1. Create `public/.well-known/microsoft-identity-association.json` with the JSON provided by Microsoft Azure / Partner Center.
2. Express (`server.ts`) is pre-configured with `dotfiles: 'allow'` on `/.well-known`, so it will be served automatically at `https://your-domain/.well-known/microsoft-identity-association.json`.

---

## 6. Testing Locally on Windows 11 Before Submission

Before uploading to Microsoft Partner Center:
1. Unzip the PWABuilder output folder on a Windows 11 PC.
2. Right-click `Install.ps1` -> **Run with PowerShell** (or run in Administrator PowerShell: `Add-AppxPackage .\YourPackage.msix`).
3. Launch **LiveConnect** from the Windows Start Menu and verify:
   - App opens standalone (and respects desktop titlebar Window Controls Overlay without clipped buttons).
   - Sign in with Email/Password, Google Sign-In, Passkey, and 2-Step Verification works.
   - Real-time chat, Family Groups, QR profile link/scanner, camera/microphone calling permissions, `/privacy`, `/terms`, and Delete Account work properly.
   - Disconnect internet and refresh to confirm `/offline.html` appears cleanly with the **Retry connection** button.

---

## 7. Upload to Microsoft Partner Center & Link Store URL

1. In Partner Center -> **Submission 1 -> Packages**, upload the Store `.msixbundle` (without the sideload `.cer`).
2. Complete **Properties**, **Age ratings (18+)**, **Store listings** (see `STORE_LISTING.md`), and **Submission options**.
3. Submit for certification.
4. Once approved and live, copy your `https://apps.microsoft.com/detail/...` URL into `MICROSOFT_STORE_URL` inside `src/components/auth/AuthPage.tsx` and redeploy so Windows visitors see **"Get it from Microsoft Store"**.
