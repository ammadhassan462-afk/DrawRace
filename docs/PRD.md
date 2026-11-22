# PRD — Draw Racer

## 1. Overview
**Draw Racer** is a single-player web and mobile (Android) arcade racing game where the player draws a custom race track with their finger or mouse, then immediately races in first-person 3D along that exact path against AI bots.

## 2. Target Platforms
- **Primary:** Android (wrapped via Capacitor 8.x, landscape orientation)
- **Secondary:** Mobile and desktop web browsers (Chrome, Safari)

## 3. Core Value Proposition
Zero loading screens, zero premade-level fatigue. Every 10-second finger sketch becomes a playable 3D race track instantly.

## 4. Core Features (MVP)
| Feature | Description |
|---|---|
| **2D Draw Pad** | Touch/mouse canvas with real-time path smoothing, minimum-length validation, **Clear** and **Race!** buttons |
| **Procedural 3D Track** | Converts the 2D loop into a smooth, flat 3D road ribbon with curbs, start/finish line, and ground plane |
| **First-Person Racing** | Auto-acceleration, left/right touch steering (screen halves), camera roll on turns, dynamic FOV boost |
| **AI Opponents** | 3–5 bot cars on the spline at varied speeds, sinusoidal lateral weaving, basic bump-avoidance |
| **Race Loop** | 3-2-1 countdown, 3-lap race, live position (e.g. `2nd / 5`), speedometer, lap counter, Finish screen with **Race Again** or **Draw New Track** |

## 5. Out of Scope for MVP (Post-Launch)
- Online multiplayer / leaderboards
- Complex rigid-body car physics or destructible environments
- User accounts / cloud saves

## 6. Success Criteria
- Drawing a loop and tapping **Race!** produces a glitch-free 3D road with no loading screen.
- Locked 60 FPS on mid-range Android devices (see [REQUIREMENTS.md](REQUIREMENTS.md)).
- A full race can be played from draw → finish → new track with no leaks or crashes.
- Runs fully offline; total bundle under 15 MB.

## 7. Open Questions
- Target store release (Google Play vs sideloaded APK): **TBD**
- Monetization: **TBD**
