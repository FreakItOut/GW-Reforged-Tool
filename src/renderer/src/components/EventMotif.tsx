import type { ReactElement } from 'react';

export type MotifKind =
  | 'snowflake'
  | 'lantern'
  | 'clover'
  | 'sparkle'
  | 'egg'
  | 'flame'
  | 'compass'
  | 'skull'
  | 'ribbon'
  | 'pumpkin'
  | 'leaf'
  | 'star';

export function motifKindForEvent(id: string): MotifKind {
  switch (id) {
    case 'wintersday-january':
    case 'wintersday-july':
    case 'wintersday-december':
      return 'snowflake';
    case 'canthan-new-year':
    case 'dragon-festival':
      return 'lantern';
    case 'lucky-treats-week':
      return 'clover';
    case 'april-fools':
      return 'sparkle';
    case 'sweet-treats-week':
      return 'egg';
    case 'anniversary':
      return 'flame';
    case 'wayfarers-reverie':
      return 'compass';
    case 'pirate-week':
      return 'skull';
    case 'breast-cancer-awareness':
      return 'ribbon';
    case 'halloween':
      return 'pumpkin';
    case 'special-treats-week':
      return 'leaf';
    default:
      return 'star';
  }
}

const STROKE = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 3,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

function snowflake(): ReactElement {
  return (
    <g {...STROKE}>
      {[0, 60, 120, 180, 240, 300].map((angle) => (
        <g key={angle} transform={`rotate(${angle} 60 60)`}>
          <line x1="60" y1="60" x2="60" y2="12" />
          <path d="M60 26 L50 16 M60 26 L70 16 M60 42 L48 30 M60 42 L72 30" strokeWidth={2.6} />
        </g>
      ))}
      <circle cx="60" cy="60" r="5.5" fill="currentColor" stroke="none" />
    </g>
  );
}

function lantern(): ReactElement {
  return (
    <g {...STROKE}>
      <line x1="60" y1="10" x2="60" y2="24" />
      <circle cx="60" cy="9" r="3.2" />
      <rect x="40" y="34" width="40" height="48" rx="12" />
      <path d="M40 46 H80 M40 70 H80 M52 34 C48 50 48 66 52 82 M68 34 C72 50 72 66 68 82" strokeWidth={2.2} />
      <path d="M60 24 C55 24 53 28 53 31 H67 C67 28 65 24 60 24 Z" fill="currentColor" stroke="none" />
      <line x1="60" y1="82" x2="60" y2="94" />
      <path d="M55 104 C58 98 62 98 65 104" />
      <path d="M60 52 C63 56 66 58 66 63 C66 67 63.3 70 60 70 C56.7 70 54 67 54 63 C54 59 57 57 60 52 Z" fill="currentColor" stroke="none" opacity="0.85" />
    </g>
  );
}

function clover(): ReactElement {
  return (
    <g {...STROKE}>
      <circle cx="60" cy="38" r="15" />
      <circle cx="41" cy="60" r="15" />
      <circle cx="79" cy="60" r="15" />
      <path d="M60 62 C60 80 62 92 74 102" />
      <path d="M60 62 C59 76 55 86 46 92" strokeWidth={2.4} opacity="0.8" />
      <path d="M66 73 C74 68 82 71 86 78 C78 82 70 80 66 73 Z" fill="currentColor" stroke="none" opacity="0.7" />
    </g>
  );
}

function sparkle(): ReactElement {
  const star = 'M60 12 C63 36 72 46 96 50 C72 54 63 64 60 88 C57 64 48 54 24 50 C48 46 57 36 60 12 Z';
  return (
    <g>
      <path d={star} fill="currentColor" />
      <path d="M92 78 C93.4 89 97 93 106 94 C97 95 93.4 99 92 110 C90.6 99 87 95 78 94 C87 93 90.6 89 92 78 Z" fill="currentColor" opacity="0.75" />
      <path d="M26 80 C27 87 29 89.6 36 91 C29 92.4 27 95 26 102 C25 95 23 92.4 16 91 C23 89.6 25 87 26 80 Z" fill="currentColor" opacity="0.6" />
    </g>
  );
}

function egg(): ReactElement {
  return (
    <g {...STROKE}>
      <path d="M60 16 C76 16 88 42 88 64 C88 84 76 100 60 100 C44 100 32 84 32 64 C32 42 44 16 60 16 Z" />
      <path d="M37 62 L46 54 L54 62 L62 54 L70 62 L78 54 L85 61" strokeWidth={2.4} />
      <path d="M37 82 L46 74 L54 82 L62 74 L70 82 L78 74 L84 80" strokeWidth={2.4} opacity="0.75" />
      <circle cx="52" cy="40" r="3" fill="currentColor" stroke="none" />
      <circle cx="68" cy="38" r="2.2" fill="currentColor" stroke="none" opacity="0.7" />
    </g>
  );
}

