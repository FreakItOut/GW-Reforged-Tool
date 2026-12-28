# UI-QA: Eigene API (ReforgedBridge) — Stufe 1 + Stufe 2

Screenshots der neuen Kompass-, Einstellungen-, Dashboard- und HUD-Ansichten, aufgenommen gegen die
Browser-Demo-Vorschau (`npm run dev:renderer`, Demo-Bridge in `src/renderer/src/lib/demoBridge.ts`).
Es sind Demo-Daten, keine echten Spieldaten.

## Neu aufnehmen

```powershell
npm run dev:renderer            # Vite auf http://localhost:5174
node tests/ui/visual/qa-bridge.mjs all
# oder einzelne Stufen: dark | light | sizes | narrow | en | hud | states
```

Das Skript nutzt das gecachte Playwright-Chromium
(`C:/Users/FreakItOut/AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe`, headless),
prüft horizontales Overflow/Text-Clipping, sammelt Konsolenfehler und führt 56 Funktionschecks aus
(Provider-Badge, Capability-Chips, 8 Skill-Slots inkl. Abklingzeit-Overlay, Entities + Ziel-Hervorhebung,
Filter/Suche, Ereignis-Feed, Chat, Gilde & Freunde, Metriken, Injizieren, Fallback, Modus „Aus“,
Capability-Gating, HUD online/offline, Builds-Badge + providerabhängiger Untertitel, Charakterliste ohne
Wechsel-Buttons bei der Bridge, `bridge.enabled=false` → Status „Deaktiviert“, ganzzahlige HP/Energie
ohne Roh-Floats + `overflowX=0` bei
1440×900, 1280×800 und 1120×720 in Dark/Light, lokalisierte Party-Verhalten (`Unbekannt` statt
`Undefined`), API-Status-Fähigkeitszeilen mit lokalisierten Labels ohne Abschneiden, neutraler
Dashboard-Titel „Live-API“ im Modus „Aus“).

Die Demo-Bridge liefert bewusst fraktionale HP/Energie (`… - 52.3`, `… - 14.2`) und ein rohes
`heroBehavior: 'Undefined'` für den letzten Helden, damit die Normalisierung sichtbar geprüft wird.
Hinweis: Skill-Icons werden von wiki.guildwars.com geladen; ist die Seite offline, erscheinen die
Monogramm-Fallbacks und der Browser loggt Ressourcenfehler (kein App-Fehler).

## Demo-only Umschalter (nur Browser-Vorschau, per URL-Query)

| Parameter | Wirkung |
|---|---|
| `?demoBridge=off` | Bridge startet getrennt |
| `?demoGame=running` | Spiel läuft (PID 18240) → „Bridge jetzt injizieren“ verbindet die Bridge |
| `?demoCaps=native` | Bridge meldet nur den nativen GWCA-Fähigkeitsumfang (ohne `chat`, `skillbar`, `social`, `metrics`) → Capability-Gating |

## Dateien

### Kompass — Bridge verbunden
- `kompass-bridge-dark-1440x900.png` — Kopf, Provider-Badge, Bridge-Infos + Capability-Chips, Charakter/Vitalwerte/Karte, Skillleiste, Metriken
- `kompass-bridge-dark-1440x900-mid.png` / `-lower.png` / `-bottom.png` — In der Nähe (Ziel hervorgehoben), Ereignis-Feed, Chat (lokal), Gilde & Freunde, Währung/Titel/API-Status, Party/Quests/Inventar, Konto
- `kompass-bridge-dark-1440x900-full.png` — ganze Seite (3109 px)
- `kompass-bridge-dark-1440x900-filtered.png` — Filterchip „Gegner“ + Suche „guard“
- `kompass-bridge-light-1440x900.png`, `-mid.png`, `-full.png` — helles Theme
- `kompass-bridge-dark-1280x800.png`, `-mid.png`, `-full.png` — 1280×800 (Karte volle Breite, 7/5-Paare bleiben)
- `kompass-bridge-en-1280x800.png`, `-mid.png` — englische Lokalisierung
- `kompass-bridge-dark-1120x720.png`, `-bottom.png`, `kompass-bridge-light-1120x720.png`, `-bottom.png` — Mindestgröße 1120×720 (einspaltig, kein Overflow)

### Kompass — Zustände
- `kompass-bridge-disconnected-dark-1440x900.png` — ReforgedBridge-Setup (Injektion, Neu suchen, GWCA-Doku, manuelle Injektion)
- `kompass-bridge-ready-to-inject-dark-1440x900.png` — Spiel läuft, „Bridge jetzt injizieren“ aktiv
- `kompass-bridge-after-inject-dark-1440x900.png` — nach erfolgreicher Injektion verbunden
- `kompass-bridge-inject-error-dark-1440x900.png` — Fehler-Toast ohne laufendes Spiel
- `kompass-api-off-dark-1440x900.png` — Modus „Aus“ (Live-API deaktiviert)
- `kompass-bridge-gated-dark-1440x900.png` — Capability-Gating mit nativem Fähigkeitsumfang
- `kompass-bridge-disabled-fallback-dark-1440x900.png` — „Bridge aktivieren“ aus → Status „Deaktiviert“ (mit Wechsel-Buttons)
- `dashboard-bridge-disabled-fallback-dark-1440x900.png` — Übersicht zeigt in dem Fall die deaktivierte Live-Karte

### Einstellungen
- `settings-api-dark-1440x900.png` / `-bottom.png` — Modus, Bridge-Schalter, Intervall, Radius/Max-Entities, Verbindungsstatus mit Fähigkeiten und Aktionen
- `settings-api-light-1440x900.png` / `-bottom.png`
- `settings-api-dark-1280x800.png` / `-bottom.png`
- `settings-api-en-1280x800.png`
- `settings-api-mode-off-dark-1440x900.png` — Modus „Aus“ mit Hinweis
- `settings-api-bridge-disabled-dark-1440x900.png` — „Bridge aktivieren“ aus: Status „Deaktiviert“, keine veralteten Verbindungsdaten, Aktionen deaktiviert

### Builds
- `builds-bridge-dark-1440x900.png` — Builds mit Bridge-Badge und Untertitel „… direkt an ReforgedBridge senden.“

### Dashboard & HUD
- `dashboard-bridge-dark-1440x900.png`, `dashboard-bridge-light-1440x900.png`, `dashboard-bridge-dark-1280x800.png` — Live-Karte „Eigene API“ inkl. Ping/Entities/Hz, ganzzahlige HP/Energie (kein Float, kein Overflow)
- `dashboard-bridge-dark-1120x720.png`, `dashboard-bridge-light-1120x720.png` — Mindestgröße 1120×720, `overflowX=0`
- `dashboard-api-off-dark-1440x900.png` — Modus „Aus“: neutrale Karte „Live-API“ mit Badge „Deaktiviert“
- `hud-bridge-dark.png` (Vitals ganzzahlig), `hud-bridge-offline-dark.png`
- `hud-bridge-dark.png` — Fokus-HUD mit Bridge-Daten
- `hud-bridge-offline-dark.png` — Fokus-HUD offline mit Bridge-Hinweis
