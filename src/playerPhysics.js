import { CONFIG } from './config.js';

/**
 * Create a mutable free-roam player physics state object (zero per-frame allocations).
 */
export function createPlayerState() {
  return {
    x: 0,
    z: 0,
    vx: 0,
    vz: 0,
    yaw: 0,          // Heading in radians; forward = (-sin(yaw), -cos(yaw))
    speed: 0,        // Signed forward speed along heading
    yawRate: 0,      // Current yaw rate (rad/s) for camera roll
    steerValue: 0,   // Smoothed steer input [-1, +1]
    t: 0,            // Nearest spline parameter [0, 1)
    lateralDist: 0,  // Signed lateral distance from track centerline
    offRoadFactor: 0, // 0 on asphalt -> 1 on grass (ramped across curb zone)
    isOffRoad: false,
    isReversing: false,
    isWrongWay: false,
    progress: 0,     // Monotonic progress (laps + t); negative on starting grid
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
 * Compute speed-dependent yaw rate (rad/s):
 * - 0 at standstill (no spinning in place)
 * - Grows smoothly with |speed| up to yawRatePeakSpeed
 * - Eases down near top speed and on grass (reduced grip)
 */
export function computeYawRate(absSpeed, offRoadFactor) {
  const p = CONFIG.player;
  if (absSpeed < p.yawRateMinSpeed) return 0;

  const ramp = clamp((absSpeed - p.yawRateMinSpeed) / (p.yawRatePeakSpeed - p.yawRateMinSpeed), 0, 1);
  const smoothRamp = ramp * (2 - ramp);

  const highSpeedRatio = clamp((absSpeed - p.yawRatePeakSpeed) / Math.max(1, CONFIG.maxSpeed - p.yawRatePeakSpeed), 0, 1);
  const highSpeedEase = 1 - highSpeedRatio * (1 - p.yawRateTopSpeedFactor);
  const surfaceFactor = 1 - offRoadFactor * (1 - p.yawRateOffRoadFactor);

  return p.yawRateMax * smoothRamp * highSpeedEase * surfaceFactor;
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

  // 1. Smooth steering input (disabled when braking to stop on FINISH)
  const targetSteer = isBrakingToStop ? 0 : input.steer;
  const steerAlpha = 1 - Math.exp(-p.steerSmoothing * dt);
  state.steerValue += (targetSteer - state.steerValue) * steerAlpha;

  // 2. Surface parameters ramped smoothly across the curb zone
  const off = state.offRoadFactor;
  const effectiveMaxSpeed = CONFIG.maxSpeed * (1 - off * (1 - p.offRoadSpeedFactor));
  const grip = p.gripOnRoad + (p.gripOffRoad - p.gripOnRoad) * off;

  // 3. Heading & yaw integration (reverse flips steering sign like a real car)
  const absSpeed = Math.abs(state.speed);
  const steerDir = state.speed < -0.2 ? -1 : 1;
  // Positive steer (+1 = right) decreases yaw in right-handed Y-up (car faces -Z)
  const yawRate = -state.steerValue * steerDir * computeYawRate(absSpeed, off);
  state.yawRate = yawRate;

  // Midpoint yaw for frame-rate-independent curved integration
  const midYaw = state.yaw + yawRate * dt * 0.5;
  state.yaw += yawRate * dt;

  // Forward (-Z rotated by yaw) and Right (+X rotated by yaw) unit vectors
  const fx = -Math.sin(midYaw);
  const fz = -Math.cos(midYaw);
  const rx = Math.cos(midYaw);
  const rz = -Math.sin(midYaw);

  // 4. Decompose velocity into forward & lateral components
  let vForward = state.vx * fx + state.vz * fz;
  let vLateral = state.vx * rx + state.vz * rz;

  // 5. Longitudinal throttle / brake / reverse / coasting drag
  if (isBrakingToStop) {
    if (vForward > 0) {
      vForward = Math.max(0, vForward - p.brakeDecel * 0.85 * dt);
    } else if (vForward < 0) {
      vForward = Math.min(0, vForward + p.brakeDecel * 0.85 * dt);
    }
  } else if (input.accel && !input.brake) {
    if (vForward < 0) {
      // Pressing gas while reversing brakes smoothly back through 0
      vForward = Math.min(0, vForward + p.brakeDecel * dt);
    } else if (vForward < effectiveMaxSpeed) {
      // Gradual acceleration that tapers near top speed
      const ratio = clamp(vForward / Math.max(1, effectiveMaxSpeed), 0, 1);
      const effAccel = p.accelRate * (1 - p.accelTaper * ratio * ratio);
      vForward = Math.min(effectiveMaxSpeed, vForward + effAccel * dt);
    } else {
      // Above off-road speed cap: smoothly bleed down to off-road cap (never hard-clamps)
      vForward = Math.max(effectiveMaxSpeed, vForward - p.offRoadDecel * dt);
    }
  } else if (input.brake && !input.accel) {
    if (vForward > p.reverseThreshold) {
      vForward = Math.max(0, vForward - p.brakeDecel * dt);
    } else {
      // Below small threshold: smoothly engage reverse up to maxReverseSpeed
      const maxRev = p.maxReverseSpeed * (1 - off * 0.35);
      vForward = Math.max(-maxRev, vForward - p.reverseAccel * dt);
    }
  } else {
    // Coasting drag when neither pedal (or both pedals) is held
    const drag = p.coastDrag * (1 + off * 0.65) * dt;
    if (vForward > 0) {
      vForward = Math.max(0, vForward - drag);
    } else if (vForward < 0) {
      vForward = Math.min(0, vForward + drag);
    }
  }

  // 6. Apply lateral grip (velocity follows heading with slight slide on grass)
  vLateral *= Math.exp(-grip * dt);

  // Recompose world velocity & integrate world XZ position (NO lateral clamping!)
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

  // 7. Windowed nearest-point spline query for off-road factor, progress, rank & wrong-way
  if (track) {
    const prevT = state.t;
    track.projectPointNear(state.x, state.z, prevT, projScratch);

    // Wrapped delta of t in [-0.5, +0.5]
    let deltaT = projScratch.t - prevT;
    if (deltaT > 0.5) deltaT -= 1;
    else if (deltaT < -0.5) deltaT += 1;

    // Reject implausibly large single-frame jumps (e.g. cutting onto a parallel section)
    if (Math.abs(deltaT) <= p.maxProgressStepFraction) {
      state.t = projScratch.t;
      state.progress += deltaT;
    }

    state.lateralDist = projScratch.lateralDist;
    state.offRoadFactor = computeOffRoadFactor(Math.abs(projScratch.lateralDist));
    state.isOffRoad = state.offRoadFactor > 0.05;

    // Wrong-way check: heading dot spline forward tangent
    const headX = -Math.sin(state.yaw);
    const headZ = -Math.cos(state.yaw);
    const dot = headX * projScratch.tanX + headZ * projScratch.tanZ;
    state.isWrongWay = state.speed > 3 && dot < p.wrongWayDotThreshold;
  }
}

