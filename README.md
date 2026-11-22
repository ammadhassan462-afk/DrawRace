# Track Racer

> Draw • Race • Win!

**Track Racer** is a single-player web and Android arcade racing game. The player sketches a closed loop on a 2D canvas, and the game instantly turns it into a bright low-poly 3D race track against AI bots, with a third-person chase camera (default) and an on-the-fly first-person hood camera toggle.

| | |
|---|---|
| **Genre** | Arcade racing |
| **Players** | Single-player |
| **Primary platform** | Android (Capacitor 8.x, landscape) |
| **Secondary platform** | Mobile and desktop browsers (Chrome, Safari) |
| **Engine** | Three.js, Vite, vanilla JavaScript |
| **Status** | Phase 1 complete (2D draw pad) |

## Why it's different
Zero loading screens and zero premade-level fatigue. Every 10-second sketch becomes a playable track.

## Quick start
```bash
npm install
npm run dev        # develop in Chrome
npm run build      # outputs dist/ for Capacitor
```
Android packaging steps are in [`docs/PHASES.md`](docs/PHASES.md) (Phase 5).

## Controls
| Platform | Steer | Camera | Accelerate |
|---|---|---|---|
| Mobile | Hold left or right half of the screen (bottom-left arrow indicators highlight on press) | Top HUD camera toggle button | Automatic |
| Desktop | `A` / `D` or `←` / `→` | `C` key or top HUD button | Automatic |

## Documentation
| Doc | Purpose |
|---|---|
| [`AGENTS.md`](AGENTS.md) | Rules and stack for AI coding agents (read first) |
| [`docs/PRD.md`](docs/PRD.md) | Product requirements and scope |
| [`docs/GDD.md`](docs/GDD.md) | Game design: loop, mechanics, HUD |
| [`docs/GAME_FLOW.md`](docs/GAME_FLOW.md) | State machine and per-state behavior |
| [`docs/TDD.md`](docs/TDD.md) | Technical design: architecture, track pipeline, performance |
| [`docs/RULES.md`](docs/RULES.md) | Non-negotiable coding and performance guardrails |
| [`docs/PHASES.md`](docs/PHASES.md) | Development roadmap with exit criteria |
| [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md) | Software versions and performance targets |
| [`docs/ASSETS.md`](docs/ASSETS.md) | Full asset manifest (models, textures, UI, audio) |
| [`docs/ART_BIBLE.md`](docs/ART_BIBLE.md) | Visual direction and color palette |
| [`docs/AUDIO.md`](docs/AUDIO.md) | Sound design and Web Audio plan |
| [`docs/CHANGELOG.md`](docs/CHANGELOG.md) | Version history |

## Project structure
```
DrawRace/
├── index.html          # Fullscreen canvas container + HUD overlays
├── style.css           # 100vw/100vh, touch-action: none, safe-area padding
├── vite.config.js      # base: './' (required for Capacitor offline)
└── src/
    ├── main.js         # State machine: MENU → DRAW → COUNTDOWN → RACE → FINISH
    ├── menu.js         # Title menu, Settings (sound on/off), Help
    ├── drawPad.js      # 2D pointer capture, filtering, loop validation
    ├── trackBuilder.js # CatmullRomCurve3 → flat ribbon BufferGeometry
    ├── cameraRig.js    # Chase cam (default) & hood cam toggle, smoothing, roll/FOV
    ├── raceScene.js    # Renderer, lighting, player car, spline movement, steering
    ├── bots.js         # AI pool, spline progress, weaving, bump checks
    └── audio.js        # Web Audio: engine, beeps, SFX
```
