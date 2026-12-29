import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Activity,
  BellRing,
  Check,
  CheckCircle2,
  CloudDownload,
  Database,
  Download,
  ExternalLink,
  FileClock,
  FolderOpen,
  Info,
  Keyboard,
  Languages,
  LifeBuoy,
  Loader2,
  Monitor,
  MonitorUp,
  Moon,
  Package,
  Palette,
  PlugZap,
  Power,
  RadioTower,
  RefreshCcw,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sun,
  Syringe,
  Terminal,
  Trash2,
  TriangleAlert,
  Upload,
  Webhook,
  XCircle,
} from 'lucide-react';
import type {
  AccentId,
  ApiConfig,
  ApiMode,
  BridgeState,
  Density,
  DiagnosticCheck,
  HudOptionsState,
  Locale,
  SystemCheckReport,
  SystemCheckStatus,
  ThemeMode,
  UpdateAssetInfo,
  UpdateConfig,
  UpdateState,
} from '@shared/contracts';
import { useAppStore } from '@renderer/store';
import { useT, useLocale, type TranslationKey } from '@renderer/i18n';
import { rpc } from '@renderer/lib/bridge';
import { formatBytes, formatDateTime, formatRelativeTime, formatShortStamp } from '@renderer/lib/format';
import {
  DEFAULT_UPDATE_CONFIG,
  UPDATE_INSTALL_HINT_KEYS,
  canCheckForUpdate,
  canDownloadUpdate,
  canInstallUpdate,
  checkUpdateFeedUrl,
  checkUpdateRepo,
  decideUpdateTextCommit,
  flushUpdateTextPatches,
  formatUpdateBytes,
  formatUpdatePercent,
  normalizeUpdateConfig,
  updateAssetKindLabelKey,
  updateErrorText,
  updateInstallBehaviourKey,
  updateInstallButtonKey,
  updateInstallConfirmBodyKey,
  updateInstallHintKind,
  updateInstallKindLabelKey,
  updateNotesText,
  updateProgressPercent,
  updateReleasesUrl,
  updateStateLabelKey,
  updateStateTone,
  type UpdateTextFieldDraft,
} from '@renderer/lib/update';
import { useClock } from '@renderer/lib/hooks';
import { BRIDGE_ALL_CAPS, BRIDGE_CAPABILITY_KEYS, EMPTY_BRIDGE_STATUS } from '@renderer/lib/live';
import { playChime } from '@renderer/lib/sound';
import {
  Badge,
  Button,
  Card,
  Field,
  Input,
  PageHeader,
  ProgressBar,
  SectionHeader,
  Segmented,
  Select,
  Toggle,
  copyText,
  cx,
  type BadgeTone,
} from '@renderer/components/ui';
import { LogoMark } from '@renderer/components/Logo';
import { REPORT_ISSUE_URL, buildIssueSummary } from '@renderer/lib/report';
import { normalizeFontScale } from '@renderer/lib/fontScale';
import { localizeBackendError } from '@renderer/lib/errors';

/** Text-size presets for Settings → Darstellung (values match config.theme.fontScale, 0.85–1.3). */
const FONT_SCALE_OPTIONS: { value: string; labelKey: TranslationKey; title: string }[] = [
  { value: '0.85', labelKey: 'settings.appearance.fontScaleSmall', title: '85 %' },
  { value: '1', labelKey: 'settings.appearance.fontScaleDefault', title: '100 %' },
  { value: '1.15', labelKey: 'settings.appearance.fontScaleLarge', title: '115 %' },
  { value: '1.3', labelKey: 'settings.appearance.fontScaleXl', title: '130 %' },
];

type SectionId = 'appearance' | 'notifications' | 'autostart' | 'api' | 'system' | 'updates' | 'data' | 'about';

const SECTIONS: { id: SectionId; labelKey: TranslationKey; icon: typeof Palette }[] = [
  { id: 'appearance', labelKey: 'settings.nav.appearance', icon: Palette },
  { id: 'notifications', labelKey: 'settings.nav.notifications', icon: BellRing },
  { id: 'autostart', labelKey: 'settings.nav.autostart', icon: Power },
  { id: 'api', labelKey: 'settings.nav.api', icon: PlugZap },
  { id: 'system', labelKey: 'settings.nav.system', icon: Monitor },
  { id: 'updates', labelKey: 'settings.nav.updates', icon: RefreshCcw },
  { id: 'data', labelKey: 'settings.nav.data', icon: Database },
  { id: 'about', labelKey: 'settings.nav.about', icon: Info },
];

const ACCENTS: { id: AccentId; labelKey: TranslationKey; descKey: TranslationKey }[] = [
  { id: 'gold', labelKey: 'settings.appearance.accent.gold', descKey: 'settings.appearance.accent.goldDesc' },
  { id: 'violet', labelKey: 'settings.appearance.accent.violet', descKey: 'settings.appearance.accent.violetDesc' },
  { id: 'crimson', labelKey: 'settings.appearance.accent.crimson', descKey: 'settings.appearance.accent.crimsonDesc' },
  { id: 'jade', labelKey: 'settings.appearance.accent.jade', descKey: 'settings.appearance.accent.jadeDesc' },
  { id: 'azure', labelKey: 'settings.appearance.accent.azure', descKey: 'settings.appearance.accent.azureDesc' },
];

const DIAG_LABEL: Record<string, TranslationKey> = {
  'game-install': 'diag.gameInstall',
  'game-executable': 'diag.gameExecutable',
  encryption: 'diag.encryption',
  'trade-kamadan': 'diag.tradeKamadan',
  'trade-ascalon': 'diag.tradeAscalon',
  refbridge: 'diag.refbridge',
  'mods-state': 'diag.modsState',
  'config-writable': 'diag.configWritable',
  autostart: 'diag.autostart',
};

const POLL_OPTIONS = [1000, 2000, 3000, 5000];

function SettingRow({ title, text, children, disabled }: { title: ReactNode; text?: ReactNode; children: ReactNode; disabled?: boolean }) {
  return (
    <div className={cx('setting-row', disabled && 'is-disabled')}>
      <div className="setting-row-text">
        <div className="setting-row-title">{title}</div>
        {text && <div className="setting-row-desc">{text}</div>}
      </div>
      <div className="setting-row-control">{children}</div>
    </div>
  );
}

/* ───────────────────────────── Appearance ───────────────────────────── */

function AppearanceSection({ updateConfig }: { updateConfig: (patch: Parameters<typeof rpc<'config:update'>>[1]) => Promise<void> }) {
  const t = useT();
  const config = useAppStore((s) => s.config);
  if (!config) return null;

  return (
    <>
      <Card>
        <SectionHeader title={t('settings.appearance.themeTitle')} subtitle={t('settings.appearance.themeSub')} icon={<Palette size={16} aria-hidden="true" />} />
        <SettingRow title={t('settings.appearance.modeTitle')} text={t('settings.appearance.modeText')}>
          <Segmented<ThemeMode>
            ariaLabel={t('settings.appearance.modeTitle')}
            value={config.theme.mode}
            onChange={(mode) => void updateConfig({ theme: { mode } })}
            options={[
              { value: 'dark', label: t('settings.appearance.modeDark'), icon: <Moon size={14} aria-hidden="true" /> },
              { value: 'light', label: t('settings.appearance.modeLight'), icon: <Sun size={14} aria-hidden="true" /> },
              { value: 'system', label: t('settings.appearance.modeSystem'), icon: <Monitor size={14} aria-hidden="true" /> },
            ]}
          />
        </SettingRow>
        <SettingRow title={t('settings.appearance.densityTitle')} text={t('settings.appearance.densityText')}>
          <Segmented<Density>
            ariaLabel={t('settings.appearance.densityTitle')}
            value={config.theme.density}
            onChange={(density) => void updateConfig({ theme: { density } })}
            options={[
              { value: 'comfortable', label: t('settings.appearance.densityComfortable') },
              { value: 'compact', label: t('settings.appearance.densityCompact') },
            ]}
          />
        </SettingRow>
        <SettingRow title={t('settings.appearance.fontScaleTitle')} text={t('settings.appearance.fontScaleText')}>
          <Segmented<string>
            testId="font-scale"
            ariaLabel={t('settings.appearance.fontScaleTitle')}
            value={String(normalizeFontScale(config.theme.fontScale))}
            onChange={(value) => void updateConfig({ theme: { fontScale: Number(value) } })}
            options={FONT_SCALE_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey), title: o.title }))}
          />
        </SettingRow>
        <SettingRow title={t('settings.appearance.languageTitle')} text={t('settings.appearance.languageText')}>
          <Segmented<Locale>
            ariaLabel={t('settings.appearance.languageTitle')}
            value={config.locale}
            onChange={(locale) => void updateConfig({ locale })}
            options={[
              { value: 'de', label: 'Deutsch', icon: <Languages size={14} aria-hidden="true" /> },
              { value: 'en', label: 'English', icon: <Languages size={14} aria-hidden="true" /> },
            ]}
          />
        </SettingRow>
      </Card>

      <Card>
        <SectionHeader title={t('settings.appearance.accentTitle')} subtitle={t('settings.appearance.accentSub')} icon={<Palette size={16} aria-hidden="true" />} />
        <div className="accent-grid" role="group" aria-label={t('settings.appearance.accentTitle')}>
          {ACCENTS.map((a) => {
            const active = config.theme.accent === a.id;
            return (
              <button
                key={a.id}
                type="button"
                className={cx('accent-card', `swatch-${a.id}`, active && 'is-active')}
                aria-pressed={active}
                onClick={() => void updateConfig({ theme: { accent: a.id } })}
              >
                <span className="accent-preview" aria-hidden="true">
                  <span className="accent-preview-ring" />
                  <span className="accent-preview-dot" />
                  {active && (
                    <span className="accent-preview-check">
                      <Check size={13} />
                    </span>
                  )}
                </span>
                <span className="accent-name">{t(a.labelKey)}</span>
                <span className="accent-desc">{t(a.descKey)}</span>
              </button>
            );
          })}
        </div>
        <div className="settings-hint">
          <Info size={14} aria-hidden="true" /> {t('settings.appearance.accentHint')}
        </div>
      </Card>

      <Card className="shortcuts-card">
        <SectionHeader title={t('settings.shortcuts.title')} subtitle={t('settings.shortcuts.sub')} icon={<Keyboard size={16} aria-hidden="true" />} />
        <ul className="shortcut-list" aria-label={t('settings.shortcuts.title')}>
          {SHORTCUT_DEFS.map((s) => (
            <li key={s.id} className="shortcut-row" data-shortcut={s.id}>
              <span className="shortcut-keys">
                {s.keys.map((k, i) => (
                  <Fragment key={`${s.id}-${i}`}>
                    {i > 0 && (
                      <span className="shortcut-joiner" aria-hidden="true">
                        {s.joiner}
                      </span>
                    )}
                    <kbd className="kbd shortcut-kbd">{t(k)}</kbd>
                  </Fragment>
                ))}
              </span>
              <span className="shortcut-desc">{t(s.descKey)}</span>
            </li>
          ))}
        </ul>
        <div className="settings-hint">
          <Info size={14} aria-hidden="true" /> {t('settings.shortcuts.hint')}
        </div>
      </Card>
    </>
  );
}

/**
 * Real keyboard shortcuts implemented in the renderer (kept in sync with App.tsx, CommandPalette.tsx,
 * Modal.tsx, BuildsView.tsx, WikiView.tsx, GameView.tsx, TradeView.tsx and SettingsView.tsx).
 * `keys` are i18n keys so the modifier label follows the locale (Strg / Ctrl).
 */
