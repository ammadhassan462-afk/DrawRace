# PHASES — Track Racer Development Roadmap

> **Rule:** finish and playtest each phase completely in Chrome (`npm run dev`) before moving to the next. Commit to Git after every completed phase.

| Phase | Focus | Status |
|---|---|---|
| 0 | Workspace setup & asset pipeline | ☑ |
| 1 | Main menu, 2D draw pad, spline validation & mockup restyle | ☑ |
| 2 | 3D track builder, player car, chase/hood camera rig, driving | ☑ |
| 3 | AI bots, laps, finish screen & complete race loop | ☑ |
| 3.5 | Manual driving, wider road, pedals & free-roam physics | ☑ |
| 3.6 | Arcade physics research & audit (`docs/PHYSICS_RESEARCH.md`) | ☑ |
| 3.7 | Physics Foundation — Stage 1 (yaw inertia, progressive brake, aero drag, test harness, dev tuning panel) | ☑ |
| 3.8 | Physics Stage 2 — Lateral grip budget, progressive slip, countersteering & subtle visual slip | ☑ |
| 3.9 | Physics Stage 3 — Longitudinal/lateral weight transfer, critically-damped suspension & visual body pitch/roll/heave | ☑ |
| 3.10 | Physics Stage 4 — Surface interaction, tiered collision feedback & sparks, tire/slip feedback & wider arcade road (`33.0`u) | ☑ |
| 3.11 | Physics Stage 5 — Driving feel & arcade responsiveness (trail-brake overlap, corner momentum flow, chase apex look-lead & tighter follow) | ☑ |
| 3.12 | Physics Stage 6 — Ramps, airborne physics, limited air control, landing response & vertical camera tracking | ☑ |
| 3.13 | Physics Stage 7 — Boost paths & speed pads (deterministic offset chevron strips, bounded boost physics, AI boost & FOV feedback) | ☑ |
| 3.14 | Physics Stage 7.5 — Dynamic camera feel & motion refinement (bounded accel/brake/high-speed/corner/drift offsets & lean) | ☑ |
| 3.15 | Physics Stage 7.6 — Closer chase framing & smooth front-facing reverse orbit camera | ☑ |
| 3.16 | Stage 8.1 — AI Racing Intelligence (curvature-aware cornering, traffic awareness, committed overtaking, smart boost/ramp & recovery) | ☑ |
| 3.17 | Stage 8.2 — AI Personalities & Race Difficulty System (Easy/Medium/Hard selector, 4 independent personalities, fair decision modifiers) | ☑ |
| 3.18 | Stage 8.3 — Competitive Racing, Aggression & Lightweight Vehicle Contact Interaction (rebalanced Easy/Medium/Hard pace, active defense, wheel-to-wheel battles, two-way bot/player & bot/bot contact) | ☑ |
| 3.19 | Stage 8.3.1 — Hard AI Pace Refinement & Satisfying Collision Feedback (consistent Hard pace, pooled sparks/tire smoke, tiered shake, aging collision skids, bot roll jolt & visible bot-to-bot contact FX) | ☑ |
| 3.20 | Stage 8.3.2 — Race Pace & Difficulty Escalation (Medium upgraded, Hard escalated with inside-apex arc geometry, boost parity & bounded pace ceiling; Easy & collisions untouched) | ☑ |
| 3.21 | Stage 8.4 — Elite AI Difficulty (4th selectable tier with disciplined apex lines, reduced lateral wiggle, boost exit-traffic safety, trail-braked sweepers & full 4-personality support; Easy/Medium/Hard untouched; pending manual playtest) | ☐ |
| 4 | Polish, `.glb` car & scenery assets, audio | ☐ |
| 5 | Capacitor Android packaging | ☐ |

## Phase 0: Workspace Setup
- [x] Scaffold Vite 8.x vanilla JS project at workspace root and `npm install three`.
- [x] Add `vite.config.js` with `base: './'`.
- [x] Create `src/` folder structure and initialize Git (`git init`).
- [x] Move raw asset packs into gitignored `asset-sources/`, inventory sizes/licenses/GLB triangle counts in `docs/ASSETS.md`, and keep `public/assets/` minimal.

