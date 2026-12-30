# Release Checklist / Release-Checkliste

Diese Liste ergänzt die automatisierten Tests um **manuelle Prüfungen im echten Spiel und unter Windows**.
This list complements the automated tests with **manual checks in the real game and on Windows**.
Die kompletten Messwerte und Build-Logs stehen in [`docs/DEVOPS.md`](DEVOPS.md).
Full measurements and build logs are in [`docs/DEVOPS.md`](DEVOPS.md).

## 1. Automatisierte Vorprüfungen / Automated pre-checks

| Check | Befehl / Command | Erwartung / Expectation |
|---|---|---|
| Typecheck | `npm run typecheck` | exit 0 |
| Unit + UI tests | `npm test` | alle grün / all green |
| Rust tests | `cargo test --manifest-path native/Cargo.toml` | 63 passed |
| Build | `npm run build` | exit 0 |
| Package (NSIS) | `npx electron-builder --win nsis --x64` | `release\GW-Reforged-Tool-<version>-x64.exe`, `release\win-unpacked\` |
| Package (portable) | `npx electron-builder --win portable --x64 --config electron-builder.portable.yml` | `release-portable\GW-Reforged-Tool-<version>-portable.exe` → nach `release/` verschieben |
| Verify package | `node scripts/verify-package.mjs` | 21 passed, 0 failed, 0 warnings |
| Update manifest | `node scripts/make-update-manifest.mjs --notes "<notes>"` + `--check` | `[PASS] manifest OK` |
| Checksums | `node scripts/make-checksums.mjs --dir release` | `release\SHA256SUMS.txt` |
| Release dry run | `gh workflow run release.yml -f dry_run=true` | Workflow grün, kein GitHub-Release veröffentlicht |
| CI | Push auf `main` | `.github/workflows/ci.yml` grün (Node + Rust + Audits) |

## 2. Manuelle Prüfungen im echten Spiel / Manual in-game checks

Jeder Punkt: [ ] bestanden / passed, Datum + Ergebnis notieren.
Each item: [ ] passed, note date + result.

### Spielstart / Game launch
- [ ] Spiel über das Tool starten (Übersicht und Spiel-Ansicht): Status `starting → running`, Session-Timer läuft, PID korrekt.
- [ ] Spiel über das Tool stoppen: Status `stopping → stopped`, Session in der Historie mit Grund/Dauer/Exit-Code.
- [ ] Extern gestartetes `Gw.exe` wird im gestoppten Zustand erkannt (`external`) und lässt sich über das Tool übernehmen/stoppen.
- [ ] Crash-Auto-Restart (max. 2, 10 s / 30 s) bei abnormalem Ende.
- [ ] Auto-Minimize an: Hauptfenster minimiert sich **nur** beim eigenen Start (`starting → running`), HUD unberührt, kein automatisches Wiederherstellen. Bei extern gestartetem Spiel passiert nichts.

### Auto-Login / Auto-Eintritt / Tastaturlayout
- [ ] Auto-Login mit `-email`/`-password` und `-character "<Name>"` führt direkt zum gewählten Charakter bzw. zur Charakterauswahl (je nach Argumenten).
- [ ] Gespeicherte Charakternamen erscheinen als Combobox; leerer Name → Platzhalter `-character Reforged`.
- [ ] Auto-Eintritt nach Charakterwechsel: „Spielen“-Klick funktioniert, wenn das Fenster den Fokus hat (sonst kein blinder Klick).
- [ ] Tastaturlayout bleibt nach dem Spielstart deutsch (Schutz aktiv).

### GWToolbox++ / Mods
- [ ] GWToolbox++ wird headless mit `/pid <PID>` ca. 2,5 s nach `Gw.exe` gestartet und beim Spielende beendet.
- [ ] Mods → GWToolbox-Plugin-Karte: Plugin-Liste aus `Documents\GWToolboxpp\<COMPUTERNAME>\plugins\*.dll`, Toggle schreibt `configs/default/modules/Plugins.json` (`enabled_plugins`), unbekannte Keys bleiben erhalten, `.bak`-Backup entsteht.
- [ ] World-Completion-Preset (Qualität 0/1/2, Restarts 0–64, Relaxation 0–32) wird in `plugins/World Completion.json` gespeichert.
- [ ] Während GW/GWToolbox läuft sind Änderungen gesperrt (klare Meldung); wirksam nach GWToolbox-Neustart.
- [ ] GWToolbox-Start mit `/localdll /pid <PID>`: `app.log` enthält `Launched GWToolbox (pid …) /localdll /pid <PID>`; `GWToolboxdll.dll` wird aus `tools/gwtoolbox/` geladen (nicht aus `Documents\GWToolboxpp\`).
- [ ] GWToolbox ist auf **8.34** (`8.34_Release`) gepinnt: Installation/Aktualisierung über die Mods-Karte lädt den Tag `8.34_Release` (kein `latest`-Fallback); eine vorhandene 8.35-Kopie in `Documents\GWToolboxpp\` wird nicht geladen.
- [ ] **WorldCompletion** lädt mit GWToolbox 8.34 ohne `LoadLibraryW`-Fehler in GWToolbox `log.txt` und funktioniert im Spiel.
- [ ] **Sauberes Beenden** mit GWToolbox 8.34 + WorldCompletion: Guild Wars normal beenden (Menü/Fenster schließen) → kein Crash-Dialog, kein Crash-Dump, kein Exit-Code 1/`0xC0000005`, Session endet mit Grund `normal`. `bridge.log` enthält keine Access-Violation/Meldungen; nach Verschwinden des Spielfensters werden ggf. Aktionen mit `action rejected: game window is closing` abgelehnt (Safe-Guard).
- [ ] Spielordner-Wechsel: „Loadout anwenden“, dann Spielordner in den Einstellungen umbiegen → Banner + `game-dir-changed` + `needsApply`, Ein-Klick erneut anwenden; Restore eines Backups aus altem Ordner → abgelehnt (`game_dir_mismatch`).

### ReforgedBridge / Kompass / HUD
- [ ] Bridge-Injektion beim eigenen Start (~1,2 s) und „Bridge jetzt injizieren“ für externes Spiel.
- [ ] Live-Daten im Kompass (Charakter, HP/Energie, Karte, Party, Quests, Titel, Inventar, Entities, Skillleiste, Events, Chat, Gilde/Freunde, Effekt-Restzeiten).
- [ ] Hookless-Modus (mit GWToolbox): Build anwenden funktioniert; ohne geladene GWToolbox-`gwca.dll` kommt eine echte Fehlermeldung (`503 unsupported`/`failed`).
- [ ] Hooks-Modus (ohne GWToolbox): Bridge läuft mit eigenen Hooks, `bridge.log` enthält `bridge mode: GWCA hooks enabled (no GWToolbox detected)`; Build anwenden im echten Spiel prüfen.
- [ ] Charakterwechsel per Neustart mit `-character <Name>` (Bestätigungsdialog, Charakter vorausgewählt).
- [ ] Ping-Kachel zeigt **„n/v“ / „Nicht verfügbar“** mit Tooltip; `metrics.pingMs` ist `null`; `bridge.log`-60-s-Zeile endet mit `ping n/a`; keine `perf: ping spike`-Zeilen; `perf: collect_fast slow` / `perf: collect_heavy slow` erscheinen bei langsamen Zyklen.
- [ ] Unbenannte Inventar-Items/Entities erscheinen als „(Name nicht lesbar)“ mit Modell-ID/`#id` (nicht verschwunden).
- [ ] **Focus-HUD in normaler Desktop-Sitzung** (nicht Remote/automatisiert): immer im Vordergrund (`WS_EX_TOPMOST`), Transparenz/Opacity und Durchklickbarkeit wie gewünscht, Drag möglich, Schließen per × → `window.hudOpen=false`; erneutes Öffnen idempotent. `GW_REFORGED_NO_HUD=1` verhindert das Öffnen.

