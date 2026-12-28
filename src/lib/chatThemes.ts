import type { CSSProperties } from 'react';

export type ChatThemeGroup =
  | 'solid'
  | 'gradient'
  | 'pattern'
  | 'love'
  | 'dogs'
  | 'cats'
  | 'animated';

export type ChatThemePatternKey =
  | 'none'
  | 'doodles'
  | 'stars_night'
  | 'cricket'
  | 'flowers'
  | 'hearts'
  | 'rose_love'
  | 'paw_prints'
  | 'bones_and_balls'
  | 'puppy_faces'
  | 'cat_faces'
  | 'yarn_and_fish'
  | 'sleepy_cats';

export type ChatThemeAnimationKey =
  | 'none'
  | 'floating_hearts'
  | 'falling_snow'
  | 'twinkling_stars'
  | 'rain';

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
  | 'pat_stars_night'
  | 'pat_cricket'
  | 'pat_flowers'
  | 'love_hearts'
  | 'love_floating_hearts'
  | 'love_rose'
  | 'dogs_paw_prints'
  | 'dogs_bones_balls'
  | 'dogs_puppy_faces'
  | 'cats_faces'
  | 'cats_yarn_fish'
  | 'cats_sleepy'
  | 'anim_falling_snow'
  | 'anim_twinkling_stars'
  | 'anim_rain';

export interface ChatThemePalette {
  feedBg: string;
  feedGradient?: string;
  patternColor?: string;
  patternAccent?: string;
  patternOpacity?: number;
  sentBubbleBg: string;
  sentBubbleBorder?: string;
  sentTextColor: string;
  sentSubtextColor: string;
  sentQuoteBg: string;
  sentQuoteBorder: string;
  sentAudioBtnBg: string;
  sentAudioBtnText: string;
  sentAudioTrackEmpty: string;
  sentAudioTrackFilled: string;
}

export interface ChatThemeConfig {
  id: ChatThemeId;
  name: string;
  labelKey: string;
  group: ChatThemeGroup;
  light: ChatThemePalette;
  dark: ChatThemePalette;
  pattern: ChatThemePatternKey;
  animation: ChatThemeAnimationKey;
  swatchBackground: string;
  forcesDarkFeed?: boolean;
}

export interface ChatThemeGroupMeta {
  id: ChatThemeGroup;
  labelKey: string;
  defaultLabel: string;
}

export const CHAT_THEME_GROUPS: ChatThemeGroupMeta[] = [
  { id: 'solid', labelKey: 'chat.themeGroup.solid', defaultLabel: 'Solid' },
  { id: 'gradient', labelKey: 'chat.themeGroup.gradient', defaultLabel: 'Gradient' },
  { id: 'pattern', labelKey: 'chat.themeGroup.patterns', defaultLabel: 'Patterns' },
  { id: 'love', labelKey: 'chat.themeGroup.love', defaultLabel: 'Love' },
  { id: 'dogs', labelKey: 'chat.themeGroup.dogs', defaultLabel: 'Dogs' },
  { id: 'cats', labelKey: 'chat.themeGroup.cats', defaultLabel: 'Cats' },
  { id: 'animated', labelKey: 'chat.themeGroup.animated', defaultLabel: 'Animated' },
];

function svgToDataUri(svg: string): string {
  return `url("data:image/svg+xml,${encodeURIComponent(svg.replace(/\s+/g, ' ').trim())}")`;
}

