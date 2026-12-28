import { join } from 'node:path';
import type { AppConfig, BuildRecord, FileFilter } from '@shared/contracts';
import { isPlainObject, errorMessage } from '@shared/domain/util';
import type { LoggerLike } from './common';
import type { ConfigService } from './configService';
import type { BuildsService } from './buildsService';
import { readTextFileSafe, writeFileAtomic } from './fsUtil';

export const BACKUP_FORMAT = 'gw-reforged-backup';
export const BACKUP_VERSION = 1;

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  exportedAt: string;
  config: AppConfig;
  builds: BuildRecord[];
}

export interface BackupDialogResult {
  canceled: boolean;
  filePaths: string[];
}

/** Minimal Electron dialog port (injectable for tests). */
export interface BackupDialogPort {
  showSaveDialog(options: {
    title: string;
    defaultPath: string;
    filters: FileFilter[];
  }): Promise<{ canceled: boolean; filePath?: string }>;
  showOpenDialog(options: {
    title: string;
    properties: ('openFile' | 'multiSelections')[];
    filters: FileFilter[];
  }): Promise<BackupDialogResult>;
}

export interface BackupServiceOptions {
  /** Folder used as default location for exports (usually the user's Documents folder). */
  documentsDir: string;
  configService: ConfigService;
  buildsService: BuildsService;
  dialog: BackupDialogPort;
  logger?: LoggerLike;
  now?: () => Date;
}

/**
 * Backup export/import of config + builds (never secrets: no password, no webhook, hasWebhook
 * forced false in the file and re-derived from the secrets store on import).
 */
export class BackupService {
  private readonly options: BackupServiceOptions;
  private readonly logger?: LoggerLike;
  private readonly now: () => Date;

  constructor(options: BackupServiceOptions) {
    this.options = options;
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date());
  }

  async exportBackup(): Promise<{ ok: boolean; path?: string; error?: string }> {
    try {
      const stamp = this.now().toISOString().slice(0, 10).replace(/-/g, '');
      const defaultPath = this.options.documentsDir
        ? join(this.options.documentsDir, `gw-reforged-backup-${stamp}.json`)
        : `gw-reforged-backup-${stamp}.json`;
      const picked = await this.options.dialog.showSaveDialog({
        title: 'Export GW Reforged backup',
        defaultPath,
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (picked.canceled || !picked.filePath) return { ok: false };

      const config = this.options.configService.getConfig();
      // Never include secrets or secret-derived state in backups.
      const sanitizedConfig: AppConfig = {
        ...config,
        discord: { ...config.discord, hasWebhook: false },
      };
      const payload: BackupFile = {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        exportedAt: this.now().toISOString(),
        config: sanitizedConfig,
        builds: this.options.buildsService.getRecords(),
      };
      writeFileAtomic(picked.filePath, `${JSON.stringify(payload, null, 2)}\n`);
      this.logger?.info(`Backup exported to ${picked.filePath}`);
      return { ok: true, path: picked.filePath };
    } catch (err) {
      this.logger?.error('Backup export failed', errorMessage(err));
      return { ok: false, error: `Backup export failed: ${errorMessage(err)}` };
    }
  }

  async importBackup(): Promise<{ ok: boolean; config?: AppConfig; error?: string }> {
    try {
      const picked = await this.options.dialog.showOpenDialog({
        title: 'Import GW Reforged backup',
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (picked.canceled || picked.filePaths.length === 0) return { ok: false };
      const filePath = picked.filePaths[0];
      const text = readTextFileSafe(filePath);
      if (text === null) return { ok: false, error: 'Unable to read the selected backup file' };

      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return { ok: false, error: 'Invalid backup file: not valid JSON' };
      }
      if (!isPlainObject(parsed)) return { ok: false, error: 'Invalid backup file' };
      if (parsed.format !== BACKUP_FORMAT) return { ok: false, error: 'Invalid backup file: unknown format' };
      if (parsed.version !== BACKUP_VERSION) return { ok: false, error: 'Unsupported backup version' };
      if (!isPlainObject(parsed.config)) return { ok: false, error: 'Invalid backup file: config is missing' };
      if (!Array.isArray(parsed.builds)) return { ok: false, error: 'Invalid backup file: builds must be a list' };

      const current = this.options.configService.getConfig();
      // Preserve runtime-only HUD visibility; everything else comes from the backup. Older
      // backups may still carry a legacy block — sanitizeConfig ignores it silently.
      const rawConfig = parsed.config as Record<string, unknown>;
      const rawWindow = isPlainObject(rawConfig.window) ? rawConfig.window : {};
      const configForImport: Record<string, unknown> = {
        ...rawConfig,
        window: { ...rawWindow, hudOpen: current.window.hudOpen },
      };
      // Atomic import: both payloads are validated before anything is written. Builds are
      // persisted first (validates every entry + atomic builds.json write); if that fails
      // nothing is touched. Only then is the config replaced; if the config write fails, the
      // previous builds are restored so config.json and builds.json never mix two backups.
      const previousBuilds = this.options.buildsService.getRecords();
      let buildsReplaced = false;
      let configReplaced = false;
      try {
        this.options.buildsService.importBuilds(parsed.builds);
        buildsReplaced = true;
        const replaced = this.options.configService.replaceConfig(configForImport);
        configReplaced = true;
        for (const warning of replaced.warnings) this.logger?.warn(`Backup config: ${warning}`);
        this.logger?.info(`Backup imported from ${filePath}`);
        return { ok: true, config: replaced.config };
      } catch (err) {
        if (buildsReplaced && !configReplaced) {
          try {
            this.options.buildsService.importBuilds(previousBuilds);
          } catch (rollbackErr) {
            this.logger?.error('Failed to restore previous builds after backup import error', errorMessage(rollbackErr));
          }
        }
        throw err;
      }
    } catch (err) {
      this.logger?.error('Backup import failed', errorMessage(err));
      return { ok: false, error: `Backup import failed: ${errorMessage(err)}` };
    }
  }
}
