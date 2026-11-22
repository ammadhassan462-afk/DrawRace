# AGENTS.md — Draw Racer

## Stack & Versions
- **Build tool:** Vite 8.x (Vanilla JS template, ES Modules)
- **3D engine:** Three.js (`three@0.187+`)
- **Mobile wrapper:** Capacitor 8.x (`@capacitor/core`, `@capacitor/android`)
- **Language:** Vanilla JavaScript (ES6+), HTML5, CSS3. **No React, no TypeScript, no external CSS frameworks.**

## Project Architecture
- `index.html` — Fullscreen canvas container + minimal HUD overlays.
- `style.css` — `100vw/100vh`, `touch-action: none`, safe-area padding.
- `src/main.js` — Top-level state machine (`DRAW` -> `COUNTDOWN` -> `RACE` -> `FINISH`).
- `src/drawPad.js` — 2D pointer capture, point-distance filtering, closed-loop validation.
- `src/trackBuilder.js` — `THREE.CatmullRomCurve3` -> custom flat ribbon `BufferGeometry`.
- `src/raceScene.js` — Three.js renderer, lighting, first-person camera, player movement, steering.
- `src/bots.js` — AI bot pool, spline progression, lateral weaving, collision checks.
- `src/audio.js` — Web Audio API procedural engine hum, countdown beeps, boost/finish SFX.

## Mandatory Rules for AI Agents
1. **Read `docs/RULES.md` and `docs/PHASES.md` before writing code.**
2. **One phase at a time:** never implement features from future phases unless explicitly asked.
3. **Zero `ExtrudeGeometry`:** always build the 3D road as a flat `BufferGeometry` ribbon from `curve.getSpacedPoints()` to prevent twisting on sharp turns.
4. **Mobile performance first:** cap `devicePixelRatio` at `1.5`. No real-time shadows (`castShadow = false`). No `new THREE.Vector3()` allocations inside `requestAnimationFrame`.
5. **Relative paths:** keep `base: './'` in `vite.config.js` so Capacitor loads local assets offline.
6. **Verify after editing:** state exactly what changed and how to test it in `npm run dev`.
