import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Boxes,
  Check,
  CheckCircle2,
  CircleDashed,
  Download,
  ExternalLink,
  FileArchive,
  FolderOpen,
  Info,
  Layers,
  Pencil,
  Plus,
  RefreshCw,
  Rocket,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  TriangleAlert,
  Upload,
  Volume2,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import type {
  GWToolboxPluginsState,
  GWToolboxSignatureStatus,
  ModActionType,
  ModConflict,
  ModId,
  ModToolInfo,
  TpfMod,
  WorldCompletionSettings,
} from '@shared/contracts';
import { useAppStore } from '@renderer/store';
import { useT, useLocale, type TranslationKey } from '@renderer/i18n';
import { rpc } from '@renderer/lib/bridge';
import { formatBytes, formatDateTime, formatRelativeTime } from '@renderer/lib/format';
import { useClock } from '@renderer/lib/hooks';
import { conflictText, localizeBackendError, localizeModError } from '@renderer/lib/errors';
import { backupGameDirMismatch, gameDirChangeInfo } from '@renderer/lib/mods';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  IconButton,
  Input,
  PageHeader,
  ProgressBar,
  SectionHeader,
  Segmented,
  Toggle,
  cx,
  type BadgeTone,
} from '@renderer/components/ui';

const TOOL_VISUAL: Record<ModId, { icon: typeof Wrench; tone: string; kindKey: TranslationKey }> = {
  gwtoolbox: { icon: Wrench, tone: 'accent', kindKey: 'mods.kind.loader' },
  gmod: { icon: Layers, tone: 'violet', kindKey: 'mods.kind.d3d9' },
  dxvk: { icon: Rocket, tone: 'info', kindKey: 'mods.kind.d3d9' },
  reshade: { icon: Sparkles, tone: 'success', kindKey: 'mods.kind.d3d9' },
  dsoal: { icon: Volume2, tone: 'warning', kindKey: 'mods.kind.dsound' },
};

/** Localized catalog texts (tagline, description, first note) for each tool; backend `tool.*` is the fallback. */
const TOOL_TEXT_KEY: Record<ModId, { tagline: TranslationKey; description: TranslationKey; note: TranslationKey }> = {
  gwtoolbox: { tagline: 'mods.tool.gwtoolbox.tagline', description: 'mods.tool.gwtoolbox.description', note: 'mods.tool.gwtoolbox.note' },
  gmod: { tagline: 'mods.tool.gmod.tagline', description: 'mods.tool.gmod.description', note: 'mods.tool.gmod.note' },
  reshade: { tagline: 'mods.tool.reshade.tagline', description: 'mods.tool.reshade.description', note: 'mods.tool.reshade.note' },
  dxvk: { tagline: 'mods.tool.dxvk.tagline', description: 'mods.tool.dxvk.description', note: 'mods.tool.dxvk.note' },
  dsoal: { tagline: 'mods.tool.dsoal.tagline', description: 'mods.tool.dsoal.description', note: 'mods.tool.dsoal.note' },
};

const D3D9_PROXIES: ModId[] = ['gmod', 'dxvk', 'reshade'];

/** GWToolbox++ Authenticode verification badge mapping (informational only — never blocks start). */
const VERIFY_STATUSES: readonly GWToolboxSignatureStatus[] = ['valid', 'unsigned', 'invalid', 'unknown'];
const VERIFY_META: Record<GWToolboxSignatureStatus, { tone: BadgeTone; labelKey: TranslationKey }> = {
  valid: { tone: 'success', labelKey: 'mods.verify.valid' },
  unsigned: { tone: 'neutral', labelKey: 'mods.verify.unsigned' },
  invalid: { tone: 'danger', labelKey: 'mods.verify.invalid' },
  unknown: { tone: 'neutral', labelKey: 'mods.verify.unknown' },
};

/* ───────────────────────────── Tool card ───────────────────────────── */

