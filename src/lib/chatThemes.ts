export type ChatThemeCategory = 'solid' | 'gradient' | 'pattern';

export type ChatThemeId =
  | 'default'
  | 'ocean_blue'
  | 'rose_pink'
  | 'forest_green'
  | 'sunset_orange'
  | 'royal_purple'
  | 'grad_sunset'
  | 'grad_aurora'
  | 'grad_cotton_candy'
  | 'grad_midnight'
  | 'pat_doodles'
  | 'pat_stars_night';

export interface ChatThemeConfig {
  id: ChatThemeId;
  name: string;
  labelKey: string;
  category: ChatThemeCategory;
  swatchBackground: string;
  sentBubbleBackground: string;
  sentBubbleBorder?: string;
  sentTextColor: string;
  sentSubtextColor: string;
  sentQuoteBg: string;
  sentQuoteBorder: string;
  sentAudioBtnBg: string;
  sentAudioBtnText: string;
  sentAudioTrackEmpty: string;
  sentAudioTrackFilled: string;
  lightFeedBg: string;
  darkFeedBg: string;
  lightFeedImage?: string;
  darkFeedImage?: string;
  lightFeedSize?: string;
  darkFeedSize?: string;
  forcesDarkFeed?: boolean;
}

const DOODLES_SVG_LIGHT = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120" fill="none">
    <path d="M18 24c0-4 3-7 7-7h12c4 0 7 3 7 7v7c0 4-3 7-7 7h-6l-6 5v-5h-0c-4 0-7-3-7-7v-7z" stroke="#64748B" stroke-opacity="0.14" stroke-width="1.6"/>
    <circle cx="88" cy="28" r="8" stroke="#64748B" stroke-opacity="0.13" stroke-width="1.6"/>
    <path d="M84 28h8M88 24v8" stroke="#64748B" stroke-opacity="0.13" stroke-width="1.5" stroke-linecap="round"/>
    <path d="M25 82l4-8 4 8 8 4-8 4-4 8-4-8-8-4 8-4z" stroke="#64748B" stroke-opacity="0.14" stroke-width="1.5" stroke-linejoin="round"/>
    <path d="M74 78c4-5 12-5 16 0 4 5 0 12-8 16-8-4-12-11-8-16z" stroke="#64748B" stroke-opacity="0.14" stroke-width="1.5"/>
    <circle cx="56" cy="54" r="3" fill="#64748B" fill-opacity="0.12"/>
  </svg>`
);

const DOODLES_SVG_DARK = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120" fill="none">
    <path d="M18 24c0-4 3-7 7-7h12c4 0 7 3 7 7v7c0 4-3 7-7 7h-6l-6 5v-5h-0c-4 0-7-3-7-7v-7z" stroke="#94A3B8" stroke-opacity="0.12" stroke-width="1.6"/>
    <circle cx="88" cy="28" r="8" stroke="#94A3B8" stroke-opacity="0.11" stroke-width="1.6"/>
    <path d="M84 28h8M88 24v8" stroke="#94A3B8" stroke-opacity="0.11" stroke-width="1.5" stroke-linecap="round"/>
    <path d="M25 82l4-8 4 8 8 4-8 4-4 8-4-8-8-4 8-4z" stroke="#94A3B8" stroke-opacity="0.12" stroke-width="1.5" stroke-linejoin="round"/>
    <path d="M74 78c4-5 12-5 16 0 4 5 0 12-8 16-8-4-12-11-8-16z" stroke="#94A3B8" stroke-opacity="0.12" stroke-width="1.5"/>
    <circle cx="56" cy="54" r="3" fill="#94A3B8" fill-opacity="0.1"/>
  </svg>`
);

