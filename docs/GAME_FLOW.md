# GAME_FLOW — Track Racer Core Loop & States

## State Machine
```
MENU ──("Play")──▶ DRAW ──("Race!")──▶ COUNTDOWN ──(3 sec)──▶ RACE ──(Lap 3 done)──▶ FINISH
                     ▲                    ▲                                             │
                     │                    └──────────────("Race Again")─────────────────┤
                     └──────────────────────────("Draw New Track")──────────────────────┘
```

## 1. `MENU` — Title Screen *(Implemented in Phase 1)*
- **Visuals:** Track Racer inline SVG/CSS logo top-left, tagline pill (*"Draw • Race • Win!"* with star) bottom-left, `#menu-backdrop` CSS sky + SVG hills/pines/road container (swappable for a 3D car showroom in Phase 4).
- **Controls (right column, landscape-first):**
  - Large glossy yellow **Play** button → transitions to `DRAW` (which includes a **← Menu** back button).
  - Glossy blue **Settings** → opens modal with Sound On/Off toggle saved to `localStorage` (`trackracer:sound`, default on) and **Close** button.
  - Glossy blue **Help** → opens modal with 3-step guide, mobile/desktop controls, and **Close** button.
- **Out of MVP scope:** player profile, coins/shop, High Scores, Stats, accounts.

## 2. `DRAW` — 2D Canvas Mode
- **Visuals:** fullscreen dark-blue blueprint grid canvas with subtle checkered corner decorations. Top prompt: *"Draw a closed loop track"*.
- **Input:** single finger or mouse drag draws a glowing neon blue stroke. The loop auto-closes visually on release.
- **Controls:** `[Clear]` (dark slate-gray button with trash icon) resets the canvas. `[Race!]` (glossy blue button with checkered-flag icon) is enabled only when the track is valid (`>= 12` filtered points, closed loop).
- **Transition:** on `[Race!]`, convert 2D canvas coordinates to normalized 3D XZ world coordinates (scaled to `300×300` units), build the 3D road mesh, hide the 2D canvas, show the 3D canvas and HUD.

## 3. `COUNTDOWN` — 3 seconds
- **Visuals:** third-person chase camera sits behind the player car at `t = 0`, showing the player car, 3–5 AI bots lined up ahead on the grid, and the Start/Finish arch gate.
- **HUD:** large centered vertical stack `3 → 2 → 1 → GO!`.
- **Input:** steering locked until `GO!`.

## 4. `RACE` — 3D Arcade Racing
- **Camera:** defaults to smoothed third-person **chase cam**; toggleable mid-race to first-person **hood cam** via the top HUD camera button (`>= 44px` touch target, stops pointer propagation so it never steers) or the `C` key on desktop. Saved in `localStorage` (`trackracer:camera`).
- **Controls:**
  - Mobile: hold **left half** of screen = steer left, **right half** = steer right (whole screen halves are touch zones). Auto-accelerate. Two translucent arrow indicators (`<` / `>`) at the bottom-left highlight while pressed.
  - Desktop: `A`/`D` or `←`/`→` to steer, `C` to toggle camera. Auto-accelerate.
- **Physics & feel:**
  - Player car tracks `t` (`0.0 → 1.0` along the spline) and `lateralOffset` (`-roadHalfWidth → +roadHalfWidth`).
  - Off-road (`|lateralOffset| > roadHalfWidth`) cuts max speed by 40% and adds subtle camera rumble.
  - Camera rolls into turns (subtler in chase mode, stronger in hood mode) and widens FOV at top speed in both modes.
- **HUD:**
  - Top-left: `LAP 1/3`
  - Top-center: 2D mini-map of the drawn track with player and bot dots
  - Top-right: `POS 2/5` (yellow rank numeral) + camera toggle button
  - Bottom-left: translucent `<` / `>` steering indicators
  - Bottom-right: speedometer arc gauge + `KM/H`

## 5. `FINISH` — Results Overlay *(Implemented in Phase 3)*
- **Visuals:** player car coasts down while camera smoothly orbits around it; bots continue driving as ambience.
- **HUD:**
  - Golden trophy emblem (top 3) or checkered flag emblem (4th/5th, no trophy).
  - Placement ribbon (`1st PLACE!`, `2nd PLACE!`, `3rd PLACE!` in gold; `4th PLACE` / `5th PLACE` in cool blue-silver).
  - Total race time (`Total Time: mm:ss.xx`).
  - Capped 72-particle 2D canvas confetti **for top 3 finishes only** (auto-stops after 4 s, zero per-frame allocations).
  - Two buttons:
    - `[Race Again]` (glossy blue) → resets racer state only on the same track and returns to `COUNTDOWN`.
    - `[Draw New Track]` (glossy light) → disposes all race resources and returns to `DRAW`.
