import React, { useEffect, useMemo, useState } from 'react';
import {
  ChatThemeConfig,
  getChatThemeFeedStyle,
} from '@/src/lib/chatThemes';
import { cn } from '@/src/lib/utils';

interface ChatThemeBackgroundProps {
  theme: ChatThemeConfig;
  isDarkMode: boolean;
  compact?: boolean;
  className?: string;
}

interface HeartParticle {
  left: number;
  size: number;
  opacity: number;
  duration: number;
  swayDuration: number;
  delay: number;
  drift: number;
  staticTop: number;
}

interface SnowParticle {
  left: number;
  size: number;
  opacity: number;
  duration: number;
  swayDuration: number;
  delay: number;
  drift: number;
  staticTop: number;
}

interface StarParticle {
  left: number;
  top: number;
  size: number;
  opacity: number;
  duration: number;
  delay: number;
  sparkle: boolean;
}

interface RainParticle {
  left: number;
  height: number;
  opacity: number;
  duration: number;
  delay: number;
  staticTop: number;
}

const FLOATING_HEARTS_DATA: HeartParticle[] = [
  { left: 6, size: 12, opacity: 0.32, duration: 11.5, swayDuration: 4.1, delay: -2.4, drift: 9, staticTop: 72 },
  { left: 13, size: 16, opacity: 0.42, duration: 13.8, swayDuration: 4.8, delay: -7.1, drift: 12, staticTop: 38 },
  { left: 21, size: 11, opacity: 0.28, duration: 10.4, swayDuration: 3.6, delay: -4.6, drift: 8, staticTop: 55 },
  { left: 29, size: 18, opacity: 0.44, duration: 14.6, swayDuration: 5.2, delay: -9.3, drift: 14, staticTop: 22 },
  { left: 37, size: 13, opacity: 0.34, duration: 12.2, swayDuration: 4.4, delay: -1.2, drift: 10, staticTop: 81 },
  { left: 45, size: 15, opacity: 0.38, duration: 13.1, swayDuration: 4.6, delay: -6.5, drift: 11, staticTop: 44 },
  { left: 53, size: 10, opacity: 0.26, duration: 9.8, swayDuration: 3.5, delay: -3.7, drift: 7, staticTop: 66 },
  { left: 61, size: 19, opacity: 0.45, duration: 15.2, swayDuration: 5.4, delay: -11.4, drift: 13, staticTop: 18 },
  { left: 68, size: 14, opacity: 0.36, duration: 12.7, swayDuration: 4.3, delay: -5.8, drift: 9, staticTop: 74 },
  { left: 75, size: 12, opacity: 0.3, duration: 11.1, swayDuration: 3.9, delay: -8.6, drift: 10, staticTop: 32 },
  { left: 82, size: 17, opacity: 0.41, duration: 14.1, swayDuration: 4.9, delay: -2.9, drift: 12, staticTop: 58 },
  { left: 89, size: 11, opacity: 0.29, duration: 10.7, swayDuration: 3.8, delay: -6.2, drift: 8, staticTop: 84 },
  { left: 94, size: 15, opacity: 0.35, duration: 13.4, swayDuration: 4.5, delay: -10.1, drift: 11, staticTop: 27 },
  { left: 49, size: 13, opacity: 0.33, duration: 11.9, swayDuration: 4.0, delay: -9.8, drift: 9, staticTop: 14 },
];

