# ASSETS — Track Racer Asset Manifest

> **Asset Hygiene Rule:** Raw downloaded packs live in `asset-sources/` (gitignored, never referenced by code). Only individual files copied into `public/assets/` may be used, referenced via relative paths (`./assets/...`). Keep total bundle **under 15 MB**.

## A. Active & Planned Asset Copy Table (`public/assets/`)
| Asset | Source pack (`asset-sources/`) | Copied to (`public/assets/`) | Phase needed | Status |
|---|---|---|---|---|
| Play icon | `asset-sources/ui/play.svg` | `public/assets/ui/play.svg` | Phase 1 (Menu) | ☑ Copied |
| Sound On icon | `asset-sources/ui/volume-2.svg` | `public/assets/ui/volume-2.svg` | Phase 1 (Menu) | ☑ Copied |
| Settings, Sound Off, Help, Camera icons | *(not in `asset-sources/ui/`)* | Inline SVGs in `index.html` | Phase 1 / 2 | ☑ Inline |
| Procedural road / grass / start-line textures | Procedural `<canvas>` | *(runtime)* | Phase 2 | ☐ |
| Placeholder player car primitive | Three.js primitives | *(runtime)* | Phase 2 | ☐ |
| Placeholder bot car primitives | Three.js primitives | *(runtime)* | Phase 3 | ☐ |
| Player & bot `.glb` cars | `kenney_racing-kit` (`raceCar*.glb`, 1,430 tris) or decimated `kenney_car-kit` | `public/assets/models/` | Phase 4 | ☐ |
| Start/Finish arch & track scenery | `kenney_racing-kit` (`overhead.glb`, `treeLarge.glb`, `grandStand*.glb`, `barrier*.glb`) | `public/assets/models/` | Phase 4 | ☐ |
| Audio (procedural + optional trimmed `.mp3`) | Web Audio API / `asset-sources/audio/` | `public/assets/audio/` | Phase 4 | ☐ |
| App icon & splash | Custom export | `resources/` (Capacitor) | Phase 5 | ☐ |

## B. Pack Licenses (Non-CC0 / Credits Check)
| Pack | License | Non-CC0 / Action Required |
|---|---|---|
| `models/kenney_car-kit` (Kenney 3.1) | **CC0 1.0** (`License.txt`) | None |
| `models/kenney_racing-kit` (Kenney 2.0) | **CC0 1.0** (`License.txt`) | None |
| `models-alt/Realistic Car Pack - Nov 2018` (Quaternius) | **CC0 1.0** (`License.txt`) | None |
| `models-alt/Zombie Apocalypse Kit - March 2024` (Quaternius) | **CC0 1.0** (`License.txt`) | None |
| `textures/Grass001_1K-JPG`, `Road007_1K-JPG` (ambientCG) | **CC0 1.0** *(no license file bundled)* | None |
| `ui/*.svg` (Lucide Icons) | **ISC License** *(not CC0)* | Keep ISC attribution/notice if redistributed |
| `audio/**/*.mp3` (Pixabay / Freesound) | **Unverified / non-CC0** *(no license file bundled)* | Verify individual Freesound/Pixabay licenses before Phase 4; add in-game credit if any track is CC-BY |

## C. Candidate Asset Inventory (`asset-sources/`)
*GLB/glTF triangle counts were measured directly from each file's glTF 2.0 JSON chunk via Node.js. Flags: **`[>1500 TRIS]`** (exceeds 1,500-tri model budget) and **`[>1MB]`** (exceeds 1 MB file-size budget).*

