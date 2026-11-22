# Phase 3.6 — Arcade Physics Research & Audit

> **Scope:** Research and analysis only. No gameplay code or configs were modified.
> **Playtest Anchor Note:** The prompt's `[list what felt wrong]` placeholder was left unfilled, so this audit is anchored to the concrete driving-feel limitations observed directly in our Phase 3.5 implementation (`src/playerPhysics.js`, `src/config.js`, `src/raceScene.js`, `src/cameraRig.js`). Priorities below can be re-ordered once you add specific playtest notes.

---

## 1. Executive Summary

Our Phase 3.5 free-roam arcade model in [`src/playerPhysics.js`](../src/playerPhysics.js) already solves the biggest structural issues (manual world-XZ steering, no invisible walls, frame-rate independence within `0.36%`, anti-exploit lap tracking, and 10 draw calls). However, compared against **SuperTuxKart (STK)**'s arcade handling principles, our current feel has five clear gaps:

1. **No yaw inertia or self-centering:** Heading angular velocity responds directly to `steerValue` with symmetric turn-in/release smoothing, making corners feel slightly "on rails" or twitchy rather than weighty.
2. **Uniform lateral grip (no controlled high-speed slide):** Lateral velocity always decays at a fixed exponential rate regardless of lateral load, so aggressive turns never break into a controllable, recoverable arcade slide—nor is there visual body slip separate from travel direction.
3. **Flat braking & linear coasting:** Braking is constant rather than progressive, coasting uses flat linear drag instead of speed-proportional air resistance + low-speed stop, and forward recovery from reverse lacks STK's snappy "unstuck" punch.
4. **No brake-into-corner or cornering-scrub interaction:** Braking while turning does not tighten rotation or load lateral slip, and full-lock turns at top speed bleed zero forward momentum.
5. **Single-rate off-road cap bleed:** Our smooth curb-zone ramp is already solid, but briefly clipping grass immediately applies full off-road deceleration rather than a brief grace fade-in.

**Core recommendation:** Keep `src/playerPhysics.js` as a **pure, Three.js-free world-XZ arcade module** (zero rigid-body or suspension engine). Upgrade it in small, testable stages: **(1) Steering inertia & turn-radius curve + progressive braking/drag**, **(2) Grip-budget lateral slip & recoverable arcade sliding (with visual slip yaw)**, **(3) Terrain fade-in & cornering scrub**, backed by a deterministic headless Node test suite and a dev-only live tuning panel.

---

## 2. SuperTuxKart Source Files Investigated

All findings below are **Verified from SuperTuxKart source** (`https://github.com/supertuxkart/stk-code`, `master` branch):

