# ASSETS — DrawRace (Track Racer) Active Asset Manifest

> **Asset Hygiene Rule:** Raw downloaded packs live in `asset-sources/` (gitignored, never referenced by code). Only audited production files inside `public/assets/` may be referenced via relative paths (`./assets/...`). Keep total production `dist/` bundle well under **15 MB** for Intel HD 4400 and Android WebView.

---

## 1. Active Vehicle Assets (`public/assets/models/cars/`)

All 11 active vehicles are normalized at load time in `src/vehicleLoader.js` (facing `-Z`, centered in XZ, `minY = 0`, static body meshes merged by material role, 4 independent wheel pivots). All vehicles share just **2** cached palette textures with **0** duplicate GPU uploads.

| Stable ID | Display Name | Active File | Pack | Size | Triangles | Shared Texture |
|---|---|---|---|---:|---:|---|
| `sedan-sports` | Strada Coupe | `muscle-coupe.glb` | `glbzip` | 161.4 KB | 2,574 | `Textures/glbzip-color.png` |
| `hatchback-sports` | Pocket Turbo | `mobil.glb` | `cosmo` | 166.3 KB | 2,440 | `Textures/cosmo-palette.png` |
| `rally` | Apex Rally | `rally.glb` | `cosmo` | 150.2 KB | 2,197 | `Textures/cosmo-palette.png` |
| `kamaro` | Viper Muscle | `kamaro.glb` | `cosmo` | 206.8 KB | 2,444 | `Textures/cosmo-palette.png` |
| `suv-luxury` | Titan Cruiser | `armor.glb` | `cosmo` | 159.2 KB | 2,450 | `Textures/cosmo-palette.png` |
| `race` | Apex GT | `sport-gt.glb` | `glbzip` | 188.2 KB | 3,050 | `Textures/glbzip-color.png` |
| `italia` | Corsa GT | `italia.glb` | `cosmo` | 148.0 KB | 2,258 | `Textures/cosmo-palette.png` |
| `race-future` | Pursuit Interceptor | `police.glb` | `cosmo` | 183.4 KB | 2,382 | `Textures/cosmo-palette.png` |
| `lamb` | Diablo V10 | `lamb.glb` | `cosmo` | 167.4 KB | 1,924 | `Textures/cosmo-palette.png` |
| `ghini` | Veloce S | `ghini.glb` | `cosmo` | 151.2 KB | 2,226 | `Textures/cosmo-palette.png` |
| `fenyr` | Hyper Fenyr | `fenyr.glb` | `cosmo` | 193.7 KB | 2,188 | `Textures/cosmo-palette.png` |

### Shared Vehicle Palette Textures (`public/assets/models/cars/Textures/`)
| File | Size | Dimensions | Used By |
|---|---:|---|---|
| `cosmo-palette.png` | 34.1 KB | Shared palette | 9 Cosmo vehicles (`mobil`, `rally`, `kamaro`, `armor`, `italia`, `police`, `lamb`, `ghini`, `fenyr`) |
| `glbzip-color.png` | 5.1 KB | `512×512` | 2 Glb.zip vehicles (`muscle-coupe`, `sport-gt`) |

**Shared material architecture:** Role-based shared `MeshPhongMaterial` (`paint`, `glass`, `rim`) + `MeshLambertMaterial` (`light` with shared `emissiveMap`, `matte` tires/trim). Zero PBR `MeshStandardMaterial`, zero shadow maps, zero real-time reflection probes.

---

## 2. Environment & Scenery Assets

### Scenery GLBs (`public/assets/models/`, rendered via `<= 11` static `InstancedMesh` draw calls)
| File | Size | Role |
|---|---:|---|
| `barrierWall.glb` | 5.7 KB | Trackside barriers & roadblock chicanes |
| `flagCheckers.glb` | 14.8 KB | Start/finish & trackside checkered flags |
| `grandStand.glb` | 12.2 KB | Trackside grandstands |
| `lightPostModern.glb` | 16.2 KB | Trackside floodlight posts (with night lantern pools) |
| `pylon.glb` | 7.9 KB | Knockable safety cones / pylons |
| `tent.glb` | 6.8 KB | Paddock tents |
| `treeLarge.glb` | 6.8 KB | Trackside trees |

### Active Surface Textures (`public/assets/textures/`)
| File | Size | Resolution | Usage |
|---|---:|---|---|
| `grass-meadow.jpg` | 58.0 KB | `512×512` | Tiled terrain base tinted per biome (`Alpine Pass`, `Canyon Desert`, `Emerald Forest`, `Coastal Circuit`) |
| `road-asphalt.jpg` | 31.7 KB | `512×512` | Tiled asphalt road surface |

### Active UI Icons (`public/assets/ui/`)
- `play.svg` (`0.3 KB`), `volume-2.svg` (`0.5 KB`) — Lucide Icons (other HUD/menu icons are inline SVGs in `index.html`).

---

