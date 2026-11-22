# Changelog

All notable changes to Track Racer are documented here.
Format based on [Keep a Changelog](https://keepachangelog.com/); versioning follows [SemVer](https://semver.org/).

## [Unreleased]
### Added
- Project documentation set: README, AGENTS, PRD, GDD, TDD, GAME_FLOW, RULES, PHASES, REQUIREMENTS, ASSETS, ART_BIBLE, AUDIO.
- **Phase 0 (Workspace Setup):** Reorganized workspace root with `docs/`, `public/assets/` (kebab-case subfolders), asset inventory in `docs/ASSETS.md`, Vite 8.x + Three.js (`^0.187.0`) scaffold, `vite.config.js` (`base: './'`), `.gitignore`, `src/` module stubs, and Git initialization.
- **Phase 1 (2D Draw Pad):** Fullscreen `100vw/100vh` blueprint-grid `<canvas>` with `touch-action: none` and safe-area padding (`index.html`, `style.css`); pointer-event drawing (`src/drawPad.js`) with `18px` point filtering, DPR capped at `1.5`, smooth glowing neon stroke, auto-close on `pointerup`, closed-loop validation (`>= 12` filtered points), `[Clear]` and `[Race!]` controls, and `DRAW`-state placeholder logging of normalized 300×300 XZ points (`src/main.js`).

### Changed
- **Renamed project to Track Racer** (`track-racer`, tagline *"Draw • Race • Win!"*, `trackracer:` localStorage prefix, Capacitor ID `com.yourname.trackracer`).
- **Design pivot to UI mockups:** Updated all planning docs for `MENU → DRAW → COUNTDOWN → RACE → FINISH`, third-person chase camera default with first-person hood toggle (`src/cameraRig.js`), visible player car, bottom-left steering arrow indicators, vertical `3-2-1-GO!` countdown, Finish screen trophy/ribbon variants + top-3 2D confetti, bright cartoon low-poly daytime art direction (`docs/ART_BIBLE.md`), and removed `cockpit_hood.glb` from `docs/ASSETS.md`.
- **Verified Capacitor 8 requirements (`docs/REQUIREMENTS.md`):** Updated to Node.js 22+ LTS, JDK 21, Android Studio Otter (2025.2.1)+, AGP 8.13.0, Gradle 8.14.3, `minSdk 24`, `compileSdk`/`targetSdk 36`.
- **Phase 1 restyle:** Restyled draw pad to match mockup (`#082858` navy blueprint grid, checkered corner decorations, electric-blue neon stroke, dark slate-gray Clear button with trash icon, glossy blue Race! button with crossed checkered-flag icon).
- **Asset pipeline (`asset-sources/` & `public/assets/`):** Moved all raw asset zips and packs out of `public/` into gitignored `asset-sources/` (with `asset-sources/README.md`), unzipped packs, measured GLB triangle counts and file sizes in `docs/ASSETS.md`, verified Safari MP3 vs Ogg support, and copied only Phase 1 menu SVG icons (`play.svg`, `volume-2.svg`) into `public/assets/ui/`.
- **Main Menu (`src/menu.js`, pulled forward into Phase 1):** Added `MENU` state (`MENU → DRAW`) matching `menu-track-racer.png` with inline SVG/CSS logo, `#menu-backdrop` daytime scenery placeholder, yellow **Play** CTA, blue **Settings** (`trackracer:sound` persistence) and **Help** modals, bottom-left tagline pill, and **← Menu** return from Draw Pad.
- **Phase 2 (3D Track Builder & Driving):**
  - Added [`src/config.js`](../src/config.js) with centralized tunable constants for track, driving physics, camera rig, and daytime palette.
  - Built [`src/trackBuilder.js`](../src/trackBuilder.js): 2D → 300×300 XZ normalization, closed `CatmullRomCurve3`, flat `BufferGeometry` road ribbon + merged red/white curb strips + checkered start/finish strip + ground plane, procedural 512×512 canvas textures, closed-loop self-intersection rejection (`"Track crosses itself, redraw"` in `drawPad.js`), zero-allocation spline helpers, and `.dispose()`.
  - Built [`src/cameraRig.js`](../src/cameraRig.js): smoothed chase cam default `(0, 2.5, 6)` and hood cam toggle `(0, 1.1, -0.5)` (hides car body), `C` key + top HUD toggle (`>= 48px`, stops propagation), `trackracer:camera` persistence, turn roll, and speed FOV boost.
  - Built [`src/raceScene.js`](../src/raceScene.js): WebGLRenderer (DPR cap `1.5`, shadows disabled), daytime sky/fog/lights, low-poly blue/white-striped placeholder player car (facing `-Z`), auto-acceleration, whole-half touch + keyboard steering with bottom-left arrow highlights, off-road slowdown (`0.6x`) + camera rumble, throttled `KM/H` arc speedometer, temporary **Back to Draw** with full `.dispose()`, `webglcontextlost`/`restored`, and tree-shaken dev-only `F3` perf overlay.
- **Phase 3 (AI Bots, Laps, Countdown & Full Race Loop):**
  - Refactored placeholder car into [`src/carMesh.js`](../src/carMesh.js) (`buildCarMesh(colorHex)`) merging all car primitives into 1 `BufferGeometry` with vertex colors + shared `MeshLambertMaterial` (1 draw call/car) and added a 1-draw-call merged Start/Finish Arch Gate in [`src/trackBuilder.js`](../src/trackBuilder.js) (total **10 draw calls** in Chase / **9** in Hood).
  - Built [`src/bots.js`](../src/bots.js): 4 merged bot cars (red, yellow, green, white) on a staggered 2-wide starting grid behind `t = 0`, seeded speeds (`0.80–0.97×` player max), sinusoidal weaving, and bump avoidance.
  - Wired full state machine `MENU → DRAW → COUNTDOWN → RACE → FINISH` in [`src/main.js`](../src/main.js) and [`src/raceScene.js`](../src/raceScene.js) using monotonic `progress = laps + t`, 3-second vertical `3 / 2 / 1 / GO!` countdown, player-vs-bot contact (8% speed drop, lateral nudge, short camera shake, cooldown), pre-allocated insertion-sort ranking (`POS n/5`), pre-rendered 2D mini-map with 5 live dots, Finish screen (trophy for top 3, flag for 4th/5th, ribbon variants, `mm:ss.xx` time, capped 72-particle 4 s 2D confetti for top 3 only, orbit camera, **Race Again** & **Draw New Track**), and verified 0 GPU memory growth across 10 full cycles.
- **Phase 3.5 (Manual Driving, Wider Road & Pedals):**
  - Replaced spline-locked player movement with free-roam world-XZ arcade physics in [`src/playerPhysics.js`](../src/playerPhysics.js) (manual gas/brake/reverse/coasting, speed-dependent yaw rate, grip-based velocity with grass slide, smooth off-road ramp to `0.45×` across curb zone, no invisible wall).
  - Added windowed nearest-point spline projection (`projectPointNear`), light point smoothing, ribbon fold detection (`"Track too tight, redraw"`), and close-section rejection (`"Track sections too close, redraw"`) in [`src/trackBuilder.js`](../src/trackBuilder.js), widened road to `roadHalfWidth: 11.0` (`~1.7×`) and `trackWorldSize: 420` (~22–23 s clean oval lap).
  - Updated [`src/cameraRig.js`](../src/cameraRig.js) to follow car world position & heading (no reverse flip, yaw-rate roll), updated [`src/bots.js`](../src/bots.js) to use fractional lane offsets, and switched player-bot contact to world-space proximity.
  - Replaced half-screen steering with unified keyboard (`W/S/A/D`/arrows) + multi-touch per-button pointerId controls (bottom-left `>= 72px` steer arrows, bottom-right `>= 88px` Gas & `>= 72px` Brake/Rev pedals, blur/visibility input reset) and enlarged speedometer with smooth needle & `R` reverse badge. Updated menu Help panel and all planning docs.
- **Phase 3.6 (Arcade Physics Research & Audit):** Added [`docs/PHYSICS_RESEARCH.md`](PHYSICS_RESEARCH.md) auditing Phase 3.5 physics against SuperTuxKart concepts and defining a phased improvement plan.
- **Phase 3.7 (Physics Foundation — Stage 1):**
  - Updated pure [`src/playerPhysics.js`](../src/playerPhysics.js) and [`src/config.js`](../src/config.js) with steering yaw inertia, asymmetric steering centering, progressive braking, nonlinear $|v|^{1.5}$ aerodynamic coasting drag + low-speed rolling resistance, and smooth reverse-to-forward / forward-to-reverse transitions (zero jitter near zero).
  - Added deterministic headless Node test suite [`scripts/testPhysics.mjs`](../scripts/testPhysics.mjs) (`npm run test:physics`, 8/8 test groups passing including 30/60/144 FPS independence).
  - Added development-only live physics tuning panel [`src/devTuningPanel.js`](../src/devTuningPanel.js) (toggled via `F4` in dev, verified completely tree-shaken out of production builds).
- **Phase 3.8 (Physics Stage 2 — Lateral Grip, Slip & Drift):**
  - Implemented grip-budget cornering, progressive lateral slip, countersteering recovery, gradual grip recovery, and clamped slip ceiling in pure [`src/playerPhysics.js`](../src/playerPhysics.js) and [`src/config.js`](../src/config.js).
  - Integrated subtle render-only `visualSlipYaw` on the player car mesh in [`src/raceScene.js`](../src/raceScene.js) (decoupled from physical heading and camera).
  - Extended the dev-only `F4` tuning panel (`src/devTuningPanel.js`) with 6 Stage 2 controls and live `Slide` / `vLat` telemetry, and expanded [`scripts/testPhysics.mjs`](../scripts/testPhysics.mjs) to 13 deterministic test groups.

### Planned
- Phase 4: Polish, `.glb` car & scenery assets, and Web Audio SFX.
- See [PHASES.md](PHASES.md) for the full roadmap.
