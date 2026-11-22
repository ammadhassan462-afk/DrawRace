# Draw Racer

> Draw a track with your finger. Race it in 3D. Seconds later.

**Draw Racer** is a single-player web and Android arcade racing game. The player sketches a closed loop on a 2D canvas, and the game instantly turns it into a 3D road and drops them into a first-person race against AI bots.

| | |
|---|---|
| **Genre** | Arcade racing |
| **Players** | Single-player |
| **Primary platform** | Android (Capacitor 8.x, landscape) |
| **Secondary platform** | Mobile and desktop browsers (Chrome, Safari) |
| **Engine** | Three.js, Vite, vanilla JavaScript |
| **Status** | Pre-production (Phase 0) |

## Why it's different
Zero loading screens and zero premade-level fatigue. Every 10-second sketch becomes a playable track.

## Quick start
```bash
npm create vite@latest draw-racer -- --template vanilla
cd draw-racer
npm install three
npm run dev        # develop in Chrome
npm run build      # outputs dist/ for Capacitor
```
Android packaging steps are in [`docs/PHASES.md`](docs/PHASES.md) (Phase 5).

## Controls
| Platform | Steer | Accelerate |
|---|---|---|
| Mobile | Hold left or right half of the screen | Automatic |
| Desktop | `A` / `D` or `←` / `→` | Automatic |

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
| [`docs/ART_BIBLE.md`](docs/ART_BIBLE.md) | Visual direction |
| [`docs/AUDIO.md`](docs/AUDIO.md) | Sound design and Web Audio plan |
| [`docs/CHANGELOG.md`](docs/CHANGELOG.md) | Version history |

## Project structure
```
draw-racer/
├── index.html          # Fullscreen canvas container + HUD overlays
├── style.css           # 100vw/100vh, touch-action: none, safe-area padding
├── vite.config.js      # base: './' (required for Capacitor offline)
└── src/
    ├── main.js         # State machine: DRAW → COUNTDOWN → RACE → FINISH
    ├── drawPad.js      # 2D pointer capture, filtering, loop validation
    ├── trackBuilder.js # CatmullRomCurve3 → flat ribbon BufferGeometry
    ├── raceScene.js    # Renderer, lighting, FP camera, player, steering
    ├── bots.js         # AI pool, spline progress, weaving, bump checks
    └── audio.js        # Web Audio: engine, beeps, SFX
```
