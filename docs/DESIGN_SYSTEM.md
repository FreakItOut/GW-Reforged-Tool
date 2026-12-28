# Design System & UI Brief — "Obsidian & Aurum"

The interface must feel like a **premium, modern desktop companion** (think Linear / Arc / Raycast
craft) with a subtle Guild Wars identity — not a generic admin dashboard, not a Fluent/Blazor clone,
and clearly an evolution of the user's GW2 Tool. German is the default language.

## 1. Brand

- Product name: **GW Reforged Tool**; short brand mark: **REFORGED** (letterspaced caps) with a custom
  geometric "flame/rune" monogram in a rounded square (gold gradient on dark). No ArenaNet artwork or
  logos. Tagline in sidebar under wordmark: "Guild Wars Companion".
- Voice: concise, confident, gamer-fluent German ("Spiel läuft", "Loadout anwenden", "Keine Alerts"),
  no exclamation spam, proper typographic details (…, –, ×, German quotes „ “). English mirror complete.
- Logo assets can be inline React SVG (preferred, crisp at all sizes). Produce `resources/icon.svg`
  (and devops converts to ico/png) matching the in-app mark.

## 2. Visual language

### 2.1 Mood
Deep obsidian night with warm gold light; layered translucent panels, delicate 1px borders, generous
negative space, soft ambient glows (very subtle, not neon), monospaced accents for data. Light theme is
warm parchment/ivory with ink text and refined gold. No pure black, no purple-on-white gradients, no
heavy glassmorphism blurred blobs, no clutter.

### 2.2 Tokens (CSS custom properties on `:root` / `[data-theme]` / `[data-accent]`)

Dark (default):
```
--bg-base:#07090d; --bg-canvas:#0a0d13; --bg-surface:#0f141d; --bg-surface-2:#141b26;
--bg-elevated:#1a2231; --bg-input:#0d121b; --bg-hover:rgba(255,255,255,.045);
--border:rgba(255,255,255,.075); --border-strong:rgba(255,255,255,.14);
--text:#f2f5fa; --text-2:#a9b3c4; --text-3:#718096;
--shadow-card:0 12px 32px rgba(0,0,0,.32); --shadow-pop:0 20px 60px rgba(0,0,0,.5);
--overlay:rgba(4,6,10,.66);
```
Light:
```
--bg-base:#efede7; --bg-canvas:#f5f3ee; --bg-surface:#ffffff; --bg-surface-2:#f3f0ea;
--bg-elevated:#ffffff; --bg-input:#fbfaf7; --bg-hover:rgba(18,22,30,.045);
--border:rgba(18,22,30,.09); --border-strong:rgba(18,22,30,.16);
--text:#131720; --text-2:#4c5668; --text-3:#7b8494;
--shadow-card:0 8px 24px rgba(25,30,40,.07); --shadow-pop:0 20px 50px rgba(25,30,40,.16);
--overlay:rgba(20,22,28,.38);
```
Accents (`--accent`, `--accent-hover`, `--accent-ink` = text on accent fills, `--accent-soft` =
accent @ ~12%, `--accent-glow`):
| id | name | dark accent | light accent |
|---|---|---|---|
| gold (default) | Dervish | `#e4b45e` | `#96691a` |
| violet | Mesmer | `#ab8cff` | `#6845cf` |
| crimson | Assassin | `#ff6b81` | `#cc3b55` |
| jade | Ritualist | `#4fd6b3` | `#0d856d` |
| azure | Elementalist | `#5aa7ff` | `#1f6fd0` |

Semantic: success `#3dd9a2` (light `#0f8a6a`), warning `#f2b350` (`#9a6a10`), danger `#ff6470`
(`#c8323f`), info `#5aa7ff` (`#1f6fd0`). Always pair status colour with text/icon (not colour alone).

Profession colours (chips, bars, avatars; identical in both themes, darken slightly for text on light):
Warrior `#e8b75a`, Ranger `#7fc47a`, Monk `#f1e3bd`, Necromancer `#58c7a4`, Mesmer `#b78bff`,
Elementalist `#ff7f6e`, Assassin `#e084c9` (use deep `#a83d86` text on light), Ritualist `#38d6c8`,
Paragon `#f0c75e`, Dervish `#e89a5c`.