### Handel / Handelspreise
- [ ] Kamadan-/Ascalon-Feed live, Suche/Filter, Pause-Puffer, Preis-Chips, Kopieren, Alert-Hervorhebung; Feed bleibt auch bei vielen Nachrichten flüssig (virtualisiert).
- [ ] Trade-Alerts feuern nur bei neuen Live-Nachrichten (nicht History/Reconnect), mit Desktop/Ton/Discord je Konfiguration.
- [ ] Händlerkurse laden, Watchlist-Pins, Item-Autocomplete im Alarm-Editor.
- [ ] Preisalarm anlegen (above/below, Schwelle, Aktionen): bei Treffer In-App-Toast „Preisalarm: {name}“ / „{price} g · {condition}“, Treffer-Karte, Notification-Center-Eintrag, Ton nur bei `actions.sound && notifications.sound`, Discord-Webhook falls aktiv; Alarm-Änderung/Re-Aktivierung re-armt.

### Builds / Events / Wiki
- [ ] Build speichern, bearbeiten, löschen; Template-Code kopieren/einfügen/decodieren; 8 Skills + Attributpunkte ≤ 200.
- [ ] „Im Spiel anwenden“ über ReforgedBridge (beide Modi, siehe oben).
- [ ] Events-Liste aktives/kommendes Event mit Countdown; Event-Start-Benachrichtigung.
- [ ] Wiki-Suche liefert Ergebnisse, externe Links öffnen im Browser.

