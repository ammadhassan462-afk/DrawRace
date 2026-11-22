# REQUIREMENTS — Environment & Performance Targets

## 1. Software & Environment
*Verified against official Capacitor 8 documentation (Node.js, JDK, Android Studio, Gradle, AGP, and Android SDK targets).*

| Tool | Version |
|---|---|
| Node.js | **v22+ LTS** (Capacitor 8 CLI enforces `>=22.0.0`) |
| Vite | `^8.0.0` |
| Three.js | `^0.187.0` |
| Capacitor | `^8.0.0` (`@capacitor/core`, `@capacitor/cli`, `@capacitor/android`) |
| JDK | **JDK 21** (recommended for AGP 8.13.x and Android SDK 36) |
| Android Studio | **Android Studio Otter (2025.2.1)+** |
| Android Gradle Plugin (AGP) | `8.13.0` |
| Gradle Wrapper | `8.14.3` |
| Android SDK | `minSdk 24` (Android 7.0), `compileSdk` / `targetSdk 36` (Android 16) |

## 2. Hardware / Performance Targets
| Metric | Target |
|---|---|
| Frame rate | Locked 60 FPS on mid-range Android devices |
| Draw calls | Under 30 per frame |
| Bundle size | Under 15 MB total (offline-first, zero remote URL dependencies) |

Asset requirements live in [ASSETS.md](ASSETS.md).
