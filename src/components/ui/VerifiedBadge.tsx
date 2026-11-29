import React from 'react';
import { cn } from '@/src/lib/utils';

interface VerifiedBadgeProps {
  className?: string;
  size?: 'xs' | 'sm' | 'md';
}

export const VerifiedBadge: React.FC<VerifiedBadgeProps> = ({
  className,
  size = 'sm',
}) => {
  const sizeClass =
    size === 'xs'
      ? 'w-3.5 h-3.5'
      : size === 'md'
        ? 'w-[18px] h-[18px]'
        : 'w-4 h-4';

  return (
    <span
      title="Verified account"
      aria-label="Verified account"
      className={cn(
        'inline-flex items-center justify-center shrink-0 align-middle',
        className
      )}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={sizeClass}
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="10.5" fill="#0095F6" />
        <path
          d="M8.5 12.4L10.8 14.7L15.7 9.6"
          stroke="#FFFFFF"
          strokeWidth="2.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
};
