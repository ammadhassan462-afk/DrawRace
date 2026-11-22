# TDD — Technical Design Document

## 1. Stack
| Layer | Choice |
|---|---|
| Build | Vite 8.x, vanilla JS template, ES modules |
| 3D | Three.js `^0.187.0` |
| Mobile wrapper | Capacitor `^8.6.0` (`core`, `cli`, `android`) |
| Language | Vanilla JS (ES6+), HTML5, CSS3. No React, TypeScript, or CSS frameworks |

## 2. Architecture
```
index.html / style.css
        │
   src/main.js  ← state machine, owns lifecycle
   ├── drawPad.js      (2D canvas)
   ├── trackBuilder.js (spline + ribbon geometry)
   ├── raceScene.js    (renderer, camera, player)
   ├── bots.js         (AI)
   └── audio.js        (Web Audio)
```

| Module | Responsibility |
|---|---|
| `main.js` | Top-level state machine `DRAW → COUNTDOWN → RACE → FINISH`; wires modules; cleanup on return to `DRAW` |
| `drawPad.js` | Pointer capture, distance filtering, closed-loop validation, neon stroke preview |
| `trackBuilder.js` | 2D points → `CatmullRomCurve3` → flat road ribbon `BufferGeometry` with procedural textures |
| `raceScene.js` | Three.js renderer, sky, ground, lights, first-person camera locked to `t` + `lateralOffset`, steering, off-road slowdown, roll/FOV |
| `bots.js` | Bot pool, spline progression, sinusoidal weaving, bump slowdown |
| `audio.js` | Procedural engine hum, countdown beeps, lap chime, bump, finish SFX |

## 3. Track Pipeline
1. **Capture:** `drawPad` collects pointer points, dropping any `< 18px` from the previous point.
2. **Validate:** require `≥ 12` filtered points to enable **Race!**; auto-close on `pointerup`.
3. **Normalize:** map canvas coordinates to world XZ (e.g. scaled to `300×300` units).
4. **Spline:** `new THREE.CatmullRomCurve3(points, true, 'catmullrom', 0.5)`. `closed = true` always.
5. **Sample:** `curve.getSpacedPoints(N)` for even spacing.
6. **Ribbon:** for each sample compute the tangent, then the lateral vector **on the XZ plane only**: `left = normalize(-tangent.z, 0, tangent.x)`. Offset ± `roadHalfWidth` to produce left/right vertices, then triangulate quads between consecutive samples (wrapping to close the loop).
7. **Texturing:** procedural canvas texture for asphalt (dark asphalt, dashed center line, red/white curbs) and ground; checkered strip at `t = 0`.

> **Never use `ExtrudeGeometry`.** It twists on sharp turns. Always use the flat ribbon.

## 4. Player & Camera Model
- State: `t ∈ [0,1)`, `lateralOffset ∈ [-roadHalfWidth, +roadHalfWidth]` (can exceed when off-road), `speed`.
- Each frame: advance `t` by `speed × dt / curveLength`; apply steering to `lateralOffset`.
- Off-road: `|lateralOffset| > roadHalfWidth` → max speed × 0.6, camera rumble.
- Camera position and orientation derive from the spline point at `t` plus lateral offset; roll proportional to steering/curvature; FOV widens with speed.
- Lap counting: a lap increments each time `t` wraps past `0`; race ends after lap 3.

## 5. Bots
- Pool of 3–5 (4 initially), each with its own speed and weave phase.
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
| Lighting | `HemisphereLight` + `DirectionalLight` + fog |
| Allocation | No `new THREE.Vector3()` / `Matrix4()` inside the frame loop; pre-allocate at module scope |
| Logging | No `console.log()` in `update()` |
| DOM | Update HUD text only when the integer value changes |

Use `InstancedMesh` for repeated scenery (Phase 4).

## 7. Mobile / Capacitor Concerns
- `touch-action: none; user-select: none;` on `html, body, canvas`.
- `AudioContext` created/resumed only inside the first user tap (**Race!**).
- Handle `webglcontextlost` / restore so app-switching doesn't freeze the game.
- On **Draw New Track**, call `.dispose()` on old geometries, materials, and textures.
- `vite.config.js` must keep `base: './'`.
- Orientation locked to landscape in `AndroidManifest.xml`.
- Safe-area padding in `style.css`.

## 8. Build & Packaging
```bash
npm run build
npx cap init "Draw Racer" com.yourname.drawracer --web-dir dist
npx cap add android
npx cap open android
```
Test on a real device via USB debugging; profile with `chrome://inspect`. Detailed steps: [PHASES.md](PHASES.md), Phase 5.

## 9. Open Technical Issues
- Handling of self-intersecting or very tight drawings: **TBD**
- Final `roadHalfWidth`, speed, and acceleration values: tune during Phase 2 playtests
- Mini-map rendering approach (2D canvas overlay assumed): **TBD**
- Package ID `com.yourname.drawracer` is a placeholder