const FALLING_SNOW_DATA: SnowParticle[] = [
  { left: 4, size: 4, opacity: 0.72, duration: 9.4, swayDuration: 4.0, delay: -1.5, drift: 10, staticTop: 18 },
  { left: 9, size: 5.5, opacity: 0.85, duration: 11.2, swayDuration: 4.6, delay: -5.2, drift: 13, staticTop: 62 },
  { left: 14, size: 3.5, opacity: 0.62, duration: 8.8, swayDuration: 3.7, delay: -3.4, drift: 8, staticTop: 40 },
  { left: 19, size: 5, opacity: 0.8, duration: 12.1, swayDuration: 5.1, delay: -7.8, drift: 14, staticTop: 82 },
  { left: 24, size: 4, opacity: 0.7, duration: 10.3, swayDuration: 4.3, delay: -2.1, drift: 11, staticTop: 28 },
  { left: 29, size: 6, opacity: 0.88, duration: 13.0, swayDuration: 5.4, delay: -9.4, drift: 15, staticTop: 54 },
  { left: 33, size: 3.5, opacity: 0.64, duration: 9.1, swayDuration: 3.8, delay: -4.7, drift: 9, staticTop: 74 },
  { left: 38, size: 5, opacity: 0.78, duration: 11.6, swayDuration: 4.8, delay: -6.9, drift: 12, staticTop: 14 },
  { left: 43, size: 4.5, opacity: 0.75, duration: 10.7, swayDuration: 4.4, delay: -0.9, drift: 10, staticTop: 46 },
  { left: 48, size: 3.5, opacity: 0.6, duration: 8.6, swayDuration: 3.6, delay: -5.8, drift: 8, staticTop: 86 },
  { left: 53, size: 5.5, opacity: 0.84, duration: 12.4, swayDuration: 5.0, delay: -8.3, drift: 14, staticTop: 32 },
  { left: 57, size: 4, opacity: 0.68, duration: 9.9, swayDuration: 4.1, delay: -3.1, drift: 10, staticTop: 68 },
  { left: 62, size: 6, opacity: 0.86, duration: 13.2, swayDuration: 5.3, delay: -10.2, drift: 15, staticTop: 22 },
  { left: 67, size: 4, opacity: 0.72, duration: 10.5, swayDuration: 4.2, delay: -4.4, drift: 11, staticTop: 58 },
  { left: 71, size: 3.5, opacity: 0.65, duration: 9.2, swayDuration: 3.9, delay: -7.1, drift: 9, staticTop: 79 },
  { left: 76, size: 5, opacity: 0.82, duration: 11.8, swayDuration: 4.7, delay: -1.8, drift: 13, staticTop: 36 },
  { left: 80, size: 4.5, opacity: 0.74, duration: 10.9, swayDuration: 4.5, delay: -6.3, drift: 11, staticTop: 12 },
  { left: 85, size: 3.5, opacity: 0.62, duration: 8.9, swayDuration: 3.7, delay: -4.0, drift: 8, staticTop: 50 },
  { left: 89, size: 5.5, opacity: 0.84, duration: 12.6, swayDuration: 5.2, delay: -9.0, drift: 14, staticTop: 72 },
  { left: 93, size: 4, opacity: 0.7, duration: 10.1, swayDuration: 4.0, delay: -2.7, drift: 10, staticTop: 26 },
  { left: 96, size: 5, opacity: 0.76, duration: 11.4, swayDuration: 4.6, delay: -7.5, drift: 12, staticTop: 64 },
  { left: 11, size: 4.5, opacity: 0.74, duration: 11.0, swayDuration: 4.3, delay: -10.6, drift: 10, staticTop: 88 },
  { left: 45, size: 5, opacity: 0.8, duration: 12.0, swayDuration: 4.9, delay: -11.3, drift: 13, staticTop: 92 },
  { left: 74, size: 4.5, opacity: 0.76, duration: 10.8, swayDuration: 4.4, delay: -9.7, drift: 11, staticTop: 90 },
];