export function getChatThemePatternSpec(
  pattern: ChatThemePatternKey,
  color = '#64748B',
  opacity = 0.14,
  accent?: string
): { image: string; size: string } | undefined {
  if (pattern === 'none') return undefined;
  const o = Math.max(0.05, Math.min(0.8, opacity));
  const softO = Math.max(0.04, Math.min(0.75, o * 0.85));
  const accentColor = accent || color;

  switch (pattern) {
    case 'doodles':
      return {
        size: '132px 132px',
        image: svgToDataUri(
          `<svg xmlns="http://www.w3.org/2000/svg" width="132" height="132" viewBox="0 0 132 132" fill="none">
            <path d="M18 24c0-4 3-7 7-7h13c4 0 7 3 7 7v7c0 4-3 7-7 7h-6l-6 5v-5c-4 0-8-3-8-7v-7z" stroke="${color}" stroke-opacity="${o}" stroke-width="1.6" stroke-linejoin="round"/>
            <path d="M92 20l2.8 5.6 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2-4.5-4.4 6.2-.9L92 20z" stroke="${color}" stroke-opacity="${o}" stroke-width="1.5" stroke-linejoin="round"/>
            <path d="M24 88c0-4.2 3.4-7 6.8-7 2.2 0 4.1 1.2 5.2 2.9 1.1-1.7 3-2.9 5.2-2.9 3.4 0 6.8 2.8 6.8 7 0 6.2-8.2 11.4-12 14-3.8-2.6-12-7.8-12-14z" stroke="${color}" stroke-opacity="${o}" stroke-width="1.5" stroke-linejoin="round"/>
            <path d="M78 88c0-3.8 3-6.5 6.8-6.5h12.4c3.8 0 6.8 2.7 6.8 6.5v6c0 3.8-3 6.5-6.8 6.5h-3l4.2 4.5-7.4-4.5h-6.2c-3.8 0-6.8-2.7-6.8-6.5v-6z" stroke="${color}" stroke-opacity="${softO}" stroke-width="1.5"/>
            <path d="M60 54l2-4.5 2 4.5 4.5 2-4.5 2-2 4.5-2-4.5-4.5-2 4.5-2z" fill="${color}" fill-opacity="${softO}"/>
            <circle cx="114" cy="64" r="2.2" fill="${color}" fill-opacity="${softO}"/>
          </svg>`
        ),
      };

    case 'stars_night':
      return {
        size: '140px 140px',
        image: svgToDataUri(
          `<svg xmlns="http://www.w3.org/2000/svg" width="140" height="140" viewBox="0 0 140 140" fill="none">
            <circle cx="18" cy="22" r="1.4" fill="${color}" fill-opacity="${o}"/>
            <circle cx="58" cy="14" r="1.1" fill="${accentColor}" fill-opacity="${o}"/>
            <circle cx="112" cy="30" r="1.6" fill="${color}" fill-opacity="${o}"/>
            <circle cx="34" cy="68" r="1.2" fill="${color}" fill-opacity="${softO}"/>
            <circle cx="92" cy="76" r="1.3" fill="${accentColor}" fill-opacity="${o}"/>
            <circle cx="22" cy="116" r="1.5" fill="${color}" fill-opacity="${softO}"/>
            <circle cx="72" cy="122" r="1.1" fill="${color}" fill-opacity="${o}"/>
            <circle cx="122" cy="108" r="1.4" fill="${accentColor}" fill-opacity="${o}"/>
            <path d="M76 42l2-5 2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="${color}" fill-opacity="${o}"/>
            <path d="M44 96l1.5-3.5 1.5 3.5 3.5 1.5-3.5 1.5-1.5 3.5-1.5-3.5-3.5-1.5 3.5-1.5z" fill="${accentColor}" fill-opacity="${softO}"/>
          </svg>`
        ),
      };

    case 'cricket':
      return {
        size: '144px 144px',
        image: svgToDataUri(
          `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144" fill="none">
            <!-- Cricket ball -->
            <circle cx="30" cy="32" r="10" stroke="${color}" stroke-opacity="${o}" stroke-width="1.5"/>
            <path d="M23 25c3.5 4.5 3.5 9.5 0 14M37 25c-3.5 4.5-3.5 9.5 0 14" stroke="${color}" stroke-opacity="${o}" stroke-width="1.2" stroke-dasharray="2 2"/>
            <!-- Cricket bat -->
            <g transform="translate(88 18) rotate(32 10 20)">
              <rect x="6" y="0" width="3.5" height="12" rx="1.5" stroke="${color}" stroke-opacity="${o}" stroke-width="1.4"/>
              <rect x="3" y="12" width="9.5" height="24" rx="2.5" stroke="${color}" stroke-opacity="${o}" stroke-width="1.5"/>
              <line x1="7.8" y1="14" x2="7.8" y2="33" stroke="${color}" stroke-opacity="${softO}" stroke-width="1"/>
            </g>
            <!-- Three stumps & bails -->
            <g stroke="${color}" stroke-opacity="${o}" stroke-width="1.5" stroke-linecap="round">
              <line x1="24" y1="88" x2="24" y2="118"/>
              <line x1="32" y1="88" x2="32" y2="118"/>
              <line x1="40" y1="88" x2="40" y2="118"/>
              <line x1="22" y1="87" x2="31" y2="87"/>
              <line x1="33" y1="87" x2="42" y2="87"/>
            </g>
            <!-- Second ball -->
            <circle cx="108" cy="106" r="8.5" stroke="${color}" stroke-opacity="${softO}" stroke-width="1.4"/>
            <path d="M102 100c2.8 3.6 2.8 8.4 0 12M114 100c-2.8 3.6-2.8 8.4 0 12" stroke="${color}" stroke-opacity="${softO}" stroke-width="1.1" stroke-dasharray="2 2"/>
          </svg>`
        ),
      };

    case 'flowers':
      return {
        size: '128px 128px',
        image: svgToDataUri(
          `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128" fill="none">
            <g transform="translate(30 30)" stroke="${color}" stroke-opacity="${o}" stroke-width="1.4">
              <circle cx="0" cy="-7" r="4.2"/>
              <circle cx="6.7" cy="-2.2" r="4.2"/>
              <circle cx="4.1" cy="5.7" r="4.2"/>
              <circle cx="-4.1" cy="5.7" r="4.2"/>
              <circle cx="-6.7" cy="-2.2" r="4.2"/>
              <circle cx="0" cy="0" r="2.6" fill="${color}" fill-opacity="${o}"/>
            </g>
            <path d="M84 26c6-5 14-4 17 2-5 5-13 5-17-2zM94 26c-1 5-4 9-8 12" stroke="${accentColor}" stroke-opacity="${softO}" stroke-width="1.4" stroke-linecap="round"/>
            <g transform="translate(94 92) scale(0.85)" stroke="${color}" stroke-opacity="${o}" stroke-width="1.5">
              <circle cx="0" cy="-7" r="4.2"/>
              <circle cx="6.7" cy="-2.2" r="4.2"/>
              <circle cx="4.1" cy="5.7" r="4.2"/>
              <circle cx="-4.1" cy="5.7" r="4.2"/>
              <circle cx="-6.7" cy="-2.2" r="4.2"/>
              <circle cx="0" cy="0" r="2.5" fill="${color}" fill-opacity="${o}"/>
            </g>
            <path d="M22 92c6-4 13-3 15 3-5 4-11 4-15-3z" stroke="${accentColor}" stroke-opacity="${softO}" stroke-width="1.4"/>
            <circle cx="62" cy="62" r="2" fill="${color}" fill-opacity="${softO}"/>
          </svg>`
        ),
      };

    case 'hearts':
      return {
        size: '116px 116px',
        image: svgToDataUri(
          `<svg xmlns="http://www.w3.org/2000/svg" width="116" height="116" viewBox="0 0 116 116" fill="none">
            <path d="M22 28c0-3.8 3-6.5 6.3-6.5 2 0 3.8 1 4.7 2.6.9-1.6 2.7-2.6 4.7-2.6 3.3 0 6.3 2.7 6.3 6.5 0 5.8-7.6 10.6-11 13-3.4-2.4-11-7.2-11-13z" fill="${color}" fill-opacity="${o}"/>
            <path d="M76 22c0-2.8 2.2-4.8 4.6-4.8 1.5 0 2.8.8 3.4 2 .6-1.2 1.9-2 3.4-2 2.4 0 4.6 2 4.6 4.8 0 4.2-5.6 7.8-8 9.6-2.4-1.8-8-5.4-8-9.6z" stroke="${color}" stroke-opacity="${o}" stroke-width="1.5"/>
            <path d="M72 78c0-3.8 3-6.5 6.3-6.5 2 0 3.8 1 4.7 2.6.9-1.6 2.7-2.6 4.7-2.6 3.3 0 6.3 2.7 6.3 6.5 0 5.8-7.6 10.6-11 13-3.4-2.4-11-7.2-11-13z" fill="${color}" fill-opacity="${softO}"/>
            <path d="M22 80c0-2.6 2-4.4 4.2-4.4 1.3 0 2.5.7 3.1 1.8.6-1.1 1.8-1.8 3.1-1.8 2.2 0 4.2 1.8 4.2 4.4 0 3.9-5.1 7.2-7.3 8.8-2.2-1.6-7.3-4.9-7.3-8.8z" stroke="${color}" stroke-opacity="${softO}" stroke-width="1.4"/>
          </svg>`
        ),
      };

    case 'rose_love':
      return {
        size: '132px 132px',
        image: svgToDataUri(
          `<svg xmlns="http://www.w3.org/2000/svg" width="132" height="132" viewBox="0 0 132 132" fill="none">
            <!-- Rose outline -->
            <g transform="translate(30 30)" stroke="${color}" stroke-opacity="${o}" stroke-width="1.4" stroke-linecap="round">
              <circle cx="0" cy="0" r="8"/>
              <path d="M-3-1c0-2.5 2-4 4-3.5 2.5.6 3.2 3.5 1.3 5.2-2 1.8-5.5 1-6.5-1.5"/>
              <path d="M0 8v12M0 14c4-2 7-1 8 2-3 2-6 1-8-2z"/>
            </g>
            <!-- Floating petal -->
            <path d="M90 22c5 1 8 6 6 12-5-1-9-6-6-12z" fill="${color}" fill-opacity="${softO}"/>
            <g transform="translate(94 88) rotate(-14)" stroke="${color}" stroke-opacity="${o}" stroke-width="1.4" stroke-linecap="round">
              <circle cx="0" cy="0" r="7.5"/>
              <path d="M-2.5-1c0-2 1.8-3.5 3.6-3 2 .5 2.7 3 1.1 4.5-1.6 1.5-4.8.8-5.5-1.3"/>
              <path d="M0 7.5v10"/>
            </g>
            <path d="M24 96c5-2 10 1 11 6-5 2-10-1-11-6z" fill="${color}" fill-opacity="${softO}"/>
          </svg>`
        ),
      };

    case 'paw_prints':
      return {
        size: '124px 124px',
        image: svgToDataUri(
          `<svg xmlns="http://www.w3.org/2000/svg" width="124" height="124" viewBox="0 0 124 124" fill="none">
            <g transform="translate(28 32) rotate(-18)" fill="${color}" fill-opacity="${o}">
              <ellipse cx="0" cy="5" rx="6.5" ry="5.5"/>
              <circle cx="-7.5" cy="-4.5" r="2.6"/>
              <circle cx="-2.5" cy="-8" r="2.7"/>
              <circle cx="3" cy="-8" r="2.7"/>
              <circle cx="7.8" cy="-4.2" r="2.5"/>
            </g>
            <g transform="translate(88 86) rotate(20)" fill="${color}" fill-opacity="${o}">
              <ellipse cx="0" cy="5" rx="6.5" ry="5.5"/>
              <circle cx="-7.5" cy="-4.5" r="2.6"/>
              <circle cx="-2.5" cy="-8" r="2.7"/>
              <circle cx="3" cy="-8" r="2.7"/>
              <circle cx="7.8" cy="-4.2" r="2.5"/>
            </g>
            <g transform="translate(88 26) rotate(12) scale(0.75)" fill="${color}" fill-opacity="${softO}">
              <ellipse cx="0" cy="5" rx="6" ry="5"/>
              <circle cx="-7" cy="-4" r="2.4"/>
              <circle cx="-2.4" cy="-7.5" r="2.5"/>
              <circle cx="2.8" cy="-7.5" r="2.5"/>
              <circle cx="7.2" cy="-4" r="2.4"/>
            </g>
          </svg>`
        ),
      };

    case 'bones_and_balls':
      return {
        size: '132px 132px',
        image: svgToDataUri(
          `<svg xmlns="http://www.w3.org/2000/svg" width="132" height="132" viewBox="0 0 132 132" fill="none">
            <!-- Bone 1 -->
            <g transform="translate(32 32) rotate(-25)" stroke="${color}" stroke-opacity="${o}" stroke-width="1.6" stroke-linecap="round">
              <path d="M-11-3a3.2 3.2 0 1 1 2.2-5.4 3.2 3.2 0 0 1 3.6 3h10.4a3.2 3.2 0 0 1 3.6-3 3.2 3.2 0 1 1 2.2 5.4 3.2 3.2 0 1 1-2.2 5.4 3.2 3.2 0 0 1-3.6-3H-5.2a3.2 3.2 0 0 1-3.6 3A3.2 3.2 0 1 1-11-3z"/>
            </g>
            <!-- Play ball 1 -->
            <g transform="translate(96 34)" stroke="${color}" stroke-opacity="${o}" stroke-width="1.5">
              <circle cx="0" cy="0" r="9.5"/>
              <path d="M-6.5-6.5c3 4 3 9 0 13M6.5-6.5c-3 4-3 9 0 13"/>
            </g>
            <!-- Play ball 2 -->
            <g transform="translate(34 94)" stroke="${color}" stroke-opacity="${softO}" stroke-width="1.5">
              <circle cx="0" cy="0" r="8.5"/>
              <path d="M-6-5.5c2.5 3.5 2.5 7.5 0 11M6-5.5c-2.5 3.5-2.5 7.5 0 11"/>
            </g>
            <!-- Bone 2 -->
            <g transform="translate(96 96) rotate(22)" stroke="${color}" stroke-opacity="${o}" stroke-width="1.6" stroke-linecap="round">
              <path d="M-11-3a3.2 3.2 0 1 1 2.2-5.4 3.2 3.2 0 0 1 3.6 3h10.4a3.2 3.2 0 0 1 3.6-3 3.2 3.2 0 1 1 2.2 5.4 3.2 3.2 0 1 1-2.2 5.4 3.2 3.2 0 0 1-3.6-3H-5.2a3.2 3.2 0 0 1-3.6 3A3.2 3.2 0 1 1-11-3z"/>
            </g>
          </svg>`
        ),
      };

    case 'puppy_faces':
      return {
        size: '132px 132px',
        image: svgToDataUri(
          `<svg xmlns="http://www.w3.org/2000/svg" width="132" height="132" viewBox="0 0 132 132" fill="none">
            <g transform="translate(34 34)" stroke="${color}" stroke-opacity="${o}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <!-- Floppy ears -->
              <path d="M-10-4c-4.5 1-6.5 6-5 10.5 1 2.5 3.8 2 4.8-1"/>
              <path d="M10-4c4.5 1 6.5 6 5 10.5-1 2.5-3.8 2-4.8-1"/>
              <!-- Round head -->
              <circle cx="0" cy="0" r="10.5"/>
              <!-- Eyes & nose -->
              <circle cx="-3.6" cy="-1.5" r="1.1" fill="${color}" fill-opacity="${o}"/>
              <circle cx="3.6" cy="-1.5" r="1.1" fill="${color}" fill-opacity="${o}"/>
              <ellipse cx="0" cy="2.6" rx="2.4" ry="1.7" fill="${color}" fill-opacity="${o}"/>
              <path d="M-2.2 5.5c1.2 1.2 3.2 1.2 4.4 0"/>
            </g>
            <g transform="translate(96 96)" stroke="${color}" stroke-opacity="${o}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M-10-4c-4.5 1-6.5 6-5 10.5 1 2.5 3.8 2 4.8-1"/>
              <path d="M10-4c4.5 1 6.5 6 5 10.5-1 2.5-3.8 2-4.8-1"/>
              <circle cx="0" cy="0" r="10.5"/>
              <circle cx="-3.6" cy="-1.5" r="1.1" fill="${color}" fill-opacity="${o}"/>
              <circle cx="3.6" cy="-1.5" r="1.1" fill="${color}" fill-opacity="${o}"/>
              <ellipse cx="0" cy="2.6" rx="2.4" ry="1.7" fill="${color}" fill-opacity="${o}"/>
              <path d="M-2.2 5.5c1.2 1.2 3.2 1.2 4.4 0"/>
            </g>
            <circle cx="96" cy="34" r="2" fill="${color}" fill-opacity="${softO}"/>
            <circle cx="32" cy="98" r="2" fill="${color}" fill-opacity="${softO}"/>
          </svg>`
        ),
      };

    case 'cat_faces':
      return {
        size: '132px 132px',
        image: svgToDataUri(
          `<svg xmlns="http://www.w3.org/2000/svg" width="132" height="132" viewBox="0 0 132 132" fill="none">
            <g transform="translate(34 34)" stroke="${color}" stroke-opacity="${o}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <!-- Pointed ears + round head -->
              <path d="M-9-5l-2-8 6.5 4a11 11 0 0 1 9 0L11-13l-2 8a10.5 10.5 0 1 1-18 0z"/>
              <!-- Eyes, nose, whiskers -->
              <circle cx="-3.6" cy="-0.5" r="1.1" fill="${color}" fill-opacity="${o}"/>
              <circle cx="3.6" cy="-0.5" r="1.1" fill="${color}" fill-opacity="${o}"/>
              <path d="M-1.6 2.5h3.2L0 4.5z" fill="${color}" fill-opacity="${o}"/>
              <path d="M-14 1.5h5M-13.5 4.5h4.5M9 1.5h5M9 4.5h4.5"/>
            </g>
            <g transform="translate(96 96)" stroke="${color}" stroke-opacity="${o}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M-9-5l-2-8 6.5 4a11 11 0 0 1 9 0L11-13l-2 8a10.5 10.5 0 1 1-18 0z"/>
              <circle cx="-3.6" cy="-0.5" r="1.1" fill="${color}" fill-opacity="${o}"/>
              <circle cx="3.6" cy="-0.5" r="1.1" fill="${color}" fill-opacity="${o}"/>
              <path d="M-1.6 2.5h3.2L0 4.5z" fill="${color}" fill-opacity="${o}"/>
              <path d="M-14 1.5h5M-13.5 4.5h4.5M9 1.5h5M9 4.5h4.5"/>
            </g>
            <circle cx="94" cy="34" r="2" fill="${color}" fill-opacity="${softO}"/>
            <circle cx="34" cy="96" r="2" fill="${color}" fill-opacity="${softO}"/>
          </svg>`
        ),
      };

    case 'yarn_and_fish':
      return {
        size: '132px 132px',
        image: svgToDataUri(
          `<svg xmlns="http://www.w3.org/2000/svg" width="132" height="132" viewBox="0 0 132 132" fill="none">
            <!-- Yarn ball -->
            <g transform="translate(32 32)" stroke="${color}" stroke-opacity="${o}" stroke-width="1.5" stroke-linecap="round">
              <circle cx="0" cy="0" r="10"/>
              <path d="M-7-6c4 4 4 8 0 12M-2-9.5c5 4 5 15 0 19M4-8.5c-4 5-4 12 0 17M8 6c4 3 7 1 10 3"/>
            </g>
            <!-- Small fish -->
            <g transform="translate(96 34) rotate(-14)" stroke="${color}" stroke-opacity="${o}" stroke-width="1.5" stroke-linejoin="round">
              <path d="M-10 0c4-6 11-6 16 0-5 6-12 6-16 0zM6 0l6-4.5v9L6 0z"/>
              <circle cx="-5.5" cy="-1" r="1" fill="${color}" fill-opacity="${o}"/>
            </g>
            <!-- Small fish 2 -->
            <g transform="translate(34 96) rotate(12)" stroke="${color}" stroke-opacity="${softO}" stroke-width="1.5" stroke-linejoin="round">
              <path d="M-9 0c3.5-5.5 10-5.5 14.5 0-4.5 5.5-11 5.5-14.5 0zM5.5 0l5.5-4v8L5.5 0z"/>
              <circle cx="-4.8" cy="-1" r="0.9" fill="${color}" fill-opacity="${softO}"/>
            </g>
            <!-- Yarn ball 2 -->
            <g transform="translate(96 96) scale(0.9)" stroke="${color}" stroke-opacity="${o}" stroke-width="1.5" stroke-linecap="round">
              <circle cx="0" cy="0" r="10"/>
              <path d="M-7-6c4 4 4 8 0 12M-2-9.5c5 4 5 15 0 19M4-8.5c-4 5-4 12 0 17"/>
            </g>
          </svg>`
        ),
      };

    case 'sleepy_cats':
      return {
        size: '140px 140px',
        image: svgToDataUri(
          `<svg xmlns="http://www.w3.org/2000/svg" width="140" height="140" viewBox="0 0 140 140" fill="none">
            <!-- Sleeping curled cat silhouette -->
            <g transform="translate(36 38)" stroke="${color}" stroke-opacity="${o}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M-10 6c0-7 6-12 14-12 6 0 11 4.5 11 10.5 0 3-2 5-5 5H-7c-2 0-3-1.5-3-3.5z" fill="${color}" fill-opacity="${softO}"/>
              <path d="M-6-4l-1.5-5 4.5 2.5M2-5l2-4.5 2.5 4"/>
              <path d="M-4 0c1 1 2.2 1 3.2 0M2 0c1 1 2.2 1 3.2 0"/>
            </g>
            <!-- Stars & crescent -->
            <path d="M98 24l1.8-4.5 1.8 4.5 4.5 1.8-4.5 1.8-1.8 4.5-1.8-4.5-4.5-1.8 4.5-1.8z" fill="${color}" fill-opacity="${o}"/>
            <circle cx="114" cy="48" r="1.4" fill="${color}" fill-opacity="${o}"/>
            <g transform="translate(98 100) scale(0.9)" stroke="${color}" stroke-opacity="${o}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M-10 6c0-7 6-12 14-12 6 0 11 4.5 11 10.5 0 3-2 5-5 5H-7c-2 0-3-1.5-3-3.5z" fill="${color}" fill-opacity="${softO}"/>
              <path d="M-6-4l-1.5-5 4.5 2.5M2-5l2-4.5 2.5 4"/>
            </g>
            <path d="M28 104l1.5-3.5 1.5 3.5 3.5 1.5-3.5 1.5-1.5 3.5-1.5-3.5-3.5-1.5 3.5-1.5z" fill="${color}" fill-opacity="${softO}"/>
            <circle cx="66" cy="70" r="1.3" fill="${color}" fill-opacity="${softO}"/>
          </svg>`
        ),
      };

    default:
      return undefined;
  }
}

