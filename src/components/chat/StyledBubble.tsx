import React from 'react';
import {
  getBubbleStyle,
  partCss,
  partDataUri,
  stripCss,
} from '@/src/lib/chatBubbles';

export interface StyledBubbleProps {
  styleId?: string | null;
  children?: React.ReactNode;
  variant?: 'message' | 'tile';
  tileWidth?: number;
  tileHeight?: number;
  className?: string;
  bodyClassName?: string;
  style?: React.CSSProperties;
}

/**
 * Returns true if the bubble's fixed textColor is dark ink (e.g. pastel/light bubbles),
 * false if the textColor is white/light (e.g. dark bubbles).
 */
export function isBubbleTextDark(textColor?: string | null): boolean {
  if (!textColor || typeof textColor !== 'string') return false;
  const hex = textColor.trim().replace('#', '');
  if (hex.length !== 6 && hex.length !== 3) return false;
  const full =
    hex.length === 3
      ? hex
          .split('')
          .map((c) => c + c)
          .join('')
      : hex;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return false;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance < 0.5;
}

const StyledBubbleComponent: React.FC<StyledBubbleProps> = ({
  styleId,
  children,
  variant = 'message',
  tileWidth = 68,
  tileHeight = 28,
  className,
  bodyClassName,
  style: outerStyle,
}) => {
  const bubble = getBubbleStyle(styleId);
  const behindParts = bubble.parts.filter((p) => p.layer === 'behind');
  const frontParts = bubble.parts.filter((p) => p.layer === 'front');

  const isTile = variant === 'tile';

  return (
    <div
      className={className}
      style={{
        marginTop: `${bubble.overhang.top}px`,
        marginRight: `${bubble.overhang.right}px`,
        marginBottom: `${bubble.overhang.bottom}px`,
        marginLeft: `${bubble.overhang.left}px`,
        maxWidth: isTile
          ? undefined
          : `calc(100% - ${bubble.overhang.left + bubble.overhang.right}px)`,
        ...outerStyle,
      }}
    >
      <div
        className={isTile ? 'relative shrink-0' : 'relative max-w-full'}
        style={
          isTile
            ? { width: `${tileWidth}px`, height: `${tileHeight}px` }
            : undefined
        }
      >
        {/* (a) Parts rendered under the body */}
        {behindParts.map((part, idx) => (
          <img
            key={`behind-${bubble.id}-${idx}`}
            src={partDataUri(part)}
            alt=""
            aria-hidden="true"
            draggable={false}
            style={partCss(part)}
          />
        ))}

        {/* (b) Bubble body (relative positioning keeps painting order: behind -> body -> strip -> front) */}
        <div
          className={bodyClassName}
          style={{
            position: 'relative',
            boxSizing: 'border-box',
            background: bubble.body.fill,
            border: bubble.body.stroke
              ? `${bubble.body.strokeWidth}px solid ${bubble.body.stroke}`
              : 'none',
            borderRadius: `${bubble.body.radius}px`,
            color: bubble.textColor,
            paddingTop: isTile ? '0px' : `${10 + bubble.pad.top}px`,
            paddingRight: isTile ? '0px' : `${16 + bubble.pad.right}px`,
            paddingBottom: isTile ? '0px' : `${10 + bubble.pad.bottom}px`,
            paddingLeft: isTile ? '0px' : `${16 + bubble.pad.left}px`,
            width: isTile ? '100%' : undefined,
            height: isTile ? '100%' : undefined,
            overflowWrap: 'anywhere',
            wordBreak: 'break-word',
            boxShadow: '0 1px 2px rgba(0, 0, 0, 0.08)',
          }}
        >
          {children}
        </div>

        {/* (c) Optional decorative bottom strip */}
        {bubble.strip && (
          <div aria-hidden="true" style={stripCss(bubble.strip)} />
        )}

        {/* (d) Parts rendered in front of body & strip */}
        {frontParts.map((part, idx) => (
          <img
            key={`front-${bubble.id}-${idx}`}
            src={partDataUri(part)}
            alt=""
            aria-hidden="true"
            draggable={false}
            style={partCss(part)}
          />
        ))}
      </div>
    </div>
  );
};

export const StyledBubble = React.memo(StyledBubbleComponent);
StyledBubble.displayName = 'StyledBubble';