const TWINKLING_STARS_DATA: StarParticle[] = [
  { left: 7, top: 11, size: 3, opacity: 0.9, duration: 2.8, delay: -0.4, sparkle: false },
  { left: 16, top: 24, size: 8, opacity: 0.85, duration: 3.6, delay: -1.9, sparkle: true },
  { left: 23, top: 8, size: 2.5, opacity: 0.78, duration: 2.4, delay: -0.9, sparkle: false },
  { left: 31, top: 36, size: 3.5, opacity: 0.92, duration: 3.1, delay: -2.3, sparkle: false },
  { left: 40, top: 16, size: 9, opacity: 0.88, duration: 4.2, delay: -1.1, sparkle: true },
  { left: 48, top: 28, size: 2.5, opacity: 0.74, duration: 2.6, delay: -2.0, sparkle: false },
  { left: 57, top: 10, size: 3.5, opacity: 0.9, duration: 3.4, delay: -0.6, sparkle: false },
  { left: 66, top: 22, size: 8, opacity: 0.84, duration: 3.9, delay: -2.8, sparkle: true },
  { left: 75, top: 13, size: 3, opacity: 0.86, duration: 2.9, delay: -1.4, sparkle: false },
  { left: 85, top: 29, size: 3.5, opacity: 0.92, duration: 3.3, delay: -0.2, sparkle: false },
  { left: 92, top: 12, size: 7.5, opacity: 0.82, duration: 4.0, delay: -2.5, sparkle: true },
  { left: 10, top: 52, size: 3, opacity: 0.84, duration: 3.0, delay: -1.7, sparkle: false },
  { left: 20, top: 68, size: 8.5, opacity: 0.9, duration: 4.4, delay: -0.8, sparkle: true },
  { left: 34, top: 57, size: 2.5, opacity: 0.76, duration: 2.5, delay: -2.1, sparkle: false },
  { left: 44, top: 47, size: 3.5, opacity: 0.88, duration: 3.5, delay: -1.2, sparkle: false },
  { left: 54, top: 64, size: 8, opacity: 0.86, duration: 3.8, delay: -2.9, sparkle: true },
  { left: 64, top: 45, size: 3, opacity: 0.8, duration: 2.7, delay: -0.5, sparkle: false },
  { left: 74, top: 58, size: 3.5, opacity: 0.9, duration: 3.2, delay: -1.6, sparkle: false },
  { left: 84, top: 49, size: 7.5, opacity: 0.85, duration: 4.1, delay: -2.4, sparkle: true },
  { left: 91, top: 66, size: 3, opacity: 0.82, duration: 2.9, delay: -1.0, sparkle: false },
  { left: 14, top: 86, size: 3.5, opacity: 0.88, duration: 3.4, delay: -2.2, sparkle: false },
  { left: 32, top: 82, size: 3, opacity: 0.78, duration: 2.6, delay: -0.7, sparkle: false },
  { left: 49, top: 88, size: 8, opacity: 0.88, duration: 4.3, delay: -1.8, sparkle: true },
  { left: 69, top: 83, size: 3, opacity: 0.82, duration: 3.1, delay: -2.7, sparkle: false },
  { left: 86, top: 89, size: 3.5, opacity: 0.9, duration: 3.6, delay: -1.3, sparkle: false },
];

