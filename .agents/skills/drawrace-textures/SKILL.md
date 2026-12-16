---
name: drawrace-textures
description: DrawRace lightweight texture resolution budgets, module-level caching, sRGB color-space, UV tiling, and low-poly material conventions for Intel i5-4200U and Android WebView.
---

# DrawRace Texture & Material Conventions

## 1. Resolution & Memory Budgets
- **Max surface texture size:** `512×512` (JPEG quality `82–85` for opaque diffuse maps). Never ship raw `1K`/`2K` textures or multi-map PBR sets (Normal/Roughness/Displacement/AO) for `MeshLambertMaterial`.
- **VRAM formula:** `width × height × 4 × 1.333` (with mipmaps) = `~1.33 MB` per `512×512` texture.

## 2. Caching, Loading & Disposal
- Load external textures **ONCE** at module scope via `THREE.TextureLoader` (relative `./assets/textures/...` paths for Capacitor offline builds).
- Never re-fetch, re-decode, or dispose module-cached textures on `Race Again` or `Draw New Track`; only dispose per-track procedural/unique textures and geometries.
- Keep procedural `CanvasTexture` fallbacks active until external images finish decoding (and in headless Node tests where `window`/`Image` is unavailable).

## 3. Color Space, Wrapping & Filtering
- Always set `tex.colorSpace = THREE.SRGBColorSpace` on diffuse color textures so ACES Filmic tone mapping renders accurate midtones.
- Keep mipmapping enabled (`generateMipmaps = true`, `minFilter = THREE.LinearMipmapLinearFilter`) to eliminate road/grass shimmering at racing speed.
- Cap anisotropic filtering conservatively at `tex.anisotropy = 4` (clamped by renderer max anisotropy).
- Road ribbon: `wrapS = THREE.ClampToEdgeWrapping`, `wrapT = THREE.RepeatWrapping` (`tileLen = 28u` to match dashed lane spacing cleanly).
- Meadow grass ground: `wrapS = THREE.RepeatWrapping`, `wrapT = THREE.RepeatWrapping`, `repeat = Math.round(CONFIG.groundSize / 34)` (large enough tile scale to avoid obvious grid repetition).

## 4. Visual Identity Boundaries
- Apply subtle textures only to **Road Asphalt** and **Meadow Grass** where they add depth without breaking low-poly arcade readability.
- Keep cars, ramps, roadblocks, chevrons, braking markers, boost pads, curbs, and instanced low-poly scenery **vertex-colored** (1 shared `MeshLambertMaterial({ vertexColors: true, flatShading: true })`) so gameplay hazards and silhouettes stay unmistakable.