| Source File | Key Functions Inspected | Relevance to Track Racer |
|---|---|---|
| [`src/karts/kart.cpp`](https://github.com/supertuxkart/stk-code/blob/master/src/karts/kart.cpp) | `Kart::getTimeFullSteer`, `Kart::getMaxSteerAngle`, `Kart::getActualWheelForce`, `Kart::applyAirFriction`, `Kart::updateEnginePowerAndBrakes`, `Kart::updatePhysics`, `Kart::updateSliding` | Engine force curve, speed-dependent turn radius, progressive braking, reverse recovery, terrain slowdown trigger |
| [`src/karts/skidding.cpp`](https://github.com/supertuxkart/stk-code/blob/master/src/karts/skidding.cpp) | `Skidding::updateSteering`, `Skidding::getSteeringWhenSkidding`, `Skidding::update` | Controlled drift state machine, steering remapping during slide, visual body rotation decoupled from physics heading |
| [`src/karts/max_speed.cpp`](https://github.com/supertuxkart/stk-code/blob/master/src/karts/max_speed.cpp) | `MaxSpeed::setSlowdown`, `MaxSpeed::SpeedDecrease::update`, `MaxSpeed::update` | Layered speed-cap modifiers with smooth fade-in duration so brief off-road clips feel forgiving |
| [`src/physics/btKart.cpp`](https://github.com/supertuxkart/stk-code/blob/master/src/physics/btKart.cpp) | `btKart::updateVehicle`, `btKart::updateFriction`, `btKart::adjustSpeed`, `btKart::setSliding` | Friction-circle traction budget (forward + lateral impulse clamped by max grip), velocity capping, **Bullet wheel/suspension mechanics (not applicable)** |
| [`src/karts/kart_properties.cpp`](https://github.com/supertuxkart/stk-code/blob/master/src/karts/kart_properties.cpp) | `KartProperties::getEnginePower`, `KartProperties::getFrictionKartFriction`, turn-radius & steer-time tables | Data-driven interpolation curves for speed-to-turn-radius and steering ramp time |

---

## 3. SuperTuxKart Physics Concepts Discovered

### A. Acceleration
- **Verified from STK source:** Engine drive force in `Kart::getActualWheelForce` uses speed-band multipliers (virtual gears) so low-speed launch has stronger thrust than high-speed cruising. `Kart::applyAirFriction` then subtracts a sub-quadratic aerodynamic drag proportional to $|v|^{1.5}$ (intentionally softer than $v^2$ so high-speed boosts remain effective). Finally, `MaxSpeed::update` and `btKart::adjustSpeed` enforce a smooth, layered top-speed ceiling.
- **Why it affects feel:** Strong low-speed pull makes launches and corner exits feel energetic, while nonlinear air drag naturally tapers speed into the ceiling instead of hitting a flat wall.

### B. Steering
- **Verified from STK source:** Instead of a raw yaw rate, `Kart::getMaxSteerAngle` defines a **minimum turn radius as an interpolated function of speed** (tight radius at low speed, wider radius at high speed) and converts it to wheel angle. `Kart::getTimeFullSteer` ramps steering input over time rather than snapping instantly.
- **Why it affects feel:** Thinking in *turn radius vs. speed* makes corners predictable across different track sizes: you can navigate hairpins cleanly at mid-speed without feeling twitchy on high-speed straights.

### C. Grip and Lateral Movement
- **Verified from STK source:** In `btKart::updateFriction`, each wheel computes a forward impulse and a lateral impulse, then tests their combined magnitude against a circular traction limit (`impulse² > maxGrip²`). When combined demand exceeds available grip, both impulses are scaled down proportionally so the vehicle begins to slide rather than rail-tracking.
- **Not applicable (Bullet/wheel-specific):** Per-wheel raycast suspension force (`updateSuspension`), 4-wheel contact normal slope sliding (`Kart::updateSliding`), and downward stability impulses (`btKart::updateVehicle` L493–500) depend on Bullet 3D rigid-body suspension and are **not applicable** to our flat XZ ribbon road.

### D. Sliding and Skidding
- **Verified from STK source:** `Skidding::update` and `Skidding::updateSteering` implement an explicit drift state machine (`SKID_NONE → ACCUMULATE → BREAK`) that (1) only activates above a minimum forward speed, (2) remaps steering into a wider-or-tighter arc around the slide direction so the player can modulate the curve without spinning out, (3) applies a **separate visual yaw rotation** to the rendered car mesh so the car visibly points into the turn more than its travel vector, and (4) smoothly decays visual rotation back to zero on exit.
- **Why it affects feel:** Arcade players want the *sensation* of drifting (tail swinging out, controllable arc, clean exit) without realistic snap-oversteer spins. Decoupling a small visual slip angle from the core heading + clamping lateral slip delivers that feel reliably on mobile touch controls.

### E. Braking and Reverse
- **Verified from STK source:** In `Kart::updateEnginePowerAndBrakes`:
  - Holding brake while moving forward applies **progressive braking** that strengthens the longer brake is held (`1 + brakeDuration × rampRate`).
  - Transitioning to reverse happens cleanly at zero speed and caps reverse at a fraction of current max speed.
  - Pressing throttle while moving backward applies a **strong forward recovery multiplier** (5× engine force in STK) so players recover instantly after reversing.
  - When neither gas nor brake is held, the car coasts smoothly under air drag at speed, then applies gentle parking friction at very low speed (`< 5` units) so it comes to a crisp halt instead of creeping forever.

### F. Surface Behavior
- **Verified from STK source:** In `Kart::handleMaterialGFX` / `MaxSpeed::setSlowdown` + `SpeedDecrease::update`, off-road terrain registers a slowdown category with a **fade-in duration**. The effective max speed fraction eases down linearly over the fade-in window rather than dropping instantaneously.
- **Why it affects feel:** Clipping the edge of grass for 0.2 seconds doesn't punish the player harshly, while staying on grass smoothly enforces the full off-road penalty.

### G. Vehicle Inertia and Rotation
- **Verified from STK source:** STK's chassis carries real angular momentum in Bullet (with damping) and overlays a smoothed visual yaw during slides. Thus, vehicle heading, travel velocity, and visual body angle can differ slightly during hard maneuvers and converge smoothly on straights.
- **Not applicable:** Bullet's 3D pitch/roll chassis torque solver and airborne tumbling are **not applicable** to our 2D-plane XZ racer.

---

## 4. Current Implementation Analysis (`Observed in our code`)

Inspecting [`src/playerPhysics.js`](../src/playerPhysics.js), [`src/config.js`](../src/config.js), [`src/raceScene.js`](../src/raceScene.js), and [`src/cameraRig.js`](../src/cameraRig.js):

- **Longitudinal movement:** `stepPlayerPhysics` uses a parabolic taper `accelRate * (1 - accelTaper * ratio²)` up to `effectiveMaxSpeed`, flat `brakeDecel = 48`, reverse below `1.2` up to `-11`, and flat linear `coastDrag = 9.5`. Works cleanly and is frame-rate independent (`0.357%` spread across 30/60/144 Hz).
- **Steering:** Exponentially smoothed `steerValue` (`steerSmoothing = 14`, same rate for turn-in and release) drives an algebraic `yawRate = -steerValue * steerDir * computeYawRate(absSpeed, offRoadFactor)`. There is **no angular inertia** (`yawRate` stops as soon as `steerValue` decays) and no faster self-centering.
- **Lateral grip:** Velocity is decomposed into forward (`vForward`) and lateral (`vLateral`) along the car's heading; `vLateral *= Math.exp(-grip * dt)` with `grip = 11.0` on asphalt and `4.2` on grass. Because `grip` never saturates under high lateral load, the car rarely slides on asphalt and has no deliberate drift/recovery arc.
- **Off-road & Track Queries:** `computeOffRoadFactor` smoothly ramps `0 → 1` across `[roadHalfWidth, roadHalfWidth + curbWidth]` (`11.0 → 12.7`), reducing `effectiveMaxSpeed` to `0.45×` and `grip` to `4.2`. Windowed `track.projectPointNear` (`±28` samples) runs with zero allocations and rejects jumps `> 8%` of track length.
- **Camera & Bots:** `CameraRig` follows real `(x, z)` and `yaw`, never flips in reverse, rolls from `yawRate`, and applies off-road rumble + bump shake. `BotPool` stays spline-locked with fractional lanes and world-space proximity contact.

---

## 5. Comparison Table

| System | SuperTuxKart Concept *(Verified)* | DrawRace Current Behavior *(Observed)* | Missing / Weakness | Recommendation |
|---|---|---|---|---|
| **Acceleration & Drag** | Virtual gear force bands + $v^{1.5}$ air drag + layered speed cap | Parabolic accel taper + flat linear coast drag (`9.5`) | Coasting feels linear; recovering from reverse uses normal brake decel | Add speed-proportional aero drag + low-speed settle + snappy reverse-to-forward recovery |
| **Steering** | Speed-mapped turn radius + timed steering ramp | Algebraic `yawRate(speed)` + symmetric `steerSmoothing` | No yaw inertia; release feels identical to turn-in | Add yaw angular inertia (`yawRate` integrates toward target) + faster return-to-center |
| **Grip & Lateral Slip** | Circular traction budget (fwd + lat impulse clamped by max grip) | Constant exponential lateral damping (`grip = 11` road / `4.2` grass) | Grip never saturates in aggressive high-speed corners | Add lateral-load grip saturation (smoothly eases grip when cornering force exceeds threshold) |
| **Sliding / Drifting** | Dedicated drift button + state machine + visual body rotation | No slide state; minor passive slip on grass only | High-speed hard turns feel stiff; no visual tail-out feel | Add **automatic, speed+steer-triggered controlled slide** (mobile-friendly, no extra button) + subtle visual slip yaw |
| **Braking & Reverse** | Progressive brake ramp + reverse cap + low-speed park brake | Flat `brakeDecel = 48`, reverse below `1.2`, max `-11` | Braking feels binary; no brake-to-turn-in synergy | Add progressive brake ramp + slight yaw boost when braking into corners |
| **Surface Behavior** | Terrain slowdown category with smooth fade-in time | Smoothspace curb-zone ramp (`11.0 → 12.7`) to `0.45×` cap | Clipping grass briefly triggers immediate `offRoadDecel` | Keep curb spatial ramp; add short `0.35 s` time fade-in for off-road cap |
| **Camera & Bots** | 3D Bullet rigid body + spline AI | Car-following chase/hood cam + spline-locked bots + world contact | Already clean, 10 draw calls, 0 leaks | **Keep unchanged** (only feed visual slip yaw to car mesh, not camera) |
| **Suspension / 3D Slope** | 4-wheel raycast suspension + slope normal sliding | Flat XZ road ribbon | **Not applicable** (no hills/suspension) | **Do not adopt** |

---

## 6. Systems Worth Improving vs. Systems to Leave Unchanged

### Worth Improving (Prioritized by Driving-Feel Impact)
1. **Steering inertia & asymmetric self-centering (Priority 1):** Eliminates twitchy/robotic steering feel immediately on both keyboard and mobile touch.
2. **Grip-budget lateral slip & automatic controlled sliding (Priority 2):** Adds fun, readable arcade tail-out on high-speed corners without requiring a 5th mobile touch button, while staying 100% recoverable.
3. **Progressive braking, aero coasting & reverse recovery (Priority 3):** Makes braking into hairpins predictable, coasting natural, and getting unstuck after reversing snappy.
4. **Cornering speed scrub & off-road grace fade-in (Priority 4):** Rewards smooth racing lines over full-lock mashing and forgives brief curb clips.

### Should Remain Unchanged
- **World-XZ coordinate model & no-wall off-road freedom** (already solid).
- **Windowed `track.projectPointNear` & anti-exploit `progress` model** (fast, zero-alloc, exploit-proof).
- **Spline-locked AI bots (`src/bots.js`) & world-space player-bot contact** (10 draw calls, clean racing).
- **Car-following `CameraRig` & multi-touch pedal/steer HUD layout** (verified zero overlap on `844×390` and `667×375`).

---

## 7. Proposed DrawRace Physics Architecture

Keep **`src/playerPhysics.js` as a single pure-JavaScript module with ZERO Three.js dependency** so it runs identically in the browser and in headless Node tests. Organize it into 5 small, pure internal helper functions called sequentially by `stepPlayerPhysics`:

1. `updateSteeringAndYaw(state, input, offRoad, dt)` — asymmetric steer ramp (faster return-to-center) + yaw-rate inertia + brake turn-in assist.
2. `updateLongitudinalSpeed(state, input, offRoadCap, slipRatio, dt)` — tapered accel, progressive braking, reverse + snappy forward recovery, nonlinear aero drag + low-speed stop, subtle cornering scrub.
3. `updateLateralGripAndSlide(state, offRoad, dt)` — lateral-load grip saturation (controlled slide above lateral acceleration threshold), capped slip angle (prevents uncontrollable spins), and smooth visual slip-yaw output for the car mesh.
4. `updateSurfaceFade(state, rawOffRoad, dt)` — spatial curb ramp + short grace fade-in for off-road speed cap.
5. `updateTrackProjectionAndProgress(state, track, projScratch)` — existing windowed projection, anti-exploit delta rejection, and wrong-way check.

All state stays inside the single pre-allocated `player` object (adding only `brakeHoldTime`, `offRoadFade`, `slideFactor`, and `visualSlipYaw` — **zero per-frame allocations**).

---

## 8. Proposed Formulas (From First Principles)

1. **Asymmetric steering ramp & yaw inertia:**
   - Use faster smoothing when releasing or reversing steer (`steerReturnRate > steerTurnRate`):
     $$s \leftarrow s + (s_{\text{target}} - s)\,(1 - e^{-k_s \Delta t})$$
   - Compute target yaw rate $\omega_{\text{target}}(|v|, \text{offRoad})$ with a modest brake-turn-in boost $(1 + b_{\text{turn}} \cdot \mathbb{1}_{\text{braking}})$, then ease actual yaw rate with rotational inertia $k_\omega$:
     $$\omega \leftarrow \omega + (\omega_{\text{target}} - \omega)\,(1 - e^{-k_\omega \Delta t})$$
   - *Interaction:* Releasing steer centers input quickly while $\omega$ settles over ~0.12 s, giving crisp yet weighty turn exits.

2. **Lateral-load grip saturation (automatic controlled slide):**
   - Centripetal demand is $a_{\text{lat}} = |v \cdot \omega|$. Compare against surface grip capacity $a_{\text{grip}} = a_{\text{base}} (1 - 0.5\,\text{offRoad})$.
   - Define slide intensity $\sigma = \text{clamp}\!\left(\frac{a_{\text{lat}} - a_{\text{grip}}}{a_{\text{grip}}}, 0, 1\right)$ smoothed over time.
   - Effective lateral damping drops smoothly during a slide: $g_{\text{eff}} = g_{\text{surface}} \cdot (1 - 0.55\,\sigma)$, allowing controlled tail-out while keeping $g_{\text{eff}} > 0$ so the car **always self-recovers** when steering eases.
   - Clamp maximum lateral velocity $|v_{\text{lat}}| \le 0.45\,|v|$ to guarantee zero uncontrollable spins.
   - Visual car body slip angle: $\psi_{\text{vis}} \leftarrow \text{lerp}(\psi_{\text{vis}},\ -\text{sign}(\omega)\,\sigma\,\psi_{\max},\ 1 - e^{-8\Delta t})$ (applied only to `playerCarMesh.rotation.y = yaw + visualSlipYaw`, never to camera heading).

3. **Nonlinear coasting drag, progressive braking & cornering scrub:**
   - Coasting drag: $d_{\text{coast}} = c_{\text{aero}}\,|v|^{1.5} + c_{\text{roll}}$ (plus gentle stop snap when $|v| < 0.4$).
   - Progressive braking: $a_{\text{brake}}(t_b) = a_{\text{brake},0}\,\min(1.6,\ 1 + k_b\,t_b)$ where $t_b$ accumulates while braking forward.
   - Reverse-to-forward recovery: when `accel` is pressed while $v < 0$, apply $1.6 \times a_{\text{brake},0}$ to snap back into forward drive.
   - Subtle cornering scrub: when sliding ($\sigma > 0$), subtract $c_{\text{scrub}}\,\sigma\,|v|\,\Delta t$ from forward speed so clean lines are faster than over-sliding.

4. **Off-road grace fade-in:**
   - Let $r \in [0, 1]$ be the spatial curb ramp from `computeOffRoadFactor(|lateralDist|)`.
   - When $r > \text{offRoadFade}$, ramp `offRoadFade` upward at rate $1 / 0.35\text{ s}$; when returning to asphalt ($r < \text{offRoadFade}$), recover faster ($1 / 0.15\text{ s}$).

---

## 9. Recommended Implementation Stages

| Stage | Files Modified | Mechanic Implemented | Why Next | Acceptance Criteria & Risks |
|---|---|---|---|---|
| **Stage 1: Harness + Steering & Longitudinal Feel** | `src/playerPhysics.js`, `src/config.js`, `scripts/testPhysics.mjs` *(new)*, `src/devTuningPanel.js` *(new, DEV-only)* | Pure headless Node test script for all 16 tests; dev-only live tuning panel (stripped in prod, 0 deps); yaw inertia + asymmetric steer centering; progressive brake, $v^{1.5}$ aero drag, snappy reverse recovery | Establishes automated verification & live tuning first, and fixes the most noticeable everyday driving feel | All 16 headless tests pass; `< 2%` FPS spread; dev panel absent from `dist/`. *Risk:* too much yaw inertia can feel floaty — cap $k_\omega \ge 10$. |
| **Stage 2: Controlled Sliding & Visual Slip** | `src/playerPhysics.js`, `src/config.js`, `src/raceScene.js` | Lateral-load grip saturation, capped slip angle, automatic recoverable slide, visual slip yaw on player car mesh | Builds on stable yaw inertia; delivers signature arcade cornering feel without extra mobile buttons | Hard high-speed turns show readable tail-out and recover cleanly within `< 0.6 s` on release; zero spinouts. *Risk:* over-sensitive trigger on gentle curves — tune $a_{\text{grip}}$ above normal oval speed. |
| **Stage 3: Surface Fade-In & Cornering Scrub** | `src/playerPhysics.js`, `src/config.js` | `0.35 s` off-road cap fade-in (faster recovery on asphalt) + subtle slide speed scrub + final oval lap-time re-tune (`20–25 s`) | Fine-tuning polish once core steering and sliding feel locked in | Brief curb clips feel smooth; sustained grass still hits `0.45×`; clean oval lap stays `20–25 s`; draw calls stay `10` / `9`. |

---

## 10. Repeatable Testing & Tuning Plan (Proposed — Not Yet Executed)

Run deterministically in Node (`node scripts/testPhysics.mjs`) using pure `stepPlayerPhysics` + headless track fixtures:

| # | Test Case | What to Measure | Good Arcade Result |
|---|---|---|---|
| 1 | **0 → Max Speed** | Time to 50%, 90%, 99% of `maxSpeed`; velocity curve smoothness | Brisk launch (0→50% in ~1.2 s), smooth taper into top speed (~3.5–4.5 s), no step jump |
| 2 | **Brake from Max Speed** | Stopping distance & time; deceleration ramp | Responsive initial bite that firms up, full stop in ~1.0–1.3 s |
| 3 | **Reverse Acceleration** | Time from 0 to `-maxReverseSpeed`, cap enforcement, forward recovery time | Smooth reverse capped at `25%` max speed; pressing gas snaps back to forward cleanly |
| 4 | **Low-Speed Steering** | Turn radius at `10` units/s & `0` units/s | Zero rotation at standstill; tight, nimble low-speed turning |
| 5 | **High-Speed Steering** | Turn radius & yaw stability at `maxSpeed` | Predictable, non-twitchy lane changes; clean straight tracking on release |
| 6 | **Constant-Radius Cornering** | Steady-state heading, slip angle, and speed on a circular arc | Holds a clean arc without oscillation or fighting the wheel |
| 7 | **Tight Cornering (Hairpin)** | Minimum turn radius with brake tap + full steer | Car rotates cleanly through hairpin without needing to come to a dead stop |
| 8 | **S-Curves** | Time to transition from full left yaw to full right yaw | Crisp direction reversal with no lingering wobble or snap-oversteer |
| 9 | **Throttle While Cornering** | Speed vs. lateral slip under full gas + full steer | Controlled wide arc with subtle speed scrub; never spins out |
| 10 | **Braking While Cornering** | Yaw rate boost & speed drop under brake + steer | Slightly tighter turn-in that helps set up hairpins smoothly |
| 11 | **Slide Initiation** | Lateral velocity & `slideFactor` when snapping into a high-speed turn | Smooth onset above threshold; visible body slip angle (`~8–14°`) |
| 12 | **Slide Recovery** | Time for `vLateral` and `visualSlipYaw` to decay after releasing steer | Clean, self-stabilizing straight exit in `< 0.6 s` with zero counter-spin |
| 13 | **Asphalt vs. Grass** | Steady-state top speed, grip, and turn radius on both surfaces | Grass clearly slower (`~0.45×`) and looser, never stops the car |
| 14 | **Off-Road Recovery** | Re-entering asphalt from grass at full throttle | Smooth, immediate recovery of grip and acceleration with no snap or teleport |
| 15 | **Frame-Rate Independence** | 5 s mixed accel + steer distance at `dt = 1/30, 1/60, 1/144` | Distance spread `< 2%` across all three tick rates |
| 16 | **Lap Progression Exploits** | Reverse across `t = 0` + forward re-cross + grass chord cut | Lap never increments early; rank stays accurate; implausible `t` jumps rejected |

**Dev-only Tuning Panel (`src/devTuningPanel.js`):** Guarded by `if (import.meta.env.DEV)` (stripped completely from production builds, zero dependencies), toggled via `F4`, exposing live sliders for `accelRate`, `brakeDecel`, `yawRateMax`, `gripOnRoad`, `gripOffRoad`, `slideThreshold`, and `offRoadSpeedFactor` plus a one-click "Copy JSON" button to paste tuned values back into `src/config.js`.

---

## 11. Risks & Possible Regressions

- **Over-damped steering ("boaty" feel):** If yaw inertia is too slow (`k_omega < 8`), mobile tap-steering will feel sluggish. *Mitigation:* keep turn-in snappy and test S-curves at `667×375` touch emulation.
- **Unintentional slides on gentle ovals:** If the slide threshold $a_{\text{grip}}$ is too low, the car will feel perpetually loose. *Mitigation:* set $a_{\text{grip}}$ slightly above steady-state oval cornering demand so slides engage on sharper bends or aggressive steering.
- **Frame-rate drift from nonlinear drag/inertia:** Multiplying nonlinear terms by raw `dt` can diverge at `30 FPS`. *Mitigation:* use exponential decay forms (`1 - Math.exp(-k * dt)`) and verify `< 2%` spread in Test #15.
- **Bundle leak from dev tuning panel:** Must be a module-level function called only inside `if (import.meta.env.DEV)` (not a class method), verified via production bundle grep just like our `F3` overlay.