## Phase 1: Main Menu, 2D Draw Pad & Spline Validation
- [x] Build `index.html`, `style.css` (`100vw/100vh`, `touch-action: none`, safe-area padding).
- [x] Build `src/menu.js`: `MENU` state (pulled forward from Phase 3) with Track Racer logo, tagline (*Draw • Race • Win!*), glossy yellow **Play** button (→ `DRAW`), **Settings** (Sound On/Off persisted in `trackracer:sound`), **Help** overlay, and `#menu-backdrop` placeholder for Phase 4 3D showroom.
- [x] Build `src/drawPad.js`: capture pointer events, filter points `< 18px` apart, draw smooth preview line, auto-close loop on `pointerup`.
- [x] Add `[Clear]` and `[Race!]` buttons with minimum-length validation (`>= 12` points).
- [x] Style the draw screen and buttons to match the mockup (dark-blue grid, neon blue stroke, Clear with trash icon in dark slate-gray, Race! with checkered-flag icon in glossy blue, checkered corner decorations).
- **Exit criteria:** you can navigate the title menu, toggle settings/help, tap Play, and draw smooth loops with mouse or phone touch without page scrolling.

## Phase 2: 3D Track Builder & Driving
- [x] Build `src/trackBuilder.js`: convert 2D points to `THREE.CatmullRomCurve3` and generate a flat `BufferGeometry` road ribbon with procedural asphalt/curb canvas texture and bright daytime ground/sky, plus self-intersection detection in `drawPad.js`.
- [x] Build `src/raceScene.js`: Three.js scene, daytime sky/fog, sunlit grass ground plane, low-poly placeholder player car primitive (facing `-Z`) locked to spline `t` + `lateralOffset`, `webglcontextlost`/`restored`, dev-only `F3` overlay, and full `.dispose()`.
- [x] Build `src/config.js` & `src/cameraRig.js`: smoothed third-person chase cam (default, offset `(0, 2.5, 6)`), mid-race toggle to first-person hood cam (offset `(0, 1.1, -0.5)`, hides car body), top HUD camera toggle button (`>= 44px`, stops propagation) + desktop `C` key, `localStorage` persistence (`trackracer:camera`), FOV boost in both modes, subtler roll in chase mode, zero per-frame allocations.
- [x] Implement auto-acceleration, left/right steering (whole screen halves + keyboard), translucent bottom-left arrow indicators that highlight while pressed, speedometer (`KM/H`), temporary Back to Draw, and off-road slowdown.
- **Exit criteria:** drawing any loop and hitting **Race!** drops you behind your car on a flat, glitch-free 3D road you can drive around at 60 FPS in either chase or hood view.

## Phase 3: AI Bots, Laps & Complete Race Loop
- [x] Refactor placeholder car into `buildCarMesh(colorHex)` (`src/carMesh.js`) merging all parts into 1 `BufferGeometry` with vertex colors (1 draw call per car) and build Start/Finish arch gate as 1 merged mesh.
- [x] Build `src/bots.js`: spawn 4 low-poly merged bot cars (red, yellow, green, white) moving along monotonic `progress` at seeded speeds `[0.80, 0.97]` with sinusoidal weaving, bump avoidance, and player-vs-bot bump slowdown/nudge/shake.
- [x] Wire `src/main.js` state machine: `MENU → DRAW → COUNTDOWN → RACE → FINISH`.
- [x] Add HUD: vertical `3-2-1-GO!` countdown over chase-cam grid, lap counter (3 laps), live race position (`POS n/5` yellow numeral), speedometer arc gauge, small exit button, and pre-rendered 2D mini-map overlay.
- [x] Add Finish screen: trophy (top 3) / checkered flag (4th–5th), placement ribbon variants, `mm:ss.xx` total time, capped 72-particle 2D confetti for top 3 only (4 s), slow orbit camera, **Race Again**, and **Draw New Track**.
- [x] Add proper `.dispose()` cleanup across all geometries, materials, textures, confetti loop, and listeners (verified 0 growth over 10 cycles).
- **Exit criteria:** full playable loop from title menu → drawing a track → crossing the finish line → starting a new track.

## Phase 3.5: Manual Driving, Wider Road & Pedals
- [x] Replace spline-locked player movement with free-roam world-XZ arcade physics (`src/playerPhysics.js`: manual throttle/brake/reverse/coasting, speed-dependent yaw rate, grip-based lateral velocity, smooth off-road ramp to `0.45×` across curbs, no invisible walls).
- [x] Add windowed nearest-point spline projection (`track.projectPointNear`) for off-road factor, anti-exploit lap progress, ranking, minimap, and wrong-way detection.
- [x] Widen road to `roadHalfWidth: 11.0` (`~1.7×`), scale `trackWorldSize` to `420`, add light point smoothing, ribbon fold rejection (`"Track too tight, redraw"`), and close-section clearance rejection (`"Track sections too close, redraw"`).
- [x] Switch chase/hood cameras to follow car world position & heading (no flip on reverse, roll from yaw rate), convert player-bot contact to world-space proximity, and define bot lanes as fractions of `roadHalfWidth`.
- [x] Add unified keyboard + multi-touch button input (`W/S/A/D`/arrows + bottom-left `>= 72px` steer buttons + bottom-right `>= 88px` Gas & `>= 72px` Brake/Rev pedals, blur/visibility cleanup) and enlarged speedometer with smooth needle + `R` badge.
- **Exit criteria:** full manual control with no auto-steering or invisible walls, zero HUD overlap on `844×390` and `667×375`, ~20–25 s clean lap, and 0 leaks over 10 cycles.

