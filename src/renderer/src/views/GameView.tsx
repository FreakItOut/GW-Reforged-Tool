import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  Gamepad2,
  History,
  KeyRound,
  ListChecks,
  Play,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  TriangleAlert,
  UserRound,
  X,
} from 'lucide-react';
import type { ArgsPreset, ArgsValidation, GameInstallSource, PlaySession, SessionEndReason } from '@shared/contracts';
import { useAppStore } from '@renderer/store';
import { useT, useLocale, type TranslationKey, type TFunction } from '@renderer/i18n';
import { rpc } from '@renderer/lib/bridge';
import { formatBytes, formatClock, formatDate, formatDateTime, formatPlaytime, formatRelativeTime } from '@renderer/lib/format';
import { useClock } from '@renderer/lib/hooks';
import { useGameControl, useSessionSeconds } from '@renderer/lib/useGame';
import { localizeModError, localizeBackendError } from '@renderer/lib/errors';
import { gameDirChangeInfo } from '@renderer/lib/mods';
import { addSavedCharacter, bridgeRosterNames, characterSuggestions, removeSavedCharacter } from '@renderer/lib/game';
import {
  Badge,
  Button,
  Card,
  CopyButton,
  EmptyState,
  Field,
  IconButton,
  Input,
  PageHeader,
  SectionHeader,
  Select,
  Stepper,
  Textarea,
  Toggle,
  cx,
} from '@renderer/components/ui';

const SOURCE_LABEL: Record<GameInstallSource, TranslationKey> = {
  config: 'game.source.config',
  steam: 'game.source.steam',
  registry: 'game.source.registry',
  common: 'game.source.common',
  none: 'game.source.none',
};

const REASON_TONE: Record<SessionEndReason, 'success' | 'danger' | 'neutral' | 'warning'> = {
  normal: 'success',
  crash: 'danger',
  stopped: 'neutral',
  unknown: 'warning',
};

const REASON_KEY: Record<SessionEndReason, TranslationKey> = {
  normal: 'game.session.reason.normal',
  crash: 'game.session.reason.crash',
  stopped: 'game.session.reason.stopped',
  unknown: 'game.session.reason.unknown',
};

function localizeArgWarning(message: string, token: string, t: TFunction): string {
  const m = message.toLowerCase();
  if (m.includes('managed by the tool')) return t('game.warn.managed', { token });
  if (m.includes('unknown argument')) return t('game.warn.unknown', { token });
  if (m.includes('unterminated quote') || m.includes('unterminated')) return t('game.warn.quote');
  if (m.includes('missing value')) return t('game.warn.missing', { token });
  if (m.includes('unexpected value') || m.includes('bare')) return t('game.warn.bare', { token });
  return message;
}

/* ───────────────────────────── Installation card ───────────────────────────── */

