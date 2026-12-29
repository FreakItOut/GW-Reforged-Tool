// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { localizeBackendError, mapBackendError } from '@renderer/lib/errors';
import { translate } from '@renderer/i18n';

const tDe = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('de', key, vars);
const tEn = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);

describe('localizeBackendError — mapped backend error families (DE/EN)', () => {
  it('updater errors: checksum mismatch, download failed, manifest/network/rate-limit, not supported, cancelled', () => {
    const checksumDe = localizeBackendError('checksum_mismatch', tDe);
    expect(checksumDe).toContain('SHA-256-Prüfsumme stimmt nicht überein');
    expect(checksumDe).toContain('(checksum_mismatch)');
    const checksumEn = localizeBackendError('checksum_mismatch', tEn);
    expect(checksumEn.toLowerCase()).toContain('checksum mismatch');
    expect(checksumEn).toContain('(checksum_mismatch)');

    expect(localizeBackendError('download failed', tDe)).toContain('Download fehlgeschlagen.');
    expect(localizeBackendError('download failed', tDe)).toContain('(download failed)');

    const net = localizeBackendError('network: timeout', tDe);
    expect(net).toContain('Netzwerkfehler: timeout');
    expect(net).toContain('(network: timeout)');

    const http403 = localizeBackendError('http 403', tDe);
    expect(http403).toContain('Zugriff verweigert (HTTP 403)');
    expect(http403).toContain('GitHub');

    expect(localizeBackendError('no_release', tDe)).toContain('Kein veröffentlichtes Release gefunden.');
    expect(localizeBackendError('invalid_feed', tDe)).toContain('Ungültiges Update-Manifest');
    expect(localizeBackendError('invalid_version', tDe)).toContain('Ungültige Versionsangabe');
    expect(localizeBackendError('no_checksum', tDe)).toContain('SHA-256-Prüfsumme');

    const unsupported = localizeBackendError('unsupported', tDe);
    expect(unsupported).toContain('werden in dieser Umgebung nicht unterstützt');
    expect(unsupported).toContain('(unsupported)');
    expect(localizeBackendError('Updates cannot be installed in development mode', tDe)).toContain('nicht unterstützt');
    expect(localizeBackendError('unsupported: insecure redirect', tDe)).toContain('nicht unterstützt');

    expect(localizeBackendError('Update was cancelled', tDe)).toContain('Update wurde abgebrochen.');
    expect(localizeBackendError('No verified downloaded update', tDe)).toContain('Kein heruntergeladenes Update vorhanden.');
    expect(localizeBackendError('Downloaded update is missing', tDe)).toContain('Kein heruntergeladenes Update vorhanden.');
    expect(localizeBackendError('Application is shutting down', tDe)).toContain('Die App wird gerade beendet.');
    expect(localizeBackendError('Installation already in progress', tDe)).toContain('Es läuft bereits ein Vorgang');
  });

  it('game launch / stop failures', () => {
    const stopDe = localizeBackendError('Could not stop the game', tDe);
    expect(stopDe).toBe('Das Spiel konnte nicht beendet werden. (Could not stop the game)');
    // English mapped text already contains the raw message → no duplicate parentheses.
    expect(localizeBackendError('Could not stop the game', tEn)).toBe('Could not stop the game.');

    expect(localizeBackendError('Game installation not found', tDe)).toContain('Guild Wars Reforged wurde nicht gefunden');
    expect(localizeBackendError('Game is already running', tDe)).toContain('Das Spiel läuft bereits.');
    expect(localizeBackendError('Game is not running', tDe)).toBe('Das Spiel läuft nicht. (Game is not running)');
    expect(localizeBackendError('Game is still starting', tDe)).toBe('Das Spiel startet noch – bitte warten. (Game is still starting)');
    expect(localizeBackendError('Timed out waiting for the game process to start', tDe)).toContain('Zeitüberschreitung beim Warten auf den Spielstart.');
    expect(localizeBackendError('Failed to start the game', tDe)).toContain('Das Spiel konnte nicht gestartet werden.');
    expect(localizeBackendError('The game process did not report a pid', tDe)).toContain('keine Prozess-ID gemeldet');
    expect(localizeBackendError('Character restart is in progress', tDe)).toContain('Ein Charakter-Neustart läuft bereits.');
    expect(localizeBackendError('Could not verify whether the game is still running', tDe)).toContain('ob das Spiel noch läuft');
    expect(localizeBackendError('Applying the mod loadout failed', tDe)).toContain('Mod-Loadout konnte vor dem Start nicht angewendet werden');
    expect(localizeBackendError('Invalid launch arguments', tDe)).toContain('Ungültige Startargumente.');
    expect(localizeBackendError('Invalid character name', tDe)).toContain('Ungültiger Charaktername.');
    expect(localizeBackendError(new Error('Game is not running'), tDe)).toContain('Das Spiel läuft nicht.');
  });

  it('bridge / own API errors: disabled, offline, timeout, unsupported 503, inject failures', () => {
    expect(localizeBackendError('ReforgedBridge is disabled', tDe)).toContain('ReforgedBridge ist deaktiviert.');
    expect(localizeBackendError('ReforgedBridge is not connected', tDe)).toContain('ReforgedBridge ist nicht verbunden.');
    expect(localizeBackendError('ReforgedBridge service is disposed', tDe)).toContain('nicht verfügbar');
    expect(localizeBackendError('ReforgedBridge returned HTTP 503 unsupported', tDe)).toContain('nicht unterstützt (HTTP 503)');
    expect(localizeBackendError('Request timed out', tDe)).toContain('Zeitüberschreitung bei der Bridge-Anfrage.');
    expect(localizeBackendError('Bridge request timeout', tDe)).toContain('Zeitüberschreitung bei der Bridge-Anfrage.');
    expect(localizeBackendError('Injector timed out', tDe)).toContain('Bridge-Injektion hat zu lange gedauert');
    expect(localizeBackendError('Bridge injection failed: exit code 1', tDe)).toContain('Bridge-Injektion fehlgeschlagen.');
    expect(localizeBackendError('ReforgedBridge is offline', tDe)).toContain('offline oder nicht erreichbar');
    expect(localizeBackendError('Guild Wars is not running', tDe)).toContain('Guild Wars läuft nicht.');
    expect(localizeBackendError('Invalid game process id', tDe)).toContain('Ungültige Spiel-Prozess-ID.');
  });

  it('mods / loadout / apply conflicts & folder-changed errors', () => {
    expect(localizeBackendError('Close the game before applying the loadout', tDe)).toContain('Schließe das Spiel, bevor du das Loadout anwendest.');
    expect(localizeBackendError('Game is running', tDe)).toContain('Schließe das Spiel');
    expect(localizeBackendError('Backup not found', tDe)).toContain('Das Backup wurde nicht gefunden.');
    expect(localizeBackendError('game_dir_mismatch: backup from D:\\Old\\GW', tDe)).toContain('anderen Spielordner');
    expect(localizeBackendError('Could not verify that the game is closed', tDe)).toContain('ob das Spiel geschlossen ist');
    expect(localizeBackendError('Game folder was not found - set up the game installation first', tDe)).toContain('Kein gültiger Spielordner gefunden.');
    expect(localizeBackendError('Could not verify whether the game is still running', tDe)).not.toContain('geschlossen');
    expect(localizeBackendError('Only ReShade and DSOAL support manual DLL import', tDe)).toContain('Nur ReShade und DSOAL');
    expect(localizeBackendError('Download exceeds the size limit', tDe)).toContain('Größenbeschränkung');
    expect(localizeBackendError('Download returned an empty file', tDe)).toContain('Download war leer');
    expect(localizeBackendError('Only .tpf and .zip texture mods are supported', tDe)).toContain('Nur .tpf- und .zip-Texturmods');
    expect(localizeBackendError('64-bit (x64) DLLs are not supported', tDe)).toContain('keine gültige 32-Bit-DLL');
    expect(localizeBackendError('Download failed (HTTP 500)', tDe)).toBe('Download fehlgeschlagen (HTTP 500). (Download failed (HTTP 500))');
    expect(localizeBackendError('Download failed: ECONNRESET', tDe)).toContain('Download fehlgeschlagen.');
    expect(localizeBackendError('GWToolbox.exe verification failed: Not a valid Windows PE file', tDe)).toContain('GWToolbox.exe konnte nicht verifiziert werden.');
    expect(localizeBackendError('Release fetch failed: network error', tDe)).toContain('Netzwerkfehler beim Abrufen des Releases');
    expect(localizeBackendError('EACCES: permission denied, mkdir', tDe)).toContain('Keine Schreibberechtigung');
  });

  it('backup import/export errors', () => {
    expect(localizeBackendError('Unable to read the selected backup file', tDe)).toContain('konnte nicht gelesen werden');
    expect(localizeBackendError('Invalid backup file: not valid JSON', tDe)).toContain('Ungültige Backup-Datei.');
    expect(localizeBackendError('Invalid backup file: config is missing', tDe)).toContain('Ungültige Backup-Datei.');
    expect(localizeBackendError('Unsupported backup version', tDe)).toContain('Nicht unterstützte Backup-Version.');
    const exportErr = localizeBackendError('Backup export failed: EACCES: permission denied', tDe);
    expect(exportErr).toContain('Backup-Export fehlgeschlagen.');
    expect(exportErr).toContain('(Backup export failed: EACCES: permission denied)');
    expect(localizeBackendError('Backup import failed: boom', tDe)).toContain('Backup-Import fehlgeschlagen.');
    expect(localizeBackendError('Failed to save imported builds', tDe)).toContain('Importierte Builds konnten nicht gespeichert werden.');
  });

  it('config save, diagnostics export, file dialog and trade CSV errors', () => {
    const cfg = localizeBackendError('Invalid config: theme.fontScale must be a number', tDe);
    expect(cfg).toContain('Ungültige Konfiguration – die Einstellung wurde nicht übernommen.');
    expect(cfg).toContain('(Invalid config: theme.fontScale must be a number)');
    expect(localizeBackendError('Invalid HUD options.', tDe)).toContain('Ungültige Konfiguration');
    expect(localizeBackendError('Invalid autostart payload', tDe)).toContain('Ungültige Konfiguration');

    expect(localizeBackendError('Could not open save dialog: boom', tDe)).toBe(
      'Der Speichern-Dialog konnte nicht geöffnet werden. (Could not open save dialog: boom)',
    );
    expect(localizeBackendError('Could not read trade history: ENOENT', tDe)).toContain('Die Handelshistorie konnte nicht gelesen werden.');
    expect(localizeBackendError('Could not write CSV file: EACCES', tDe)).toContain('Die CSV-Datei konnte nicht geschrieben werden.');
    expect(localizeBackendError('Export failed', tDe)).toBe('Der Export ist fehlgeschlagen. (Export failed)');
    expect(localizeBackendError('The file is in use (EBUSY)', tDe)).toContain('von einem anderen Programm verwendet');
    expect(localizeBackendError('ENOSPC: no space left on device', tDe)).toContain('Nicht genügend Speicherplatz');

    expect(tEn('errors.config.invalid')).toBe('Invalid configuration – the setting was not applied.');
    expect(tEn('errors.file.saveDialog')).toBe('Could not open the save dialog.');
    expect(tEn('errors.trade.csvWriteFailed')).toBe('Could not write the CSV file.');
  });

  it('unknown errors keep the original English text unchanged (raw message stays for diagnosis/tests)', () => {
    for (const raw of ['IPC exploded', 'ZIP could not be written', 'config write failed', 'hud set failed', 'system check exploded', 'shell blocked', 'unexpected disk gremlin']) {
      expect(localizeBackendError(raw, tDe)).toBe(raw);
      expect(localizeBackendError(new Error(raw), tEn)).toBe(raw);
    }
    expect(mapBackendError('some brand new backend failure', tDe)).toBeNull();
    expect(localizeBackendError('', tDe)).toBe('Unbekannter Fehler');
    expect(localizeBackendError('   ', tEn)).toBe('Unknown error');
    expect(localizeBackendError(null, tDe)).toBe('Unbekannter Fehler');
    expect(localizeBackendError(42, tDe)).toBe('42');
  });
});