function flame(): ReactElement {
  return (
    <g>
      <path
        d="M60 12 C68 26 86 36 86 60 C86 80 74 102 60 108 C46 102 34 80 34 60 C34 46 42 36 50 28 C50 38 54 44 60 46 C58 34 58 24 60 12 Z"
        fill="currentColor"
      />
      <path
        d="M60 52 C66 60 72 66 72 76 C72 88 67 96 60 100 C53 96 48 88 48 76 C48 68 54 62 60 52 Z"
        fill="var(--motif-cut, rgba(0,0,0,.35))"
      />
    </g>
  );
}

function compass(): ReactElement {
  const points = Array.from({ length: 8 }, (_, i) => {
    const outer = i % 2 === 0 ? 48 : 22;
    const angle = (i * Math.PI) / 4 - Math.PI / 2;
    return `${(60 + Math.cos(angle) * outer).toFixed(1)},${(60 + Math.sin(angle) * outer).toFixed(1)}`;
  }).join(' ');
  return (
    <g {...STROKE}>
      <circle cx="60" cy="60" r="46" />
      <polygon points={points} fill="currentColor" stroke="none" opacity="0.9" />
      <circle cx="60" cy="60" r="5" fill="var(--motif-cut, rgba(0,0,0,.35))" stroke="none" />
    </g>
  );
}

function skull(): ReactElement {
  return (
    <g {...STROKE}>
      <path d="M36 52 C36 32 46 20 60 20 C74 20 84 32 84 52 C84 64 78 70 73 74 L73 88 C73 96 67 102 60 102 C53 102 47 96 47 88 L47 74 C42 70 36 64 36 52 Z" />
      <circle cx="49" cy="54" r="7" fill="currentColor" stroke="none" />
      <circle cx="71" cy="54" r="7" fill="currentColor" stroke="none" />
      <path d="M60 64 L55 74 H65 Z" fill="currentColor" stroke="none" />
      <path d="M53 88 V98 M60 88 V100 M67 88 V98" strokeWidth={2.4} />
      <path d="M20 100 L100 20" strokeWidth={4.5} />
      <path d="M20 100 L100 20" stroke="var(--motif-cut, rgba(0,0,0,.35))" strokeWidth={1.4} />
    </g>
  );
}

function ribbon(): ReactElement {
  return (
    <g fill="currentColor">
      <path d="M52 14 C38 18 32 36 42 52 L72 98 L86 104 L82 88 L58 46 C52 36 56 24 68 22 Z" />
      <path d="M68 14 C82 18 88 36 78 52 L48 98 L34 104 L38 88 L62 46 C68 36 64 24 52 22 Z" opacity="0.82" />
    </g>
  );
}

function pumpkin(): ReactElement {
  return (
    <g {...STROKE}>
      <ellipse cx="60" cy="66" rx="42" ry="33" />
      <ellipse cx="60" cy="66" rx="24" ry="33" strokeWidth={2.4} />
      <ellipse cx="60" cy="66" rx="9" ry="33" strokeWidth={2.2} opacity="0.8" />
      <path d="M56 34 C56 24 60 16 68 12 L71 19 C65 22 63 27 64 34" fill="currentColor" stroke="none" />
      <path d="M44 58 L54 66 L44 68 Z M76 58 L66 66 L76 68 Z" fill="currentColor" stroke="none" />
      <path d="M48 82 L54 78 L60 82 L66 78 L72 82" strokeWidth={2.6} />
    </g>
  );
}

function leaf(): ReactElement {
  return (
    <g {...STROKE}>
      <path d="M60 12 C84 22 96 46 90 74 C84 94 64 104 44 100 C28 80 28 48 46 28 C50 23 55 16 60 12 Z" />
      <path d="M60 24 C56 48 52 70 46 94" strokeWidth={2.6} />
      <path d="M57 44 L76 38 M55 60 L82 54 M52 76 L74 72 M56 52 L42 44 M53 68 L38 62" strokeWidth={2.2} opacity="0.8" />
    </g>
  );
}

function star(): ReactElement {
  const pts = Array.from({ length: 10 }, (_, i) => {
    const r = i % 2 === 0 ? 48 : 21;
    const angle = (i * Math.PI) / 5 - Math.PI / 2;
    return `${(60 + Math.cos(angle) * r).toFixed(1)},${(60 + Math.sin(angle) * r).toFixed(1)}`;
  }).join(' ');
  return (
    <g>
      <polygon points={pts} fill="currentColor" />
      <polygon points={pts} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" opacity="0.6" />
    </g>
  );
}

const RENDERERS: Record<MotifKind, () => ReactElement> = {
  snowflake,
  lantern,
  clover,
  sparkle,
  egg,
  flame,
  compass,
  skull,
  ribbon,
  pumpkin,
  leaf,
  star,
};

interface EventMotifProps {
  id: string;
  size?: number;
  className?: string;
}

/** Stylised seasonal motif (original shapes, no copyrighted artwork). */
export function EventMotif({ id, size = 96, className }: EventMotifProps) {
  const kind = motifKindForEvent(id);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      {RENDERERS[kind]()}
    </svg>
  );
}
