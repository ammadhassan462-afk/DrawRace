# PRD — Track Racer

> **Tagline:** *Draw • Race • Win!*

## 1. Overview
**Track Racer** is a single-player web and mobile (Android) arcade racing game where the player draws a custom race track with their finger or mouse, then immediately races along that exact path in a bright low-poly 3D world against AI bots—defaulting to a third-person chase camera with a one-tap first-person hood camera toggle.

## 2. Target Platforms
- **Primary:** Android (wrapped via Capacitor 8.x, landscape orientation)
- **Secondary:** Mobile and desktop web browsers (Chrome, Safari)

## 3. Core Value Proposition
Zero loading screens, zero premade-level fatigue. Every 10-second finger sketch becomes a playable 3D race track instantly.

## 4. Core Features (MVP)
| Feature | Description |
|---|---|
| **Title Menu** | Track Racer logo, tagline (*Draw • Race • Win!*), prominent **Play** button (enters Draw Pad), **Settings** (sound on/off), and **Help** overlay |
| **2D Draw Pad** | Dark-blue blueprint grid with checkered corner accents, glowing neon blue stroke, 18px smoothing, minimum-length validation, **Clear** and **Race!** buttons |
| **Procedural 3D Track** | Converts the 2D loop into a smooth, flat 3D road ribbon with red/white curbs, start/finish line + arch, and bright daytime ground/sky |
| **Chase & Hood Racing** | Visible player car, third-person chase camera by default with mid-race toggle to first-person hood camera (top HUD button or `C` key, persisted in `localStorage`), manual gas/brake/reverse pedals & steering (`W`/`S`/`A`/`D` or arrows on desktop; multi-touch bottom-left steer arrows + bottom-right Gas/Brake pedals on mobile), free-roam off-road grass driving, camera roll from yaw rate, and dynamic FOV boost |
| **AI Opponents** | 3–5 bot cars on the spline at varied speeds, sinusoidal lateral weaving, basic bump-avoidance |
| **Race Loop** | 3-2-1-GO! vertical countdown over the starting grid, 3-lap race, live position (`POS 2/5`), mini-map, speedometer arc, lap counter, and Finish screen with trophy, placement ribbon (podium & non-podium variants), total time, top-3 confetti, **Race Again**, and **Draw New Track** |

## 5. Out of Scope for MVP (Post-Launch)
- Player profile / user accounts / cloud saves
- Coins, virtual currency, or in-game shop
- High Scores / leaderboards / Stats screens
- Online multiplayer
- Complex rigid-body car physics or destructible environments

## 6. Success Criteria
- Drawing a loop and tapping **Race!** produces a glitch-free 3D road with no loading screen.
- Locked 60 FPS on mid-range Android devices (see [REQUIREMENTS.md](REQUIREMENTS.md)).
- A full race can be played from menu → draw → finish → new track with no leaks or crashes.
- Runs fully offline; total bundle under 15 MB.

## 7. Open Questions
- Target store release (Google Play vs sideloaded APK): **TBD**
- Monetization: **TBD**