### 1. Recommended 3D Models — `kenney_racing-kit` (112 `.glb` files; ALL under 1,500 tris and under 1 MB)
| File (`asset-sources/models/kenney_racing-kit/Models/GLTF format/...`) | Size | Format | Triangles | Notes |
|---|---|---|---|---|
| `raceCarGreen.glb` / `raceCarOrange.glb` / `raceCarRed.glb` / `raceCarWhite.glb` | 103.4–103.6 KB | `.glb` | 1,430 tris | Under budget; recolor `raceCarWhite.glb` blue+white for player car |
| `overhead.glb` / `overheadRound.glb` / `overheadRoundColored.glb` | 7.9–9.0 KB | `.glb` | 100–132 tris | Start/Finish arch gate candidates |
| `overheadLights.glb` | 25.5 KB | `.glb` | 432 tris | Start/Finish arch with countdown lights |
| `treeLarge.glb` / `treeSmall.glb` | 6.8 KB | `.glb` | 72 tris | `InstancedMesh` pine trees |
| `grandStand.glb` / `grandStandCovered.glb` / `grandStandAwning.glb` | 12.2–20.1 KB | `.glb` | 128–280 tris | Trackside grandstands |
| `grandStandRound.glb` / `grandStandCoveredRound.glb` | 69.4–89.8 KB | `.glb` | 1,022–1,302 tris | Under 1,500 tris, heavier than straight stands |
| `barrierRed.glb` / `barrierWhite.glb` / `barrierWall.glb` | 3.2–5.7 KB | `.glb` | 28–76 tris | Trackside barriers |
| `flagCheckers.glb` / `flagCheckersSmall.glb` | 10.4–14.8 KB | `.glb` | 132–184 tris | Start/Finish flags |
| `pylon.glb` / `billboard.glb` / `tent.glb` | 6.8–14.2 KB | `.glb` | 86–136 tris | Track props |

### 2. Alternate 3D Cars — `kenney_car-kit` (50 `.glb` files; 25 vehicles flagged `[>1500 TRIS]`)
| File (`asset-sources/models/kenney_car-kit/Models/GLB format/...`) | Size | Format | Triangles | Flags |
|---|---|---|---|---|
| `race.glb` | 163.4 KB | `.glb` | 1,952 tris | **`[>1500 TRIS]`** |
| `race-future.glb` | 169.1 KB | `.glb` | 2,068 tris | **`[>1500 TRIS]`** |
| `sedan-sports.glb` | 173.5 KB | `.glb` | 2,088 tris | **`[>1500 TRIS]`** |
| `hatchback-sports.glb` | 193.2 KB | `.glb` | 2,088 tris | **`[>1500 TRIS]`** |
| `sedan.glb` / `suv-luxury.glb` / `police.glb` / `suv.glb` | 168.2–202.7 KB | `.glb` | 2,032–2,474 tris | **`[>1500 TRIS]`** |
| `kart-oobi.glb` .. `kart-oozi.glb` (5 variants) | 225.6–245.6 KB | `.glb` | 2,706–2,884 tris | **`[>1500 TRIS]`** |
| Other utility trucks (`delivery*`, `ambulance`, `firetruck`, `garbage-truck`) | 209.4–261.9 KB | `.glb` | 2,476–3,124 tris | **`[>1500 TRIS]`** |
| Props (`cone.glb`, `cone-flat.glb`, `box.glb`, `debris-tire.glb`) | 13.8–25.9 KB | `.glb` | 124–288 tris | OK |

### 3. Alternate Packs — `models-alt/`
- `Realistic Car Pack - Nov 2018`: contains `.fbx`, `.obj`, `.blend` only (no `.glb`/`.gltf` ready for direct Three.js `GLTFLoader`; would require conversion).
- `Zombie Apocalypse Kit - March 2024`: `.gltf` vehicles (`Vehicle_Sports.gltf` = 5,804 tris, `Vehicle_Pickup.gltf` = 6,432 tris, `Vehicle_Truck.gltf` = 7,476 tris, armored variants up to 16,134 tris) and `Wheels_Stack.gltf` (1,824 tris) — **all flagged `[>1500 TRIS]`**, and characters exceed **`[>1MB]`** (1.3–2.9 MB). Not recommended for mobile MVP.

