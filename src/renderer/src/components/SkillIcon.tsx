import { useEffect, useState } from 'react';
import type { CatalogSkill } from '@shared/contracts';
import { profColorVar } from '@renderer/lib/professions';
import { cx } from './ui';

interface SkillIconProps {
  skill: CatalogSkill | null | undefined;
  size?: number;
  className?: string;
}

/** Skill icon with lazy loading, no referrer, and a profession-coloured monogram fallback. */
export function SkillIcon({ skill, size = 40, className }: SkillIconProps) {
  const url = skill?.iconUrl ?? '';
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [url]);

  if (!skill) {
    return (
      <span className={cx('skill-icon skill-icon-empty', className)} style={{ width: size, height: size }} aria-hidden="true" />
    );
  }

  if (!url || failed) {
    const monogram = skill.name
      .replace(/[^A-Za-zÄÖÜäöü0-9 ]/g, '')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0])
      .join('')
      .toUpperCase();
    const color = profColorVar(skill.profession);
    return (
      <span
        className={cx('skill-icon skill-icon-fallback', className)}
        style={{
          width: size,
          height: size,
          background: `linear-gradient(145deg, ${color}, color-mix(in srgb, ${color} 45%, #10141c))`,
          fontSize: Math.max(11, Math.round(size * 0.34)),
        }}
        aria-hidden="true"
      >
        {monogram || '?'}
      </span>
    );
  }

  return (
    <img
      className={cx('skill-icon', className)}
      src={url}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      alt=""
      draggable={false}
      onError={() => setFailed(true)}
    />
  );
}
