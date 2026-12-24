import React, { useState, useEffect, useRef } from 'react';
import {
  Mail,
  Phone,
  Eye,
  EyeOff,
  Fingerprint,
  Trash2,
  Plus,
  Check,
  Copy,
  Download,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Monitor,
  KeyRound,
  RefreshCw,
  Loader2,
  AlertTriangle,
  ChevronRight,
  Clock,
  MapPin,
  LogOut,
  CheckCheck,
  QrCode,
} from 'lucide-react';
import QRCode from 'qrcode';
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  linkWithCredential,
  reauthenticateWithCredential,
  signOut as firebaseSignOut,
  updatePassword,
} from 'firebase/auth';
import { auth, getIsolatedStepUpAuth, isFirebaseSessionActive } from '@/src/lib/firebase/client';
import { signInWithGoogleAuto } from '@/src/lib/googleAuthClient';
import {
  checkPhoneClaimAvailabilityFs,
  claimAndSavePrivatePhoneAgeFs,
  fetchPrivateUserInfoFs,
  saveTwoStepConfigFs,
  saveUserCredentialsConfigFs,
} from '@/src/lib/firebase/services';
import { PHONE_COUNTRIES } from '@/src/lib/phoneCountries';
import {
  AccountSecurityState,
  DeviceSessionItem,
  PasskeyItem,
  Profile,
  SecurityAlertItem,
  TwoStepMethod,
} from '@/src/types';
import {
  changeAccountPasswordApi,
  CredentialsFirestoreSyncPayload,
  deletePasskeyApi,
  disableTwoStepApi,
  enableTwoStepApi,
  finishPasskeyRegisterApi,
  getBackupCodesStatusApi,
  getSecurityAlertsApi,
  getTwoStepStatusApi,
  listDevicesApi,
  listPasskeysApi,
  markAllSecurityAlertsReadApi,
  markSecurityAlertReadApi,
  prepareTotpSetupApi,
  regenerateBackupCodesApi,
  revokeDeviceApi,
  revokeOtherDevicesApi,
  setAccountPasswordApi,
  startPasskeyRegisterApi,
  syncTwoStepCloudApi,
  updateAccountPhoneApi,
} from '@/src/lib/securityApi';
import {
  getAndroidSigningFingerprint,
  getCachedDeviceLabel,
  isPasskeySupportedOnDevice,
  registerPasskeyClient,
  removePasskeyVaultEntry,
  savePasskeyVaultEntry,
  syncPasskeyVaultEntriesForUser,
} from '@/src/lib/passkeyClient';
import { preparePhoneForSaveApi } from '@/src/lib/friendsApi';
import { getAuthHeaders } from '@/src/lib/authHeader';
import { useLanguage } from '@/src/lib/LanguageContext';
import { cn } from '@/src/lib/utils';

export type AccountSecurityViewId =
  | 'account_info'
  | 'account_password'
  | 'account_passkeys'
  | 'security_alerts'
  | 'security_devices'
  | 'security_two_step'
  | 'security_backup_codes';

interface StepUpRequest {
  purpose: string;
  title?: string;
  subtitle?: string;
  onSuccess: (stepUpToken: string, verifiedMethod?: 'google' | 'email') => Promise<void> | void;
}

interface AccountSecuritySubViewsProps {
  view: AccountSecurityViewId;
  currentUser: Profile;
  securityState: AccountSecurityState | null;
  pendingSetPasswordToken: string | null;
  onConsumeSetPasswordToken: () => void;
  onRefreshSecurityState: () => Promise<void>;
  onPatchSecurityState?: (patch: Partial<AccountSecurityState>) => void;
  onUpdateUnreadCount: (count: number) => void;
  onRequestStepUp: (req: StepUpRequest) => void;
  onSignOut: () => void;
  selectedAlert: SecurityAlertItem | null;
  onSelectAlert: (alert: SecurityAlertItem | null) => void;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return 'Unknown';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return 'Unknown';
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return 'Unknown';
  }
}

type SecuritySubViewCacheEntry = {
  passkeySupport?: { supported: boolean; isAndroidNative: boolean };
  passkeys?: PasskeyItem[];
  androidFingerprint?: string | null;
  alerts?: SecurityAlertItem[];
  devices?: DeviceSessionItem[];
  twoStepStatus?: {
    enabled: boolean;
    method: TwoStepMethod | null;
    totpAvailable: boolean;
    smtpAvailable: boolean;
    emailAvailable?: boolean;
    emailMode?: 'otp' | 'verification_link';
    googleAvailable?: boolean;
    hasPassword: boolean;
    unusedBackupCodesCount: number;
  };
  backupCodesCount?: { unusedCount: number; totalCount: number; codes?: string[] };
};

const subViewCacheByUser = new Map<string, SecuritySubViewCacheEntry>();

function getUserSubViewCache(userId: string): SecuritySubViewCacheEntry {
  let entry = subViewCacheByUser.get(userId);
  if (!entry) {
    entry = {};
    subViewCacheByUser.set(userId, entry);
  }
  return entry;
}

export function clearAccountSecurityCache(userId?: string) {
  if (userId) {
    subViewCacheByUser.delete(userId);
  } else {
    subViewCacheByUser.clear();
  }
}