## 3. Visual Effects (Procedural — Zero External Sprite Sheets)
- **Tire drift/brake smoke & grass/landing dust:** Procedural `256×256` multi-lobe canvas texture (`_sharedPuffySmokeTex` in `src/raceScene.js`), cached once at module scope, bounded pool of `180` particles.
- **Skidmarks:** Pooled ring buffer (`360` quads, 1 draw call) aligned to per-vehicle `rearWheels`.
- **Collision sparks & boost trails:** Pooled particle/ribbon buffers (`96` sparks, procedural soft radial texture).
- **Night headlights:** Shared `InstancedMesh` lenses/beams + single player `SpotLight` (0 shadows) in `src/vehicleHeadlights.js`.

---

## 4. Audio Assets (`public/assets/audio/`)

| File | Size | Format / Specs | Usage |
|---|---:|---|---|
| `race-music.mp3` | 2,114.3 KB (2.06 MB) | MP3, 128 kbps CBR, 44.1 kHz, Stereo, 135.26s | In-race background music (`<audio loop>`) — optimized from 256 kbps (4.13 MB) in Phase 4.16 |
| `menu-music-loop.mp3` | 493.1 KB | MP3, 256 kbps, 44.1 kHz, Stereo, 15.78s | Main menu / draw loop |
| `countdown-sequence.mp3` | 206.4 KB | MP3 | 3-2-1-GO countdown sequence |
| `engine-idle.wav` | 193.2 KB | Uncompressed WAV | 4-layer Web Audio RPM engine loop (Layer 1) |
| `engine-low.wav` | 193.2 KB | Uncompressed WAV | 4-layer Web Audio RPM engine loop (Layer 2) |
| `engine-mid.wav` | 193.2 KB | Uncompressed WAV | 4-layer Web Audio RPM engine loop (Layer 3) |
| `engine-high.wav` | 193.2 KB | Uncompressed WAV | 4-layer Web Audio RPM engine loop (Layer 4) |
| `tire-skid.mp3` | 78.3 KB | MP3 | Looping tire scrub/drift audio |
| `gear-shift.wav` | 31.8 KB | Uncompressed WAV | Gear shift accent SFX |
| `finish.ogg` | 14.2 KB | OGG | Race finish chime |
| `impact-heavy.ogg`, `impact-medium.ogg`, `impact-light.ogg` | 11.6 / 6.2 / 5.8 KB | OGG | Tiered collision impact SFX |
| `lap.ogg`, `landing.ogg`, `countdown-tick.ogg` | 9.0 / 8.8 / 4.5 KB | OGG | Lap, landing & tick SFX |
| `ui-button.mp3` | 2.3 KB | MP3 | UI click/confirm SFX |

> **Why engine loops remain `.wav`:** `engine-idle/low/mid/high.wav` and `gear-shift.wav` are decoded into Web Audio `AudioBufferSourceNode` loops for 4-layer equal-power RPM crossfading. MP3 encoding adds priming/padding frames that introduce audible loop-seam clicks; uncompressed WAV guarantees sample-accurate gapless looping.

---

## 5. Licensing Summary

| Asset / Pack | License | Notes / Restrictions |
|---|---|---|
| `lowpoly_cars_free` (Cosmo — 9 active cars incl. `police.glb` + `cosmo-palette.png`) | **CC0 1.0 Universal** (`License.txt`) | Confirmed CC0; no attribution required |
| `Glb.zip` (`muscle-coupe.glb` / `N_Muscle Car_10`, `sport-gt.glb` / `Sport Car_39`, `glbzip-color.png`) | **Custom Game-Use License** (creator terms confirmed by project owner) | Permitted in games/apps, trailers, and **compiled/baked commercial releases**. **Not permitted:** reselling/redistributing raw source files (FBX/BLEND/textures) or NFT/blockchain use |
| `kenney_racing-kit` (7 active scenery GLBs) | **CC0 1.0 Universal** (`License.txt`) | Confirmed CC0; no attribution required |
| `Grass001`, `Road007` (ambientCG — downscaled to `512×512`) | **CC0 1.0 Universal** | No attribution required |
| `ui/*.svg` (Lucide Icons) | **ISC License** | Retain ISC notice if redistributed |
| `audio/*` (Pixabay / Freesound sources) | **Unverified individual source licenses** | Verify original Pixabay/Freesound source pages before public commercial release; add credit if any clip requires CC-BY |

---

## 6. Production Build Footprint (Phase 4.16)
- **Active car assets (`dist/assets/models/cars/`):** `1,961.1 KB` (`1.87 MB`, 11 GLBs + 2 shared textures; `0` orphan files).
- **Active surface textures (`dist/assets/textures/`):** `91.8 KB` (2 JPEGs; unused `tire-smoke-sheet.png` and `smoke-atlas.png` removed in Phase 4.16).
- **Active scenery models (`dist/assets/models/`):** `70.4 KB` (7 GLBs).
- **Active audio (`dist/assets/audio/`):** `3,757.5 KB` (`3.58 MB`, after Phase 4.16 stereo 128 kbps `race-music.mp3` optimization).
- **Total production `dist/` build:** ~**`6.8 MB`** (well under the `15 MB` budget).
