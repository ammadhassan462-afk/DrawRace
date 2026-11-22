# GAME_FLOW — Core Loop & States

## State Machine
```
DRAW ──("Race!" tapped)──▶ COUNTDOWN ──(3 sec)──▶ RACE ──(Lap 3 done)──▶ FINISH
  ▲                            ▲                                            │
  │                            └──────────("Race Again" tapped)─────────────┤
  └─────────────────────("Draw New Track" tapped)───────────────────────────┘
```

## 1. `DRAW` — 2D Canvas Mode
- **Visuals:** fullscreen blueprint / dark-grid canvas. Top prompt: *"Draw a closed loop track"*.
- **Input:** single finger or mouse drag draws a glowing neon stroke. The loop auto-closes visually on release.
- **Controls:** `[Clear]` resets the canvas. `[Race!]` is enabled only when the track is valid.
- **Transition:** on `[Race!]`, convert 2D canvas coordinates to normalized 3D XZ world coordinates (scaled to e.g. `300×300` units), build the 3D road mesh, hide the 2D canvas, show the 3D canvas and HUD.

## 2. `COUNTDOWN` — 3 seconds
- **Visuals:** player camera sits at `t = 0` looking down the start straight. 3–5 AI bots lined up slightly ahead or beside.
- **HUD:** large centered `3 → 2 → 1 → GO!`.
- **Input:** steering locked until `GO!`.

## 3. `RACE` — First-Person 3D
- **Controls**
  - Mobile: hold left half = steer left, right half = steer right. Auto-accelerate.
  - Desktop: `A`/`D` or arrow keys.
- **Physics & feel**
  - Player tracks `t` (`0.0 → 1.0` along the spline) and `lateralOffset` (`-roadHalfWidth → +roadHalfWidth`).
  - Off-road (`|lateralOffset| > roadHalfWidth`) cuts max speed by 40% and adds subtle camera rumble.
  - Camera rolls slightly into turns and widens FOV at top speed.
- **HUD:** top-left `LAP 1/3` · top-right `POS 2/5` · bottom-right `KM/H` · top-center mini-map of the drawn track with player and bot dots.

## 4. `FINISH` — Results Overlay
- **Visuals:** camera switches to a slow orbit or coast-down.
- **HUD:** final placement (`1ST PLACE!`), total race time, and two buttons:
  - `[Race Again]` → `COUNTDOWN` on the same track.
  - `[Draw New Track]` → `DRAW`; disposes the old track.
