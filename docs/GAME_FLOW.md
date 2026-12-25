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
  - Glossy blue **Garage** (`Lv. X` pill, Stage 10) → opens Driver Profile & Garage modal showing level, XP bar, races/wins/podiums/best lap, and 8 cosmetic car paint liveries (unlocked automatically via XP levels; saved locally in `trackracer:profile`).
  - Glossy blue **Settings** → opens modal with Sound On/Off toggle saved to `localStorage` (`trackracer:sound`, default on) and **Close** button.
  - Glossy blue **Help** → opens modal with 3-step guide, mobile/desktop controls, and **Close** button.
- **Out of MVP scope:** player profile, coins/shop, High Scores, Stats, accounts.

## 2. `DRAW` — 2D Canvas Mode
- **Visuals:** fullscreen dark-blue blueprint grid canvas with subtle checkered corner decorations. Top prompt: *"Draw a closed loop track"*.
- **Input:** single finger or mouse drag draws a glowing neon blue stroke. The loop auto-closes visually on release.
- **Controls:** `[Clear]` (dark slate-gray button with trash icon) resets the canvas. Difficulty selector (`Easy / Medium / Hard / Elite`) defaults to `Medium`. When valid, a compact **Track Identity** preview (`Speedway` / `Flowing Circuit` / `Technical Circuit` / `Chicane Sprint`, length, corner count, and character description) appears unobtrusively without blocking drawing. `[Race!]` (glossy blue button with checkered-flag icon) is enabled only when the track is valid (`>= 12` filtered points, closed loop).
- **Transition:** on `[Race!]`, convert 2D canvas coordinates to normalized 3D XZ world coordinates (scaled to `300×300` units), build the 3D road mesh, hide the 2D canvas, show the 3D canvas and HUD.

## 3. `COUNTDOWN` — 3 seconds
- **Visuals:** third-person chase camera sits behind the player car at `t = 0`, showing the player car, 3–5 AI bots lined up ahead on the grid, and the Start/Finish arch gate.
- **HUD:** large centered vertical stack `3 → 2 → 1 → GO!`.
- **Input:** steering locked until `GO!`.

## 4. `RACE` — 3D Arcade Racing
- **Camera:** defaults to smoothed third-person **chase cam** following the car's world position & heading; toggleable mid-race to first-person **hood cam** via the top HUD camera button (`>= 48px`, stops pointer propagation) or `C` key. Saved in `localStorage` (`trackracer:camera`). Reversing never flips the camera.
- **Controls (unified keyboard + multi-touch input state):**
  - Mobile: bottom-left `<` / `>` buttons (`>= 72px`) to steer; bottom-right **GAS** (`>= 88px`) and **BRK/REV** (`>= 72px`) pedals (multi-touch via per-button `pointerId`, no half-screen zones).
  - Desktop: `W`/`↑` Gas, `S`/`↓` Brake/Reverse, `A`/`D` or `←`/`→` Steer, `C` Camera toggle.
- **Physics & feel:**
  - Free-roam world XZ player physics (`x, z, yaw, speed`) with gradual acceleration, braking, reverse (`25%` max), coasting drag, and grip-based lateral velocity. No auto-steering or invisible walls.
  - Off-road beyond `roadHalfWidth + curbWidth` smoothly ramps speed cap to `~0.45×` and reduces grip, with subtle camera rumble.
  - Windowed nearest-point spline query drives off-road blend, monotonic lap progress (rejecting implausible jumps & reverse lap farming), ranking, minimap, and wrong-way warning.
- **HUD:**
  - Top-left: small `✕` exit button + `LAP 1/3`
  - Top-center: 2D mini-map of the drawn track with player (real XZ) and 4 bot dots (+ `WRONG WAY!` pill when needed)
  - Top-right: `POS 2/5` (yellow rank numeral) + camera toggle button
  - Bottom-left: multi-touch `<` / `>` steer buttons
  - Bottom-right: enlarged speedometer (`KM/H` + smooth needle + `R` reverse badge) placed directly left of the Brake & Gas pedals.

## 5. `FINISH` — Results Overlay *(Upgraded in Stage 9)*
- **Finish-Line Moment:** Upon valid 3-lap completion (strictly monotonic, forward crossing), active-race HUD hides immediately, player car coasts smoothly to a stop while the orbit camera sweeps around it, a brief `0.90s` celebratory `FINISH!` banner + spark burst + subtle camera punch plays, and finished AI bots coast smoothly to a halt (excluded from active traffic/collisions).
- **Results Screen:**
  - Golden trophy emblem (top 3) or checkered flag emblem (4th/5th, no trophy) + **WIN / PODIUM / FINISHED** status badge + selected **Difficulty** badge (`Easy` / `Medium` / `Hard` / `Elite`) + placement ribbon.
  - **Standings:** all 5 racers with locked finishing order, color swatch, name (`You` + AI color & personality), completed laps, and finish time / gap to leader (trailing bots update live if they finish after the player).
  - **Race Stats:** strictly measured Total Time, Best Lap, Avg Lap, Lap Splits (`L1–L3`), Boosts (`count` + duration), Collisions, and Recoveries.
  - Capped 72-particle 2D canvas confetti **for top 3 finishes only** (auto-stops after 4 s, zero per-frame allocations).
  - Three guarded action buttons:
    - `[Race Again]` (glossy blue) → resets all race/tracker/bot state on the same track & difficulty and returns to `COUNTDOWN`.
    - `[Draw New Track]` (glossy light) → disposes all race resources and returns to `DRAW`.
    - `[Main Menu]` (glossy secondary) → disposes all race resources and returns to `MENU`.