const STARS_NIGHT_SVG = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="140" height="140" viewBox="0 0 140 140" fill="none">
    <circle cx="18" cy="22" r="1.4" fill="#E2E8F0" fill-opacity="0.45"/>
    <circle cx="58" cy="14" r="1" fill="#93C5FD" fill-opacity="0.4"/>
    <circle cx="112" cy="30" r="1.6" fill="#FDE68A" fill-opacity="0.42"/>
    <circle cx="34" cy="68" r="1.1" fill="#E2E8F0" fill-opacity="0.35"/>
    <circle cx="92" cy="76" r="1.2" fill="#BFDBFE" fill-opacity="0.4"/>
    <circle cx="22" cy="116" r="1.5" fill="#FDE68A" fill-opacity="0.35"/>
    <circle cx="72" cy="122" r="1" fill="#E2E8F0" fill-opacity="0.4"/>
    <circle cx="122" cy="108" r="1.3" fill="#93C5FD" fill-opacity="0.38"/>
    <path d="M76 42l2-5 2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="#F8FAFC" fill-opacity="0.28"/>
    <path d="M44 96l1.5-3.5 1.5 3.5 3.5 1.5-3.5 1.5-1.5 3.5-1.5-3.5-3.5-1.5 3.5-1.5z" fill="#BAE6FD" fill-opacity="0.25"/>
  </svg>`
);

export const CHAT_THEMES: ChatThemeConfig[] = [
  // Solid Themes
  {
    id: 'default',
    name: 'Default',
    labelKey: 'theme.default',
    category: 'solid',
    swatchBackground: '#2563EB',
    sentBubbleBackground: '#2563EB',
    sentBubbleBorder: '#3B82F6',
    sentTextColor: '#FFFFFF',
    sentSubtextColor: 'rgba(219, 234, 254, 0.9)',
    sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
    sentQuoteBorder: '#BFDBFE',
    sentAudioBtnBg: '#FFFFFF',
    sentAudioBtnText: '#2563EB',
    sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
    sentAudioTrackFilled: '#FFFFFF',
    lightFeedBg: '#FAFAFA',
    darkFeedBg: '#0A0A0A',
  },
  {
    id: 'ocean_blue',
    name: 'Ocean Blue',
    labelKey: 'theme.oceanBlue',
    category: 'solid',
    swatchBackground: '#0095F6',
    sentBubbleBackground: '#0095F6',
    sentBubbleBorder: '#1EA5FA',
    sentTextColor: '#FFFFFF',
    sentSubtextColor: 'rgba(224, 242, 254, 0.92)',
    sentQuoteBg: 'rgba(0, 0, 0, 0.15)',
    sentQuoteBorder: '#BAE6FD',
    sentAudioBtnBg: '#FFFFFF',
    sentAudioBtnText: '#0095F6',
    sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
    sentAudioTrackFilled: '#FFFFFF',
    lightFeedBg: '#EAF4FE',
    darkFeedBg: '#0E1A26',
  },
  {
    id: 'rose_pink',
    name: 'Rose Pink',
    labelKey: 'theme.rosePink',
    category: 'solid',
    swatchBackground: '#E91E63',
    sentBubbleBackground: '#E91E63',
    sentBubbleBorder: '#F06292',
    sentTextColor: '#FFFFFF',
    sentSubtextColor: 'rgba(252, 231, 243, 0.92)',
    sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
    sentQuoteBorder: '#FBCFE8',
    sentAudioBtnBg: '#FFFFFF',
    sentAudioBtnText: '#E91E63',
    sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
    sentAudioTrackFilled: '#FFFFFF',
    lightFeedBg: '#FDEBF1',
    darkFeedBg: '#26121A',
  },
  {
    id: 'forest_green',
    name: 'Forest Green',
    labelKey: 'theme.forestGreen',
    category: 'solid',
    swatchBackground: '#2E9E5B',
    sentBubbleBackground: '#2E9E5B',
    sentBubbleBorder: '#45B872',
    sentTextColor: '#FFFFFF',
    sentSubtextColor: 'rgba(220, 252, 231, 0.92)',
    sentQuoteBg: 'rgba(0, 0, 0, 0.15)',
    sentQuoteBorder: '#BBF7D0',
    sentAudioBtnBg: '#FFFFFF',
    sentAudioBtnText: '#2E9E5B',
    sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
    sentAudioTrackFilled: '#FFFFFF',
    lightFeedBg: '#E8F6EE',
    darkFeedBg: '#11211A',
  },
  {
    id: 'sunset_orange',
    name: 'Sunset Orange',
    labelKey: 'theme.sunsetOrange',
    category: 'solid',
    swatchBackground: '#FF7A1A',
    sentBubbleBackground: '#FF7A1A',
    sentBubbleBorder: '#FF9447',
    sentTextColor: '#FFFFFF',
    sentSubtextColor: 'rgba(255, 247, 237, 0.92)',
    sentQuoteBg: 'rgba(0, 0, 0, 0.15)',
    sentQuoteBorder: '#FED7AA',
    sentAudioBtnBg: '#FFFFFF',
    sentAudioBtnText: '#EA580C',
    sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.45)',
    sentAudioTrackFilled: '#FFFFFF',
    lightFeedBg: '#FFF0E3',
    darkFeedBg: '#26180D',
  },
  {
    id: 'royal_purple',
    name: 'Royal Purple',
    labelKey: 'theme.royalPurple',
    category: 'solid',
    swatchBackground: '#7C4DFF',
    sentBubbleBackground: '#7C4DFF',
    sentBubbleBorder: '#9770FF',
    sentTextColor: '#FFFFFF',
    sentSubtextColor: 'rgba(237, 233, 254, 0.92)',
    sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
    sentQuoteBorder: '#DDD6FE',
    sentAudioBtnBg: '#FFFFFF',
    sentAudioBtnText: '#7C4DFF',
    sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
    sentAudioTrackFilled: '#FFFFFF',
    lightFeedBg: '#F0EAFF',
    darkFeedBg: '#1A1428',
  },

  // Gradient Themes
  {
    id: 'grad_sunset',
    name: 'Sunset',
    labelKey: 'theme.gradSunset',
    category: 'gradient',
    swatchBackground: 'linear-gradient(135deg, #FF512F 0%, #F09819 100%)',
    sentBubbleBackground: 'linear-gradient(135deg, #FF512F 0%, #F09819 100%)',
    sentBubbleBorder: 'rgba(255, 255, 255, 0.18)',
    sentTextColor: '#FFFFFF',
    sentSubtextColor: 'rgba(255, 247, 237, 0.92)',
    sentQuoteBg: 'rgba(0, 0, 0, 0.18)',
    sentQuoteBorder: '#FED7AA',
    sentAudioBtnBg: '#FFFFFF',
    sentAudioBtnText: '#EA580C',
    sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.45)',
    sentAudioTrackFilled: '#FFFFFF',
    lightFeedBg: '#FFF2EB',
    darkFeedBg: '#241410',
  },
  {
    id: 'grad_aurora',
    name: 'Aurora',
    labelKey: 'theme.gradAurora',
    category: 'gradient',
    swatchBackground: 'linear-gradient(135deg, #00C6FF 0%, #0072FF 100%)',
    sentBubbleBackground: 'linear-gradient(135deg, #00C6FF 0%, #0072FF 100%)',
    sentBubbleBorder: 'rgba(255, 255, 255, 0.18)',
    sentTextColor: '#FFFFFF',
    sentSubtextColor: 'rgba(224, 242, 254, 0.92)',
    sentQuoteBg: 'rgba(0, 0, 0, 0.18)',
    sentQuoteBorder: '#BAE6FD',
    sentAudioBtnBg: '#FFFFFF',
    sentAudioBtnText: '#0072FF',
    sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.45)',
    sentAudioTrackFilled: '#FFFFFF',
    lightFeedBg: '#EBF8FF',
    darkFeedBg: '#0D1C2B',
  },
  {
    id: 'grad_cotton_candy',
    name: 'Cotton Candy',
    labelKey: 'theme.gradCottonCandy',
    category: 'gradient',
    swatchBackground: 'linear-gradient(135deg, #FF9A9E 0%, #FAD0C4 100%)',
    sentBubbleBackground: 'linear-gradient(135deg, #FF9A9E 0%, #FAD0C4 100%)',
    sentBubbleBorder: 'rgba(190, 24, 93, 0.16)',
    sentTextColor: '#1F2937',
    sentSubtextColor: 'rgba(31, 41, 55, 0.72)',
    sentQuoteBg: 'rgba(255, 255, 255, 0.48)',
    sentQuoteBorder: '#E11D48',
    sentAudioBtnBg: '#1F2937',
    sentAudioBtnText: '#FFFFFF',
    sentAudioTrackEmpty: 'rgba(31, 41, 55, 0.25)',
    sentAudioTrackFilled: '#1F2937',
    lightFeedBg: '#FFF3F5',
    darkFeedBg: '#26171C',
  },
  {
    id: 'grad_midnight',
    name: 'Midnight',
    labelKey: 'theme.gradMidnight',
    category: 'gradient',
    swatchBackground: 'linear-gradient(135deg, #232526 0%, #414345 100%)',
    sentBubbleBackground: 'linear-gradient(135deg, #232526 0%, #414345 100%)',
    sentBubbleBorder: 'rgba(255, 255, 255, 0.14)',
    sentTextColor: '#F9FAFB',
    sentSubtextColor: 'rgba(209, 213, 219, 0.85)',
    sentQuoteBg: 'rgba(255, 255, 255, 0.1)',
    sentQuoteBorder: '#9CA3AF',
    sentAudioBtnBg: '#F9FAFB',
    sentAudioBtnText: '#111827',
    sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.35)',
    sentAudioTrackFilled: '#F9FAFB',
    lightFeedBg: '#101214',
    darkFeedBg: '#0D0F12',
    forcesDarkFeed: true,
  },

  // Pattern Themes
  {
    id: 'pat_doodles',
    name: 'Doodles',
    labelKey: 'theme.patDoodles',
    category: 'pattern',
    swatchBackground: '#E2E8F0',
    sentBubbleBackground: '#2563EB',
    sentBubbleBorder: '#3B82F6',
    sentTextColor: '#FFFFFF',
    sentSubtextColor: 'rgba(219, 234, 254, 0.9)',
    sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
    sentQuoteBorder: '#BFDBFE',
    sentAudioBtnBg: '#FFFFFF',
    sentAudioBtnText: '#2563EB',
    sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
    sentAudioTrackFilled: '#FFFFFF',
    lightFeedBg: '#F3F6FA',
    darkFeedBg: '#111622',
    lightFeedImage: `url("data:image/svg+xml,${DOODLES_SVG_LIGHT}")`,
    darkFeedImage: `url("data:image/svg+xml,${DOODLES_SVG_DARK}")`,
    lightFeedSize: '120px 120px',
    darkFeedSize: '120px 120px',
  },
  {
    id: 'pat_stars_night',
    name: 'Stars Night',
    labelKey: 'theme.patStarsNight',
    category: 'pattern',
    swatchBackground: '#0B1026',
    sentBubbleBackground: '#2563EB',
    sentBubbleBorder: '#60A5FA',
    sentTextColor: '#FFFFFF',
    sentSubtextColor: 'rgba(219, 234, 254, 0.9)',
    sentQuoteBg: 'rgba(0, 0, 0, 0.2)',
    sentQuoteBorder: '#93C5FD',
    sentAudioBtnBg: '#FFFFFF',
    sentAudioBtnText: '#2563EB',
    sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
    sentAudioTrackFilled: '#FFFFFF',
    lightFeedBg: '#0B1026',
    darkFeedBg: '#0B1026',
    lightFeedImage: `url("data:image/svg+xml,${STARS_NIGHT_SVG}")`,
    darkFeedImage: `url("data:image/svg+xml,${STARS_NIGHT_SVG}")`,
    lightFeedSize: '140px 140px',
    darkFeedSize: '140px 140px',
    forcesDarkFeed: true,
  },
];

export const CHAT_THEME_MAP: Record<string, ChatThemeConfig> = Object.fromEntries(
  CHAT_THEMES.map((theme) => [theme.id, theme])
);

export function getChatTheme(themeId?: string | null): ChatThemeConfig {
  if (themeId && CHAT_THEME_MAP[themeId]) {
    return CHAT_THEME_MAP[themeId];
  }
  return CHAT_THEMES[0];
}
