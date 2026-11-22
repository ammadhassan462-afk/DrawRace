# TDD — Track Racer Technical Design Document

## 1. Stack
| Layer | Choice |
|---|---|
| Build | Vite 8.x, vanilla JS template, ES modules |
| 3D | Three.js `^0.187.0` |
| Mobile wrapper | Capacitor `^8.0.0` (`core`, `cli`, `android`) |
| Language | Vanilla JS (ES6+), HTML5, CSS3. No React, TypeScript, or CSS frameworks |

## 2. Architecture
```
index.html / style.css
        │
   src/main.js  ← state machine (MENU → DRAW → COUNTDOWN → RACE → FINISH), owns lifecycle
   ├── config.js       (central tunable constants: track, physics, camera, world)
   ├── menu.js         (title screen, Settings sound toggle, Help overlay)
   ├── drawPad.js      (2D canvas + closed-loop & self-intersection validation)
   ├── carMesh.js      (merged 1-draw-call vertex-colored placeholder car factory)
   ├── playerPhysics.js (free-roam world-XZ arcade physics, grip, off-road ramp, lap progress)
   ├── trackBuilder.js (spline + wider flat ribbon + fold/clearance validation + windowed projection)
   ├── cameraRig.js    (car-following chase/hood camera rig, yaw-rate roll, FOV, shake, orbit)
   ├── raceScene.js    (renderer, unified keyboard+multi-touch input, bots, world-space contact, minimap)
   ├── bots.js         (4-bot AI pool, seeded speeds, sinusoidal weaving, bump avoidance)
   └── audio.js        (Web Audio)
```

| Module | Responsibility |
|---|---|
| `main.js` | Top-level state machine `MENU → DRAW → COUNTDOWN → RACE → FINISH`; wires modules; capped 2D confetti; cleanup on return to `DRAW` |
| `config.js` | Single `CONFIG` object of tunable track, grid, driving, bot, collision, camera, confetti, and world constants |
| `menu.js` | Title menu (logo, Play, Settings sound on/off, Help overlay) |
| `drawPad.js` | Pointer capture, distance filtering (`18px`), closed-loop & self-intersection validation (`>= 12` pts), neon blue stroke preview |
| `carMesh.js` | `buildCarMesh(colorHex)` merging all car primitives into 1 `BufferGeometry` with vertex colors + shared `MeshLambertMaterial` (1 draw call/car) |
| `trackBuilder.js` | 2D points → `CatmullRomCurve3` → flat road ribbon + merged curbs + merged start arch `BufferGeometry` + procedural 512px textures + zero-alloc `getPointAt`/`getTangentAt`/`getLateralAt` |
| `cameraRig.js` | Third-person chase cam (default) + first-person hood cam toggle (`C` key / HUD button), smoothed follow, FOV boost, roll, bump shake, finish orbit, `trackracer:camera` persistence |
| `raceScene.js` | Three.js renderer (DPR cap `1.5`, no shadows), daytime sky/fog/lights, monotonic `progress` race loop (`COUNTDOWN → RACE → FINISH`), player-vs-bot contact, pre-allocated insertion-sort ranking, pre-rendered 2D mini-map, `webglcontextlost`/`restored`, dev-only `F3` stats overlay |
| `bots.js` | 4 merged bot cars (red/yellow/green/white), staggered grid start, seeded speeds `[0.80, 0.97]`, sinusoidal weaving, bump avoidance |
| `audio.js` | Procedural engine hum, countdown beeps, lap chime, bump, finish SFX |

## 3. Track Pipeline
1. **Capture:** `drawPad` collects pointer points, dropping any `< 18px` from the previous point.
2. **Validate:** require `≥ 12` filtered points to enable **Race!**; auto-close on `pointerup`.
3. **Normalize:** map canvas coordinates to world XZ (scaled to `300×300` units).
4. **Spline:** `new THREE.CatmullRomCurve3(points, true, 'catmullrom', 0.5)`. `closed = true` always.
5. **Sample:** `curve.getSpacedPoints(N)` for even spacing.
6. **Ribbon:** for each sample compute the tangent, then the lateral vector **on the XZ plane only**: `left = normalize(-tangent.z, 0, tangent.x)`. Offset ± `roadHalfWidth` to produce left/right vertices, then triangulate quads between consecutive samples (wrapping to close the loop).
7. **Texturing:** procedural canvas texture for asphalt (medium slate asphalt, dashed center line, red/white curbs) and sunlit meadow grass ground; checkered strip at `t = 0`.

> **Never use `ExtrudeGeometry`.** It twists on sharp turns. Always use the flat ribbon.

