# GTA VI Interactive Map — 100% Offline Edition (Angular 22 + MapLibre GL + PMTiles + Three.js + .NET 10 Tray)

A complete, **100% offline** Angular 22 + Tailwind CSS v4 + MapLibre GL JS replica of [jeanropke.github.io/GTAVIMap](https://jeanropke.github.io/GTAVIMap/) with local PMTiles v3, Three.js 3D terrain/buildings, PS5 `SARC0000–SARC0014` save file parser, multi-profile tracking, and a standalone `.NET 10` Windows System Tray host with automatic saving & backups.

## Features

- **100% Offline Map Engine**:
  - **Day & Night PMTiles v3** (`src/assets/tiles/day_v3.pmtiles`, `night_v3.pmtiles`) served locally.
  - **3D Map Mode** (`Three.js` + `MeshoptDecoder`) rendering `src/assets/tiles/native-3d-v3/geometry.glb` with Day & Night palettes (`day.json`, `night.json`).
  - **District & Island Labels** (`src/assets/data/gtavi/regions.json`) and **Overlapping Marker Separation (Spiderfy)**.
- **Complete GTA VI Datasets & Wildlife**:
  - All 52+ datasets from `src/assets/data/datasets.json` (Locations, Robberies, Collections, Activities, Easter Eggs, 33 Vehicle subcategories).
  - All 240+ wildlife species heatmaps & spawn points under `src/assets/data/gtavi/wildlife/`.
  - All 116 blip icons (`src/assets/images/icons/`), 13 languages (`src/assets/locales/`), and authentic GTA VI fonts (`src/assets/fonts/`).
- **PS5 Save File Import (`SARC0000–SARC0014`)**:
  - Client-side binary `SARC` parser (`SaveParserService`) with drag-and-drop preview diff (`To mark`, `To unmark`, `Progress by category`) and one-click sync.
- **Multi-Profile Tracking, Custom Pins & Tools**:
  - Unlimited collected markers & checklist sub-items, custom user markers (`Add marker here` right-click menu, 116 icons, color & scale picker, drag-to-move), filter presets (`Alt + 1..9`), Quick Jump (`Ctrl + K`), Interactive Checklist, Distance Measurement, Radius Rings, and Game World Coordinate HUD.
  - Import/Export compatible with both `gtavi-map` bundles and upstream `gta-vi-map-backup-*.json`.
- **Windows System Tray Host (`gtaviMap.Tray.exe`)**:
  - Serves the embedded Angular build on `http://localhost:52021` (and LAN/Tailscale).
  - Auto-saves progress to `Documents\gtavi-map\gtavi-map-tracking.json` with timestamped backups in `Documents\gtavi-map\backup\`.

## Running Locally

```bash
npm install
npm start
```

Open `http://localhost:4200/`.

## Building Production & Tray Executable

```bash
npm run build
dotnet publish gtaviMap.Tray/gtaviMap.Tray.csproj -c Release -r win-x64 -o gtaviMap.Tray/publish
```