const SHORTCUT_DEFS: { id: string; keys: TranslationKey[]; joiner: string; descKey: TranslationKey }[] = [
  { id: 'palette', keys: ['settings.shortcuts.keyMod', 'settings.shortcuts.keyK'], joiner: '+', descKey: 'settings.shortcuts.palette' },
  { id: 'palette-nav', keys: ['settings.shortcuts.keyUp', 'settings.shortcuts.keyDown'], joiner: '/', descKey: 'settings.shortcuts.paletteNav' },
  { id: 'palette-run', keys: ['settings.shortcuts.keyEnter'], joiner: '+', descKey: 'settings.shortcuts.paletteRun' },
  { id: 'close', keys: ['settings.shortcuts.keyEsc'], joiner: '+', descKey: 'settings.shortcuts.close' },
  { id: 'tags-add', keys: ['settings.shortcuts.keyEnter'], joiner: '+', descKey: 'settings.shortcuts.tagsAdd' },
  { id: 'tags-remove', keys: ['settings.shortcuts.keyBackspace'], joiner: '+', descKey: 'settings.shortcuts.tagsRemove' },
  { id: 'wiki-search', keys: ['settings.shortcuts.keyEnter'], joiner: '+', descKey: 'settings.shortcuts.wikiSearch' },
  { id: 'field-save', keys: ['settings.shortcuts.keyEnter'], joiner: '+', descKey: 'settings.shortcuts.fieldSave' },
];

/* ───────────────────────────── Notifications ───────────────────────────── */

function NotificationsSection({
  updateConfig,
}: {
  updateConfig: (patch: Parameters<typeof rpc<'config:update'>>[1]) => Promise<void>;
}) {
  const t = useT();
  const config = useAppStore((s) => s.config);
  const secrets = useAppStore((s) => s.secrets);
  const setSecrets = useAppStore((s) => s.setSecrets);
  const pushToast = useAppStore((s) => s.pushToast);
  const [webhook, setWebhook] = useState('');
  const [webhookBusy, setWebhookBusy] = useState(false);
  const [webhookError, setWebhookError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  if (!config) return null;
  const n = config.notifications;
  const hasWebhook = secrets.discordWebhook || config.discord.hasWebhook;

  const commitQuietTime = (key: 'quietFrom' | 'quietTo', value: string) => {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return;
    if (n[key] === value) return;
    void updateConfig({ notifications: { [key]: value } });
  };

  const saveWebhook = async () => {
    const value = webhook.trim();
    if (!value || webhookBusy) return;
    if (!/^https:\/\/(discord(app)?\.com|ptb\.discord\.com|canary\.discord\.com)\/api\/webhooks\//i.test(value)) {
      setWebhookError(t('settings.notif.webhookInvalid'));
      return;
    }
    setWebhookError(null);
    setWebhookBusy(true);
    try {
      const status = await rpc('secrets:set', { key: 'discordWebhook', value });
      setSecrets(status);
      setWebhook('');
      pushToast({ kind: 'success', title: t('settings.notif.webhookSaved') });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setWebhookBusy(false);
    }
  };

  const clearWebhook = async () => {
    if (webhookBusy) return;
    setWebhookBusy(true);
    try {
      const status = await rpc('secrets:set', { key: 'discordWebhook', value: null });
      setSecrets(status);
      setWebhook('');
      setWebhookError(null);
      pushToast({ kind: 'success', title: t('settings.notif.webhookRemoved') });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setWebhookBusy(false);
    }
  };

  const sendTest = async () => {
    if (testing) return;
    setTesting(true);
    try {
      await rpc('notifications:test', { title: t('settings.notif.testTitle'), body: t('settings.notif.testBody') });
      if (n.sound) playChime();
      pushToast({ kind: 'success', title: t('settings.notif.testSent') });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <>
      <Card>
        <SectionHeader title={t('settings.notif.title')} subtitle={t('settings.notif.sub')} icon={<BellRing size={16} aria-hidden="true" />} />
        <SettingRow title={t('settings.notif.desktopTitle')} text={t('settings.notif.desktopText')}>
          <Toggle checked={n.desktop} onChange={(desktop) => void updateConfig({ notifications: { desktop } })} label={t('settings.notif.desktopTitle')} hideLabel />
        </SettingRow>
        <SettingRow title={t('settings.notif.soundTitle')} text={t('settings.notif.soundText')}>
          <Toggle checked={n.sound} onChange={(sound) => void updateConfig({ notifications: { sound } })} label={t('settings.notif.soundTitle')} hideLabel />
        </SettingRow>
        <SettingRow title={t('settings.notif.quietTitle')} text={t('settings.notif.quietText')}>
          <Toggle
            checked={n.quietHoursEnabled}
            onChange={(quietHoursEnabled) => void updateConfig({ notifications: { quietHoursEnabled } })}
            label={t('settings.notif.quietTitle')}
            hideLabel
          />
        </SettingRow>
        <div className={cx('quiet-hours', !n.quietHoursEnabled && 'is-disabled')}>
          <div className="quiet-field">
            <label htmlFor="quiet-from" className="field-label">
              {t('settings.notif.quietFrom')}
            </label>
            <input
              id="quiet-from"
              type="time"
              className="input time-input mono"
              value={n.quietFrom}
              disabled={!n.quietHoursEnabled}
              onChange={(e) => commitQuietTime('quietFrom', e.target.value)}
            />
          </div>
          <span className="quiet-dash" aria-hidden="true">
            –
          </span>
          <div className="quiet-field">
            <label htmlFor="quiet-to" className="field-label">
              {t('settings.notif.quietTo')}
            </label>
            <input
              id="quiet-to"
              type="time"
              className="input time-input mono"
              value={n.quietTo}
              disabled={!n.quietHoursEnabled}
              onChange={(e) => commitQuietTime('quietTo', e.target.value)}
            />
          </div>
          <span className="quiet-hint tiny dim">{t('settings.notif.quietHint')}</span>
        </div>
        <div className="settings-test-row">
          <Button variant="secondary" icon={<BellRing size={15} aria-hidden="true" />} loading={testing} onClick={() => void sendTest()}>
            {t('settings.notif.test')}
          </Button>
          <span className="tiny dim">{t('settings.notif.testHint')}</span>
        </div>
      </Card>

      <Card>
        <SectionHeader
          title={t('settings.notif.discordTitle')}
          subtitle={t('settings.notif.discordSub')}
          icon={<Webhook size={16} aria-hidden="true" />}
          actions={
            <Badge tone={hasWebhook ? 'success' : 'neutral'} dot>
              {hasWebhook ? t('settings.notif.webhookSet') : t('settings.notif.webhookNotSet')}
            </Badge>
          }
        />
        <div className="discord-grid">
          <SettingRow title={t('settings.notif.discordEnableTitle')} text={t('settings.notif.discordEnableText')} disabled={!hasWebhook}>
            <Toggle
              checked={config.discord.enabled}
              onChange={(enabled) => void updateConfig({ discord: { enabled } })}
              label={t('settings.notif.discordEnableTitle')}
              disabled={!hasWebhook}
              hideLabel
            />
          </SettingRow>
          {!hasWebhook && config.discord.enabled && (
            <div className="inline-error">
              <TriangleAlert size={13} aria-hidden="true" /> {t('settings.notif.discordNoWebhook')}
            </div>
          )}
        </div>
        <Field label={t('settings.notif.webhookLabel')} htmlFor="discord-webhook" hint={t('settings.notif.webhookHint')}>
          <div className="webhook-row">
            <Input
              id="discord-webhook"
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              value={webhook}
              invalid={!!webhookError}
              placeholder={hasWebhook ? t('settings.notif.webhookPlaceholderSet') : t('settings.notif.webhookPlaceholder')}
              onChange={(e) => {
                setWebhook(e.target.value);
                setWebhookError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void saveWebhook();
              }}
              icon={<Webhook size={15} aria-hidden="true" />}
            />
            <Button variant="primary" icon={<Save size={15} aria-hidden="true" />} loading={webhookBusy} disabled={!webhook.trim()} onClick={() => void saveWebhook()}>
              {t('settings.notif.webhookSave')}
            </Button>
            {hasWebhook && (
              <Button variant="ghost" icon={<Trash2 size={15} aria-hidden="true" />} disabled={webhookBusy} onClick={() => void clearWebhook()}>
                {t('settings.notif.webhookRemove')}
              </Button>
            )}
          </div>
        </Field>
        {webhookError && (
          <div className="inline-error" role="alert">
            <TriangleAlert size={13} aria-hidden="true" /> {webhookError}
          </div>
        )}
        <div className="settings-hint">
          <ShieldCheck size={14} aria-hidden="true" />{' '}
          {secrets.encryptionAvailable ? t('settings.notif.webhookEncrypted') : t('settings.notif.webhookNoEncryption')}
        </div>
      </Card>
    </>
  );
}

/* ───────────────────────────── Autostart ───────────────────────────── */

function AutostartSection() {
  const t = useT();
  const pushToast = useAppStore((s) => s.pushToast);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await rpc('autostart:get');
      setEnabled(res);
    } catch {
      setEnabled(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (next: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const actual = await rpc('autostart:set', { enabled: next });
      setEnabled(actual);
      pushToast({ kind: actual === next ? 'success' : 'warning', title: actual ? t('settings.autostart.enabledToast') : t('settings.autostart.disabledToast') });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <SectionHeader title={t('settings.autostart.title')} subtitle={t('settings.autostart.sub')} icon={<Power size={16} aria-hidden="true" />} />
      <SettingRow title={t('settings.autostart.toggleTitle')} text={t('settings.autostart.toggleText')}>
        {enabled === null ? (
          <Loader2 size={16} className="spin dim" aria-label={t('common.loading')} />
        ) : (
          <Toggle checked={enabled} onChange={(next) => void toggle(next)} label={t('settings.autostart.toggleTitle')} disabled={busy} hideLabel />
        )}
      </SettingRow>
      <div className="settings-hint">
        <Info size={14} aria-hidden="true" /> {t('settings.autostart.hint')}
      </div>
    </Card>
  );
}

/* ───────────────────────────── Eigene API (ReforgedBridge) ───────────────────────────── */

const API_MODES: ApiMode[] = ['bridge', 'off'];

function bridgeInjectErrorText(raw: string, t: (k: TranslationKey) => string): string {
  if (/disabled|mode|deaktiv/i.test(raw)) return t('settings.api.injectDisabled');
  if (/no[_ ]?(game|process|gw)|not[_ ]?running|kein|gw\.exe|läuft nicht|not found/i.test(raw)) return t('settings.api.injectNoGame');
  return raw || t('common.unknownError');
}

/** Numeric input with local draft, debounced commit while in range and clamp-on-blur. */
function ClampedNumberField({
  id,
  label,
  hint,
  value,
  min,
  max,
  suffix,
  disabled,
  onCommit,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  value: number;
  min: number;
  max: number;
  suffix?: ReactNode;
  disabled?: boolean;
  onCommit: (next: number) => void;
}) {
  const [text, setText] = useState(String(value));
  const [focused, setFocused] = useState(false);
  const timer = useRef<number | null>(null);
  const committed = useRef(value);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  useEffect(() => {
    committed.current = value;
    if (!focused) setText(String(value));
  }, [value, focused]);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  const clearTimer = () => {
    if (timer.current) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  };

  const pushValue = (next: number) => {
    if (next === committed.current) return;
    committed.current = next;
    onCommitRef.current(next);
  };

  const handleChange = (raw: string) => {
    const digits = raw.replace(/[^\d]/g, '').slice(0, 6);
    setText(digits);
    clearTimer();
    const parsed = Number.parseInt(digits, 10);
    if (!Number.isFinite(parsed)) return;
    timer.current = window.setTimeout(() => {
      // Debounced commit only once the typed value is inside the valid range; out-of-range waits for blur.
      if (parsed >= min && parsed <= max) pushValue(parsed);
    }, 650);
  };

  const handleBlur = () => {
    setFocused(false);
    clearTimer();
    const parsed = Number.parseInt(text, 10);
    const next = Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : committed.current;
    setText(String(next));
    pushValue(next);
  };

  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <Input
        id={id}
        mono
        type="text"
        inputMode="numeric"
        autoComplete="off"
        value={text}
        disabled={disabled}
        wrapClassName="api-number-input"
        suffix={suffix ? <span className="api-input-suffix tiny dim">{suffix}</span> : undefined}
        onFocus={() => setFocused(true)}
        onChange={(e) => handleChange(e.target.value)}
        onBlur={handleBlur}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
    </Field>
  );
}

/* ───────────────────────────── Focus-HUD options (own API section) ───────────────────────────── */

const HUD_OPACITY_MIN = 0.3;
const HUD_OPACITY_MAX = 1;
const HUD_OPACITY_STEP = 0.05;
const HUD_OPACITY_DEBOUNCE_MS = 250;

/** Mirrors backend clamping: 0.3–1.0, rounded to 2 decimals. */
function clampHudOpacity(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.round(Math.min(HUD_OPACITY_MAX, Math.max(HUD_OPACITY_MIN, value)) * 100) / 100;
}

/**
 * Focus-HUD settings (opacity, click-through, position). Loaded from `hud:getOptions` on mount and
 * changed through `hud:setOptions` / `hud:resetPosition` (the HUD itself has no controls when
 * click-through is active). Keeps the store config's window.hud* mirror in sync.
 */
function HudOptionsCard() {
  const t = useT();
  const pushToast = useAppStore((s) => s.pushToast);
  const [hud, setHud] = useState<HudOptionsState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draftOpacity, setDraftOpacity] = useState<number | null>(null);
  const [clickBusy, setClickBusy] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const opacityTimer = useRef<number | null>(null);
  const pendingOpacity = useRef<number | null>(null);

  const syncConfigFromHud = useCallback((state: HudOptionsState) => {
    const cfg = useAppStore.getState().config;
    if (!cfg) return;
    useAppStore.getState().setConfig({
      ...cfg,
      window: {
        ...cfg.window,
        hudOpacity: state.opacity,
        hudClickThrough: state.clickThrough,
        hudBounds: state.bounds,
      },
    });
  }, []);

  const loadHud = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await rpc('hud:getOptions');
      setHud(res);
      setDraftOpacity(null);
      syncConfigFromHud(res);
    } catch (err) {
      setLoadError(localizeBackendError(err, t));
    } finally {
      setLoading(false);
    }
  }, [syncConfigFromHud]);

  useEffect(() => {
    void loadHud();
    return () => {
      if (opacityTimer.current !== null) window.clearTimeout(opacityTimer.current);
      opacityTimer.current = null;
    };
  }, [loadHud]);

  const commitOpacity = useCallback(
    async (value: number) => {
      try {
        const res = await rpc('hud:setOptions', { opacity: value });
        setHud(res);
        syncConfigFromHud(res);
        // Snap the slider to the server-clamped value unless newer input is already pending.
        if (pendingOpacity.current === null && opacityTimer.current === null) setDraftOpacity(null);
      } catch (err) {
        // Revert to the last known state (undefined draft → hud.opacity) and surface the error.
        if (pendingOpacity.current === null) setDraftOpacity(null);
        pushToast({ kind: 'error', title: t('settings.hud.saveFailed'), message: localizeBackendError(err, t) });
      }
    },
    [pushToast, syncConfigFromHud, t],
  );

  const onOpacityInput = (raw: string) => {
    const value = clampHudOpacity(Number(raw));
    setDraftOpacity(value);
    pendingOpacity.current = value;
    if (opacityTimer.current !== null) window.clearTimeout(opacityTimer.current);
    opacityTimer.current = window.setTimeout(() => {
      opacityTimer.current = null;
      const next = pendingOpacity.current;
      pendingOpacity.current = null;
      if (next !== null) void commitOpacity(next);
    }, HUD_OPACITY_DEBOUNCE_MS);
  };

  const toggleClickThrough = async (next: boolean) => {
    if (clickBusy) return;
    setClickBusy(true);
    try {
      const res = await rpc('hud:setOptions', { clickThrough: next });
      setHud(res);
      syncConfigFromHud(res);
    } catch (err) {
      pushToast({ kind: 'error', title: t('settings.hud.saveFailed'), message: localizeBackendError(err, t) });
    } finally {
      setClickBusy(false);
    }
  };

  const resetPosition = async () => {
    if (resetBusy) return;
    setResetBusy(true);
    try {
      const res = await rpc('hud:resetPosition');
      setHud(res);
      syncConfigFromHud(res);
      pushToast({ kind: 'success', title: t('settings.hud.resetDone') });
    } catch (err) {
      pushToast({ kind: 'error', title: t('settings.hud.resetFailed'), message: localizeBackendError(err, t) });
    } finally {
      setResetBusy(false);
    }
  };

  const opacity = clampHudOpacity(draftOpacity ?? hud?.opacity ?? 1);
  const opacityPct = `${Math.round(opacity * 100)} %`;

  return (
    <Card className="hud-options-card">
      <SectionHeader
        title={t('settings.hud.title')}
        subtitle={t('settings.hud.sub')}
        icon={<MonitorUp size={16} aria-hidden="true" />}
        actions={
          hud ? (
            <Badge tone={hud.open ? 'success' : 'neutral'} dot>
              {hud.open ? t('settings.hud.stateOpen') : t('settings.hud.stateClosed')}
            </Badge>
          ) : undefined
        }
      />
      {loading && !hud ? (
        <div className="settings-empty-line">{t('common.loading')}</div>
      ) : !hud && loadError ? (
        <div className="callout callout-warning hud-options-error" role="alert">
          <TriangleAlert size={15} aria-hidden="true" />
          <div className="grow">
            <div className="callout-title">{t('settings.hud.loadFailed')}</div>
            <div className="callout-text">{loadError}</div>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void loadHud()}>
            {t('settings.hud.retry')}
          </Button>
        </div>
      ) : hud ? (
        <>
          <div className="hud-option">
            <div className="hud-option-head">
              <label htmlFor="hud-opacity" className="hud-option-label">
                {t('settings.hud.opacityTitle')}
              </label>
              <span className="mono hud-option-value" data-testid="hud-opacity-value">
                {opacityPct}
              </span>
            </div>
            <input
              id="hud-opacity"
              data-testid="hud-opacity"
              className="hud-slider"
              type="range"
              min={HUD_OPACITY_MIN}
              max={HUD_OPACITY_MAX}
              step={HUD_OPACITY_STEP}
              value={opacity}
              aria-label={t('settings.hud.opacityTitle')}
              onChange={(e) => onOpacityInput(e.target.value)}
            />
            <div className="hud-option-hint">{t('settings.hud.opacityHint')}</div>
          </div>
          <SettingRow title={t('settings.hud.clickThroughTitle')} text={t('settings.hud.clickThroughText')}>
            <Toggle
              testId="hud-clickthrough"
              checked={hud.clickThrough}
              onChange={(next) => void toggleClickThrough(next)}
              label={t('settings.hud.clickThroughTitle')}
              disabled={clickBusy}
              hideLabel
            />
          </SettingRow>
          <SettingRow
            title={t('settings.hud.positionTitle')}
            text={
              hud.bounds
                ? t('settings.hud.positionBounds', {
                    x: hud.bounds.x,
                    y: hud.bounds.y,
                    width: hud.bounds.width,
                    height: hud.bounds.height,
                  })
                : t('settings.hud.positionAuto')
            }
          >
            <Button
              variant="secondary"
              size="sm"
              icon={<MonitorUp size={14} aria-hidden="true" />}
              loading={resetBusy}
              disabled={resetBusy}
              data-testid="hud-reset-position"
              onClick={() => void resetPosition()}
            >
              {t('settings.hud.resetPosition')}
            </Button>
          </SettingRow>
        </>
      ) : null}
    </Card>
  );
}

