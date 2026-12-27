import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { cn } from '@/src/lib/utils';

interface PullToRefreshProps {
  onRefresh?: () => Promise<void> | void;
  disabled?: boolean;
  className?: string;
  children: React.ReactNode;
}

const PULL_THRESHOLD = 64;
const MAX_PULL_OFFSET = 96;
const ACTIVATE_DELTA = 10;
const MIN_SPINNER_MS = 550;
const REFRESH_COOLDOWN_MS = 400;

function dampPull(rawDelta: number): number {
  if (rawDelta <= 0) return 0;
  // Smooth rubber-band resistance similar to native Android/iOS pull-to-refresh
  return Math.min(MAX_PULL_OFFSET, Math.pow(rawDelta, 0.86) * 1.15);
}

function triggerHapticTick() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(10);
    }
  } catch {
    // ignore unsupported vibration API
  }
}

export const PullToRefresh: React.FC<PullToRefreshProps> = ({
  onRefresh,
  disabled = false,
  className,
  children,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  const [pullOffset, setPullOffset] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isArmed, setIsArmed] = useState(false);

  const refreshingRef = useRef(false);
  const lastRefreshEndRef = useRef(0);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let startX = 0;
    let startY = 0;
    let activePull = false;
    let cancelled = false;
    let armed = false;
    let currentOffset = 0;
    let tracking = false;

    const resetVisuals = () => {
      activePull = false;
      tracking = false;
      cancelled = false;
      armed = false;
      currentOffset = 0;
      setIsDragging(false);
      setIsArmed(false);
      setPullOffset(0);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (disabledRef.current || !onRefreshRef.current || refreshingRef.current) {
        tracking = false;
        return;
      }
      if (e.touches.length !== 1) {
        tracking = false;
        return;
      }
      // Only start tracking when scrolled to the very top
      if (el.scrollTop > 1) {
        tracking = false;
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.closest('[data-no-pull-refresh="true"]') ||
          target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        tracking = false;
        return;
      }

      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      activePull = false;
      cancelled = false;
      armed = false;
      currentOffset = 0;
      tracking = true;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!tracking || cancelled || refreshingRef.current || disabledRef.current) return;
      if (e.touches.length !== 1) {
        resetVisuals();
        return;
      }

      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;

      if (!activePull) {
        // User scrolled up or left top -> abort cleanly
        if (dy < -4 || el.scrollTop > 1) {
          cancelled = true;
          return;
        }
        // Horizontal swipe -> abort so horizontal gestures aren't blocked
        if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.1) {
          cancelled = true;
          return;
        }
        // Wait past deadzone so taps & long-presses stay undisturbed
        if (dy < ACTIVATE_DELTA || Math.abs(dy) <= Math.abs(dx) * 1.25) {
          return;
        }
        activePull = true;
        setIsDragging(true);
      }

      if (dy <= 0) {
        currentOffset = 0;
        if (armed) {
          armed = false;
          setIsArmed(false);
        }
        setPullOffset(0);
        return;
      }

      // Prevent native overscroll / WebView pull-to-reload while dragging down
      if (e.cancelable) {
        e.preventDefault();
      }

      const damped = dampPull(dy - ACTIVATE_DELTA * 0.5);
      currentOffset = damped;
      setPullOffset(damped);

      const nextArmed = damped >= PULL_THRESHOLD;
      if (nextArmed !== armed) {
        armed = nextArmed;
        setIsArmed(nextArmed);
        if (nextArmed) triggerHapticTick();
      }
    };

    const onTouchEnd = () => {
      if (!tracking) return;
      const shouldRefresh =
        activePull &&
        currentOffset >= PULL_THRESHOLD &&
        !refreshingRef.current &&
        Boolean(onRefreshRef.current) &&
        Date.now() - lastRefreshEndRef.current >= REFRESH_COOLDOWN_MS;

      if (!shouldRefresh) {
        resetVisuals();
        return;
      }

      activePull = false;
      tracking = false;
      cancelled = false;
      armed = false;
      refreshingRef.current = true;
      setIsDragging(false);
      setIsArmed(true);
      setIsRefreshing(true);
      setPullOffset(52);

      const startedAt = Date.now();
      const finish = () => {
        const elapsed = Date.now() - startedAt;
        const waitMore = Math.max(0, MIN_SPINNER_MS - elapsed);
        window.setTimeout(() => {
          refreshingRef.current = false;
          lastRefreshEndRef.current = Date.now();
          setIsRefreshing(false);
          setIsArmed(false);
          setPullOffset(0);
        }, waitMore);
      };

      try {
        const res = onRefreshRef.current?.();
        Promise.resolve(res).catch(() => {}).finally(finish);
      } catch {
        finish();
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, []);

  const showIndicator = pullOffset > 2 || isRefreshing;
  const progress = Math.min(1, pullOffset / PULL_THRESHOLD);
  const indicatorTop = Math.max(-40, pullOffset - 40);
  const iconRotate = isRefreshing ? 0 : Math.round(progress * 270);

  return (
    <div
      ref={containerRef}
      className={cn('relative overscroll-y-contain touch-pan-y', className)}
    >
      {/* Floating Pull-to-Refresh Spinner */}
      <div
        aria-hidden={!isRefreshing}
        className={cn(
          'pointer-events-none absolute left-1/2 z-30 flex items-center justify-center w-9 h-9 rounded-full bg-white dark:bg-neutral-800 border shadow-lg',
          isArmed || isRefreshing
            ? 'border-blue-500/70 text-blue-600 dark:text-blue-400'
            : 'border-neutral-200/90 dark:border-neutral-700/80 text-neutral-500 dark:text-neutral-300',
          !isDragging && 'transition-all duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]'
        )}
        style={{
          top: `${indicatorTop}px`,
          opacity: showIndicator ? (isRefreshing ? 1 : Math.min(1, progress * 1.35)) : 0,
          transform: `translateX(-50%) scale(${isRefreshing ? 1 : 0.72 + progress * 0.28})`,
        }}
      >
        <RefreshCw
          className={cn('w-4 h-4', isRefreshing && 'animate-spin')}
          style={!isRefreshing ? { transform: `rotate(${iconRotate}deg)` } : undefined}
        />
      </div>

      {/* Content shifted down cleanly during pull (zero transform at rest) */}
      <div
        className={cn(
          'w-full min-h-full',
          !isDragging && 'transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]'
        )}
        style={
          pullOffset > 0
            ? { transform: `translate3d(0, ${pullOffset}px, 0)` }
            : undefined
        }
      >
        {children}
      </div>
    </div>
  );
};
