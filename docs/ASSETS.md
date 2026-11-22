# ASSETS — Complete Asset Manifest

> **Fast-ship strategy:** for Phases 1–3, generate textures procedurally via HTML5 `<canvas>` and build bots from simple low-poly Three.js primitives (0 external files). Swap in `.glb` models and custom sprites in Phase 4.

## A. 3D Models (`.glb`, low-poly, under 1,500 tris each)
| Asset | Purpose | Specs | Free source |
|---|---|---|---|
| `bot_car.glb` | AI opponents (3–5 instances, recolored via material) | Low-poly arcade racer, single material/texture, facing `-Z` | Kenney *Car Kit* / Quaternius (CC0) |
| `cockpit_hood.glb` *(optional)* | Visible hood/dashboard at bottom of first-person view | Minimal low-poly hood + steering wheel | Kenney *Car Kit* or primitive boxes |
| `start_arch.glb` | Start/finish overhead banner gate | Simple 2-pillar arch spanning road width | Built in Three.js or Kenney *Racing Kit* |
| `scenery_pack.glb` *(Phase 4)* | Trees, cones, billboards along track edges | `InstancedMesh` compatible, under 300 tris each | Kenney *Racing Kit* (CC0) |

## B. Textures (seamless PNG or procedural canvas, power-of-2)
| Asset | Resolution | Purpose |
|---|---|---|
| `road_asphalt.png` | 512×512 | Seamless dark asphalt, dashed center line, red/white curbs (can be drawn via 2D canvas on boot) |
| `ground_grid.png` | 512×512 | Subtle grass or stylized grid so speed is visually readable |
| `start_line.png` | 256×256 | Black-and-white checkered strip at `t = 0` |
| `boost_pad.png` *(Phase 4)* | 256×256 | Glowing neon chevron strip on the road |

## C. 2D UI Sprites & Icons (SVG or crisp PNG)
| Asset | Size | Purpose |
|---|---|---|
| `app_icon.png` | 1024×1024 | Android launcher icon (Capacitor asset generator resizes) |
| `splash.png` | 2732×2732 | Android launch splash screen |
| `ui_steering_left.svg` / `ui_steering_right.svg` | Vector | Translucent touch-zone indicators on mobile |
| `ui_clear.svg`, `ui_play.svg`, `ui_restart.svg` | Vector | Buttons for Draw Pad and Finish screen |

## D. Audio
See [AUDIO.md](AUDIO.md) for the full list and implementation plan.

## E. Asset Status Tracker
| Asset | Phase needed | Status |
|---|---|---|
| Procedural road / ground / start-line textures | 2 | ☐ |
| Placeholder bot primitives | 3 | ☐ |
| `bot_car.glb` | 4 | ☐ |
| `start_arch.glb` | 4 | ☐ |
| Audio set | 4 | ☐ |
| Boost pad, scenery pack | 4 | ☐ |
| App icon, splash | 5 | ☐ |

## F. Actual Asset Inventory

> Note: Phases 1–3 use procedural graphics and do not load any files below. `.zip` archives remain unextracted until Phase 4.

| Folder | Files | Source / License |
|---|---|---|
| `public/assets/models/` | `public/assets/models/kenney_car-kit.zip`<br>`public/assets/models/kenney_racing-kit.zip` | Kenney Car Kit (3.1) & Racing Kit (2.0) — **CC0 1.0** (`License.txt` inside each zip) |
| `public/assets/models-alt/` | `public/assets/models-alt/Realistic Car Pack - Nov 2018-20261121T122323Z-1-001.zip`<br>`public/assets/models-alt/Zombie Apocalypse Kit - March 2024-20261121T122244Z-1-001.zip` | Quaternius — **CC0 1.0** (`License.txt` inside each zip) |
| `public/assets/textures/` | `public/assets/textures/Grass001_1K-JPG.zip`<br>`public/assets/textures/Road007_1K-JPG.zip` | ambientCG PBR packs — **CC0 1.0** (no license file bundled in zip) |
| `public/assets/audio/` | `public/assets/audio/car engine sound/freesoundfx-engine-revving-long-388814.mp3`<br>`public/assets/audio/car engine sound/freesound_community-engine-47745.mp3`<br>`public/assets/audio/car engine sound/freesound_community-enginefoley2-81006.mp3`<br>`public/assets/audio/car engine sound/freesound_community-enginesound2-81005.mp3`<br>`public/assets/audio/game lobby sound/abydos_music-sport-epic-race-loop-292071.mp3`<br>`public/assets/audio/game lobby sound/alex-morgan-car-car-music-545487.mp3`<br>`public/assets/audio/in game racing music/psychronic-winning-the-race-21326.mp3`<br>`public/assets/audio/in game racing music/studiokolomna-extreme-racing-636589.mp3` | Pixabay / Freesound downloads — no license file bundled (verify Pixabay Content License before release) |
| `public/assets/ui/` | `public/assets/ui/circle-chevrons-left.svg`<br>`public/assets/ui/circle-chevrons-right.svg`<br>`public/assets/ui/play.svg`<br>`public/assets/ui/rotate-ccw.svg`<br>`public/assets/ui/trash-2.svg`<br>`public/assets/ui/volume-2.svg` | Lucide Icons (`lucide-*` SVG class) — **ISC License** (no license file bundled) |
