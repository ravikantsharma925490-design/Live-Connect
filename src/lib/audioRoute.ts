import { Capacitor, registerPlugin } from '@capacitor/core';

interface AudioRoutePluginInterface {
  ensureCallPermissions(options: { video: boolean }): Promise<{
    audioGranted: boolean;
    cameraGranted: boolean;
  }>;
  setSpeakerphoneOn(options: { on: boolean }): Promise<{
    success: boolean;
    speakerphoneOn?: boolean;
    error?: string;
  }>;
  resetAudioMode(): Promise<{
    success: boolean;
    error?: string;
  }>;
}

const NativeAudioRoute = registerPlugin<AudioRoutePluginInterface>('AudioRoute');

export async function ensureNativeCallPermissions(isVideo: boolean): Promise<{
  audioGranted: boolean;
  cameraGranted: boolean;
}> {
  if (!Capacitor.isNativePlatform()) {
    return { audioGranted: true, cameraGranted: true };
  }
  try {
    return await NativeAudioRoute.ensureCallPermissions({ video: isVideo });
  } catch (err) {
    console.warn('ensureCallPermissions notice:', err);
    return { audioGranted: true, cameraGranted: true };
  }
}

export async function setNativeSpeakerphone(on: boolean): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await NativeAudioRoute.setSpeakerphoneOn({ on });
  } catch (err) {
    console.warn('setSpeakerphoneOn notice:', err);
  }
}

export async function resetNativeAudioMode(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await NativeAudioRoute.resetAudioMode();
  } catch (err) {
    console.warn('resetAudioMode notice:', err);
  }
}
