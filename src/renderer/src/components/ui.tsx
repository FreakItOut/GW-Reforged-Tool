import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { Check, ChevronDown, Copy, Loader2, Minus, Plus } from 'lucide-react';

export function cx(...parts: Array<string | false | null | undefined | 0 | 0n | boolean>): string {
  return parts.filter((p): p is string => typeof p === 'string' && p.length > 0).join(' ');
}

/* ───────────────────────────── Button ───────────────────────────── */

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline' | 'danger-outline' | 'soft' | 'event-ghost';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: ReactNode;
  iconRight?: ReactNode;
  block?: boolean;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  icon,
  iconRight,
  block,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cx('btn', `btn-${variant}`, `btn-${size}`, block && 'btn-block', loading && 'is-loading', className)}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <Loader2 className="spin btn-icon" size={16} aria-hidden="true" /> : icon ? <span className="btn-icon">{icon}</span> : null}
      {children !== undefined && children !== null && <span className="btn-label">{children}</span>}
      {iconRight && !loading ? <span className="btn-icon btn-icon-right">{iconRight}</span> : null}
    </button>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  variant?: 'ghost' | 'secondary' | 'danger' | 'outline';
  size?: 'sm' | 'md' | 'lg';
  active?: boolean;
  tone?: 'default' | 'accent' | 'success' | 'danger';
}

export function IconButton({ label, variant = 'ghost', size = 'md', active, tone = 'default', className, children, type = 'button', ...rest }: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={cx('icon-btn', `icon-btn-${variant}`, `icon-btn-${size}`, `tone-${tone}`, active && 'is-active', className)}
      {...rest}
    >
      {children}
    </button>
  );
}

/* ───────────────────────────── Card ───────────────────────────── */

export interface CardProps {
  children?: ReactNode;
  className?: string;
  interactive?: boolean;
  onClick?: () => void;
  as?: 'div' | 'section' | 'article' | 'button';
  style?: CSSProperties;
  padded?: boolean;
  'aria-label'?: string;
  id?: string;
}

export function Card({ children, className, interactive, onClick, as = 'div', style, padded = true, id, 'aria-label': ariaLabel }: CardProps) {
  const cls = cx('card', padded && 'card-padded', interactive && 'card-interactive', as === 'button' && 'card-button', className);
  if (as === 'button') {
    return (
      <button type="button" id={id} className={cls} onClick={onClick} style={style} aria-label={ariaLabel}>
        {children}
      </button>
    );
  }
  const Tag = as;
  return (
    <Tag id={id} className={cls} style={style} onClick={onClick} aria-label={ariaLabel}>
      {children}
    </Tag>
  );
}

export interface SectionHeaderProps {
  title: ReactNode;
  eyebrow?: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  className?: string;
  titleId?: string;
}