### 4. Textures — `asset-sources/textures/`
| File | Size | Format | Flags |
|---|---|---|---|
| `asset-sources/textures/Grass001_1K-JPG/Grass001_1K-JPG_Color.jpg` | 1,722.9 KB (1.68 MB) | `.jpg` | **`[>1MB]`** (downscale to 512×512 if used) |
| `asset-sources/textures/Grass001_1K-JPG/Grass001_1K-JPG_NormalGL.jpg` | 2,283.4 KB (2.23 MB) | `.jpg` | **`[>1MB]`** (avoid normal maps on mobile ground) |
| `asset-sources/textures/Grass001_1K-JPG/Grass001_1K-JPG_NormalDX.jpg` | 2,282.7 KB (2.23 MB) | `.jpg` | **`[>1MB]`** |
| `asset-sources/textures/Grass001_1K-JPG/Grass001_1K-JPG_Roughness.jpg` | 804.3 KB | `.jpg` | OK |
| `asset-sources/textures/Road007_1K-JPG/Road007_1K-JPG_Color.jpg` | 782.7 KB | `.jpg` | OK (downscale to 512×512 if used) |
| `asset-sources/textures/Road007_1K-JPG/Road007_1K-JPG_NormalGL.jpg` | 1,580.0 KB (1.54 MB) | `.jpg` | **`[>1MB]`** |
| `asset-sources/textures/Road007_1K-JPG/Road007_1K-JPG_NormalDX.jpg` | 1,581.0 KB (1.54 MB) | `.jpg` | **`[>1MB]`** |
| `asset-sources/textures/Road007_1K-JPG/Road007_1K-JPG_Roughness.jpg` | 626.1 KB | `.jpg` | OK |

### 5. UI Icons — `asset-sources/ui/`
| File | Size | Format | Copied? |
|---|---|---|---|
| `asset-sources/ui/play.svg` | 0.3 KB | `.svg` | Yes → `public/assets/ui/play.svg` |
| `asset-sources/ui/volume-2.svg` | 0.5 KB | `.svg` | Yes → `public/assets/ui/volume-2.svg` |
| `asset-sources/ui/circle-chevrons-left.svg` | 0.3 KB | `.svg` | Phase 2 |
| `asset-sources/ui/circle-chevrons-right.svg` | 0.3 KB | `.svg` | Phase 2 |
| `asset-sources/ui/rotate-ccw.svg` | 0.3 KB | `.svg` | Phase 3 |
| `asset-sources/ui/trash-2.svg` | 0.4 KB | `.svg` | Inline in Phase 1 |

### 6. Audio — `asset-sources/audio/` (All 8 files are `.mp3`; zero `.ogg` or `.wav`)
| File | Size | Format | Flags |
|---|---|---|---|
| `asset-sources/audio/car engine sound/freesound_community-engine-47745.mp3` | 47.3 KB | `.mp3` | OK |
| `asset-sources/audio/car engine sound/freesound_community-enginesound2-81005.mp3` | 45.8 KB | `.mp3` | OK |
| `asset-sources/audio/car engine sound/freesound_community-enginefoley2-81006.mp3` | 118.5 KB | `.mp3` | OK |
| `asset-sources/audio/car engine sound/freesoundfx-engine-revving-long-388814.mp3` | 1,407.8 KB (1.37 MB) | `.mp3` | **`[>1MB]`** |
| `asset-sources/audio/game lobby sound/abydos_music-sport-epic-race-loop-292071.mp3` | 493.1 KB | `.mp3` | OK |
| `asset-sources/audio/game lobby sound/alex-morgan-car-car-music-545487.mp3` | 585.0 KB | `.mp3` | OK |
| `asset-sources/audio/in game racing music/psychronic-winning-the-race-21326.mp3` | 4,344.5 KB (4.24 MB) | `.mp3` | **`[>1MB]`** |
| `asset-sources/audio/in game racing music/studiokolomna-extreme-racing-636589.mp3` | 4,226.9 KB (4.13 MB) | `.mp3` | **`[>1MB]`** |

#### Verified Audio Format Plan (Safari + Android WebView)
- **Verification (Can I use / WebKit):** **`.mp3`** is universally supported across Chrome, Android Capacitor WebView, and all desktop/iOS Safari versions (both `<audio>` and `AudioContext.decodeAudioData()`). **`.ogg` (Vorbis/Opus)** only gained native Ogg container support in Safari 18.4 / iOS 18.4+ and fails completely on older Safari/iOS devices.
- **Format Plan:** Standardize on **procedural Web Audio API synthesis** for lightweight SFX (beeps, chimes, engine hum) and **`.mp3` only** for any authored sound clips added in Phase 4 (trim/re-encode to mono 64–96 kbps so every file stays well under 1 MB). Do **not** ship `.ogg`-only assets.
