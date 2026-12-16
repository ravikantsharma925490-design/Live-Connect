import { getAuthHeaders, syncRefreshedSessionToken } from '@/src/lib/authHeader';
import { getClientDeviceId } from '@/src/lib/deviceId';
import { getCachedDeviceLabel, getClientPlatform, PasskeyVaultEntry } from '@/src/lib/passkeyClient';
import {
  AccountSecurityState,
  DeviceSessionItem,
  PasskeyItem,
  SecurityAlertItem,
  TwoStepMethod,
} from '@/src/types';

export interface CredentialsFirestoreSyncPayload {
  userId: string;
  passwordHashEnc: string | null;
  passwordUpdatedAt: string | null;
  passkeysEnc: string | null;
  passkeysCount: number;
}

function publicDeviceHeaders(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  return {
    'x-device-id': getClientDeviceId(),
    'x-device-name': getCachedDeviceLabel(),
    'x-device-platform': getClientPlatform(),
  };
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 12000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error('Request timed out. Please check your connection and try again.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function parseJsonResponse(res: Response): Promise<any> {
  const data = await res.json().catch(() => ({}));
  syncRefreshedSessionToken(res, data?.sessionToken);
  if (res.status === 401 && data?.code === 'FORCE_LOGOUT' && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('liveconnect_force_logout'));
  }
  return data;
}

export async function getAccountSecurityStateApi(): Promise<AccountSecurityState> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/account/security-state', { headers });
  const data = await parseJsonResponse(res);
  if (!res.ok) throw new Error(data?.error || 'Failed to load account security info.');
  return data as AccountSecurityState;
}

export async function updateAccountPhoneApi(phoneNumber: string, countryDialCode: string): Promise<{
  success: boolean;
  maskedPhone: string;
  phoneHash: string;
  previousPhoneHash: string | null;
  e164PhoneForSync: string;
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/account/phone', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ phoneNumber, countryDialCode }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || 'Failed to update phone number.');
  }
  return data;
}

export async function changeAccountPasswordApi(currentPassword: string, newPassword: string): Promise<{
  success: boolean;
  message: string;
  credentialsSynced?: boolean;
  credentialsPayload?: CredentialsFirestoreSyncPayload;
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/account/password/change', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || 'Failed to change password.');
  }
  return data;
}

export async function setAccountPasswordApi(stepUpToken: string, newPassword: string): Promise<{
  success: boolean;
  message: string;
  credentialsSynced?: boolean;
  credentialsPayload?: CredentialsFirestoreSyncPayload;
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/account/password/set', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ stepUpToken, newPassword }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || 'Failed to set password.');
  }
  return data;
}

export async function stepUpGoogleApi(idToken: string, purpose: string): Promise<{
  success: boolean;
  stepUpToken: string;
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/auth/step-up/google', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ idToken, purpose }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.success || !data?.stepUpToken) {
    throw new Error(data?.error || 'Google confirmation failed.');
  }
  return data;
}

export interface StepUpQuotaStatus {
  dailyUsed: number;
  dailyLimit: number;
  remaining: number;
  exhausted: boolean;
  smtpConfigured: boolean;
  mode: 'otp' | 'verification_link';
  emailHint?: string | null;
}

export async function stepUpGetStatusApi(): Promise<StepUpQuotaStatus> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/auth/step-up/status', { headers });
  const data = await parseJsonResponse(res);
  if (!res.ok) {
    throw new Error(data?.error || 'Failed to check verification status.');
  }
  return data as StepUpQuotaStatus;
}

export async function stepUpSendOtpApi(purpose?: string): Promise<{
  success: boolean;
  available: boolean;
  mode?: 'otp' | 'verification_link';
  linkSent?: boolean;
  challengeId?: string;
  expiresInSeconds?: number;
  cooldownSeconds?: number;
  alreadyActive?: boolean;
  remainingSeconds?: number;
  emailHint?: string | null;
  dailyUsed?: number;
  dailyLimit?: number;
  remaining?: number;
  exhausted?: boolean;
  reason?: string;
  message?: string;
  error?: string;
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/auth/step-up/send-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ purpose: purpose || '*' }),
  });
  const data = await parseJsonResponse(res);
  if (res.status === 429) {
    const err: any = new Error(data?.error || 'Please wait before requesting another verification.');
    err.retryAfterSeconds = data?.retryAfterSeconds;
    throw err;
  }
  return data;
}

