import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.liveconnect.app',
  appName: 'LiveConnect',
  webDir: 'dist',
  backgroundColor: '#03050c',
  server: {
    androidScheme: 'https',
    cleartext: false,
  },
  plugins: {
    CapacitorHttp: {
      enabled: false,
    },
  },
  android: {
    backgroundColor: '#03050c',
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
};

export default config;
