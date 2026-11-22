import { CONFIG } from './config.js';

/**
 * Create a mutable free-roam player physics state object (zero per-frame allocations).
 * Pure JS — zero Three.js or DOM dependencies so it runs identically in Node tests and browser.
 */
export function createPlayerState() {
  return {
    x: 0,
    z: 0,
    vx: 0,
    vz: 0,
    yaw: 0,            // Heading in radians; forward = (-sin(yaw), -cos(yaw))
    speed: 0,          // Signed forward speed along heading
    yawRate: 0,        // Actual smoothed yaw rate (rad/s) with rotational inertia
    steerValue: 0,     // Smoothed steer input [-1, +1] with asymmetric centering
    brakeHoldTime: 0,  // Accumulated forward braking hold time (seconds) for progressive braking
    t: 0,              // Nearest spline parameter [0, 1)
    lateralDist: 0,    // Signed lateral distance from track centerline
    offRoadFactor: 0,  // 0 on asphalt -> 1 on grass (ramped across curb zone)
    isOffRoad: false,
    isReversing: false,
    isWrongWay: false,
    progress: 0,       // Monotonic progress (laps + t); negative on starting grid
  };
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Compute smooth off-road blend factor:
 *   0.0 when |lateralDist| <= roadHalfWidth (full asphalt)
 *   smoothstep 0..1 across [roadHalfWidth, roadHalfWidth + curbWidth] (curb zone)
 *   1.0 beyond roadHalfWidth + curbWidth (full grass)
 */
export function computeOffRoadFactor(absLat) {
  const start = CONFIG.roadHalfWidth;
  const end = CONFIG.roadHalfWidth + CONFIG.curbWidth;
  if (absLat <= start) return 0;
  if (absLat >= end) return 1;
  const u = (absLat - start) / Math.max(0.0001, end - start);
  return u * u * (3 - 2 * u);
}

/**
 * Compute speed-dependent target yaw rate magnitude (rad/s):
 * - 0 at standstill (no spinning in place)
 * - Grows smoothly with |speed| up to yawRatePeakSpeed
 * - Eases down near top speed and on grass (reduced grip)
 */
export function computeYawRate(absSpeed, offRoadFactor) {
  const p = CONFIG.player;
  if (absSpeed < p.yawRateMinSpeed) return 0;

  const ramp = clamp(
    (absSpeed - p.yawRateMinSpeed) / Math.max(0.001, p.yawRatePeakSpeed - p.yawRateMinSpeed),
    0,
    1,
  );
  const smoothRamp = ramp * (2 - ramp);

  const highSpeedRatio = clamp(
    (absSpeed - p.yawRatePeakSpeed) / Math.max(1, CONFIG.maxSpeed - p.yawRatePeakSpeed),
    0,
    1,
  );
  const highSpeedEase = 1 - highSpeedRatio * (1 - p.yawRateTopSpeedFactor);
  const surfaceFactor = 1 - offRoadFactor * (1 - p.yawRateOffRoadFactor);

  return p.yawRateMax * smoothRamp * highSpeedEase * surfaceFactor;
}

/**
 * Asymmetric steering centering + rotational yaw inertia.
 * Returns midpoint yaw for frame-rate-independent curved integration.
 */
function updateSteeringAndYaw(state, targetSteer, offRoad, dt) {
  const p = CONFIG.player;

  // Asymmetric steering response: faster return-to-center when releasing or reversing steer
  const isReturning =
    Math.abs(targetSteer) < Math.abs(state.steerValue) ||
    (targetSteer !== 0 && state.steerValue !== 0 && Math.sign(targetSteer) !== Math.sign(state.steerValue));
  const steerRate = isReturning ? p.steerReturnRate : p.steerTurnRate;
  const steerAlpha = 1 - Math.exp(-steerRate * dt);
  state.steerValue += (targetSteer - state.steerValue) * steerAlpha;
  if (targetSteer === 0 && Math.abs(state.steerValue) < 1e-4) {
    state.steerValue = 0;
  }

  // Target yaw rate from speed and surface; reverse flips steering sign like a real car
  const absSpeed = Math.abs(state.speed);
  const steerDir = state.speed < -0.2 ? -1 : 1;
  const targetYawRate = -state.steerValue * steerDir * computeYawRate(absSpeed, offRoad);

  // Yaw angular inertia: smooth buildup when turning, slightly cleaner settle when releasing
  const yawIsSettling =
    Math.abs(targetYawRate) < Math.abs(state.yawRate) ||
    (targetYawRate !== 0 && state.yawRate !== 0 && Math.sign(targetYawRate) !== Math.sign(state.yawRate));
  const yawResponse = yawIsSettling ? p.yawSettleRate : p.yawAccelRate;
  const yawAlpha = 1 - Math.exp(-yawResponse * dt);

  const prevYawRate = state.yawRate;
  state.yawRate += (targetYawRate - state.yawRate) * yawAlpha;
  if (targetYawRate === 0 && Math.abs(state.yawRate) < 1e-4) {
    state.yawRate = 0;
  }

  // Trapezoidal / midpoint yaw integration for high frame-rate stability
  const avgYawRate = (prevYawRate + state.yawRate) * 0.5;
  const midYaw = state.yaw + avgYawRate * dt * 0.5;
  state.yaw += avgYawRate * dt;
  return midYaw;
}

/**
 * Longitudinal throttle, progressive braking, nonlinear |v|^1.5 aerodynamic coasting drag,
 * and smooth reverse-to-forward / forward-to-reverse transitions without zero-crossing jitter.
 */
function updateLongitudinalVelocity(state, input, vForward, offRoad, isBrakingToStop, dt) {
  const p = CONFIG.player;
  const effectiveMaxSpeed = CONFIG.maxSpeed * (1 - offRoad * (1 - p.offRoadSpeedFactor));

  if (isBrakingToStop) {
    state.brakeHoldTime = 0;
    const stopDecel = p.brakeBaseDecel * 1.1 * dt;
    if (vForward > 0) return Math.max(0, vForward - stopDecel);
    if (vForward < 0) return Math.min(0, vForward + stopDecel);
    return 0;
  }

  if (input.accel && !input.brake) {
    state.brakeHoldTime = 0;

    if (vForward < 0) {
      // Smooth, snappy reverse-to-forward recovery: decelerate reverse to 0 cleanly
      const next = vForward + p.reverseRecoveryDecel * dt;
      if (next >= 0) {
        // Carry leftover step fraction smoothly into forward acceleration (no dead frame)
        const leftoverDt = dt - Math.abs(vForward) / p.reverseRecoveryDecel;
        return leftoverDt > 0 ? Math.min(effectiveMaxSpeed, p.accelRate * leftoverDt) : 0;
      }
      return next;
    }

    if (vForward < effectiveMaxSpeed) {
      // Gradual forward acceleration tapering naturally near top speed
      const ratio = clamp(vForward / Math.max(1, effectiveMaxSpeed), 0, 1);
      const effAccel = p.accelRate * (1 - p.accelTaper * ratio * ratio);
      return Math.min(effectiveMaxSpeed, vForward + effAccel * dt);
    }

    // Above off-road speed cap: smoothly bleed down to off-road cap
    return Math.max(effectiveMaxSpeed, vForward - p.offRoadDecel * dt);
  }

  if (input.brake && !input.accel) {
    if (vForward > p.reverseThreshold) {
      // Progressive forward braking: firms up smoothly while brake is held, stops at 0
      state.brakeHoldTime += dt;
      const mult = Math.min(p.brakeMaxMult, 1 + state.brakeHoldTime * p.brakeRampRate);
      const decel = p.brakeBaseDecel * mult * dt;
      return Math.max(0, vForward - decel);
    }

    // Below low-speed threshold: smoothly engage reverse without sudden jump or jitter
    state.brakeHoldTime = 0;
    const maxRev = p.maxReverseSpeed * (1 - offRoad * 0.35);
    if (vForward > 0) {
      // Finish bringing tiny residual forward speed to 0 before going negative
      const next = vForward - p.brakeBaseDecel * dt;
      return next <= 0 ? 0 : next;
    }
    return Math.max(-maxRev, vForward - p.reverseAccel * dt);
  }

  // Coasting: nonlinear |v|^1.5 aerodynamic drag + low-speed rolling resistance
  state.brakeHoldTime = 0;
  const absV = Math.abs(vForward);
  if (absV < 1e-4) return 0;

  const aeroDecel = p.coastAeroDrag * absV * Math.sqrt(absV);
  const rollDecel = p.coastRollDrag * (1 + offRoad * 0.75);
  const totalDrop = (aeroDecel + rollDecel) * dt;

  if (vForward > 0) return Math.max(0, vForward - totalDrop);
  return Math.min(0, vForward + totalDrop);
}

/**
 * Windowed nearest-point spline query for off-road factor, anti-exploit progress & wrong-way.
 */
function updateTrackProjection(state, track, projScratch) {
  const prevT = state.t;
  track.projectPointNear(state.x, state.z, prevT, projScratch);

  let deltaT = projScratch.t - prevT;
  if (deltaT > 0.5) deltaT -= 1;
  else if (deltaT < -0.5) deltaT += 1;

  // Reject implausibly large single-frame jumps (e.g. parallel-section shortcut)
  if (Math.abs(deltaT) <= CONFIG.player.maxProgressStepFraction) {
    state.t = projScratch.t;
    state.progress += deltaT;
  }

  state.lateralDist = projScratch.lateralDist;
  state.offRoadFactor = computeOffRoadFactor(Math.abs(projScratch.lateralDist));
  state.isOffRoad = state.offRoadFactor > 0.05;

  const headX = -Math.sin(state.yaw);
  const headZ = -Math.cos(state.yaw);
  const dot = headX * projScratch.tanX + headZ * projScratch.tanZ;
  state.isWrongWay = state.speed > 3 && dot < CONFIG.player.wrongWayDotThreshold;
}

/**
 * Advance the free-roam arcade player physics by `dt` seconds.
 * Pure, deterministic, frame-rate independent, zero heap allocations.
 *
 * @param {ReturnType<typeof createPlayerState>} state
 * @param {{ accel: boolean, brake: boolean, steer: number }} input
 * @param {number} dt
 * @param {{ projectPointNear: Function, length: number } | null} track
 * @param {{ t: number, lateralDist: number, tanX: number, tanZ: number }} projScratch
 * @param {boolean} [isBrakingToStop=false]
 */
export function stepPlayerPhysics(state, input, dt, track, projScratch, isBrakingToStop = false) {
  if (dt <= 0) return;

  const p = CONFIG.player;
  const off = state.offRoadFactor;
  const targetSteer = isBrakingToStop ? 0 : input.steer;

  // 1. Asymmetric steering & yaw angular inertia
  const midYaw = updateSteeringAndYaw(state, targetSteer, off, dt);

  // Forward (-Z rotated by yaw) and Right (+X rotated by yaw) unit vectors
  const fx = -Math.sin(midYaw);
  const fz = -Math.cos(midYaw);
  const rx = Math.cos(midYaw);
  const rz = -Math.sin(midYaw);

  // 2. Decompose world velocity into forward & lateral components
  const prevForward = state.vx * fx + state.vz * fz;
  let vLateral = state.vx * rx + state.vz * rz;

  // 3. Longitudinal speed update (throttle / progressive brake / reverse / nonlinear coast)
  const vForward = updateLongitudinalVelocity(state, input, prevForward, off, isBrakingToStop, dt);

  // 4. Lateral grip damping (velocity follows heading; slight slide on grass)
  const grip = p.gripOnRoad + (p.gripOffRoad - p.gripOnRoad) * off;
  vLateral *= Math.exp(-grip * dt);

  // Recompose world velocity & integrate world XZ position (no lateral wall near road)
  state.vx = fx * vForward + rx * vLateral;
  state.vz = fz * vForward + rz * vLateral;
  state.x += state.vx * dt;
  state.z += state.vz * dt;
  state.speed = vForward;
  state.isReversing = vForward < -0.35;

  // Soft boundary ONLY at far edge of the huge ground plane (~990 units from center)
  const limit = CONFIG.worldSoftBoundary;
  if (state.x > limit) {
    state.x = limit;
    if (state.vx > 0) state.vx = 0;
  } else if (state.x < -limit) {
    state.x = -limit;
    if (state.vx < 0) state.vx = 0;
  }
  if (state.z > limit) {
    state.z = limit;
    if (state.vz > 0) state.vz = 0;
  } else if (state.z < -limit) {
    state.z = -limit;
    if (state.vz < 0) state.vz = 0;
  }

  // 5. Windowed nearest-point spline query
  if (track) {
    updateTrackProjection(state, track, projScratch);
  }
}