function ToolCard({
  tool,
  busyAction,
  progressMsg,
  progressPct,
  onAction,
  onImportDll,
  onOpenExternal,
}: {
  tool: ModToolInfo;
  busyAction: string | null;
  progressMsg: string | null;
  progressPct: number | null;
  onAction: (tool: ModToolInfo, action: ModActionType) => void;
  onImportDll: (tool: ModToolInfo) => void;
  onOpenExternal: (url: string) => void;
}) {
  const t = useT();
  const visual = TOOL_VISUAL[tool.id];
  const Icon = visual.icon;
  const busy = !!busyAction;
  const manual = tool.installMode === 'manual';
  // Prefer localized catalog text; fall back to the backend-provided English strings if a key is absent.
  const localized = (key: TranslationKey, fallback: string): string => {
    const value = t(key);
    return value && value !== key ? value : fallback;
  };
  const textKeys = TOOL_TEXT_KEY[tool.id];
  const tagline = localized(textKeys.tagline, tool.tagline);
  const description = localized(textKeys.description, tool.description);
  const note = localized(textKeys.note, tool.notes[0] ?? '');

  // GWToolbox++ binary verification (only when the backend supplied `signatureStatus`).
  const verifyStatus: GWToolboxSignatureStatus | null =
    tool.id === 'gwtoolbox' && tool.installed && tool.signatureStatus && VERIFY_STATUSES.includes(tool.signatureStatus)
      ? tool.signatureStatus
      : null;
  const verify = verifyStatus ? VERIFY_META[verifyStatus] : null;
  const verifySha = typeof tool.sha256 === 'string' ? tool.sha256.trim().toLowerCase() : '';
  const shortSha = verifySha.length > 12 ? `${verifySha.slice(0, 12)}…` : verifySha;
  const verifyTitle = verify
    ? [
        t(verify.labelKey),
        tool.signerSubject ? t('mods.verify.signer', { signer: tool.signerSubject }) : '',
        verifySha ? t('mods.verify.shaLabel', { hash: verifySha }) : '',
        tool.peValid === false ? t('mods.verify.peInvalid') : '',
        t('mods.verify.hint'),
      ]
        .filter(Boolean)
        .join(' · ')
    : undefined;

  let stateBadge: { tone: 'neutral' | 'success' | 'warning' | 'danger' | 'info'; label: string };
  if (tool.error && !tool.installed) stateBadge = { tone: 'danger', label: t('mods.state.error') };
  else if (!tool.installed) stateBadge = { tone: 'neutral', label: t('mods.state.notInstalled') };
  else if (tool.updateAvailable) stateBadge = { tone: 'warning', label: t('mods.state.updateAvailable') };
  else stateBadge = { tone: 'success', label: t('mods.state.installed') };

  const primaryLabel = !tool.installed
    ? manual
      ? t('mods.actions.importDll')
      : t('mods.actions.install')
    : tool.updateAvailable
      ? t('mods.actions.update')
      : null;

  return (
    <article className={cx('card mod-card', busy && 'is-busy', tool.enabled && tool.installed && 'is-enabled')}>
      <div className="mod-head">
        <span className={cx('mod-icon', `tile-${visual.tone}`)}>
          <Icon size={21} aria-hidden="true" />
        </span>
        <div className="mod-head-text">
          <div className="mod-title-row">
            <h3 className="mod-name">{tool.name}</h3>
            {tool.installed && <span className="version-chip mono">{tool.version === 'manual' ? t('mods.versionManual') : `v${tool.version}`}</span>}
            {tool.updateAvailable && tool.latestVersion && <span className="version-chip version-chip-new mono">→ v{tool.latestVersion}</span>}
          </div>
          <div className="mod-tagline" title={tagline}>
            {tagline}
          </div>
        </div>
        <Badge tone={stateBadge.tone} dot={stateBadge.tone === 'warning' || stateBadge.tone === 'danger'}>
          {stateBadge.label}
        </Badge>
      </div>

      <p className="mod-desc clamp-2" title={description}>
        {description}
      </p>

      <div className="mod-meta">
        <span className="mod-meta-item">
          <span className="eyebrow">{t('mods.meta.kind')}</span>
          <span>{t(visual.kindKey)}</span>
        </span>
        <span className="mod-meta-item">
          <span className="eyebrow">{t('mods.meta.target')}</span>
          <span className="mono">{tool.proxyTarget ?? '–'}</span>
        </span>
        <span className="mod-meta-item">
          <span className="eyebrow">{t('mods.meta.source')}</span>
          <span>{manual ? t('mods.meta.manual') : t('mods.meta.auto')}</span>
        </span>
      </div>

      {verify && verifyStatus && (
        <div className="mod-verify" data-verify={verifyStatus}>
          <div className="mod-verify-line">
            <Badge tone={verify.tone} testId="gwtoolbox-verification" dataStatus={verifyStatus} title={verifyTitle}>
              {t(verify.labelKey)}
            </Badge>
            {shortSha && (
              <span className="mod-verify-sha mono" title={t('mods.verify.shaLabel', { hash: verifySha })}>
                SHA-256: {shortSha}
              </span>
            )}
          </div>
          <div className="mod-verify-hint tiny dim">{t('mods.verify.hint')}</div>
        </div>
      )}

      {tool.installed && (
        <div className="mod-state-row">
          <Toggle
            checked={tool.enabled}
            onChange={(next) => onAction(tool, next ? 'enable' : 'disable')}
            label={t('mods.toggleLabel', { name: tool.name })}
            disabled={busy}
            size="sm"
          />
          <div className="mod-state-flags">
            {tool.enabled && tool.applied && (
              <span className="mod-flag is-applied">
                <Check size={13} aria-hidden="true" /> {t('mods.flag.applied')}
              </span>
            )}
            {tool.enabled && !tool.applied && (
              <span className="mod-flag is-staged">
                <TriangleAlert size={13} aria-hidden="true" /> {t('mods.flag.staged')}
              </span>
            )}
            {!tool.enabled && tool.applied && (
              <span className="mod-flag is-staged">
                <TriangleAlert size={13} aria-hidden="true" /> {t('mods.flag.stillApplied')}
              </span>
            )}
            {!tool.enabled && !tool.applied && <span className="mod-flag is-off">{t('mods.flag.off')}</span>}
          </div>
        </div>
      )}

      {busy && (
        <div className="mod-progress" role="status" aria-live="polite">
          <div className="mod-progress-text">
            <span>{progressMsg ?? t('mods.progress.working')}</span>
            {progressPct !== null && <span className="mono">{Math.round(progressPct)} %</span>}
          </div>
          <ProgressBar value={(progressPct ?? 0) / 100} tone="accent" indeterminate={progressPct === null} label={t('mods.progress.label')} />
        </div>
      )}

      {tool.error && (
        <div className="mod-error" role="alert">
          <TriangleAlert size={14} aria-hidden="true" /> <span>{localizeModError(tool.error, t)}</span>
        </div>
      )}

      {note && (
        <div className="mod-note" title={note}>
          <Info size={13} aria-hidden="true" /> <span>{note}</span>
        </div>
      )}

      <div className="mod-actions">
        {primaryLabel ? (
          <Button
            variant="primary"
            size="sm"
            icon={manual ? <Upload size={14} aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}
            loading={busy}
            disabled={busy}
            onClick={() => (manual ? onImportDll(tool) : onAction(tool, tool.installed ? 'update' : 'install'))}
          >
            {primaryLabel}
          </Button>
        ) : (
          tool.installed && (
            <Badge tone="neutral" className="mod-uptodate">
              <Check size={12} aria-hidden="true" /> {t('mods.actions.upToDate')}
            </Badge>
          )
        )}
        <span className="mod-actions-spacer" />
        {manual && tool.installed && tool.latestVersion !== 'manual' && (
          <IconButton label={t('mods.actions.importDll')} size="sm" variant="ghost" disabled={busy} onClick={() => onImportDll(tool)}>
            <Upload size={15} aria-hidden="true" />
          </IconButton>
        )}
        {tool.installed && (
          <IconButton label={t('mods.actions.openFolder')} size="sm" variant="ghost" disabled={busy} onClick={() => onAction(tool, 'openFolder')}>
            <FolderOpen size={15} aria-hidden="true" />
          </IconButton>
        )}
        {tool.installed && (
          <IconButton label={t('mods.actions.uninstall')} size="sm" variant="ghost" tone="danger" disabled={busy} onClick={() => onAction(tool, 'uninstall')}>
            <Trash2 size={15} aria-hidden="true" />
          </IconButton>
        )}
        <IconButton label={manual ? t('mods.actions.downloadPage') : t('mods.actions.source')} size="sm" variant="ghost" onClick={() => onOpenExternal(tool.sourceUrl)}>
          <ExternalLink size={15} aria-hidden="true" />
        </IconButton>
      </div>
    </article>
  );
}

