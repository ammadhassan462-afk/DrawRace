# GDD — Game Design Document

## 1. Vision
Draw Racer turns a doodle into a race. The fantasy is *"I made this track, and now I'm driving it."* Sessions are short, instant, and endlessly replayable because the player authors the level every time.

## 2. Design Pillars
1. **Instant:** no loading screens, no menus between drawing and racing.
2. **Player-authored:** the drawn path *is* the level; nothing is premade.
3. **Arcade-simple:** one-thumb steering, auto-acceleration, forgiving handling.
4. **Mobile-first:** every decision is checked against 60 FPS on a mid-range Android phone.

## 3. Target Audience
Casual mobile and browser players who want quick, low-commitment arcade fun. Detailed audience profile: **TBD**.

## 4. Core Loop
```
Draw a loop → Race! → 3-2-1 countdown → 3 laps vs bots → Finish
      ▲                                                     │
      └──── Draw New Track  /  Race Again (same track) ─────┘
```

## 5. Controls
| Platform | Input | Action |
|---|---|---|
| Mobile | Hold left half of screen | Steer left |
| Mobile | Hold right half of screen | Steer right |
| Desktop | `A` / `←` | Steer left |
| Desktop | `D` / `→` | Steer right |
| All | (none) | Acceleration is automatic |

Steering is locked during the countdown until `GO!`.

## 6. Mechanics

### 6.1 Drawing
- Single pointer drag draws a glowing neon stroke on a blueprint grid.
- Points closer than `18px` to the previous point are ignored (smoothing).
- At least `12` filtered points are required before **Race!** is enabled.
- The loop closes automatically on release.
- **Clear** resets the canvas.

### 6.2 Track
- The 2D loop becomes a closed Catmull-Rom spline, scaled into roughly `300×300` world units.
- The road is a flat ribbon with curbs, a checkered start/finish line at `t = 0`, and a ground plane.
- Self-intersecting or degenerate drawings: handling **TBD** (see [TDD.md](TDD.md) open issues).

### 6.3 Player Movement
- Position is expressed as spline progress `t` (0–1) plus `lateralOffset` across the road.
- Speed accelerates automatically up to a max.
- Leaving the road (`|lateralOffset| > roadHalfWidth`) reduces max speed by **40%** and adds camera rumble.
- Camera rolls into turns; FOV widens as speed rises.

### 6.4 AI Bots
- 3–5 bots (4 in the Phase 3 build), each with a different speed.
- Move along the spline with sinusoidal lateral weaving.
- Basic bump-avoidance and a simple slowdown on contact.
- Difficulty tuning and rubber-banding: **TBD**.

### 6.5 Race Rules
- 3-2-1-GO countdown (3 seconds).
- 3 laps; a lap completes on crossing `t = 0`.
- Live position shown as `n / total`.
- No fail state: the race always ends in a placement (1st through last) and total time.

## 7. HUD
| Position | Element |
|---|---|
| Top-left | `LAP x/3` |
| Top-right | `POS n/total` |
| Bottom-right | Speed in `KM/H` |
| Top-center | Mini-map of the drawn track with player and bot dots |
| Center (countdown) | `3 → 2 → 1 → GO!` |

HUD text updates only when the displayed integer changes.

## 8. Progression & Meta
None in MVP. Optional localStorage track saving is planned for Phase 4.

## 9. Post-Launch Ideas (out of MVP scope)
- Online multiplayer and leaderboards
- Rigid-body car physics, destructible environments
- User accounts and cloud saves
- Boost pads (Phase 4 stretch) and scenery packs
