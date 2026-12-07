import React, { useId, useState } from 'react';
import { cn } from '@/src/lib/utils';
import { SocialHandleIconType } from '@/src/types';

interface SocialHandleLogoProps {
  iconType?: SocialHandleIconType | string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export const SocialHandleLogo: React.FC<SocialHandleLogoProps> = ({
  iconType = 'website',
  size = 'md',
  className,
}) => {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [liveConnectImgFailed, setLiveConnectImgFailed] = useState(false);

  const boxSize =
    size === 'sm' ? 'w-9 h-9 rounded-xl' : size === 'lg' ? 'w-12 h-12 rounded-2xl' : 'w-10 h-10 rounded-xl';
  const svgSize = size === 'sm' ? 'w-5 h-5' : size === 'lg' ? 'w-7 h-7' : 'w-6 h-6';

  if (iconType === 'instagram_custom') {
    const gradBgId = `lc_ig_bg_${uid}`;
    const gradRingId = `lc_ig_ring_${uid}`;
    return (
      <div
        className={cn(
          boxSize,
          'relative shrink-0 flex items-center justify-center overflow-hidden shadow-sm',
          className
        )}
        style={{
          background: 'linear-gradient(135deg, #FF7A45 0%, #F43F5E 48%, #8B5CF6 100%)',
        }}
        aria-hidden="true"
      >
        {/* Custom original prism-lens artwork (non-trademark) */}
        <svg viewBox="0 0 36 36" fill="none" className={svgSize}>
          <defs>
            <linearGradient id={gradBgId} x1="4" y1="4" x2="32" y2="32" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.96" />
              <stop offset="100%" stopColor="#FDE68A" stopOpacity="0.9" />
            </linearGradient>
            <linearGradient id={gradRingId} x1="8" y1="8" x2="28" y2="28" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFFFFF" />
              <stop offset="100%" stopColor="#FCE7F3" />
            </linearGradient>
          </defs>
          {/* Octagonal chamfered prism outer frame */}
          <path
            d="M11.5 5.5H24.5L30.5 11.5V24.5L24.5 30.5H11.5L5.5 24.5V11.5L11.5 5.5Z"
            stroke={`url(#${gradBgId})`}
            strokeWidth="2.3"
            strokeLinejoin="round"
          />
          {/* Inner aperture hexagon / lens ring */}
          <circle
            cx="18"
            cy="18"
            r="6.2"
            stroke={`url(#${gradRingId})`}
            strokeWidth="2.3"
          />
          {/* Stylized shutter sparkle in center */}
          <path
            d="M18 14.3L19.1 16.9L21.7 18L19.1 19.1L18 21.7L16.9 19.1L14.3 18L16.9 16.9L18 14.3Z"
            fill="#FFFFFF"
          />
          {/* Corner diamond viewfinder spark */}
          <path
            d="M25.2 9.4L26 10.8L27.4 11.6L26 12.4L25.2 13.8L24.4 12.4L23 11.6L24.4 10.8L25.2 9.4Z"
            fill="#FEF08A"
          />
        </svg>
      </div>
    );
  }

  if (iconType === 'liveconnect') {
    return (
      <div
        className={cn(
          boxSize,
          'relative shrink-0 overflow-hidden bg-[#060A18] border border-sky-500/35 flex items-center justify-center shadow-sm',
          className
        )}
        aria-hidden="true"
      >
        {!liveConnectImgFailed ? (
          <img
            src="/assets/aistudio/Neon_LiveConnect_App_Icon_b1b5dd76.png"
            alt="LiveConnect"
            referrerPolicy="no-referrer"
            onError={() => setLiveConnectImgFailed(true)}
            className="w-full h-full object-cover"
          />
        ) : (
          <svg viewBox="0 0 36 36" fill="none" className={svgSize}>
            <path
              d="M9 18C9 13.0294 13.0294 9 18 9C22.9706 9 27 13.0294 27 18C27 22.9706 22.9706 27 18 27H10.5L9 28.5V18Z"
              stroke="#38BDF8"
              strokeWidth="2.4"
              strokeLinejoin="round"
            />
            <circle cx="14.5" cy="18" r="1.6" fill="#E879F9" />
            <circle cx="18.5" cy="18" r="1.6" fill="#38BDF8" />
            <circle cx="22.5" cy="18" r="1.6" fill="#22D3EE" />
          </svg>
        )}
      </div>
    );
  }

  if (iconType === 'youtube') {
    return (
      <div
        className={cn(
          boxSize,
          'shrink-0 flex items-center justify-center bg-rose-600 text-white shadow-sm',
          className
        )}
        aria-hidden="true"
      >
        <svg viewBox="0 0 36 36" fill="none" className={svgSize}>
          <rect x="5" y="9" width="26" height="18" rx="5.5" stroke="#FFFFFF" strokeWidth="2.2" />
          <path d="M15.5 14L22.5 18L15.5 22V14Z" fill="#FFFFFF" />
        </svg>
      </div>
    );
  }

  if (iconType === 'twitter') {
    return (
      <div
        className={cn(
          boxSize,
          'shrink-0 flex items-center justify-center bg-neutral-900 dark:bg-neutral-800 text-white border border-neutral-700 shadow-sm',
          className
        )}
        aria-hidden="true"
      >
        <svg viewBox="0 0 36 36" fill="none" className={svgSize}>
          <path
            d="M9.5 9L16.6 18.8L9.2 27H12.2L18 20.6L22.6 27H27L19.5 16.6L26.3 9H23.3L18.1 14.8L13.9 9H9.5Z"
            fill="#FFFFFF"
          />
        </svg>
      </div>
    );
  }

  if (iconType === 'telegram') {
    return (
      <div
        className={cn(
          boxSize,
          'shrink-0 flex items-center justify-center bg-sky-500 text-white shadow-sm',
          className
        )}
        aria-hidden="true"
      >
        <svg viewBox="0 0 36 36" fill="none" className={svgSize}>
          <path
            d="M28.5 8.5L7.5 16.8L14.2 19.3L24.5 12.6L16.6 20.5L23.8 25.8L28.5 8.5Z"
            stroke="#FFFFFF"
            strokeWidth="2.1"
            strokeLinejoin="round"
          />
        </svg>
      </div>
    );
  }

  return (
    <div
      className={cn(
        boxSize,
        'shrink-0 flex items-center justify-center bg-blue-600 text-white shadow-sm',
        className
      )}
      aria-hidden="true"
    >
      <svg viewBox="0 0 36 36" fill="none" className={svgSize}>
        <circle cx="18" cy="18" r="10.5" stroke="#FFFFFF" strokeWidth="2.1" />
        <ellipse cx="18" cy="18" rx="4.5" ry="10.5" stroke="#FFFFFF" strokeWidth="1.9" />
        <path d="M8.5 14.5H27.5M8.5 21.5H27.5" stroke="#FFFFFF" strokeWidth="1.8" />
      </svg>
    </div>
  );
};
