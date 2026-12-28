import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ApiMode,
  BridgeState,
  DiagnosticCheck,
  DiagnosticsReport,
  GameInstallInfo,
  ModConflict,
  PathsInfo,
  TradeChannel,
  TradeStatus,
} from '@shared/contracts';

export interface DiagnosticsInput {
  paths: PathsInfo;
  install: GameInstallInfo | null;
  /** True when the detected executable currently exists on disk. */
  executableExists: boolean;
  encryptionAvailable: boolean;
  tradeStatus: TradeStatus | null;
  /** ReforgedBridge (own API) status; optional for older callers/tests. */
  bridgeStatus?: { state: BridgeState; mode: ApiMode; enabled?: boolean; error?: string | null } | null;
  mods: { conflicts: ModConflict[]; needsApply: boolean } | null;
  configWritable: boolean;
  configLoadOk: boolean;
  autostart: boolean | null;
  generatedAt?: string;
}

export const DIAGNOSTIC_IDS = Object.freeze([
  'game-install',
  'game-executable',
  'encryption',
  'trade-kamadan',
  'trade-ascalon',
  'refbridge',
  'mods-state',
  'config-writable',
  'autostart',
] as const);

function tradeCheck(status: TradeStatus | null, channel: TradeChannel, label: string): DiagnosticCheck {
  if (!status) {
    return { id: `trade-${channel}`, ok: null, detail: `${label}: trade service unavailable in this build step` };
  }
  const channelStatus = status.channels?.[channel];
  const state = channelStatus?.state ?? 'disabled';
  const ok = state === 'connected';
  const error = channelStatus?.error ? ` – ${channelStatus.error}` : '';
  return { id: `trade-${channel}`, ok, detail: `${label}: ${state}${error}` };
}

/**
 * Build the diagnostics report from cheap, in-memory state only (no network probes on call).
 * Check ids are stable: game-install, game-executable, encryption, trade-kamadan, trade-ascalon,
 * refbridge, mods-state, config-writable, autostart.
 */
export function collectDiagnostics(input: DiagnosticsInput): DiagnosticsReport {
  const checks: DiagnosticCheck[] = [];

  const install = input.install;
  checks.push({
    id: 'game-install',
    ok: install?.found === true,
    detail: install?.found
      ? `Found via ${install.source}: ${install.directory ?? install.executablePath ?? ''}`
      : 'No game installation detected',
  });

  checks.push({
    id: 'game-executable',
    ok: install?.found === true && input.executableExists,
    detail:
      install?.found && install.executablePath
        ? input.executableExists
          ? install.executablePath
          : `Executable missing: ${install.executablePath}`
        : 'Gw.exe not found',
  });

  checks.push({
    id: 'encryption',
    ok: input.encryptionAvailable,
    detail: input.encryptionAvailable
      ? 'safeStorage encryption is available'
      : 'OS encryption unavailable; secrets are only base64-obfuscated',
  });

  checks.push(tradeCheck(input.tradeStatus, 'kamadan', 'Kamadan'));
  checks.push(tradeCheck(input.tradeStatus, 'ascalon', 'Ascalon'));

  // ReforgedBridge (own API): connected = ok; error or explicit bridge-only unavailable = false;
  // scanning / neutral unavailable / disabled = neutral (null).
  if (!input.bridgeStatus) {
    checks.push({ id: 'refbridge', ok: null, detail: 'ReforgedBridge status unavailable' });
  } else {
    const { state, mode, enabled, error } = input.bridgeStatus;
    const suffix = error ? ` – ${error}` : '';
    if (enabled === false) {
      checks.push({ id: 'refbridge', ok: null, detail: 'ReforgedBridge disabled' });
    } else if (state === 'connected') {
      checks.push({ id: 'refbridge', ok: true, detail: 'ReforgedBridge connected' });
    } else if (state === 'error') {
      checks.push({ id: 'refbridge', ok: false, detail: `ReforgedBridge error${suffix}` });
    } else if (mode === 'bridge' && state === 'unavailable') {
      checks.push({ id: 'refbridge', ok: false, detail: `ReforgedBridge not running (bridge mode)${suffix}` });
    } else if (state === 'scanning') {
      checks.push({ id: 'refbridge', ok: null, detail: 'Scanning for ReforgedBridge' });
    } else {
      checks.push({ id: 'refbridge', ok: null, detail: `ReforgedBridge not running${suffix}` });
    }
  }

  if (!input.mods) {
    checks.push({ id: 'mods-state', ok: null, detail: 'Mods service unavailable in this build step' });
  } else {
    const errors = input.mods.conflicts.filter((c) => c.severity === 'error');
    const ok = errors.length === 0 && !input.mods.needsApply;
    const details: string[] = [];
    if (input.mods.needsApply) details.push('Loadout changes pending apply');
    if (errors.length > 0) details.push(...errors.map((c) => c.message));
    checks.push({ id: 'mods-state', ok, detail: details.length > 0 ? details.join('; ') : 'Mod loadout is applied' });
  }

  checks.push({
    id: 'config-writable',
    ok: input.configWritable && input.configLoadOk,
    detail: !input.configLoadOk
      ? 'config.json was corrupt and could not be restored from backup'
      : input.configWritable
        ? 'Configuration is writable'
        : 'User data folder is not writable',
  });

  // Autostart is optional: enabled = ok, disabled/unavailable = neutral (null), never a failure.
  checks.push({
    id: 'autostart',
    ok: input.autostart === true ? true : null,
    detail:
      input.autostart === null
        ? 'Autostart status unavailable'
        : input.autostart
          ? 'Autostart is enabled'
          : 'Autostart is disabled',
  });

  return {
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    checks,
    paths: input.paths,
  };
}

/** Probe that the user data folder accepts a write (creates + removes a temp file). */
export function probeWritable(userDataPath: string): boolean {
  try {
    mkdirSync(userDataPath, { recursive: true });
    const probe = join(userDataPath, `.write-test-${process.pid}`);
    writeFileSync(probe, 'ok', 'utf8');
    unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}