## Phase 3.7: Physics Foundation — Stage 1
- [x] Implement steering yaw inertia (`yawAccelRate` / `yawSettleRate`) and asymmetric steering centering (`steerTurnRate` / `steerReturnRate`) in pure `src/playerPhysics.js`.
- [x] Implement progressive braking (`brakeBaseDecel`, `brakeRampRate`, `brakeMaxMult`), nonlinear $|v|^{1.5}$ aerodynamic coasting drag + rolling resistance (`coastAeroDrag`, `coastRollDrag`), and smooth reverse-to-forward recovery (`reverseRecoveryDecel`) with zero-crossing jitter prevention.
- [x] Add deterministic headless Node physics test harness (`scripts/testPhysics.mjs`, `npm run test:physics`).
- [x] Add development-only live physics tuning panel (`src/devTuningPanel.js`, toggled with `F4`, verified stripped from production bundle).
- **Exit criteria:** all 8 physics test groups pass (including 30/60/144 FPS independence within 2%), production build excludes dev panel cleanly, and existing Phase 3.5 race loop remains intact.

## Phase 3.8: Physics Stage 2 — Lateral Grip, Slip & Drift
- [x] Implement grip-budget cornering (`lateralGripLimit`, `slideGripReduction`, `slideBuildRate`, `slideRecoverRate`) in pure `src/playerPhysics.js` so normal turns stay planted while aggressive high-speed corners develop progressive, bounded lateral slip (`maxSlipRatio`).
- [x] Implement countersteering recovery (`countersteerAssist`) and gradual grip recovery (accelerated on throttle lift-off) without instant snapping or uncontrollable spins.
- [x] Integrate subtle, clamped, render-only visual slip angle (`visualSlipYaw`, `visualSlipMax`) on `playerCarMesh` in `src/raceScene.js`, decoupled from physical yaw and camera heading.
- [x] Extend dev-only `F4` tuning panel (`src/devTuningPanel.js`) with compact Stage 2 sliders and `Slide` / `vLat` telemetry (verified stripped from production bundle).
- [x] Expand `scripts/testPhysics.mjs` to 13 test groups covering grip-budget cornering, progressive slip, countersteering, grip recovery, sustained-turn stability, and 30/60/144 FPS slide independence.
- **Exit criteria:** all 13 physics tests and 10 track tests pass, production build excludes dev panel cleanly, Stage 3 remains untouched.

