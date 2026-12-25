---
name: drawrace-lighting
description: DrawRace low-poly arcade racing environment lighting, atmospheric depth, fake contact shadows, and warm emissive accent conventions for low-end laptops and Android WebView.
---
# DrawRace Environment Lighting & Atmosphere Conventions

## 1. Lighting Hierarchy (3 Shared Lights Max, Zero Point Lights)
- **Key Light (Warm Afternoon Sun):** Single `THREE.DirectionalLight` (`0xfff3dc`, intensity `2.00`), low-medium afternoon elevation (`position.set(185, 118, 105)`) to carve distinct warm sunlit vs. shaded faces on low-poly geometry. `castShadow = false`.
- **Cool Sky / Ground Fill:** Single `THREE.HemisphereLight` (`sky: 0x9fd0ff`, `ground: 0x568246`, intensity `0.72`) — intentionally kept well below key intensity (`~2.78:1` key-to-fill) so shadowed faces stay cool and readable without flattening contrast.
- **Subtle Cool Rim / Backlight:** Single opposing `THREE.DirectionalLight` (`0xa6d6ff`, intensity `0.38`, `position.set(-165, 72, -130)`) to separate low-poly silhouettes against distant terrain and fog. `castShadow = false`.

## 2. Renderer & Color Management
- `renderer.shadowMap.enabled = false` (mandatory for Intel i5-4200U / Android WebView).
- `renderer.toneMapping = THREE.ACESFilmicToneMapping`, `renderer.toneMappingExposure = 1.135` for warm highlight roll-off without clipping white curbs/chevrons or darkening midtones.
- `renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5))`.

## 3. Low-Poly Face Shading & Grounding
- Scenery uses 1 shared `THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, emissive: 0x1a2228, emissiveIntensity: 0.24 })` so every low-poly facet catches the key/fill/rim hierarchy crisply without crushing dark faces.
- Grounding uses **1 static `InstancedMesh` contact-shadow pass** (soft cool-green flat 10-gon disc, `0x1e3824`, `opacity: 0.22`, `depthWrite: false`, `y = 0.04`, shifted slightly along sun cast vector) beneath trees, grandstands, tents, barriers, tire stacks, boulders, and roadblocks — zero shadow maps, zero per-frame work.

## 4. Restrained Emissive Accents & Atmospheric Fog
- Warm amber unlit bulbs (`MeshBasicMaterial({ color: 0xffd54f })`) instanced in **1 static `InstancedMesh`** at floodlight heads and roadblock beacons — zero bloom, zero point lights.
- Built-in `THREE.Fog(skyColor, fogNear, fogFar)` with matching `scene.background` color (`0x7ec0f5`, `fogNear: 155`, `fogFar: 560`) so distant props soften smoothly into the horizon while keeping ramps, roadblocks, and braking markers crystal-clear at racing speed.