export const AccountSecuritySubViews: React.FC<AccountSecuritySubViewsProps> = ({
  view,
  currentUser,
  securityState,
  pendingSetPasswordToken,
  onConsumeSetPasswordToken,
  onRefreshSecurityState,
  onPatchSecurityState,
  onUpdateUnreadCount,
  onRequestStepUp,
  onSignOut,
  selectedAlert,
  onSelectAlert,
}) => {
  const { t } = useLanguage();
  const initialCache = getUserSubViewCache(currentUser.id);

  const onUpdateUnreadCountRef = useRef(onUpdateUnreadCount);
  onUpdateUnreadCountRef.current = onUpdateUnreadCount;

  const [reloadNonce, setReloadNonce] = useState(0);

  // ==================== PART A1: ACCOUNT INFORMATION ====================
  const [editingPhone, setEditingPhone] = useState(false);
  const [phoneDialCode, setPhoneDialCode] = useState('+91');
  const [phoneInput, setPhoneInput] = useState('');
  const [phoneSaving, setPhoneSaving] = useState(false);
  const [phoneMsg, setPhoneMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // ==================== PART A2: PASSWORD / SET PASSWORD ====================
  const [currentPass, setCurrentPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');
  const [showPassFields, setShowPassFields] = useState(false);
  const [passSaving, setPassSaving] = useState(false);
  const [passMsg, setPassMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // ==================== PART B: PASSKEYS ====================
  const [passkeySupport, setPasskeySupport] = useState<{ supported: boolean; isAndroidNative: boolean }>(
    () => initialCache.passkeySupport || { supported: true, isAndroidNative: false }
  );
  const [passkeys, setPasskeys] = useState<PasskeyItem[]>(() => initialCache.passkeys || []);
  const [passkeysLoading, setPasskeysLoading] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyMsg, setPasskeyMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [newPasskeyNameModal, setNewPasskeyNameModal] = useState<{
    stepUpToken: string;
    name: string;
  } | null>(null);
  const [androidFingerprint, setAndroidFingerprint] = useState<string | null>(
    () => initialCache.androidFingerprint ?? null
  );
  const [copiedFingerprint, setCopiedFingerprint] = useState(false);

  // ==================== PART C1: SECURITY ALERTS ====================
  const [alerts, setAlerts] = useState<SecurityAlertItem[]>(() => initialCache.alerts || []);
  const [alertsLoading, setAlertsLoading] = useState(false);
  const [alertsMsg, setAlertsMsg] = useState<string | null>(null);

  // ==================== PART C2: YOUR DEVICES ====================
  const [devices, setDevices] = useState<DeviceSessionItem[]>(() => initialCache.devices || []);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [deviceBusyId, setDeviceBusyId] = useState<string | null>(null);
  const [confirmLogoutOthers, setConfirmLogoutOthers] = useState(false);
  const [devicesMsg, setDevicesMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // ==================== PART D: 2-STEP & BACKUP CODES ====================
  const [twoStepStatus, setTwoStepStatus] = useState<{
    enabled: boolean;
    method: TwoStepMethod | null;
    totpAvailable: boolean;
    smtpAvailable: boolean;
    emailAvailable?: boolean;
    emailMode?: 'otp' | 'verification_link';
    googleAvailable?: boolean;
    hasPassword: boolean;
    unusedBackupCodesCount: number;
  } | null>(() => initialCache.twoStepStatus || null);
  const [twoStepLoading, setTwoStepLoading] = useState(false);
  const [twoStepBusy, setTwoStepBusy] = useState(false);
  const [twoStepMsg, setTwoStepMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [twoStepCloudWarning, setTwoStepCloudWarning] = useState<string | null>(null);
  const [credentialsCloudWarning, setCredentialsCloudWarning] = useState<string | null>(null);
  const [cloudSyncBusy, setCloudSyncBusy] = useState(false);
  const [twoStepSetup, setTwoStepSetup] = useState<{
    stepUpToken: string;
    selectedMethod: TwoStepMethod;
    totpData?: {
      otpauthUri: string;
      manualKey: string;
      setupToken: string;
      qrDataUrl: string;
    } | null;
    totpCode: string;
    copiedKey?: boolean;
  } | null>(null);

  const [backupCodesCount, setBackupCodesCount] = useState<{
    unusedCount: number;
    totalCount: number;
    codes?: string[];
  } | null>(() => initialCache.backupCodesCount || null);
  const [backupCodesLoading, setBackupCodesLoading] = useState(false);
  const [backupCodesBusy, setBackupCodesBusy] = useState(false);
  const [oneTimeBackupCodes, setOneTimeBackupCodes] = useState<string[] | null>(null);
  const [copiedBackupCodes, setCopiedBackupCodes] = useState(false);
  const [copiedViewBackupCodes, setCopiedViewBackupCodes] = useState(false);
  const [backupMsg, setBackupMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Load view-specific data once per view switch (instant from cache, silent background refresh)
  useEffect(() => {
    let cancelled = false;
    const cache = getUserSubViewCache(currentUser.id);

    setPhoneMsg(null);
    setPassMsg(null);
    setPasskeyMsg(null);
    setAlertsMsg(null);
    setDevicesMsg(null);
    setTwoStepMsg(null);
    setBackupMsg(null);

    if (view === 'account_passkeys') {
      if (cache.passkeys) {
        setPasskeys(cache.passkeys);
        if (cache.passkeySupport) setPasskeySupport(cache.passkeySupport);
        setPasskeysLoading(false);
      } else {
        setPasskeysLoading(true);
      }
      void (async () => {
        try {
          const [sup, res] = await Promise.all([
            isPasskeySupportedOnDevice(),
            listPasskeysApi(),
          ]);
          if (cancelled) return;
          const nextPasskeys = res.passkeys || [];
          cache.passkeySupport = sup;
          cache.passkeys = nextPasskeys;
          setPasskeySupport(sup);
          setPasskeys(nextPasskeys);
          if (Array.isArray(res.vaultEntries)) {
            syncPasskeyVaultEntriesForUser(currentUser.id, res.vaultEntries);
          }
          if (nextPasskeys.length > 0) {
            let credSynced = res.credentialsSynced !== false;
            if (!credSynced && res.credentialsPayload) {
              credSynced = await syncCredentialsPayloadToClientFirestore(res.credentialsPayload);
              if (credSynced) {
                void syncTwoStepCloudApi({ credentialsClientSynced: true }).catch(() => {});
              }
            }
            if (!cancelled) {
              setCredentialsCloudWarning(
                credSynced
                  ? null
                  : t(
                      'security.credentialsCloudSyncPending',
                      'Cloud backup for your password and passkeys could not be verified. Confirm with Google once so they stay saved across updates.'
                    )
              );
            }
          } else if (!cancelled) {
            setCredentialsCloudWarning(null);
          }
        } catch (err: any) {
          if (cancelled) return;
          if (!cache.passkeys) {
            setPasskeyMsg({ type: 'err', text: err?.message || 'Failed to load passkeys.' });
          }
        } finally {
          if (!cancelled) setPasskeysLoading(false);
        }
      })();
    } else if (view === 'account_password') {
      if (securityState?.hasPassword && securityState.credentialsSynced === false && securityState.credentialsPayload) {
        void (async () => {
          const ok = await syncCredentialsPayloadToClientFirestore(securityState.credentialsPayload);
          if (ok) {
            void syncTwoStepCloudApi({ credentialsClientSynced: true }).catch(() => {});
            if (!cancelled) setCredentialsCloudWarning(null);
          } else if (!cancelled) {
            setCredentialsCloudWarning(
              t(
                'security.credentialsCloudSyncPending',
                'Cloud backup for your password and passkeys could not be verified. Confirm with Google once so they stay saved across updates.'
              )
            );
          }
        })();
      } else {
        setCredentialsCloudWarning(null);
      }
    } else if (view === 'security_alerts') {
      if (cache.alerts) {
        setAlerts(cache.alerts);
        setAlertsLoading(false);
      } else {
        setAlertsLoading(true);
      }
      void (async () => {
        try {
          const res = await getSecurityAlertsApi();
          if (cancelled) return;
          const nextAlerts = res.alerts || [];
          cache.alerts = nextAlerts;
          setAlerts(nextAlerts);
          onUpdateUnreadCountRef.current(res.unreadCount || 0);
        } catch (err: any) {
          if (cancelled) return;
          if (!cache.alerts) {
            setAlertsMsg(err?.message || 'Failed to load security alerts.');
          }
        } finally {
          if (!cancelled) setAlertsLoading(false);
        }
      })();
    } else if (view === 'security_devices') {
      if (cache.devices) {
        setDevices(cache.devices);
        setDevicesLoading(false);
      } else {
        setDevicesLoading(true);
      }
      void (async () => {
        try {
          const res = await listDevicesApi();
          if (cancelled) return;
          const nextDevices = res.devices || [];
          cache.devices = nextDevices;
          setDevices(nextDevices);
        } catch (err: any) {
          if (cancelled) return;
          if (!cache.devices) {
            setDevicesMsg({ type: 'err', text: err?.message || 'Failed to load signed-in devices.' });
          }
        } finally {
          if (!cancelled) setDevicesLoading(false);
        }
      })();
    } else if (view === 'security_two_step') {
      if (cache.twoStepStatus) {
        setTwoStepStatus(cache.twoStepStatus);
        setTwoStepLoading(false);
      } else {
        setTwoStepLoading(true);
      }
      void (async () => {
        try {
          const res = await getTwoStepStatusApi();
          if (cancelled) return;
          cache.twoStepStatus = res;
          setTwoStepStatus(res);
          if (res.enabled) {
            let synced = Boolean(res.firestoreSynced);
            if (!synced && res.firestorePayload) {
              synced = await syncTwoStepPayloadToClientFirestore(res.firestorePayload);
              if (synced) {
                void syncTwoStepCloudApi({ clientSynced: true }).catch(() => {});
              }
            }
            if (!cancelled) {
              setTwoStepCloudWarning(
                synced
                  ? null
                  : t(
                      'security.twoStepCloudSyncPending',
                      'Cloud backup could not be verified for this session. Confirm with Google once if you signed in with a passkey or local password.'
                    )
              );
            }
          } else if (!cancelled) {
            setTwoStepCloudWarning(null);
          }
        } catch (err: any) {
          if (cancelled) return;
          if (!cache.twoStepStatus) {
            setTwoStepMsg({ type: 'err', text: err?.message || 'Failed to load 2-step settings.' });
          }
        } finally {
          if (!cancelled) setTwoStepLoading(false);
        }
      })();
    } else if (view === 'security_backup_codes') {
      if (cache.backupCodesCount) {
        setBackupCodesCount(cache.backupCodesCount);
        setBackupCodesLoading(false);
      } else {
        setBackupCodesLoading(true);
      }
      void (async () => {
        try {
          const res = await getBackupCodesStatusApi();
          if (cancelled) return;
          cache.backupCodesCount = res;
          setBackupCodesCount(res);
        } catch (err: any) {
          if (cancelled) return;
          if (!cache.backupCodesCount) {
            setBackupMsg({ type: 'err', text: err?.message || 'Failed to load backup codes.' });
          }
        } finally {
          if (!cancelled) setBackupCodesLoading(false);
        }
      })();
    }

    return () => {
      cancelled = true;
    };
  }, [view, currentUser.id, reloadNonce]);

  // Separate lightweight fetch for Super Admin APK SHA-256 fingerprint (does not re-run passkey list loading)
  useEffect(() => {
    if (
      view !== 'account_passkeys' ||
      !passkeySupport.isAndroidNative ||
      !securityState?.isSuperAdmin ||
      androidFingerprint
    ) {
      return;
    }
    let cancelled = false;
    void getAndroidSigningFingerprint()
      .then((fp) => {
        if (!cancelled && fp) {
          getUserSubViewCache(currentUser.id).androidFingerprint = fp;
          setAndroidFingerprint(fp);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [view, passkeySupport.isAndroidNative, securityState?.isSuperAdmin, androidFingerprint, currentUser.id]);

  // ==================== HANDLERS ====================
  const handleSavePhone = async (e: React.FormEvent) => {
    e.preventDefault();
    setPhoneMsg(null);
    if (!phoneInput.trim()) {
      setPhoneMsg({ type: 'err', text: t('account.phoneRequired', 'Please enter a valid phone number.') });
      return;
    }
    setPhoneSaving(true);
    try {
      if (isFirebaseSessionActive(currentUser.id)) {
        const headers = await getAuthHeaders();
        const prep = await preparePhoneForSaveApi(
          { phoneNumber: phoneInput.trim(), countryDialCode: phoneDialCode },
          headers
        );
        if (!prep.success) {
          throw new Error(prep.error || 'Please enter a valid phone number.');
        }
        if (prep.phoneHash) {
          const claimCheck = await checkPhoneClaimAvailabilityFs(prep.phoneHash, currentUser.id);
          if (!claimCheck.available) {
            throw new Error(
              claimCheck.message || 'This phone number is already registered with another account.'
            );
          }
        }
      }

      const res = await updateAccountPhoneApi(phoneInput.trim(), phoneDialCode);
      if (isFirebaseSessionActive(currentUser.id) && res.e164PhoneForSync) {
        const priv = await fetchPrivateUserInfoFs(currentUser.id).catch(() => null);
        await claimAndSavePrivatePhoneAgeFs(currentUser.id, {
          phoneNumber: res.e164PhoneForSync,
          phoneHash: res.phoneHash,
          age: priv?.age && Number(priv.age) >= 18 ? Number(priv.age) : 18,
          previousPhoneHash: res.previousPhoneHash,
          email: currentUser.email || securityState?.email || null,
        }).catch(() => {});
      }

      await onRefreshSecurityState();
      setEditingPhone(false);
      setPhoneInput('');
      setPhoneMsg({
        type: 'ok',
        text: t('account.phoneUpdated', 'Your phone number was updated.'),
      });
    } catch (err: any) {
      setPhoneMsg({ type: 'err', text: err?.message || 'Could not update phone number.' });
    } finally {
      setPhoneSaving(false);
    }
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPassMsg(null);
    const hasPassword = Boolean(securityState?.hasPassword);
    if (newPass.length < 8) {
      setPassMsg({
        type: 'err',
        text: t('account.passwordMinLength', 'Password must be at least 8 characters long.'),
      });
      return;
    }
    if (newPass !== confirmPass) {
      setPassMsg({
        type: 'err',
        text: t('account.passwordMismatch', 'New password and confirmation do not match.'),
      });
      return;
    }
    if (hasPassword && newPass === currentPass) {
      setPassMsg({
        type: 'err',
        text: t('account.passwordMustDiffer', 'New password must be different from your current password.'),
      });
      return;
    }

    setPassSaving(true);
    try {
      if (hasPassword) {
        const res = await changeAccountPasswordApi(currentPass, newPass);
        // Best-effort Firebase password sync when signed in with Firebase
        if (auth.currentUser && securityState?.email) {
          try {
            const cred = EmailAuthProvider.credential(securityState.email, currentPass);
            await reauthenticateWithCredential(auth.currentUser, cred).catch(() => {});
            await updatePassword(auth.currentUser, newPass);
          } catch {}
        }
        let credSynced = res.credentialsSynced !== false;
        if (!credSynced && res.credentialsPayload) {
          credSynced = await syncCredentialsPayloadToClientFirestore(res.credentialsPayload);
          if (credSynced) {
            void syncTwoStepCloudApi({ credentialsClientSynced: true }).catch(() => {});
          }
        }
        setCredentialsCloudWarning(
          credSynced
            ? null
            : t(
                'security.credentialsCloudSyncPending',
                'Cloud backup for your password and passkeys could not be verified. Confirm with Google once so they stay saved across updates.'
              )
        );
        setCurrentPass('');
        setNewPass('');
        setConfirmPass('');
        await onRefreshSecurityState();
        setPassMsg({
          type: 'ok',
          text: res.message || t('account.passwordChangedMsg', 'Password changed. Other devices were logged out.'),
        });
      } else {
        const executeSetPassword = async (tok: string) => {
          const res = await setAccountPasswordApi(tok, newPass);
          // Best-effort Firebase password credential linking
          if (auth.currentUser && securityState?.email) {
            try {
              const cred = EmailAuthProvider.credential(securityState.email, newPass);
              await linkWithCredential(auth.currentUser, cred);
            } catch {}
          }
          let credSynced = res.credentialsSynced !== false;
          if (!credSynced && res.credentialsPayload) {
            credSynced = await syncCredentialsPayloadToClientFirestore(res.credentialsPayload);
            if (credSynced) {
              void syncTwoStepCloudApi({ credentialsClientSynced: true }).catch(() => {});
            }
          }
          setCredentialsCloudWarning(
            credSynced
              ? null
              : t(
                  'security.credentialsCloudSyncPending',
                  'Cloud backup for your password and passkeys could not be verified. Confirm with Google once so they stay saved across updates.'
                )
          );
          onConsumeSetPasswordToken();
          setNewPass('');
          setConfirmPass('');
          await onRefreshSecurityState();
          setPassMsg({
            type: 'ok',
            text: res.message || t('account.passwordSetMsg', 'Password set. Other devices were logged out.'),
          });
        };

        if (!pendingSetPasswordToken) {
          setPassSaving(false);
          onRequestStepUp({
            purpose: 'set_password',
            title: t('security.stepUpTitle', "Confirm it's you"),
            subtitle: t('account.confirmToSetPassword', 'Confirm your identity to set a password'),
            onSuccess: async (tok) => {
              setPassSaving(true);
              setPassMsg(null);
              try {
                await executeSetPassword(tok);
              } catch (err: any) {
                setPassMsg({ type: 'err', text: err?.message || 'Failed to update password.' });
              } finally {
                setPassSaving(false);
              }
            },
          });
          return;
        }
        await executeSetPassword(pendingSetPasswordToken);
      }
    } catch (err: any) {
      setPassMsg({ type: 'err', text: err?.message || 'Failed to update password.' });
    } finally {
      setPassSaving(false);
    }
  };

  const handleStartCreatePasskey = () => {
    setPasskeyMsg(null);
    onRequestStepUp({
      purpose: 'passkey_add',
      title: t('security.stepUpTitle', "Confirm it's you"),
      subtitle: t('security.confirmForPasskey', 'Confirm your identity to create a passkey'),
      onSuccess: (stepUpToken) => {
        setNewPasskeyNameModal({
          stepUpToken,
          name: `${getCachedDeviceLabel()} Passkey`,
        });
      },
    });
  };

  const handleConfirmCreatePasskey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPasskeyNameModal) return;
    const cleanName = newPasskeyNameModal.name.trim() || 'My Passkey';
    const token = newPasskeyNameModal.stepUpToken;
    setNewPasskeyNameModal(null);
    setPasskeyBusy(true);
    setPasskeyMsg(null);
    try {
      const { challengeId, options } = await startPasskeyRegisterApi(token);
      const attestation = await registerPasskeyClient(options);
      const saved = await finishPasskeyRegisterApi(token, challengeId, attestation, cleanName);
      if (saved.passkey) {
        setPasskeys((prev) => {
          const next = [saved.passkey, ...prev];
          getUserSubViewCache(currentUser.id).passkeys = next;
          return next;
        });
      }
      if (saved.vaultEntry) {
        savePasskeyVaultEntry(saved.vaultEntry, currentUser.id);
      }
      let credSynced = saved.credentialsSynced !== false;
      if (!credSynced && saved.credentialsPayload) {
        credSynced = await syncCredentialsPayloadToClientFirestore(saved.credentialsPayload);
        if (credSynced) {
          void syncTwoStepCloudApi({ credentialsClientSynced: true }).catch(() => {});
        }
      }
      setCredentialsCloudWarning(
        credSynced
          ? null
          : t(
              'security.credentialsCloudSyncPending',
              'Cloud backup for your password and passkeys could not be verified. Confirm with Google once so they stay saved across updates.'
            )
      );
      setPasskeyMsg({ type: 'ok', text: t('security.passkeyCreated', 'Passkey created and ready to use.') });
    } catch (err: any) {
      setPasskeyMsg({ type: 'err', text: err?.message || 'Could not create passkey.' });
    } finally {
      setPasskeyBusy(false);
    }
  };

  const handleDeletePasskey = (item: PasskeyItem) => {
    setPasskeyMsg(null);
    onRequestStepUp({
      purpose: 'passkey_remove',
      title: t('security.stepUpTitle', "Confirm it's you"),
      subtitle: t('security.confirmToDeletePasskey', 'Confirm your identity to delete this passkey'),
      onSuccess: async (stepUpToken) => {
        setPasskeyBusy(true);
        try {
          const delRes = await deletePasskeyApi(item.id, stepUpToken);
          if (delRes.deletedCredentialId) {
            removePasskeyVaultEntry(delRes.deletedCredentialId);
          }
          setPasskeys((prev) => {
            const next = prev.filter((p) => p.id !== item.id);
            getUserSubViewCache(currentUser.id).passkeys = next;
            return next;
          });
          if (delRes.credentialsSynced === false && delRes.credentialsPayload) {
            const synced = await syncCredentialsPayloadToClientFirestore(delRes.credentialsPayload);
            if (synced) {
              void syncTwoStepCloudApi({ credentialsClientSynced: true }).catch(() => {});
              setCredentialsCloudWarning(null);
            }
          }
          setPasskeyMsg({ type: 'ok', text: t('security.passkeyDeleted', 'Passkey removed.') });
        } catch (err: any) {
          setPasskeyMsg({ type: 'err', text: err?.message || 'Failed to delete passkey.' });
        } finally {
          setPasskeyBusy(false);
        }
      },
    });
  };

  const handleOpenAlertDetail = async (alert: SecurityAlertItem) => {
    onSelectAlert(alert);
    if (!alert.readAt) {
      try {
        const res = await markSecurityAlertReadApi(alert.id);
        const nowIso = new Date().toISOString();
        setAlerts((prev) => {
          const next = prev.map((a) => (a.id === alert.id ? { ...a, readAt: a.readAt || nowIso } : a));
          getUserSubViewCache(currentUser.id).alerts = next;
          return next;
        });
        onUpdateUnreadCount(res.unreadCount);
      } catch {}
    }
  };

  const handleMarkAllAlertsRead = async () => {
    try {
      await markAllSecurityAlertsReadApi();
      const nowIso = new Date().toISOString();
      setAlerts((prev) => {
        const next = prev.map((a) => ({ ...a, readAt: a.readAt || nowIso }));
        getUserSubViewCache(currentUser.id).alerts = next;
        return next;
      });
      onUpdateUnreadCount(0);
    } catch (err: any) {
      setAlertsMsg(err?.message || 'Failed to mark alerts as read.');
    }
  };

  const handleRevokeSingleDevice = async (dev: DeviceSessionItem) => {
    setDevicesMsg(null);
    setDeviceBusyId(dev.tokenId);
    try {
      const res = await revokeDeviceApi(dev.tokenId);
      setDevices((prev) => {
        const next = prev.filter((d) => d.tokenId !== dev.tokenId);
        getUserSubViewCache(currentUser.id).devices = next;
        return next;
      });
      if (res.revokedCurrent) {
        onSignOut();
      } else {
        setDevicesMsg({
          type: 'ok',
          text: `${dev.deviceName} ${t('security.deviceLoggedOut', 'was logged out.')}`,
        });
      }
    } catch (err: any) {
      setDevicesMsg({ type: 'err', text: err?.message || 'Could not log out device.' });
    } finally {
      setDeviceBusyId(null);
    }
  };

  const handleRevokeOtherDevices = async () => {
    setConfirmLogoutOthers(false);
    setDevicesMsg(null);
    setDeviceBusyId('all_others');
    try {
      const res = await revokeOtherDevicesApi();
      setDevices((prev) => {
        const next = prev.filter((d) => d.isCurrent);
        getUserSubViewCache(currentUser.id).devices = next;
        return next;
      });
      setDevicesMsg({
        type: 'ok',
        text: `${res.removedCount} ${t('security.otherDevicesLoggedOut', 'other device session(s) logged out.')}`,
      });
    } catch (err: any) {
      setDevicesMsg({ type: 'err', text: err?.message || 'Could not log out other devices.' });
    } finally {
      setDeviceBusyId(null);
    }
  };

  const syncTwoStepPayloadToClientFirestore = async (
    payload?: {
      userId: string;
      enabled: boolean;
      method: string | null;
      totpSecretEnc: string | null;
      backupCodeHashes: string[];
      backupCodesEnc: string | null;
    },
    overrideIdToken?: string | null,
    overrideFbUid?: string | null
  ): Promise<boolean> => {
    if (!payload) return false;
    const fbUid = overrideFbUid || auth.currentUser?.uid;
    if (!fbUid) return false;
    try {
      return await saveTwoStepConfigFs(
        fbUid,
        {
          ...payload,
          userId: fbUid,
        },
        overrideIdToken
      );
    } catch {
      return false;
    }
  };

  const syncCredentialsPayloadToClientFirestore = async (
    payload?: CredentialsFirestoreSyncPayload,
    overrideIdToken?: string | null,
    overrideFbUid?: string | null
  ): Promise<boolean> => {
    if (!payload) return false;
    const fbUid = overrideFbUid || auth.currentUser?.uid;
    if (!fbUid) return false;
    try {
      return await saveUserCredentialsConfigFs(
        fbUid,
        {
          ...payload,
          userId: fbUid,
        },
        overrideIdToken
      );
    } catch {
      return false;
    }
  };

  const handleSyncCloudBackupWithGoogle = async (target: 'two_step' | 'credentials' = 'two_step') => {
    if (target === 'two_step') {
      setTwoStepMsg(null);
    } else if (view === 'account_password') {
      setPassMsg(null);
    } else {
      setPasskeyMsg(null);
    }
    setCloudSyncBusy(true);
    const stepUpAuth = getIsolatedStepUpAuth();
    try {
      let idToken: string | null = null;
      let fbUid: string | null = null;

      if (auth.currentUser) {
        idToken = await auth.currentUser.getIdToken(true).catch(() => null);
        fbUid = auth.currentUser.uid;
      }

      if (!idToken || !fbUid) {
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({
          prompt: 'select_account',
          ...(currentUser.email ? { login_hint: currentUser.email } : {}),
        });
        const popupRes = await signInWithGoogleAuto(stepUpAuth, provider);
        idToken = await popupRes.user.getIdToken(true);
        fbUid = popupRes.user.uid;
      }

      const syncRes = await syncTwoStepCloudApi({ idToken });
      let synced = Boolean(syncRes.firestoreSynced);
      let credSynced = syncRes.credentialsSynced !== false;

      if (!synced && syncRes.firestorePayload && fbUid) {
        synced = await syncTwoStepPayloadToClientFirestore(syncRes.firestorePayload, idToken, fbUid);
      }
      if (!credSynced && syncRes.credentialsPayload && fbUid) {
        credSynced = await syncCredentialsPayloadToClientFirestore(syncRes.credentialsPayload, idToken, fbUid);
      }
      if ((synced && !syncRes.firestoreSynced) || (credSynced && syncRes.credentialsSynced === false)) {
        await syncTwoStepCloudApi({
          idToken,
          ...(synced ? { clientSynced: true } : {}),
          ...(credSynced ? { credentialsClientSynced: true } : {}),
        }).catch(() => null);
      }

      if (synced) {
        setTwoStepCloudWarning(null);
      }
      if (credSynced) {
        setCredentialsCloudWarning(null);
      }

      const targetOk = target === 'two_step' ? synced : credSynced;
      if (targetOk) {
        if (target === 'two_step') {
          setTwoStepMsg({
            type: 'ok',
            text: t('security.twoStepCloudSyncedOk', '2-step cloud backup verified and saved to your account.'),
          });
        } else if (view === 'account_password') {
          setPassMsg({
            type: 'ok',
            text: t('security.credentialsCloudSyncedOk', 'Password & passkeys cloud backup verified.'),
          });
        } else {
          setPasskeyMsg({
            type: 'ok',
            text: t('security.credentialsCloudSyncedOk', 'Password & passkeys cloud backup verified.'),
          });
        }
        await onRefreshSecurityState().catch(() => {});
        setReloadNonce((n) => n + 1);
      } else {
        const retryMsg = t('security.twoStepCloudSyncRetry', 'Could not complete cloud backup yet. Please try again.');
        if (target === 'two_step') setTwoStepMsg({ type: 'err', text: retryMsg });
        else if (view === 'account_password') setPassMsg({ type: 'err', text: retryMsg });
        else setPasskeyMsg({ type: 'err', text: retryMsg });
      }
    } catch (err: any) {
      const code = err?.code || '';
      const errText =
        code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request'
          ? t('security.googleCancelled', 'Google confirmation was cancelled.')
          : code === 'auth/popup-blocked'
            ? t('security.googlePopupBlocked', 'Pop-up was blocked. Please allow pop-ups and try again.')
            : err?.message || t('security.googleStepUpFailed', 'Could not confirm with Google.');
      if (target === 'two_step') setTwoStepMsg({ type: 'err', text: errText });
      else if (view === 'account_password') setPassMsg({ type: 'err', text: errText });
      else setPasskeyMsg({ type: 'err', text: errText });
    } finally {
      await firebaseSignOut(stepUpAuth).catch(() => {});
      setCloudSyncBusy(false);
    }
  };

  const applyTwoStepEnabledResult = async (
    res: {
      enabled: boolean;
      method: TwoStepMethod;
      backupCodes?: string[];
      changedMethodOnly?: boolean;
      unusedBackupCodesCount?: number;
    },
    cloudSynced?: boolean
  ) => {
    const generatedCodes = res.backupCodes || [];
    const enabledCount =
      res.unusedBackupCodesCount ??
      (generatedCodes.length > 0 ? generatedCodes.length : twoStepStatus?.unusedBackupCodesCount ?? 10);
    const cache = getUserSubViewCache(currentUser.id);
    const optimisticStatus = {
      enabled: true,
      method: res.method,
      totpAvailable: twoStepStatus?.totpAvailable ?? Boolean(securityState?.totpAvailable),
      smtpAvailable: twoStepStatus?.smtpAvailable ?? Boolean(securityState?.smtpAvailable),
      emailAvailable: twoStepStatus?.emailAvailable ?? securityState?.emailAvailable ?? true,
      emailMode: twoStepStatus?.emailMode ?? securityState?.emailMode,
      googleAvailable: twoStepStatus?.googleAvailable ?? securityState?.googleAvailable ?? true,
      hasPassword: twoStepStatus?.hasPassword ?? Boolean(securityState?.hasPassword),
      unusedBackupCodesCount: enabledCount,
    };
    cache.twoStepStatus = optimisticStatus;
    setTwoStepStatus(optimisticStatus);

    if (generatedCodes.length > 0) {
      const nextCodesState = {
        unusedCount: enabledCount,
        totalCount: enabledCount,
        codes: generatedCodes,
      };
      cache.backupCodesCount = nextCodesState;
      setBackupCodesCount(nextCodesState);
      setCopiedBackupCodes(false);
      setOneTimeBackupCodes(generatedCodes);
    }

    onPatchSecurityState?.({
      twoStepEnabled: true,
      twoStepMethod: res.method,
      unusedBackupCodesCount: enabledCount,
    });
    setTwoStepSetup(null);

    if (res.changedMethodOnly) {
      const changedLabel =
        res.method === 'google'
          ? t('security.methodGoogle', 'Google account')
          : res.method === 'totp'
            ? t('security.methodAuthenticator', 'Authenticator app')
            : res.method === 'password'
              ? t('security.methodPassword', 'Account password')
              : t('security.methodEmail', 'Email (OTP / verification link)');
      setTwoStepMsg({
        type: 'ok',
        text: `${t('security.twoStepMethodUpdated', '2-step method updated to')}: ${changedLabel}`,
      });
    } else {
      const enabledLabel =
        res.method === 'google'
          ? t('security.methodGoogle', 'Google account')
          : res.method === 'email'
            ? t('security.methodEmail', 'Email (OTP / verification link)')
            : res.method === 'password'
              ? t('security.methodPassword', 'Account password')
              : t('security.methodAuthenticator', 'Authenticator app');
      setTwoStepMsg({
        type: 'ok',
        text: `${t('security.twoStepTurnedOnWith', '2-step verification turned on using')} ${enabledLabel}.`,
      });
    }
    if (cloudSynced === false) {
      setTwoStepCloudWarning(
        t(
          'security.twoStepCloudSyncPending',
          'Cloud backup could not be verified for this session. Confirm with Google once if you signed in with a passkey or local password.'
        )
      );
    } else if (cloudSynced === true) {
      setTwoStepCloudWarning(null);
    }

    try {
      const fresh = await getTwoStepStatusApi();
      cache.twoStepStatus = fresh;
      setTwoStepStatus(fresh);
      if (generatedCodes.length > 0) {
        const syncedCodes = {
          unusedCount: fresh.unusedBackupCodesCount,
          totalCount: Math.max(fresh.unusedBackupCodesCount, 10),
          codes: generatedCodes,
        };
        cache.backupCodesCount = syncedCodes;
        setBackupCodesCount(syncedCodes);
      }
      onPatchSecurityState?.({
        twoStepEnabled: fresh.enabled,
        twoStepMethod: fresh.method,
        unusedBackupCodesCount: fresh.unusedBackupCodesCount,
      });
    } catch {}
    void onRefreshSecurityState();
  };

  const openTwoStepMethodChooser = (initialMethod?: TwoStepMethod) => {
    if (!twoStepStatus) return;
    setTwoStepMsg(null);
    onRequestStepUp({
      purpose: 'two_step_on',
      title: t('security.stepUpTitle', "Confirm it's you"),
      subtitle: t('security.confirmToChangeTwoStepMethod', 'Confirm your identity to update your 2-step method'),
      onSuccess: (stepUpToken, verifiedMethod) => {
        const chosen: TwoStepMethod =
          initialMethod ||
          twoStepStatus.method ||
          (verifiedMethod === 'email' ? 'email' : 'google');
        setTwoStepSetup({
          stepUpToken,
          selectedMethod: chosen,
          totpData: null,
          totpCode: '',
        });
        if (chosen === 'totp') {
          void startTotpPreparation(stepUpToken);
        }
      },
    });
  };

  const handleToggleTwoStep = () => {
    if (!twoStepStatus) return;
    setTwoStepMsg(null);
    if (twoStepStatus.enabled) {
      onRequestStepUp({
        purpose: 'two_step_off',
        title: t('security.stepUpTitle', "Confirm it's you"),
        subtitle: t('security.confirmToDisableTwoStep', 'Confirm your identity to turn off 2-step verification'),
        onSuccess: async (stepUpToken) => {
          setTwoStepBusy(true);
          try {
            const disableRes = await disableTwoStepApi(stepUpToken);
            let disableSynced = Boolean(disableRes.firestoreSynced);
            if (!disableSynced && disableRes.firestorePayload) {
              disableSynced = await syncTwoStepPayloadToClientFirestore(disableRes.firestorePayload);
              if (disableSynced) {
                void syncTwoStepCloudApi({ clientSynced: true }).catch(() => {});
              }
            }
            const cache = getUserSubViewCache(currentUser.id);
            const optimistic = {
              enabled: false,
              method: null,
              totpAvailable: twoStepStatus.totpAvailable,
              smtpAvailable: twoStepStatus.smtpAvailable,
              emailAvailable: twoStepStatus.emailAvailable,
              emailMode: twoStepStatus.emailMode,
              googleAvailable: twoStepStatus.googleAvailable,
              hasPassword: twoStepStatus.hasPassword,
              unusedBackupCodesCount: 0,
            };
            cache.twoStepStatus = optimistic;
            cache.backupCodesCount = { unusedCount: 0, totalCount: 0, codes: [] };
            setTwoStepStatus(optimistic);
            setBackupCodesCount({ unusedCount: 0, totalCount: 0, codes: [] });
            setTwoStepSetup(null);
            setTwoStepCloudWarning(null);
            onPatchSecurityState?.({
              twoStepEnabled: false,
              twoStepMethod: null,
              unusedBackupCodesCount: 0,
            });
            setTwoStepMsg({
              type: 'ok',
              text: t('security.twoStepTurnedOff', '2-step verification turned off.'),
            });
            try {
              const fresh = await getTwoStepStatusApi();
              cache.twoStepStatus = fresh;
              setTwoStepStatus(fresh);
              onPatchSecurityState?.({
                twoStepEnabled: fresh.enabled,
                twoStepMethod: fresh.method,
                unusedBackupCodesCount: fresh.unusedBackupCodesCount,
              });
            } catch {}
            void onRefreshSecurityState();
          } catch (err: any) {
            setTwoStepMsg({ type: 'err', text: err?.message || 'Failed to turn off 2-step verification.' });
          } finally {
            setTwoStepBusy(false);
          }
        },
      });
    } else {
      onRequestStepUp({
        purpose: 'two_step_on',
        title: t('security.stepUpTitle', "Confirm it's you"),
        subtitle: t(
          'security.confirmToEnableTwoStepDirect',
          'Confirm with Google or email to turn on 2-step verification immediately'
        ),
        onSuccess: async (stepUpToken, verifiedMethod) => {
          setTwoStepBusy(true);
          setTwoStepMsg(null);
          try {
            const directMethod: TwoStepMethod = verifiedMethod === 'email' ? 'email' : 'google';
            const res = await enableTwoStepApi({
              stepUpToken,
              method: directMethod,
            });
            let synced = Boolean(res.firestoreSynced);
            if (!synced && res.firestorePayload) {
              synced = await syncTwoStepPayloadToClientFirestore(res.firestorePayload);
              if (synced) {
                void syncTwoStepCloudApi({ clientSynced: true }).catch(() => {});
              }
            }
            await applyTwoStepEnabledResult(res, synced);
          } catch (err: any) {
            setTwoStepMsg({
              type: 'err',
              text: err?.message || 'Failed to enable 2-step verification.',
            });
          } finally {
            setTwoStepBusy(false);
          }
        },
      });
    }
  };

  const startTotpPreparation = async (stepUpToken: string) => {
    setTwoStepBusy(true);
    setTwoStepMsg(null);
    try {
      const prep = await prepareTotpSetupApi(stepUpToken);
      const qrDataUrl = await QRCode.toDataURL(prep.otpauthUri, { width: 200, margin: 1 });
      setTwoStepSetup((prev) =>
        prev
          ? {
              ...prev,
              selectedMethod: 'totp',
              totpData: {
                otpauthUri: prep.otpauthUri,
                manualKey: prep.manualKey,
                setupToken: prep.setupToken,
                qrDataUrl,
              },
            }
          : null
      );
    } catch (err: any) {
      setTwoStepMsg({ type: 'err', text: err?.message || 'Could not start authenticator setup.' });
    } finally {
      setTwoStepBusy(false);
    }
  };

  const handleConfirmEnableTwoStep = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!twoStepSetup) return;
    setTwoStepMsg(null);
    setTwoStepBusy(true);
    try {
      const res = await enableTwoStepApi({
        stepUpToken: twoStepSetup.stepUpToken,
        method: twoStepSetup.selectedMethod,
        setupToken: twoStepSetup.totpData?.setupToken,
        totpCode: twoStepSetup.totpCode,
      });
      let synced = Boolean(res.firestoreSynced);
      if (!synced && res.firestorePayload) {
        synced = await syncTwoStepPayloadToClientFirestore(res.firestorePayload);
        if (synced) {
          void syncTwoStepCloudApi({ clientSynced: true }).catch(() => {});
        }
      }
      await applyTwoStepEnabledResult(res, synced);
    } catch (err: any) {
      setTwoStepMsg({ type: 'err', text: err?.message || 'Failed to save 2-step verification method.' });
    } finally {
      setTwoStepBusy(false);
    }
  };

  const handleRegenerateBackupCodes = () => {
    setBackupMsg(null);
    onRequestStepUp({
      purpose: 'backup_codes_regen',
      title: t('security.stepUpTitle', "Confirm it's you"),
      subtitle: t('security.confirmToRegenBackupCodes', 'Confirm your identity to generate 10 new backup codes'),
      onSuccess: async (stepUpToken) => {
        setBackupCodesBusy(true);
        try {
          const res = await regenerateBackupCodesApi(stepUpToken);
          let synced = Boolean(res.firestoreSynced);
          if (!synced && res.firestorePayload) {
            synced = await syncTwoStepPayloadToClientFirestore(res.firestorePayload);
            if (synced) {
              void syncTwoStepCloudApi({ clientSynced: true }).catch(() => {});
            }
          }
          if (synced) {
            setTwoStepCloudWarning(null);
          }
          const generatedCodes = res.backupCodes || [];
          const count = generatedCodes.length || 10;
          const cache = getUserSubViewCache(currentUser.id);
          cache.backupCodesCount = { unusedCount: count, totalCount: count, codes: generatedCodes };
          if (cache.twoStepStatus) {
            cache.twoStepStatus = { ...cache.twoStepStatus, unusedBackupCodesCount: count };
            setTwoStepStatus(cache.twoStepStatus);
          }
          setBackupCodesCount({ unusedCount: count, totalCount: count, codes: generatedCodes });
          onPatchSecurityState?.({ unusedBackupCodesCount: count });
          setCopiedBackupCodes(false);
          setOneTimeBackupCodes(generatedCodes);
          try {
            const fresh = await getBackupCodesStatusApi();
            cache.backupCodesCount = fresh;
            setBackupCodesCount(fresh);
            onPatchSecurityState?.({ unusedBackupCodesCount: fresh.unusedCount });
          } catch {}
          void onRefreshSecurityState();
        } catch (err: any) {
          setBackupMsg({ type: 'err', text: err?.message || 'Failed to regenerate backup codes.' });
        } finally {
          setBackupCodesBusy(false);
        }
      },
    });
  };

  const downloadBackupCodesFile = (codes: string[]) => {
    try {
      const content = [
        'LiveConnect Backup Codes',
        `Account: ${securityState?.email || currentUser.email || currentUser.username}`,
        `Generated: ${new Date().toISOString()}`,
        '',
        'Each code can be used ONCE if you lose access to your 2-step method:',
        ...codes,
      ].join('\n');
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'liveconnect-backup-codes.txt';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {}
  };

  // ==================== SHARED BACKUP CODES MODAL ====================
  const backupCodesOverlay = oneTimeBackupCodes && (
    <div
      className="fixed inset-0 z-[75] flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-xs p-0 sm:p-4 animate-in fade-in"
      onClick={() => setOneTimeBackupCodes(null)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md bg-white dark:bg-neutral-900 border-t sm:border border-neutral-200 dark:border-neutral-800 rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden p-5 sm:p-6 space-y-4"
      >
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-2xl bg-amber-500/10 text-amber-500 shrink-0">
            <KeyRound className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-extrabold text-neutral-900 dark:text-neutral-100">
              {t('security.yourBackupCodes', 'Your backup codes')}
            </h3>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
              {t(
                'security.backupCodesViewAnytimeDesc',
                'Each code can be used once to log in if you lose your 2-step method. You can view your unused codes anytime in Security > Backup codes.'
              )}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 p-3.5 rounded-2xl bg-neutral-100 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800">
          {oneTimeBackupCodes.map((code) => (
            <div
              key={code}
              className="py-1.5 px-2.5 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200/80 dark:border-neutral-800 text-center font-mono text-xs font-bold text-neutral-900 dark:text-neutral-100 tracking-wider"
            >
              {code}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(oneTimeBackupCodes.join('\n'));
                setCopiedBackupCodes(true);
                setTimeout(() => setCopiedBackupCodes(false), 2000);
              } catch {}
            }}
            className="h-10 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-xs font-bold text-neutral-800 dark:text-neutral-100 flex items-center justify-center gap-1.5 cursor-pointer"
          >
            {copiedBackupCodes ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copiedBackupCodes ? t('action.copied', 'Copied') : t('security.copyCodes', 'Copy codes')}</span>
          </button>

          <button
            type="button"
            onClick={() => downloadBackupCodesFile(oneTimeBackupCodes)}
            className="h-10 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-xs font-bold text-neutral-800 dark:text-neutral-100 flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{t('action.download', 'Download')}</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => setOneTimeBackupCodes(null)}
          className="w-full h-11 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold transition-colors cursor-pointer"
        >
          {t('action.done', 'Done')}
        </button>
      </div>
    </div>
  );

  // ==================== VIEW: PART A1 ACCOUNT INFORMATION ====================
  if (view === 'account_info') {
    return (
      <div className="space-y-4">
        {phoneMsg && (
          <div
            className={cn(
              'p-3.5 rounded-2xl border text-xs font-medium',
              phoneMsg.type === 'ok'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                : 'bg-red-500/10 border-red-500/30 text-red-600 dark:text-red-400'
            )}
          >
            {phoneMsg.text}
          </div>
        )}

        <div className="p-5 rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs space-y-5">
          {/* Email (Read-only) */}
          <div className="flex items-start justify-between gap-3 pb-4 border-b border-neutral-100 dark:border-neutral-800">
            <div className="flex items-start gap-3 min-w-0">
              <div className="p-2.5 rounded-2xl bg-blue-500/10 text-blue-600 dark:text-blue-400 shrink-0">
                <Mail className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-neutral-500 dark:text-neutral-400">
                  {t('account.emailLabel', 'Email address')}
                </div>
                <div className="text-sm font-bold text-neutral-900 dark:text-neutral-100 break-all mt-0.5">
                  {securityState?.email || currentUser.email || t('account.notSet', 'Not set')}
                </div>
              </div>
            </div>
            <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-neutral-100 dark:bg-neutral-800 text-neutral-500 shrink-0">
              {t('account.readOnly', 'Read-only')}
            </span>
          </div>

          {/* Masked Phone Number + Change Phone */}
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="p-2.5 rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 shrink-0">
                  <Phone className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-neutral-500 dark:text-neutral-400">
                    {t('account.phoneLabel', 'Phone number')}
                  </div>
                  <div className="text-sm font-bold font-mono text-neutral-900 dark:text-neutral-100 mt-0.5">
                    {securityState?.maskedPhone || t('account.notSet', 'Not set')}
                  </div>
                </div>
              </div>
              {!editingPhone && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingPhone(true);
                    setPhoneMsg(null);
                  }}
                  className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors cursor-pointer shrink-0"
                >
                  {t('account.changePhone', 'Change phone')}
                </button>
              )}
            </div>

            {editingPhone && (
              <form
                onSubmit={handleSavePhone}
                className="p-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800/40 border border-neutral-200 dark:border-neutral-700/60 space-y-3"
              >
                <div className="text-xs font-bold text-neutral-800 dark:text-neutral-200">
                  {t('account.enterNewPhone', 'Enter your new phone number')}
                </div>
                <div className="flex gap-2">
                  <select
                    aria-label={t('account.countryCode', 'Country code')}
                    value={phoneDialCode}
                    onChange={(e) => setPhoneDialCode(e.target.value)}
                    className="w-28 h-11 px-2.5 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 text-xs font-semibold text-neutral-900 dark:text-neutral-100"
                  >
                    {PHONE_COUNTRIES.map((c) => (
                      <option key={`${c.code}-${c.dialCode}`} value={c.dialCode}>
                        {c.flag} {c.dialCode}
                      </option>
                    ))}
                  </select>
                  <input
                    type="tel"
                    required
                    value={phoneInput}
                    onChange={(e) => setPhoneInput(e.target.value)}
                    placeholder="9876543210"
                    className="flex-1 h-11 px-3.5 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 text-sm text-neutral-900 dark:text-neutral-100"
                  />
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingPhone(false);
                      setPhoneInput('');
                    }}
                    className="px-3.5 h-10 rounded-xl bg-neutral-200 dark:bg-neutral-700 text-xs font-semibold text-neutral-700 dark:text-neutral-200 cursor-pointer"
                  >
                    {t('action.cancel', 'Cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={phoneSaving}
                    className="px-4 h-10 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    {phoneSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{t('action.save', 'Save')}</span>
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ==================== VIEW: PART A2 PASSWORD / SET PASSWORD ====================
  if (view === 'account_password') {
    const hasPassword = Boolean(securityState?.hasPassword);
    return (
      <div className="space-y-4">
        {passMsg && (
          <div
            className={cn(
              'p-3.5 rounded-2xl border text-xs font-medium',
              passMsg.type === 'ok'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                : 'bg-red-500/10 border-red-500/30 text-red-600 dark:text-red-400'
            )}
          >
            {passMsg.text}
          </div>
        )}

        {credentialsCloudWarning && hasPassword && (
          <div className="p-3.5 rounded-2xl border bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs font-medium flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{credentialsCloudWarning}</span>
            </div>
            <button
              type="button"
              disabled={cloudSyncBusy}
              onClick={() => void handleSyncCloudBackupWithGoogle('credentials')}
              className="self-start sm:self-auto px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shrink-0 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              {cloudSyncBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5" />
              )}
              <span>{t('security.confirmWithGoogleBtn', 'Confirm with Google')}</span>
            </button>
          </div>
        )}

        <form
          onSubmit={handlePasswordSubmit}
          className="p-5 rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs space-y-4"
        >
          <div>
            <h3 className="text-base font-extrabold text-neutral-900 dark:text-neutral-100">
              {hasPassword ? t('account.changePassword', 'Change password') : t('account.setPassword', 'Set password')}
            </h3>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
              {hasPassword
                ? t(
                    'account.changePasswordDesc',
                    'Your new password must be at least 8 characters and will log out your other signed-in devices.'
                  )
                : t(
                    'account.setPasswordDesc',
                    'Add a password so you can also log in with your email/username and password.'
                  )}
            </p>
          </div>

          {hasPassword && (
            <div>
              <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-300 mb-1.5">
                {t('account.currentPassword', 'Current password')}
              </label>
              <input
                type={showPassFields ? 'text' : 'password'}
                required
                value={currentPass}
                onChange={(e) => setCurrentPass(e.target.value)}
                placeholder={t('account.enterCurrentPassword', 'Enter current password')}
                className="w-full h-11 px-3.5 rounded-xl bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 text-sm text-neutral-900 dark:text-neutral-100"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-300 mb-1.5">
              {t('account.newPassword', 'New password')}
            </label>
            <input
              type={showPassFields ? 'text' : 'password'}
              required
              minLength={8}
              value={newPass}
              onChange={(e) => setNewPass(e.target.value)}
              placeholder={t('account.atLeast8Chars', 'At least 8 characters')}
              className="w-full h-11 px-3.5 rounded-xl bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 text-sm text-neutral-900 dark:text-neutral-100"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-300 mb-1.5">
              {t('account.confirmNewPassword', 'Confirm new password')}
            </label>
            <input
              type={showPassFields ? 'text' : 'password'}
              required
              minLength={8}
              value={confirmPass}
              onChange={(e) => setConfirmPass(e.target.value)}
              placeholder={t('account.reenterNewPassword', 'Re-enter new password')}
              className="w-full h-11 px-3.5 rounded-xl bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 text-sm text-neutral-900 dark:text-neutral-100"
            />
          </div>

          <button
            type="button"
            onClick={() => setShowPassFields((p) => !p)}
            className="text-xs font-semibold text-blue-600 dark:text-blue-400 inline-flex items-center gap-1.5 cursor-pointer"
          >
            {showPassFields ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            <span>{showPassFields ? t('action.hidePasswords', 'Hide passwords') : t('action.showPasswords', 'Show passwords')}</span>
          </button>

          <button
            type="submit"
            disabled={passSaving}
            className="w-full h-11 rounded-2xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-bold flex items-center justify-center gap-2 cursor-pointer"
          >
            {passSaving && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{hasPassword ? t('account.saveNewPassword', 'Save new password') : t('account.setPasswordBtn', 'Set password')}</span>
          </button>
        </form>
      </div>
    );
  }

  // ==================== VIEW: PART B PASSKEYS ====================
  if (view === 'account_passkeys') {
    return (
      <div className="space-y-4">
        {passkeyMsg && (
          <div
            className={cn(
              'p-3.5 rounded-2xl border text-xs font-medium flex items-center justify-between gap-2',
              passkeyMsg.type === 'ok'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                : 'bg-red-500/10 border-red-500/30 text-red-600 dark:text-red-400'
            )}
          >
            <span>{passkeyMsg.text}</span>
            {passkeyMsg.type === 'err' && (
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="px-2.5 py-1 rounded-lg bg-red-500/15 font-bold shrink-0 cursor-pointer"
              >
                {t('action.retry', 'Retry')}
              </button>
            )}
          </div>
        )}

        {credentialsCloudWarning && passkeys.length > 0 && (
          <div className="p-3.5 rounded-2xl border bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs font-medium flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{credentialsCloudWarning}</span>
            </div>
            <button
              type="button"
              disabled={cloudSyncBusy}
              onClick={() => void handleSyncCloudBackupWithGoogle('credentials')}
              className="self-start sm:self-auto px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shrink-0 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              {cloudSyncBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5" />
              )}
              <span>{t('security.confirmWithGoogleBtn', 'Confirm with Google')}</span>
            </button>
          </div>
        )}

        <div className="p-5 rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-2xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 shrink-0">
                <Fingerprint className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-extrabold text-neutral-900 dark:text-neutral-100">
                  {t('account.passkey', 'Passkey')}
                </h3>
                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                  {t(
                    'security.passkeyDesc',
                    'Sign in faster with your fingerprint, face, or device screen lock.'
                  )}
                </p>
              </div>
            </div>
          </div>

          {!passkeySupport.supported ? (
            <div className="p-3.5 rounded-2xl bg-neutral-100 dark:bg-neutral-800/60 text-xs text-neutral-600 dark:text-neutral-400 font-medium">
              {t('security.passkeyNotAvailable', 'Not available on this device')}
            </div>
          ) : (
            <button
              type="button"
              disabled={passkeyBusy}
              onClick={handleStartCreatePasskey}
              className="w-full h-11 rounded-2xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-bold flex items-center justify-center gap-2 cursor-pointer"
            >
              {passkeyBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              <span>{t('security.createPasskey', 'Create a passkey')}</span>
            </button>
          )}

          {passkeySupport.isAndroidNative && (
            <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
              {t('security.passkeyAndroidNote', 'Passkeys need Google Play services on Android.')}
            </p>
          )}

          <div className="pt-2 border-t border-neutral-100 dark:border-neutral-800 space-y-2.5">
            <div className="text-xs font-bold text-neutral-500 dark:text-neutral-400 uppercase tracking-wider">
              {t('security.savedPasskeys', 'Saved passkeys')}
            </div>

            {passkeysLoading ? (
              <div className="py-6 flex justify-center">
                <Loader2 className="w-5 h-5 animate-spin text-blue-500" />
              </div>
            ) : passkeys.length === 0 ? (
              <div className="py-4 text-xs text-neutral-500 text-center">
                {t('security.noPasskeysYet', 'No passkeys added yet.')}
              </div>
            ) : (
              <div className="space-y-2">
                {passkeys.map((pk) => (
                  <div
                    key={pk.id}
                    className="p-3.5 rounded-2xl bg-neutral-50 dark:bg-neutral-800/40 border border-neutral-200 dark:border-neutral-800 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Fingerprint className="w-5 h-5 text-indigo-500 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-neutral-900 dark:text-neutral-100 truncate">
                          {pk.name}
                        </div>
                        <div className="text-[11px] text-neutral-500 dark:text-neutral-400">
                          {t('security.addedLabel', 'Added')} {formatDateTime(pk.createdAt)}
                          {pk.lastUsedAt ? ` • ${t('security.lastUsed', 'Last used')} ${formatDateTime(pk.lastUsedAt)}` : ''}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={passkeyBusy}
                      onClick={() => handleDeletePasskey(pk)}
                      aria-label={t('action.delete', 'Delete')}
                      className="p-2 rounded-xl text-neutral-400 hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Super Admin Android SHA-256 signing fingerprint helper */}
        {passkeySupport.isAndroidNative && securityState?.isSuperAdmin && androidFingerprint && (
          <div className="p-5 rounded-3xl bg-white dark:bg-neutral-900 border border-amber-500/30 shadow-xs space-y-2.5">
            <div className="text-xs font-extrabold text-amber-600 dark:text-amber-400">
              {t('security.adminSigningFingerprint', 'App signing fingerprint (for admin)')}
            </div>
            <div className="p-3 rounded-xl bg-neutral-100 dark:bg-neutral-950 font-mono text-[11px] text-neutral-800 dark:text-neutral-200 break-all">
              {androidFingerprint}
            </div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                {t(
                  'security.addRenderEnvHint',
                  'Add this value to the Render variable ANDROID_SHA256_FINGERPRINTS'
                )}
              </p>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(androidFingerprint);
                    setCopiedFingerprint(true);
                    setTimeout(() => setCopiedFingerprint(false), 2000);
                  } catch {}
                }}
                className="px-3 py-1.5 rounded-xl bg-neutral-100 dark:bg-neutral-800 text-xs font-bold text-neutral-800 dark:text-neutral-200 inline-flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                {copiedFingerprint ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedFingerprint ? t('action.copied', 'Copied') : t('action.copy', 'Copy')}</span>
              </button>
            </div>
          </div>
        )}

        {/* Passkey Name Prompt Modal */}
        {newPasskeyNameModal && (
          <div className="fixed inset-0 z-[72] flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-xs p-0 sm:p-4">
            <form
              onSubmit={handleConfirmCreatePasskey}
              className="w-full sm:max-w-sm bg-white dark:bg-neutral-900 border-t sm:border border-neutral-200 dark:border-neutral-800 rounded-t-3xl sm:rounded-3xl p-5 space-y-4 shadow-2xl"
            >
              <h4 className="text-base font-extrabold text-neutral-900 dark:text-neutral-100">
                {t('security.nameYourPasskey', 'Name this passkey')}
              </h4>
              <input
                type="text"
                maxLength={64}
                required
                value={newPasskeyNameModal.name}
                onChange={(e) =>
                  setNewPasskeyNameModal((prev) => (prev ? { ...prev, name: e.target.value } : null))
                }
                placeholder={t('security.passkeyNamePlaceholder', 'e.g. My Android Phone')}
                className="w-full h-11 px-3.5 rounded-xl bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 text-sm text-neutral-900 dark:text-neutral-100"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setNewPasskeyNameModal(null)}
                  className="flex-1 h-11 rounded-2xl bg-neutral-100 dark:bg-neutral-800 text-xs font-bold text-neutral-700 dark:text-neutral-200 cursor-pointer"
                >
                  {t('action.cancel', 'Cancel')}
                </button>
                <button
                  type="submit"
                  className="flex-1 h-11 rounded-2xl bg-blue-600 hover:bg-blue-700 text-xs font-bold text-white cursor-pointer"
                >
                  {t('action.continue', 'Continue')}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    );
  }

  // ==================== VIEW: PART C1 SECURITY ALERTS ====================
  if (view === 'security_alerts') {
    if (selectedAlert) {
      return (
        <div className="p-5 rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs space-y-4">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-2xl bg-amber-500/10 text-amber-500 shrink-0">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-extrabold text-neutral-900 dark:text-neutral-100">
                {selectedAlert.title}
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                {formatDateTime(selectedAlert.createdAt)}
              </p>
            </div>
          </div>

          {selectedAlert.detail && (
            <p className="text-sm text-neutral-700 dark:text-neutral-200 leading-relaxed bg-neutral-50 dark:bg-neutral-800/50 p-3.5 rounded-2xl">
              {selectedAlert.detail}
            </p>
          )}

          <div className="space-y-2 text-xs text-neutral-600 dark:text-neutral-400 pt-1">
            {selectedAlert.deviceLabel && (
              <div className="flex items-center gap-2">
                <Smartphone className="w-4 h-4 shrink-0 text-neutral-400" />
                <span>
                  {t('security.deviceLabel', 'Device')}: <strong className="text-neutral-900 dark:text-neutral-100">{selectedAlert.deviceLabel}</strong>
                </span>
              </div>
            )}
            {selectedAlert.city && (
              <div className="flex items-center gap-2">
                <MapPin className="w-4 h-4 shrink-0 text-neutral-400" />
                <span>
                  {t('security.locationLabel', 'Location')}: <strong className="text-neutral-900 dark:text-neutral-100">{selectedAlert.city}</strong>
                </span>
              </div>
            )}
          </div>
        </div>
      );
    }

    const unreadAlerts = alerts.filter((a) => !a.readAt).length;
    return (
      <div className="space-y-4">
        {alertsMsg && (
          <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-400 font-medium flex items-center justify-between gap-2">
            <span>{alertsMsg}</span>
            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              className="px-2.5 py-1 rounded-lg bg-red-500/15 font-bold shrink-0 cursor-pointer"
            >
              {t('action.retry', 'Retry')}
            </button>
          </div>
        )}

        <div className="rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs overflow-hidden">
          <div className="px-5 py-3.5 border-b border-neutral-100 dark:border-neutral-800 flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-neutral-500 dark:text-neutral-400 uppercase tracking-wider">
              {t('security.recentActivity', 'Recent security activity')}
            </span>
            {unreadAlerts > 0 && (
              <button
                type="button"
                onClick={handleMarkAllAlertsRead}
                className="text-xs font-bold text-blue-600 dark:text-blue-400 inline-flex items-center gap-1 hover:underline cursor-pointer"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                <span>{t('action.markAllRead', 'Mark all read')}</span>
              </button>
            )}
          </div>

          {alertsLoading ? (
            <div className="py-10 flex justify-center">
              <Loader2 className="w-5 h-5 animate-spin text-blue-500" />
            </div>
          ) : alerts.length === 0 ? (
            <div className="p-8 text-center text-xs text-neutral-500">
              {t('security.noAlertsYet', 'No security alerts yet. Important account events will appear here.')}
            </div>
          ) : (
            <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
              {alerts.map((alert) => {
                const isUnread = !alert.readAt;
                return (
                  <button
                    key={alert.id}
                    type="button"
                    onClick={() => handleOpenAlertDetail(alert)}
                    className={cn(
                      'w-full p-4 flex items-center justify-between gap-3 text-start hover:bg-neutral-50 dark:hover:bg-neutral-800/40 transition-colors cursor-pointer',
                      isUnread && 'bg-blue-50/40 dark:bg-blue-950/15'
                    )}
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="relative mt-0.5 shrink-0">
                        <ShieldAlert className="w-5 h-5 text-amber-500" />
                        {isUnread && (
                          <span className="absolute -top-0.5 -end-0.5 w-2.5 h-2.5 rounded-full bg-blue-600 ring-2 ring-white dark:ring-neutral-900" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-neutral-900 dark:text-neutral-100 truncate">
                          {alert.title}
                        </div>
                        <div className="text-xs text-neutral-500 dark:text-neutral-400 truncate mt-0.5">
                          {[alert.deviceLabel, alert.city, formatDateTime(alert.createdAt)].filter(Boolean).join(' • ')}
                        </div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-neutral-400 shrink-0" />
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ==================== VIEW: PART C2 YOUR DEVICES ====================
  if (view === 'security_devices') {
    const otherDevicesCount = devices.filter((d) => !d.isCurrent).length;
    return (
      <div className="space-y-4">
        {devicesMsg && (
          <div
            className={cn(
              'p-3.5 rounded-2xl border text-xs font-medium flex items-center justify-between gap-2',
              devicesMsg.type === 'ok'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                : 'bg-red-500/10 border-red-500/30 text-red-600 dark:text-red-400'
            )}
          >
            <span>{devicesMsg.text}</span>
            {devicesMsg.type === 'err' && (
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="px-2.5 py-1 rounded-lg bg-red-500/15 font-bold shrink-0 cursor-pointer"
              >
                {t('action.retry', 'Retry')}
              </button>
            )}
          </div>
        )}

        <div className="rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs overflow-hidden divide-y divide-neutral-100 dark:divide-neutral-800">
          <div className="px-5 py-3.5 flex items-center justify-between">
            <span className="text-xs font-bold text-neutral-500 dark:text-neutral-400 uppercase tracking-wider">
              {t('security.signedInDevices', 'Where you are signed in')}
            </span>
          </div>

          {devicesLoading ? (
            <div className="py-10 flex justify-center">
              <Loader2 className="w-5 h-5 animate-spin text-blue-500" />
            </div>
          ) : devices.length === 0 ? (
            <div className="p-8 text-center text-xs text-neutral-500">
              {t('security.noDevicesFound', 'No active signed-in devices found.')}
            </div>
          ) : (
            devices.map((dev) => (
              <div key={dev.tokenId} className="p-4 flex items-center justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="p-2.5 rounded-2xl bg-blue-500/10 text-blue-600 dark:text-blue-400 shrink-0">
                    {dev.platform === 'android' || dev.platform === 'ios' ? (
                      <Smartphone className="w-5 h-5" />
                    ) : (
                      <Monitor className="w-5 h-5" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-neutral-900 dark:text-neutral-100 truncate">
                        {dev.deviceName}
                      </span>
                      {dev.isCurrent && (
                        <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                          {t('security.thisDevice', 'This device')}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span>{dev.city || t('security.unknownCity', 'Location unavailable')}</span>
                      <span>•</span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {formatDateTime(dev.lastActiveAt)}
                      </span>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={deviceBusyId !== null}
                  onClick={() => handleRevokeSingleDevice(dev)}
                  className="px-3 py-1.5 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 text-xs font-bold shrink-0 cursor-pointer disabled:opacity-50"
                >
                  {deviceBusyId === dev.tokenId ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    t('action.logOut', 'Log out')
                  )}
                </button>
              </div>
            ))
          )}
        </div>

        {otherDevicesCount > 0 && (
          <div className="p-4 rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs">
            {!confirmLogoutOthers ? (
              <button
                type="button"
                disabled={deviceBusyId !== null}
                onClick={() => setConfirmLogoutOthers(true)}
                className="w-full h-11 rounded-2xl bg-red-50 hover:bg-red-100 dark:bg-red-950/30 dark:hover:bg-red-950/50 text-red-600 dark:text-red-400 text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>{t('security.logoutAllOtherDevices', 'Log out of all other devices')}</span>
              </button>
            ) : (
              <div className="space-y-3">
                <div className="flex items-start gap-2.5 text-xs text-neutral-700 dark:text-neutral-300">
                  <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                  <span>
                    {t(
                      'security.logoutOthersConfirmText',
                      'Log out of all other devices except this one?'
                    )}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmLogoutOthers(false)}
                    className="h-10 rounded-xl bg-neutral-100 dark:bg-neutral-800 text-xs font-bold text-neutral-700 dark:text-neutral-200 cursor-pointer"
                  >
                    {t('action.cancel', 'Cancel')}
                  </button>
                  <button
                    type="button"
                    onClick={handleRevokeOtherDevices}
                    className="h-10 rounded-xl bg-red-600 hover:bg-red-700 text-xs font-bold text-white cursor-pointer"
                  >
                    {t('action.confirm', 'Confirm')}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // ==================== VIEW: PART D1 2-STEP VERIFICATION ====================
  if (view === 'security_two_step') {
    const emailMethodAvailable = twoStepStatus?.emailAvailable ?? true;
    const googleMethodAvailable = twoStepStatus?.googleAvailable ?? true;
    const methodLabel =
      twoStepStatus?.method === 'google'
        ? t('security.methodGoogle', 'Google account')
        : twoStepStatus?.method === 'totp'
          ? t('security.methodAuthenticator', 'Authenticator app')
          : twoStepStatus?.method === 'password'
            ? t('security.methodPassword', 'Account password')
            : t('security.methodEmail', 'Email (OTP / verification link)');

    return (
      <div className="space-y-4">
        {backupCodesOverlay}

        {twoStepMsg && (
          <div
            className={cn(
              'p-3.5 rounded-2xl border text-xs font-medium flex items-center justify-between gap-2',
              twoStepMsg.type === 'ok'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                : 'bg-red-500/10 border-red-500/30 text-red-600 dark:text-red-400'
            )}
          >
            <span>{twoStepMsg.text}</span>
            {twoStepMsg.type === 'err' && (
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="px-2.5 py-1 rounded-lg bg-red-500/15 font-bold shrink-0 cursor-pointer"
              >
                {t('action.retry', 'Retry')}
              </button>
            )}
          </div>
        )}

        {twoStepCloudWarning && twoStepStatus?.enabled && (
          <div className="p-3.5 rounded-2xl border bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs font-medium flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{twoStepCloudWarning}</span>
            </div>
            <button
              type="button"
              disabled={cloudSyncBusy}
              onClick={() => void handleSyncCloudBackupWithGoogle()}
              className="self-start sm:self-auto px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shrink-0 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              {cloudSyncBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5" />
              )}
              <span>{t('security.confirmWithGoogleBtn', 'Confirm with Google')}</span>
            </button>
          </div>
        )}

        <div className="p-5 rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs space-y-4">
          {twoStepLoading ? (
            <div className="py-8 flex justify-center">
              <Loader2 className="w-5 h-5 animate-spin text-blue-500" />
            </div>
          ) : !twoStepStatus ? (
            <div className="py-6 text-center space-y-2">
              <p className="text-xs text-neutral-500">{t('security.couldNotLoadTwoStep', 'Could not load 2-step settings.')}</p>
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="px-3.5 py-1.5 rounded-xl bg-blue-600 text-white text-xs font-bold cursor-pointer"
              >
                {t('action.retry', 'Retry')}
              </button>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="p-2.5 rounded-2xl bg-blue-500/10 text-blue-600 dark:text-blue-400 shrink-0">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-extrabold text-neutral-900 dark:text-neutral-100">
                      {t('security.twoStep', '2-step verification')}
                    </h3>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                      {twoStepStatus.enabled
                        ? `${t('security.twoStepActiveMethod', 'Active method')}: ${methodLabel}`
                        : t(
                            'security.twoStepOffDesc',
                            'Confirm with Google or email to turn on 2-step verification directly.'
                          )}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={twoStepStatus.enabled}
                  disabled={twoStepBusy}
                  onClick={handleToggleTwoStep}
                  className={cn(
                    'relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 disabled:opacity-60',
                    twoStepStatus.enabled ? 'bg-blue-600' : 'bg-neutral-300 dark:bg-neutral-700'
                  )}
                >
                  <span
                    className={cn(
                      'pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-md transition duration-200',
                      twoStepStatus.enabled ? 'ltr:translate-x-5 rtl:-translate-x-5' : 'translate-x-0'
                    )}
                  />
                </button>
              </div>

              {twoStepStatus.enabled && !twoStepSetup && (
                <div className="pt-3 border-t border-neutral-100 dark:border-neutral-800 flex items-center justify-between gap-3">
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    {twoStepStatus.method === 'google'
                      ? t(
                          'security.googleMethodExplain',
                          'Google logins finish directly; email/password logins ask for Google confirmation.'
                        )
                      : twoStepStatus.method === 'email'
                        ? t(
                            'security.emailMethodExplain',
                            'Sends a 6-digit OTP to your email, or an email verification link after the daily limit.'
                          )
                        : twoStepStatus.method === 'password'
                          ? t('security.methodPasswordDesc', 'Requires your account password as a second step when signing in.')
                          : t('security.methodTotpDesc', 'Uses 6-digit codes from your authenticator app.')}
                  </p>
                  <button
                    type="button"
                    disabled={twoStepBusy}
                    onClick={() => openTwoStepMethodChooser()}
                    className="px-3 py-1.5 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-xs font-bold text-neutral-800 dark:text-neutral-100 shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    {t('security.changeMethod', 'Change method')}
                  </button>
                </div>
              )}

              {twoStepSetup && (
                <form
                  onSubmit={handleConfirmEnableTwoStep}
                  className="pt-4 border-t border-neutral-100 dark:border-neutral-800 space-y-4"
                >
                  <div className="text-xs font-bold text-neutral-700 dark:text-neutral-200">
                    {t('security.chooseSecondStepMethod', 'Choose your second-step method')}
                  </div>

                  <div className="space-y-2.5">
                    {/* Option 1: Google */}
                    <button
                      type="button"
                      disabled={!googleMethodAvailable}
                      onClick={() =>
                        setTwoStepSetup((p) => (p ? { ...p, selectedMethod: 'google', totpData: null } : null))
                      }
                      className={cn(
                        'w-full p-3.5 rounded-2xl border text-start transition-all cursor-pointer disabled:opacity-50',
                        twoStepSetup.selectedMethod === 'google'
                          ? 'bg-blue-50/70 dark:bg-blue-950/30 border-blue-500/60'
                          : 'bg-neutral-50 dark:bg-neutral-800/40 border-neutral-200 dark:border-neutral-800'
                      )}
                    >
                      <div className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                        {t('security.methodGoogle', 'Google account')}
                      </div>
                      <div className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                        {t(
                          'security.methodGoogleDesc',
                          'Verify with Google when signing in with password; Google sign-in verifies automatically.'
                        )}
                      </div>
                    </button>

                    {/* Option 2: Email (OTP + automatic verification link after daily limit) */}
                    <button
                      type="button"
                      disabled={!emailMethodAvailable}
                      onClick={() =>
                        setTwoStepSetup((p) => (p ? { ...p, selectedMethod: 'email', totpData: null } : null))
                      }
                      className={cn(
                        'w-full p-3.5 rounded-2xl border text-start transition-all cursor-pointer disabled:opacity-50',
                        twoStepSetup.selectedMethod === 'email'
                          ? 'bg-blue-50/70 dark:bg-blue-950/30 border-blue-500/60'
                          : 'bg-neutral-50 dark:bg-neutral-800/40 border-neutral-200 dark:border-neutral-800'
                      )}
                    >
                      <div className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                        {t('security.methodEmail', 'Email (OTP / verification link)')}
                      </div>
                      <div className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                        {emailMethodAvailable
                          ? twoStepStatus.emailMode === 'verification_link'
                            ? t(
                                'security.methodEmailLinkActiveDesc',
                                'Sends a 6-digit OTP normally, and automatically uses an email confirmation link after the daily limit.'
                              )
                            : t(
                                'security.methodEmailDesc',
                                'Send a 6-digit code to your registered email (switches to confirmation link after daily limit).'
                              )
                          : t('security.methodEmailUnavailable', 'Email verification is temporarily unavailable right now.')}
                      </div>
                    </button>

                    {/* Option 3: Password */}
                    <button
                      type="button"
                      disabled={!twoStepStatus.hasPassword}
                      onClick={() =>
                        setTwoStepSetup((p) => (p ? { ...p, selectedMethod: 'password', totpData: null } : null))
                      }
                      className={cn(
                        'w-full p-3.5 rounded-2xl border text-start transition-all cursor-pointer disabled:opacity-50',
                        twoStepSetup.selectedMethod === 'password'
                          ? 'bg-blue-50/70 dark:bg-blue-950/30 border-blue-500/60'
                          : 'bg-neutral-50 dark:bg-neutral-800/40 border-neutral-200 dark:border-neutral-800'
                      )}
                    >
                      <div className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                        {t('security.methodPassword', 'Account password')}
                      </div>
                      <div className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                        {twoStepStatus.hasPassword
                          ? t('security.methodPasswordDesc', 'Require your password as a second step when signing in.')
                          : t('security.setPasswordFirst', 'Set a password in Account > Password first.')}
                      </div>
                    </button>

                    {/* Option 4: Authenticator app (hidden cleanly when TWO_STEP_ENC_KEY missing) */}
                    {twoStepStatus.totpAvailable && (
                      <button
                        type="button"
                        onClick={() => {
                          setTwoStepSetup((p) => (p ? { ...p, selectedMethod: 'totp' } : null));
                          void startTotpPreparation(twoStepSetup.stepUpToken);
                        }}
                        className={cn(
                          'w-full p-3.5 rounded-2xl border text-start transition-all cursor-pointer',
                          twoStepSetup.selectedMethod === 'totp'
                            ? 'bg-blue-50/70 dark:bg-blue-950/30 border-blue-500/60'
                            : 'bg-neutral-50 dark:bg-neutral-800/40 border-neutral-200 dark:border-neutral-800'
                        )}
                      >
                        <div className="flex items-center gap-2 text-sm font-bold text-neutral-900 dark:text-neutral-100">
                          <QrCode className="w-4 h-4 text-blue-500" />
                          <span>{t('security.methodAuthenticator', 'Authenticator app')}</span>
                        </div>
                        <div className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                          {t('security.methodTotpDesc', 'Use Google Authenticator, Authy, or any 6-digit TOTP app.')}
                        </div>
                      </button>
                    )}
                  </div>

                  {/* TOTP QR + Verify Input */}
                  {twoStepSetup.selectedMethod === 'totp' && twoStepSetup.totpData && (
                    <div className="p-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800/40 border border-neutral-200 dark:border-neutral-800 space-y-3 text-center">
                      <img
                        src={twoStepSetup.totpData.qrDataUrl}
                        alt="Authenticator QR Code"
                        className="w-40 h-40 mx-auto rounded-2xl bg-white p-2 border border-neutral-200"
                      />
                      <div className="text-[11px] text-neutral-500 dark:text-neutral-400">
                        {t('security.manualSetupKey', 'Manual setup key')}
                      </div>
                      <div className="flex items-center justify-center gap-2">
                        <code className="px-2.5 py-1 rounded-lg bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 text-xs font-mono font-bold text-neutral-900 dark:text-neutral-100">
                          {twoStepSetup.totpData.manualKey}
                        </code>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(twoStepSetup.totpData!.manualKey);
                              setTwoStepSetup((p) => (p ? { ...p, copiedKey: true } : null));
                            } catch {}
                          }}
                          className="p-1.5 rounded-lg bg-neutral-200 dark:bg-neutral-700 text-neutral-700 dark:text-neutral-200 cursor-pointer"
                        >
                          {twoStepSetup.copiedKey ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={8}
                        required
                        value={twoStepSetup.totpCode}
                        onChange={(e) =>
                          setTwoStepSetup((p) =>
                            p ? { ...p, totpCode: e.target.value.replace(/\s+/g, '') } : null
                          )
                        }
                        placeholder={t('security.enter6DigitAppCode', 'Enter 6-digit app code')}
                        className="w-full h-11 px-4 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 text-center font-mono text-base tracking-[0.2em] font-bold text-neutral-900 dark:text-neutral-100"
                      />
                    </div>
                  )}

                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setTwoStepSetup(null)}
                      className="flex-1 h-11 rounded-2xl bg-neutral-100 dark:bg-neutral-800 text-xs font-bold text-neutral-700 dark:text-neutral-200 cursor-pointer"
                    >
                      {t('action.cancel', 'Cancel')}
                    </button>
                    <button
                      type="submit"
                      disabled={
                        twoStepBusy ||
                        (twoStepSetup.selectedMethod === 'totp' && !twoStepSetup.totpData)
                      }
                      className="flex-1 h-11 rounded-2xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-xs font-bold text-white flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {twoStepBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>
                        {twoStepStatus.enabled
                          ? t('action.saveMethod', 'Save method')
                          : t('security.turnOnTwoStep', 'Turn on')}
                      </span>
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  // ==================== VIEW: PART D2 BACKUP CODES ====================
  const activeBackupCodes = backupCodesCount?.codes || [];

  return (
    <div className="space-y-4">
      {backupCodesOverlay}

      {backupMsg && (
        <div
          className={cn(
            'p-3.5 rounded-2xl border text-xs font-medium flex items-center justify-between gap-2',
            backupMsg.type === 'ok'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
              : 'bg-red-500/10 border-red-500/30 text-red-600 dark:text-red-400'
          )}
        >
          <span>{backupMsg.text}</span>
          {backupMsg.type === 'err' && (
            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              className="px-2.5 py-1 rounded-lg bg-red-500/15 font-bold shrink-0 cursor-pointer"
            >
              {t('action.retry', 'Retry')}
            </button>
          )}
        </div>
      )}

      <div className="p-5 rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xs space-y-4">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-2xl bg-amber-500/10 text-amber-500 shrink-0">
            <KeyRound className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-extrabold text-neutral-900 dark:text-neutral-100">
              {t('security.backupCodes', 'Backup codes')}
            </h3>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
              {t(
                'security.backupCodesExplain',
                'Single-use 8-character recovery codes for 2-step login. Used codes are automatically removed.'
              )}
            </p>
          </div>
        </div>

        {backupCodesLoading ? (
          <div className="py-6 flex justify-center">
            <Loader2 className="w-5 h-5 animate-spin text-blue-500" />
          </div>
        ) : (
          <div className="space-y-3">
            <div className="p-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800/40 border border-neutral-200 dark:border-neutral-800 flex items-center justify-between">
              <span className="text-xs font-semibold text-neutral-600 dark:text-neutral-300">
                {t('security.unusedBackupCodes', 'Unused backup codes remaining')}
              </span>
              <span className="text-base font-extrabold text-neutral-900 dark:text-neutral-100">
                {backupCodesCount?.unusedCount ?? 0} / 10
              </span>
            </div>

            {activeBackupCodes.length > 0 ? (
              <div className="space-y-2.5">
                <div className="grid grid-cols-2 gap-2 p-3.5 rounded-2xl bg-neutral-100 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800">
                  {activeBackupCodes.map((code) => (
                    <div
                      key={code}
                      className="py-1.5 px-2.5 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200/80 dark:border-neutral-800 text-center font-mono text-xs font-bold text-neutral-900 dark:text-neutral-100 tracking-wider select-all"
                    >
                      {code}
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(activeBackupCodes.join('\n'));
                        setCopiedViewBackupCodes(true);
                        setTimeout(() => setCopiedViewBackupCodes(false), 2000);
                      } catch {}
                    }}
                    className="h-10 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-xs font-bold text-neutral-800 dark:text-neutral-100 flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    {copiedViewBackupCodes ? (
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {copiedViewBackupCodes ? t('action.copied', 'Copied') : t('security.copyCodes', 'Copy codes')}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => downloadBackupCodesFile(activeBackupCodes)}
                    className="h-10 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-xs font-bold text-neutral-800 dark:text-neutral-100 flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{t('action.download', 'Download')}</span>
                  </button>
                </div>
              </div>
            ) : (backupCodesCount?.unusedCount ?? 0) > 0 ? (
              <div className="p-3 rounded-2xl bg-neutral-50 dark:bg-neutral-800/40 border border-neutral-200 dark:border-neutral-800 text-xs text-neutral-500 dark:text-neutral-400">
                {t(
                  'security.legacyBackupCodesNote',
                  'These existing codes were created before code viewing was enabled. Tap below to generate 10 viewable codes anytime.'
                )}
              </div>
            ) : null}
          </div>
        )}

        <button
          type="button"
          disabled={backupCodesBusy}
          onClick={handleRegenerateBackupCodes}
          className="w-full h-11 rounded-2xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-bold flex items-center justify-center gap-2 cursor-pointer"
        >
          {backupCodesBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
          <span>{t('security.regenerateBackupCodes', 'Regenerate backup codes')}</span>
        </button>
      </div>
    </div>
  );
};