Radii: sm 8, md 12, lg 16, xl 20, pill 999. Spacing scale 4/8/12/16/20/24/32/40. Cards use radius 16 and
1px border; hover elevates slightly (`translateY(-1px)` + border-strong) only where clickable.

Typography: **Inter Variable** for UI; **JetBrains Mono Variable** for template codes, timestamps,
prices, args, hashes, numeric emphasis (`font-variant-numeric: tabular-nums`). Display 34/40 w680
tracking -0.025em; H1 view title 24/30 w650; card title 15/22 w600; body 13.5/20; small 12/17; eyebrow
11/14 uppercase tracking .1em text-3. Do not use font sizes below 11px. Limit long text line length ~72ch.

Elevation & depth: dark theme uses subtle top-edge highlight (`inset 0 1px 0 rgba(255,255,255,.04)`) and
soft shadows; ambient page background includes two large, low-opacity radial gradients (accent 6–8%
top-left, cool blue 4–6% bottom-right) and optional faint SVG noise/grid pattern in hero cards.

Motion: fast 120ms / base 180ms / slow 320ms, easing `cubic-bezier(.2,.8,.2,1)`. View transition:
opacity + 6px translateY. Number tickers not required. Live indicators: pulsing ring 2s. Hover
transitions 140ms. Respect `prefers-reduced-motion: reduce` (disable transforms/animations).

## 3. App shell

- **Window**: native title bar overlay (Windows/Linux) height 46px; the app draws its own top strip.
  Drag regions: sidebar brand block (top 46px) and topbar empty areas (`-webkit-app-region: drag`);
  interactive elements `no-drag`. Reserve `env(titlebar-area-width)`/right padding ~140px for native
  controls on Windows (topbar padding-right: 148px). On macOS traffic lights left → sidebar brand
  offset. In browser preview (no overlay) layout still looks right.
- **Sidebar** (default 252px; collapsed 76px icon rail persisted via `config.window.sidebarCollapsed`):
  brand block (logo mark + REFORGED + "Guild Wars Companion"), collapse toggle, nav groups:
  - `SPIEL`: Übersicht (`LayoutDashboard`), Spiel (`Play` / Gamepad2), Mods (`Puzzle`), Handel (`ArrowLeftRight`/`CandlestickChart`),
    Ereignisse (`CalendarDays`), Builds (`Swords`/`Layers`).
  - `WERKZEUGE`: Kompass (`Activity`/`Radar`), Wissen (`BookOpen`).
  - Bottom: live status cluster (mini rows: Spiel status dot + text/timer; Eigene API dot; Handel dot),
    then Einstellungen (`Settings2`) and collapse. Active nav pill uses accent-soft bg, accent icon, 3px
    accent bar at left or inset ring; hover bg-hover. badges where useful (unread alerts on Handel? subtle).