export function SectionHeader({ title, eyebrow, subtitle, icon, actions, className, titleId }: SectionHeaderProps) {
  return (
    <div className={cx('section-header', className)}>
      <div className="section-header-main">
        {icon && <span className="section-icon">{icon}</span>}
        <div className="section-header-text">
          {eyebrow && <div className="eyebrow">{eyebrow}</div>}
          <h2 className="section-title" id={titleId}>
            {title}
          </h2>
          {subtitle && <div className="section-sub">{subtitle}</div>}
        </div>
      </div>
      {actions && <div className="section-actions">{actions}</div>}
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  subtitle,
  actions,
}: {
  eyebrow: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div className="page-header-text">
        <div className="eyebrow page-eyebrow">{eyebrow}</div>
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-sub">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

/* ───────────────────────────── Badge ───────────────────────────── */

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'violet';

export function Badge({
  tone = 'neutral',
  children,
  dot,
  icon,
  className,
  mono,
  title,
  testId,
  dataStatus,
}: {
  tone?: BadgeTone;
  children?: ReactNode;
  dot?: boolean;
  icon?: ReactNode;
  className?: string;
  mono?: boolean;
  title?: string;
  /** Optional stable E2E hook rendered as `data-testid` on the badge. */
  testId?: string;
  /** Optional status value rendered as `data-status` (e.g. verification badges). */
  dataStatus?: string;
}) {
  return (
    <span className={cx('badge', `badge-${tone}`, mono && 'mono', className)} title={title} data-testid={testId} data-status={dataStatus}>
      {dot && <span className="badge-dot" aria-hidden="true" />}
      {icon && <span className="badge-icon">{icon}</span>}
      {children}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

/* ───────────────────────────── Form controls ───────────────────────────── */

export interface ToggleProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  hideLabel?: boolean;
  id?: string;
  /** Optional stable E2E hook rendered as `data-testid` on the switch button. */
  testId?: string;
}

export function Toggle({ checked, onChange, label, disabled, size = 'md', hideLabel, id, testId }: ToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      id={id}
      data-testid={testId}
      aria-checked={checked}
      aria-label={hideLabel ? label : undefined}
      title={label}
      disabled={disabled}
      className={cx('toggle', `toggle-${size}`, checked && 'is-on')}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
    >
      <span className="toggle-thumb" aria-hidden="true" />
      {!hideLabel && <span className="toggle-label">{label}</span>}
    </button>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  count?: number;
  title?: string;
  disabled?: boolean;
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  className,
  stretch,
  testId,
}: {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  size?: 'sm' | 'md';
  className?: string;
  stretch?: boolean;
  /** Optional stable E2E hook rendered as `data-testid` on the group (buttons carry `data-value`). */
  testId?: string;
}) {
  return (
    <div
      className={cx('segmented', `segmented-${size}`, stretch && 'segmented-stretch', className)}
      role="group"
      aria-label={ariaLabel}
      data-testid={testId}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={cx('segmented-item', value === o.value && 'is-active')}
          data-value={o.value}
          aria-pressed={value === o.value}
          disabled={o.disabled}
          title={o.title}
          onClick={() => onChange(o.value)}
        >
          {o.icon && <span className="segmented-icon">{o.icon}</span>}
          <span className="segmented-label">{o.label}</span>
          {typeof o.count === 'number' && <span className="segmented-count">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  icon?: ReactNode;
  suffix?: ReactNode;
  invalid?: boolean;
  mono?: boolean;
  inputSize?: 'sm' | 'md';
  wrapClassName?: string;
  ref?: Ref<HTMLInputElement>;
}

export function Input({ icon, suffix, invalid, mono, inputSize = 'md', className, wrapClassName, ref, ...rest }: InputProps) {
  return (
    <div className={cx('input-wrap', `input-${inputSize}`, invalid && 'is-invalid', !!icon && 'has-icon', !!suffix && 'has-suffix', wrapClassName)}>
      {icon && <span className="input-icon">{icon}</span>}
      <input ref={ref} className={cx('input', mono && 'mono', className)} {...rest} />
      {suffix && <span className="input-suffix">{suffix}</span>}
    </div>
  );
}

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
  mono?: boolean;
  ref?: Ref<HTMLTextAreaElement>;
}

export function Textarea({ invalid, mono, className, ref, ...rest }: TextareaProps) {
  return <textarea ref={ref} className={cx('input textarea', mono && 'mono', invalid && 'is-invalid', className)} {...rest} />;
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  selectSize?: 'sm' | 'md';
  wrapClassName?: string;
}

export function Select({ selectSize = 'md', className, wrapClassName, children, ...rest }: SelectProps) {
  return (
    <div className={cx('select-wrap', `select-${selectSize}`, wrapClassName)}>
      <select className={cx('select', className)} {...rest}>
        {children}
      </select>
      <ChevronDown className="select-chevron" size={14} aria-hidden="true" />
    </div>
  );
}

export function Field({
  label,
  hint,
  htmlFor,
  children,
  className,
  action,
}: {
  label?: ReactNode;
  hint?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
  action?: ReactNode;
}) {
  return (
    <div className={cx('field', className)}>
      {(label || action) && (
        <div className="field-head">
          {label && (
            <label className="field-label" htmlFor={htmlFor}>
              {label}
            </label>
          )}
          {action}
        </div>
      )}
      {children}
      {hint && <div className="field-hint">{hint}</div>}
    </div>
  );
}

export function Stepper({
  value,
  min = 0,
  max = 12,
  onChange,
  disabled,
  decreaseLabel,
  increaseLabel,
  label,
  size = 'md',
}: {
  value: number;
  min?: number;
  max?: number;
  onChange: (next: number) => void;
  disabled?: boolean;
  decreaseLabel: string;
  increaseLabel: string;
  label: string;
  size?: 'sm' | 'md';
}) {
  return (
    <div className={cx('stepper', `stepper-${size}`, disabled && 'is-disabled')} role="group" aria-label={label}>
      <button
        type="button"
        className="stepper-btn"
        aria-label={decreaseLabel}
        title={decreaseLabel}
        disabled={disabled || value <= min}
        onClick={() => onChange(Math.max(min, value - 1))}
      >
        <Minus size={14} aria-hidden="true" />
      </button>
      <span className="stepper-value mono" aria-live="polite">
        {value}
      </span>
      <button
        type="button"
        className="stepper-btn"
        aria-label={increaseLabel}
        title={increaseLabel}
        disabled={disabled || value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
      >
        <Plus size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

/* ───────────────────────────── Progress / Ring ───────────────────────────── */

export function ProgressBar({
  value,
  tone = 'accent',
  height = 6,
  className,
  label,
  indeterminate,
}: {
  value: number; // 0..1
  tone?: 'accent' | 'success' | 'warning' | 'danger' | 'info';
  height?: number;
  className?: string;
  label?: string;
  indeterminate?: boolean;
}) {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  return (
    <div
      className={cx('progress', `progress-${tone}`, indeterminate && 'is-indeterminate', className)}
      style={{ height }}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : Math.round(pct)}
      aria-label={label}
    >
      <div className="progress-fill" style={indeterminate ? undefined : { width: `${pct}%` }} />
    </div>
  );
}

export function Ring({
  value,
  size = 56,
  stroke = 5,
  tone = 'accent',
  children,
  label,
  className,
}: {
  value: number; // 0..1
  size?: number;
  stroke?: number;
  tone?: 'accent' | 'warning' | 'danger' | 'success' | 'info';
  children?: ReactNode;
  label?: string;
  className?: string;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  return (
    <div className={cx('ring', `ring-${tone}`, className)} style={{ width: size, height: size }} role="img" aria-label={label}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--track)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - clamped)}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          className="ring-progress"
        />
      </svg>
      <div className="ring-content">{children}</div>
    </div>
  );
}

/* ───────────────────────────── Copy ───────────────────────────── */

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to legacy path */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function CopyButton({
  text,
  label,
  copiedLabel,
  size = 'sm',
  variant = 'ghost',
  className,
  onResult,
}: {
  text: string;
  label: string;
  copiedLabel: string;
  size?: 'sm' | 'md';
  variant?: 'ghost' | 'secondary';
  className?: string;
  onResult?: (ok: boolean) => void;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );
  return (
    <IconButton
      label={copied ? copiedLabel : label}
      size={size}
      variant={variant}
      className={cx(copied && 'is-copied', className)}
      onClick={async (e) => {
        e.stopPropagation();
        const ok = await copyText(text);
        onResult?.(ok);
        if (ok) {
          setCopied(true);
          if (timer.current) window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => setCopied(false), 1600);
        }
      }}
    >
      {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
    </IconButton>
  );
}

/* ───────────────────────────── States ───────────────────────────── */

export function EmptyState({
  icon,
  title,
  text,
  action,
  compact,
  className,
}: {
  icon: ReactNode;
  title: ReactNode;
  text?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div className={cx('empty-state', compact && 'empty-compact', className)}>
      <div className="empty-icon">{icon}</div>
      <div className="empty-title">{title}</div>
      {text && <div className="empty-text">{text}</div>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function Skeleton({
  width,
  height = 14,
  radius,
  className,
  style,
}: {
  width?: number | string;
  height?: number | string;
  radius?: number | string;
  className?: string;
  style?: CSSProperties;
}) {
  return <span className={cx('skeleton', className)} style={{ width, height, borderRadius: radius, ...style }} aria-hidden="true" />;
}

export function StatTile({
  label,
  value,
  sub,
  icon,
  tone = 'accent',
  onClick,
  footer,
}: {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  icon: ReactNode;
  tone?: 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'violet';
  onClick?: () => void;
  footer?: ReactNode;
}) {
  const inner = (
    <>
      <div className="stat-head">
        <span className="eyebrow">{label}</span>
        <span className={cx('stat-icon', `tile-${tone}`)}>{icon}</span>
      </div>
      <div className="stat-value">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
      {footer}
    </>
  );
  if (onClick) {
    return (
      <button type="button" className="card card-padded card-interactive stat-tile stat-tile-button" onClick={onClick}>
        {inner}
      </button>
    );
  }
  return <div className="card card-padded stat-tile">{inner}</div>;
}
