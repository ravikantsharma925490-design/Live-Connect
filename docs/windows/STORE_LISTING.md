# Microsoft Store Listing Copy & Metadata — LiveConnect

All copy below accurately describes features verified in the LiveConnect codebase.

---

## 1. Basic Store Metadata

- **App Name**: `LiveConnect`
- **Category**: `Social` *(Secondary / Subcategory if asked: Communication)*
- **Privacy Policy URL**: `https://<YOUR_LIVE_DOMAIN>/privacy`
- **Terms of Use URL**: `https://<YOUR_LIVE_DOMAIN>/terms`
- **Support Contact Email**: `supportliveconnect@gmail.com` *(update in `src/components/legal/PrivacyPolicy.tsx` & `TermsConditions.tsx` if you use another support address)*
- **What's New in Version 1.0**:
  `Initial Windows release of LiveConnect featuring real-time 1-to-1 messaging, HD peer-to-peer audio and video calls, Family Groups, profile QR code sharing, and account security with passkeys and 2-step verification.`

---

## 2. Short Description (under 100 characters)

`Real-time 1-to-1 chat, HD audio & video calls, and private Family Groups on desktop and web.`
*(92 characters)*

---

## 3. Full Description

Stay connected with friends and family through fast, real-time messaging and crystal-clear audio and video calls in a clean Windows desktop experience.

Key Features:
• Real-Time 1-to-1 Messaging: Instant text chats with typing indicators, read receipts, message replies, reactions, forwarding, custom chat bubbles, chat themes, and disappearing message timers.
• HD Audio & Video Calls: Direct peer-to-peer WebRTC voice and video calling with camera switching, mute controls, device hardware diagnostics, and a dedicated Call History view. Live calls are never recorded on servers.
• Family Groups (up to 5,000 Members): Create or join private Family spaces using invite codes or shareable links, organize members with relation tags, post pinned announcements, and share "I'm Safe" check-ins.
• Find Friends & QR Profile Share: Discover people by username, optional city/region match, or in-memory contact matching. Share your unique User ID link or scannable QR code without exposing private contact details.
• Privacy Controls & Official Updates: Toggle Private Account mode to require follow approval before messaging, block or report users, and receive verified announcements in Official LiveConnect Chat.
• Strong Account Security: Protect your account with 2-step verification, passkeys, backup recovery codes, active device management, and real-time security alerts.
• Personalized Experience: Switch between Light and Dark themes, choose from 106+ languages, and apply for blue verified profile badges.

Note: LiveConnect requires an active internet connection and is intended strictly for adults aged 18 and older.

---

## 4. Search Keywords (Max 7)

1. `chat`
2. `video call`
3. `audio call`
4. `messaging`
5. `family group`
6. `voice call`
7. `social`

---

## 5. Age Rating Questionnaire Guide (18+)

Microsoft Partner Center uses IARC / Microsoft Store age rating questions. Answer truthfully based on LiveConnect's actual behavior:

1. **User-to-User Communication / Online Interaction**: **Yes** (unmoderated 1-to-1 text, media sharing, Family Group chat, and audio/video calls; reporting, blocking, and moderation queues exist).
2. **Age Gate Enforced**: LiveConnect enforces a **18+ minimum age requirement** across account signup (`AuthPage`), Google onboarding (`OnboardingScreen`), profile completion (`CompleteProfileModal`), and backend validation (`server.ts`). Select **18+ / Adults Only** restriction where applicable in Partner Center **Properties -> Age ratings** notes.
3. **Personal Data / Location / Contacts**: Optional coarse city/region matching and optional contact phone-hash matching (all disclosed in `/privacy`).
4. **Ads**: Disclose Google AdMob on Android / web if active in your deployment (`PrivacyPolicy` Section 14).
5. **Reviewer Test Credentials**: Provide a working demo account (username/email + password with pre-completed 18+ profile) in **Partner Center -> Notes for certification** so reviewers can sign in and inspect messaging, calls, Family Groups, and Settings -> Delete Account without friction.

---

## 6. Microsoft Store Screenshot Specifications

Before submitting, capture **real screenshots** of the running Windows app (replacing the placeholder PNGs in `public/screenshots/` as well):

- **Format**: `.png` (no alpha transparency issues, clean full-screen desktop/window capture)
- **Desktop / Wide Size**: Minimum `1366 x 768` (Recommended `1920 x 1080`, 16:9)
- **Mobile / Narrow Size (for manifest)**: `1080 x 1920` (9:16)

### Recommended Screens to Capture
1. **`desktop-chats-1920x1080.png`**: Conversations sidebar + open 1-to-1 chat showing custom chat bubbles and Official LiveConnect Chat.
2. **`desktop-calls-family-1920x1080.png`**: Active HD Video/Audio Call view or Family Group workspace with Announcements and member list.
3. **`mobile-chats-1080x1920.png`**: Mobile 1-to-1 conversation list & messaging screen.
4. **`mobile-calls-1080x1920.png`**: Calls tab & Call History screen.
5. **`mobile-family-1080x1920.png`**: Family Groups or Share Profile QR & Security Settings screen.