function ApiSection({ updateConfig }: { updateConfig: (patch: Parameters<typeof rpc<'config:update'>>[1]) => Promise<void> }) {
  const t = useT();
  const locale = useLocale();
  const clock = useClock();
  const config = useAppStore((s) => s.config);
  const bridge = useAppStore((s) => s.bridge);
  const gameStatus = useAppStore((s) => s.gameStatus);
  const navigate = useAppStore((s) => s.navigate);
  const setBridgeSnapshot = useAppStore((s) => s.setBridgeSnapshot);
  const pushToast = useAppStore((s) => s.pushToast);
  const [injecting, setInjecting] = useState(false);
  const [rescanning, setRescanning] = useState(false);

  const pollOptions = useMemo(() => {
    const base = POLL_OPTIONS.slice();
    const cur = config?.api.bridge.pollIntervalMs ?? 1000;
    if (!base.includes(cur)) base.push(cur);
    return base.sort((a, b) => a - b);
  }, [config?.api.bridge.pollIntervalMs]);

  if (!config) return null;
  const api = config.api;
  const b = api.bridge;
  const status = bridge?.status ?? EMPTY_BRIDGE_STATUS;
  const modeAllowsBridge = api.mode === 'bridge';
  const bridgeActive = modeAllowsBridge && b.enabled;
  const hudOpen = config.window.hudOpen ?? false;
  const state: BridgeState = status.state;
  // When the bridge is disabled (toggle or current mode) ignore any stale "connected" data from an old snapshot.
  const visibleStatus = bridgeActive ? status : null;
  const caps = visibleStatus?.capabilities ?? [];
  const orderedCaps = [...BRIDGE_ALL_CAPS.filter((c) => caps.includes(c)), ...caps.filter((c) => !BRIDGE_ALL_CAPS.includes(c))];
  const running = gameStatus.state === 'running';

  /** All API updates send the full `api` subtree built from the latest config state. */
  const patchApi = (patch: Partial<ApiConfig>, bridgePatch?: Partial<ApiConfig['bridge']>) => {
    const latest = useAppStore.getState().config?.api ?? api;
    const next: ApiConfig = {
      ...latest,
      ...patch,
      bridge: { ...latest.bridge, ...(bridgePatch ?? {}) },
    };
    void updateConfig({ api: next });
  };

  const refreshSnapshot = () => {
    rpc('bridge:getSnapshot')
      .then((snap) => useAppStore.getState().setBridgeSnapshot(snap))
      .catch(() => undefined);
  };

  const inject = async () => {
    if (injecting) return;
    setInjecting(true);
    try {
      const res = await rpc('bridge:inject');
      if (res.ok) {
        pushToast({ kind: 'success', title: t('settings.api.injectOk') });
      } else {
        pushToast({ kind: 'error', title: t('settings.api.injectFailed'), message: bridgeInjectErrorText(res.error ?? '', t) });
      }
      refreshSnapshot();
      window.setTimeout(refreshSnapshot, 1500);
    } catch (err) {
      pushToast({ kind: 'error', title: t('settings.api.injectFailed'), message: localizeBackendError(err, t) });
    } finally {
      setInjecting(false);
    }
  };

  const rescan = async () => {
    if (rescanning) return;
    setRescanning(true);
    try {
      const snap = await rpc('bridge:rescan');
      setBridgeSnapshot(snap);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setRescanning(false);
    }
  };

  const stateMeta: Record<BridgeState, { tone: BadgeTone; label: string }> = {
    connected: { tone: 'success', label: t('settings.api.state.connected') },
    scanning: { tone: 'warning', label: t('settings.api.state.scanning') },
    unavailable: { tone: 'neutral', label: t('settings.api.state.unavailable') },
    error: { tone: 'danger', label: t('settings.api.state.error') },
  };
  const stateBadge: { tone: BadgeTone; label: string } = bridgeActive
    ? stateMeta[state]
    : { tone: 'neutral', label: t('status.liveDisabled') };

  return (
    <>
      <Card>
        <SectionHeader
          title={t('settings.api.title')}
          subtitle={t('settings.api.sub')}
          icon={<PlugZap size={16} aria-hidden="true" />}
          actions={
            <Button variant="ghost" size="sm" icon={<ExternalLink size={14} aria-hidden="true" />} onClick={() => navigate('live')}>
              {t('settings.api.openLive')}
            </Button>
          }
        />
        <SettingRow title={t('settings.api.modeTitle')} text={t('settings.api.modeText')}>
          <Segmented<ApiMode>
            ariaLabel={t('settings.api.modeTitle')}
            value={api.mode}
            onChange={(mode) => patchApi({ mode })}
            options={API_MODES.map((m) => ({ value: m, label: t(`settings.api.mode.${m}` as TranslationKey) }))}
          />
        </SettingRow>
        <div className="api-mode-desc">
          <Info size={13} aria-hidden="true" />
          <span>{t(`settings.api.modeDesc.${api.mode}` as TranslationKey)}</span>
        </div>
        <SettingRow title={t('settings.api.hudTitle')} text={t('settings.api.hudText')}>
          <div className="row gap-3">
            {hudOpen && <Badge tone="success" dot>{t('settings.api.hudOpen')}</Badge>}
            <Toggle
              checked={hudOpen}
              onChange={(hudOpenNext) => void updateConfig({ window: { hudOpen: hudOpenNext } })}
              label={t('settings.api.hudTitle')}
              hideLabel
            />
          </div>
        </SettingRow>
      </Card>

      <Card>
        <SectionHeader
          title={t('settings.api.bridgeTitle')}
          subtitle={t('settings.api.bridgeSub')}
          icon={<RadioTower size={16} aria-hidden="true" />}
          actions={
            <Badge tone={bridgeActive ? 'success' : 'neutral'} dot>
              {bridgeActive ? t('live.health.stateActive') : t('status.liveDisabled')}
            </Badge>
          }
        />
        <SettingRow title={t('settings.api.enabledTitle')} text={t('settings.api.enabledText')}>
          <Toggle checked={b.enabled} onChange={(enabled) => patchApi({}, { enabled })} label={t('settings.api.enabledTitle')} hideLabel />
        </SettingRow>
        <SettingRow title={t('settings.api.injectTitle')} text={t('settings.api.injectText')} disabled={!modeAllowsBridge || !b.enabled}>
          <Toggle
            checked={b.injectOnLaunch}
            onChange={(injectOnLaunch) => patchApi({}, { injectOnLaunch })}
            label={t('settings.api.injectTitle')}
            disabled={!modeAllowsBridge || !b.enabled}
            hideLabel
          />
        </SettingRow>
        <SettingRow title={t('settings.api.pollTitle')} text={t('settings.api.pollText')}>
          <Select
            aria-label={t('settings.api.pollTitle')}
            value={String(b.pollIntervalMs)}
            onChange={(e) => patchApi({}, { pollIntervalMs: Math.max(1000, Math.min(10000, Number(e.target.value) || 1000)) })}
          >
            {pollOptions.map((ms) => (
              <option key={ms} value={ms}>
                {t('settings.api.pollOption', { seconds: ms / 1000 })}
              </option>
            ))}
          </Select>
        </SettingRow>

        <div className="api-number-grid">
          <ClampedNumberField
            id="api-entity-range"
            label={t('settings.api.rangeTitle')}
            hint={t('settings.api.rangeText')}
            value={b.entityRange}
            min={200}
            max={5000}
            suffix={t('settings.api.unitMeters')}
            onCommit={(entityRange) => patchApi({}, { entityRange })}
          />
          <ClampedNumberField
            id="api-max-entities"
            label={t('settings.api.maxTitle')}
            hint={t('settings.api.maxText')}
            value={b.maxEntities}
            min={10}
            max={500}
            suffix={t('settings.api.unitCount')}
            onCommit={(maxEntities) => patchApi({}, { maxEntities })}
          />
        </div>
        <div className="settings-hint">
          <Info size={14} aria-hidden="true" /> {t('settings.api.clampHint')}
        </div>
      </Card>

      <Card>
        <SectionHeader
          title={t('settings.api.statusTitle')}
          subtitle={t('settings.api.statusSub')}
          icon={<Activity size={16} aria-hidden="true" />}
          actions={
            <Badge tone={stateBadge.tone} dot>
              {stateBadge.label}
            </Badge>
          }
        />
        {bridgeActive && status.error && (
          <div className="inline-error" role="alert">
            <TriangleAlert size={13} aria-hidden="true" /> {status.error}
          </div>
        )}
        {!bridgeActive && (
          <div className="api-disabled-note" role="status">
            <Info size={14} aria-hidden="true" />
            <span>{t(modeAllowsBridge ? 'settings.api.bridgeOffNote' : 'settings.api.bridgeDisabledNote')}</span>
          </div>
        )}
        <dl className="api-status-grid">
          <div>
            <dt>{t('settings.api.port')}</dt>
            <dd className="mono">{visibleStatus?.port ?? '–'}</dd>
          </div>
          <div>
            <dt>{t('settings.api.bridgeVersion')}</dt>
            <dd className="mono">{visibleStatus?.bridgeVersion ?? '–'}</dd>
          </div>
          <div>
            <dt>{t('settings.api.gwcaVersion')}</dt>
            <dd className="mono">{visibleStatus?.gwcaVersion ?? '–'}</dd>
          </div>
          <div>
            <dt>{t('settings.api.pid')}</dt>
            <dd className="mono">{visibleStatus?.pid ?? '–'}</dd>
          </div>
          <div>
            <dt>{t('settings.api.protocol')}</dt>
            <dd className="mono">{visibleStatus && visibleStatus.protocol !== null ? `v${visibleStatus.protocol}` : '–'}</dd>
          </div>
          <div>
            <dt>{t('settings.api.lastChecked')}</dt>
            <dd>{status.lastCheckedAt ? formatRelativeTime(status.lastCheckedAt, locale, clock) : '–'}</dd>
          </div>
        </dl>
        <div className="api-caps">
          <span className="eyebrow">{t('settings.api.capabilities')}</span>
          <div className="live-caps-list">
            {!bridgeActive ? (
              <span className="tiny dim">–</span>
            ) : orderedCaps.length === 0 ? (
              <span className="tiny dim">{t('settings.api.noCaps')}</span>
            ) : (
              orderedCaps.map((c) => (
                <span key={c} className="cap-chip" title={c}>
                  {BRIDGE_ALL_CAPS.includes(c) ? t(BRIDGE_CAPABILITY_KEYS[c]) : c}
                </span>
              ))
            )}
          </div>
        </div>
        <div className="api-status-actions">
          <div className="api-status-game">
            <span className={cx('status-dot-wrap', running ? 'tone-success' : 'tone-neutral')} aria-hidden="true">
              <span className="status-dot" />
            </span>
            <span>{running ? t('settings.api.gameRunning', { pid: gameStatus.pid ?? '–' }) : t('settings.api.gameNotRunning')}</span>
          </div>
          <span className="grow" />
          <Button
            variant="secondary"
            icon={<Syringe size={15} aria-hidden="true" />}
            loading={injecting}
            disabled={!bridgeActive || injecting}
            onClick={() => void inject()}
          >
            {t('settings.api.inject')}
          </Button>
          <Button
            variant="secondary"
            icon={<RefreshCw size={15} className={cx((rescanning || (bridgeActive && state === 'scanning')) && 'spin')} aria-hidden="true" />}
            loading={rescanning}
            disabled={!bridgeActive}
            onClick={() => void rescan()}
          >
            {t('settings.api.rescan')}
          </Button>
        </div>
        <div className="settings-hint">
          <Info size={14} aria-hidden="true" /> {t('settings.api.hint')}
        </div>
      </Card>

      <HudOptionsCard />
    </>
  );
}