## 4. Player Car & Camera Rig (`src/cameraRig.js`)
- **Player state:** `t ∈ [0, 1)`, `lateralOffset ∈ [-roadHalfWidth, +roadHalfWidth]` (can exceed when off-road), `speed`.
- **Player car mesh:** oriented facing **`-Z`** in car-local space. Placeholder low-poly primitive in Phase 2; `.glb` car in Phase 4.
- **Each frame:** advance `t` by `speed × dt / curveLength`; apply steering to `lateralOffset`.
- **Off-road:** `|lateralOffset| > roadHalfWidth` → max speed × 0.6, camera rumble.
- **Camera modes & tunable config object:**
  ```js
  export const CAMERA_CONFIG = {
    chase: { offset: { x: 0, y: 2.5, z: 6 }, lookAhead: 12, lerpFactor: 8, maxRoll: 0.035 },
    hood:  { offset: { x: 0, y: 1.1, z: -0.5 }, lookAhead: 18, lerpFactor: 1, maxRoll: 0.075 },
    baseFov: 65,
    maxFovBoost: 12,
  };
  ```
  - Offsets are in car-local space (car faces `-Z`) and are tunable against final road width and car scale.
  - **Chase mode (default):** smoothed (lerped) follow using module-scoped pre-allocated `THREE.Vector3` objects—**zero allocations in the frame loop**. Car body mesh visible.
  - **Hood mode:** mounted at hood offset; hide the car body mesh (or show only the hood).
  - **FOV boost:** widens FOV with speed in both modes; camera roll is subtler in chase mode.
  - **Toggle & input safety:** top HUD camera icon button (`min-width: 44px; min-height: 44px`) calls `event.stopPropagation()` on pointer events so tapping it never triggers steering. Desktop also toggles on `KeyC`.
  - **Persistence:** save/load mode under `localStorage` key `trackracer:camera` wrapped in `try/catch`, defaulting to `'chase'`.
- **Lap counting:** a lap increments each time `t` wraps past `0`; race ends after lap 3.

## 5. Bots
- Pool of 3–5 (4 initially), each with its own speed, color variant, and weave phase.
- Lateral offset = base lane + `sin(time × freq + phase) × amplitude`.
- Bump handling: on proximity to another car, apply a brief slowdown or lateral nudge.
- Position ranking is computed from `lap + t` for every racer.

## 6. Performance Budget
| Target | Value |
|---|---|
| Frame rate | Locked 60 FPS, mid-range Android |
| Draw calls | `< 30` per frame |
| Bundle | `< 15 MB`, zero remote URLs (offline-first) |
| Pixel ratio | `Math.min(devicePixelRatio || 1, 1.5)` |
| Shadows | Disabled (`shadowMap.enabled = false`) |
| Post-processing | Disabled (no bloom, no motion blur; finish confetti is a capped 2D canvas/DOM effect) |
| Lighting | `HemisphereLight` + `DirectionalLight` + fog |
| Allocation | No `new THREE.Vector3()` / `Matrix4()` inside the frame loop; pre-allocate at module scope |
| Logging | No `console.log()` in `update()` |
| DOM | Update HUD text only when the integer value changes |

Use `InstancedMesh` for repeated scenery (pine trees, tire stacks) and a flat mountain backdrop in Phase 4.

## 7. Mobile / Capacitor Concerns
- `touch-action: none; user-select: none;` on `html, body, canvas`.
- `AudioContext` created/resumed only inside a user tap (`Play` or `Race!`).
- Handle `webglcontextlost` / restore so app-switching doesn't freeze the game.
- On **Draw New Track**, call `.dispose()` on old geometries, materials, and textures.
- All `localStorage` keys prefixed with `trackracer:` (`trackracer:camera`, `trackracer:sound`, etc.) and guarded with `try/catch`.
- `vite.config.js` must keep `base: './'`.
- Orientation locked to landscape in `AndroidManifest.xml`.
- Safe-area padding in `style.css`.

## 8. Build & Packaging
```bash
npm run build
npx cap init "Track Racer" com.yourname.trackracer --web-dir dist
npx cap add android
npx cap open android
```
Test on a real device via USB debugging; profile with `chrome://inspect`. Detailed steps: [PHASES.md](PHASES.md), Phase 5.

## 9. Open Technical Issues
- Handling of self-intersecting or very tight drawings: **TBD**
- Final `roadHalfWidth`, speed, acceleration, and camera offset values: tune during Phase 2 playtests
- Mini-map rendering approach (2D canvas overlay assumed): **TBD**
- Package ID `com.yourname.trackracer` is a placeholder