## Phase 3.16–3.22: AI Racing Intelligence, Personalities, Difficulty Ladder & Freeze (Stages 8.1–8.5)
- [x] **Stage 8.1–8.3.2:** Intelligent lane selection, overtaking, cornering, boost/ramp awareness, recovery, 4 independent AI personalities, competitive aggression, two-way vehicle collision interaction & feedback (`src/bots.js`, `src/raceScene.js`, `src/config.js`).
- [x] **Stage 8.4 (Elite AI Difficulty):** Added 4th difficulty tier **Elite** with pre-race UI button, `weaveDampen`, `boostTrafficSafety`, and `trailBrakeBlend` (`24/24` AI tests passing).
- [x] **Stage 8.5 (Final Difficulty Calibration & AI Freeze):** Applied one final micro-adjustment across all four difficulties (`Easy < Medium < Hard < Elite`) in `src/config.js`, locked baseline snapshots in `scripts/testAI.mjs`, and froze AI difficulty tuning (future AI changes only for verified bugs).
- [x] **Stage 8.6 (Race Feel, Tire Effects, Boost FX & Impact Polish):** Upgraded ring-buffered RGBA skid marks (player + bot genuine scrub, smooth ease-out fade), unified expanding-puff tire smoke & grass/landing dust (`MAX_SMOKE = 112`), pooled 3D boost trails + edge-triggered bursts for player & bots (`MAX_BOOST_CARS = 5`, `MAX_SPARKS = 96` soft radial glow), directional impact camera shake, and subtle high-speed micro-vibration (`7/7` FX tests + `44/44` physics + `13/13` track + `24/24` AI tests passing; 0 dev markers in production).
- [x] **Stage 9 (Race Completion & Results Experience):** Added deterministic `RaceTracker` (`src/raceResults.js`) for monotonic 3-lap completion validation, single-trigger finish, AI finishing & locked standings, live trailing-bot finish updates, measured performance stats (lap splits, best/avg lap, boosts, boost time, collisions, recoveries), brief finish-line banner/emphasis, upgraded arcade Results screen with **Race Again / Draw New Track / Main Menu** controls, and `scripts/testRaceResults.mjs` (`5/5` passing).
- [x] **Stage 10 (Progression & Unlocks):** Added versioned local progression & cosmetic unlock engine (`src/progression.js`, `trackracer:profile` v1), 10 achievable XP levels, 8 purely cosmetic car paint + stripe liveries rendered on the existing 1-draw-call car mesh (`src/carMesh.js`), fair participation/position/performance XP rewards applied strictly once per race, Results screen reward & level-up strip, Menu **Garage / Profile** modal (`src/menu.js`), and `scripts/testProgression.mjs` (`6/6` passing).
- [x] **Stage 10.1 (Garage & Results UI Refinement):** Refined Driver Garage modal and Race Results screen presentation in `index.html`, `style.css`, `src/main.js`, and `src/menu.js` — replaced nested card-in-card boxes and pill clutter with a cohesive dark-racing palette, hairline dividers, larger paint-and-stripe livery swatches with readable locked states, promoted hero Race Time, broadcast-style standings rows, and clean dot-separated XP & lap-split summaries (zero logic/physics/AI changes).
- [x] **Stage 11 (Track Variety & Expansion):** Improved player-drawn track variety & reliability in `src/trackBuilder.js`: cyclic straightaway start alignment (`rotateStartToBestStraight`, keeping `t=0` arch/grid off sharp hairpins without distorting drawn shapes), preserved chicane/bend character (`minSafeRadius: 1.54×` + 4th `1.58×` fallback scale for intricate layouts), layout-aware curvature gating on first ramp (`<= 0.65`) and boost pad (`<= 0.85`), lightweight internal `analyzeTrackCharacteristics` (`track.profile`), and `scripts/testTrackVariety.mjs` (`5/5` passing across 10 track archetypes + full 4-bot AI compatibility).
- [x] **Stage 11.1 (Track Identity, Preview & XP Progression Balance):** Surfaced deterministic Track Identity (`Speedway`, `Flowing Circuit`, `Technical Circuit`, `Chicane Sprint`) + length, corner count, and description in a clean non-intrusive DRAW-screen preview (`#track-preview-bar`), rebalanced `LEVEL_THRESHOLDS` (`[0, 150, 350, 700, 1200, 1900, 2800, 4000, 5500, 7500]`) while preserving existing saves/unlocks, and expanded `test:progression` (`7/7`) & `test:variety` (`6/6`).
- [ ] **Stage 12 (Performance Maintenance & Stability — pending manual review):** Eliminated verified per-frame allocations (`RaceTracker._stepResult` reuse, hoisted `inspectTrafficOther` out of `scanBotTraffic`), replaced redundant `CatmullRomCurve3` binary searches with O(1) interpolated precomputed tangents (`getTangentAt`/`getLateralAt`), derived `_botLat` directly in `_syncBotTransform`, used `bot.x/z` directly in `_drawMinimap`, auto-hid idle `_skidMesh` (`0` draw calls when empty) & skipped idle aging/boost-trail zeroing, throttled `onSpeedNeedle` DOM writes, removed dead `_computePlayerRank`, and completed reference cleanup in `RaceScene.dispose()`. All 7 test suites passing; production build verified with 0 dev markers. Ready for Phase 4.

## Phase 4: Polish, Assets & Audio
- [ ] Replace placeholder player and bot primitives with low-poly `.glb` cars from `public/assets/models/` (pick a blue/white-striped look for the player car, recolor via material if needed; distinct bot colors).
- [ ] Add Start/Finish checkered arch gate and track-prop scenery (pine trees, tire stacks, grandstand via `InstancedMesh`, plus flat mountain backdrop) from `public/assets/models/`.
- [ ] Add `src/audio.js` (Web Audio API engine pitch, countdown beeps, lap chime, bump, finish SFX) unlocked on first tap and honoring Settings sound toggle.
- [ ] Add boost pads on the track and optional `localStorage` track saving (`trackracer:*`).
- **Exit criteria:** game looks, sounds, and feels like a bright arcade racer within the 30 draw-call / 60 FPS budget.

## Phase 5: Capacitor Android Packaging
- [ ] Install `@capacitor/core`, `@capacitor/cli`, `@capacitor/android`.
- [ ] Run `npx cap init "Track Racer" com.yourname.trackracer --web-dir dist`.
- [ ] Lock Android orientation to landscape in `AndroidManifest.xml`.
- [ ] Run `npm run build && npx cap add android && npx cap open android`.
- [ ] Test on a real Android phone via USB debugging and profile FPS in `chrome://inspect`.


- **Exit criteria:** lag-free 60 FPS `.apk` running offline on your Android device.
