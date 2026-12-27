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
        <path
          d="M 12.00 1.88 L 12.50 1.73 L 13.04 1.39 L 13.62 1.08 L 14.19 1.02 L 14.68 1.29 L 15.09 1.80 L 15.46 2.32 L 15.87 2.65 L 16.39 2.71 L 17.03 2.60 L 17.68 2.53 L 18.22 2.69 L 18.58 3.13 L 18.76 3.76 L 18.90 4.38 L 19.16 4.84 L 19.62 5.10 L 20.24 5.24 L 20.87 5.42 L 21.31 5.78 L 21.47 6.32 L 21.40 6.97 L 21.29 7.61 L 21.35 8.13 L 21.68 8.54 L 22.20 8.91 L 22.71 9.32 L 22.98 9.81 L 22.92 10.38 L 22.61 10.96 L 22.27 11.50 L 22.12 12.00 L 22.27 12.50 L 22.61 13.04 L 22.92 13.62 L 22.98 14.19 L 22.71 14.68 L 22.20 15.09 L 21.68 15.46 L 21.35 15.87 L 21.29 16.39 L 21.40 17.03 L 21.47 17.68 L 21.31 18.22 L 20.87 18.58 L 20.24 18.76 L 19.62 18.90 L 19.16 19.16 L 18.90 19.62 L 18.76 20.24 L 18.58 20.87 L 18.22 21.31 L 17.68 21.47 L 17.03 21.40 L 16.39 21.29 L 15.87 21.35 L 15.46 21.68 L 15.09 22.20 L 14.68 22.71 L 14.19 22.98 L 13.62 22.92 L 13.04 22.61 L 12.50 22.27 L 12.00 22.12 L 11.50 22.27 L 10.96 22.61 L 10.38 22.92 L 9.81 22.98 L 9.32 22.71 L 8.91 22.20 L 8.54 21.68 L 8.13 21.35 L 7.61 21.29 L 6.97 21.40 L 6.32 21.47 L 5.78 21.31 L 5.42 20.87 L 5.24 20.24 L 5.10 19.62 L 4.84 19.16 L 4.38 18.90 L 3.76 18.76 L 3.13 18.58 L 2.69 18.22 L 2.53 17.68 L 2.60 17.03 L 2.71 16.39 L 2.65 15.87 L 2.32 15.46 L 1.80 15.09 L 1.29 14.68 L 1.02 14.19 L 1.08 13.62 L 1.39 13.04 L 1.73 12.50 L 1.88 12.00 L 1.73 11.50 L 1.39 10.96 L 1.08 10.38 L 1.02 9.81 L 1.29 9.32 L 1.80 8.91 L 2.32 8.54 L 2.65 8.13 L 2.71 7.61 L 2.60 6.97 L 2.53 6.32 L 2.69 5.78 L 3.13 5.42 L 3.76 5.24 L 4.38 5.10 L 4.84 4.84 L 5.10 4.38 L 5.24 3.76 L 5.42 3.13 L 5.78 2.69 L 6.32 2.53 L 6.97 2.60 L 7.61 2.71 L 8.13 2.65 L 8.54 2.32 L 8.91 1.80 L 9.32 1.29 L 9.81 1.02 L 10.38 1.08 L 10.96 1.39 L 11.50 1.73 Z"
          fill="#0671FE"
        />
        <path
          d="M 7.85 12.25 L 10.75 15.05 L 16.45 9.45"
          stroke="#FFFFFF"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
};
