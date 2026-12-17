import React, { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { X, ShieldCheck, Lock, Eye, FileText, CheckCircle2, Users, Mail, ExternalLink } from 'lucide-react';
import { LIVECONNECT_INVITE_URL } from '@/src/lib/capacitorPlugins';

interface LegalModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: 'terms' | 'privacy';
  onAgreeAndContinue?: () => void;
}

export const LegalModal: React.FC<LegalModalProps> = ({
  isOpen,
  onClose,
  initialTab = 'terms',
  onAgreeAndContinue,
}) => {
  const [tab, setTab] = useState<'terms' | 'privacy'>(initialTab);

  useEffect(() => {
    if (isOpen) {
      setTab(initialTab);
    }
  }, [initialTab, isOpen]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-md animate-in fade-in duration-200">
      <div className="bg-white dark:bg-neutral-900 text-neutral-900 dark:text-white w-full max-w-xl rounded-3xl p-6 md:p-7 shadow-2xl border border-neutral-200 dark:border-neutral-800 flex flex-col max-h-[88vh] relative animate-in zoom-in-95 duration-150">
        {/* Top Header */}
        <div className="flex items-center justify-between pb-4 border-b border-neutral-200 dark:border-neutral-800">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-400 flex items-center justify-center">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-neutral-900 dark:text-white">
                LiveConnect Legal &amp; Safety
              </h2>
              <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                Last Updated: December 4, 2026 &middot; 18+ Platform
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close legal modal"
            className="p-2 rounded-xl text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab switch */}
        <div className="grid grid-cols-2 gap-2 my-4 p-1 rounded-2xl bg-neutral-100 dark:bg-neutral-800 text-xs font-bold">
          <button
            type="button"
            onClick={() => setTab('terms')}
            className={`py-2.5 rounded-xl transition-all cursor-pointer ${
              tab === 'terms'
                ? 'bg-white dark:bg-neutral-900 text-sky-600 dark:text-sky-400 shadow-xs'
                : 'text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200'
            }`}
          >
            Terms of Use
          </button>
          <button
            type="button"
            onClick={() => setTab('privacy')}
            className={`py-2.5 rounded-xl transition-all cursor-pointer ${
              tab === 'privacy'
                ? 'bg-white dark:bg-neutral-900 text-sky-600 dark:text-sky-400 shadow-xs'
                : 'text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200'
            }`}
          >
            Privacy Policy
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto pr-1 text-xs leading-relaxed space-y-4 text-neutral-600 dark:text-neutral-300">
          {tab === 'terms' ? (
            <>
              <div className="p-3.5 rounded-2xl bg-sky-50 dark:bg-sky-950/35 border border-sky-200 dark:border-sky-800/60 text-sky-900 dark:text-sky-200 font-medium">
                By creating an account or logging into LiveConnect (via Email + Password or Google Sign-In), you confirm that you are <strong>18 years or older</strong> and agree to these Terms of Use and our Privacy Policy.
              </div>

              <div className="space-y-1.5">
                <h3 className="font-bold text-sm text-neutral-900 dark:text-white flex items-center gap-1.5">
                  <FileText className="w-4 h-4 text-sky-500 shrink-0" />
                  1. Account Registration, OTP &amp; Login Security
                </h3>
                <p>
                  New email sign-ups require verifying your email address with a 6-digit OTP code, creating a password, and completing your profile (Display Name, unique @username, Gender, Country, Phone Number, and 18+ age verification). Existing accounts may log in using their registered Email or @username and password, request a Password Reset email link, or use Continue with Google with the same Gmail address. Only <strong>one account per phone number</strong> is permitted.
                </p>
              </div>

              <div className="space-y-1.5">
                <h3 className="font-bold text-sm text-neutral-900 dark:text-white flex items-center gap-1.5">
                  <Users className="w-4 h-4 text-sky-500 shrink-0" />
                  2. Messaging, Mutual-Follow Calls &amp; Family Groups
                </h3>
                <p>
                  LiveConnect provides real-time text &amp; media messaging, 1-to-1 HD voice and video calling, Public/Private account controls, Find Friends nearby/city matching, and Family group chats (up to 5,000 members). Direct messaging and calling require mutual follows or accepted chat requests to protect users from unwanted contact.
                </p>
              </div>

              <div className="space-y-1.5">
                <h3 className="font-bold text-sm text-neutral-900 dark:text-white flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-sky-500 shrink-0" />
                  3. Community Guidelines &amp; Zero Tolerance
                </h3>
                <p>
                  We enforce zero tolerance for harassment, hate speech, explicit nudity, CSAM, scams, impersonation, automated spam, or abusive content. Violations lead to content removal, blocking, report review, and immediate permanent account suspension.
                </p>
              </div>

              <div className="space-y-1.5">
                <h3 className="font-bold text-sm text-neutral-900 dark:text-white flex items-center gap-1.5">
                  <Lock className="w-4 h-4 text-sky-500 shrink-0" />
                  4. Infrastructure, Media &amp; Third-Party Services
                </h3>
                <p>
                  LiveConnect relies on Firebase Authentication &amp; Cloud Firestore, backend APIs, Cloudinary media storage, SMTP email delivery (for sign-up OTPs and password reset links), WebRTC peer-to-peer calling, and Google AdMob or third-party ad providers (which may show ads on the call-ended screen using cookies or similar technologies, without receiving chat or personal profile data). Your use of the app is subject to standard compliance with these providers. For ad issues or questions, contact supportliveconnect@gmail.com.
                </p>
              </div>

              <div className="space-y-1.5">
                <h3 className="font-bold text-sm text-neutral-900 dark:text-white flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-sky-500 shrink-0" />
                  5. Account &amp; Data Deletion
                </h3>
                <p>
                  You remain in control of your account and may permanently delete your profile, chats, and personal data at any time through Settings &rarr; Delete Account or our self-service deletion portal.
                </p>
              </div>
            </>
          ) : (
            <>
              <div className="p-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 font-medium">
                <strong>Our Privacy Pledge:</strong> LiveConnect never sells your personal identity, phone number, email address, or private chat history to third parties.
              </div>

              <div className="space-y-1.5">
                <h3 className="font-bold text-sm text-neutral-900 dark:text-white flex items-center gap-1.5">
                  <Eye className="w-4 h-4 text-emerald-500 shrink-0" />
                  1. Information We Collect &amp; Keep Private
                </h3>
                <p>
                  We collect your email address, salted password hash (for email/password accounts) or Google sign-in token, Display Name, unique @username, optional profile photo, Gender, Country, and Bio. Your <strong>18+ age</strong> and <strong>phone number (stored with a cryptographic HMAC hash)</strong> are kept strictly private for age eligibility, one-account-per-phone anti-abuse enforcement, and optional friend matching.
                </p>
              </div>

              <div className="space-y-1.5">
                <h3 className="font-bold text-sm text-neutral-900 dark:text-white flex items-center gap-1.5">
                  <Mail className="w-4 h-4 text-emerald-500 shrink-0" />
                  2. Sign-Up OTP, Password Resets &amp; Location
                </h3>
                <p>
                  During email sign-up, your 6-digit OTP is stored only as an expiring cryptographic HMAC hash (valid for 10 minutes) and cleared after verification. Password reset requests send a secure one-time link to your registered email. Optional Find Friends features may use coarse IP-based or browser-permitted city coordinates—exact street addresses are never collected or displayed.
                </p>
              </div>

              <div className="space-y-1.5">
                <h3 className="font-bold text-sm text-neutral-900 dark:text-white flex items-center gap-1.5">
                  <Lock className="w-4 h-4 text-emerald-500 shrink-0" />
                  3. Messages, Media &amp; Unrecorded WebRTC Calls
                </h3>
                <p>
                  All app traffic uses HTTPS/TLS encryption. Direct and Family messages are protected by server authorization and Firestore security rules, while shared media is hosted securely on Cloudinary. Live 1-to-1 WebRTC voice and video streams flow directly peer-to-peer with DTLS/SRTP encryption and are <strong>never recorded or stored</strong> by LiveConnect.
                </p>
              </div>

              <div className="space-y-1.5">
                <h3 className="font-bold text-sm text-neutral-900 dark:text-white flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
                  4. Advertising, Controls &amp; Permanent Deletion
                </h3>
                <p>
                  LiveConnect may show third-party ads on the post-call (&quot;Call ended&quot;) screen (or via Google AdMob in mobile builds). Ad providers may use cookies or similar technologies to deliver and measure ads, while no chat content or personal profile data is shared with advertisers. For ad inquiries, contact supportliveconnect@gmail.com or Help Center &rarr; Contact Support. Inside LiveConnect, you can also toggle Private Account mode, manage Find Friends visibility, block or report users, and permanently erase your account at any time.
                </p>
              </div>
            </>
          )}

          <div className="pt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-400 border-t border-neutral-200 dark:border-neutral-800">
            <span>
              Questions? Contact{' '}
              <a
                href="mailto:supportliveconnect@gmail.com"
                className="text-sky-600 dark:text-sky-400 hover:underline font-medium"
              >
                supportliveconnect@gmail.com
              </a>
            </span>
            <div className="flex items-center gap-3">
              <a
                href={Capacitor.isNativePlatform() ? `${LIVECONNECT_INVITE_URL}/terms` : '/terms'}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400 hover:underline font-semibold"
              >
                <span>Full Terms</span>
                <ExternalLink className="w-3 h-3" />
              </a>
              <a
                href={Capacitor.isNativePlatform() ? `${LIVECONNECT_INVITE_URL}/privacy` : '/privacy'}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400 hover:underline font-semibold"
              >
                <span>Full Privacy</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          </div>
        </div>

        {/* Footer Action */}
        <div className="pt-4 mt-2 border-t border-neutral-200 dark:border-neutral-800 flex items-center justify-end gap-2">
          {onAgreeAndContinue ? (
            <button
              type="button"
              onClick={() => {
                onAgreeAndContinue();
                onClose();
              }}
              className="w-full py-3 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-bold text-xs shadow-md shadow-sky-600/20 transition-all active:scale-[0.99] cursor-pointer"
            >
              Agree &amp; Continue
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="w-full py-2.5 rounded-xl bg-neutral-900 dark:bg-neutral-800 hover:bg-neutral-800 dark:hover:bg-neutral-700 text-white font-bold text-xs transition-colors cursor-pointer"
            >
              Close
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

