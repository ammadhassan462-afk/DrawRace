# RULES — Coding & Performance Guardrails

## 1. Mobile WebView Performance (Non-Negotiable)
- **DPR cap:** `renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5))`.
- **Zero GC spikes in the loop:** pre-allocate reusable `THREE.Vector3` objects at module scope. Never call `new THREE.Vector3()` or `new THREE.Matrix4()` inside `update()`.
- **No real-time shadows:** keep `renderer.shadowMap.enabled = false`. Use `HemisphereLight` + `DirectionalLight` + fog for depth.
- **No `console.log()` in `update()`:** strip all per-frame logs; they choke the Android Capacitor bridge.
- **DOM throttling:** only update HTML HUD text (speed, lap, rank) when the integer value actually changes.

## 2. Track & Spline Safety
- **Point filtering:** during drawing, ignore pointer points closer than `18px` to the previous point.
- **Minimum track length:** require at least `12` filtered points before enabling **Race!**.
- **Closed loop:** always pass `closed = true` to `new THREE.CatmullRomCurve3(points, true, 'catmullrom', 0.5)`.
- **Flat road math:** compute lateral road vectors strictly on the XZ plane: `left = (-tangent.z, 0, tangent.x)` normalized.

## 3. Mobile UX & Capacitor
- **Touch lock:** apply `touch-action: none; user-select: none;` to `html, body, canvas`.
- **Audio unlock:** initialize/resume `AudioContext` strictly inside the user's first tap (**Race!**).
- **Context loss:** handle `webglcontextlost` on the WebGL canvas so app-switching on Android doesn't freeze the game.
- **Disposal:** when clicking **Draw New Track**, call `.dispose()` on old road geometry and materials to prevent memory leaks.

## 4. Agent Workflow
- Read this file and [PHASES.md](PHASES.md) before writing code.
- One phase at a time; playtest in Chrome before moving on.
- Commit to Git after every completed phase.
- After every edit, state what changed and how to test it in `npm run dev`.
