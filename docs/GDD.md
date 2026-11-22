# GDD — Track Racer Game Design Document

> **Tagline:** *Draw • Race • Win!*

## 1. Vision
Track Racer turns a doodle into a race. The fantasy is *"I made this track, and now I'm driving it."* Sessions are short, instant, and endlessly replayable because the player authors the level every time.

## 2. Design Pillars
1. **Instant:** no loading screens, no heavy menus between drawing and racing.
2. **Player-authored:** the drawn path *is* the level; nothing is premade.
3. **Arcade-simple:** one-thumb steering, auto-acceleration, forgiving handling.
4. **Mobile-first:** every decision is checked against 60 FPS on a mid-range Android phone.

## 3. Target Audience
Casual mobile and browser players who want quick, low-commitment arcade fun. Detailed audience profile: **TBD**.

## 4. Core Loop
```
Menu → Draw a loop → Race! → 3-2-1-GO! countdown → 3 laps vs bots → Finish
         ▲                                                            │
         └────────── Draw New Track  /  Race Again (same track) ──────┘
```

## 5. Controls
| Platform | Input | Action |
|---|---|---|
| Mobile | Hold left half of screen | Steer left (bottom-left `<` indicator highlights) |
| Mobile | Hold right half of screen | Steer right (bottom-left `>` indicator highlights) |
| Mobile | Tap camera icon in top HUD (`>= 44px` target) | Toggle Chase / Hood camera |
| Desktop | `A` / `←` | Steer left |
| Desktop | `D` / `→` | Steer right |
| Desktop | `C` | Toggle Chase / Hood camera |
| All | (none) | Acceleration is automatic |

Steering is locked during the countdown until `GO!`.

## 6. Mechanics

### 6.1 Title Menu (`MENU`)
- Displays the **Track Racer** logo, tagline (*Draw • Race • Win!*), a large **Play** button (transitions to `DRAW`), **Settings** (sound on/off toggle), and **Help** (controls & quick instructions).
- Out of scope for MVP: player profile, coins/shop, High Scores, Stats, accounts.

### 6.2 Drawing (`DRAW`)
- Single pointer drag draws a glowing neon blue stroke on a dark-blue blueprint grid with subtle checkered corner accents.
- Points closer than `18px` to the previous point are ignored (smoothing).
- At least `12` filtered points are required before **Race!** is enabled.
- The loop closes automatically on release.
- **Clear** (dark slate-gray button with trash icon) resets the canvas. **Race!** (glossy blue button with checkered-flag icon) starts the race.

### 6.3 Track
- The 2D loop becomes a closed Catmull-Rom spline, scaled into roughly `300×300` world units.
- The road is a flat ribbon with red/white curbs, a checkered start/finish line + overhead arch gate at `t = 0`, and a bright daytime cartoon low-poly world (blue sky, sunlit grass, pine trees, flat mountain backdrop, tire stacks, grandstand).
- Self-intersecting or degenerate drawings: handling **TBD** (see [TDD.md](TDD.md) open issues).

### 6.4 Player Movement & Camera
- Position is expressed as spline progress `t` (0–1) plus `lateralOffset` across the road.
- The player car (blue arcade sports car with white racing stripes; placeholder primitive in Phase 2, `.glb` in Phase 4) is visible on the track and faces `-Z`.
- Speed accelerates automatically up to a max.
- Leaving the road (`|lateralOffset| > roadHalfWidth`) reduces max speed by **40%** and adds camera rumble.
- **Camera modes:**
  - **Chase Cam (default):** smoothed third-person follow behind and above the player car (`(0, 2.5, 6)` starting offset in car-local space), looking ahead along the spline. Subtle camera roll into turns.
  - **Hood Cam (toggle):** first-person view (`(0, 1.1, -0.5)` starting offset); car body mesh is hidden (or only hood shown). Stronger turn roll.
  - Mid-race toggle via top HUD camera button or `C` key; choice persisted in `localStorage` under `trackracer:camera` (default `chase`).
  - Dynamic FOV boost applies in both camera modes.

### 6.5 AI Bots
- 3–5 bots (4 in the Phase 3 build), each with a different speed and color variant.
- Move along the spline with sinusoidal lateral weaving.
- Basic bump-avoidance and a simple slowdown on contact.
- Difficulty tuning and rubber-banding: **TBD**.

### 6.6 Race Rules & Finish
- **Countdown:** 3 seconds (`3 → 2 → 1 → GO!` vertical stack) viewed from the chase camera behind the player car with bots lined up ahead under the start arch.
- **Laps:** 3 laps; a lap completes on crossing `t = 0`.
- **Live position:** shown as `POS n/total` (yellow current rank numeral).
- **Finish:** no fail state—the race always ends with a trophy, a placement ribbon (`1st PLACE!`, `2nd PLACE!`, `3rd PLACE!`, plus a non-podium variant for 4th+), total race time, capped 2D confetti for top-3 finishes only, and **Race Again** / **Draw New Track** buttons.

## 7. HUD
| Position | Element |
|---|---|
| Top-left | `LAP x/3` (yellow current lap) |
| Top-center | Mini-map of the drawn track with player and bot dots |
| Top-right | `POS n/total` (yellow rank) + camera toggle button (`>= 44px` touch target) |
| Bottom-left | Two translucent steering arrow indicators (`<` / `>`) that highlight while steering |
| Bottom-right | Speedometer arc gauge + `KM/H` readout |
| Center (countdown) | Vertical `3 → 2 → 1 → GO!` stack |

HUD text updates only when the displayed integer changes.

## 8. Progression & Meta
None in MVP. Local preferences use `trackracer:`-prefixed `localStorage` keys (e.g. `trackracer:camera`, `trackracer:sound`). Optional `localStorage` track saving is planned for Phase 4.

## 9. Post-Launch Ideas (out of MVP scope)
- Online multiplayer, High Scores, Stats, and leaderboards
- Player profiles, coins/shop, user accounts, and cloud saves
- Rigid-body car physics, destructible environments
- Boost pads (Phase 4 stretch) and extra scenery packs