### Sprache / Spracheinstellungen
- [ ] Dropdown **„Sprache“ / „Language“ direkt in der linken Sidebar**: Umschalten DE ↔ EN ändert alle Ansichten inkl. HUD sofort, bleibt nach Neustart erhalten (`config.locale`).
- [ ] Einstellungen → Darstellung: Sprachwahl ebenfalls wirksam und synchron zur Sidebar.

### Einstellungen / System / Diagnose
- [ ] **System** → „System prüfen“ zeigt Gruppen `app`, `system`, `gpu`, `storage`, `game`, `mods`, `bridge`, `gwtoolbox`, `trade` mit Status `ok/warn/error/info`.
- [ ] „Diagnose-Paket exportieren“ öffnet nativen Speichern-Dialog und schreibt `GW-Reforged-Tool-Diagnose-YYYYMMDD-HHmmss.zip` mit `manifest.json`, `diagnostics.json`, `system-check.json`, `config.redacted.json`, `state.redacted.json`, `app.log.txt`, `bridge.log.txt`, `bridge-discovery.json`, `gwtoolbox.json`.
- [ ] ZIP prüfen: enthält **nicht** `secrets.json`, `trade-history.jsonl` oder Backups; Werte sensibler Schlüssel sind `"[REDACTED]"`; Header `X-Reforged-Token`/`Cookie`/`Set-Cookie` sind redigiert.
- [ ] Diagnostics-Karte in „Daten & Sicherung“ zeigt 9 Checks (`game-install`, `game-executable`, `encryption`, `trade-kamadan`, `trade-ascalon`, `refbridge`, `mods-state`, `config-writable`, `autostart`).
- **Lagspikes:** Uhrzeit merken, `%LOCALAPPDATA%\GW Reforged Tool\bridge\bridge.log` prüfen (60-s-Bilanz, Slow-Cycle-Zeilen). Bild-Freeze mit `Gw.exe`-CPU-Einbruch bei normalem Netz-Ping → Spiele-SSD prüfen (siehe README-Abschnitt „Bei Lagspikes / Diagnose“).

### v1.1.0-Funktionen / v1.1.0 features