export const CHAT_THEMES: ChatThemeConfig[] = [
  // ==================== SOLID (6) ====================
  {
    id: 'default',
    name: 'Default',
    labelKey: 'theme.default',
    group: 'solid',
    pattern: 'none',
    animation: 'none',
    swatchBackground: '#2563EB',
    light: {
      feedBg: '#FAFAFA',
      sentBubbleBg: '#2563EB',
      sentBubbleBorder: '#3B82F6',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(219, 234, 254, 0.9)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#BFDBFE',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#2563EB',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#0A0A0A',
      sentBubbleBg: '#2563EB',
      sentBubbleBorder: '#3B82F6',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(219, 234, 254, 0.9)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#BFDBFE',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#2563EB',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },
  {
    id: 'ocean_blue',
    name: 'Ocean Blue',
    labelKey: 'theme.oceanBlue',
    group: 'solid',
    pattern: 'none',
    animation: 'none',
    swatchBackground: '#0095F6',
    light: {
      feedBg: '#EAF4FE',
      sentBubbleBg: '#0095F6',
      sentBubbleBorder: '#1EA5FA',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(224, 242, 254, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.15)',
      sentQuoteBorder: '#BAE6FD',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#0095F6',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#0E1A26',
      sentBubbleBg: '#0095F6',
      sentBubbleBorder: '#1EA5FA',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(224, 242, 254, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.15)',
      sentQuoteBorder: '#BAE6FD',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#0095F6',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },
  {
    id: 'rose_pink',
    name: 'Rose Pink',
    labelKey: 'theme.rosePink',
    group: 'solid',
    pattern: 'none',
    animation: 'none',
    swatchBackground: '#E91E63',
    light: {
      feedBg: '#FDEBF1',
      sentBubbleBg: '#E91E63',
      sentBubbleBorder: '#F06292',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(252, 231, 243, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#FBCFE8',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#E91E63',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#26121A',
      sentBubbleBg: '#E91E63',
      sentBubbleBorder: '#F06292',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(252, 231, 243, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#FBCFE8',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#E91E63',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },
  {
    id: 'forest_green',
    name: 'Forest Green',
    labelKey: 'theme.forestGreen',
    group: 'solid',
    pattern: 'none',
    animation: 'none',
    swatchBackground: '#2E9E5B',
    light: {
      feedBg: '#E8F6EE',
      sentBubbleBg: '#2E9E5B',
      sentBubbleBorder: '#45B872',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(220, 252, 231, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.15)',
      sentQuoteBorder: '#BBF7D0',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#2E9E5B',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#11211A',
      sentBubbleBg: '#2E9E5B',
      sentBubbleBorder: '#45B872',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(220, 252, 231, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.15)',
      sentQuoteBorder: '#BBF7D0',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#2E9E5B',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },
  {
    id: 'sunset_orange',
    name: 'Sunset Orange',
    labelKey: 'theme.sunsetOrange',
    group: 'solid',
    pattern: 'none',
    animation: 'none',
    swatchBackground: '#FF7A1A',
    light: {
      feedBg: '#FFF0E3',
      sentBubbleBg: '#FF7A1A',
      sentBubbleBorder: '#FF9447',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(255, 247, 237, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.15)',
      sentQuoteBorder: '#FED7AA',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#EA580C',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.45)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#26180D',
      sentBubbleBg: '#FF7A1A',
      sentBubbleBorder: '#FF9447',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(255, 247, 237, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.15)',
      sentQuoteBorder: '#FED7AA',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#EA580C',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.45)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },
  {
    id: 'royal_purple',
    name: 'Royal Purple',
    labelKey: 'theme.royalPurple',
    group: 'solid',
    pattern: 'none',
    animation: 'none',
    swatchBackground: '#7C4DFF',
    light: {
      feedBg: '#F0EAFF',
      sentBubbleBg: '#7C4DFF',
      sentBubbleBorder: '#9770FF',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(237, 233, 254, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#DDD6FE',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#7C4DFF',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#1A1428',
      sentBubbleBg: '#7C4DFF',
      sentBubbleBorder: '#9770FF',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(237, 233, 254, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#DDD6FE',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#7C4DFF',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },

  // ==================== GRADIENT (4) ====================
  {
    id: 'grad_sunset',
    name: 'Sunset',
    labelKey: 'theme.gradSunset',
    group: 'gradient',
    pattern: 'none',
    animation: 'none',
    swatchBackground: 'linear-gradient(135deg, #FF512F 0%, #F09819 100%)',
    light: {
      feedBg: '#FFF2EB',
      sentBubbleBg: 'linear-gradient(135deg, #FF512F 0%, #F09819 100%)',
      sentBubbleBorder: 'rgba(255, 255, 255, 0.18)',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(255, 247, 237, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.18)',
      sentQuoteBorder: '#FED7AA',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#EA580C',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.45)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#241410',
      sentBubbleBg: 'linear-gradient(135deg, #FF512F 0%, #F09819 100%)',
      sentBubbleBorder: 'rgba(255, 255, 255, 0.18)',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(255, 247, 237, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.18)',
      sentQuoteBorder: '#FED7AA',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#EA580C',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.45)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },
  {
    id: 'grad_aurora',
    name: 'Aurora',
    labelKey: 'theme.gradAurora',
    group: 'gradient',
    pattern: 'none',
    animation: 'none',
    swatchBackground: 'linear-gradient(135deg, #00C6FF 0%, #0072FF 100%)',
    light: {
      feedBg: '#EBF8FF',
      sentBubbleBg: 'linear-gradient(135deg, #00C6FF 0%, #0072FF 100%)',
      sentBubbleBorder: 'rgba(255, 255, 255, 0.18)',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(224, 242, 254, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.18)',
      sentQuoteBorder: '#BAE6FD',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#0072FF',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.45)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#0D1C2B',
      sentBubbleBg: 'linear-gradient(135deg, #00C6FF 0%, #0072FF 100%)',
      sentBubbleBorder: 'rgba(255, 255, 255, 0.18)',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(224, 242, 254, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.18)',
      sentQuoteBorder: '#BAE6FD',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#0072FF',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.45)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },
  {
    id: 'grad_cotton_candy',
    name: 'Cotton Candy',
    labelKey: 'theme.gradCottonCandy',
    group: 'gradient',
    pattern: 'none',
    animation: 'none',
    swatchBackground: 'linear-gradient(135deg, #FF9A9E 0%, #FAD0C4 100%)',
    light: {
      feedBg: '#FFF3F5',
      sentBubbleBg: 'linear-gradient(135deg, #FF9A9E 0%, #FAD0C4 100%)',
      sentBubbleBorder: 'rgba(190, 24, 93, 0.16)',
      sentTextColor: '#1F2937',
      sentSubtextColor: 'rgba(31, 41, 55, 0.72)',
      sentQuoteBg: 'rgba(255, 255, 255, 0.48)',
      sentQuoteBorder: '#E11D48',
      sentAudioBtnBg: '#1F2937',
      sentAudioBtnText: '#FFFFFF',
      sentAudioTrackEmpty: 'rgba(31, 41, 55, 0.25)',
      sentAudioTrackFilled: '#1F2937',
    },
    dark: {
      feedBg: '#26171C',
      sentBubbleBg: 'linear-gradient(135deg, #FF9A9E 0%, #FAD0C4 100%)',
      sentBubbleBorder: 'rgba(190, 24, 93, 0.16)',
      sentTextColor: '#1F2937',
      sentSubtextColor: 'rgba(31, 41, 55, 0.72)',
      sentQuoteBg: 'rgba(255, 255, 255, 0.48)',
      sentQuoteBorder: '#E11D48',
      sentAudioBtnBg: '#1F2937',
      sentAudioBtnText: '#FFFFFF',
      sentAudioTrackEmpty: 'rgba(31, 41, 55, 0.25)',
      sentAudioTrackFilled: '#1F2937',
    },
  },
  {
    id: 'grad_midnight',
    name: 'Midnight',
    labelKey: 'theme.gradMidnight',
    group: 'gradient',
    pattern: 'none',
    animation: 'none',
    forcesDarkFeed: true,
    swatchBackground: 'linear-gradient(135deg, #232526 0%, #414345 100%)',
    light: {
      feedBg: '#101214',
      sentBubbleBg: 'linear-gradient(135deg, #232526 0%, #414345 100%)',
      sentBubbleBorder: 'rgba(255, 255, 255, 0.14)',
      sentTextColor: '#F9FAFB',
      sentSubtextColor: 'rgba(209, 213, 219, 0.85)',
      sentQuoteBg: 'rgba(255, 255, 255, 0.1)',
      sentQuoteBorder: '#9CA3AF',
      sentAudioBtnBg: '#F9FAFB',
      sentAudioBtnText: '#111827',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.35)',
      sentAudioTrackFilled: '#F9FAFB',
    },
    dark: {
      feedBg: '#0D0F12',
      sentBubbleBg: 'linear-gradient(135deg, #232526 0%, #414345 100%)',
      sentBubbleBorder: 'rgba(255, 255, 255, 0.14)',
      sentTextColor: '#F9FAFB',
      sentSubtextColor: 'rgba(209, 213, 219, 0.85)',
      sentQuoteBg: 'rgba(255, 255, 255, 0.1)',
      sentQuoteBorder: '#9CA3AF',
      sentAudioBtnBg: '#F9FAFB',
      sentAudioBtnText: '#111827',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.35)',
      sentAudioTrackFilled: '#F9FAFB',
    },
  },

  // ==================== PATTERNS (4) ====================
  {
    id: 'pat_doodles',
    name: 'Doodles',
    labelKey: 'theme.patDoodles',
    group: 'pattern',
    pattern: 'doodles',
    animation: 'none',
    swatchBackground: '#E2E8F0',
    light: {
      feedBg: '#F3F6FA',
      patternColor: '#64748B',
      patternOpacity: 0.14,
      sentBubbleBg: '#2563EB',
      sentBubbleBorder: '#3B82F6',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(219, 234, 254, 0.9)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#BFDBFE',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#2563EB',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#111622',
      patternColor: '#94A3B8',
      patternOpacity: 0.13,
      sentBubbleBg: '#2563EB',
      sentBubbleBorder: '#3B82F6',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(219, 234, 254, 0.9)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#BFDBFE',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#2563EB',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },
  {
    id: 'pat_stars_night',
    name: 'Stars Night',
    labelKey: 'theme.patStarsNight',
    group: 'pattern',
    pattern: 'stars_night',
    animation: 'none',
    forcesDarkFeed: true,
    swatchBackground: '#0B1026',
    light: {
      feedBg: '#0B1026',
      patternColor: '#E2E8F0',
      patternAccent: '#FDE68A',
      patternOpacity: 0.17,
      sentBubbleBg: '#2563EB',
      sentBubbleBorder: '#60A5FA',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(219, 234, 254, 0.9)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.2)',
      sentQuoteBorder: '#93C5FD',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#2563EB',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#0B1026',
      patternColor: '#E2E8F0',
      patternAccent: '#FDE68A',
      patternOpacity: 0.17,
      sentBubbleBg: '#2563EB',
      sentBubbleBorder: '#60A5FA',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(219, 234, 254, 0.9)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.2)',
      sentQuoteBorder: '#93C5FD',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#2563EB',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },
  {
    id: 'pat_cricket',
    name: 'Cricket',
    labelKey: 'theme.patCricket',
    group: 'pattern',
    pattern: 'cricket',
    animation: 'none',
    swatchBackground: '#D8F1E2',
    light: {
      feedBg: '#E8F6EE',
      patternColor: '#1E7A45',
      patternOpacity: 0.14,
      sentBubbleBg: '#2E9E5B',
      sentBubbleBorder: '#45B872',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(220, 252, 231, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.15)',
      sentQuoteBorder: '#BBF7D0',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#2E9E5B',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#11211A',
      patternColor: '#86EFAC',
      patternOpacity: 0.13,
      sentBubbleBg: '#2E9E5B',
      sentBubbleBorder: '#45B872',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(220, 252, 231, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.15)',
      sentQuoteBorder: '#BBF7D0',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#2E9E5B',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },
  {
    id: 'pat_flowers',
    name: 'Flowers',
    labelKey: 'theme.patFlowers',
    group: 'pattern',
    pattern: 'flowers',
    animation: 'none',
    swatchBackground: '#FAD6E4',
    light: {
      feedBg: '#FDEBF1',
      patternColor: '#DB2777',
      patternAccent: '#16A34A',
      patternOpacity: 0.14,
      sentBubbleBg: '#E91E63',
      sentBubbleBorder: '#F06292',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(252, 231, 243, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#FBCFE8',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#E91E63',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#26121A',
      patternColor: '#F9A8D4',
      patternAccent: '#86EFAC',
      patternOpacity: 0.14,
      sentBubbleBg: '#E91E63',
      sentBubbleBorder: '#F06292',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(252, 231, 243, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#FBCFE8',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#E91E63',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },

  // ==================== LOVE (3) ====================
  {
    id: 'love_hearts',
    name: 'Hearts',
    labelKey: 'theme.loveHearts',
    group: 'love',
    pattern: 'hearts',
    animation: 'none',
    swatchBackground: '#FFE4EC',
    light: {
      feedBg: '#FFE4EC',
      patternColor: '#F8A5C2',
      patternOpacity: 0.45,
      sentBubbleBg: '#E91E63',
      sentBubbleBorder: '#F06292',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(252, 231, 243, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#FBCFE8',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#E91E63',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#2A1520',
      patternColor: '#F8A5C2',
      patternOpacity: 0.16,
      sentBubbleBg: '#E91E63',
      sentBubbleBorder: '#F06292',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(252, 231, 243, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#FBCFE8',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#E91E63',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },
  {
    id: 'love_floating_hearts',
    name: 'Floating Hearts',
    labelKey: 'theme.loveFloatingHearts',
    group: 'love',
    pattern: 'none',
    animation: 'floating_hearts',
    swatchBackground: 'linear-gradient(135deg, #FF5C8A 0%, #FFB3C6 100%)',
    light: {
      feedBg: '#FFEAF1',
      feedGradient: 'linear-gradient(180deg, #FFF2F7 0%, #FFDDE9 100%)',
      sentBubbleBg: '#FF5C8A',
      sentBubbleBorder: '#FF7FA3',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(255, 241, 245, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.15)',
      sentQuoteBorder: '#FECDD3',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#FF5C8A',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.45)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#25101A',
      feedGradient: 'linear-gradient(180deg, #2D121F 0%, #1C0A13 100%)',
      sentBubbleBg: '#FF5C8A',
      sentBubbleBorder: '#FF7FA3',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(255, 241, 245, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#FECDD3',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#FF5C8A',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.45)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },
  {
    id: 'love_rose',
    name: 'Rose Love',
    labelKey: 'theme.loveRose',
    group: 'love',
    pattern: 'rose_love',
    animation: 'none',
    forcesDarkFeed: true,
    swatchBackground: 'linear-gradient(135deg, #4A0E2A 0%, #8E1B4D 100%)',
    light: {
      feedBg: '#4A0E2A',
      feedGradient: 'linear-gradient(135deg, #4A0E2A 0%, #8E1B4D 100%)',
      patternColor: '#FDA4AF',
      patternOpacity: 0.15,
      sentBubbleBg: '#FF5C8A',
      sentBubbleBorder: '#FF85A8',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(255, 241, 245, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.2)',
      sentQuoteBorder: '#FECDD3',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#FF5C8A',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.45)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#4A0E2A',
      feedGradient: 'linear-gradient(135deg, #4A0E2A 0%, #8E1B4D 100%)',
      patternColor: '#FDA4AF',
      patternOpacity: 0.15,
      sentBubbleBg: '#FF5C8A',
      sentBubbleBorder: '#FF85A8',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(255, 241, 245, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.2)',
      sentQuoteBorder: '#FECDD3',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#FF5C8A',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.45)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },

  // ==================== DOGS (3) ====================
  {
    id: 'dogs_paw_prints',
    name: 'Paw Prints',
    labelKey: 'theme.dogsPawPrints',
    group: 'dogs',
    pattern: 'paw_prints',
    animation: 'none',
    swatchBackground: '#FFF4E0',
    light: {
      feedBg: '#FFF4E0',
      patternColor: '#E0B77A',
      patternOpacity: 0.34,
      sentBubbleBg: '#C68B59',
      sentBubbleBorder: '#D49E6E',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(255, 247, 237, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#FDE68A',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#A66F40',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#2A2118',
      patternColor: '#E0B77A',
      patternOpacity: 0.16,
      sentBubbleBg: '#C68B59',
      sentBubbleBorder: '#D49E6E',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(255, 247, 237, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#FDE68A',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#A66F40',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },
  {
    id: 'dogs_bones_balls',
    name: 'Bones and Balls',
    labelKey: 'theme.dogsBonesBalls',
    group: 'dogs',
    pattern: 'bones_and_balls',
    animation: 'none',
    swatchBackground: '#FFF8E1',
    light: {
      feedBg: '#FFF8E1',
      patternColor: '#D8B86A',
      patternOpacity: 0.36,
      sentBubbleBg: '#E0A030',
      sentBubbleBorder: '#C78B20',
      sentTextColor: '#1F2937',
      sentSubtextColor: 'rgba(31, 41, 55, 0.74)',
      sentQuoteBg: 'rgba(255, 255, 255, 0.45)',
      sentQuoteBorder: '#92400E',
      sentAudioBtnBg: '#1F2937',
      sentAudioBtnText: '#FFFFFF',
      sentAudioTrackEmpty: 'rgba(31, 41, 55, 0.25)',
      sentAudioTrackFilled: '#1F2937',
    },
    dark: {
      feedBg: '#231F14',
      patternColor: '#D8B86A',
      patternOpacity: 0.16,
      sentBubbleBg: '#E0A030',
      sentBubbleBorder: '#C78B20',
      sentTextColor: '#1F2937',
      sentSubtextColor: 'rgba(31, 41, 55, 0.74)',
      sentQuoteBg: 'rgba(255, 255, 255, 0.45)',
      sentQuoteBorder: '#92400E',
      sentAudioBtnBg: '#1F2937',
      sentAudioBtnText: '#FFFFFF',
      sentAudioTrackEmpty: 'rgba(31, 41, 55, 0.25)',
      sentAudioTrackFilled: '#1F2937',
    },
  },
  {
    id: 'dogs_puppy_faces',
    name: 'Puppy Faces',
    labelKey: 'theme.dogsPuppyFaces',
    group: 'dogs',
    pattern: 'puppy_faces',
    animation: 'none',
    swatchBackground: '#EAF4FE',
    light: {
      feedBg: '#EAF4FE',
      patternColor: '#B57D4C',
      patternOpacity: 0.16,
      sentBubbleBg: '#0095F6',
      sentBubbleBorder: '#1EA5FA',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(224, 242, 254, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.15)',
      sentQuoteBorder: '#BAE6FD',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#0095F6',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#0E1A26',
      patternColor: '#D4A373',
      patternOpacity: 0.15,
      sentBubbleBg: '#0095F6',
      sentBubbleBorder: '#1EA5FA',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(224, 242, 254, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.15)',
      sentQuoteBorder: '#BAE6FD',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#0095F6',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },

  // ==================== CATS (3) ====================
  {
    id: 'cats_faces',
    name: 'Cat Faces',
    labelKey: 'theme.catsFaces',
    group: 'cats',
    pattern: 'cat_faces',
    animation: 'none',
    swatchBackground: '#FFF0F5',
    light: {
      feedBg: '#FFF0F5',
      patternColor: '#BE7C94',
      patternOpacity: 0.17,
      sentBubbleBg: '#F2A65A',
      sentBubbleBorder: '#DE8F42',
      sentTextColor: '#1F2937',
      sentSubtextColor: 'rgba(31, 41, 55, 0.74)',
      sentQuoteBg: 'rgba(255, 255, 255, 0.46)',
      sentQuoteBorder: '#B45309',
      sentAudioBtnBg: '#1F2937',
      sentAudioBtnText: '#FFFFFF',
      sentAudioTrackEmpty: 'rgba(31, 41, 55, 0.25)',
      sentAudioTrackFilled: '#1F2937',
    },
    dark: {
      feedBg: '#26121A',
      patternColor: '#F3B7CE',
      patternOpacity: 0.15,
      sentBubbleBg: '#F2A65A',
      sentBubbleBorder: '#DE8F42',
      sentTextColor: '#1F2937',
      sentSubtextColor: 'rgba(31, 41, 55, 0.74)',
      sentQuoteBg: 'rgba(255, 255, 255, 0.46)',
      sentQuoteBorder: '#B45309',
      sentAudioBtnBg: '#1F2937',
      sentAudioBtnText: '#FFFFFF',
      sentAudioTrackEmpty: 'rgba(31, 41, 55, 0.25)',
      sentAudioTrackFilled: '#1F2937',
    },
  },
  {
    id: 'cats_yarn_fish',
    name: 'Yarn and Fish',
    labelKey: 'theme.catsYarnFish',
    group: 'cats',
    pattern: 'yarn_and_fish',
    animation: 'none',
    swatchBackground: '#EEF3FF',
    light: {
      feedBg: '#EEF3FF',
      patternColor: '#9FB4E8',
      patternOpacity: 0.36,
      sentBubbleBg: '#5C7CFA',
      sentBubbleBorder: '#748FFC',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(224, 231, 255, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#C7D2FE',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#5C7CFA',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#0E1426',
      patternColor: '#9FB4E8',
      patternOpacity: 0.16,
      sentBubbleBg: '#5C7CFA',
      sentBubbleBorder: '#748FFC',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(224, 231, 255, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#C7D2FE',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#5C7CFA',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },
  {
    id: 'cats_sleepy',
    name: 'Sleepy Cats',
    labelKey: 'theme.catsSleepy',
    group: 'cats',
    pattern: 'sleepy_cats',
    animation: 'none',
    forcesDarkFeed: true,
    swatchBackground: '#0F1730',
    light: {
      feedBg: '#0F1730',
      patternColor: '#C7D2FE',
      patternOpacity: 0.15,
      sentBubbleBg: '#7C8CFF',
      sentBubbleBorder: '#97A4FF',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(238, 242, 255, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.18)',
      sentQuoteBorder: '#E0E7FF',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#5B6BE6',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.45)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#0F1730',
      patternColor: '#C7D2FE',
      patternOpacity: 0.15,
      sentBubbleBg: '#7C8CFF',
      sentBubbleBorder: '#97A4FF',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(238, 242, 255, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.18)',
      sentQuoteBorder: '#E0E7FF',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#5B6BE6',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.45)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },

  // ==================== ANIMATED (3) ====================
  {
    id: 'anim_falling_snow',
    name: 'Falling Snow',
    labelKey: 'theme.animFallingSnow',
    group: 'animated',
    pattern: 'none',
    animation: 'falling_snow',
    swatchBackground: 'linear-gradient(180deg, #CFE4F7 0%, #9CC5EC 100%)',
    light: {
      feedBg: '#DCEBFA',
      sentBubbleBg: '#0095F6',
      sentBubbleBorder: '#1EA5FA',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(224, 242, 254, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.15)',
      sentQuoteBorder: '#BAE6FD',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#0095F6',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#0D1B2A',
      sentBubbleBg: '#0095F6',
      sentBubbleBorder: '#1EA5FA',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(224, 242, 254, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.15)',
      sentQuoteBorder: '#BAE6FD',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#0095F6',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },
  {
    id: 'anim_twinkling_stars',
    name: 'Twinkling Stars',
    labelKey: 'theme.animTwinklingStars',
    group: 'animated',
    pattern: 'none',
    animation: 'twinkling_stars',
    forcesDarkFeed: true,
    swatchBackground: 'linear-gradient(135deg, #0B1026 0%, #1F2A56 100%)',
    light: {
      feedBg: '#0B1026',
      sentBubbleBg: '#7C4DFF',
      sentBubbleBorder: '#9770FF',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(237, 233, 254, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.2)',
      sentQuoteBorder: '#DDD6FE',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#7C4DFF',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#0B1026',
      sentBubbleBg: '#7C4DFF',
      sentBubbleBorder: '#9770FF',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(237, 233, 254, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.2)',
      sentQuoteBorder: '#DDD6FE',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#7C4DFF',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },
  {
    id: 'anim_rain',
    name: 'Rain',
    labelKey: 'theme.animRain',
    group: 'animated',
    pattern: 'none',
    animation: 'rain',
    swatchBackground: 'linear-gradient(180deg, #C7D9EA 0%, #8BB0D2 100%)',
    light: {
      feedBg: '#D5E3EF',
      sentBubbleBg: '#4A7FB5',
      sentBubbleBorder: '#6496C8',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(226, 238, 250, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#BFDBFE',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#4A7FB5',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
    dark: {
      feedBg: '#0F1C27',
      sentBubbleBg: '#4A7FB5',
      sentBubbleBorder: '#6496C8',
      sentTextColor: '#FFFFFF',
      sentSubtextColor: 'rgba(226, 238, 250, 0.92)',
      sentQuoteBg: 'rgba(0, 0, 0, 0.16)',
      sentQuoteBorder: '#BFDBFE',
      sentAudioBtnBg: '#FFFFFF',
      sentAudioBtnText: '#4A7FB5',
      sentAudioTrackEmpty: 'rgba(255, 255, 255, 0.42)',
      sentAudioTrackFilled: '#FFFFFF',
    },
  },
];

export const CHAT_THEME_IDS: readonly ChatThemeId[] = CHAT_THEMES.map((theme) => theme.id);
export const CHAT_THEME_ID_SET: ReadonlySet<string> = new Set<string>(CHAT_THEME_IDS);

export const CHAT_THEME_MAP: Record<string, ChatThemeConfig> = Object.fromEntries(
  CHAT_THEMES.map((theme) => [theme.id, theme])
);

export interface CustomChatThemeInput {
  id: string;
  name: string;
  group: 'solid' | 'gradient' | 'pattern';
  primaryColor: string;
  secondaryColor?: string;
  lightFeedBg: string;
  darkFeedBg: string;
  pattern?: ChatThemePatternKey;
  forcesDarkFeed?: boolean;
  enabled?: boolean;
}

const CUSTOM_THEME_ID_REGEX = /^custom_[a-z0-9_]{2,40}$/;
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

let runtimeCustomThemes: Array<ChatThemeConfig & { isCustom?: boolean; enabled?: boolean }> = [];
let runtimeDisabledThemeIds = new Set<string>();
const themeRegistryListeners = new Set<() => void>();

function notifyThemeRegistry() {
  themeRegistryListeners.forEach((cb) => {
    try {
      cb();
    } catch {}
  });
}

export function subscribeChatThemesRegistry(listener: () => void): () => void {
  themeRegistryListeners.add(listener);
  return () => {
    themeRegistryListeners.delete(listener);
  };
}

function isLightHexColor(hex: string): boolean {
  const h = hex.replace('#', '');
  if (h.length !== 6) return false;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 > 186;
}

export function buildCustomChatThemeConfig(input: CustomChatThemeInput): (ChatThemeConfig & { isCustom: true; enabled: boolean }) | null {
  const id = String(input?.id || '').trim().toLowerCase();
  const name = String(input?.name || '').trim().slice(0, 40);
  if (!CUSTOM_THEME_ID_REGEX.test(id) || !name) return null;
  const primary = HEX_COLOR_REGEX.test(String(input.primaryColor || '')) ? input.primaryColor : '#2563EB';
  const secondary = HEX_COLOR_REGEX.test(String(input.secondaryColor || '')) ? input.secondaryColor! : primary;
  const lightFeedBg = HEX_COLOR_REGEX.test(String(input.lightFeedBg || '')) ? input.lightFeedBg : '#F8FAFC';
  const darkFeedBg = HEX_COLOR_REGEX.test(String(input.darkFeedBg || '')) ? input.darkFeedBg : '#0F172A';
  const group: ChatThemeGroup =
    input.group === 'gradient' ? 'gradient' : input.group === 'pattern' ? 'pattern' : 'solid';
  const isGradient = group === 'gradient' && secondary !== primary;
  const sentBg = isGradient ? `linear-gradient(135deg, ${primary} 0%, ${secondary} 100%)` : primary;
  const darkText = isLightHexColor(primary);
  const textColor = darkText ? '#111827' : '#FFFFFF';
  const subtextColor = darkText ? 'rgba(17, 24, 39, 0.72)' : 'rgba(255, 255, 255, 0.88)';
  const quoteBg = darkText ? 'rgba(255, 255, 255, 0.45)' : 'rgba(0, 0, 0, 0.16)';
  const pattern: ChatThemePatternKey =
    group === 'pattern' && input.pattern && input.pattern !== 'none' ? input.pattern : 'none';

  const makePalette = (feedBg: string, isDark: boolean): ChatThemePalette => ({
    feedBg,
    ...(isGradient ? { feedGradient: `linear-gradient(180deg, ${feedBg} 0%, ${feedBg} 100%)` } : {}),
    ...(pattern !== 'none'
      ? {
          patternColor: isDark ? '#CBD5E1' : primary,
          patternOpacity: isDark ? 0.14 : 0.16,
        }
      : {}),
    sentBubbleBg: sentBg,
    sentBubbleBorder: primary,
    sentTextColor: textColor,
    sentSubtextColor: subtextColor,
    sentQuoteBg: quoteBg,
    sentQuoteBorder: darkText ? '#111827' : 'rgba(255,255,255,0.6)',
    sentAudioBtnBg: darkText ? '#111827' : '#FFFFFF',
    sentAudioBtnText: darkText ? '#FFFFFF' : primary,
    sentAudioTrackEmpty: darkText ? 'rgba(17, 24, 39, 0.25)' : 'rgba(255, 255, 255, 0.42)',
    sentAudioTrackFilled: darkText ? '#111827' : '#FFFFFF',
  });

  return {
    id: id as ChatThemeId,
    name,
    labelKey: `theme.${id}`,
    group,
    pattern,
    animation: 'none',
    swatchBackground: sentBg,
    forcesDarkFeed: Boolean(input.forcesDarkFeed),
    light: makePalette(lightFeedBg, false),
    dark: makePalette(darkFeedBg, true),
    isCustom: true,
    enabled: input.enabled !== false,
  };
}

export function applyRuntimeChatThemes(payload?: {
  customThemes?: CustomChatThemeInput[];
  disabledThemeIds?: string[];
} | null) {
  const customList: Array<ChatThemeConfig & { isCustom?: boolean; enabled?: boolean }> = [];
  if (Array.isArray(payload?.customThemes)) {
    for (const raw of payload.customThemes) {
      const built = buildCustomChatThemeConfig(raw);
      if (built) customList.push(built);
    }
  }
  runtimeCustomThemes = customList;
  runtimeDisabledThemeIds = new Set(
    Array.isArray(payload?.disabledThemeIds)
      ? payload.disabledThemeIds.filter((id) => typeof id === 'string' && id !== 'default')
      : []
  );
  notifyThemeRegistry();
}

export function getAllChatThemes(): Array<ChatThemeConfig & { isCustom?: boolean; enabled?: boolean }> {
  return [...CHAT_THEMES, ...runtimeCustomThemes];
}

export function getAvailableChatThemes(): ChatThemeConfig[] {
  return getAllChatThemes().filter((t) => {
    if (t.id === 'default') return true;
    if (runtimeDisabledThemeIds.has(t.id)) return false;
    if (t.enabled === false) return false;
    return true;
  });
}

export function getDisabledChatThemeIds(): string[] {
  return Array.from(runtimeDisabledThemeIds);
}

export function isValidChatThemeId(themeId: unknown): themeId is ChatThemeId {
  if (typeof themeId !== 'string') return false;
  if (CHAT_THEME_ID_SET.has(themeId)) return true;
  if (CUSTOM_THEME_ID_REGEX.test(themeId)) return true;
  return false;
}

export function getChatTheme(themeId?: string | null): ChatThemeConfig {
  if (themeId) {
    if (CHAT_THEME_MAP[themeId]) return CHAT_THEME_MAP[themeId];
    const customMatch = runtimeCustomThemes.find((t) => t.id === themeId);
    if (customMatch) return customMatch;
  }
  return CHAT_THEMES[0];
}

export function resolveChatThemePalette(
  theme: ChatThemeConfig,
  isDarkMode: boolean
): ChatThemePalette {
  return theme.forcesDarkFeed || isDarkMode ? theme.dark : theme.light;
}

export function getChatThemeFeedStyle(
  theme: ChatThemeConfig,
  isDarkMode: boolean
): CSSProperties {
  const palette = resolveChatThemePalette(theme, isDarkMode);
  const patternSpec = getChatThemePatternSpec(
    theme.pattern,
    palette.patternColor,
    palette.patternOpacity,
    palette.patternAccent
  );

  const bgImages: string[] = [];
  const bgSizes: string[] = [];
  const bgRepeats: string[] = [];

  if (patternSpec) {
    bgImages.push(patternSpec.image);
    bgSizes.push(patternSpec.size);
    bgRepeats.push('repeat');
  }
  if (palette.feedGradient) {
    bgImages.push(palette.feedGradient);
    bgSizes.push('100% 100%');
    bgRepeats.push('no-repeat');
  }

  return {
    backgroundColor: palette.feedBg,
    ...(bgImages.length > 0
      ? {
          backgroundImage: bgImages.join(', '),
          backgroundSize: bgSizes.join(', '),
          backgroundRepeat: bgRepeats.join(', '),
        }
      : {}),
  };
}

export function getChatThemeTilePreviewStyle(
  theme: ChatThemeConfig,
  isDarkMode: boolean
): CSSProperties {
  if (theme.id === 'default') {
    return {
      backgroundColor: isDarkMode ? '#171717' : '#F4F4F5',
    };
  }
  const palette = resolveChatThemePalette(theme, isDarkMode);
  const patternSpec = getChatThemePatternSpec(
    theme.pattern,
    palette.patternColor,
    palette.patternOpacity ? Math.min(0.6, palette.patternOpacity * 1.35) : 0.2,
    palette.patternAccent
  );

  const bgImages: string[] = [];
  const bgSizes: string[] = [];
  const bgRepeats: string[] = [];

  if (patternSpec) {
    bgImages.push(patternSpec.image);
    bgSizes.push('72px 72px');
    bgRepeats.push('repeat');
  }
  if (palette.feedGradient) {
    bgImages.push(palette.feedGradient);
    bgSizes.push('100% 100%');
    bgRepeats.push('no-repeat');
  } else if (theme.group === 'gradient') {
    bgImages.push(palette.sentBubbleBg);
    bgSizes.push('100% 100%');
    bgRepeats.push('no-repeat');
  }

  return {
    backgroundColor: palette.feedBg,
    ...(bgImages.length > 0
      ? {
          backgroundImage: bgImages.join(', '),
          backgroundSize: bgSizes.join(', '),
          backgroundRepeat: bgRepeats.join(', '),
        }
      : {}),
  };
}