/* ───────────────────────────── System & diagnostics package ───────────────────────────── */

const SYSTEM_CHECK_META: Record<SystemCheckStatus, { tone: BadgeTone; icon: typeof CheckCircle2 }> = {
  ok: { tone: 'success', icon: CheckCircle2 },
  warn: { tone: 'warning', icon: TriangleAlert },
  error: { tone: 'danger', icon: XCircle },
  info: { tone: 'neutral', icon: Info },
};

/** Shared "Diagnose-Paket exportieren" action (Settings → System and Settings → Data → Diagnose). */
function useDiagnosticsExport() {
  const t = useT();
  const locale = useLocale();
  const pushToast = useAppStore((s) => s.pushToast);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await rpc('diagnostics:exportPackage');
      if (res.ok) {
        const parts: string[] = [];
        if (res.path) parts.push(res.path);
        if (typeof res.bytes === 'number' && Number.isFinite(res.bytes)) parts.push(formatBytes(res.bytes, locale));
        if (Array.isArray(res.entries) && res.entries.length > 0) parts.push(t('settings.diag.exportEntries', { count: res.entries.length }));
        pushToast({ kind: 'success', title: t('settings.diag.exportDone'), message: parts.join(' · ') || undefined });
      } else if (!res.canceled) {
        // Canceled save dialogs stay silent; real errors surface as an error toast.
        pushToast({
        kind: 'error',
        title: t('settings.diag.exportFailed'),
        message: res.error ? localizeBackendError(res.error, t) : t('common.unknownError'),
      });
      }
    } catch (err) {
      pushToast({ kind: 'error', title: t('settings.diag.exportFailed'), message: localizeBackendError(err, t) });
    } finally {
      setBusy(false);
    }
  }, [busy, locale, pushToast, t]);
  return { busy, run };
}

/**
 * "Problem melden": creates the redacted diagnostics ZIP, copies a concise redacted summary
 * (app version, OS, timestamp, ZIP path — no secrets) to the clipboard and offers to open a
 * pre-filled-free GitHub issue page externally. Nothing is uploaded automatically.
 */
function useReportIssue() {
  const t = useT();
  const pushToast = useAppStore((s) => s.pushToast);
  const openConfirm = useAppStore((s) => s.openConfirm);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await rpc('diagnostics:exportPackage');
      if (!res.ok) {
        if (!res.canceled) pushToast({ kind: 'error', title: t('settings.report.failed'), message: res.error ?? t('common.unknownError') });
        return;
      }
      const info = useAppStore.getState().info;
      const summary = buildIssueSummary({
        appVersion: info?.version ?? '–',
        platform: info?.platform ?? 'unknown',
        electron: info?.electron ?? null,
        generatedAt: new Date().toISOString(),
        packagePath: res.path ?? '–',
        bytes: res.bytes ?? null,
        entries: res.entries ?? null,
      });
      const copied = await copyText(summary);
      if (copied) pushToast({ kind: 'success', title: t('settings.report.copied'), message: res.path });
      else pushToast({ kind: 'error', title: t('settings.report.copyFailed'), message: res.path ?? undefined });
      openConfirm({
        title: t('settings.report.title'),
        body: t(copied ? 'settings.report.copiedBody' : 'settings.report.copyFailedBody', { path: res.path ?? '–' }),
        note: summary,
        confirmLabel: t('settings.report.openGithub'),
        cancelLabel: t('common.close'),
        tone: 'primary',
        icon: 'info',
        onConfirm: async () => {
          try {
            await rpc('app:openExternal', { url: REPORT_ISSUE_URL });
          } catch (err) {
            pushToast({ kind: 'error', title: t('settings.report.openFailed'), message: localizeBackendError(err, t) });
          }
        },
      });
    } catch (err) {
      pushToast({ kind: 'error', title: t('settings.report.failed'), message: localizeBackendError(err, t) });
    } finally {
      setBusy(false);
    }
  }, [busy, openConfirm, pushToast, t]);
  return { busy, run };
}