function InstallCard() {
  const t = useT();
  const locale = useLocale();
  const install = useAppStore((s) => s.gameInstall);
  const setGameInstall = useAppStore((s) => s.setGameInstall);
  const mods = useAppStore((s) => s.mods);
  const setMods = useAppStore((s) => s.setMods);
  const gameState = useAppStore((s) => s.gameStatus.state);
  const setConfig = useAppStore((s) => s.setConfig);
  const pushToast = useAppStore((s) => s.pushToast);
  const [detecting, setDetecting] = useState(false);
  const [picking, setPicking] = useState(false);
  const [applyingMods, setApplyingMods] = useState(false);

  const dirChange = gameDirChangeInfo(mods);
  const gameBusy = gameState !== 'stopped';

  const applyModsHere = async () => {
    if (applyingMods) return;
    if (gameBusy) {
      pushToast({ kind: 'warning', title: t('mods.blockedTitle'), message: t('mods.blockedHint') });
      return;
    }
    setApplyingMods(true);
    try {
      const res = await rpc('mods:applyLoadout');
      if (res.ok) pushToast({ kind: 'success', title: t('mods.applied'), message: t('mods.appliedHint') });
      else pushToast({ kind: 'error', title: t('mods.applyFailed'), message: localizeModError(res.error, t) });
      try {
        setMods(await rpc('mods:getState'));
      } catch {
        /* mods:state event will follow */
      }
    } catch (err) {
      pushToast({ kind: 'error', title: t('mods.applyFailed'), message: localizeBackendError(err, t) });
    } finally {
      setApplyingMods(false);
    }
  };

  const detect = async (announce = true) => {
    if (detecting) return;
    setDetecting(true);
    try {
      const res = await rpc('game:detectInstall');
      setGameInstall(res);
      if (announce) {
        if (res.found) pushToast({ kind: 'success', title: t('game.detectFound'), message: res.executablePath ?? undefined });
        else pushToast({ kind: 'warning', title: t('game.detectNotFound'), message: t('game.detectNotFoundHint') });
      }
    } catch (err) {
      pushToast({ kind: 'error', title: t('game.detectFailed'), message: localizeBackendError(err, t) });
    } finally {
      setDetecting(false);
    }
  };

  const pickExe = async () => {
    if (picking) return;
    setPicking(true);
    try {
      const files = await rpc('dialog:pickFile', {
        title: t('game.pickTitle'),
        filters: [{ name: 'Gw.exe', extensions: ['exe'] }],
      });
      const file = files[0];
      if (!file) return;
      const cfg = await rpc('config:update', { game: { executablePath: file } });
      setConfig(cfg);
      const res = await rpc('game:detectInstall');
      setGameInstall(res);
      if (res.found) pushToast({ kind: 'success', title: t('game.detectFound') });
      else pushToast({ kind: 'warning', title: t('game.detectNotFound'), message: t('game.detectNotFoundHint') });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setPicking(false);
    }
  };

  const openFolder = async () => {
    try {
      const res = await rpc('app:openPath', { target: 'gameDir' });
      if (!res.ok) pushToast({ kind: 'error', title: t('common.error'), message: res.error ?? t('game.noFolder') });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  const found = !!install?.found;
  const exe = install?.executablePath ?? '';

  return (
    <Card className="game-card">
      <SectionHeader
        title={t('game.install.title')}
        icon={<Gamepad2 size={16} aria-hidden="true" />}
        subtitle={t('game.install.sub')}
        actions={
          found && install ? (
            <Badge tone={install.source === 'config' ? 'accent' : 'info'}>{t(SOURCE_LABEL[install.source])}</Badge>
          ) : (
            <Badge tone="warning" dot>
              {t('game.install.notFoundBadge')}
            </Badge>
          )
        }
      />

      {dirChange.changed && (
        <div className="callout callout-warning game-gamedir" role="alert">
          <TriangleAlert size={16} aria-hidden="true" />
          <div className="grow">
            <div className="callout-title">{t('mods.gameDirChanged.title')}</div>
            <div className="callout-text">
              {t('mods.gameDirChanged.text', {
                from: dirChange.appliedDir ?? t('mods.gameDirChanged.unknown'),
                to: dirChange.currentDir ?? t('mods.gameDirChanged.unknown'),
              })}
            </div>
          </div>
          <span title={gameBusy ? t('mods.blockedHint') : undefined}>
            <Button
              variant="primary"
              size="sm"
              icon={<ShieldCheck size={14} aria-hidden="true" />}
              loading={applyingMods}
              disabled={applyingMods || gameBusy}
              onClick={() => void applyModsHere()}
            >
              {t('mods.gameDirChanged.apply')}
            </Button>
          </span>
        </div>
      )}

      {found ? (
        <>
          <div className="game-path-box">
            <div className="game-path-main">
              <span className="eyebrow">{t('game.install.exeLabel')}</span>
              <span className="game-path mono selectable" title={exe}>
                {exe}
              </span>
            </div>
            <div className="game-path-actions">
              <CopyButton text={exe} label={t('common.copy')} copiedLabel={t('common.copied')} variant="secondary" size="md" />
              <IconButton label={t('game.install.openFolder')} variant="secondary" size="md" onClick={() => void openFolder()}>
                <FolderOpen size={15} aria-hidden="true" />
              </IconButton>
            </div>
          </div>

          <dl className="game-facts">
            <div className="game-fact">
              <dt>{t('game.install.version')}</dt>
              <dd className="mono">{install?.version ?? '–'}</dd>
            </div>
            <div className="game-fact">
              <dt>{t('game.install.datSize')}</dt>
              <dd className="mono">{formatBytes(install?.datSizeBytes, locale)}</dd>
            </div>
            <div className="game-fact">
              <dt>{t('game.install.datModified')}</dt>
              <dd>{formatDateTime(install?.datModifiedAt, locale)}</dd>
            </div>
            <div className="game-fact">
              <dt>{t('game.install.exeModified')}</dt>
              <dd>{formatDateTime(install?.executableModifiedAt, locale)}</dd>
            </div>
          </dl>

          {(install?.warnings.length ?? 0) > 0 && (
            <ul className="callout callout-warning game-warnings">
              {install!.warnings.map((w, i) => (
                <li key={i}>
                  <TriangleAlert size={14} aria-hidden="true" />
                  <span>{w}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <div className="callout callout-warning game-notfound">
          <FolderOpen size={18} aria-hidden="true" />
          <div>
            <div className="callout-title">{t('game.install.notFoundTitle')}</div>
            <div className="callout-text">{t('game.install.notFoundText')}</div>
          </div>
        </div>
      )}

      <div className="game-card-actions">
        <Button
          variant={found ? 'secondary' : 'primary'}
          size="sm"
          icon={<FolderOpen size={15} aria-hidden="true" />}
          loading={picking}
          onClick={() => void pickExe()}
        >
          {t('game.install.pick')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          icon={<RefreshCw size={14} className={cx(detecting && 'spin')} aria-hidden="true" />}
          loading={detecting}
          onClick={() => void detect(true)}
        >
          {t('game.install.redetect')}
        </Button>
        {found && (
          <Button variant="ghost" size="sm" icon={<FolderOpen size={15} aria-hidden="true" />} onClick={() => void openFolder()}>
            {t('game.install.openFolder')}
          </Button>
        )}
      </div>
    </Card>
  );
}

/* ───────────────────────────── Launch & arguments card ───────────────────────────── */

function ArgsCard({
  args,
  setArgs,
  validation,
  validating,
  onLaunch,
}: {
  args: string;
  setArgs: (v: string) => void;
  validation: ArgsValidation | null;
  validating: boolean;
  onLaunch: () => void;
}) {
  const t = useT();
  const config = useAppStore((s) => s.config);
  const setConfig = useAppStore((s) => s.setConfig);
  const pushToast = useAppStore((s) => s.pushToast);
  const openConfirm = useAppStore((s) => s.openConfirm);
  const [presetName, setPresetName] = useState('');
  const [saving, setSaving] = useState(false);

  const presets = config?.game.presets ?? [];
  const activePresetId = config?.game.activePresetId ?? '';
  const activePreset = presets.find((p) => p.id === activePresetId) ?? null;

  const updateConfig = async (patch: Parameters<typeof rpc<'config:update'>>[1]) => {
    try {
      const cfg = await rpc('config:update', patch);
      setConfig(cfg);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  const selectPreset = async (id: string) => {
    const latest = useAppStore.getState().config;
    const p = latest?.game.presets.find((x) => x.id === id) ?? null;
    setArgs(p ? p.args : (latest?.game.extraArgs ?? ''));
    setPresetName(p?.name ?? '');
    await updateConfig({ game: { activePresetId: id || null } });
  };

  const savePreset = async () => {
    const name = presetName.trim();
    if (!name) {
      pushToast({ kind: 'warning', title: t('game.presets.nameRequired') });
      return;
    }
    const latest = useAppStore.getState().config;
    if (!latest) return;
    setSaving(true);
    try {
      // Always build the new array from the latest config state.
      let nextPresets: ArgsPreset[] = latest.game.presets.map((p) => ({ ...p }));
      let targetId: string;
      const existing = nextPresets.find((p) => p.id === latest.game.activePresetId && p.name.toLowerCase() === name.toLowerCase());
      const sameName = existing ?? nextPresets.find((p) => p.name.toLowerCase() === name.toLowerCase());
      if (sameName) {
        targetId = sameName.id;
        nextPresets = nextPresets.map((p) => (p.id === targetId ? { ...p, name, args } : p));
      } else {
        if (nextPresets.length >= 50) {
          pushToast({ kind: 'warning', title: t('game.presets.limit') });
          return;
        }
        targetId = `preset-${Date.now().toString(36)}`;
        nextPresets = [...nextPresets, { id: targetId, name, args }];
      }
      const cfg = await rpc('config:update', { game: { presets: nextPresets, activePresetId: targetId } });
      setConfig(cfg);
      pushToast({ kind: 'success', title: t('game.presets.saved'), message: name });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setSaving(false);
    }
  };

  const deletePreset = () => {
    if (!activePreset) return;
    openConfirm({
      title: t('game.presets.deleteTitle'),
      body: t('game.presets.deleteBody', { name: activePreset.name }),
      confirmLabel: t('game.presets.deleteConfirm'),
      tone: 'danger',
      icon: 'warning',
      onConfirm: async () => {
        const latest = useAppStore.getState().config;
        if (!latest) return;
        const nextPresets = latest.game.presets.filter((p) => p.id !== activePreset.id).map((p) => ({ ...p }));
        const cfg = await rpc('config:update', { game: { presets: nextPresets, activePresetId: null } });
        setConfig(cfg);
        setArgs(cfg.game.extraArgs);
        setPresetName('');
        pushToast({ kind: 'success', title: t('game.presets.deleted'), message: activePreset.name });
      },
    });
  };

  const saveDefaultArgs = async () => {
    await updateConfig({ game: { extraArgs: args } });
    pushToast({ kind: 'success', title: t('game.args.savedDefault') });
  };

  const warnings = validation?.warnings ?? [];
  const ok = validation?.ok ?? true;

  return (
    <Card className="game-card">
      <SectionHeader
        title={t('game.args.title')}
        icon={<Terminal size={16} aria-hidden="true" />}
        subtitle={t('game.args.sub')}
      />

      <div className="game-args-top">
        <Field label={t('game.args.presetLabel')} className="game-args-preset">
          <Select value={activePresetId} onChange={(e) => void selectPreset(e.target.value)} aria-label={t('game.args.presetLabel')}>
            <option value="">{t('game.args.presetNone')}</option>
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('game.args.argsLabel')} className="game-args-textarea">
          <Textarea
            mono
            rows={3}
            value={args}
            spellCheck={false}
            invalid={!ok}
            placeholder={t('game.args.placeholder')}
            aria-label={t('game.args.argsLabel')}
            onChange={(e) => setArgs(e.target.value)}
          />
        </Field>
      </div>

      <div className="game-args-valid" aria-live="polite">
        {validating && !validation ? (
          <span className="game-args-valid-line dim">{t('game.args.checking')}</span>
        ) : !ok ? (
          <div className="callout callout-danger">
            <TriangleAlert size={15} aria-hidden="true" />
            <div>
              <div className="callout-title">{t('game.args.invalid')}</div>
              {warnings.map((w, i) => (
                <div className="callout-text" key={i}>
                  {localizeArgWarning(w.message, w.token, t)}
                </div>
              ))}
            </div>
          </div>
        ) : warnings.length > 0 ? (
          <ul className="game-arg-warnings">
            {warnings.map((w, i) => (
              <li key={i}>
                <TriangleAlert size={14} aria-hidden="true" />
                <span>{localizeArgWarning(w.message, w.token, t)}</span>
              </li>
            ))}
          </ul>
        ) : validation ? (
          <span className="game-args-valid-line is-ok">
            <CheckCircle2 size={14} aria-hidden="true" /> {t('game.args.valid')}
          </span>
        ) : null}
      </div>

      <div className="game-args-save">
        <Input
          inputSize="sm"
          value={presetName}
          maxLength={40}
          placeholder={t('game.args.presetNamePlaceholder')}
          aria-label={t('game.args.presetNameLabel')}
          onChange={(e) => setPresetName(e.target.value)}
          icon={<ListChecks size={14} aria-hidden="true" />}
        />
        <Button variant="secondary" size="sm" icon={<Save size={14} aria-hidden="true" />} loading={saving} onClick={() => void savePreset()}>
          {t('game.args.savePreset')}
        </Button>
        {activePreset && (
          <IconButton label={t('game.args.deletePreset')} variant="ghost" size="sm" tone="danger" onClick={deletePreset}>
            <Trash2 size={15} aria-hidden="true" />
          </IconButton>
        )}
        {!activePreset && (
          <Button variant="ghost" size="sm" icon={<Save size={14} aria-hidden="true" />} onClick={() => void saveDefaultArgs()}>
            {t('game.args.saveDefault')}
          </Button>
        )}
      </div>

      <p className="game-hint">
        <ShieldAlert size={14} aria-hidden="true" /> {t('game.args.managedHint')}
      </p>

      <div className="game-args-preview">
        <span className="eyebrow">{t('game.args.previewLabel')}</span>
        <code className="mono selectable" title={validation?.normalized ?? args}>
          {validation?.normalized || t('game.args.previewEmpty')}
        </code>
      </div>

      <div className="game-card-actions">
        <Button variant="primary" icon={<Play size={15} fill="currentColor" aria-hidden="true" />} disabled={!ok} onClick={onLaunch}>
          {t('game.launchWithArgs')}
        </Button>
      </div>
    </Card>
  );
}

/* ───────────────────────────── Auto-login card ───────────────────────────── */

function AutoLoginCard() {
  const t = useT();
  const config = useAppStore((s) => s.config);
  const secrets = useAppStore((s) => s.secrets);
  const bridge = useAppStore((s) => s.bridge);
  const setConfig = useAppStore((s) => s.setConfig);
  const setSecrets = useAppStore((s) => s.setSecrets);
  const pushToast = useAppStore((s) => s.pushToast);

  const [email, setEmail] = useState(config?.game.email ?? '');
  const [character, setCharacter] = useState(config?.game.characterName ?? '');
  const [password, setPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);

  const savedChars = config?.game.savedCharacterNames ?? [];
  // Suggestions: saved names + live bridge roster (only while a bridge snapshot is connected).
  const rosterNames = bridge && bridge.status.state === 'connected' ? bridgeRosterNames(bridge) : [];
  const suggestions = useMemo(() => characterSuggestions(savedChars, rosterNames), [savedChars, rosterNames]);
  const characterTrimmed = character.trim();

  useEffect(() => {
    setEmail(config?.game.email ?? '');
  }, [config?.game.email]);
  useEffect(() => {
    setCharacter(config?.game.characterName ?? '');
  }, [config?.game.characterName]);

  const commitGame = async (patch: { email?: string; characterName?: string; autoLogin?: boolean }) => {
    try {
      const cfg = await rpc('config:update', { game: patch });
      setConfig(cfg);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  /** Commits the character name and (when valid and new) appends it to the saved list. */
  const commitCharacter = async (raw: string) => {
    const latest = useAppStore.getState().config;
    if (!latest) return;
    const name = raw.trim();
    const patch: { characterName?: string; savedCharacterNames?: string[] } = {};
    if ((latest.game.characterName ?? '') !== name) patch.characterName = name;
    if (name) {
      const savedResult = addSavedCharacter(latest.game.savedCharacterNames ?? [], name);
      if (savedResult.added) patch.savedCharacterNames = savedResult.list;
      else if (savedResult.reason === 'limit') pushToast({ kind: 'warning', title: t('game.login.savedLimit') });
    }
    if (patch.characterName === undefined && patch.savedCharacterNames === undefined) return;
    try {
      const cfg = await rpc('config:update', { game: patch });
      setConfig(cfg);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  const removeSaved = async (name: string) => {
    const latest = useAppStore.getState().config;
    if (!latest) return;
    const next = removeSavedCharacter(latest.game.savedCharacterNames ?? [], name);
    try {
      const cfg = await rpc('config:update', { game: { savedCharacterNames: next } });
      setConfig(cfg);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  const onCharacterChange = (value: string) => {
    setCharacter(value);
    // Picking a suggestion (datalist) commits name + saved list immediately; free text commits on blur.
    const trimmed = value.trim();
    const match = trimmed ? suggestions.find((n) => n.toLowerCase() === trimmed.toLowerCase()) : undefined;
    if (match) void commitCharacter(match);
  };

  const setPasswordSecret = async () => {
    if (!password || pwBusy) return;
    setPwBusy(true);
    try {
      const status = await rpc('secrets:set', { key: 'gamePassword', value: password });
      setSecrets(status);
      setPassword('');
      pushToast({ kind: 'success', title: t('game.login.passwordSaved') });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setPwBusy(false);
    }
  };

  const clearPassword = async () => {
    if (pwBusy) return;
    setPwBusy(true);
    try {
      const status = await rpc('secrets:set', { key: 'gamePassword', value: null });
      setSecrets(status);
      setPassword('');
      pushToast({ kind: 'success', title: t('game.login.passwordRemoved') });
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    } finally {
      setPwBusy(false);
    }
  };

  return (
    <Card className="game-card">
      <SectionHeader
        title={t('game.login.title')}
        icon={<KeyRound size={16} aria-hidden="true" />}
        actions={
          <Toggle
            checked={config?.game.autoLogin ?? false}
            onChange={(next) => void commitGame({ autoLogin: next })}
            label={t('game.login.toggle')}
            size="sm"
          />
        }
      />
      <p className="game-card-lead">{t('game.login.lead')}</p>

      <div className={cx('game-login-fields', !config?.game.autoLogin && 'is-inactive')}>
        <Field label={t('game.login.email')} htmlFor="game-email">
          <Input
            id="game-email"
            type="email"
            value={email}
            autoComplete="off"
            spellCheck={false}
            placeholder="name@example.com"
            onChange={(e) => setEmail(e.target.value)}
            onBlur={() => {
              if ((config?.game.email ?? '') !== email.trim()) void commitGame({ email: email.trim() });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
            icon={<UserRound size={15} aria-hidden="true" />}
          />
        </Field>

        <Field label={t('game.login.password')} htmlFor="game-password" hint={t('game.login.passwordHint')}>
          <div className="game-password-row">
            <Input
              id="game-password"
              ref={passwordRef}
              type="password"
              value={password}
              autoComplete="new-password"
              spellCheck={false}
              placeholder={secrets.gamePassword ? t('game.login.passwordStored') : t('game.login.passwordEmpty')}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void setPasswordSecret();
              }}
              icon={<KeyRound size={15} aria-hidden="true" />}
            />
            <Button variant="secondary" size="md" loading={pwBusy} disabled={!password} onClick={() => void setPasswordSecret()}>
              {t('game.login.passwordSet')}
            </Button>
          </div>
        </Field>
        {secrets.gamePassword && (
          <div className="game-password-state">
            <Badge tone="success" icon={<CheckCircle2 size={12} aria-hidden="true" />}>
              {t('game.login.passwordIsSet')}
            </Badge>
            <button type="button" className="link-btn danger" onClick={() => void clearPassword()} disabled={pwBusy}>
              {t('game.login.passwordRemove')}
            </button>
          </div>
        )}

        <Field
          label={t('game.login.character')}
          htmlFor="game-character"
          hint={characterTrimmed ? t('game.login.characterHintChosen') : t('game.login.characterHintEmpty')}
        >
          <Input
            id="game-character"
            list="game-character-suggestions"
            value={character}
            maxLength={60}
            spellCheck={false}
            autoComplete="off"
            placeholder={t('game.login.characterPlaceholder')}
            onChange={(e) => onCharacterChange(e.target.value)}
            onBlur={() => {
              if ((config?.game.characterName ?? '') !== characterTrimmed) void commitCharacter(character);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
            icon={<Gamepad2 size={15} aria-hidden="true" />}
          />
          <datalist id="game-character-suggestions">
            {suggestions.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </Field>

        <div className="game-saved-chars">
          <div className="game-saved-head">
            <span className="eyebrow">{t('game.login.savedTitle')}</span>
            <span className="tiny dim">{t('game.login.savedSub')}</span>
          </div>
          {savedChars.length === 0 ? (
            <div className="game-saved-empty tiny dim">{t('game.login.savedEmpty')}</div>
          ) : (
            <div className="game-saved-list" role="list" aria-label={t('game.login.savedTitle')}>
              {savedChars.map((name) => {
                const active = characterTrimmed.toLowerCase() === name.toLowerCase();
                return (
                  <span key={name} className={cx('game-saved-chip', active && 'is-active')} role="listitem">
                    <button
                      type="button"
                      className="game-saved-use"
                      title={t('game.login.savedUse', { name })}
                      aria-pressed={active}
                      onClick={() => {
                        setCharacter(name);
                        void commitCharacter(name);
                      }}
                    >
                      {name}
                    </button>
                    <button
                      type="button"
                      className="game-saved-remove"
                      aria-label={t('game.login.savedRemove', { name })}
                      title={t('game.login.savedRemove', { name })}
                      onClick={() => void removeSaved(name)}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </span>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {!config?.game.autoLogin && <div className="game-inactive-note">{t('game.login.inactiveNote')}</div>}

      <div className="callout callout-warning game-security">
        <ShieldAlert size={16} aria-hidden="true" />
        <div>
          <div className="callout-title">{t('game.login.securityTitle')}</div>
          <div className="callout-text">{t('game.login.securityText')}</div>
          {!secrets.encryptionAvailable && (
            <div className="callout-text callout-strong">{t('game.login.noEncryption')}</div>
          )}
        </div>
      </div>
    </Card>
  );
}

/* ───────────────────────────── Behaviour card ───────────────────────────── */

function BehaviourCard() {
  const t = useT();
  const config = useAppStore((s) => s.config);
  const setConfig = useAppStore((s) => s.setConfig);
  const pushToast = useAppStore((s) => s.pushToast);

  const commit = async (patch: {
    autoRestartOnCrash?: boolean;
    maxAutoRestarts?: number;
    detectPatches?: boolean;
    autoEnterCharacter?: boolean;
  }) => {
    try {
      const cfg = await rpc('config:update', { game: patch });
      setConfig(cfg);
    } catch (err) {
      pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
    }
  };

  return (
    <Card className="game-card">
      <SectionHeader title={t('game.behaviour.title')} icon={<RefreshCw size={16} aria-hidden="true" />} />
      <div className="game-setting-row">
        <div>
          <div className="game-setting-title">{t('game.behaviour.restartTitle')}</div>
          <div className="game-setting-text">{t('game.behaviour.restartText')}</div>
        </div>
        <Toggle
          checked={config?.game.autoRestartOnCrash ?? false}
          onChange={(next) => void commit({ autoRestartOnCrash: next })}
          label={t('game.behaviour.restartTitle')}
          hideLabel
        />
      </div>
      <div className={cx('game-setting-row', !config?.game.autoRestartOnCrash && 'is-disabled')}>
        <div>
          <div className="game-setting-title">{t('game.behaviour.maxRestartsTitle')}</div>
          <div className="game-setting-text">{t('game.behaviour.maxRestartsText')}</div>
        </div>
        <Stepper
          value={config?.game.maxAutoRestarts ?? 2}
          min={0}
          max={5}
          onChange={(next) => void commit({ maxAutoRestarts: next })}
          decreaseLabel={t('game.behaviour.decrease')}
          increaseLabel={t('game.behaviour.increase')}
          label={t('game.behaviour.maxRestartsTitle')}
        />
      </div>
      <div className="game-setting-row">
        <div>
          <div className="game-setting-title">{t('game.behaviour.patchTitle')}</div>
          <div className="game-setting-text">{t('game.behaviour.patchText')}</div>
        </div>
        <Toggle
          checked={config?.game.detectPatches ?? true}
          onChange={(next) => void commit({ detectPatches: next })}
          label={t('game.behaviour.patchTitle')}
          hideLabel
        />
      </div>
      <div className="game-setting-row">
        <div>
          <div className="game-setting-title">{t('game.behaviour.autoEnterTitle')}</div>
          <div className="game-setting-text">{t('game.behaviour.autoEnterText')}</div>
        </div>
        <Toggle
          checked={config?.game.autoEnterCharacter ?? false}
          onChange={(next) => void commit({ autoEnterCharacter: next })}
          label={t('game.behaviour.autoEnterTitle')}
          hideLabel
        />
      </div>
    </Card>
  );
}

/* ───────────────────────────── Sessions card ───────────────────────────── */

function SessionsCard() {
  const t = useT();
  const locale = useLocale();
  const clock = useClock();
  const sessions = useAppStore((s) => s.sessions);
  const setSessions = useAppStore((s) => s.setSessions);
  const pushToast = useAppStore((s) => s.pushToast);
  const [limit, setLimit] = useState(12);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (l: number) => {
      setLoading(true);
      try {
        const list = await rpc('game:sessions', { limit: l });
        setSessions(list);
      } catch (err) {
        pushToast({ kind: 'error', title: t('common.error'), message: localizeBackendError(err, t) });
      } finally {
        setLoading(false);
      }
    },
    [setSessions, pushToast, t],
  );

  useEffect(() => {
    void load(50);
  }, [load]);

  const visible = sessions.slice(0, limit);
  const totals = useMemo(() => {
    let total = 0;
    for (const s of sessions) total += Math.max(0, s.durationSeconds || 0);
    return { count: sessions.length, total };
  }, [sessions]);

  return (
    <Card className="game-card">
      <SectionHeader
        title={t('game.sessions.title')}
        icon={<History size={16} aria-hidden="true" />}
        subtitle={t('game.sessions.sub')}
        actions={
          <Button variant="ghost" size="sm" icon={<RefreshCw size={14} className={cx(loading && 'spin')} aria-hidden="true" />} onClick={() => void load(50)}>
            {t('common.refresh')}
          </Button>
        }
      />
      {sessions.length === 0 ? (
        <EmptyState
          compact
          icon={<History size={20} aria-hidden="true" />}
          title={t('game.sessions.emptyTitle')}
          text={t('game.sessions.emptyText')}
        />
      ) : (
        <>
          <div className="sessions-table" role="table" aria-label={t('game.sessions.title')}>
            <div className="sessions-row sessions-head" role="row">
              <span role="columnheader">{t('game.sessions.colStart')}</span>
              <span role="columnheader">{t('game.sessions.colDuration')}</span>
              <span role="columnheader" className="sessions-col-char">
                {t('game.sessions.colCharacter')}
              </span>
              <span role="columnheader">{t('game.sessions.colReason')}</span>
              <span role="columnheader" className="sessions-col-exit">
                {t('game.sessions.colExit')}
              </span>
            </div>
            {visible.map((s: PlaySession) => (
              <div className="sessions-row" role="row" key={s.id}>
                <span role="cell" className="sessions-date" title={formatDateTime(s.startedAt, locale, { dateStyle: 'medium', timeStyle: 'medium' })}>
                  <span className="sessions-date-main">{formatDate(s.startedAt, locale, { day: '2-digit', month: 'short' })}</span>
                  <span className="sessions-date-time dim">{formatRelativeTime(s.startedAt, locale, clock)}</span>
                </span>
                <span role="cell" className="mono sessions-dur">
                  {formatPlaytime(s.durationSeconds, locale)}
                </span>
                <span role="cell" className="sessions-col-char truncate" title={s.characterName ?? undefined}>
                  {s.characterName ?? '–'}
                </span>
                <span role="cell">
                  <Badge tone={REASON_TONE[s.reason] ?? 'neutral'} dot>
                    {t(REASON_KEY[s.reason] ?? 'game.session.reason.unknown')}
                  </Badge>
                </span>
                <span role="cell" className="mono dim sessions-col-exit">
                  {s.exitCode === null ? '–' : s.exitCode}
                </span>
              </div>
            ))}
          </div>
          {limit < sessions.length && (
            <div className="sessions-more">
              <Button variant="secondary" size="sm" loading={loading} onClick={() => setLimit((l) => l + 12)}>
                {t('game.sessions.loadMore', { count: Math.min(12, sessions.length - limit) })}
              </Button>
            </div>
          )}
          <div className="sessions-footer">
            <span>
              {t('game.sessions.totalSessions')} <strong className="mono">{totals.count}</strong>
            </span>
            <span>
              {t('game.sessions.totalTime')} <strong className="mono">{formatPlaytime(totals.total, locale)}</strong>
            </span>
          </div>
        </>
      )}
    </Card>
  );
}

/* ───────────────────────────── Game view ───────────────────────────── */

export function GameView() {
  const t = useT();
  const locale = useLocale();
  const gameStatus = useAppStore((s) => s.gameStatus);
  const { launch, stop } = useGameControl();
  const seconds = useSessionSeconds();
  const state = gameStatus.state;
  const running = state === 'running';
  const active = state !== 'stopped';

  const initialArgs = useMemo(() => {
    const cfg = useAppStore.getState().config;
    const preset = cfg?.game.presets.find((p) => p.id === cfg.game.activePresetId);
    return preset ? preset.args : (cfg?.game.extraArgs ?? '');
  }, []);
  const [args, setArgs] = useState(initialArgs);
  const [validation, setValidation] = useState<ArgsValidation | null>(null);
  const [validating, setValidating] = useState(false);
  const [launching, setLaunching] = useState(false);
  const argsLatest = useRef(args);
  argsLatest.current = args;

  // Live argument validation (debounced).
  useEffect(() => {
    let cancelled = false;
    setValidating(true);
    const id = window.setTimeout(async () => {
      try {
        const res = await rpc('game:validateArgs', { args });
        if (!cancelled) setValidation(res);
      } catch {
        if (!cancelled) setValidation({ ok: true, warnings: [], normalized: args });
      } finally {
        if (!cancelled) setValidating(false);
      }
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, [args]);

  const onLaunch = async () => {
    if (launching) return;
    setLaunching(true);
    try {
      await launch({ presetId: null, argsOverride: argsLatest.current });
    } finally {
      setLaunching(false);
    }
  };

  return (
    <div className="view game-view">
      <PageHeader
        eyebrow={t('nav.group.play')}
        title={t('game.title')}
        subtitle={t('game.subtitle')}
        actions={
          <>
            {active && (
              <Badge tone={running ? 'success' : 'warning'} dot>
                {running
                  ? t('game.runtime.running', { time: formatClock(seconds) })
                  : state === 'starting'
                    ? t('game.runtime.starting')
                    : t('game.runtime.stopping')}
              </Badge>
            )}
            {running ? (
              <Button variant="danger-outline" icon={<Square size={14} fill="currentColor" aria-hidden="true" />} onClick={() => void stop()}>
                {t('game.stopCta')} · <span className="mono">{formatClock(seconds)}</span>
              </Button>
            ) : (
              <Button
                variant="primary"
                icon={<Play size={15} fill="currentColor" aria-hidden="true" />}
                loading={launching || state === 'starting'}
                disabled={state === 'stopping' || validation?.ok === false}
                onClick={() => void onLaunch()}
              >
                {state === 'starting' ? t('game.runtime.starting') : t('game.startCta')}
              </Button>
            )}
          </>
        }
      />

      {active && (
        <div className={cx('runtime-strip', running ? 'is-running' : 'is-transition')} role="status">
          <span className={cx('runtime-dot', running && 'is-pulsing')} aria-hidden="true" />
          <span className="runtime-title">
            {running
              ? t('game.runtime.runningLong', { character: gameStatus.characterName ?? t('dash.hero.characterUnknown') })
              : state === 'starting'
                ? t('game.runtime.startingLong')
                : t('game.runtime.stoppingLong')}
          </span>
          {running && <span className="runtime-timer mono">{formatClock(seconds)}</span>}
          {gameStatus.pid && <span className="runtime-meta mono">PID {gameStatus.pid}</span>}
          {gameStatus.external && <Badge tone="warning">{t('game.runtime.external')}</Badge>}
          <span className="runtime-spacer" />
          {running && (
            <span className="runtime-meta dim">
              {t('game.runtime.since', { time: formatDateTime(gameStatus.startedAt, locale, { hour: '2-digit', minute: '2-digit' }) })}
            </span>
          )}
        </div>
      )}

      <div className="game-layout">
        <div className="game-col-main">
          <InstallCard />
          <ArgsCard args={args} setArgs={setArgs} validation={validation} validating={validating} onLaunch={() => void onLaunch()} />
          <SessionsCard />
        </div>
        <div className="game-col-side">
          <AutoLoginCard />
          <BehaviourCard />
          <Card className="game-tip-card">
            <div className="game-tip-icon">
              <ExternalLink size={16} aria-hidden="true" />
            </div>
            <div>
              <div className="game-setting-title">{t('game.tip.title')}</div>
              <p className="game-setting-text">{t('game.tip.text')}</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

export default GameView;