export async function stepUpStartLinkApi(
  purpose: string,
  forceNew = false
): Promise<{
  success: boolean;
  mode: 'verification_link';
  linkSent: boolean;
  alreadyActive?: boolean;
  challengeId?: string;
  expiresInSeconds?: number;
  cooldownSeconds?: number;
  emailHint?: string | null;
  dailyUsed?: number;
  dailyLimit?: number;
  remaining?: number;
  error?: string;
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/auth/step-up/link/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ purpose, forceNew }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.success) {
    const err: any = new Error(data?.error || 'Could not send verification link.');
    err.retryAfterSeconds = data?.retryAfterSeconds;
    throw err;
  }
  return data;
}

export async function stepUpCheckLinkStatusApi(
  challengeId: string,
  purpose: string
): Promise<{
  verified: boolean;
  expired?: boolean;
  stepUpToken?: string;
}> {
  const headers = await getAuthHeaders();
  const params = new URLSearchParams({ challengeId, purpose });
  const res = await fetchWithTimeout(`/api/auth/step-up/link/status?${params.toString()}`, { headers });
  const data = await parseJsonResponse(res);
  if (!res.ok) {
    throw new Error(data?.error || 'Could not check verification link status.');
  }
  return data;
}

export async function stepUpVerifyOtpApi(code: string, purpose: string): Promise<{
  success: boolean;
  stepUpToken: string;
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/auth/step-up/verify-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ code, purpose }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.success || !data?.stepUpToken) {
    throw new Error(data?.error || 'Invalid email verification code.');
  }
  return data;
}

export async function listPasskeysApi(): Promise<{
  available: boolean;
  passkeys: PasskeyItem[];
  vaultEntries?: PasskeyVaultEntry[];
  credentialsSynced?: boolean;
  credentialsPayload?: CredentialsFirestoreSyncPayload;
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/passkeys', { headers });
  const data = await parseJsonResponse(res);
  if (!res.ok) throw new Error(data?.error || 'Failed to load passkeys.');
  return data;
}

export async function startPasskeyRegisterApi(stepUpToken: string): Promise<{
  challengeId: string;
  options: any;
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/passkeys/register/options', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ stepUpToken }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.challengeId || !data?.options) {
    throw new Error(data?.error || 'Could not start passkey setup.');
  }
  return data;
}

export async function finishPasskeyRegisterApi(
  stepUpToken: string,
  challengeId: string,
  response: any,
  name: string
): Promise<{
  success: boolean;
  passkey: PasskeyItem;
  vaultEntry?: PasskeyVaultEntry;
  credentialsSynced?: boolean;
  credentialsPayload?: CredentialsFirestoreSyncPayload;
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/passkeys/register/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ stepUpToken, challengeId, response, name }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || 'Could not save passkey.');
  }
  return data;
}

