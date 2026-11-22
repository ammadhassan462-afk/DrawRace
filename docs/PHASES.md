# PHASES — Development Roadmap

> **Rule:** finish and playtest each phase completely in Chrome (`npm run dev`) before moving to the next. Commit to Git after every completed phase.

| Phase | Focus | Status |
|---|---|---|
| 0 | Workspace setup | ☑ |
| 1 | 2D draw pad and spline validation | ☑ |
| 2 | 3D track builder and first-person driving | ☐ |
| 3 | AI bots, laps, complete race loop | ☐ |
| 4 | Polish, assets, audio | ☐ |
| 5 | Capacitor Android packaging | ☐ |

## Phase 0: Workspace Setup
- [x] Run `npm create vite@latest draw-racer -- --template vanilla` and `npm install three`.
- [x] Add `vite.config.js` with `base: './'`.
- [x] Create `src/` folder structure and initialize Git (`git init`).

## Phase 1: 2D Draw Pad & Spline Validation
- [x] Build `index.html`, `style.css` (`100vw/100vh`, `touch-action: none`).
- [x] Build `src/drawPad.js`: capture pointer events, filter points `< 18px` apart, draw smooth preview line, auto-close loop on `pointerup`.
- [x] Add `[Clear]` and `[Race!]` buttons with minimum-length validation.
- **Exit criteria:** you can draw smooth loops with mouse or phone touch without page scrolling.

## Phase 2: 3D Track Builder & First-Person Driving
- [ ] Build `src/trackBuilder.js`: convert 2D points to `THREE.CatmullRomCurve3` and generate a flat `BufferGeometry` road ribbon with procedural asphalt/curb canvas texture.
- [ ] Build `src/raceScene.js`: Three.js scene, sky, ground plane, first-person camera locked to spline `t` + `lateralOffset`.
- [ ] Implement auto-acceleration, left/right steering (touch halves + keyboard), off-road slowdown, and camera turn-roll.
- **Exit criteria:** drawing any loop and hitting **Race!** drops you onto a flat, glitch-free 3D road you can drive around at 60 FPS.

## Phase 3: AI Bots, Laps & Complete Race Loop
- [ ] Build `src/bots.js`: spawn 4 low-poly placeholder bot cars moving along `t` at varied speeds with sinusoidal weaving and simple bump slowdown.
- [ ] Wire `src/main.js` state machine: `DRAW → COUNTDOWN → RACE → FINISH`.
- [ ] Add HUD: 3-2-1 countdown, lap counter (3 laps), live race position, speedometer, and 2D mini-map overlay.
- [ ] Add proper `.dispose()` cleanup when returning to `DRAW`.
- **Exit criteria:** full playable race from drawing a track to crossing the finish line and starting a new track.

## Phase 4: Polish, Assets & Audio
- [ ] Replace placeholder bot boxes with low-poly `.glb` cars (e.g. Kenney Car Kit) and add a Start/Finish arch.
- [ ] Add `src/audio.js` (Web Audio API engine pitch, countdown beeps, lap chime, bump SFX) unlocked on first tap.
- [ ] Add boost pads on the track and optional localStorage track saving.
- **Exit criteria:** game looks, sounds, and feels like a real arcade racer.

## Phase 5: Capacitor Android Packaging
- [ ] Install `@capacitor/core`, `@capacitor/cli`, `@capacitor/android`.
- [ ] Run `npx cap init "Draw Racer" com.yourname.drawracer --web-dir dist`.
- [ ] Lock Android orientation to landscape in `AndroidManifest.xml`.
- [ ] Run `npm run build && npx cap add android && npx cap open android`.
- [ ] Test on a real Android phone via USB debugging and profile FPS in `chrome://inspect`.
- **Exit criteria:** lag-free 60 FPS `.apk` running offline on your Android device.
