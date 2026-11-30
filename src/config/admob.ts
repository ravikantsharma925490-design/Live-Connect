/**
 * Google AdMob Configuration
 *
 * Configured AdMob IDs:
 * AdMob App ID: ca-app-pub-4584671817749395~7447215874
 * AdMob Interstitial Ad Unit ID: ca-app-pub-4584671817749395/4409988993
 */

export const ADMOB_CONFIG = {
  // Configured AdMob App ID
  appId: 'ca-app-pub-4584671817749395~7447215874',

  // Configured AdMob Interstitial Ad Unit ID for Android post-call
  interstitialAdUnitId: 'ca-app-pub-4584671817749395/4409988993',

  // Google's official AdMob Test Interstitial Ad Unit ID (used only when VITE_ADMOB_TEST_MODE=true)
  testInterstitialAdUnitId: 'ca-app-pub-3940256099942544/1033173712',

  // Environment variable override if specified
  envInterstitialAdUnitId: (typeof import.meta !== 'undefined' && import.meta.env?.VITE_ADMOB_INTERSTITIAL_AD_UNIT_ID) || '',
  envTestMode: (typeof import.meta !== 'undefined' && String(import.meta.env?.VITE_ADMOB_TEST_MODE || '').toLowerCase() === 'true'),

  /**
   * Returns the active interstitial ad unit ID
   */
  getInterstitialAdUnitId(): string {
    if (this.isTestMode()) {
      return this.testInterstitialAdUnitId;
    }
    const envId = this.envInterstitialAdUnitId.trim();
    if (envId && envId.startsWith('ca-app-pub-')) {
      return envId;
    }
    return this.interstitialAdUnitId;
  },

  /**
   * Test mode status (defaults to false; set VITE_ADMOB_TEST_MODE=true during QA/testing)
   */
  isTestMode(): boolean {
    return Boolean(this.envTestMode);
  },
};