export async function deletePasskeyApi(
  id: string,
  stepUpToken: string
): Promise<{
  success: boolean;
  deletedCredentialId?: string;
  credentialsSynced?: boolean;
  credentialsPayload?: CredentialsFirestoreSyncPayload;
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout(`/api/passkeys/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ stepUpToken }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || 'Failed to delete passkey.');
  }
  return data;
}

export async function startPasskeyLoginApi(): Promise<{ challengeId: string; options: any }> {
  const res = await fetchWithTimeout('/api/passkeys/login/options', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...publicDeviceHeaders() },
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.challengeId || !data?.options) {
    throw new Error(data?.error || 'Could not start passkey sign-in.');
  }
  return data;
}

export async function finishPasskeyLoginApi(
  challengeId: string,
  response: any,
  vaultToken?: string | null
): Promise<any> {
  const res = await fetchWithTimeout('/api/passkeys/login/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...publicDeviceHeaders() },
    body: JSON.stringify({ challengeId, response, ...(vaultToken ? { vaultToken } : {}) }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok && !data?.banned) {
    throw new Error(data?.error || 'Passkey sign-in failed.');
  }
  return data;
}

export async function getSecurityAlertsApi(): Promise<{
  unreadCount: number;
  alerts: SecurityAlertItem[];
}> {
  const headers = await getAuthHeaders();
  if (!headers.Authorization) return { unreadCount: 0, alerts: [] };
  const res = await fetchWithTimeout('/api/security/alerts', { headers });
  const data = await parseJsonResponse(res);
  if (!res.ok) throw new Error(data?.error || 'Failed to load security alerts.');
  return data;
}

export async function markSecurityAlertReadApi(id: string): Promise<{ unreadCount: number }> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/security/alerts/read', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ id }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok) throw new Error(data?.error || 'Failed to mark alert as read.');
  return data;
}

export async function markAllSecurityAlertsReadApi(): Promise<{ unreadCount: number }> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/security/alerts/read-all', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
  });
  const data = await parseJsonResponse(res);
  if (!res.ok) throw new Error(data?.error || 'Failed to mark alerts as read.');
  return data;
}

export async function listDevicesApi(): Promise<{ devices: DeviceSessionItem[] }> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/security/devices', { headers });
  const data = await parseJsonResponse(res);
  if (!res.ok) throw new Error(data?.error || 'Failed to load devices.');
  return data;
}

export async function revokeDeviceApi(tokenId: string): Promise<{
  success: boolean;
  revokedCurrent?: boolean;
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/security/devices/revoke', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ tokenId }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || 'Failed to log out device.');
  }
  return data;
}

export async function revokeOtherDevicesApi(): Promise<{
  success: boolean;
  removedCount: number;
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/security/devices/revoke-others', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || 'Failed to log out other devices.');
  }
  return data;
}

export async function getTwoStepStatusApi(): Promise<{
  enabled: boolean;
  method: TwoStepMethod | null;
  totpAvailable: boolean;
  smtpAvailable: boolean;
  emailAvailable?: boolean;
  emailMode?: 'otp' | 'verification_link';
  googleAvailable?: boolean;
  hasPassword: boolean;
  unusedBackupCodesCount: number;
  firestoreSynced?: boolean;
  firestorePayload?: {
    userId: string;
    enabled: boolean;
    method: string | null;
    totpSecretEnc: string | null;
    backupCodeHashes: string[];
    backupCodesEnc: string | null;
  };
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/security/two-step', { headers });
  const data = await parseJsonResponse(res);
  if (!res.ok) throw new Error(data?.error || 'Failed to load 2-step settings.');
  return data;
}

export async function syncTwoStepCloudApi(params?: {
  idToken?: string;
  clientSynced?: boolean;
  credentialsClientSynced?: boolean;
}): Promise<{
  success: boolean;
  firestoreSynced: boolean;
  credentialsSynced?: boolean;
  firestorePayload?: {
    userId: string;
    enabled: boolean;
    method: string | null;
    totpSecretEnc: string | null;
    backupCodeHashes: string[];
    backupCodesEnc: string | null;
  };
  credentialsPayload?: CredentialsFirestoreSyncPayload;
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/security/two-step/sync-cloud', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(params || {}),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || 'Failed to verify cloud backup.');
  }
  return data;
}

export async function prepareTotpSetupApi(stepUpToken: string): Promise<{
  success: boolean;
  otpauthUri: string;
  manualKey: string;
  setupToken: string;
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/security/two-step/totp-setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ stepUpToken }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || 'Failed to start authenticator setup.');
  }
  return data;
}

export async function enableTwoStepApi(payload: {
  stepUpToken: string;
  method: TwoStepMethod;
  setupToken?: string;
  totpCode?: string;
}): Promise<{
  success: boolean;
  enabled: boolean;
  method: TwoStepMethod;
  backupCodes: string[];
  changedMethodOnly?: boolean;
  unusedBackupCodesCount?: number;
  firestoreSynced?: boolean;
  firestorePayload?: {
    userId: string;
    enabled: boolean;
    method: string | null;
    totpSecretEnc: string | null;
    backupCodeHashes: string[];
    backupCodesEnc: string | null;
  };
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/security/two-step/enable', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || 'Failed to enable 2-step verification.');
  }
  return data;
}

export async function disableTwoStepApi(stepUpToken: string): Promise<{
  success: boolean;
  firestoreSynced?: boolean;
  firestorePayload?: {
    userId: string;
    enabled: boolean;
    method: string | null;
    totpSecretEnc: string | null;
    backupCodeHashes: string[];
    backupCodesEnc: string | null;
  };
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/security/two-step/disable', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ stepUpToken }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || 'Failed to disable 2-step verification.');
  }
  return data;
}

export async function getBackupCodesStatusApi(): Promise<{
  unusedCount: number;
  totalCount: number;
  codes?: string[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/security/backup-codes', { headers });
  const data = await parseJsonResponse(res);
  if (!res.ok) throw new Error(data?.error || 'Failed to load backup codes.');
  return data;
}

export async function regenerateBackupCodesApi(stepUpToken: string): Promise<{
  success: boolean;
  backupCodes: string[];
  firestoreSynced?: boolean;
  firestorePayload?: {
    userId: string;
    enabled: boolean;
    method: string | null;
    totpSecretEnc: string | null;
    backupCodeHashes: string[];
    backupCodesEnc: string | null;
  };
}> {
  const headers = await getAuthHeaders();
  const res = await fetchWithTimeout('/api/security/backup-codes/regenerate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ stepUpToken }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || 'Failed to regenerate backup codes.');
  }
  return data;
}

export async function resendTwoStepOtpApi(challengeToken: string): Promise<{
  success: boolean;
  mode?: 'otp' | 'verification_link';
  alreadyActive?: boolean;
  remainingSeconds?: number;
  linkSent?: boolean;
  linkChallengeId?: string;
  cooldownSeconds?: number;
  emailHint?: string | null;
}> {
  const res = await fetchWithTimeout('/api/auth/two-step/resend-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...publicDeviceHeaders() },
    body: JSON.stringify({ challengeToken }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.success) {
    const err: any = new Error(data?.error || 'Could not resend verification code.');
    err.retryAfterSeconds = data?.retryAfterSeconds;
    throw err;
  }
  return data;
}

export async function verifyTwoStepChallengeApi(
  challengeToken: string,
  code: string,
  isBackupCode: boolean
): Promise<any> {
  const res = await fetchWithTimeout('/api/auth/two-step/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...publicDeviceHeaders() },
    body: JSON.stringify({ challengeToken, code, isBackupCode }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok && !data?.banned) {
    throw new Error(data?.error || 'Verification failed.');
  }
  return data;
}

export async function verifyTwoStepGoogleApi(
  challengeToken: string,
  idToken: string
): Promise<any> {
  const res = await fetchWithTimeout('/api/auth/two-step/verify-google', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...publicDeviceHeaders() },
    body: JSON.stringify({ challengeToken, idToken }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok && !data?.banned) {
    throw new Error(data?.error || 'Google 2-step verification failed.');
  }
  return data;
}

export async function checkTwoStepLinkStatusApi(
  challengeToken: string,
  challengeId: string
): Promise<{
  verified: boolean;
  expired?: boolean;
  banned?: boolean;
  success?: boolean;
  session?: any;
  user?: any;
  profile?: any;
  error?: string;
}> {
  const res = await fetchWithTimeout('/api/auth/two-step/link/status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...publicDeviceHeaders() },
    body: JSON.stringify({ challengeToken, challengeId }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok && !data?.banned) {
    throw new Error(data?.error || 'Could not check verification link status.');
  }
  return data;
}

export async function resendTwoStepLinkApi(challengeToken: string): Promise<{
  success: boolean;
  mode: 'verification_link';
  linkSent: boolean;
  linkChallengeId?: string;
  cooldownSeconds?: number;
  emailHint?: string | null;
}> {
  const res = await fetchWithTimeout('/api/auth/two-step/link/resend', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...publicDeviceHeaders() },
    body: JSON.stringify({ challengeToken }),
  });
  const data = await parseJsonResponse(res);
  if (!res.ok || !data?.success) {
    const err: any = new Error(data?.error || 'Could not resend confirmation link.');
    err.retryAfterSeconds = data?.retryAfterSeconds;
    throw err;
  }
  return data;
}

export async function issueFirebaseSessionApi(
  idToken: string,
  interactiveLogin: boolean,
  existingSessionToken?: string | null
): Promise<any> {
  const res = await fetchWithTimeout('/api/auth/firebase-session', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
      ...(existingSessionToken ? { 'x-session-token': existingSessionToken } : {}),
      ...publicDeviceHeaders(),
    },
    body: JSON.stringify({ interactiveLogin }),
  });
  return await parseJsonResponse(res);
}