function SystemSection({ updateConfig }: { updateConfig: (patch: Parameters<typeof rpc<'config:update'>>[1]) => Promise<void> }) {
  const t = useT();
  const locale = useLocale();
  const config = useAppStore((s) => s.config);
  const pushToast = useAppStore((s) => s.pushToast);
  const [report, setReport] = useState<SystemCheckReport | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const diagExport = useDiagnosticsExport();
  const reportIssue = useReportIssue();

  const autoMinimize = config?.window.autoMinimizeOnGameStart ?? false;

  const runCheck = useCallback(async () => {
    setChecking(true);
    setCheckError(null);
    try {
      const next = await rpc('app:systemCheck');
      setReport(next);
    } catch (err) {
      const msg = localizeBackendError(err, t);
      setCheckError(msg);
      pushToast({ kind: 'error', title: t('settings.system.checkFailed'), message: msg });
    } finally {
      setChecking(false);
    }
  }, [pushToast, t]);

  useEffect(() => {
    void runCheck();
  }, [runCheck]);

  const groups = report?.groups ?? [];
  const allChecks = groups.flatMap((g) => g.checks);
  const countBy = (status: SystemCheckStatus) => allChecks.filter((c) => c.status === status).length;

  return (
    <>
      <Card>
        <SectionHeader
          title={t('settings.system.windowTitle')}
          subtitle={t('settings.system.windowSub')}
          icon={<Monitor size={16} aria-hidden="true" />}
        />
        <SettingRow title={t('settings.system.autoMinTitle')} text={t('settings.system.autoMinText')}>
          <Toggle
            checked={autoMinimize}
            onChange={(next) => void updateConfig({ window: { autoMinimizeOnGameStart: next } })}
            label={t('settings.system.autoMinTitle')}
            hideLabel
          />
        </SettingRow>
      </Card>

      <Card>
        <SectionHeader
          title={t('settings.system.checkTitle')}
          subtitle={
            report
              ? t('settings.system.checkSub', { time: formatDateTime(report.generatedAt, locale, { hour: '2-digit', minute: '2-digit' }) })
              : t('settings.system.checkSubIdle')
          }
          icon={<Activity size={16} aria-hidden="true" />}
          actions={
            <Button
              variant="primary"
              size="sm"
              icon={<RefreshCw size={14} className={cx(checking && 'spin')} aria-hidden="true" />}
              loading={checking}
              onClick={() => void runCheck()}
            >
              {report ? t('settings.system.rerun') : t('settings.system.run')}
            </Button>
          }
        />
        {report && allChecks.length > 0 && (
          <div className="system-check-summary">
            <Badge tone={countBy('error') > 0 ? 'danger' : countBy('warn') > 0 ? 'warning' : 'success'} dot>
              {t('settings.system.summaryOk', { ok: countBy('ok'), total: allChecks.length })}
            </Badge>
            {countBy('warn') > 0 && <Badge tone="warning">{t('settings.system.summaryWarn', { count: countBy('warn') })}</Badge>}
            {countBy('error') > 0 && <Badge tone="danger">{t('settings.system.summaryError', { count: countBy('error') })}</Badge>}
            {countBy('info') > 0 && <Badge tone="neutral">{t('settings.system.summaryInfo', { count: countBy('info') })}</Badge>}
          </div>
        )}
        {checkError && !report ? (
          <div className="callout callout-warning system-check-error" role="alert">
            <TriangleAlert size={15} aria-hidden="true" />
            <div>
              <div className="callout-title">{t('settings.system.checkFailed')}</div>
              <div className="callout-text">{checkError}</div>
            </div>
          </div>
        ) : checking && !report ? (
          <div className="settings-empty-line">{t('common.loading')}</div>
        ) : groups.length === 0 ? (
          <div className="settings-empty-line">{report ? t('settings.system.empty') : t('settings.system.idle')}</div>
        ) : (
          <div className="system-check-groups">
            {groups.map((g) => (
              <section key={g.id} className="system-check-group" aria-label={g.title}>
                <div className="system-check-group-head">
                  <span className="eyebrow">{g.title}</span>
                  <span className="tiny dim">{t('settings.system.groupCount', { count: g.checks.length })}</span>
                </div>
                <ul className="system-check-list">
                  {g.checks.map((c) => {
                    const meta = SYSTEM_CHECK_META[c.status] ?? SYSTEM_CHECK_META.info;
                    const Icon = meta.icon;
                    return (
                      <li key={c.id} className={cx('system-check-row', `is-${c.status}`)}>
                        <span className={`system-check-icon tone-${c.status}`} aria-hidden="true">
                          <Icon size={15} />
                        </span>
                        <div className="system-check-text">
                          <div className="system-check-label">{c.label}</div>
                          {c.detail && <div className="system-check-detail tiny dim">{c.detail}</div>}
                        </div>
                        <span className="system-check-value mono" title={c.value}>
                          {c.value}
                        </span>
                        <Badge tone={meta.tone}>{t(`settings.system.status.${c.status}` as TranslationKey)}</Badge>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
        {checkError && report && (
          <div className="inline-error" role="alert">
            <TriangleAlert size={13} aria-hidden="true" /> {checkError}
          </div>
        )}
      </Card>

      <Card>
        <SectionHeader
          title={t('settings.diag.exportTitle')}
          subtitle={t('settings.diag.exportSub')}
          icon={<Download size={16} aria-hidden="true" />}
        />
        <p className="settings-lead">{t('settings.diag.exportHint')}</p>
        <p className="settings-lead settings-report-hint">{t('settings.report.hint')}</p>
        <div className="settings-button-row">
          <Button variant="primary" icon={<Download size={15} aria-hidden="true" />} loading={diagExport.busy} onClick={() => void diagExport.run()}>
            {t('settings.diag.export')}
          </Button>
          <Button
            variant="secondary"
            icon={<LifeBuoy size={15} aria-hidden="true" />}
            loading={reportIssue.busy}
            onClick={() => void reportIssue.run()}
            data-testid="report-issue-button"
          >
            {t('settings.report.button')}
          </Button>
        </div>
      </Card>
    </>
  );
}

/* ───────────────────────────── Updates (v1.1, Auto-Updater) ───────────────────────────── */

const UPDATE_TEXT_DEBOUNCE_MS = 650;

function UpdateAssetRow({
  asset,
  installKind,
  locale,
  t,
  showMismatch = true,
}: {
  asset: UpdateAssetInfo | null;
  installKind: 'installer' | 'portable' | 'dev' | null;
  locale: Locale;
  t: (k: TranslationKey, vars?: Record<string, string | number>) => string;
  /** Suppressed in the "downloaded" panel where the install hint already explains the mismatch. */
  showMismatch?: boolean;
}) {
  if (!asset) {
    return (
      <div className="updates-asset is-empty">
        <Info size={14} aria-hidden="true" />
        <span>{t('settings.updates.assetNone')}</span>
      </div>
    );
  }
  const kindKey = updateAssetKindLabelKey(asset.kind);
  const mismatch =
    showMismatch && ((installKind === 'portable' && asset.kind === 'installer') || (installKind === 'installer' && asset.kind === 'portable'));
  return (
    <div className="updates-asset">
      <span className={cx('updates-asset-icon', asset.kind === 'portable' ? 'tone-info' : 'tone-accent')} aria-hidden="true">
        <Package size={16} />
      </span>
      <div className="updates-asset-text">
        <div className="updates-asset-line">
          {kindKey && <Badge tone={asset.kind === 'portable' ? 'info' : 'accent'}>{t(kindKey)}</Badge>}
          <span className="updates-asset-file mono truncate" title={asset.fileName || undefined}>
            {asset.fileName || '–'}
          </span>
          {asset.sizeBytes !== null && <span className="updates-asset-size mono">{formatBytes(asset.sizeBytes, locale)}</span>}
        </div>
        {asset.sha256 && (
          <div className="updates-asset-sha tiny dim mono truncate" title={`SHA-256: ${asset.sha256}`}>
            SHA-256 {asset.sha256.slice(0, 16)}…
          </div>
        )}
        {mismatch && kindKey && (
          <div className="updates-asset-mismatch tiny">
            <TriangleAlert size={12} aria-hidden="true" />
            <span>{t('settings.updates.assetWrongKind', { kind: t(kindKey), file: asset.fileName || '–' })}</span>
          </div>
        )}
      </div>
    </div>
  );
}

function UpdatesSection() {
  const t = useT();
  const locale = useLocale();
  const clock = useClock();
  const info = useAppStore((s) => s.info);
  const config = useAppStore((s) => s.config);
  const status = useAppStore((s) => s.updateStatus);
  const setConfig = useAppStore((s) => s.setConfig);
  const setUpdateStatus = useAppStore((s) => s.setUpdateStatus);
  const pushToast = useAppStore((s) => s.pushToast);
  const openConfirm = useAppStore((s) => s.openConfirm);

  const saved = normalizeUpdateConfig(config?.update);
  const savedRepo = saved.repo;
  const savedFeed = saved.feedUrl;

  const [repoText, setRepoText] = useState(savedRepo);
  const [feedText, setFeedText] = useState(savedFeed);
  const [repoTouched, setRepoTouched] = useState(false);
  const [feedTouched, setFeedTouched] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [actionBusy, setActionBusy] = useState<'check' | 'download' | 'install' | null>(null);

  const saveFadeTimer = useRef<number | null>(null);
  const repoTimer = useRef<number | null>(null);
  const feedTimer = useRef<number | null>(null);
  const pendingSaves = useRef(0);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const mountedRef = useRef(true);
  const latestText = useRef({ repo: savedRepo, feed: savedFeed });
  latestText.current = { repo: repoText, feed: feedText };

  /**
   * Refresh the status once when the section opens (cheap, read-only). The request captures the store's
   * status revision; if an `update:status` event (or an update RPC action) advances it while the call is
   * in flight, the older snapshot is ignored so it can never overwrite newer state.
   */
  useEffect(() => {
    let alive = true;
    const capturedSeq = useAppStore.getState().updateStatusEventSeq;
    rpc('update:getStatus')
      .then((next) => {
        if (!alive || !next) return;
        useAppStore.getState().applyUpdateStatusSnapshot(next, capturedSeq);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // Keep the inputs in sync with persisted config (config:changed, backup import) unless the user is mid-edit.
  useEffect(() => {
    if (repoTimer.current === null && pendingSaves.current === 0) setRepoText(savedRepo);
  }, [savedRepo]);
  useEffect(() => {
    if (feedTimer.current === null && pendingSaves.current === 0) setFeedText(savedFeed);
  }, [savedFeed]);

  /**
   * Serialised config saves: every `config:update` sends the full `update` subtree built from the
   * latest persisted config at execution time and runs strictly after the previous response, so rapid
   * edits (toggle + debounced inputs) never overwrite each other with a stale snapshot.
   */
  const persistUpdate = useCallback(
    (patch: Partial<UpdateConfig>) => {
      pendingSaves.current += 1;
      if (mountedRef.current) setSaveState('saving');
      if (saveFadeTimer.current !== null) {
        window.clearTimeout(saveFadeTimer.current);
        saveFadeTimer.current = null;
      }
      queueRef.current = queueRef.current.then(async () => {
        let ok = true;
        try {
          const latest = normalizeUpdateConfig(useAppStore.getState().config?.update);
          const next: UpdateConfig = { ...latest, ...patch };
          const cfg = await rpc('config:update', { update: next });
          useAppStore.getState().setConfig(cfg);
        } catch (err) {
          ok = false;
          pushToast({ kind: 'error', title: t('settings.error.saveFailed'), message: localizeBackendError(err, t) });
        }
        pendingSaves.current -= 1;
        if (pendingSaves.current !== 0 || !mountedRef.current) return;
        if (ok) {
          setSaveState('saved');
          saveFadeTimer.current = window.setTimeout(() => {
            saveFadeTimer.current = null;
            setSaveState('idle');
          }, 2400);
        } else {
          setSaveState('error');
        }
      });
    },
    [pushToast, t],
  );
  const persistUpdateRef = useRef(persistUpdate);
  persistUpdateRef.current = persistUpdate;

  const commitRepo = useCallback(
    (raw: string) => {
      const decision = decideUpdateTextCommit('repo', raw, normalizeUpdateConfig(useAppStore.getState().config?.update).repo);
      if (!decision.ok) return false;
      if (decision.shouldSave) persistUpdate({ repo: decision.value });
      return true;
    },
    [persistUpdate],
  );

  const commitFeed = useCallback(
    (raw: string) => {
      const decision = decideUpdateTextCommit('feedUrl', raw, normalizeUpdateConfig(useAppStore.getState().config?.update).feedUrl);
      if (!decision.ok) return false;
      if (decision.shouldSave) persistUpdate({ feedUrl: decision.value });
      return true;
    },
    [persistUpdate],
  );

  const clearRepoTimer = () => {
    if (repoTimer.current !== null) {
      window.clearTimeout(repoTimer.current);
      repoTimer.current = null;
    }
  };
  const clearFeedTimer = () => {
    if (feedTimer.current !== null) {
      window.clearTimeout(feedTimer.current);
      feedTimer.current = null;
    }
  };

  /**
   * Commit pending debounced repo/feed edits when the section goes away (section switch, view change,
   * unmount) instead of dropping them. Only fields that still have a pending timer are flushed, so a draft
   * already committed by the timer or on blur is never saved twice; invalid drafts are never saved.
   */
  const flushPendingText = useCallback(() => {
    const pending: UpdateTextFieldDraft[] = [];
    if (repoTimer.current !== null) {
      window.clearTimeout(repoTimer.current);
      repoTimer.current = null;
      pending.push({ field: 'repo', raw: latestText.current.repo });
    }
    if (feedTimer.current !== null) {
      window.clearTimeout(feedTimer.current);
      feedTimer.current = null;
      pending.push({ field: 'feedUrl', raw: latestText.current.feed });
    }
    if (pending.length === 0) return;
    const persisted = normalizeUpdateConfig(useAppStore.getState().config?.update);
    const patch = flushUpdateTextPatches(pending, persisted);
    if (patch.repo !== undefined || patch.feedUrl !== undefined) persistUpdateRef.current(patch);
  }, []);

  // Unmount (section switch / view change / window teardown): flush once, then release the fade timer.
  // `flushPendingText` is stable (refs only), so this cleanup does not run on unrelated re-renders.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      flushPendingText();
      if (saveFadeTimer.current !== null) {
        window.clearTimeout(saveFadeTimer.current);
        saveFadeTimer.current = null;
      }
    };
  }, [flushPendingText]);

  const onRepoChange = (value: string) => {
    setRepoText(value);
    clearRepoTimer();
    // Debounced commit only for valid values; invalid / empty input waits for blur.
    if (checkUpdateRepo(value).ok) {
      repoTimer.current = window.setTimeout(() => {
        repoTimer.current = null;
        commitRepo(latestText.current.repo);
      }, UPDATE_TEXT_DEBOUNCE_MS);
    }
  };

  const onRepoBlur = () => {
    setRepoTouched(true);
    clearRepoTimer();
    const raw = latestText.current.repo;
    if (!raw.trim()) {
      // Empty is never a valid repo: restore the persisted value instead of leaving a dead field.
      setRepoText(savedRepo);
      setRepoTouched(false);
      return;
    }
    commitRepo(raw);
  };

  const onFeedChange = (value: string) => {
    setFeedText(value);
    clearFeedTimer();
    if (checkUpdateFeedUrl(value).ok) {
      feedTimer.current = window.setTimeout(() => {
        feedTimer.current = null;
        commitFeed(latestText.current.feed);
      }, UPDATE_TEXT_DEBOUNCE_MS);
    }
  };

  const onFeedBlur = () => {
    setFeedTouched(true);
    clearFeedTimer();
    commitFeed(latestText.current.feed);
  };

  const repoCheck = checkUpdateRepo(repoText);
  const feedCheck = checkUpdateFeedUrl(feedText);
  const repoErrorKey = !repoCheck.ok && (repoTouched || repoText.length > 0) ? repoCheck.errorKey : null;
  const feedErrorKey = !feedCheck.ok && (feedTouched || feedText.length > 0) ? feedCheck.errorKey : null;

  const appVersion = info?.version || status.currentVersion || '–';
  const versionForMessages = status.currentVersion || info?.version || '–';
  const kindLabelKey = updateInstallKindLabelKey(status.installKind);

  const showChecking = actionBusy === 'check' || status.state === 'checking';
  const showDownloading = !showChecking && (status.state === 'downloading' || actionBusy === 'download');
  const showInstalling = status.state === 'installing' || actionBusy === 'install';
  const displayState: UpdateState = showInstalling ? 'installing' : showDownloading ? 'downloading' : showChecking ? 'checking' : status.state;
  const busy = showChecking || showDownloading || showInstalling || actionBusy !== null;

  const pct = updateProgressPercent(status.download);
  const bytesText = formatUpdateBytes(status.download?.receivedBytes, status.download?.totalBytes, locale);
  const notes = updateNotesText(status.notes);
  const installHint = updateInstallHintKind(status);
  const errorText = status.state === 'error' ? updateErrorText(status.error, t) : '';
  const showErrorCode = !!status.error && status.error !== errorText;
  const releasesUrl = updateReleasesUrl(savedRepo);
  const sourceLabel =
    status.source === 'custom'
      ? t('settings.updates.sourceCustom')
      : status.source === 'github'
        ? t('settings.updates.sourceGithub', { repo: savedRepo })
        : null;

  /** Latest action result: replaces the slice and advances the revision so older getStatus snapshots lose. */
  const applyActionResult = (next: Parameters<typeof setUpdateStatus>[0]) => {
    const store = useAppStore.getState();
    store.bumpUpdateStatusSeq();
    store.setUpdateStatus(next);
  };

  const syncStatus = () => {
    const capturedSeq = useAppStore.getState().updateStatusEventSeq;
    rpc('update:getStatus')
      .then((next) => {
        if (next) useAppStore.getState().applyUpdateStatusSnapshot(next, capturedSeq);
      })
      .catch(() => undefined);
  };

  const runCheck = async () => {
    if (actionBusy || !canCheckForUpdate(status)) return;
    setActionBusy('check');
    // An update:getStatus snapshot requested before this action started is stale from now on.
    useAppStore.getState().bumpUpdateStatusSeq();
    try {
      const res = await rpc('update:check');
      if (res) applyActionResult(res);
    } catch (err) {
      pushToast({ kind: 'error', title: t('settings.updates.checkFailed'), message: localizeBackendError(err, t) });
      syncStatus();
    } finally {
      setActionBusy((cur) => (cur === 'check' ? null : cur));
    }
  };

  const runDownload = async () => {
    if (actionBusy || !canDownloadUpdate(status)) return;
    setActionBusy('download');
    useAppStore.getState().bumpUpdateStatusSeq();
    try {
      const res = await rpc('update:download');
      if (res) applyActionResult(res);
    } catch (err) {
      pushToast({ kind: 'error', title: t('settings.updates.downloadFailed'), message: localizeBackendError(err, t) });
      syncStatus();
    } finally {
      setActionBusy((cur) => (cur === 'download' ? null : cur));
    }
  };

  const runInstall = () => {
    if (actionBusy || !canInstallUpdate(status)) return;
    const file = status.asset?.fileName || '–';
    openConfirm({
      title: t('settings.updates.confirmTitle'),
      body: t(updateInstallConfirmBodyKey(status), { file }),
      confirmLabel: t(updateInstallButtonKey(status)),
      cancelLabel: t('common.cancel'),
      tone: 'primary',
      icon: 'warning',
      onConfirm: async () => {
        setActionBusy('install');
        // Keep an in-flight getStatus snapshot from overwriting the installing state.
        useAppStore.getState().bumpUpdateStatusSeq();
        try {
          const res = await rpc('update:install');
          if (!res.ok) {
            setActionBusy(null);
            pushToast({
          kind: 'error',
          title: t('settings.updates.installFailed'),
          message: res.error ? localizeBackendError(res.error, t) : t('common.unknownError'),
        });
            syncStatus();
          }
          // ok: the main process spawns the installer/helper and quits — the status event shows "installing".
        } catch (err) {
          setActionBusy(null);
          pushToast({ kind: 'error', title: t('settings.updates.installFailed'), message: localizeBackendError(err, t) });
          syncStatus();
        }
      },
    });
  };

  const openReleases = async () => {
    if (!releasesUrl) return;
    try {
      await rpc('app:openExternal', { url: releasesUrl });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  return (
    <>
      <Card className="updates-card updates-config-card">
        <SectionHeader
          title={t('settings.updates.configTitle')}
          subtitle={t('settings.updates.configSub')}
          icon={<RefreshCcw size={16} aria-hidden="true" />}
          actions={
            <span className={cx('updates-save-state', `is-${saveState}`)} role="status" aria-live="polite">
              {saveState === 'saving' && <Loader2 size={13} className="spin" aria-hidden="true" />}
              {saveState === 'saved' && <Check size={13} aria-hidden="true" />}
              {saveState === 'error' && <TriangleAlert size={13} aria-hidden="true" />}
              {saveState === 'saving' && t('settings.updates.saving')}
              {saveState === 'saved' && t('settings.updates.saved')}
              {saveState === 'error' && t('settings.updates.saveError')}
            </span>
          }
        />
        <SettingRow title={t('settings.updates.versionTitle')} text={t('settings.updates.versionText')}>
          <div className="updates-version">
            <span className="updates-version-num mono">v{appVersion}</span>
            {kindLabelKey && <Badge tone="neutral">{t(kindLabelKey)}</Badge>}
          </div>
        </SettingRow>
        <SettingRow title={t('settings.updates.autoTitle')} text={t('settings.updates.autoText')}>
          <Toggle
            id="update-auto-check"
            checked={saved.autoCheck}
            onChange={(autoCheck) => persistUpdate({ autoCheck })}
            label={t('settings.updates.autoTitle')}
            hideLabel
          />
        </SettingRow>
        <SettingRow title={t('settings.updates.installOnQuitTitle')} text={t('settings.updates.installOnQuitText')}>
          <Toggle
            id="update-install-on-quit"
            testId="updates-install-on-quit"
            checked={typeof config?.update?.installOnQuit === 'boolean' ? config.update.installOnQuit : status.installOnQuit === true}
            onChange={(installOnQuit) => persistUpdate({ installOnQuit })}
            label={t('settings.updates.installOnQuitTitle')}
            hideLabel
          />
        </SettingRow>
        <div className="updates-source-grid">
          <Field
            label={t('settings.updates.repoLabel')}
            htmlFor="update-repo"
            hint={
              repoErrorKey ? (
                <span className="updates-field-error" role="alert">
                  <TriangleAlert size={12} aria-hidden="true" />
                  <span>{t(repoErrorKey)}</span>
                </span>
              ) : (
                t('settings.updates.repoHint')
              )
            }
          >
            <Input
              id="update-repo"
              mono
              value={repoText}
              spellCheck={false}
              autoComplete="off"
              maxLength={160}
              invalid={!!repoErrorKey}
              placeholder={t('settings.updates.repoPlaceholder')}
              onChange={(e) => onRepoChange(e.target.value)}
              onBlur={onRepoBlur}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
            />
          </Field>
          <Field
            label={t('settings.updates.feedLabel')}
            htmlFor="update-manifest-url"
            hint={
              feedErrorKey ? (
                <span className="updates-field-error" role="alert">
                  <TriangleAlert size={12} aria-hidden="true" />
                  <span>{t(feedErrorKey)}</span>
                </span>
              ) : (
                t('settings.updates.feedHint')
              )
            }
          >
            <Input
              id="update-manifest-url"
              mono
              type="url"
              value={feedText}
              spellCheck={false}
              autoComplete="off"
              maxLength={600}
              invalid={!!feedErrorKey}
              placeholder={t('settings.updates.feedPlaceholder')}
              onChange={(e) => onFeedChange(e.target.value)}
              onBlur={onFeedBlur}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
            />
          </Field>
        </div>
      </Card>

      <Card className="updates-card updates-status-card">
        <SectionHeader
          title={t('settings.updates.checkTitle')}
          subtitle={t('settings.updates.checkSub')}
          icon={<Download size={16} aria-hidden="true" />}
          actions={
            <>
              <Badge tone={updateStateTone(displayState)} dot>
                {t(updateStateLabelKey(displayState))}
              </Badge>
              <Button
                id="update-check-btn"
                variant="secondary"
                size="sm"
                icon={<RefreshCw size={14} className={cx(showChecking && 'spin')} aria-hidden="true" />}
                loading={actionBusy === 'check' || status.state === 'checking'}
                disabled={!canCheckForUpdate(status) || (actionBusy !== null && actionBusy !== 'check')}
                onClick={() => void runCheck()}
              >
                {t('settings.updates.check')}
              </Button>
            </>
          }
        />
        {/* Progress events fire several times per second while downloading → keep that state out of live regions. */}
        <div className={cx('updates-panel', `is-${displayState}`)} data-update-state={displayState} aria-live={displayState === 'downloading' ? undefined : 'polite'}>
          {displayState === 'idle' && (
            <div className="updates-state-panel">
              <span className="updates-state-icon tone-neutral" aria-hidden="true">
                <Info size={18} />
              </span>
              <div className="updates-state-text">
                <div className="updates-state-title">{t('settings.updates.idleTitle')}</div>
                <p className="updates-state-desc">{t('settings.updates.idleHint')}</p>
              </div>
            </div>
          )}

          {displayState === 'unsupported' && (
            <div className="updates-state-panel">
              <span className="updates-state-icon tone-neutral" aria-hidden="true">
                <Info size={18} />
              </span>
              <div className="updates-state-text">
                <div className="updates-state-title">{t('settings.updates.unsupportedTitle')}</div>
                <p className="updates-state-desc">{t('settings.updates.unsupportedHint')}</p>
              </div>
            </div>
          )}

          {displayState === 'checking' && (
            <div className="updates-state-panel">
              <span className="updates-state-icon tone-info" aria-hidden="true">
                <Loader2 size={18} className="spin" />
              </span>
              <div className="updates-state-text">
                <div className="updates-state-title">{t('settings.updates.checking')}</div>
                <p className="updates-state-desc">{t('settings.updates.checkingHint')}</p>
                <ProgressBar value={0} indeterminate height={5} className="updates-indeterminate" label={t('settings.updates.checking')} />
              </div>
            </div>
          )}

          {displayState === 'up_to_date' && (
            <div className="updates-state-panel">
              <span className="updates-state-icon tone-success" aria-hidden="true">
                <CheckCircle2 size={18} />
              </span>
              <div className="updates-state-text">
                <div className="updates-state-title">{t('settings.updates.uptodateTitle')}</div>
                <p className="updates-state-desc">
                  {t('settings.updates.uptodateHint', { version: status.latestVersion ?? versionForMessages })}
                </p>
              </div>
            </div>
          )}

          {displayState === 'available' && (
            <div className="updates-available">
              <div className="updates-available-head">
                <span className="updates-state-icon tone-accent" aria-hidden="true">
                  <Download size={18} />
                </span>
                <div className="updates-available-text">
                  <div className="updates-state-title">{t('settings.updates.availableTitle')}</div>
                  <div className="updates-versions">
                    <span className="updates-version-pill mono">v{status.latestVersion ?? '–'}</span>
                    <span className="updates-versions-desc">
                      {t('settings.updates.availableVersions', {
                        latest: status.latestVersion ?? '–',
                        current: versionForMessages,
                      })}
                    </span>
                  </div>
                  {status.publishedAt && (
                    <div className="updates-published tiny dim">
                      {t('settings.updates.published', {
                        date: formatDateTime(status.publishedAt, locale, { day: '2-digit', month: 'long', year: 'numeric' }),
                      })}
                    </div>
                  )}
                </div>
                <Button
                  id="update-download-btn"
                  variant="primary"
                  icon={<Download size={15} aria-hidden="true" />}
                  loading={actionBusy === 'download'}
                  disabled={!canDownloadUpdate(status) || actionBusy !== null}
                  onClick={() => void runDownload()}
                >
                  {t('settings.updates.download')}
                </Button>
              </div>
              <UpdateAssetRow asset={status.asset} installKind={status.installKind} locale={locale} t={t} />
              {notes && (
                <div className="updates-notes">
                  <div className="eyebrow">{t('settings.updates.notesTitle')}</div>
                  <div className="updates-notes-body">{notes}</div>
                </div>
              )}
            </div>
          )}

          {displayState === 'downloading' && (
            <div className="updates-downloading">
              <div className="updates-state-panel">
                <span className="updates-state-icon tone-info" aria-hidden="true">
                  <Loader2 size={18} className="spin" />
                </span>
                <div className="updates-state-text">
                  <div className="updates-state-title">{t('settings.updates.downloadingTitle')}</div>
                  <p className="updates-state-desc">{t('settings.updates.downloadingHint')}</p>
                </div>
              </div>
              <div className="updates-progress">
                <ProgressBar
                  value={pct !== null ? pct / 100 : 0}
                  indeterminate={pct === null}
                  tone="accent"
                  height={8}
                  label={t('settings.updates.downloadingTitle')}
                />
                <div className="updates-progress-meta">
                  <span className="updates-progress-pct mono">{pct !== null ? formatUpdatePercent(pct, locale) : '…'}</span>
                  {bytesText && <span className="updates-progress-bytes tiny dim mono">{bytesText}</span>}
                </div>
              </div>
              <UpdateAssetRow asset={status.asset} installKind={status.installKind} locale={locale} t={t} />
            </div>
          )}

          {displayState === 'downloaded' && (
            <div className="updates-downloaded">
              <div className="updates-state-panel">
                <span className="updates-state-icon tone-success" aria-hidden="true">
                  <CheckCircle2 size={18} />
                </span>
                <div className="updates-state-text">
                  <div className="updates-state-title">{t('settings.updates.downloadedTitle')}</div>
                  <p className="updates-state-desc">{t('settings.updates.downloadedHint', { version: status.latestVersion ?? '–' })}</p>
                </div>
              </div>
              <UpdateAssetRow asset={status.asset} installKind={status.installKind} locale={locale} t={t} showMismatch={false} />
              <div className="updates-install-row">
                <Button
                  id="update-install-btn"
                  variant="primary"
                  icon={status.installKind === 'installer' ? <Download size={15} aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}
                  disabled={!canInstallUpdate(status) || actionBusy !== null}
                  onClick={runInstall}
                >
                  {t(updateInstallButtonKey(status))}
                </Button>
                <div className={cx('updates-install-hint tiny', installHint !== 'none' && 'is-warning')}>
                  {installHint === 'none' ? (
                    <>
                      <Info size={13} aria-hidden="true" />
                      <span>{t(updateInstallBehaviourKey(status))}</span>
                    </>
                  ) : (
                    <>
                      <TriangleAlert size={13} aria-hidden="true" />
                      <span>{t(UPDATE_INSTALL_HINT_KEYS[installHint], { file: status.asset?.fileName || '–' })}</span>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}

          {displayState === 'installing' && (
            <div className="updates-state-panel">
              <span className="updates-state-icon tone-warning" aria-hidden="true">
                <Loader2 size={18} className="spin" />
              </span>
              <div className="updates-state-text">
                <div className="updates-state-title">{t('settings.updates.installingTitle')}</div>
                <p className="updates-state-desc">{t('settings.updates.installingHint')}</p>
              </div>
            </div>
          )}

          {displayState === 'error' && (
            <div className="updates-error" role="alert">
              <span className="updates-error-icon" aria-hidden="true">
                <TriangleAlert size={18} />
              </span>
              <div className="updates-error-text">
                <div className="updates-state-title">{t('settings.updates.errorTitle')}</div>
                <div className="updates-error-msg">{errorText}</div>
                {showErrorCode && <div className="updates-error-code tiny dim mono">{t('settings.updates.errorCode', { code: status.error ?? '' })}</div>}
                {status.asset && (
                  <div className="updates-error-asset tiny dim">
                    {t('settings.updates.errorAsset', { file: status.asset.fileName || '–' })} · {t(updateAssetKindLabelKey(status.asset.kind) ?? 'settings.updates.assetInstaller')}
                  </div>
                )}
              </div>
              <Button
                id="update-retry-btn"
                variant="secondary"
                size="sm"
                icon={<RefreshCw size={14} className={cx(showChecking && 'spin')} aria-hidden="true" />}
                loading={actionBusy === 'check'}
                disabled={!canCheckForUpdate(status) || actionsDisabled(actionBusy)}
                onClick={() => void runCheck()}
              >
                {t('settings.updates.retry')}
              </Button>
            </div>
          )}
        </div>
        {(status.lastCheckedAt || sourceLabel) && (
          <div className="updates-meta-row">
            {status.lastCheckedAt && (
              <span
                className="tiny dim"
                title={formatDateTime(status.lastCheckedAt, locale, {
                  day: '2-digit',
                  month: '2-digit',
                  year: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
              >
                {t('settings.updates.lastChecked', { time: formatRelativeTime(status.lastCheckedAt, locale, clock) })}
              </span>
            )}
            {sourceLabel && <span className="tiny dim updates-meta-source">{sourceLabel}</span>}
          </div>
        )}
      </Card>

      <Card className="updates-card updates-hints-card">
        <SectionHeader
          title={t('settings.updates.hintTitle')}
          subtitle={t('settings.updates.hintSub')}
          icon={<ShieldCheck size={16} aria-hidden="true" />}
          actions={
            releasesUrl ? (
              <Button variant="ghost" size="sm" icon={<ExternalLink size={14} aria-hidden="true" />} onClick={() => void openReleases()}>
                {t('settings.updates.openReleases')}
              </Button>
            ) : undefined
          }
        />
        <div className="updates-hints">
          <div className="updates-hint-row">
            <span className="updates-hint-icon tone-warning" aria-hidden="true">
              <ShieldAlert size={16} />
            </span>
            <div className="updates-hint-text">
              <div className="updates-hint-title">{t('settings.updates.hintSigningTitle')}</div>
              <p>{t('settings.updates.hintSigning')}</p>
            </div>
          </div>
          <div className="updates-hint-row">
            <span className="updates-hint-icon tone-success" aria-hidden="true">
              <ShieldCheck size={16} />
            </span>
            <div className="updates-hint-text">
              <div className="updates-hint-title">{t('settings.updates.hintIntegrityTitle')}</div>
              <p>{t('settings.updates.hintIntegrity')}</p>
            </div>
          </div>
        </div>
        <div className="settings-hint">
          <Info size={14} aria-hidden="true" /> {t('settings.updates.hintDocs')}
        </div>
      </Card>
    </>
  );
}

/** Retry button is blocked while another update action (download/install) is pending. */
function actionsDisabled(busyAction: 'check' | 'download' | 'install' | null): boolean {
  return busyAction === 'download' || busyAction === 'install';
}

/* ───────────────────────────── Data & backup ───────────────────────────── */

function DataSection() {
  const t = useT();
  const locale = useLocale();
  const paths = useAppStore((s) => s.paths);
  const diagnostics = useAppStore((s) => s.diagnostics);
  const setDiagnostics = useAppStore((s) => s.setDiagnostics);
  const setConfig = useAppStore((s) => s.setConfig);
  const pushToast = useAppStore((s) => s.pushToast);
  const openConfirm = useAppStore((s) => s.openConfirm);
  const [logs, setLogs] = useState<string[] | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);
  const [diagLoading, setDiagLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const diagExport = useDiagnosticsExport();
  const logRef = useRef<HTMLDivElement>(null);

  const loadLogs = useCallback(async () => {
    setLogsLoading(true);
    try {
      const lines = await rpc('app:logs', { lines: 200 });
      setLogs(lines);
      window.requestAnimationFrame(() => {
        if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
      });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setLogsLoading(false);
    }
  }, [pushToast, t]);

  const loadDiagnostics = useCallback(async () => {
    setDiagLoading(true);
    try {
      const report = await rpc('app:diagnostics');
      setDiagnostics(report);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setDiagLoading(false);
    }
  }, [pushToast, setDiagnostics, t]);

  useEffect(() => {
    void loadLogs();
    void loadDiagnostics();
  }, [loadLogs, loadDiagnostics]);

  const openFolder = async (target: 'userData' | 'logs' | 'backups') => {
    try {
      const res = await rpc('app:openPath', { target });
      if (!res.ok) pushToast({ kind: 'error', title: t('common.error'), message: res.error ?? t('settings.data.openFailed') });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  const exportBackup = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const res = await rpc('backup:export');
      if (res.ok) pushToast({ kind: 'success', title: t('settings.data.exportDone'), message: res.path });
      else if (res.error) pushToast({ kind: 'error', title: t('settings.data.exportFailed'), message: localizeBackendError(res.error, t) });
    } catch (err) {
      pushToast({ kind: 'error', title: t('settings.data.exportFailed'), message: localizeBackendError(err, t) });
    } finally {
      setExporting(false);
    }
  };

  const importBackup = () => {
    openConfirm({
      title: t('settings.data.importTitle'),
      body: t('settings.data.importBody'),
      confirmLabel: t('settings.data.importConfirm'),
      tone: 'danger',
      icon: 'warning',
      onConfirm: async () => {
        setImporting(true);
        try {
          const res = await rpc('backup:import');
          if (res.ok) {
            if (res.config) setConfig(res.config);
            pushToast({ kind: 'success', title: t('settings.data.importDone'), message: t('settings.data.importDoneHint') });
          } else if (res.error) {
            pushToast({ kind: 'error', title: t('settings.data.importFailed'), message: localizeBackendError(res.error, t) });
          }
        } catch (err) {
          pushToast({ kind: 'error', title: t('settings.data.importFailed'), message: localizeBackendError(err, t) });
        } finally {
          setImporting(false);
        }
      },
    });
  };

  const checkTone = (c: DiagnosticCheck): 'ok' | 'bad' | 'neutral' => (c.ok === true ? 'ok' : c.ok === false ? 'bad' : 'neutral');
  const checks = diagnostics?.checks ?? [];

  return (
    <>
      <Card>
        <SectionHeader title={t('settings.data.backupTitle')} subtitle={t('settings.data.backupSub')} icon={<CloudDownload size={16} aria-hidden="true" />} />
        <p className="settings-lead">{t('settings.data.backupLead')}</p>
        <div className="settings-button-row">
          <Button variant="primary" icon={<Download size={15} aria-hidden="true" />} loading={exporting} onClick={() => void exportBackup()}>
            {t('settings.data.export')}
          </Button>
          <Button variant="secondary" icon={<Upload size={15} aria-hidden="true" />} loading={importing} onClick={importBackup}>
            {t('settings.data.import')}
          </Button>
        </div>
        <div className="callout callout-info settings-backup-note">
          <ShieldCheck size={16} aria-hidden="true" />
          <div className="callout-text">{t('settings.data.backupNote')}</div>
        </div>
      </Card>

      <Card>
        <SectionHeader title={t('settings.data.foldersTitle')} subtitle={t('settings.data.foldersSub')} icon={<FolderOpen size={16} aria-hidden="true" />} />
        <div className="folder-list">
          {(
            [
              ['userData', 'settings.data.folderUserData', paths?.userData],
              ['logs', 'settings.data.folderLogs', paths?.logs],
              ['backups', 'settings.data.folderBackups', paths?.backups],
            ] as const
          ).map(([target, key, path]) => (
            <div className="folder-row" key={target}>
              <span className="folder-icon" aria-hidden="true">
                <FolderOpen size={15} />
              </span>
              <div className="folder-text">
                <div className="folder-name">{t(key)}</div>
                <div className="folder-path mono truncate" title={path ?? undefined}>
                  {path ?? '–'}
                </div>
              </div>
              <Button variant="secondary" size="sm" onClick={() => void openFolder(target)}>
                {t('settings.data.openFolder')}
              </Button>
            </div>
          ))}
        </div>
      </Card>

      <Card>
        <SectionHeader
          title={t('settings.data.diagTitle')}
          subtitle={diagnostics ? t('settings.data.diagSub', { time: formatDateTime(diagnostics.generatedAt, locale, { hour: '2-digit', minute: '2-digit' }) }) : t('settings.data.diagSubIdle')}
          icon={<ShieldCheck size={16} aria-hidden="true" />}
          actions={
            <>
              <Button
                variant="secondary"
                size="sm"
                icon={<Download size={14} aria-hidden="true" />}
                loading={diagExport.busy}
                onClick={() => void diagExport.run()}
              >
                {t('settings.diag.export')}
              </Button>
              <Button variant="ghost" size="sm" icon={<RefreshCw size={14} className={cx(diagLoading && 'spin')} aria-hidden="true" />} loading={diagLoading} onClick={() => void loadDiagnostics()}>
                {t('settings.data.runChecks')}
              </Button>
            </>
          }
        />
        {checks.length === 0 ? (
          <div className="settings-empty-line">{diagLoading ? t('common.loading') : t('settings.data.diagEmpty')}</div>
        ) : (
          <ul className="diag-list">
            {checks.map((c) => {
              const tone = checkTone(c);
              return (
                <li key={c.id} className={cx('diag-row', `is-${tone}`)}>
                  <span className="diag-icon" aria-hidden="true">
                    {tone === 'ok' ? <CheckCircle2 size={16} /> : tone === 'bad' ? <XCircle size={16} /> : <Info size={16} />}
                  </span>
                  <div className="diag-text">
                    <div className="diag-name">
                      {DIAG_LABEL[c.id] ? t(DIAG_LABEL[c.id]) : c.id} <span className="mono dim diag-id">#{c.id}</span>
                    </div>
                    <div className="diag-detail">{c.detail}</div>
                  </div>
                  <Badge tone={tone === 'ok' ? 'success' : tone === 'bad' ? 'danger' : 'neutral'}>
                    {tone === 'ok' ? t('settings.data.diagOk') : tone === 'bad' ? t('settings.data.diagBad') : t('settings.data.diagNeutral')}
                  </Badge>
                </li>
              );
            })}
          </ul>
        )}
        <div className="settings-hint">
          <Info size={14} aria-hidden="true" /> {t('settings.diag.exportHint')}
        </div>
      </Card>

      <Card>
        <SectionHeader
          title={t('settings.data.logsTitle')}
          subtitle={t('settings.data.logsSub')}
          icon={<Terminal size={16} aria-hidden="true" />}
          actions={
            <Button variant="ghost" size="sm" icon={<RefreshCw size={14} className={cx(logsLoading && 'spin')} aria-hidden="true" />} loading={logsLoading} onClick={() => void loadLogs()}>
              {t('common.refresh')}
            </Button>
          }
        />
        <div className="log-viewer" ref={logRef} tabIndex={0} role="log" aria-label={t('settings.data.logsTitle')}>
          {logs === null ? (
            <div className="log-empty">{t('common.loading')}</div>
          ) : logs.length === 0 ? (
            <div className="log-empty">{t('settings.data.logsEmpty')}</div>
          ) : (
            logs.map((line, i) => {
              const m = line.match(/^(\S+)\s+(INFO|WARN|WARNING|ERROR|DEBUG)\s+(.*)$/);
              if (!m) return <div className="log-line" key={i}>{line}</div>;
              const level = m[2].toUpperCase();
              const tone = level === 'ERROR' ? 'error' : level.startsWith('WARN') ? 'warn' : level === 'DEBUG' ? 'debug' : 'info';
              return (
                <div className={cx('log-line', `log-${tone}`)} key={i}>
                  <span className="log-time">{formatShortStamp(m[1], locale)}</span>
                  <span className="log-level">{level === 'WARNING' ? 'WARN' : level}</span>
                  <span className="log-msg selectable">{m[3]}</span>
                </div>
              );
            })
          )}
        </div>
      </Card>
    </>
  );
}

/* ───────────────────────────── About ───────────────────────────── */

const CREDITS: { name: string; license: string; url: string }[] = [
  { name: 'GWToolbox++', license: 'MIT', url: 'https://github.com/gwdevhub/GWToolboxpp' },
  { name: 'gMod', license: 'MIT', url: 'https://github.com/gwdevhub/gMod' },
  { name: 'Guild Wars Wiki', license: 'CC BY-NC-SA', url: 'https://wiki.guildwars.com' },
];

function AboutSection() {
  const t = useT();
  const info = useAppStore((s) => s.info);
  const pushToast = useAppStore((s) => s.pushToast);

  const open = async (url: string) => {
    try {
      await rpc('app:openExternal', { url });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  return (
    <>
      <Card className="about-card">
        <div className="about-head">
          <LogoMark size={54} />
          <div>
            <div className="about-name">GW Reforged Tool</div>
            <div className="about-tag">{t('about.tagline')}</div>
            <div className="about-badges">
              <Badge tone="accent">v{info?.version ?? '–'}</Badge>
              <Badge tone="neutral">MIT</Badge>
              {info && <Badge tone="neutral">{info.platform}</Badge>}
            </div>
          </div>
        </div>
        <p className="settings-lead">{t('about.description')}</p>
        <dl className="about-versions">
          <div>
            <dt>{t('about.version')}</dt>
            <dd className="mono">{info?.version ?? '–'}</dd>
          </div>
          <div>
            <dt>Electron</dt>
            <dd className="mono">{info?.electron ?? '–'}</dd>
          </div>
          <div>
            <dt>Chromium</dt>
            <dd className="mono">{info?.chrome ?? '–'}</dd>
          </div>
          <div>
            <dt>Node.js</dt>
            <dd className="mono">{info?.node ?? '–'}</dd>
          </div>
        </dl>
      </Card>

      <Card>
        <SectionHeader title={t('about.creditsTitle')} subtitle={t('about.creditsSub')} icon={<Info size={16} aria-hidden="true" />} />
        <ul className="credits-list">
          {CREDITS.map((c) => (
            <li key={c.name}>
              <div className="credit-text">
                <div className="credit-name">{c.name}</div>
                <div className="credit-license tiny dim">{c.license}</div>
              </div>
              <Button variant="ghost" size="sm" icon={<ExternalLink size={14} aria-hidden="true" />} onClick={() => void open(c.url)}>
                {t('about.openLink')}
              </Button>
            </li>
          ))}
        </ul>
      </Card>

      <Card>
        <SectionHeader title={t('about.legalTitle')} icon={<FileClock size={16} aria-hidden="true" />} />
        <div className="callout callout-warning">
          <ShieldAlert size={17} aria-hidden="true" />
          <div>
            <div className="callout-title">{t('about.disclaimerTitle')}</div>
            <div className="callout-text">{t('about.disclaimer')}</div>
          </div>
        </div>
        <ul className="about-notes">
          <li>{t('about.note1')}</li>
          <li>{t('about.note2')}</li>
          <li>{t('about.note3')}</li>
        </ul>
        <div className="about-license">
          <div className="eyebrow">{t('about.licenseTitle')}</div>
          <p>{t('about.licenseText')}</p>
        </div>
      </Card>
    </>
  );
}

/* ───────────────────────────── Settings view ───────────────────────────── */

export function SettingsView() {
  const t = useT();
  const active = useAppStore((s) => s.settingsSection);
  const setSection = useAppStore((s) => s.setSettingsSection);
  const setConfig = useAppStore((s) => s.setConfig);
  const pushToast = useAppStore((s) => s.pushToast);
  const info = useAppStore((s) => s.info);

  const section = (SECTIONS.find((s) => s.id === active)?.id ?? 'appearance') as SectionId;
  const contentRef = useRef<HTMLDivElement>(null);

  const updateConfig = useCallback(
    async (patch: Parameters<typeof rpc<'config:update'>>[1]) => {
      try {
        const cfg = await rpc('config:update', patch);
        setConfig(cfg);
      } catch (err) {
        pushToast({ kind: 'error', title: t('settings.error.saveFailed'), message: localizeBackendError(err, t) });
      }
    },
    [pushToast, setConfig, t],
  );

  const go = (id: SectionId) => {
    setSection(id);
    contentRef.current?.scrollTo({ top: 0 });
  };

  return (
    <div className="view settings-view">
      <PageHeader
        eyebrow={t('nav.group.system')}
        title={t('settings.title')}
        subtitle={t('settings.subtitle')}
        actions={<Badge tone="neutral">GW Reforged Tool v{info?.version ?? '1.0.0'}</Badge>}
      />

      <div className="settings-layout">
        <nav className="settings-nav" aria-label={t('settings.navLabel')}>
          {SECTIONS.map((s) => {
            const Icon = s.icon;
            const on = section === s.id;
            return (
              <button
                key={s.id}
                type="button"
                className={cx('settings-nav-item', on && 'is-active')}
                aria-current={on ? 'page' : undefined}
                onClick={() => go(s.id)}
              >
                <Icon size={16} aria-hidden="true" />
                <span>{t(s.labelKey)}</span>
              </button>
            );
          })}
        </nav>

        <div className="settings-content" ref={contentRef}>
          {section === 'appearance' && <AppearanceSection updateConfig={updateConfig} />}
          {section === 'notifications' && <NotificationsSection updateConfig={updateConfig} />}
          {section === 'autostart' && <AutostartSection />}
          {section === 'api' && <ApiSection updateConfig={updateConfig} />}
          {section === 'system' && <SystemSection updateConfig={updateConfig} />}
          {section === 'updates' && <UpdatesSection />}
          {section === 'data' && <DataSection />}
          {section === 'about' && <AboutSection />}
        </div>
      </div>
    </div>
  );
}

export default SettingsView;