const RAIN_DROPS_DATA: RainParticle[] = [
  { left: 3, height: 18, opacity: 0.34, duration: 0.95, delay: -0.2, staticTop: 14 },
  { left: 6.5, height: 22, opacity: 0.4, duration: 1.12, delay: -0.65, staticTop: 48 },
  { left: 10, height: 15, opacity: 0.28, duration: 0.88, delay: -0.41, staticTop: 76 },
  { left: 13.5, height: 20, opacity: 0.36, duration: 1.04, delay: -0.82, staticTop: 26 },
  { left: 17, height: 16, opacity: 0.3, duration: 0.92, delay: -0.15, staticTop: 62 },
  { left: 20.5, height: 24, opacity: 0.42, duration: 1.18, delay: -0.54, staticTop: 34 },
  { left: 24, height: 17, opacity: 0.32, duration: 0.96, delay: -0.77, staticTop: 84 },
  { left: 27.5, height: 21, opacity: 0.38, duration: 1.08, delay: -0.32, staticTop: 18 },
  { left: 31, height: 15, opacity: 0.28, duration: 0.86, delay: -0.61, staticTop: 52 },
  { left: 34.5, height: 23, opacity: 0.4, duration: 1.15, delay: -0.09, staticTop: 70 },
  { left: 38, height: 18, opacity: 0.34, duration: 0.98, delay: -0.49, staticTop: 28 },
  { left: 41.5, height: 20, opacity: 0.36, duration: 1.05, delay: -0.88, staticTop: 60 },
  { left: 45, height: 16, opacity: 0.3, duration: 0.9, delay: -0.25, staticTop: 12 },
  { left: 48.5, height: 22, opacity: 0.39, duration: 1.1, delay: -0.71, staticTop: 42 },
  { left: 52, height: 17, opacity: 0.32, duration: 0.94, delay: -0.38, staticTop: 78 },
  { left: 55.5, height: 24, opacity: 0.42, duration: 1.2, delay: -0.95, staticTop: 22 },
  { left: 59, height: 15, opacity: 0.29, duration: 0.87, delay: -0.12, staticTop: 56 },
  { left: 62.5, height: 21, opacity: 0.37, duration: 1.07, delay: -0.58, staticTop: 86 },
  { left: 66, height: 18, opacity: 0.34, duration: 0.97, delay: -0.81, staticTop: 32 },
  { left: 69.5, height: 23, opacity: 0.4, duration: 1.14, delay: -0.29, staticTop: 66 },
  { left: 73, height: 16, opacity: 0.31, duration: 0.91, delay: -0.67, staticTop: 16 },
  { left: 76.5, height: 20, opacity: 0.36, duration: 1.03, delay: -0.44, staticTop: 46 },
  { left: 80, height: 17, opacity: 0.32, duration: 0.95, delay: -0.89, staticTop: 74 },
  { left: 83.5, height: 22, opacity: 0.39, duration: 1.11, delay: -0.19, staticTop: 24 },
  { left: 87, height: 15, opacity: 0.28, duration: 0.89, delay: -0.53, staticTop: 58 },
  { left: 90.5, height: 24, opacity: 0.41, duration: 1.17, delay: -0.74, staticTop: 38 },
  { left: 94, height: 18, opacity: 0.33, duration: 0.96, delay: -0.36, staticTop: 82 },
  { left: 97, height: 20, opacity: 0.36, duration: 1.06, delay: -0.62, staticTop: 20 },
  { left: 15, height: 19, opacity: 0.35, duration: 1.02, delay: -0.92, staticTop: 90 },
  { left: 78, height: 19, opacity: 0.35, duration: 1.01, delay: -0.11, staticTop: 88 },
];