/* ───────────────────────────── TPF row ───────────────────────────── */

function TpfRow({
  mod,
  locale,
  clock,
  busy,
  onToggle,
  onRename,
  onTags,
  onRemove,
}: {
  mod: TpfMod;
  locale: 'de' | 'en';
  clock: number;
  busy: boolean;
  onToggle: (mod: TpfMod, enabled: boolean) => void;
  onRename: (mod: TpfMod, name: string) => void;
  onTags: (mod: TpfMod, tags: string[]) => void;
  onRemove: (mod: TpfMod) => void;
}) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(mod.name);
  const [tagOpen, setTagOpen] = useState(false);
  const [tagInput, setTagInput] = useState('');
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setName(mod.name);
  }, [mod.name]);
  useEffect(() => {
    if (editing) nameRef.current?.select();
  }, [editing]);

  const commitName = () => {
    setEditing(false);
    const next = name.trim();
    if (next && next !== mod.name) onRename(mod, next);
    else setName(mod.name);
  };

  const addTag = () => {
    const value = tagInput.trim().replace(/,+$/, '');
    if (!value) {
      setTagOpen(false);
      return;
    }
    if (mod.tags.length >= 8) return;
    if (!mod.tags.some((x) => x.toLowerCase() === value.toLowerCase())) {
      onTags(mod, [...mod.tags, value.slice(0, 24)]);
    }
    setTagInput('');
    setTagOpen(false);
  };

  const removeTag = (tag: string) => onTags(mod, mod.tags.filter((x) => x !== tag));

  return (
    <div className={cx('tpf-row', !mod.enabled && 'is-off')}>
      <div className="tpf-main">
        <Toggle checked={mod.enabled} onChange={(next) => onToggle(mod, next)} label={t('mods.tpf.toggleLabel', { name: mod.name })} disabled={busy} size="sm" hideLabel />
        <span className="tpf-file-icon" aria-hidden="true">
          <FileArchive size={17} />
        </span>
        <div className="tpf-text">
          {editing ? (
            <input
              ref={nameRef}
              className="tpf-name-input"
              value={name}
              maxLength={80}
              aria-label={t('mods.tpf.renameLabel')}
              onChange={(e) => setName(e.target.value)}
              onBlur={commitName}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitName();
                if (e.key === 'Escape') {
                  setName(mod.name);
                  setEditing(false);
                }
              }}
            />
          ) : (
            <button
              type="button"
              className="tpf-name"
              title={t('mods.tpf.renameHint')}
              onDoubleClick={() => setEditing(true)}
              onClick={(e) => {
                if (e.detail === 2) setEditing(true);
              }}
            >
              {mod.name}
              <Pencil size={12} className="tpf-name-pencil" aria-hidden="true" />
            </button>
          )}
          <div className="tpf-sub">
            <span className="truncate" title={mod.fileName}>
              {mod.fileName}
            </span>
            <span className="tpf-sep">·</span>
            <span className="mono">{formatBytes(mod.sizeBytes, locale)}</span>
            <span className="tpf-sep">·</span>
            <span className="mono dim" title={mod.sha256}>
              sha256:{mod.sha256.slice(0, 10)}
            </span>
            <span className="tpf-sep">·</span>
            <span title={formatDateTime(mod.importedAt, locale)}>{formatRelativeTime(mod.importedAt, locale, clock)}</span>
          </div>
        </div>
      </div>
      <div className="tpf-tags">
        {mod.tags.map((tag) => (
          <span className="tag-chip" key={tag}>
            {tag}
            <button
              type="button"
              className="tag-chip-x"
              aria-label={t('mods.tpf.removeTag', { tag })}
              title={t('mods.tpf.removeTag', { tag })}
              onClick={() => removeTag(tag)}
              disabled={busy}
            >
              <X size={11} aria-hidden="true" />
            </button>
          </span>
        ))}
        {tagOpen ? (
          <input
            className="tpf-tag-input"
            autoFocus
            value={tagInput}
            maxLength={24}
            placeholder={t('mods.tpf.tagPlaceholder')}
            aria-label={t('mods.tpf.addTag')}
            onChange={(e) => setTagInput(e.target.value)}
            onBlur={addTag}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                addTag();
              }
              if (e.key === 'Escape') {
                setTagInput('');
                setTagOpen(false);
              }
            }}
          />
        ) : (
          mod.tags.length < 8 && (
            <button type="button" className="tag-add-btn" aria-label={t('mods.tpf.addTag')} title={t('mods.tpf.addTag')} disabled={busy} onClick={() => setTagOpen(true)}>
              <Plus size={12} aria-hidden="true" /> {t('mods.tpf.tag')}
            </button>
          )
        )}
      </div>
      <IconButton label={t('mods.tpf.remove')} size="sm" variant="ghost" tone="danger" disabled={busy} onClick={() => onRemove(mod)}>
        <Trash2 size={15} aria-hidden="true" />
      </IconButton>
    </div>
  );
}

/* ───────────────────────────── Mods view ───────────────────────────── */

/* ───────────────────────────── GWToolbox plugins card ───────────────────────────── */

/** Initial form values when no World Completion config exists yet (quality 1, 12 restarts, 8 passes). */
const WC_FALLBACK: WorldCompletionSettings = { optimizationQuality: 1, randomizedRestarts: 12, relaxationPasses: 8 };
const WC_RESTARTS_MAX = 64;
const WC_PASSES_MAX = 32;

