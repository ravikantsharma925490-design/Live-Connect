import { Capacitor, registerPlugin } from '@capacitor/core';
import {
  Auth,
  GoogleAuthProvider,
  UserCredential,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  signInWithCredential,
  signInWithPopup,
} from 'firebase/auth';
import firebaseConfig from '@/firebase-applet-config.json';

interface NativeGoogleAuthPlugin {
  signIn(options: { serverClientId: string }): Promise<{
    idToken: string;
    email?: string;
    displayName?: string;
    profilePictureUri?: string;
  }>;
  signOut(): Promise<void>;
}

const NativeGoogleAuth = registerPlugin<NativeGoogleAuthPlugin>('GoogleAuth');

export function isNativeAndroidGoogleAuth(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      Capacitor.isNativePlatform() &&
      Capacitor.getPlatform() === 'android'
    );
  } catch {
    return false;
  }
}

export function getGoogleWebClientId(): string {
  const fromEnv = (import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim();
  if (fromEnv) return fromEnv;
  return String((firebaseConfig as any)?.oAuthClientId || '').trim();
}

export function isGoogleCancelError(err: any): boolean {
  const code = String(err?.code || '').toUpperCase();
  const msg = String(err?.message || '').toLowerCase().trim();
  if (
    code === 'CANCELLED' ||
    code === 'AUTH/POPUP-CLOSED-BY-USER' ||
    code === 'AUTH/CANCELLED-POPUP-REQUEST'
  ) {
    return true;
  }
  if (
    msg.includes('developer error') ||
    msg.includes('sha-1') ||
    msg.includes('sha1') ||
    msg.includes('misconfigur') ||
    msg.includes('not registered') ||
    msg.includes('play services')
  ) {
    return false;
  }
  return (
    msg === 'cancelled' ||
    msg === 'canceled' ||
    msg.includes('sign-in was cancelled') ||
    msg.includes('sign-in was canceled') ||
    msg.includes('user cancelled') ||
    msg.includes('user canceled') ||
    msg.includes('popup closed by user') ||
    msg.includes('operation was cancelled') ||
    msg.includes('operation was canceled')
  );
}

export async function signInNativeGoogleIdToken(): Promise<{
  idToken: string;
  email?: string;
  displayName?: string;
  profilePictureUri?: string;
}> {
  const serverClientId = getGoogleWebClientId();
  if (!serverClientId) {
    throw new Error('Google Web Client ID is missing in Firebase configuration.');
  }
  const result = await NativeGoogleAuth.signIn({ serverClientId });
  if (!result?.idToken) {
    throw new Error('Google did not return an ID token.');
  }
  return result;
}

export async function signOutNativeGoogle(): Promise<void> {
  if (!isNativeAndroidGoogleAuth()) return;
  await NativeGoogleAuth.signOut().catch(() => {});
}

export async function signInWithGoogleAuto(
  targetAuth: Auth,
  provider: GoogleAuthProvider
): Promise<UserCredential> {
  if (isNativeAndroidGoogleAuth()) {
    const res = await signInNativeGoogleIdToken();
    const credential = GoogleAuthProvider.credential(res.idToken);
    return await signInWithCredential(targetAuth, credential);
  }
  return await signInWithPopup(targetAuth, provider);
}

export async function reauthenticateWithGoogleAuto(
  targetAuth: Auth,
  provider: GoogleAuthProvider
): Promise<string> {
  if (isNativeAndroidGoogleAuth()) {
    const res = await signInNativeGoogleIdToken();
    const credential = GoogleAuthProvider.credential(res.idToken);
    if (targetAuth.currentUser) {
      await reauthenticateWithCredential(targetAuth.currentUser, credential);
      return await targetAuth.currentUser.getIdToken(true);
    }
    const signed = await signInWithCredential(targetAuth, credential);
    return await signed.user.getIdToken(true);
  }

  if (targetAuth.currentUser) {
    await reauthenticateWithPopup(targetAuth.currentUser, provider);
    return await targetAuth.currentUser.getIdToken(true);
  }
  const res = await signInWithPopup(targetAuth, provider);
  return await res.user.getIdToken(true);
}