- **Topbar** (46px, sticky, backdrop blur, bottom border): left = current view title small + optional
  breadcrumb/eyebrow; right (no-drag) = command palette trigger (pill with search icon + "Befehle
  durchsuchen…" + `Strg K` kbd), notification bell with unread count dot + popover, quick launch button
  (primary accent when stopped → "Spielen"; danger tint when running → "Stoppen" with timer). On narrow
  (<1240px) hide palette label, keep icon.
- **Content area**: scrollable (`overflow-y:auto`), padding 24–32px, max-width none but cards align to
  a 12-col grid; comfortable gap 16–20px. Custom slim scrollbars (8px, thumb border-strong).
- **Right details**: avoid nested scrollbars inside cards except lists with max-height (virtual feel).
- **Command palette**: centered modal (width 640, top 14vh), backdrop blur + overlay, input with
  search icon, grouped results (Navigation, Aktionen, Builds?), kbd hints (↑↓, Enter, Esc), fuzzy
  highlight of matched chars, recent/first item selected; builds can be opened from palette if easy.
- **Notification popover**: right-aligned panel 380px under bell: title "Benachrichtigungen", mark all
  read + clear icons, list grouped by "Heute"/"Früher" (or plain), kind icon in colored tile, title/body
  line-clamped 2, relative time, unread accent dot; click → mark read + navigate view. Empty state.
- **Toasts**: bottom-right stack, max 4, auto-dismiss 4.5s (errors 7s), kind icon + title + optional
  message, close button, subtle progress line; `role=status`/`alert`.
- **Modals/Drawers**: centered confirm modal (max 440) with icon tile, title, body, danger/primary
  actions; side drawer (480px, right) for skill details? Skill picker as large modal (780px) with
  search + filters left and list. Focus trap, Esc close, restore focus.

## 4. View briefs (all P0)

Every view: eyebrow + H1 + short subtitle row with page-level actions on the right. Loading states use
skeletons (never blank flashes; bootstrap happens before first paint anyway). Empty states: custom
icon tile + headline + one-line guidance + primary action.

### 4.1 Übersicht (Dashboard)
- Greeting line ("Guten Abend" eyebrow with date) + H1 "Bereit für Tyria?" (localized EN "Ready for
  Tyria?"); small status text.
- Grid: 12 columns desktop (≥1320), stacking at smaller widths. Row 1: **Launch hero** (col span 8,
  min-height 230): atmospheric card with accent radial glow + decorative rune rings (inline SVG,
  low opacity) on right; left: product eyebrow "REFORGED COMPANION" / status line, big heading (e.g.
  "Guild Wars Reforged" or dynamic "Session läuft" with huge timer in mono 40px when running),
  install path chip + active preset select (compact) + primary launch button (large, pill, accent fill
  with play icon; when running: stop button danger outline + timer). Quick facts row under: today's
  playtime, last session, total sessions / playtime this week. Running state pulses subtly; button
  shows loading spinner while `starting`.
  **Seasonal event card** (col span 4, equal height): strong visual identity via gradient + large
  decorative SVG motif (e.g. snowflake/sun based on event id) and event title, "Jetzt aktiv" badge,
  countdown "endet in 7 Tagen 3 Std." in mono, button "Zum Kalender".
- Row 2: 4 stat tiles (each ~col span 3): label eyebrow, big value (mono for numbers optionally),
  small trend/context line, tiny icon tile top-right. Tiles: Spielzeit (7 Tage), Sessions, Ø Session,
  Handel/Alerts? choose: "Spielzeit 7 Tage", "Sessions", "Aktive Mods" (e.g. 2/5 + pending dot),
  "Ungelesen" or "Alert-Treffer heute". Clicking navigates to relevant view.
- Row 3: **Aktivität** chart (col span 8): 14-day vertical bar chart (SVG/div-based) with nice
  rounded bars, accent gradient, hover tooltip (date + duration), average line optional, axis labels
  every 2 days, empty days as baseline dots; header shows total for 14 days. **Eigene API (live)** card
  (col span 4): connected → character avatar tile, name, level/profession, HP & energy slim bars, map
  name/id, button "Kompass öffnen"; disconnected → illustration/dot + "Live-API nicht verbunden" +
  hint + "Bridge jetzt injizieren" + link.
- Row 4: **Live-Handel** (col span 7): 4 newest messages, channel pill, intent tag, sender, message
  truncated, time; footer link "Alle Nachrichten"; connecting/empty states. **Mod-Loadout** (col span
  5): proxy ownership list (d3d9 → gMod/DXVK/ReShade/none, dsound → DSOAL, Texture-Mods n), pending
  changes warning + "Loadout anwenden" button, conflict count, link to Mods.
- First-run onboarding modal if `!config.window.onboardingDone`: brand mark, 3 feature highlights
  (Mods sicher verwalten, Handel & Alerts in Echtzeit, Eigene Live-API/HUD), primary "Los geht's" and
  secondary "Spiel erkennen"; sets onboardingDone true.

### 4.2 Spiel (Game / Launcher)
- 2-col layout (main 7fr / side 5fr):
  - **Installation** card: path mono (ellipsis + copy/open), source badge (Steam / Eigenständig /
    Manuell), `Gw.exe` version or "–", `Gw.dat` size + modified date, warnings list, actions:
    "Neu erkennen", "Anderen Pfad wählen", "Ordner öffnen" (if found). Not found state → prominent
    setup callout with pick button.
  - **Start & Argumente** card: active preset selector chips/dropdown, args textarea monospace (rows
    3) with live validation warnings below (warning icon + token + message), save preset inline
    (name + "Preset speichern"), manage/delete presets, hint about tool-managed flags.
  - **Auto-Login** card: toggle, email input, password field (placeholder "Gespeichert" if status
    true; never reveals; buttons "Passwort setzen"/"Entfernen"), character name input, security note
    callout, disabled state styling when toggle off? Keep fields editable but note they only apply
    when enabled.
  - **Startverhalten** card: crash auto-restart toggle + max restarts stepper, patch detection toggle.
  - **Sessions** card: table/list newest first (date/time, duration mono, character, reason badge:
    normal=neutral/success, crash=danger, stopped=neutral, unknown=warning, exit code), show latest 12
    with "Mehr laden" or scrollable region; totals row.
  - Big primary CTA in header too ("Spiel starten"/"Spiel stoppen").
- Runtime visuals: when running, show live session strip (pulse dot, timer, PID, external badge).

### 4.3 Mods
- Header row: status summary chips (Loadout angewendet · vor 5 Min. / "Änderungen warten" warning),
  primary "Loadout anwenden" (disabled while applying/game running, tooltip explains), "Aktualisieren".
- Conflicts banner (if any): warning/error callout listing conflicts, localized from `kind`.
- **Tools** grid (2 cols ≥1300, else 1–2): rich cards with icon tile (distinct custom styled icon),
  name + version chip + state badge, tagline, description 2 lines, applied/enabled indicators,
  toggle switch (disabled when not installed or busy; checked = staged enabled), footer actions
  (Installieren / Aktualisieren / Deinstallieren / Ordner; primary install button when missing).
  Manual tools show "DLL importieren" and short hint + external download link button. Progress bar
  appears during jobs (with phase text). Staged-but-not-applied state clearly marked ("Vorgemerkt").
  gMod proxy note when enabled.
- **Texture-Mods (TPF)**: header with count + "TPF importieren" button; search input; table/list of
  mods (toggle, name editable inline on double-click or menu, file size, short hash mono, tags chips,
  imported date, remove icon w/ confirm). Empty state explains gMod requirement. Mention modlist.txt.
- **Sicherung**: backups list (createdAt, files, restore button w/ confirm), explanation of automatic
  originals; note that first apply backs up original files and that only "Loadout anwenden" writes to
  game folder.
- Gate destructive actions behind ConfirmDialog (uninstall, restore backup). After enable-switch
  proxy swap, show subtle inline info ("gMod aktiviert – DXVK und ReShade wurden deaktiviert").
- **Spielordner geändert:** banner "Der Spielordner hat sich geändert – Loadout erneut anwenden" with
  one-click re-apply when `needsApply` is set by a folder change or missing/mismatched files. Backups
  show their source folder; a restore from another folder is rejected with a clear hint.
- **GWToolbox++-Plugins** card (below the tools grid): profile path mono, plugin list (name, size,
  modified, config badge, enabled toggle), World Completion preset (Qualität Fast/Balanced/Thorough,
  Randomized Restarts 0–64, Relaxation Passes 0–32), hint that changes apply after a GWToolbox restart
  and are blocked while GW/GWToolbox runs.

### 4.4 Handel
- Header: title + live status pills per channel (Kamadan/Ascalon dot connected/reconnecting/off), and
  tab switcher (Live-Feed · Alerts [count] · Händlerkurse) as segmented tabs within content or page.
- **Live-Feed**: toolbar card row: search input (icon, clear), segmented direction filter (Alle, WTS,
  WTB), channel filter chips (Alle, Kamadan, Ascalon), pause toggle (freezes feed display + shows
  "Feed pausiert · n neue"), optionally density/monospace toggle. Feed list (cards, newest top):
  left intent indicator/tag (WTS = success/teal, WTB = info/blue, WTT = neutral), channel tiny badge
  (K/A), sender (w600), timestamp right (relative + exact title), message body (selectable text,
  links none), price hint chips (outline mono, accent subtle), alert keyword matches get accent
  highlight (mark), copy icon button on hover. New messages animate in (translateY -6 + fade 180ms).
  If paused keep buffer and show count on resume. Initial empty/connecting state with spinner dot.
  For performance cap rendered list (e.g. 200) with "Ältere laden" via trade:history.
- **Alerts**: left column rules list (cards with toggle, name, pattern preview mono, channel chips,
  direction badge, actions icons, edit/delete), "Neuer Alert" button opens editor panel (right column
  or modal): name, channels multi-select, direction segmented, mode segmented (Enthält / Regex),
  pattern input mono with live regex validation, case sensitive checkbox, actions checkboxes
  (Desktop, Ton, Discord) with availability hints (Discord disabled if no webhook/enabled), save/cancel.
  Right/below: "Letzte Treffer" list (last 10 hits with alert name, message, time) or empty state.
  Inline test feedback: when creating, show "Trifft auf n der letzten Nachrichten zu" (computed client
  side with shared `matchesAlertRule` if available; otherwise simple preview).
- **Händlerkurse**: top info row ("Aktualisiert vor 12 Sek." + refresh button + source badge live/cache),
  search input, group chips (Alle, Materialien, Runen, Farben), grid/list grouped or table with
  columns: star (watchlist), item name, buy price, sell price, spread (sell−buy, colour or neutral;
  "–" if missing), last update relative, alarm button (opens the price-alert editor for that item).
  Pin watchlist items on top; sort by name. Price formatting via `formatGold`. Show source note
  "Daten: kamadan.gwtoolbox.com". Below/in a side panel: **Preis-Alarme** list (item, direction
  above/below, threshold, action icons, toggle, delete) with an editor (item autocomplete, direction
  segmented, threshold input, actions checkboxes desktop/sound/discord). Empty/error states with refresh.

### 4.5 Ereignisse
- Header + notifier toggle card / inline settings (enabled, notify at start, minutes before).
- Active hero (if any): gradient panel with seasonal motif, title, "Jetzt aktiv", countdown to end,
  description, wiki link button. Multiple active → show active cards stacked/row.
- Timeline: upcoming events ordered by start as vertical timeline/cards with date badge (day number +
  month short), title, local start date/time, "beginnt in 12 Tagen", truncated description, wiki link.
  Include past events? Show a muted "Dieses Jahr vorbei / Nächstes Jahr" only if needed for completeness
  — backend returns current active + upcoming only. 14 entries total across the year roll over; fine.
- Typography and spacing calm; event motif SVG per category (wintersday snowflake, halloween pumpkin
  — simple stylized shapes, not copyrighted art, dragon festival lantern, anniversary cake/flame,
  generic star). Keep tasteful.

### 4.6 Builds
- Split layout: library pane (340px) + editor pane (flex). When nothing selected, editor shows an
  inviting empty state with big template-code import field ("Template-Code einfügen") and "Neuer
  Build" CTA.
- Library: search input, count, "Neuer Build" button; list cards: name, profession color bars/dots +
  abbreviations (e.g. "W/Mo"), tags, updated time; selected card accent border; delete via editor.
- Editor header: editable name (borderless large input, placeholder "Unbenannter Build"), profession
  pickers (two custom select-like buttons opening dropdown of 10 professions with colored chips;
  secondary includes "Keine"), points budget widget (ring or bar: "78 / 200 Punkte", color turns
  warning/danger near limit), validation summary if invalid, primary Save button (dirty state) and
  overflow actions (duplicate, delete), plus "Im Spiel anwenden" (disabled if API disconnected or
  invalid; tooltip explains) and "Template kopieren".
- Attributes: two columns for primary/secondary profession's attributes; each row: name, rank stepper
  (− value +), point cost hint (small), disabled at rank 0/12; only attributes of chosen professions;
  expertise/primary attribute rules: primary profession attributes all available, secondary profession
  attributes available except its primary attribute? In GW, you can't invest in secondary primary
  attribute (e.g. secondary Monk cannot raise Divine Favor). Implement picker logic in frontend:
  include primary profession's all attributes; secondary profession's non-primary attributes. (Backend
  validation permits any valid attribute id; fine.)
- Skills: 8 slots in a 2×4 or 4×2 grid of elegant cards (slot index 01–08, skill name, elite marker
  diamond/crown, energy/recharge mono hints, attribute short), empty slot dashed "Skill wählen".
  Click opens **Skill-Picker** modal: search, profession filter chips (passend/alle), attribute filter
  for current build, elite toggle, type filter optional; result rows with profession color bar, skill
  name, attribute + type, cost/recharge; click selects & advances to next empty slot; Esc/close.
  Selected skill detail area (or popover): icon (wiki iconUrl with graceful fallback monogram),
  description (use `concise` or `description`), stats.
- Template code bar: monospace code in a copy field, import/paste box with "Übernehmen" (decode via
  shared codec; on invalid show inline error toast), show used points; code updates live.
- Notes textarea + tags input (chips, add on Enter/comma, remove on ×).
- Save behavior: if new, creates and selects; dirty tracking; warn before switching/creating when
  unsaved? Simple confirm dialog optional; do not silently lose changes (keep draft per selection).

### 4.7 Kompass (Eigene Live-API)
- Header actions: status badge + "Erneut suchen" + "Fokus-HUD" toggle button.
- Disconnected state (dominant when API absent): centered feature card with radar/wave illustration,
  title "ReforgedBridge nicht verbunden", explanation (start Guild Wars, inject the bridge or enable
  injection on launch), checklist steps, buttons: "Bridge jetzt injizieren", "Erneut suchen",
  "HUD trotzdem öffnen", external link "GWCA-Dokumentation".
- Connected: 
  - Top strip: character card (big profession-colored avatar badge with initials/monogram, character
    name, level + campaign, account name/email masked? show email as-is from local API), character
    dropdown/switch if multiple characters (list with "Wechseln" buttons).
  - Vitality card: HP bar (red/green gradient) with current/max, Energy bar (blue) current/max, XP
    progress (level + experience; no max known → show numeric XP), position coordinates mono small.
    **Ping tile** shows `n/v` with the label "Nicht verfügbar" and a tooltip ("Kein sicherer Ping-Lesezugriff
    im Hookless- oder GWToolbox-Modus") — `metrics.pingMs` is always `null`; the game-thread Hz stays `—`.
  - Map/Instance card: region (human-readable from API string), map ID mono chip, district, language,
    difficulty badge, type badge, foes progress bar `killed / toKill`, campaign/continent.
  - Currencies: 4 tiles (Luxon, Kurzick, Imperial, Balthazar) with current/max bars + total; use
    distinct subtle colors; compact.
  - Title card: title name or "Titel #id", tier `tierNumber / maxTierNumber`, progress bar
    (pointsForCurrentRank → pointsForNextRank), points text; percent badge if `isPercentage`.
  - Party card: hero rows (hero id, behavior badge, profession colors + skill count / skills preview).
  - Quest log card: current quest id, list of quests (questId / mapFrom) as chips/list; graceful
    "Keine Daten" placeholders when null.
  - Health card: overall status badge + component entries (status dot, name, description).
  - Inventory card: total items/bags + per-bag rows. Items without a readable name are **kept** and
    shown as „(Name nicht lesbar)“ with the model id / `#id` as secondary line.
  - Nearby entities: entities without a readable name use the same „(Name nicht lesbar)“ placeholder.
  - Usage of live updates: subtle flash/pulse when values change not required; smooth bar widths.
- Layout: 12-col masonry-ish grid (3 cols ≥1500, 2 cols ≥1200, 1 col narrow); cards should not feel
  empty when some fields are null.
- HUD route `#hud`: transparent body; compact 400×? card with 20px radius, dark translucent gradient
  (rgba(10,13,19,.86) + blur? transparency background), border accent-soft, drag region across card
  (buttons no-drag): row1 character name + profession chip + close button (×, calls `hud:setOpen`
  false); row2 HP & Energy mini bars with numbers; row3 map/region text + session timer (game status)
  + API dot; optional bottom ticker showing latest trade alert/message or active event. If API
  disconnected: compact message "Live-API offline" + retry icon + close. Body transparent in
  production HUD window; in normal browser route still fine. Font sizes ≥12px. Keep height auto
  around 170–200px and width 400–420.

### 4.8 Wissen (Wiki)
- Large search field centered top (icon, placeholder "Guild Wars Wiki durchsuchen…", Enter to search,
  loading spinner), quick-link cards row/grid (Wiki Startseite, PvX Builds, GWToolbox Doku, GWCA
  Docs, Reforged News) with icon + short description + external arrow (open via app:openExternal),
  search results list (title accent, snippet with `<mark>`? plain), open external. Initial state shows
  curated links + tips; error state friendly with retry.

### 4.9 Einstellungen
- Layout: sub-navigation pills/anchors left (or top tabs within view, sticky) + content cards per
  section; keep consistent `SettingsSection` card pattern. Sections:
  1. **Darstellung**: theme mode segmented (Dunkel/Hell/System), accent swatches grid (5 cards with
     preview ring + profession-themed names: Dervish, Mesmer, Assassin, Ritualist, Elementalist),
     density segmented, language segmented (Deutsch/English) — changes apply immediately via config:update.
  2. **Benachrichtigungen**: desktop toggle, sound toggle, quiet hours toggle + from/to time inputs
     (type="time"), Discord card: enable toggle, webhook status ("Webhook gesetzt"/"Nicht gesetzt"),
     input to set/replace (password-like, local state only) + save/remove, hint; "Testbenachrichtigung"
     button → notifications:test (+ play chime if sound on).
  3. **Autostart**: toggle synced with autostart:get/set, hint.
  4. **Eigene API**: mode segmented (ReforgedBridge / Aus), bridge enabled toggle, inject-on-launch
     toggle, poll interval select (1s/2s/3s/5s), entity range / max entities, live status grid with
     capabilities and actions, HUD toggle, link to Kompass.
  5. **Updates**: current version, auto-check toggle, GitHub repo input (owner/name), custom manifest
     URL input, "Jetzt prüfen" + status/notes/progress/install actions, hint about unsigned builds and
     the version-reset caveat (one manual install of 1.0.0 is needed on existing 1.x installs).
  6. **System**: auto-minimize on game start toggle, "System prüfen" button with grouped results
     (app, system, gpu, storage, game, mods, bridge, gwtoolbox, trade; status icons ok/warn/error/info),
     "Diagnose-Paket exportieren" button (ZIP with redacted config/state, logs, system check).
  7. **Daten & Sicherung**: buttons Backup exportieren / importieren, Ordner öffnen (Daten, Logs,
     Backups), Log-Viewer card (last 200 lines mono, scrollable, refresh button), Diagnose card (check
     list with status icons + IDs, detail, refresh/run).
  8. **Über**: logo, version, Electron/Chromium/Node versions, license MIT, credits ("GWCA /
     GWToolbox++ (gwdevhub) – MIT", "Guild Wars Wiki"), disclaimer ("Fan-Projekt, nicht mit
     ArenaNet/NCSoft verbunden."), external links.

Additional component states:
- **Placeholders for missing data:** unnamed inventory items/entities render „(Name nicht lesbar)“
  with the id as secondary text; unavailable ping renders `n/v` + "Nicht verfügbar" tooltip.
- **Price alerts (Handel)**: alarm icon/form on quote rows (direction above/below, threshold, actions
  desktop/sound/discord), alert list with toggle/delete, item autocomplete in the editor. A hit always
  shows the in-app toast „Preisalarm: {name}“ / „{price} g · {condition}“ and a hits card entry; sound
  only when the alert and notification sound are enabled.
- **GWToolbox plugins (Mods)**: card listing plugins with toggle, World Completion preset controls
  (quality segmented, restarts/passes steppers), blocked-state hint while GW/GWToolbox runs.
- **Game-folder banner (Mods/Spiel/Übersicht)**: warning callout "Spielordner geändert – Loadout erneut
  anwenden" with one-click action.

## 5. Component inventory (build as reusable renderer components)
`AppShell` (Sidebar, Topbar, StatusFooter, Content), `Logo`, `Button` (variants primary/secondary/ghost/
danger/outline, sizes sm/md/lg, loading state), `IconButton`, `Card` (interactive option, padding
variants), `SectionHeader`, `Badge`/`Pill` (tones), `Swatch`, `Toggle` (accessible switch), `Segmented`
(tabs/filters), `Input`, `Textarea`, `Select` (custom or styled native — consistent theming), `Stepper`,
`ProgressBar`, `Ring`/`BudgetRing`, `Tooltip` (CSS or lightweight), `Modal` (focus trap), `ConfirmDialog`,
`Drawer`?, `Toast`/`ToastViewport`, `Popover` (notifications), `CommandPalette`, `EmptyState`, `Skeleton`,
`StatTile`, `MiniBarChart`, `Sparkline`, `Kbd`, `CodeBlock`/`CopyField`, `TimeAgo` util, `ProfessionChip`,
`SkillIcon` (lazy img with fallback), `EventMotif`, `HudApp`. Keep dependencies minimal; no component
library. CSS: one `styles/tokens.css`, `styles/base.css`, `styles/components.css`, view-level CSS files
or CSS Modules — consistent naming, no inline color literals outside tokens (profession colours may be
mapped in TS constants/CSS vars).

## 6. i18n, formatting, accessibility
- `src/renderer/src/i18n/{de,en}.ts` complete, typed keys; `useT()` returns `t(key, vars?)`. No hardcoded
  user-visible strings in JSX. Fallback missing key → key text in dev console warning.
- Intl formatting helpers: `formatDate`, `formatDateTime`, `formatDuration(seconds)` ("1 Std. 24 Min.",
  "12 Min.", "< 1 Min."), `formatBytes`, `formatRelativeTime` ("vor 3 Min.", "gerade eben" — update via
  lightweight 30s tick hook), `formatNumber`. Locale de-DE / en-US based on config.locale.
- Accessibility: semantic landmarks (`nav`, `main`, `header`), buttons are `<button>`, labeled inputs
  (visible label or aria-label), `aria-pressed` for toggles/tabs where appropriate, focus-visible ring
  `0 0 0 3px var(--accent-glow)` + accent border, Esc closes overlays, focus trap/restore in modal,
  keyboard support for palette and skill picker; sufficient contrast in both themes for all text; never
  rely on colour only; icons decorative `aria-hidden`.
- Text overflow: truncate long paths/messages with ellipsis + `title`; flex min-width:0 guards; wrap
  user content messages (no horizontal page scroll at 1120px).
- Reduced motion & `prefers-contrast: more` optional.

## 7. Anti-patterns (do not ship)
- No emoji as UI icons; use lucide-react + custom SVG motifs.
- No default blue/purple gradients, no Bootstrap/MUI/Fluent look, no stock dark-blue dashboard, no
  rounded-everything at 30px, no excessive shadows/glow, no neon cyberpunk.
- No placeholder lorem ipsum, no dead buttons, no fake stats. If data unavailable, show real empty
  states. Never show mocked numbers in the real Electron app (demo bridge is browser-preview only and
  clearly labelled by environment, not shipped in the Electron path).
- No horizontal scrollbars at 1120×720 minimum window; test 1440×900, 1280×800, 1120×720.
- No mixed German/English strings; check both languages.