/** Strict whole-number parser for the World Completion fields (rejects empty, signs, decimals, out-of-range). */
function parseWholeNumber(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number.parseInt(trimmed, 10);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

/** Maps backend GWToolbox errors to localized text; unknown messages pass through unchanged. */
function gwtoolboxErrorText(raw: string | undefined, t: (key: TranslationKey, vars?: Record<string, string | number>) => string): string {
  const s = (raw ?? '').trim();
  if (!s) return t('common.unknownError');
  if (/läuft|running/i.test(s)) return t('mods.gwtoolbox.runningWarning');
  if (/profile folder|not found|nicht gefunden/i.test(s)) return t('mods.gwtoolbox.unavailableHint');
  if (/corrupt|valid json|unexpected shape|could not be read|failed to scan/i.test(s)) return t('mods.gwtoolbox.errRead');
  return s;
}

function GWToolboxCard() {
  const t = useT();
  const locale = useLocale();
  const pushToast = useAppStore((s) => s.pushToast);
  const [state, setState] = useState<GWToolboxPluginsState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyPlugin, setBusyPlugin] = useState<string | null>(null);
  const [savingWc, setSavingWc] = useState(false);
  const [quality, setQuality] = useState<0 | 1 | 2>(WC_FALLBACK.optimizationQuality);
  const [restarts, setRestarts] = useState(String(WC_FALLBACK.randomizedRestarts));
  const [passes, setPasses] = useState(String(WC_FALLBACK.relaxationPasses));
  const [wcDirty, setWcDirty] = useState(false);
  const [wcErrors, setWcErrors] = useState<{ restarts?: string; passes?: string }>({});

  const applyFormFromState = useCallback((next: GWToolboxPluginsState | null) => {
    const wc = next?.worldCompletion ?? WC_FALLBACK;
    setQuality(wc.optimizationQuality);
    setRestarts(String(wc.randomizedRestarts));
    setPasses(String(wc.relaxationPasses));
    setWcDirty(false);
    setWcErrors({});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const next = await rpc('gwtoolbox:getState');
      setState(next);
      applyFormFromState(next);
    } catch (err) {
      const msg = localizeBackendError(err, t);
      setLoadError(msg);
      pushToast({ kind: 'error', title: t('mods.gwtoolbox.loadFailed'), message: msg });
    } finally {
      setLoading(false);
    }
  }, [applyFormFromState, pushToast, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const togglePlugin = async (fileName: string, enabled: boolean) => {
    if (busyPlugin) return;
    setBusyPlugin(fileName);
    try {
      const res = await rpc('gwtoolbox:setPluginEnabled', { fileName, enabled });
      setState(res.state);
      if (!res.ok) {
        pushToast({ kind: 'error', title: t('mods.gwtoolbox.toggleFailed'), message: gwtoolboxErrorText(res.error, t) });
      } else {
        pushToast({
          kind: 'success',
          title: enabled ? t('mods.gwtoolbox.enabledToast', { name: fileName }) : t('mods.gwtoolbox.disabledToast', { name: fileName }),
        });
      }
    } catch (err) {
      pushToast({ kind: 'error', title: t('mods.gwtoolbox.toggleFailed'), message: localizeBackendError(err, t) });
    } finally {
      setBusyPlugin(null);
    }
  };

  const saveWorldCompletion = async () => {
    if (savingWc) return;
    const r = parseWholeNumber(restarts, 0, WC_RESTARTS_MAX);
    const p = parseWholeNumber(passes, 0, WC_PASSES_MAX);
    const errs: { restarts?: string; passes?: string } = {};
    if (r === null) errs.restarts = t('mods.gwtoolbox.wcErrRestarts', { max: WC_RESTARTS_MAX });
    if (p === null) errs.passes = t('mods.gwtoolbox.wcErrPasses', { max: WC_PASSES_MAX });
    setWcErrors(errs);
    if (r === null || p === null) {
      pushToast({ kind: 'error', title: t('mods.gwtoolbox.wcInvalidTitle'), message: t('mods.gwtoolbox.wcInvalidHint') });
      return;
    }
    setSavingWc(true);
    try {
      const res = await rpc('gwtoolbox:setWorldCompletionSettings', { optimizationQuality: quality, randomizedRestarts: r, relaxationPasses: p });
      setState(res.state);
      if (res.ok) {
        applyFormFromState(res.state);
        pushToast({ kind: 'success', title: t('mods.gwtoolbox.wcSaved') });
      } else {
        pushToast({ kind: 'error', title: t('mods.gwtoolbox.wcSaveFailed'), message: gwtoolboxErrorText(res.error, t) });
      }
    } catch (err) {
      pushToast({ kind: 'error', title: t('mods.gwtoolbox.wcSaveFailed'), message: localizeBackendError(err, t) });
    } finally {
      setSavingWc(false);
    }
  };

  const running = state?.running === true;
  const available = state?.available === true;
  const plugins = state?.plugins ?? [];
  const showWc = available && (plugins.some((p) => p.fileName.toLowerCase() === 'worldcompletion.dll') || state?.worldCompletion !== null);
  const wcIsFallback = !!state && state.worldCompletion === null;

  return (
    <Card className="gwtoolbox-card">
      <SectionHeader
        title={t('mods.gwtoolbox.title')}
        icon={<Wrench size={16} aria-hidden="true" />}
        subtitle={t('mods.gwtoolbox.sub')}
        actions={
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={14} className={cx(loading && 'spin')} aria-hidden="true" />}
            loading={loading}
            onClick={() => void load()}
          >
            {t('common.refresh')}
          </Button>
        }
      />

      {state?.profileDir && (
        <div className="gwtoolbox-profile">
          <span className="eyebrow">{t('mods.gwtoolbox.profile')}</span>
          <span className="gwtoolbox-path mono selectable truncate" title={state.profileDir}>
            {state.profileDir}
          </span>
        </div>
      )}

      {running && (
        <div className="callout callout-warning gwtoolbox-running" role="alert">
          <TriangleAlert size={15} aria-hidden="true" />
          <div className="callout-text">{t('mods.gwtoolbox.runningWarning')}</div>
        </div>
      )}

      {loading && !state ? (
        <EmptyState compact icon={<Wrench size={20} aria-hidden="true" />} title={t('common.loading')} />
      ) : loadError && !state ? (
        <div className="callout callout-warning gwtoolbox-load-error" role="alert">
          <TriangleAlert size={15} aria-hidden="true" />
          <div>
            <div className="callout-title">{t('mods.gwtoolbox.loadFailed')}</div>
            <div className="callout-text">{loadError}</div>
          </div>
        </div>
      ) : state && !available ? (
        <div className="callout callout-info gwtoolbox-unavailable" role="status">
          <Info size={15} aria-hidden="true" />
          <div>
            <div className="callout-title">{t('mods.gwtoolbox.unavailableTitle')}</div>
            <div className="callout-text">{t('mods.gwtoolbox.unavailableHint')}</div>
            {state.error && <div className="callout-text mono tiny gwtoolbox-error-detail">{state.error}</div>}
          </div>
        </div>
      ) : state ? (
        <>
          {state.error && (
            <div className="callout callout-warning gwtoolbox-warning" role="status">
              <TriangleAlert size={15} aria-hidden="true" />
              <div className="callout-text">{gwtoolboxErrorText(state.error, t)}</div>
            </div>
          )}

          <div className="gwtoolbox-plugins">
            <div className="gwtoolbox-plugins-head">
              <span className="eyebrow">{t('mods.gwtoolbox.pluginsTitle')}</span>
              <Badge tone="neutral">{t('mods.gwtoolbox.pluginsCount', { count: plugins.length })}</Badge>
            </div>
            {plugins.length === 0 ? (
              <div className="gwtoolbox-empty tiny dim">{t('mods.gwtoolbox.noPlugins')}</div>
            ) : (
              <ul className="gwtoolbox-plugin-list" aria-label={t('mods.gwtoolbox.pluginsTitle')}>
                {plugins.map((p) => (
                  <li key={p.fileName} className={cx('gwtoolbox-plugin-row', !p.enabled && 'is-off')}>
                    <span className="gwtoolbox-plugin-icon" aria-hidden="true">
                      <Wrench size={14} />
                    </span>
                    <div className="gwtoolbox-plugin-text">
                      <div className="gwtoolbox-plugin-name mono truncate" title={p.fileName}>
                        {p.fileName}
                      </div>
                      <div className="gwtoolbox-plugin-meta tiny dim">
                        <span className="mono">{formatBytes(p.sizeBytes, locale)}</span>
                        {p.hasConfig && <Badge tone="info">{t('mods.gwtoolbox.hasConfig')}</Badge>}
                      </div>
                    </div>
                    <Toggle
                      checked={p.enabled}
                      onChange={(next) => void togglePlugin(p.fileName, next)}
                      label={t('mods.gwtoolbox.toggleLabel', { name: p.fileName })}
                      disabled={running || busyPlugin !== null}
                      hideLabel
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>

          {showWc && (
            <div className="gwtoolbox-wc">
              <div className="gwtoolbox-wc-head">
                <span className="eyebrow">{t('mods.gwtoolbox.wcTitle')}</span>
                <span className="tiny dim">{t('mods.gwtoolbox.wcRestartNote')}</span>
              </div>
              <p className="gwtoolbox-wc-lead">{t('mods.gwtoolbox.wcLead')}</p>
              {wcIsFallback && (
                <div className="callout callout-info gwtoolbox-wc-defaults" role="status">
                  <Info size={14} aria-hidden="true" />
                  <div className="callout-text">{t('mods.gwtoolbox.wcDefaultsNote')}</div>
                </div>
              )}
              <div className="gwtoolbox-wc-field">
                <div className="gwtoolbox-wc-label">{t('mods.gwtoolbox.wcQualityTitle')}</div>
                <Segmented<'0' | '1' | '2'>
                  ariaLabel={t('mods.gwtoolbox.wcQualityTitle')}
                  value={String(quality) as '0' | '1' | '2'}
                  onChange={(v) => {
                    setQuality(Number(v) as 0 | 1 | 2);
                    setWcDirty(true);
                  }}
                  options={[
                    { value: '0', label: t('mods.gwtoolbox.wcQuality0'), disabled: running },
                    { value: '1', label: t('mods.gwtoolbox.wcQuality1'), disabled: running },
                    { value: '2', label: t('mods.gwtoolbox.wcQuality2'), disabled: running },
                  ]}
                />
              </div>
              <div className="gwtoolbox-wc-grid">
                <Field label={t('mods.gwtoolbox.wcRestartsTitle')} htmlFor="wc-restarts" hint={t('mods.gwtoolbox.wcRangeHint', { max: WC_RESTARTS_MAX })}>
                  <Input
                    id="wc-restarts"
                    mono
                    inputMode="numeric"
                    autoComplete="off"
                    value={restarts}
                    disabled={running}
                    invalid={!!wcErrors.restarts}
                    onChange={(e) => {
                      setRestarts(e.target.value);
                      setWcDirty(true);
                      setWcErrors((x) => ({ ...x, restarts: undefined }));
                    }}
                  />
                </Field>
                <Field label={t('mods.gwtoolbox.wcPassesTitle')} htmlFor="wc-passes" hint={t('mods.gwtoolbox.wcRangeHint', { max: WC_PASSES_MAX })}>
                  <Input
                    id="wc-passes"
                    mono
                    inputMode="numeric"
                    autoComplete="off"
                    value={passes}
                    disabled={running}
                    invalid={!!wcErrors.passes}
                    onChange={(e) => {
                      setPasses(e.target.value);
                      setWcDirty(true);
                      setWcErrors((x) => ({ ...x, passes: undefined }));
                    }}
                  />
                </Field>
              </div>
              {(wcErrors.restarts || wcErrors.passes) && (
                <div className="inline-error" role="alert">
                  <TriangleAlert size={13} aria-hidden="true" /> {wcErrors.restarts ?? wcErrors.passes}
                </div>
              )}
              <div className="gwtoolbox-wc-actions">
                <Button variant="ghost" size="sm" disabled={!wcDirty || running || savingWc} onClick={() => applyFormFromState(state)}>
                  {t('mods.gwtoolbox.wcReset')}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Save size={14} aria-hidden="true" />}
                  loading={savingWc}
                  disabled={running || savingWc}
                  onClick={() => void saveWorldCompletion()}
                >
                  {t('mods.gwtoolbox.wcSave')}
                </Button>
              </div>
            </div>
          )}
        </>
      ) : null}
    </Card>
  );
}

export function ModsView() {
  const t = useT();
  const locale = useLocale();
  const clock = useClock();
  const mods = useAppStore((s) => s.mods);
  const modJobs = useAppStore((s) => s.modJobs);
  const modProgress = useAppStore((s) => s.modProgress);
  const gameState = useAppStore((s) => s.gameStatus.state);
  const setMods = useAppStore((s) => s.setMods);
  const setModJob = useAppStore((s) => s.setModJob);
  const pushToast = useAppStore((s) => s.pushToast);
  const openConfirm = useAppStore((s) => s.openConfirm);

  const [refreshing, setRefreshing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [tpfBusy, setTpfBusy] = useState<Set<string>>(new Set());
  const [tpfQuery, setTpfQuery] = useState('');
  const [importingTpf, setImportingTpf] = useState(false);
  const [swapInfo, setSwapInfo] = useState<{ enabled: string; disabled: string[] } | null>(null);

  const busy = gameState !== 'stopped';
  const jobsRunning = Object.keys(modJobs).length > 0;

  const refreshState = useCallback(async () => {
    try {
      const state = await rpc('mods:getState');
      setMods(state);
      return state;
    } catch {
      return null;
    }
  }, [setMods]);

  // Initial sync (in case a progress/state event was missed before subscription).
  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  const openExternal = async (url: string) => {
    try {
      await rpc('app:openExternal', { url });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  const runAction = (tool: ModToolInfo, action: ModActionType) => {
    if (action === 'uninstall') {
      openConfirm({
        title: t('mods.uninstall.title', { name: tool.name }),
        body: t('mods.uninstall.body', { name: tool.name }),
        confirmLabel: t('mods.actions.uninstall'),
        tone: 'danger',
        icon: 'warning',
        onConfirm: async () => {
          const res = await rpc('mods:action', { modId: tool.id, action });
          if (!res.ok) throw new Error(localizeModError(res.error, t));
          pushToast({ kind: 'success', title: t('mods.toast.uninstalled', { name: tool.name }) });
          await refreshState();
        },
      });
      return;
    }
    if (modJobs[tool.id]) return;

    // Detect a d3d9 proxy swap before enabling.
    let swapped: string[] = [];
    if (action === 'enable' && D3D9_PROXIES.includes(tool.id)) {
      swapped = (mods?.tools ?? []).filter((o) => o.id !== tool.id && o.enabled && D3D9_PROXIES.includes(o.id)).map((o) => o.name);
    }

    setModJob(tool.id, action);
    (async () => {
      try {
        const res = await rpc('mods:action', { modId: tool.id, action });
        if (!res.ok) {
          pushToast({ kind: 'error', title: t('mods.toast.actionFailed'), message: localizeModError(res.error, t) });
        } else if (action === 'install') {
          pushToast({ kind: 'success', title: t('mods.toast.installed', { name: tool.name }) });
        } else if (action === 'update') {
          pushToast({ kind: 'success', title: t('mods.toast.updated', { name: tool.name }) });
        } else if (action === 'enable' && swapped.length > 0) {
          setSwapInfo({ enabled: tool.name, disabled: swapped });
        }
        await refreshState();
      } catch (err) {
        pushToast({ kind: 'error', title: t('mods.toast.actionFailed'), message: localizeBackendError(err, t) });
      } finally {
        setModJob(tool.id, null);
      }
    })();
  };

  const importDll = (tool: ModToolInfo) => {
    if (modJobs[tool.id]) return;
    (async () => {
      try {
        const files = await rpc('dialog:pickFile', {
          title: t('mods.importDll.title', { name: tool.name }),
          filters: [{ name: 'DLL', extensions: ['dll'] }],
        });
        const file = files[0];
        if (!file) return;
        setModJob(tool.id, 'install');
        const res = await rpc('mods:installFromFile', { modId: tool.id, filePath: file });
        if (!res.ok) {
          pushToast({ kind: 'error', title: t('mods.toast.importFailed'), message: localizeModError(res.error, t) });
        } else {
          pushToast({ kind: 'success', title: t('mods.toast.imported', { name: tool.name }) });
        }
        await refreshState();
      } catch (err) {
        pushToast({ kind: 'error', title: t('mods.toast.importFailed'), message: localizeBackendError(err, t) });
      } finally {
        setModJob(tool.id, null);
      }
    })();
  };

  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const state = await rpc('mods:refresh');
      setMods(state);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setRefreshing(false);
    }
  };

  const applyLoadout = async () => {
    if (applying) return;
    if (busy) {
      pushToast({ kind: 'warning', title: t('mods.blockedTitle'), message: t('mods.blockedHint') });
      return;
    }
    setApplying(true);
    try {
      const res = await rpc('mods:applyLoadout');
      if (res.ok) {
        pushToast({ kind: 'success', title: t('mods.applied'), message: t('mods.appliedHint') });
      } else {
        pushToast({ kind: 'error', title: t('mods.applyFailed'), message: localizeModError(res.error, t) });
      }
      await refreshState();
    } catch (err) {
      pushToast({ kind: 'error', title: t('mods.applyFailed'), message: localizeBackendError(err, t) });
    } finally {
      setApplying(false);
    }
  };

  const importTpf = async () => {
    if (importingTpf) return;
    setImportingTpf(true);
    try {
      const res = await rpc('mods:importTpf');
      if (res.ok) {
        if (res.imported > 0) pushToast({ kind: 'success', title: t('mods.tpf.imported', { count: res.imported }) });
        else pushToast({ kind: 'info', title: t('mods.tpf.importedNone') });
      } else {
        pushToast({ kind: 'error', title: t('mods.tpf.importFailed'), message: res.error ?? t('common.unknownError') });
      }
      await refreshState();
    } catch (err) {
      pushToast({ kind: 'error', title: t('mods.tpf.importFailed'), message: localizeBackendError(err, t) });
    } finally {
      setImportingTpf(false);
    }
  };

  const withTpfBusy = (id: string, fn: () => Promise<void>) => {
    setTpfBusy((s) => new Set(s).add(id));
    void fn().finally(() => {
      setTpfBusy((s) => {
        const n = new Set(s);
        n.delete(id);
        return n;
      });
    });
  };

  const updateTpf = (id: string, patch: { enabled?: boolean; name?: string; tags?: string[] }) => {
    withTpfBusy(id, async () => {
      try {
        const state = await rpc('mods:updateTpf', { id, patch });
        if (state && Array.isArray(state.tools)) setMods(state);
        else await refreshState();
      } catch (err) {
        pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
      }
    });
  };

  const removeTpf = (mod: TpfMod) => {
    openConfirm({
      title: t('mods.tpf.removeTitle', { name: mod.name }),
      body: t('mods.tpf.removeBody'),
      confirmLabel: t('mods.tpf.remove'),
      tone: 'danger',
      icon: 'warning',
      onConfirm: async () => {
        const state = await rpc('mods:removeTpf', { id: mod.id });
        if (state && Array.isArray(state.tools)) setMods(state);
        else await refreshState();
        pushToast({ kind: 'success', title: t('mods.tpf.removed', { name: mod.name }) });
      },
    });
  };

  const restoreBackup = (id: string, createdAt: string) => {
    openConfirm({
      title: t('mods.backup.restoreTitle'),
      body: t('mods.backup.restoreBody', { date: formatDateTime(createdAt, locale) }),
      confirmLabel: t('mods.backup.restore'),
      tone: 'danger',
      icon: 'warning',
      onConfirm: async () => {
        setRestoringId(id);
        try {
          const res = await rpc('mods:restoreBackup', { id });
          if (!res.ok) {
            pushToast({ kind: 'error', title: t('mods.backup.restoreFailed'), message: localizeModError(res.error, t) });
            return;
          }
          pushToast({ kind: 'success', title: t('mods.backup.restored') });
          await refreshState();
        } finally {
          setRestoringId(null);
        }
      },
    });
  };

  if (!mods) {
    return (
      <div className="view mods-view">
        <PageHeader eyebrow={t('nav.group.play')} title={t('mods.title')} subtitle={t('mods.subtitle')} />
        <Card>
          <EmptyState compact icon={<Boxes size={20} aria-hidden="true" />} title={t('common.loading')} />
        </Card>
      </div>
    );
  }

  const enabledTools = mods.tools.filter((x) => x.enabled).length;
  const conflicts: ModConflict[] = mods.conflicts;
  const hasErrorConflict = conflicts.some((c) => c.severity === 'error');
  const dirChange = gameDirChangeInfo(mods);
  const gameRunningNeedsApply = busy && mods.needsApply;
  const applyDisabled = applying || busy || jobsRunning || enabledTools === 0;
  const applyTooltip = applying
    ? t('mods.applyBusy')
    : busy
      ? t('mods.blockedHint')
      : jobsRunning
        ? t('mods.applyJobsPending')
        : enabledTools === 0
          ? t('mods.applyNothing')
          : undefined;

  const filteredTpf = useMemo(() => {
    const q = tpfQuery.trim().toLowerCase();
    const list = mods.tpfMods;
    if (!q) return list;
    return list.filter((m) => {
      const hay = `${m.name} ${m.fileName} ${m.tags.join(' ')} ${m.sha256}`.toLowerCase();
      return hay.includes(q);
    });
  }, [mods.tpfMods, tpfQuery]);

  const statusChip = mods.needsApply ? (
    <span className="mods-status-chip is-pending">
      <TriangleAlert size={14} aria-hidden="true" /> {t('mods.statusPending')}
    </span>
  ) : mods.appliedAt ? (
    <span className="mods-status-chip is-applied">
      <CheckCircle2 size={14} aria-hidden="true" /> {t('mods.statusAppliedAgo', { time: formatRelativeTime(mods.appliedAt, locale, clock) })}
    </span>
  ) : (
    <span className="mods-status-chip is-neutral">
      <CircleDashed size={14} aria-hidden="true" /> {t('mods.statusNone')}
    </span>
  );

  return (
    <div className="view mods-view">
      <PageHeader
        eyebrow={t('nav.group.play')}
        title={t('mods.title')}
        subtitle={t('mods.subtitle')}
        actions={
          <>
            {statusChip}
            <Button variant="secondary" icon={<RefreshCw size={15} className={cx(refreshing && 'spin')} aria-hidden="true" />} onClick={() => void refresh()}>
              {t('mods.refresh')}
            </Button>
            <span title={applyTooltip}>
              <Button
                variant="primary"
                icon={<ShieldCheck size={16} aria-hidden="true" />}
                loading={applying}
                disabled={applyDisabled}
                onClick={() => void applyLoadout()}
              >
                {t('mods.apply')}
              </Button>
            </span>
          </>
        }
      />

      {gameRunningNeedsApply && (
        <div className="mods-banner is-warning" role="alert">
          <span className="mods-banner-icon">
            <AlertTriangle size={19} aria-hidden="true" />
          </span>
          <div className="mods-banner-text">
            <div className="mods-banner-title">{t('mods.blockedTitle')}</div>
            <div className="mods-banner-sub">{t('mods.blockedHint')}</div>
          </div>
        </div>
      )}

      {dirChange.changed && (
        <div className="mods-banner is-warning mods-banner-gamedir" role="alert">
          <span className="mods-banner-icon">
            <TriangleAlert size={19} aria-hidden="true" />
          </span>
          <div className="mods-banner-text">
            <div className="mods-banner-title">{t('mods.gameDirChanged.title')}</div>
            <div className="mods-banner-sub">
              {t('mods.gameDirChanged.text', {
                from: dirChange.appliedDir ?? t('mods.gameDirChanged.unknown'),
                to: dirChange.currentDir ?? t('mods.gameDirChanged.unknown'),
              })}
            </div>
          </div>
          <span title={applyTooltip}>
            <Button
              variant="primary"
              size="sm"
              icon={<ShieldCheck size={15} aria-hidden="true" />}
              loading={applying}
              disabled={applying || busy || jobsRunning}
              onClick={() => void applyLoadout()}
            >
              {t('mods.gameDirChanged.apply')}
            </Button>
          </span>
        </div>
      )}

      {conflicts.length > 0 && (
        <div className={cx('callout', hasErrorConflict ? 'callout-danger' : 'callout-warning', 'mods-conflicts')} role="alert">
          <TriangleAlert size={17} aria-hidden="true" />
          <div className="grow">
            <div className="callout-title">{t('mods.conflictsTitle', { count: conflicts.length })}</div>
            <ul className="mods-conflict-list">
              {conflicts.map((c, i) => (
                <li key={`${c.kind}-${i}`}>
                  <span className={cx('conflict-dot', c.severity === 'error' ? 'is-error' : 'is-warning')} aria-hidden="true" />
                  <span>
                    {conflictText(c, t)}
                    {c.mods.length > 0 && <span className="mono dim"> ({c.mods.join(', ')})</span>}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <div className="callout callout-info mods-safety">
        <ShieldCheck size={17} aria-hidden="true" />
        <div>
          <div className="callout-title">{t('mods.safetyTitle')}</div>
          <div className="callout-text">{t('mods.safetyText', { dir: mods.gameDir ?? '–' })}</div>
        </div>
      </div>

      <section aria-labelledby="mods-tools-title">
        <SectionHeader
          title={t('mods.toolsTitle')}
          titleId="mods-tools-title"
          subtitle={t('mods.toolsSub')}
          actions={<Badge tone="neutral">{t('mods.toolsActiveCount', { enabled: enabledTools, total: mods.tools.length })}</Badge>}
        />
        {swapInfo && (
          <div className="mods-swap-info" role="status">
            <Info size={15} aria-hidden="true" />
            <span className="grow">
              {swapInfo.disabled.length > 0
                ? t('mods.swapInfo', { enabled: swapInfo.enabled, disabled: swapInfo.disabled.join(', ') })
                : t('mods.swapInfoSingle', { enabled: swapInfo.enabled })}
            </span>
            <IconButton label={t('common.dismiss')} size="sm" onClick={() => setSwapInfo(null)}>
              <X size={14} aria-hidden="true" />
            </IconButton>
          </div>
        )}
        <div className="mods-grid">
          {mods.tools.map((tool) => {
            const prog = Object.values(modProgress)
              .filter((p) => p.modId === tool.id)
              .sort((a, b) => (a.jobId < b.jobId ? -1 : 1))
              .pop();
            return (
              <ToolCard
                key={tool.id}
                tool={tool}
                busyAction={modJobs[tool.id]?.action ?? null}
                progressMsg={prog?.message ?? null}
                progressPct={prog?.percent ?? null}
                onAction={runAction}
                onImportDll={importDll}
                onOpenExternal={(url) => void openExternal(url)}
              />
            );
          })}
        </div>
      </section>

      <Card className="tpf-card">
        <SectionHeader
          title={t('mods.tpf.title')}
          icon={<Archive size={16} aria-hidden="true" />}
          subtitle={t('mods.tpf.sub')}
          actions={
            <>
              <div className="tpf-search">
                <Input
                  inputSize="sm"
                  value={tpfQuery}
                  placeholder={t('mods.tpf.search')}
                  aria-label={t('mods.tpf.search')}
                  onChange={(e) => setTpfQuery(e.target.value)}
                />
              </div>
              <Button variant="primary" size="sm" icon={<Upload size={14} aria-hidden="true" />} loading={importingTpf} onClick={() => void importTpf()}>
                {t('mods.tpf.import')}
              </Button>
            </>
          }
        />
        {mods.tpfMods.length === 0 ? (
          <EmptyState
            icon={<FileArchive size={22} aria-hidden="true" />}
            title={t('mods.tpf.emptyTitle')}
            text={t('mods.tpf.emptyText')}
            action={
              <Button variant="primary" size="sm" icon={<Upload size={14} aria-hidden="true" />} loading={importingTpf} onClick={() => void importTpf()}>
                {t('mods.tpf.import')}
              </Button>
            }
          />
        ) : filteredTpf.length === 0 ? (
          <EmptyState compact icon={<FileArchive size={20} aria-hidden="true" />} title={t('mods.tpf.noMatch')} />
        ) : (
          <>
            <div className="tpf-list" role="list">
              {filteredTpf.map((m) => (
                <div role="listitem" key={m.id}>
                  <TpfRow
                    mod={m}
                    locale={locale}
                    clock={clock}
                    busy={tpfBusy.has(m.id)}
                    onToggle={(mod, enabled) => updateTpf(mod.id, { enabled })}
                    onRename={(mod, name) => updateTpf(mod.id, { name })}
                    onTags={(mod, tags) => updateTpf(mod.id, { tags })}
                    onRemove={removeTpf}
                  />
                </div>
              ))}
            </div>
            <div className="tpf-foot">
              <Info size={13} aria-hidden="true" />
              <span>{t('mods.tpf.modlistNote')}</span>
            </div>
          </>
        )}
      </Card>

      <GWToolboxCard />

      <Card className="backup-card">
        <SectionHeader
          title={t('mods.backup.title')}
          icon={<Archive size={16} aria-hidden="true" />}
          subtitle={t('mods.backup.sub')}
          actions={<Badge tone="neutral">{t('mods.backup.count', { count: mods.backups.length })}</Badge>}
        />
        <p className="backup-lead">{t('mods.backup.lead')}</p>
        {mods.backups.length === 0 ? (
          <EmptyState compact icon={<Archive size={20} aria-hidden="true" />} title={t('mods.backup.emptyTitle')} text={t('mods.backup.emptyText')} />
        ) : (
          <div className="backup-list" role="table" aria-label={t('mods.backup.title')}>
            {mods.backups.map((b) => {
              const otherFolder = backupGameDirMismatch(b, mods);
              return (
                <div className={cx('backup-row', otherFolder && 'is-other-dir')} role="row" key={b.id}>
                  <span className="backup-icon" aria-hidden="true">
                    <Archive size={15} />
                  </span>
                  <div className="backup-info">
                    <div className="backup-date">{formatDateTime(b.createdAt, locale, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>
                    <div className="backup-sub">
                      <span>{b.description}</span>
                      <span className="backup-sep">·</span>
                      <span className="mono dim">{b.id}</span>
                      {otherFolder && (
                        <Badge tone="warning" title={`${t('mods.backup.otherFolderHint')}${b.gameDir ? ` (${b.gameDir})` : ''} [game_dir_mismatch]`}>
                          {t('mods.backup.otherFolder')}
                        </Badge>
                      )}
                    </div>
                  </div>
                  <div className="backup-files">
                    {b.files.map((f) => (
                      <span className="file-chip mono" key={f}>
                        {f}
                      </span>
                    ))}
                  </div>
                  <span title={otherFolder ? `${t('mods.backup.otherFolderHint')}${b.gameDir ? ` (${b.gameDir})` : ''} [game_dir_mismatch]` : undefined}>
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={restoringId === b.id}
                      disabled={restoringId !== null || otherFolder}
                      onClick={() => restoreBackup(b.id, b.createdAt)}
                    >
                      {t('mods.backup.restore')}
                    </Button>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}

export default ModsView;
