import { useId } from 'react';

interface LogoMarkProps {
  size?: number;
  className?: string;
  /** Render the mark in a single flat tone (for tiny favicons/watermarks). */
  muted?: boolean;
}

/** Geometric "flame/rune" monogram in a rounded square — gold gradient on dark. */
export function LogoMark({ size = 32, className, muted = false }: LogoMarkProps) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const gradId = `lg-${id}`;
  const shineId = `ls-${id}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      className={className}
      aria-hidden="true"
      focusable="false"
      style={{ flex: 'none' }}
    >
      <defs>
        <linearGradient id={gradId} x1="4" y1="2" x2="28" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor={muted ? '#3a4354' : '#f7dda4'} />
          <stop offset="0.48" stopColor={muted ? '#2a3242' : '#e4b45e'} />
          <stop offset="1" stopColor={muted ? '#1f2634' : '#a8742a'} />
        </linearGradient>
        <radialGradient id={shineId} cx="0.25" cy="0.12" r="0.9">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.38" />
          <stop offset="0.55" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect x="1" y="1" width="30" height="30" rx="9" fill={`url(#${gradId})`} />
      <rect x="1" y="1" width="30" height="30" rx="9" fill={`url(#${shineId})`} />
      <rect x="1.5" y="1.5" width="29" height="29" rx="8.5" fill="none" stroke="rgba(255,255,255,.28)" strokeWidth="0.8" />
      {/* Diamond rune frame */}
      <path
        d="M16 5.4 L26.2 16 L16 26.6 L5.8 16 Z"
        fill="none"
        stroke={muted ? '#8b97ad' : '#221706'}
        strokeWidth="1.5"
        strokeLinejoin="round"
        opacity="0.82"
      />
      {/* Flame */}
      <path
        d="M16 8.6 C18.7 11.7 21.2 13.4 21.2 17.3 C21.2 20.4 18.9 22.9 16 22.9 C13.1 22.9 10.8 20.4 10.8 17.3 C10.8 15.2 12.1 13.7 13.6 12.4 C13.4 13.9 14 14.9 15 15.3 C14.3 12.7 15 10.3 16 8.6 Z"
        fill={muted ? '#a5b0c4' : '#221706'}
      />
      <path
        d="M16 14.6 C17.3 16.2 18.4 17.1 18.4 18.9 C18.4 20.4 17.3 21.5 16 21.5 C14.7 21.5 13.6 20.4 13.6 18.9 C13.6 17.6 14.4 16.8 15.2 16.1 C15.3 16.8 15.6 17.2 16.1 17.4 C15.8 16.4 15.8 15.4 16 14.6 Z"
        fill={muted ? '#3a4354' : '#f3cf8a'}
      />
    </svg>
  );
}

interface LogoProps {
  collapsed?: boolean;
}

/** Sidebar brand block: mark + REFORGED wordmark + tagline. */
export function Logo({ collapsed = false }: LogoProps) {
  return (
    <div className={`brand ${collapsed ? 'brand-collapsed' : ''}`}>
      <LogoMark size={34} className="brand-mark" />
      {!collapsed && (
        <div className="brand-text">
          <div className="brand-name">REFORGED</div>
          <div className="brand-tag">Guild Wars Companion</div>
        </div>
      )}
    </div>
  );
}