- [ ] **Erststart-Sprache / First-run language:** mit leerem `GW_REFORGED_USER_DATA` startet die App auf Deutsch bei deutscher Windows-Sprache, sonst auf Englisch; `GW_REFORGED_UI_LOCALE=de|en` überschreibt; bestehende `config.json` behält ihre Sprache.
- [ ] **Schriftgröße / Font scale:** Einstellungen → Darstellung 85 %, 100 %, 130 % – UI skaliert sofort, Wert bleibt nach Neustart erhalten, Clamping außerhalb 85–130 %.
- [ ] **HUD-Steuerung / HUD options:** Opazität 30–100 %, Click-through an/aus, HUD verschieben/größer ziehen, Position gemerkt nach Neustart, „Position zurücksetzen“ zentriert auf Primärbildschirm; nach Monitor-Wechsel bleibt das HUD sichtbar (Multi-Monitor-Klemmen).
- **Handel:** 7-Tage-Trend-Sparklines (Min/Max/Median/Δ/Spanne) für Watchlist-Kurse erscheinen nach erfolgreichem frischem Kursabruf; CSV-Export öffnet Speichern-Dialog und schreibt UTF-8-BOM-Datei mit Header `timestamp,channel,sender,message,id`.
- [ ] **Inventarbewertung / Inventory valuation:** Kompass-Inventarkarte zeigt Bewertung nach Händlerkursen inkl. „X von Y bewertet“; Items ohne Kurs werden nicht falsch bewertet.
- [ ] **GWToolbox-Verifikation:** Mods-Karte zeigt PE32/x86-Status, Authenticode-Status und SHA-256 von `GWToolbox.exe`; ungesicherte/ungültige Signatur blockiert den Start nicht.
- [ ] **Auto-Minimize:** Hauptfenster minimiert sich nur beim eigenen Spielstart (`starting → running`), nicht bei extern gestartetem Spiel; HUD bleibt unberührt; kein Auto-Restore.
- [ ] **Updater-Komfort:** Tray-Hinweis „Update verfügbar: vX.Y.Z“ öffnet Einstellungen → Updates; Option „Update beim Beenden automatisch installieren“ installiert ein heruntergeladenes Update beim Beenden (nur wenn `downloaded` + `canInstall`); 24-h-Hintergrundcheck aktiv.
- [ ] **Barrierefreiheit:** Statusanzeigen mit Form/Text, nicht nur Farbe; Tastenkürzel-Übersicht in den Einstellungen öffnen.
- [ ] **„Problem melden“:** Button erzeugt redigiertes Diagnose-ZIP und kopiert eine Zusammenfassung in die Zwischenablage; es wird nichts über das Netz gesendet.
- [ ] **Onboarding:** Erste-Schritte-Checkliste wird bei frischem Profil angezeigt und kann abgehakt/abgeschlossen werden.
- [ ] **Lokalisierte Backend-Fehler:** Bei englischer UI-Sprache erscheinen bekannte Backend-Fehler englisch, bei Deutsch lokalisiert (Originaltext als Detail erhalten).

### Update / Installation / Deinstallation
- [ ] Auto-Update von der Vorversion: Update wird gefunden, heruntergeladen, SHA-256 geprüft, Installation startet App neu. Sowohl Installer- als auch Portable-Runtime.
- [ ] Nach Installation: Startmenü-/Desktop-Verknüpfung zeigt auf die installierte `GW Reforged Tool.exe`, Taskleisten-Symbol ist das REFORGED-Icon (nicht das Electron-Atom).
- [ ] Portable ausführen: temporäre `GW Reforged Tool Portable.lnk` erscheint ggf. während des Laufs und wird beim Beenden entfernt; installierte `GW Reforged Tool.lnk` bleibt unverändert (Ziel = installierte EXE, AUMID `de.freakitout.gwreforgedtool`), kein `Electron.lnk`.
- [ ] `bridge.log`/`app.log`: `Windows AppUserModelId: … (packaged=…, portable=…)` passt zur Laufzeit.
- [ ] Deinstallation: Programme entfernt, Desktop-/Startmenü-Verknüpfung entfernt, `%APPDATA%\GW Reforged Tool` bleibt erhalten (`deleteAppDataOnUninstall: false`).

## 3. Abschluss / Sign-off

- [ ] Alle Punkte geprüft, Datum + Tester eintragen.
- [ ] Release-Artefakte (Installer, Portable, Blockmap, `latest.json`, `SHA256SUMS.txt`) und `latest.json`-Hashes passen zusammen.
- [ ] CHANGELOG-Eintrag für die Version vorhanden.
- [ ] GitHub Release veröffentlicht (Tag `v<version>`), Assets hochgeladen.

Hinweis: Der v1.0.0-Release wurde manuell vor Einführung der Release-Automatisierung (`release.yml`) gebaut und veröffentlicht.
Note: the v1.0.0 release was built and published manually before the release automation (`release.yml`) was introduced.
