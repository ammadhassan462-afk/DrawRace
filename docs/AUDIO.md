# AUDIO — Track Racer Sound Design & Implementation

## 1. Approach
Procedural-first via the **Web Audio API** to keep the bundle small. Authored `.ogg` / `.mp3` files are optional replacements in Phase 4.

## 2. Sound List
| Sound | Trigger | Notes |
|---|---|---|
| Countdown beep | 3-2-1-GO | Easy to synthesize with an oscillator |
| Engine loop | Race active | Pitch-shifted continuously by current speed (procedural engine hum) |
| Collision bump | Hitting a bot or road edge | Short impact thud, under 0.3 s |
| Lap complete | Crossing `t = 0` | Crisp chime |
| Race finish | Final lap complete | Short victory/finish jingle |
| Boost *(Phase 4)* | Boost pad | Boost SFX |

Planned file names if authored: `countdown_beep.ogg`, `engine_loop.ogg`, `collision_bump.ogg`, `lap_complete.ogg`, `race_finish.ogg`.

## 3. Implementation Rules
- Create/resume the `AudioContext` **only inside the first user tap** (**Race!**) to satisfy mobile autoplay policy.
- All audio lives in `src/audio.js`.
- Keep total bundle under 15 MB; prefer synthesis or small `.ogg` files.
- Music: **TBD** (not in MVP scope).
- Mixing levels and mute/volume setting: **TBD**.
