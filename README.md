**Deutsch** · [English](README.en.md)

[![CI](https://github.com/FreakItOut/GW-Reforged-Tool/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/FreakItOut/GW-Reforged-Tool/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/FreakItOut/GW-Reforged-Tool)](https://github.com/FreakItOut/GW-Reforged-Tool/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Platform: Windows x64](https://img.shields.io/badge/Platform-Windows%20x64-blue.svg)](docs/DEVOPS.md)

# GW Reforged Tool

**Der moderne Companion für Guild Wars Reforged (v1.1.1)** – Launcher, Mod-Manager, Live-Handel mit Alerts, saisonale Ereignisse, Build-Bibliothek mit echten Guild-Wars-Template-Codes, **eigene injizierte Live-API (ReforgedBridge)**, Fokus-HUD, GWToolbox-Plugin-Verwaltung, **Sprachauswahl direkt in der linken Sidebar (Deutsch/English)** und **Auto-Updater** in einer eigenständigen Desktop-App.

> **Aktuelle Version: v1.1.1 – Hotfix-Release (30.12.2026).** Behebt zwei Probleme: (a) **GWToolbox 8.35** brach C++-GWCA-Plugins wie WorldCompletion v0.6.1 (`LoadLibraryW` schlägt fehl, weil 8.35 die alte C++-`gwca.dll` durch eine neue C-API ersetzt hat) und hat einen bekannten Upstream-Crash beim Beenden (gwdevhub/GWToolboxpp#2791) – unser Launcher startet GWToolbox jetzt mit `/localdll` und pinnt Installation/Update auf den bekannten guten Stand **8.34** (`8.34_Release`), bereits selbst-aktualisierte 8.35-Kopien in `Documents\GWToolboxpp` werden nicht mehr geladen. (b) **Absturz beim Spielende** durch unsere injizierte `refbridge.dll` behoben: alle Spielspeicher-Zugriffe laufen jetzt über sichere Prozess-Reads, plus Fenster-Lebenszyklus-Guard, der das Abfragen stoppt, sobald das Spielfenster verschwindet (kein Access Violation beim Teardown). Enthält alle Änderungen aus **v1.1.0** (Funktions- und Komfort-Update) und **v1.0.0**.
>
> **Wichtig für Bestandsinstallationen:** `1.0.x`/`1.1.x` liegen semantisch **unter** der früheren `1.2.x`-Serie, daher kann der integrierte Updater eine 1.2.x-Installation nicht „herunterdaten“ – dafür ist **einmalig eine manuelle Installation** nötig. Von **1.0.0/1.1.0 auf 1.1.1** ist ein normales Update möglich (`1.1.1` > `1.1.0` > `1.0.0`), sobald das GitHub-Release veröffentlicht ist; Details in [`docs/UPDATE_SPEC.md`](docs/UPDATE_SPEC.md).

Inspiriert von *FreakItOuts GW2 Tool* (deutschsprachige, dunkle, funktionstiefe Desktop-Oberfläche, 500+ Tests) – aber **ohne Multi-Account-Verwaltung**, dafür mit eigenem, zeitgemäßem Designsystem („Obsidian & Aurum“), Deutsch/Englisch (umschaltbar direkt in der Sidebar), Hell/Dunkel und fünf Akzentthemen. Die Live-Daten kommen ausschließlich über unsere eigene x86-Bridge **ReforgedBridge** (Rust + GWCA, eigenes REST/WebSocket-Protokoll).

> **Fan-Projekt** – nicht mit ArenaNet oder NCSoft verbunden. Keine Spiel-Assets enthalten.

**Releases:** [v1.1.1 auf GitHub](https://github.com/FreakItOut/GW-Reforged-Tool/releases/tag/v1.1.1) · Repository: [FreakItOut/GW-Reforged-Tool](https://github.com/FreakItOut/GW-Reforged-Tool)

### Screenshots (Deutsch / English)

Jede Ansicht in beiden Sprachen (`docs/screenshots/v1.1.0/de/` und `docs/screenshots/v1.1.0/en/`, jeweils 10 identische Dateinamen; die v1.0.0-Aufnahmen bleiben als Historie unter `docs/screenshots/v1.0.0/`):

| Ansicht | Deutsch (Pfad / Größe) | English (Pfad / Größe) |
|---|---|---|
| Übersicht (dunkel) | `docs/screenshots/v1.1.0/de/01-dashboard-dark-1440x900.png` — 471.324 B | `docs/screenshots/v1.1.0/en/01-dashboard-dark-1440x900.png` — 467.214 B |
| Mods | `docs/screenshots/v1.1.0/de/02-mods-dark-1440x900.png` — 256.085 B | `docs/screenshots/v1.1.0/en/02-mods-dark-1440x900.png` — 254.614 B |
| Handel (Feed) | `docs/screenshots/v1.1.0/de/03-trade-feed-dark-1440x900.png` — 202.621 B | `docs/screenshots/v1.1.0/en/03-trade-feed-dark-1440x900.png` — 197.201 B |
| Handel (Alerts) | `docs/screenshots/v1.1.0/de/04-trade-alerts-dark-1440x900.png` — 215.662 B | `docs/screenshots/v1.1.0/en/04-trade-alerts-dark-1440x900.png` — 214.023 B |
| Builds (Editor) | `docs/screenshots/v1.1.0/de/05-builds-editor-dark-1440x900.png` — 250.572 B | `docs/screenshots/v1.1.0/en/05-builds-editor-dark-1440x900.png` — 246.613 B |
| Ereignisse | `docs/screenshots/v1.1.0/de/06-events-dark-1440x900.png` — 382.471 B | `docs/screenshots/v1.1.0/en/06-events-dark-1440x900.png` — 376.232 B |
| Wissen (Wiki) | `docs/screenshots/v1.1.0/de/07-wiki-dark-1440x900.png` — 210.147 B | `docs/screenshots/v1.1.0/en/07-wiki-dark-1440x900.png` — 205.762 B |
| Einstellungen | `docs/screenshots/v1.1.0/de/08-settings-dark-1440x900.png` — 226.359 B | `docs/screenshots/v1.1.0/en/08-settings-dark-1440x900.png` — 216.076 B |
| Übersicht (hell) | `docs/screenshots/v1.1.0/de/09-dashboard-light-1440x900.png` — 485.900 B | `docs/screenshots/v1.1.0/en/09-dashboard-light-1440x900.png` — 481.637 B |
| Kompass (ReforgedBridge) | `docs/screenshots/v1.1.0/de/10-kompass-bridge-dark-1440x900.png` — 277.347 B | `docs/screenshots/v1.1.0/en/10-kompass-bridge-dark-1440x900.png` — 269.465 B |

Die Sprache wechselst du direkt in der linken Sidebar (Dropdown **Deutsch / English**). Weitere echte Electron-Aufnahmen liegen in [`docs/screenshots/electron/`](docs/screenshots/electron/) (Haupt-App), [`docs/screenshots/electron-bridge/`](docs/screenshots/electron-bridge/) (Eigene API mit Mock-Bridge) und [`docs/screenshots/electron-v11/`](docs/screenshots/electron-v11/) (Updates-Screens); Design-Entwürfe in [`docs/screenshots/ui/`](docs/screenshots/ui/), [`docs/screenshots/ui-bridge/`](docs/screenshots/ui-bridge/) und [`docs/screenshots/ui-v11/`](docs/screenshots/ui-v11/).

---

## Neu in v1.1.1 (Hotfix-Release, 30.12.2026)

- **GWToolbox-8.35-Kompatibilität:**
  - Der Launcher startet GWToolbox++ jetzt mit `/localdll /pid <Spiel-PID>`. Damit lädt `GWToolbox.exe` die von uns verwalteten Dateien aus `tools/gwtoolbox/` statt der selbst-aktualisierbaren Kopie in `Documents\GWToolboxpp\`.
  - Installation/Update ist auf den bekannten guten Release-Tag **`8.34_Release`** festgepinnt (`GWTOOLBOX_PINNED_TAG` in `src/main/services/modsService.ts`, Abruf über `repos/gwdevhub/GWToolboxpp/releases/tags/8.34_Release` – **kein Fallback auf `latest`**).
  - **Grund:** GWToolbox **8.35** hat die alte C++-`gwca.dll` durch eine neue C-API ersetzt. C++-GWCA-Plugins wie **WorldCompletion v0.6.1** benötigen die alten Exporte und scheitern beim Laden (`LoadLibraryW` in `log.txt`). Zudem hat 8.35 einen offenen Upstream-Crash beim Beenden in `OnUiRoot_UICallback` ([gwdevhub/GWToolboxpp#2791](https://github.com/gwdevhub/GWToolboxpp/issues/2791)).
  - Bereits selbst-aktualisierte 8.35-Kopien in `Documents\GWToolboxpp\` werden durch unser Tool nicht mehr geladen; manuelle Downgrades sind normalerweise nicht erforderlich.
- **Absturz beim Spielende durch `refbridge.dll` behoben:** In der alten Bridge gab es rohe Zugriffe auf den Spielspeicher (Dereferenzierung von Spielzeigern), die während des Spiel-Teardowns zu einem Access Violation führen konnten (ältere 8.34-Crash-Dumps). Jetzt laufen **alle** Spielspeicher-Zugriffe über sichere Prozess-Reads (`ReadProcessMemory` auf den eigenen Prozess, d. h. ungültige Adressen liefern `None` statt einer Exception), und ein **Fenster-Lebenszyklus-Guard** erkennt das Verschwinden des sichtbaren Hauptfensters von `Gw.exe` und stoppt sämtliche GWCA-/Spielspeicher-Aufrufe dauerhaft (Aktionen werden abgelehnt mit `action rejected: game window is closing`).
- **Neue `refbridge.dll`:** 608.768 B, SHA-256 `F4CCD717C309086DAAC3C3E5E32798AD4F19795DF38753F9897CEE155F49350A` (die anderen 4 Bridge-Dateien unverändert). Rust-Tests: **67** (28 bridge + 17 core + 13 protocol + 5 injector + 4 mock).
- **Tests:** Vitest **76 Dateien / 1198 Tests** (Unit 51/941, UI 25/257).
- **Troubleshooting GWToolbox 8.35 / WorldCompletion / Absturz beim Beenden:** siehe Abschnitt **Bekannte Einschränkungen** unten. Kurz: Tool aktualisieren (1.1.1) oder GWToolbox manuell auf 8.34 zurücksetzen (Backup von `GWToolboxdll.dll` zurückkopieren, neue `gwca.dll` aus `Documents\GWToolboxpp` entfernen); bekannte Upstream-Ursache: GWToolbox 8.35 / Issue #2791.

## Neu in v1.1.0 (Funktions- und Komfort-Update)

- **Erststart-Sprachautomatik:** Ein frisches Profil (noch keine `config.json`) startet auf Deutsch, wenn die Windows-Anzeigesprache deutsch ist, sonst auf Englisch; bestehende Konfigurationen behalten ihre gespeicherte Sprache. Override per `GW_REFORGED_UI_LOCALE=de|en`.
- **Auto-Updater-Komfort:** Hintergrundprüfung wiederholt sich alle 24 h solange die App läuft; der Tray zeigt „Update verfügbar: vX.Y.Z“ (EN „Update available: vX.Y.Z“) und springt beim Klick direkt zu Einstellungen → Updates; neue Option **„Update beim Beenden automatisch installieren“** (`update.installOnQuit`, Standard aus – installiert einen heruntergeladenen, geprüften Update beim Beenden).
- **Focus-HUD-Steuerung:** Opazität 30–100 % (`window.hudOpacity`), Click-through (`window.hudClickThrough`), Position/Größe merken (`window.hudBounds`) und zurücksetzen – Multi-Monitor-sicher (wird immer in einen verbundenen Bildschirm geklemmt). RPCs `hud:getOptions`, `hud:setOptions`, `hud:resetPosition`.
- **Handels-Trends:** 7-Tage-Preisverlauf pro Händler-Item (`price-history.jsonl`, `trade:priceHistory`, max. ein Sample pro 15 min, 14 Tage Aufbewahrung) mit Min/Max/Median/Δ/Spanne-Sparklines für Watchlist-Kurse.
- **CSV-Export der Trade-Historie:** `trade:exportCsv` mit nativem Speichern-Dialog – UTF-8 mit BOM, RFC-4180-Quoting, Spalten `timestamp,channel,sender,message,id`.
- **Schriftgröße 85–130 %** (`theme.fontScale`, Einstellungen → Darstellung).
- **GWToolbox-Signatur-/Hash-Prüfung:** PE32/x86-Prüfung, Authenticode-Status und SHA-256 von `GWToolbox.exe` in der Mods-Karte – rein informativ, blockiert nie den Start.
- **Inventarbewertung im Kompass:** bewertet Inventar-Items anhand der aktuellen Händlerkurse (nur Items mit bekanntem Kurs; „X von Y bewertet“).
- **Barrierefreiheit:** Status-Formen statt nur Farbe, `role=group` auf gruppierten Steuerelementen, Tastenkürzel-Übersicht in den Einstellungen.
- **„Problem melden“-Button:** erzeugt das redigierte Diagnose-ZIP und kopiert eine Zusammenfassung in die Zwischenablage – es werden keine Telemetrie-Daten gesendet.
- **Erste-Schritte-Check im Onboarding** (Spiel erkennen, Mods, Live-API usw.).
- **Lazy-Loading der Views:** Code-Splitting für schnelleren Start.
- **Lokalisierte Backend-Fehlermeldungen** (DE/EN); der englische Originaltext bleibt als Detail erhalten.
- **Bridge-DLL mit `serde_json 1.0.157`:** `RUSTSEC-2026-0649/-0650/-0659` behoben, die `rustsec/audit-check`-Ignores wurden entfernt. Neue `refbridge.dll`: 600.064 B, SHA-256 `87468c907e5a2dc5bb9a9e047e26eb80676d6ed5ca4494186d3dac579c1393d8`.
- **CI & Release:** SHA-gepinnte GitHub Actions, separater Rust-Job in der CI, Produktions-`npm audit`-Gate + vollständiger Audit-Report, Rust-Advisory-Scan ohne Ignores, Dependabot (npm/Cargo/Actions), Release-Automatisierung (`.github/workflows/release.yml`, Dry-Run, `SHA256SUMS.txt`, Build-Provenance-Attestations), Repo-Hygiene (`CHANGELOG.md`, `SECURITY.md`, `CONTRIBUTING.md`, Templates, Discussions, Badges) und Beta-/Test-Kanal über die bestehende `feedUrl` (Hinweis: Updates bleiben vollständige Paket-Downloads mit SHA-256-Prüfung, keine Delta-/Blockmap-Patches).

## Neu in v1.0.0 (erste öffentliche Veröffentlichung)

- **Eigene Live-API als einzige Quelle:** Die Live-API ist ausschließlich **ReforgedBridge**; `api.mode` kennt nur noch `bridge` und `off` (Einstellungen: ReforgedBridge / Aus) plus den Schalter `bridge.enabled`. Das Fokus-HUD arbeitet Bridge-only, sein Zustand liegt jetzt in `window.hudOpen` (RPC `hud:setOpen`).
- **Konfigurations-Migration:** Alte API-Modus-Werte werden beim Laden umgesetzt (`auto` → `bridge`, entfernter Fremd-API-Modus → `off`), das alte HUD-Flag wandert nach `window.hudOpen`, alte Fremd-API-Blöcke werden still entfernt.
- **Sprachauswahl in der Sidebar:** Deutsch / English lässt sich direkt in der linken Sidebar umschalten (`sidebar-language`), alle Ansichten inkl. HUD sind vollständig in beiden Sprachen verfügbar.
- **Diagnose-Paket-Export:** Einstellungen → System/Diagnose erzeugt per nativem Speichern-Dialog ein ZIP `GW-Reforged-Tool-Diagnose-YYYYMMDD-HHmmss.zip` mit Manifest, Diagnose, System-Check, redigierter Config/State, Log-Tails (je ≤ 2 MB), Bridge-Discovery (ohne Token) und GWToolbox-Infos. Nie enthalten: `secrets.json`, Handelshistorie, Backups. Redaktion: Werte von Schlüsseln mit password/passwd/pwd/secret/token/webhook/api_key/apikey/authorization/cookie/credential/private_key werden durch `"[REDACTED]"` ersetzt (harmlose Booleans/Zahlen wie `hasWebhook` bleiben), Header `X-Reforged-Token`/`Cookie`/`Set-Cookie` werden redigiert, Logs werden vor dem Kürzen redigiert, und alle JSON-Artefakte laufen durch `redactPackageJson`.
- **Charakter-Auto-Login:** Bis zu 20 gespeicherte Charakternamen (`game.savedCharacterNames`, getrimmt, case-insensitiv dedupliziert, ≤ 32 Zeichen) als Combobox zusammen mit der Bridge-Charakterliste; der gewählte Name wird als `-character "<Name>"` übergeben, der Platzhalter nur bei leerem Feld.
- **Spielordner-Umzug:** Ändert sich der Spielordner, erkennt das Tool das an `appliedGameDir`, setzt `needsApply` und den Konflikt `game-dir-changed`; ein Banner in Mods/Spiel/Übersicht bietet das erneute Anwenden per Klick. Backups merken sich ihren Spielordner, Originale werden pro Ordner gehalten (alte unter `mods/originals/archive/<hash>/`), ein Restore aus fremdem Ordner wird mit `game_dir_mismatch` abgelehnt.
- **Ehrliche Namen:** Unbenannte Inventar-Items und Entities werden nicht mehr verworfen, sondern mit `name: null` geliefert und in der UI als **„(Name nicht lesbar)“** (plus Modell-ID/`#id`) angezeigt.
- **Ehrlicher Ping:** Es gibt keinen sicheren Ping-Lesezugriff (Hookless- oder GWToolbox-Modus) → die Ping-Kachel zeigt **„n/v“ / „Nicht verfügbar“** mit Tooltip, `metrics.pingMs` bleibt `null` (kein UI-Frame-Zugriff aus dem Worker).
- **GWToolbox-Plugin-Verwaltung:** Mods-Karte für `plugins/*.dll` aus `Documents\GWToolboxpp\<COMPUTERNAME>`, Toggle über `enabled_plugins` in `configs/default/modules/Plugins.json` und World-Completion-Preset (`optimization_quality` 0/1/2, `randomized_restarts` 0–64, `relaxation_passes` 0–32) – atomare Writes mit `.bak`, unbekannte Keys bleiben erhalten, gesperrt solange GW/GWToolbox läuft, wirksam nach GWToolbox-Neustart.
- **Händler-Preisalarme:** Bis zu 100 Alarme (`trade.quoteAlerts`) mit Richtung above/below, Schwelle und Aktionen (Desktop/Ton/Discord); edge-triggered nur bei frischen Live-Kursen (`price = sell ?? buy`, above `>=`, below `<=`, re-armt wenn falsch). Jeder Treffer zeigt unabhängig von den Aktionen einen In-App-Toast („Preisalarm: {name}“ / „{price} g · {condition}“), landet in der Treffer-Karte und im Notification-Center; Ton nur bei `actions.sound && notifications.sound`, Discord-Webhook aus dem Backend. Bearbeitete oder neu aktivierte Alarme werden über Fingerprint (`{key,direction,price}` + enabled-Übergänge) erneut scharfgeschaltet. Alarm-Formular an Kurszeilen, Liste mit Toggle/Delete, Item-Autocomplete, virtualisierter Handels-Feed.
- **Auto-Minimize + Systemcheck:** `window.autoMinimizeOnGameStart` (Standard aus) minimiert das Hauptfenster **nur beim eigenen Spielstart** (inkl. Crash-Auto-Restart) beim Übergang `starting → running` – nie bei extern erkannten oder bereits laufenden Spielen und nicht bei fortgesetzten/abgeglichenen Sessions (`shouldAutoMinimize(enabled, prev, next)`); HUD unberührt, kein Auto-Restore. `app:systemCheck` liefert gruppierte Checks (app, system, gpu, storage, game, mods, bridge, gwtoolbox, trade; Status ok/warn/error/info) und die Einstellungen haben eine neue Sektion **„System“** mit Auto-Minimize, „System prüfen“ und Diagnose-Paket-Button.
- **Taskleisten-/Startmenü-Symbol-Fix (Windows):** Installierte App behält ProductName `GW Reforged Tool` und die stabile App-ID `de.freakitout.gwreforgedtool`; der Portable-Build läuft unter eigener Produktkennung `GW Reforged Tool Portable` (eigene `electron-builder.portable.yml`) und eigener App-ID `.portable`; Entwicklungs-/Testläufe nutzen `.dev`. Electron 45 legt beim ersten Toast eine Startmenü-Verknüpfung nach dem ProductName an – deshalb kann der Portable-Betrieb die Startmenü-Verknüpfung bzw. das Taskleisten-Symbol der installierten App nicht mehr umbiegen auf einen Temp-Pfad; sein temporärer Eintrag `GW Reforged Tool Portable.lnk` wird beim Beenden entfernt. Die verwendete App-ID wird beim Start geloggt: `Windows AppUserModelId: <id> (packaged=<bool>, portable=<bool>)`.
- **Enthaltene frühere Fixes:** Tastaturlayout-Schutz, Auto-Eintritt per „Spielen“-Klick, Auto-Login-/Build-/Live-Daten-Fixes sowie die native Crash-Härtung der letzten Hotfixes (u. a. kein nativer Spiel-Decoder-Aufruf mehr, leichterer Collector mit Block-Reads/Chat-Cache/WS-Idle, asynchroner `tasklist`-Probe, Rescan-Backoff, Worker-Ping-Read entfernt). Im Hooks-Modus (ohne GWToolbox) loggt die Bridge explizit `bridge mode: GWCA hooks enabled (no GWToolbox detected)`.

### Interne Vorab-Iterationen (nicht veröffentlicht)

Die internen Zwischenstände **v1.0.1** und **v1.0.2** wurden nie an Nutzer ausgeliefert und sind in **v1.0.0** enthalten:
- **v1.0.1:** Entwicklungs-/Testläufe (electron.exe/unpacked) auf eigene Windows-App-ID `.dev` umgestellt (Electron-Atom-Symbol in der Taskleiste bei installierter App behoben; Testläufe konnten die Startmenü-Verknüpfung nicht mehr auf einen Dev-Pfad umbiegen).
- **v1.0.2:** Portable-Build mit eigener Produktkennung `GW Reforged Tool Portable` und eigener App-ID `.portable`; Cleanup des temporären Portable-Startmenü-Eintrags beim Beenden (`src/main/services/portableShortcut.ts`); Startmenü-Verknüpfung und Taskleisten-Symbol der installierten App bleiben unberührt.

---

## Funktionen

### Übersicht (Mission Control)
Hero mit Start/Stopp, Session-Timer und Preset-Auswahl, aktives Saisonereignis (z. B. Wintersday), Kennzahlen (Spielzeit 7 Tage, Sessions, Ø Session, aktive Mods, Alerts), 14-Tage-Aktivitätsdiagramm, Live-Handel-Ticker, Mod-Loadout-Zusammenfassung und Live-Karte „Eigene API“ (ReforgedBridge). Bei geändertem Spielordner erscheint ein Banner zum erneuten Anwenden des Loadouts.

### Spiel (Launcher, Single-Profil)
- Automatische Erkennung von `Gw.exe` (Konfiguration → Steam-Bibliothek App 29720 → Registry → gängige Pfade), manuelle Auswahl möglich; `Gw.dat`-Größe/-Änderungszeit und Patch-Erkennung.
- Argument-Presets mit Live-Validierung (Anführungszeichen, tool-verwaltete Flags, unbekannte Flags), optionaler Auto-Login (`-email`/`-password`, opt-in) und `-character`. Guild Wars verlangt `-character` zusammen mit den Login-Argumenten: Bei aktivem Auto-Login und leerem Character-Feld setzt der Launcher den Platzhalter `-character Reforged` (Login wird übersprungen → Charakterauswahl), ein konfigurierter Charakter wird direkt gewählt. Gespeicherte Charakternamen stehen als Combobox zur Auswahl.
- Passwörter verschlüsselt über Electron `safeStorage` (nie im Klartext in Config, Logs, Backups oder IPC; `-password`-Werte werden maskiert); ehrliche Kennzeichnung, falls das OS keine Verschlüsselung bietet.
- Prozess-Überwachung inkl. extern gestarteter Instanzen (asynchroner, nicht überlappender `tasklist`-Probe nur bei gestopptem Spiel oder externer Session), Stoppen mit Graceful→Force-Fallback, Crash-Auto-Restart (max. 2; 10 s / 30 s), Session-Historie und persistente Spielzeit (aktive Session übersteht App-Neustarts). Optional minimiert sich das Hauptfenster beim Spielstart (`window.autoMinimizeOnGameStart`).
- GWToolbox++ wird bei installiertem+aktiviertem Tool ~2,5 s nach `Gw.exe` headless mit `/localdll /pid <Spiel-PID>` gestartet (direkte DLL-Injektion ohne Auswahlfenster) und beim Spielende aufgeräumt; vor dem Start werden ausstehende Loadout-Änderungen automatisch angewendet (Abbruch mit klarer Meldung bei Fehler).

### Mods (sicherer Proxy-/Loader-Manager – **keine DLL-Injection, kein Memory-Patching**)
| Tool | Art | Installation |
|---|---|---|
| **GWToolbox++** | Loader (offizielles `GWToolbox.exe` neben dem Spiel) | automatisch (GitHub-Release) |
| **gMod** (uMod-Nachfolger) | `d3d9.dll`-Proxy über dokumentierte Umbenennung + `modlist.txt` | automatisch (GitHub-Release) |
| **DXVK** | `d3d9.dll`-Proxy (32-bit `x32/d3d9.dll` aus dem Release-Archiv, PE32-geprüft) | automatisch (GitHub-Release) |
| **ReShade** | `d3d9.dll`-Proxy | manueller Import der 32-bit `ReShade32.dll` (PE32-Prüfung) |
| **DSOAL** | `dsound.dll`-Proxy | manueller Import der 32-bit `dsound.dll` (PE32-Prüfung) |

- **TPF-Bibliothek**: `.tpf`/`.zip` importieren (Streaming-Copy + SHA-256, Dedupe), umbenennen, taggen, aktivieren/deaktivieren, entfernen; aktive TPF-Pfade landen in `modlist.txt` für gMod.
- **Nur ein `d3d9.dll`-Proxy gleichzeitig** – das Aktivieren eines Proxys deaktiviert die anderen beiden.
- **„Loadout anwenden“** ist die einzige Aktion, die den Spielordner schreibt: mit Schreibtest, synchronem Prozess-Check, Single-Flight-Queue, eigentümerbewussten Original-Backups (`mods/originals`) und atomarem Stage+Rollback; Snapshot-Backups (letzte 20) mit Restore-Funktion.
- **Spielordner-Änderung** wird erkannt (`game-dir-changed`, `needsApply`) mit Ein-Klick-Neu-Anwenden; Originale werden pro Ordner geführt, Restores aus fremdem Ordner abgelehnt.
- **GWToolbox++-Plugins**: Liste, Toggle und World-Completion-Preset direkt aus der Mods-Karte (siehe v1.0.0 oben).
- **GWToolbox++-Verifikation (v1.1.0):** Die Mods-Karte zeigt PE32/x86-Prüfung, Authenticode-Status und SHA-256 von `GWToolbox.exe` – rein informativ, blockiert nie den Start.
- **GWToolbox++-Version (v1.1.1):** Verwaltete Kopie fest auf **`8.34_Release`** gepinnt und Start mit `/localdll /pid <Spiel-PID>`; die selbst-aktualisierbare Kopie in `Documents\GWToolboxpp\` wird nicht mehr geladen (kein 8.35, kein Upstream-Crash beim Beenden, WorldCompletion v0.6.1 bleibt funktionsfähig).
- Konflikt- und Sicherheitshinweise in der UI; der Spielordner wird niemals ohne ausdrückliche Aktion verändert.

### Handel (Kamadan & Ascalon)
- Echtzeit-Trade-Chat über die öffentlichen `*.gwtoolbox.com`-Feeds (WebSocket + History-Backfill, dedupliziert, persistent in `trade-history.jsonl`, kompaktiert), Status pro Kanal, Reconnect mit Backoff.
- Virtualisierter Feed mit Suche, Kanal-/Richtungsfilter (WTS/WTB), Pause-Puffer, Intent-Badges, Preis-Chips (`1e`, `5k`, `750g` …), kopierbaren Nachrichten und Alert-Hervorhebung.
- **Trade-Alerts**: Enthält/Regex, Kanal-/Richtungsfilter, Aktionen Desktop-Benachrichtigung, Ton (Renderer-Chime), Discord-Webhook (nur `discord.com`/`discordapp.com`-Webhooks, seriell + Rate-Limit). **Alerts feuern ausschließlich für neue Live-Nachrichten**, nie für History/Reconnect-Backfill; Live-`r`-Retracts entfernen zurückgezogene Nachrichten.
- **Händlerkurse** von `kamadan.gwtoolbox.com/trader_quotes` mit deutschen/englischen Itemnamen (230 Schlüssel), Gruppen (Materialien/Runen/Farben), Watchlist-Pins, Cache-Fallback und Backoff.
- **Händler-Preisalarme** (max. 100) auf Kurszeilen: Richtung above/below, Schwelle, Aktionen Desktop/Ton/Discord; edge-triggered nur bei frischen Live-Kursen, mit In-App-Toast, Treffer-Karte, Notification-Center-Eintrag und Discord-Webhook.
- **Handels-Trends (v1.1.0):** 7-Tage-Preisverlauf pro Watchlist-Item mit Min/Max/Median/Δ/Spanne-Sparklines (`price-history.jsonl`, `trade:priceHistory`).
- **CSV-Export der Trade-Historie (v1.1.0):** `trade:exportCsv`, UTF-8 mit BOM, Spalten `timestamp,channel,sender,message,id`.

### Ereignisse
14 saisonale Guild-Wars-Events mit 19:00-UTC-Grenzen (u. a. Wintersday, Canthan New Year, Dragon Festival, Halloween), korrektem per-Event-Rollover (auch „kein aktives Event“-Lücken), Countdowns, Wiki-Links und Benachrichtigung zum Event-Start (konfigurierbare Vorlaufzeit, persistiertes Ledger). Deutsche Beschreibungen im DE-Modus, englische Originaltexte im EN-Modus. Kalender und Beschreibungen sind eigene Daten/Implementierung des Projekts.

### Builds
- **Echte Guild-Wars-1-Skill-Template-Codes** (LSB-first Bitstrom, Custom-Base64, Header 14, Version 0, Tail-Bit) – Encoder/Decoder gegen unabhängige Referenz-Codes bytegenau getestet.
- Attributpunkt-Rechner (Ränge 0–12, max. 200 Punkte), Skill-Katalog mit **2.100 Skills**, 10 Professionen, 42 Attributen (eigene Daten des Projekts).
- Bibliothek + Editor: Professionen, Attribut-Stepper mit Budget-Ring, 8 Skill-Slots mit durchsuchbarem Skill-Picker (Icons mit Fallback), Skill-Details, Notizen, Tags, Live-Template-Code, Kopieren, Import/Paste, Speichern/Löschen, „Im Spiel anwenden“ über ReforgedBridge. Im hook-freien GWToolbox-Modus delegiert die Bridge das Anwenden an GWToolbox' hook-fähige `gwca.dll` (Lesezugriffe bleiben hookless; ist keine fremde gwca verfügbar oder lehnt sie ab, kommt eine echte Fehlermeldung statt eines stillen No-Ops).

### Eigene API – ReforgedBridge (Stufe 1 + Stufe 2, read-only)
- **Eigene x86-DLL `refbridge.dll`** (Rust) liest Spieldaten über die Community-Bibliothek **GWCA** (MIT, aus GWToolbox) und stellt eine **eigene JSON-REST + WebSocket-API** auf `127.0.0.1:5180` mit Token-Auth bereit (Schema: [`docs/BRIDGE_SPEC.md`](docs/BRIDGE_SPEC.md)).
- **Eigener Injector** (`refbridge-injector.exe`, prüft Ziel auf x86/`Gw.exe`): Der Launcher injiziert die Bridge ~1,2 s nach dem Spielstart automatisch (abschaltbar); für extern gestartete Spiele gibt es „Bridge jetzt injizieren“. Discovery über `bridge-<pid>.json`, Token bleibt intern (nie in UI/Logs/Snapshots).
- **Stufe 1:** Login, Charakterliste (am Charakterauswahl-Bildschirm verfügbar), Live-State (HP/Energie/XP/Position), Instanz/Karte, Build-Kontext + **Build anwenden**, Party (inkl. **Loadout setzen**, validiert), Inventar, Quests, Titel, PvP-/Account-Info.
- **Stufe 2 (live per WebSocket + REST-Fallback):** Entities in der Nähe (Spieler/Verbündete/Gegner/NPCs/Items, Ziel-Hervorhebung, HP, Distanz, Effekte, Filter/Suche), Skillleiste mit Cooldowns, Ereignis-Feed (Kartenwechsel, Zielwechsel, Tod/Respawn, Level-Up, Skill gewirkt, Loot, Dialog …), **nativer Chat (nur lesen, direkt aus dem Chat-Puffer, hook-fähig bzw. hookless-fähig)**, Gilde & Freunde, **Effekt-Restzeiten**, **NPC-/Spieler-/Item-Namen**, **Inventarliste mit Item-Namen** und Uptime. Die Ping-Anzeige ist bewusst nicht verfügbar (`pingMs` = `null`, Kachel „n/v“).
- **Charakterwechsel:** Die Bridge wechselt per Neustart des Spiels mit `-character <Name>` (Bestätigungsdialog). Guild Wars landet danach in der Charakterauswahl (der Charakter ist vorausgewählt); mit aktiviertem „Nach Charakterwechsel automatisch eintreten“ klickt das Tool opt-in auf „Spielen“. Ein Wechsel ohne Neustart (UI-Automatisierung im laufenden Spiel) ist bewusst nicht enthalten.
- **Tool-Integration:** `api.mode` = ReforgedBridge / Aus, `bridge.enabled`, Injection beim Start, Intervall, Entity-Radius/-Limit, Live-Status; capability-gesteuerte UI blendet nicht verfügbare Karten aus; `refbridge-mock.exe` für Tests/Demo ohne Spiel.
- **Sicherheit:** Bridge/Schreibaktionen nur über dokumentierte GWCA-Funktionen (Build/Party), **keine Hooks/StoC/Memory-Patcher**; im hook-freien GWToolbox-Modus direkte Speicher-Lesezugriffe (keine Hooks) sowie die Übernahme von GWToolbox' GameContext-Zeiger aus der geladenen `gwca.dll`, damit nur GWToolbox hookt; kein Chat-Senden, keine UI-Klicks (Stufe 3 bewusst ausgeschlossen); nur Loopback + Token; Discovery-Cleanup entfernt nur eindeutig stale Einträge.

### Kompass (eigene Live-API)
- Live-Ansicht mit Stufe-1-/Stufe-2-Karten (siehe oben), Charakterwechsel per Neustart mit `-character <Name>`, „Build anwenden“ aus dem Build-Editor.
- Ping-Kachel ehrlich **„n/v“ / „Nicht verfügbar“** mit Tooltip (kein sicherer Lesezugriff); Game-Thread-Hz „—“.
- **Inventarbewertung (v1.1.0):** bewertet Inventar-Items anhand der aktuellen Händlerkurse (nur Items mit Kurs; „X von Y bewertet“).
- **Focus-HUD**: kompaktes, transparentes, immer im Vordergrund liegendes Fenster (`#hud`) mit Charakter, HP/Energie, Karte, Session-Timer und Alert-Ticker; Bridge-only, idempotentes Öffnen/Schließen über `hud:setOpen`, persistiert in `window.hudOpen`, `GW_REFORGED_NO_HUD=1` wird respektiert. **Steuerung (v1.1.0):** Opazität 30–100 %, Click-through, Position/Größe merken und zurücksetzen (`hud:getOptions`, `hud:setOptions`, `hud:resetPosition`), multi-monitor-sicher.

### Updates (Auto-Updater, eigener Updater ohne zusätzliche npm-Abhängigkeit)
- Prüft auf Wunsch automatisch (~5 s nach dem Start, nur packaged oder mit eigener Feed-URL) und manuell in den Einstellungen auf eine neuere Version; Quellen: **GitHub Releases** des konfigurierbaren Repos (Standard `FreakItOut/GW-Reforged-Tool`) oder eine **eigene `latest.json`-URL** (`feedUrl`).
- **Komfort (v1.1.0):** Hintergrundprüfung wiederholt sich alle 24 h; Tray-Hinweis „Update verfügbar: vX.Y.Z“ springt zu Einstellungen → Updates; Option **„Update beim Beenden automatisch installieren“** (`update.installOnQuit`, Standard aus).
- Zeigt Notes, Version und Download-Fortschritt, prüft den Download per **SHA-256**, und installiert/startet neu: Installer über die Setup-Datei, Portable über einen entpackten Neustart (Bestätigungsdialog, detached Helper – das Ziel steht nur in der Umgebungsvariable `GW_UPDATE_TARGET`, nie in der Kommandozeile; gestartet wird literal via .NET `ProcessStartInfo`, daher auch für Pfade mit `[`/`]`, Leerzeichen, `&` oder `%` robust).
- **Versions-Hinweis:** Da die 1.0/1.1-Serie unter 1.2.x sortiert, kann der Updater eine bestehende 1.2.x-Installation nicht herunterdatieren – einmalig manuell installieren, danach laufen Updates wieder normal. Bestehende 1.0.0/1.1.0-Installationen erhalten v1.1.1 über den eingebauten Updater (`1.1.1` > `1.1.0` > `1.0.0`).
- **Beta-/Test-Kanal & Update-Format:** Ein Beta-/Test-Kanal ist ohne Codeänderung über die eigene `latest.json`-URL (`feedUrl`, z. B. Manifest eines Pre-Releases) möglich; leeres Feld = GitHub Releases. Updates sind immer vollständige Installer-/Portable-Downloads mit SHA-256-Prüfung – es gibt keine Delta-/Blockmap-Patches (die Blockmap wird nur als Metadatum mitgeliefert).
- Ohne veröffentlichtes Release/Manifest erscheint eine klare Fehlermeldung (kein Crash); GitHub-Rate-Limits werden als Hinweis behandelt. Details: [`docs/UPDATE_SPEC.md`](docs/UPDATE_SPEC.md).

### Wissen
Guild-Wars-Wiki-Suche über die MediaWiki-API (nur im Main-Prozess, 10 s Timeout, HTML-Säuberung) plus kuratierte Schnellzugriffe (Wiki, PvX, GWToolbox, GWCA, Reforged News).

### Einstellungen, Shell & Qualität
- Darstellung (Dunkel/Hell/System, 5 Akzente: Dervish/Mesmer/Assassin/Ritualist/Elementalist, Dichte, **Schriftgröße 85–130 %**, Sprache DE/EN – Sprachauswahl auch direkt in der linken Sidebar), Benachrichtigungen inkl. Ruhezeiten und Discord-Webhook (Secret), Autostart, **Eigene API**, **Updates (Auto-Check, Repo/Feed-URL, manueller Check, Status, Update beim Beenden automatisch installieren)**, **System** (Auto-Minimize, Systemcheck, Diagnose-Paket, „Problem melden“), Daten & Sicherung (Backup-Export/-Import **ohne Secrets**, Log-Viewer, Diagnose inkl. `refbridge`), **Tastenkürzel-Übersicht**, Über/ Credits.
- **Erststart-Sprachautomatik (v1.1.0):** frisches Profil auf Deutsch bei deutscher Windows-Anzeigesprache, sonst Englisch (`GW_REFORGED_UI_LOCALE` als Override).
- **Lazy-Loading der Views (v1.1.0):** Code-Splitting für schnelleren Start; lokalisierte Backend-Fehlermeldungen (DE/EN, Originaltext bleibt erhalten).
- **„Problem melden“-Button (v1.1.0):** erzeugt das redigierte Diagnose-ZIP und kopiert eine Zusammenfassung in die Zwischenablage – keine Telemetrie.
- Sidebar mit Live-Status, Titlebar-Overlay, Command-Palette (`Strg+K`), Notification-Center, Toasts, Tray, Onboarding inkl. Erste-Schritte-Check, Single-Instance, Barrierefreiheit (Fokus, ARIA, Status-Formen statt nur Farbe, `role=group`, reduzierte Bewegung).
- Sicherheit: `contextIsolation`, `sandbox`, kein `nodeIntegration`, strikte CSP im Produktions-Build, IPC-Allowlists in Preload und Main, externe URLs nur `http(s)`; Update-Downloads nur über geprüfte SHA-256-Hashes.

---

## Download & Artefakte

Fertige Windows-x64-Builds liegen in [`release/`](release/) (unsigniert – SmartScreen-Hinweis beim ersten Start möglich):

> **Veröffentlichungsstand:** Die Download-Tabelle zeigt das aktuell veröffentlichte Release **v1.1.1** (Hotfix-Release vom 30.12.2026, vom Release-Workflow gebaut, attestiert und veröffentlicht). Lokale Release-Candidate-Messwerte stehen zusätzlich in [`docs/DEVOPS.md`](docs/DEVOPS.md).

| [`GW-Reforged-Tool-1.1.1-x64.exe`](https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.1/GW-Reforged-Tool-1.1.1-x64.exe) | NSIS-Installer (benutzerbezogen, Installationsordner wählbar, Desktop-/Startmenü-Verknüpfung) – **veröffentlichtes GitHub-Release-Asset** | 127.319.389 B (121,42 MiB) | `126B9CFFFEE1D25AB087812D3C4CF9EDC17C0AB649EC6D21E82A989557F03DA3` |
| [`GW-Reforged-Tool-1.1.1-portable.exe`](https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.1/GW-Reforged-Tool-1.1.1-portable.exe) | Portable-Version (eigene Produktkennung `GW Reforged Tool Portable`, entpackt sich beim Start nach `%TEMP%`) – **veröffentlichtes GitHub-Release-Asset** | 114.609.765 B (109,30 MiB) | `E5136C15E585A529EEC2ADE15E21180B764A22C320B7FF5B86CED4C2CC95B31E` |
| [`GW-Reforged-Tool-1.1.1-x64.exe.blockmap`](https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.1/GW-Reforged-Tool-1.1.1-x64.exe.blockmap) | Blockmap (optional, Metadatum) – **veröffentlichtes GitHub-Release-Asset** | 134.496 B (0,13 MiB) | `E233DA92D8146A0E8C2FC176FD64812C906351CE0A7BD8126CE043D1409BC833` |
| [`latest.json`](https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.1/latest.json) | Update-Manifest v1.1.1 – **veröffentlichtes GitHub-Release-Asset** | 2.551 B (0,00 MiB) | `FCFE736A27D2B4414D5A72B2CB938C1C6BE8D17CBD21BE33B456240A9B7C4ACC` |
| [`SHA256SUMS.txt`](https://github.com/FreakItOut/GW-Reforged-Tool/releases/download/v1.1.1/SHA256SUMS.txt) | Prüfsummen der 4 Release-Assets (`<hex>  <dateiname>`) – **veröffentlichtes GitHub-Release-Asset** | 383 B (0,00 MiB) | `BEA918900BCE7C2BC42A5FC0DF8599F5BF63F0F6525495E4D0BEF4210F70BF8A` |
| `release\win-unpacked\` | Entpackte App des **lokalen Release-Candidates** (nicht als GitHub-Release-Asset veröffentlicht): `GW Reforged Tool.exe` 239,38 MiB, SHA-256 `190E0FE53EAC25FA32B95B67A0616DCA380C1C3697EBE1C4152B26497CAB7BE9`; `app.asar` 39,88 MiB; `resources\bridge\` mit `refbridge.dll` 600.064 B, Injector, Mock, `refbridge_gwca.dll`, `README.txt` | – | `app.asar`: `911CCF111AF92CBB6F75D998D0FBEDC4960A4A783E4F2B79C43097678DA4C424` · `refbridge.dll`: `87468C907E5A2DC5BB9A9E047E26EB80676D6ED5CA4494186D3DAC579C1393D8` · `refbridge_gwca.dll`: `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C` |

> **Lokal vs. veröffentlicht:** Die Größen/Hashes der fünf GitHub-Release-Assets oben sind die **veröffentlichten** Werte des Releases `v1.1.1` (vom Release-Workflow gebaut und attestiert). Die lokale Release-Candidate-Tabelle in [`docs/DEVOPS.md`](docs/DEVOPS.md) beschreibt den separat verifizierten lokalen Kandidaten-Build (`out/` vom 30.12.2026 07:11 UTC, lokal verpackt) – dessen Installer/Portable/Blockmap/`latest.json` haben andere Hashes/Größen als das GitHub-Release, weil der Workflow beim Tag-Push neu baut.

**Auto-Update / Release:** [`release/latest.json`](release/latest.json) beschreibt Version, Notes und SHA-256 von Installer und Portable (`node scripts/make-update-manifest.mjs` erzeugt es). Veröffentlichung: GitHub-Release mit Tag `v1.1.0` (Repo `FreakItOut/GW-Reforged-Tool`) und Upload von Installer, Portable, Blockmap (optional), `latest.json` und `SHA256SUMS.txt`. Das Standard-Repo ist in den Einstellungen konfigurierbar (alternativ eine eigene Manifest-URL). Ohne veröffentlichtes Release/Manifest zeigt der Updater einen klaren Fehler. Unsigned → SmartScreen-Warnung; die Integrität sichert der SHA-256-Abgleich.

**Release-Automatisierung & Prüfsummen:** Releases werden durch `.github/workflows/release.yml` gebaut/verpackt/verifiziert/attestiert und veröffentlicht (Dry-Run per `gh workflow run release.yml -f dry_run=true`; erfolgreicher Dry-Run 28.12.2026, Run 52552576639). Der veröffentlichte v1.1.0-Release wurde durch den Workflow-Lauf [52576633393](https://github.com/FreakItOut/GW-Reforged-Tool/actions/runs/52576633393) (Tag-Push `v1.1.0`, 8m32s) erzeugt; zu jedem Release gehören `SHA256SUMS.txt` (`<hex>  <dateiname>`) und `latest.json`. Prüfung z. B. mit `Get-FileHash <datei> -Algorithm SHA256` oder `sha256sum -c SHA256SUMS.txt`. Der v1.0.0-Release wurde vor Einführung des Workflows manuell gebaut und veröffentlicht.

Verifikation (`node scripts/verify-package.mjs`): **21 passed, 0 failed, 0 warnings** (inkl. `resources/bridge/*` byte-identisch zu `native/dist/win-x86` + PE-Architektur x86/x64, `refbridge.dll` = `F4CCD717…C1393D8` und `latest.json`-Hashes); `out/main/index.js` enthält `.portable`, `.dev`, den Resolver, die Portable-Shortcut-Cleanup-Logik sowie `/localdll`, `8.34_Release` und `GWTOOLBOX_PINNED_TAG`; Typecheck Exit 0, `npm test` **76 Dateien / 1198 Tests** (davon `tests/unit` 51/941, `tests/ui` 25/257), `npm run build` Exit 0; Portable-Smoke-Test (isoliertes `GW_REFORGED_USER_DATA`, 30.12.2026): App startet, `Starting GW Reforged Tool 1.1.1`, `Windows AppUserModelId: de.freakitout.gwreforgedtool.portable (packaged=true, portable=true)`, `Startup complete`, 0 ERROR-Zeilen; **Startmenü-Guard PASS**: installierte `GW Reforged Tool.lnk` unverändert (installierte EXE, stabile AUMID), temporäre `GW Reforged Tool Portable.lnk` nach Graceful Quit (Prozess endete selbst nach 1,1 s) entfernt, kein `Electron.lnk`. **Hinweis:** Die Download-Tabelle zeigt die veröffentlichten v1.1.1-Release-Assets (vom Release-Workflow gebaut und attestiert). Der lokal verifizierte Release-Candidate ist in [`docs/DEVOPS.md`](docs/DEVOPS.md) dokumentiert; seine Hashes/Größen können vom Workflow-Build abweichen.

**Voraussetzungen:** Windows 10/11 x64; Guild Wars Reforged (z. B. unter `E:\GUILD WARS\Gw.exe`; wird automatisch erkannt oder in der App gewählt).

---

## Entwicklung

```powershell
npm install
npm run dev            # Electron-App mit HMR
npm run dev:renderer   # nur Renderer im Browser (Demo-Bridge, Vite Port 5174)
npm run build          # Typecheck + Produktions-Build nach out/
npm run start          # gebaute App via electron-vite preview
npm test               # Vitest: 76 Dateien / 1198 Tests
npm run test:e2e       # echte Electron-E2E-Suite inkl. Bridge-Mock- und Updater-Flow (setzt `npm run build` voraus)
cargo test --workspace --manifest-path native/Cargo.toml   # Rust-Tests der Bridge (Protokoll, Collector/Parser, GWCA-Helfer, Injector, Mock)
node scripts/build-bridge.mjs   # baut refbridge.dll + Injector (x86) + Mock → native/dist/win-x86/
npm run verify:package # prüft out/ und release/win-unpacked inkl. resources/bridge
npm run package        # win-unpacked bauen (electron-builder --dir)
npm run dist           # NSIS-Installer + Portable bauen
node scripts/make-update-manifest.mjs   # release/latest.json aus den Artefakten erzeugen
npm run icons          # resources/icon.* reproduzierbar erzeugen
```

Nützliche Umgebungsvariablen (v. a. für Tests): `GW_REFORGED_USER_DATA` (eigenes Datenverzeichnis), `GW_REFORGED_DISABLE_EXTERNAL=1` (keine externe `Gw.exe`-Überwachung), `GW_REFORGED_NO_HUD=1` (HUD deaktiviert), `GW_REFORGED_GWTOOLBOX_PROFILE` (GWToolbox-Profilordner), `GW_REFORGED_UI_LOCALE=de|en` (Sprache beim Erststart).

### Projektstruktur

```
src/main/          Electron-Main: Fenster/Tray/IPC + Services (Bridge, Launcher, Mods, GWToolbox, Trade, Quotes, Events, Builds, Updates, Diagnose, Systemcheck, …)
src/preload/       Sandboxed contextBridge → window.gw
src/shared/        Contracts, Domains (buildCodec, trade, events, args, autoMinimize), Daten (skills.json, trader-items.json)
src/renderer/      React 19 + Zustand + eigenes CSS-Designsystem (Views, HUD, Komponenten, i18n de/en)
native/            Rust-Workspace: refbridge-core (HTTP/WS-Protokoll), refbridge (x86-DLL + GWCA), Injector, Mock, vendor/refbridge_gwca.dll
tests/unit/        Vitest Backend/Domain
tests/ui/          Vitest Renderer-Helfer + Bridge-UI-Logik
tests/e2e/         Playwright-core Electron-Abnahme (inkl. refbridge-mock- und Updater-Flow)
resources/         Icon-Assets (SVG, PNG 512, ICO 16–256)
scripts/           Icons bauen, Bridge bauen, Paket verifizieren, Update-Manifest, Postinstall
docs/              Produkt-/Architektur-/IPC-/Bridge-/Update-Spezifikation, Designsystem, Reviews, DevOps-Berichte, Screenshots
```

Datenverzeichnis (Standard `%APPDATA%\GW Reforged Tool`): `config.json` (+`.bak`), `secrets.json` (safeStorage), `builds.json`, `sessions.json`, `notifications.json`, `state.json`, `trade-history.jsonl`, `trader-quotes-cache.json`, `mods/`, `tools/`, `backups/mods/`, `logs/app.log`.

### Dokumentation

- [`docs/PRODUCT_SPEC.md`](docs/PRODUCT_SPEC.md) – Produktumfang, Nicht-Ziele, Abnahmekriterien
- [`CHANGELOG.md`](CHANGELOG.md) – Versionshistorie und Änderungen
- [`SECURITY.md`](SECURITY.md) – Sicherheitslücken melden (GitHub Private Vulnerability Reporting)
- [`CONTRIBUTING.md`](CONTRIBUTING.md) – Mitwirken, Entwicklung und Tests
- [`docs/RELEASE_CHECKLIST.md`](docs/RELEASE_CHECKLIST.md) – Manuelle Release-Checks im echten Spiel
- [`docs/BRIDGE_SPEC.md`](docs/BRIDGE_SPEC.md) – eigene injizierte API (Protokoll, Stufe 1+2, Umsetzungsstand)
- [`docs/UPDATE_SPEC.md`](docs/UPDATE_SPEC.md) – Auto-Updater (Feeds, Manifest-Schema, Status, Sicherheit, Versions-Reset)
- [`native/README.md`](native/README.md) – Bridge-Architektur, GWCA-Mapping, Live-Test-Checkliste
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) – Stack, Prozessmodell, Dienste, Speicherung, Teststrategie
- [`docs/IPC_CONTRACT.md`](docs/IPC_CONTRACT.md) – normativer IPC-Vertrag + Addenda
- [`docs/DESIGN_SYSTEM.md`](docs/DESIGN_SYSTEM.md) – „Obsidian & Aurum“ Designsystem
- [`docs/reviews/`](docs/reviews/) – Reviews inkl. Nachprüfungen ([`reviewer-v11-fixes.md`](docs/reviews/reviewer-v11-fixes.md))
- [`docs/DEVOPS.md`](docs/DEVOPS.md) – Build/Package/Release, Hashes, Auto-Update-Kanal, Plattform-Hinweise
- [`docs/THIRD_PARTY_NOTICES.md`](docs/THIRD_PARTY_NOTICES.md) – Credits & Lizenzen (GWCA, GWToolbox, DXVK …)

---

## Getestet / Qualität

- **Vitest:** 76 Dateien / 1198 Tests (voll; davon `tests/unit` 51 Dateien / 941 Tests und `tests/ui` 25 Dateien / 257 Tests), **Rust:** 67 Tests (CI native job; 28 bridge + 17 core + 13 protocol + 5 injector + 4 mock), Typecheck (Node + Web) Exit 0 und Produktions-Build grün (v1.1.1).
- **Electron-E2E-Abnahme:** **12 Flows / 120 Tests grün** – 120 passed, 0 failed, 0 skipped in 377,3 s (QA, 30.12.2026, gegen den finalen v1.1.1-Build, App-Version 1.1.1 verifiziert, `startMenuGuard` 0 Verstöße / 59 `.lnk`, dev-only `Electron.lnk` aufgeräumt, `releaseShots` 20/20, 10 DE/EN-Paare unterschiedlich). `--smoke`-Teilmenge: 50 Schritte in 78,9 s, 0 failed. Details in `docs/qa/last-run.json` (`generatedAt` `2026-12-30T07:31:53.088Z`).
- **Packaging (v1.1.1, lokaler Release-Candidate):** `verify-package.mjs` **21 passed, 0 failed, 0 warnings**; isolierter Portable-Smoke-Test + Startmenü-Guard **grün** (`Starting GW Reforged Tool 1.1.1`, `.portable`-App-ID im Log, `Startup complete`, 0 ERROR; installierte `GW Reforged Tool.lnk` unverändert, temporäre `GW Reforged Tool Portable.lnk` nach graceful Quit nach 1,1 s entfernt, kein `Electron.lnk`; `leftovers=0`). Alle Messwerte und Hashes in [`docs/DEVOPS.md`](docs/DEVOPS.md). Der Tag-getriebene Release-Workflow (`.github/workflows/release.yml`) baut und attestiert eigene frische Assets; v1.1.1 wurde am 30.12.2026 über Run [52733088536](https://github.com/FreakItOut/GW-Reforged-Tool/actions/runs/52733088536) veröffentlicht. Veröffentlichte Hashes stehen in der Download-Tabelle oben, der lokale RC in [`docs/DEVOPS.md`](docs/DEVOPS.md).
- **CI:** SHA-gepinnte Actions, Node- und Rust-Job, `npm audit --omit=dev --audit-level=high` (0 Vulnerabilities) und Rust-Advisory-Scan ohne Ignores; Release-Workflow mit Dry-Run (erfolgreich verifiziert).
- Netzwerkabhängige Live-Prüfungen während der Entwicklung: Kamadan/Ascalon WS + History, `/trader_quotes` (230/230 Items), Guild-Wars-Wiki-Suche.

## Bekannte Einschränkungen

- **Unsignierte Binaries** (App, `refbridge.dll`, Injector, NSIS/Portable – kein Zertifikat): SmartScreen-Warnung möglich; die Portable-Version ist nicht für Autostart geeignet (entpackt nach `%TEMP%`). Der Auto-Updater verlässt sich daher auf SHA-256-Integrität statt auf Signaturen; ohne veröffentlichtes Release/Manifest erscheint ein klarer Fehler.
- **Ping-Anzeige nicht verfügbar:** Es gibt keinen sicheren Ping-Lesezugriff (Hookless- oder GWToolbox-Modus). `metrics.pingMs` ist immer `null`, die Kachel zeigt „n/v“ / „Nicht verfügbar“; der Worker greift nicht mehr auf GWCA-UI-Frames zu (Crash-Hotfix). Auch die Game-Thread-Hz ist „—“.
- **Namen:** Vollständig kodierte Item-/Agent-Namen werden nicht dekodiert; unbenannte Einträge werden stattdessen als „(Name nicht lesbar)“ mit Modell-ID angezeigt (früher ausgelassen). Ein sicherer Decoder nur auf dem Game-Thread bzw. über eine pure Tabelle ist künftige Arbeit.
- **Hookless-Modus ohne GWToolbox:** Ohne geladene, aktive GWToolbox-`gwca.dll` fehlen GameContext-abhängige Live-Daten; Build-Anwenden meldet dann ehrlich `503 unsupported`/`failed`. Hooks-Modus (ohne GWToolbox) läuft mit eigenen GWCA-Hooks (`bridge mode: GWCA hooks enabled (no GWToolbox detected)`).
- **Eigene API – Praxistest:** Injektion, Verbindung, Live-Lesen und das Zusammenspiel mit GWToolbox++ wurden vom Nutzer im echten Spiel bestätigt; Build-Anwenden im Hookless-Modus und Auto-Login ebenfalls. Noch nicht gezielt gegengeprüft: Party-Loadout im echten Spiel, Detailtiefe einiger Stufe-2-Collectors (Events bei Kartenwechsel, Social-Listen) sowie die Text-Dekodierung von Chat-/Item-Namen. Checkliste: [`native/README.md`](native/README.md).
- **Charakterwechsel:** Wechsel per Neustart mit `-character <Name>` (Bestätigungsdialog; Charakter vorausgewählt). Ein Wechsel ohne Neustart ist bewusst nicht enthalten.
- **Tastaturlayout-Schutz:** Vor jedem Spielstart wird das aktive Layout gemerkt und dem Spiel-Fenster bis zu 180 s lang `WM_INPUTLANGCHANGEREQUEST` gesendet, wenn Guild Wars auf en-US umschaltet (vom Nutzer bestätigt: bleibt deutsch). Wechselt das Spiel erst nach 180 s oder aus einem erhöhten Prozess heraus, kann der Schutz nicht greifen.
- **Kein echter Spielstart im automatisierten Test**: Start/Stopp, Auto-Login, Crash-Restart, GWToolbox-Mitstart und Mod-Installationen sind durch Unit-/Integrations-/E2E-Logik- und Vertragstests abgedeckt, der `Gw.exe`-Start wurde aber nicht automatisiert gegen ein laufendes Spiel ausgeführt.
- **GitHub-API-Rate-Limits** (HTTP 403 ohne Token) können automatische Tool-Update- und Auto-Updater-Abfragen vorübergehend verhindern; Installation ist dann erst nach Ablauf des Limits (oder mit eigener Feed-URL) möglich.
- **Manuelle DLL-Imports** für ReShade/DSOAL (32-bit DLL selbst herunterladen und importieren). GWToolbox++-Binaries werden bei der PE32/x86-Prüfung auf gültige Struktur geprüft; Authenticode-Signatur und SHA-256 werden nur **informativ** angezeigt und blockieren den GWToolbox++-Start nie.
- **Mods-Sicherheitsreserve**: Backup-Snapshots speichern Ownership-Metadaten (`appliedHashes`/`modlistHash`/`ownedHashes`, `gameDir`) und eine begrenzte Hash-Historie; auch Alt-Snapshots ohne Metadaten werden fail-safe behandelt, sodass gespeicherte Originale nicht überschrieben werden. Extrem schmaler Anzeige-Randfall: ein unquoted `-password -windowed=1` in Freitext-Argumenten wird in der Validierungsanzeige nicht maskiert (das Log ist weiterhin geschützt).
- **Deutsch/Englisch**: Die UI ist vollständig in DE und EN; Backend-Fehlermeldungen werden seit v1.1.0 lokalisiert angezeigt (der englische Originaltext bleibt als Detail erhalten). Mod-Katalogtexte und Event-Beschreibungen sind in DE vollständig übersetzt.
- **Inventarbewertung (v1.1.0):** Bewertet nur Items mit einem passenden Händlerkurs (EN/Namenskatalog + wenige deutsche Aliase) – unbekannte deutsche Namen gelten als unbewertet und werden als „X von Y bewertet“ ausgewiesen.
- **Auto-Updates (Delta/Blockmap):** Updates sind immer vollständige Installer-/Portable-Downloads mit SHA-256-Prüfung; es gibt keine Delta-/Blockmap-Patches (die Blockmap wird nur als Metadatum mitgeliefert). Ein Beta-/Test-Kanal ist über die eigene `latest.json`-URL (`feedUrl`) möglich.
- **Kein Multi-Account** (bewusste Designentscheidung), keine Cloud-Synchronisation, keine Telemetrie; **Stufe 3** (UI-Automatisierung im laufenden Spiel, Chat senden) ist bewusst nicht enthalten. Einzige opt-in-UI-Aktion ist der automatische Klick auf „Spielen“ in der Charakterauswahl nach einem Charakterwechsel.
- **Taskleisten-Symbol / Startmenü (Windows):** Die installierte App nutzt ProductName `GW Reforged Tool` und die stabile App-ID `de.freakitout.gwreforgedtool`; der Portable-Build läuft als `GW Reforged Tool Portable` mit `.portable`, Entwicklungs-/Testläufe mit `.dev` (die verwendete ID wird beim Start geloggt). Sein temporärer Startmenü-Eintrag wird beim Beenden entfernt. Wurde die Verknüpfung durch eine ältere Vorab-Version (≤ 1.0.1) beschädigt oder erscheint das Electron-Symbol: 1.1.1 (bzw. aktuelle Version) installieren oder die Verknüpfung neu anlegen/reparieren und den Explorer neu starten.
- **GWToolbox-Signatur (v1.1.0):** Die Prüfung von `GWToolbox.exe` (PE32/x86, Authenticode-Status, SHA-256) ist rein informativ; sie ist kein Sicherheits-Gate und keine Garantie für die Vertrauenswürdigkeit der Datei.
- **GWToolbox 8.35 / WorldCompletion / Absturz beim Beenden (v1.1.1):** GWToolbox **8.35** ersetzt die alte C++-`gwca.dll` durch eine neue C-API; C++-GWCA-Plugins wie **WorldCompletion v0.6.1** können ihre alten Exporte nicht mehr laden (`LoadLibraryW`-Fehler in `log.txt`). Zudem hat 8.35 einen bekannten Upstream-Crash beim Beenden ([gwdevhub/GWToolboxpp#2791](https://github.com/gwdevhub/GWToolboxpp/issues/2791), `OnUiRoot_UICallback`). Deshalb pinnt GW Reforged Tool Installation/Update auf **`8.34_Release`** und startet `GWToolbox.exe` mit `/localdll /pid <PID>`; die von uns verwaltete Kopie in `tools/gwtoolbox/` wird geladen, bereits selbst-aktualisierte 8.35-Dateien in `Documents\GWToolboxpp\` werden nicht mehr verwendet. **Abhilfe/Troubleshooting:** 1.1.1 installieren (oder manuell `GWToolboxdll.dll` in `Documents\GWToolboxpp\` aus einem Backup auf 8.34 zurückkopieren, die 8.35-`gwca.dll` entfernen und GWToolbox neu starten) und Explorer/GWToolbox neu starten. Sobald upstream ein Fix erscheint, kann der Pin entfernt werden.
- **Bridge-DLL v1.1.1 (Exit-Crash-Fix):** `refbridge.dll` **608.768 B**, SHA-256 `F4CCD717C309086DAAC3C3E5E32798AD4F19795DF38753F9897CEE155F49350A`. Alle Spielspeicher-Zugriffe laufen über sichere Prozess-Reads (`ReadProcessMemory` auf den eigenen Prozess – ungültige Adressen liefern `None` statt Access Violation). Ein Fenster-Lebenszyklus-Guard erkennt das Verschwinden des Guild-Wars-Hauptfensters beim Beenden und stoppt dauerhaft alle GWCA-/Spielspeicher-Aufrufe; Aktionen werden dann mit `action rejected: game window is closing` abgelehnt (sichtbar in `bridge.log`).
- **Hinweis aus der QA-Sitzung**: In der automatisierten Windows-Testsitzung setzte Electron kein `WS_EX_TOPMOST` (minimales Electron-Repro zeigte dasselbe); die HUD-Flags sind korrekt gesetzt, das Always-on-top-Verhalten sollte im normalen Desktop-Betrieb kurz gegengeprüft werden.

## Bei Lagspikes / Diagnose

- Merke dir im Spiel die **Uhrzeit** eines Spikes und öffne nach der Sitzung `%LOCALAPPDATA%\GW Reforged Tool\bridge\bridge.log` (dort steht auch, ob der Hooks-Modus mit `bridge mode: GWCA hooks enabled (no GWToolbox detected)` aktiv war). Die native Bridge schreibt alle 60 s eine INFO-Bilanz `perf: 60s fast avg/max X/Y ms, heavy avg/max A/B ms, entities N, ping n/a` (Durchschnitts-/Maximaldauer der schnellen und schweren Sammelläufe in ms und Entity-Anzahl). Zusätzlich erscheinen rate-limitiert (max. 1× je 5 s pro Typ) die Slow-Cycle-Meldungen `perf: collect_fast slow X ms (entities N)` ab ≥ 100 ms und `perf: collect_heavy slow X ms` ab ≥ 250 ms. So lässt sich prüfen, ob Lagspitzen mit hoher Collector-Last zusammenfallen.
- **Ping-Logging ist derzeit nicht verfügbar:** Da der Worker-Ping-Read entfernt wurde (Crash-Hotfix), endet die 60-s-Bilanz mit `ping n/a` und `perf: ping spike`-Meldungen entfallen komplett.
- **Zwei verschiedene Symptome unterscheiden:** Netzwerk-/Ping-Spitzen (Verzögerung von Aktionen/Chat bei sonst flüssigem Bild) vs. echte **Bild-Freezes von 1–4 s**, bei denen die CPU-Auslastung von `Gw.exe` auf nahe **0 %** einbricht und die Netzwerk-Pings zum Router/Internet normal bleiben.
- **Mögliche Ursache bei Bild-Freezes mit CPU-Einbruch:** Dann ist meist nicht das Netz, sondern die **Spiele-SSD** der Engpass. Günstige oder alternde SATA-SSDs können unter gemischter Lese-/Schreiblast („Mix-Last-Stalls“) kurzzeitig komplett einbrechen (in einem realen Fall am 28.12.2026 fiel die Leselatenz unter paralleler Schreiblast von <1 ms auf ~1,1 s im Schnitt / ~4,5 s im Maximum, obwohl reine Lesezugriffe im Leerlauf unauffällig waren).
- **Empfehlung:** Guild Wars testweise auf eine andere (vorzugsweise NVMe-)SSD verschieben – dazu den Spielordner (z. B. `E:\GUILD WARS`) kopieren und im Tool unter **Spiel → Gw.exe-Pfad** auf die neue Kopie zeigen. Zusätzlich die Platten-Gesundheit und Latenz mit **CrystalDiskInfo** oder `Get-PhysicalDisk | Get-StorageReliabilityCounter` (PowerShell als Administrator) prüfen.
- **Tool-Ausgrenzung im Praxisbefund (28.12.2026):** Im genannten Fall waren **Bridge, Tool, GWToolbox und WorldCompletion nicht verantwortlich** – dieselben Freezes traten auch bei direkt ohne Tool und ohne GWToolbox gestartetem `Gw.exe` auf (Bridge-Collector dabei nur ~0,2 ms fast / ~0,6 ms heavy, App idle). Nach dem Verschieben von `E:\GUILD WARS` auf eine NVMe-SSD (`D:`, Samsung 980 PRO) verschwanden die Freezes beim Nutzer vollständig.

## Credits & Lizenz

MIT-Lizenz (siehe [`LICENSE`](LICENSE)). **GWCA** (gwdevhub/GWToolboxpp, MIT) als dynamisch geladene Community-Bibliothek der ReforgedBridge; **GWToolbox++**, **DXVK**, **ReShade**, **DSOAL** als verwaltete Drittanbieter-Werkzeuge; **Guild Wars Wiki** für Suche und optionale Skill-Icons; **Inter** & **JetBrains Mono** (SIL OFL) über Fontsource. Vollständige Details: [`docs/THIRD_PARTY_NOTICES.md`](docs/THIRD_PARTY_NOTICES.md).

Guild Wars, Guild Wars Reforged und zugehörige Marken sind Eigentum von ArenaNet, LLC bzw. NCSoft Corporation. Dieses Projekt ist ein unabhängiges Fan-Werkzeug und enthält keine Spiel-Assets. Bei modifizierenden Eingriffen in den Spielordner gilt: Nur mit Backups arbeiten – die App legt Originale und Snapshots automatisch an.
