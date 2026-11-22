# Changelog

All notable changes to Draw Racer are documented here.
Format based on [Keep a Changelog](https://keepachangelog.com/); versioning follows [SemVer](https://semver.org/).

## [Unreleased]
### Added
- Project documentation set: README, AGENTS, PRD, GDD, TDD, GAME_FLOW, RULES, PHASES, REQUIREMENTS, ASSETS, ART_BIBLE, AUDIO.
- **Phase 0 (Workspace Setup):** Reorganized workspace root with `docs/`, `public/assets/` (kebab-case subfolders), asset inventory in `docs/ASSETS.md`, Vite 8.x + Three.js (`^0.187.0`) scaffold, `vite.config.js` (`base: './'`), `.gitignore`, `src/` module stubs, and Git initialization.
- **Phase 1 (2D Draw Pad):** Fullscreen `100vw/100vh` blueprint-grid `<canvas>` with `touch-action: none` and safe-area padding (`index.html`, `style.css`); pointer-event drawing (`src/drawPad.js`) with `18px` point filtering, DPR capped at `1.5`, smooth glowing neon stroke, auto-close on `pointerup`, closed-loop validation (`>= 12` filtered points), `[Clear]` and `[Race!]` controls, and `DRAW`-state placeholder logging of normalized 300×300 XZ points (`src/main.js`).

### Planned
- Phase 2: 3D track builder and first-person driving.
- See [PHASES.md](PHASES.md) for the full roadmap.
