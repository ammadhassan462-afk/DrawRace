# REQUIREMENTS — Environment & Performance Targets

## 1. Software & Environment
| Tool | Version |
|---|---|
| Node.js | v20+ LTS |
| Vite | `^8.3.0` |
| Three.js | `^0.187.0` |
| Capacitor | `^8.6.0` (`@capacitor/core`, `@capacitor/cli`, `@capacitor/android`) |
| Android Studio | Latest stable, with Android SDK and JDK 17+ (for `.apk` / `.aab` builds) |

## 2. Hardware / Performance Targets
| Metric | Target |
|---|---|
| Frame rate | Locked 60 FPS on mid-range Android devices |
| Draw calls | Under 30 per frame |
| Bundle size | Under 15 MB total (offline-first, zero remote URL dependencies) |

Asset requirements live in [ASSETS.md](ASSETS.md).
