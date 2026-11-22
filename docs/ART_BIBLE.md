# ART BIBLE — Draw Racer

> Direction below comes from the PRD, GAME_FLOW and asset manifest. Items marked **TBD** still need decisions.

## 1. Visual Pillars
1. **Readable speed:** the ground and road must make motion obvious at a glance.
2. **Low-poly, lightweight:** every asset serves the 60 FPS mobile budget.
3. **Neon blueprint → arcade 3D:** the draw screen feels like a glowing sketchpad; the race feels like a bright arcade track.

## 2. Draw Screen (2D)
- Fullscreen blueprint / dark-grid canvas.
- Glowing neon stroke for the drawn path, auto-closing on release.
- Minimal prompt at top: *"Draw a closed loop track"*.
- Two clear buttons: **Clear** and **Race!** (disabled state when the track is invalid).

## 3. Race Scene (3D)
| Element | Direction |
|---|---|
| Road | Flat ribbon, dark asphalt, dashed center line |
| Curbs | Red/white striped edges |
| Start/finish | Black-and-white checkered strip at `t = 0`; overhead arch (Phase 4) |
| Ground | Subtle grass or stylized grid, never plain, so speed reads |
| Sky and depth | Sky color + fog; `HemisphereLight` + `DirectionalLight` (no shadows) |
| Bots | Low-poly arcade cars, one shared model recolored per bot |
| Cockpit | Optional low-poly hood and wheel at the bottom of the first-person view |
| Scenery | Trees, cones, billboards via instancing (Phase 4) |
| Boost pads | Glowing neon chevrons (Phase 4) |

## 4. HUD & UI
- Minimal overlays, high contrast, large countdown numerals.
- Top-left lap, top-right position, bottom-right speed, top-center mini-map.
- Translucent steering-zone indicators on mobile.
- Icons as SVG: clear, play, restart.
- Respect device safe areas (notches, rounded corners).

## 5. Technical Art Constraints
- Models under 1,500 tris (scenery under 300), single material/texture each.
- Textures power-of-2: 512 for road/ground, 256 for small decals.
- No real-time shadows.
- Draw calls under 30 per frame.

## 6. Open Art Decisions (TBD)
- Color palette (neon hues, sky, asphalt tint)
- Typography for HUD
- Car design and bot color variants
- App icon and splash concept
