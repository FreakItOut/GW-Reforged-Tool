# Third-Party Notices & Credits

GW Reforged Tool is an unofficial fan project. It is not affiliated with, endorsed by, or sponsored by
ArenaNet or NCSoft.

## Own implementation and data

The following are part of this project's own implementation and data, with no third-party attribution:

- **Skill catalog** (`src/shared/data/skills.json`) — skills, professions and attributes.
- **Build-template codec** (`src/shared/domain/buildCodec.ts`) — Guild Wars skill template encoding/decoding.
- **Seasonal event calendar** (`src/shared/domain/events.ts`) — the 14 Guild Wars events, dates and descriptions.
- **Live API integration** (ReforgedBridge REST/WebSocket) and its data shapes.

## Trade data

- Kamadan / Ascalon trade chat feeds and trader quotes: https://gwtoolbox.com / `*.gwtoolbox.com`
  public endpoints (`/m`, WebSocket, `/trader_quotes`), used at runtime; not bundled.
- Trader quote item names (`src/shared/data/trader-items.json`, 230 entries) extracted from the
  public Kamadan trade chat web client's item name table. Used for display only.

## Tools managed (not bundled)

GW Reforged Tool can download or manage the following third-party tools at the user's request. Their
licenses and terms apply:
- **GWToolbox++** — https://github.com/gwdevhub/GWToolboxpp (MIT)
- **gMod** — https://github.com/gwdevhub/gMod (successor of uMod/Texmod)
- **DXVK** — https://github.com/doitsujin/dxvk (zlib/libpng)
- **ReShade** — https://reshade.me (BSD 3-Clause; user-supplied DLL import)
- **DSOAL** — https://github.com/Themaister/dsoal (user-supplied DLL import)

## GWCA (Guild Wars Client API)

- **GWCA** — https://github.com/gwdevhub/GWToolboxpp (GWCA headers/library, MIT; part of the GWToolbox++
  project). The ReforgedBridge DLL links against load-time resolved exports of the bundled 32-bit
  `native/vendor/refbridge_gwca.dll` (GWCA C ABI, 551 C exports, SHA-256
  `791FE6A66430161B8E24B0038F0BBA74CDC421885467F35E16D4B915CA5F967C`, MIT). It ships under the unique
  filename/module name `refbridge_gwca.dll` so GWToolbox's own `gwca.dll` (it unloads foreign modules named
  `gwca.dll`) stays untouched. No GWCA source is shipped.

## Open-source libraries

- Electron (MIT), electron-vite (MIT), Vite (MIT), React (MIT), Zustand (MIT), lucide-react (ISC),
  Inter & JetBrains Mono fonts via Fontsource (SIL OFL 1.1), tar (ISC), electron-builder (MIT),
  Vitest (MIT), Testing Library (MIT), Playwright (Apache-2.0), TypeScript (Apache-2.0).
- Full license texts are available in the respective npm packages under `node_modules`.

## Guild Wars

Guild Wars, Guild Wars Reforged, and all associated names and marks are trademarks of ArenaNet, LLC
or NCSoft Corporation. This project is a fan-made utility and ships no game assets.