export const ChatThemeBackground: React.FC<ChatThemeBackgroundProps> = React.memo(
  ({ theme, isDarkMode, compact = false, className }) => {
    const [isPaused, setIsPaused] = useState<boolean>(() =>
      typeof document !== 'undefined' ? Boolean(document.hidden) : false
    );
    const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(() => {
      if (typeof window === 'undefined' || !window.matchMedia) return false;
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    });

    useEffect(() => {
      if (typeof document === 'undefined') return;
      const onVisibility = () => setIsPaused(Boolean(document.hidden));
      const onPause = () => setIsPaused(true);
      const onResume = () => setIsPaused(Boolean(document.hidden));

      document.addEventListener('visibilitychange', onVisibility);
      document.addEventListener('pause', onPause);
      document.addEventListener('resume', onResume);

      return () => {
        document.removeEventListener('visibilitychange', onVisibility);
        document.removeEventListener('pause', onPause);
        document.removeEventListener('resume', onResume);
      };
    }, []);

    useEffect(() => {
      if (typeof window === 'undefined' || !window.matchMedia) return;
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      setPrefersReducedMotion(mq.matches);
      const onChange = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches);
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', onChange);
        return () => mq.removeEventListener('change', onChange);
      }
      mq.addListener(onChange);
      return () => mq.removeListener(onChange);
    }, []);

    const isThemed = theme.id !== 'default';
    const feedStyle = useMemo(
      () => (isThemed ? getChatThemeFeedStyle(theme, isDarkMode) : undefined),
      [isThemed, theme, isDarkMode]
    );

    if (!isThemed) {
      return null;
    }

    const animKey = theme.animation;
    const isStaticFallback = prefersReducedMotion;
    const scaleFactor = compact ? 0.85 : 1;

    return (
      <div
        aria-hidden="true"
        style={feedStyle}
        className={cn(
          'pointer-events-none absolute inset-0 z-0 overflow-hidden select-none',
          isPaused && 'lc-theme-anim-paused',
          className
        )}
      >
        {animKey === 'floating_hearts' && (
          <div className="lc-theme-anim-layer absolute inset-0 overflow-hidden">
            {FLOATING_HEARTS_DATA.map((p, idx) => {
              const heartSize = Math.round(p.size * scaleFactor);
              const heartColor = isDarkMode ? '#FF7FA3' : '#FF5C8A';
              if (isStaticFallback) {
                return (
                  <svg
                    key={idx}
                    viewBox="0 0 24 24"
                    fill={heartColor}
                    style={{
                      position: 'absolute',
                      left: `${p.left}%`,
                      top: `${p.staticTop}%`,
                      width: `${heartSize}px`,
                      height: `${heartSize}px`,
                      opacity: p.opacity * 0.75,
                    }}
                  >
                    <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
                  </svg>
                );
              }
              return (
                <div
                  key={idx}
                  className="lc-theme-float-lane absolute inset-y-0"
                  style={
                    {
                      left: `${p.left}%`,
                      width: `${heartSize + 8}px`,
                      '--lc-p-opacity': String(p.opacity),
                      '--lc-dur': `${p.duration}s`,
                      '--lc-delay': `${p.delay}s`,
                    } as React.CSSProperties
                  }
                >
                  <div
                    className="lc-theme-sway-item"
                    style={
                      {
                        '--lc-p-drift': `${p.drift}px`,
                        '--lc-sway-dur': `${p.swayDuration}s`,
                        '--lc-delay': `${p.delay}s`,
                      } as React.CSSProperties
                    }
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill={heartColor}
                      style={{
                        width: `${heartSize}px`,
                        height: `${heartSize}px`,
                        display: 'block',
                      }}
                    >
                      <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
                    </svg>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {animKey === 'falling_snow' && (
          <div className="lc-theme-anim-layer absolute inset-0 overflow-hidden">
            {FALLING_SNOW_DATA.map((p, idx) => {
              const dotSize = Math.max(2.5, p.size * scaleFactor);
              if (isStaticFallback) {
                return (
                  <span
                    key={idx}
                    className="absolute rounded-full bg-white"
                    style={{
                      left: `${p.left}%`,
                      top: `${p.staticTop}%`,
                      width: `${dotSize}px`,
                      height: `${dotSize}px`,
                      opacity: p.opacity * 0.75,
                    }}
                  />
                );
              }
              return (
                <div
                  key={idx}
                  className="lc-theme-snow-lane absolute inset-y-0"
                  style={
                    {
                      left: `${p.left}%`,
                      width: `${dotSize + 6}px`,
                      '--lc-p-opacity': String(p.opacity),
                      '--lc-dur': `${p.duration}s`,
                      '--lc-delay': `${p.delay}s`,
                    } as React.CSSProperties
                  }
                >
                  <span
                    className="lc-theme-sway-item block rounded-full bg-white"
                    style={
                      {
                        width: `${dotSize}px`,
                        height: `${dotSize}px`,
                        '--lc-p-drift': `${p.drift}px`,
                        '--lc-sway-dur': `${p.swayDuration}s`,
                        '--lc-delay': `${p.delay}s`,
                      } as React.CSSProperties
                    }
                  />
                </div>
              );
            })}
          </div>
        )}

        {animKey === 'twinkling_stars' && (
          <div className="lc-theme-anim-layer absolute inset-0 overflow-hidden">
            {TWINKLING_STARS_DATA.map((p, idx) => {
              const starSize = p.size * scaleFactor;
              if (isStaticFallback) {
                return p.sparkle ? (
                  <svg
                    key={idx}
                    viewBox="0 0 16 16"
                    fill="#FDE68A"
                    style={{
                      position: 'absolute',
                      left: `${p.left}%`,
                      top: `${p.top}%`,
                      width: `${starSize}px`,
                      height: `${starSize}px`,
                      opacity: p.opacity * 0.65,
                    }}
                  >
                    <path d="M8 0L9.8 6.2L16 8L9.8 9.8L8 16L6.2 9.8L0 8L6.2 6.2L8 0Z" />
                  </svg>
                ) : (
                  <span
                    key={idx}
                    className="absolute rounded-full bg-slate-100"
                    style={{
                      left: `${p.left}%`,
                      top: `${p.top}%`,
                      width: `${starSize}px`,
                      height: `${starSize}px`,
                      opacity: p.opacity * 0.65,
                    }}
                  />
                );
              }
              return p.sparkle ? (
                <svg
                  key={idx}
                  viewBox="0 0 16 16"
                  fill="#FDE68A"
                  className="lc-theme-twinkle-star absolute"
                  style={
                    {
                      left: `${p.left}%`,
                      top: `${p.top}%`,
                      width: `${starSize}px`,
                      height: `${starSize}px`,
                      '--lc-p-opacity': String(p.opacity),
                      '--lc-dur': `${p.duration}s`,
                      '--lc-delay': `${p.delay}s`,
                    } as React.CSSProperties
                  }
                >
                  <path d="M8 0L9.8 6.2L16 8L9.8 9.8L8 16L6.2 9.8L0 8L6.2 6.2L8 0Z" />
                </svg>
              ) : (
                <span
                  key={idx}
                  className="lc-theme-twinkle-star absolute rounded-full bg-slate-100"
                  style={
                    {
                      left: `${p.left}%`,
                      top: `${p.top}%`,
                      width: `${starSize}px`,
                      height: `${starSize}px`,
                      '--lc-p-opacity': String(p.opacity),
                      '--lc-dur': `${p.duration}s`,
                      '--lc-delay': `${p.delay}s`,
                    } as React.CSSProperties
                  }
                />
              );
            })}
          </div>
        )}

        {animKey === 'rain' && (
          <div className="lc-theme-anim-layer absolute inset-0 overflow-hidden">
            {RAIN_DROPS_DATA.map((p, idx) => {
              const dropHeight = Math.round(p.height * scaleFactor);
              const dropColor = isDarkMode ? '#93C5FD' : '#4A7FB5';
              if (isStaticFallback) {
                return (
                  <span
                    key={idx}
                    className="absolute block rounded-full"
                    style={{
                      left: `${p.left}%`,
                      top: `${p.staticTop}%`,
                      width: '1.5px',
                      height: `${dropHeight}px`,
                      backgroundColor: dropColor,
                      opacity: p.opacity * 0.7,
                      transform: 'rotate(14deg)',
                    }}
                  />
                );
              }
              return (
                <div
                  key={idx}
                  className="lc-theme-rain-lane absolute inset-y-0"
                  style={
                    {
                      left: `${p.left}%`,
                      width: '4px',
                      '--lc-p-opacity': String(p.opacity),
                      '--lc-dur': `${p.duration}s`,
                      '--lc-delay': `${p.delay}s`,
                    } as React.CSSProperties
                  }
                >
                  <span
                    className="block rounded-full"
                    style={{
                      width: '1.5px',
                      height: `${dropHeight}px`,
                      backgroundColor: dropColor,
                      transform: 'rotate(14deg)',
                    }}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }
);

ChatThemeBackground.displayName = 'ChatThemeBackground';
