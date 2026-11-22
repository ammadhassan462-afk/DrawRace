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
    yaw: 0,            // Physical heading in radians; forward = (-sin(yaw), -cos(yaw))
    speed: 0,          // Signed forward speed along heading
    lateralSpeed: 0,   // Signed lateral velocity along car's right vector (+X local)
    yawRate: 0,        // Actual smoothed yaw rate (rad/s) with rotational inertia
    steerValue: 0,     // Smoothed steer input [-1, +1] with asymmetric centering
    brakeHoldTime: 0,  // Accumulated forward braking hold time (seconds) for progressive braking
    slideFactor: 0,    // Progressive grip-loss / slide intensity [0..1]
    visualSlipYaw: 0,  // Subtle render-only car body slip angle (radians; decoupled from physical yaw)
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
 * Stage 1: Asymmetric steering centering + rotational yaw inertia.
 * Returns midpoint yaw for frame-rate-independent curved integration.
 */
function updateSteeringAndYaw(state, targetSteer, offRoad, dt) {
  const p = CONFIG.player;

  const isReturning =
    Math.abs(targetSteer) < Math.abs(state.steerValue) ||
    (targetSteer !== 0 && state.steerValue !== 0 && Math.sign(targetSteer) !== Math.sign(state.steerValue));
  const steerRate = isReturning ? p.steerReturnRate : p.steerTurnRate;
  const steerAlpha = 1 - Math.exp(-steerRate * dt);
  state.steerValue += (targetSteer - state.steerValue) * steerAlpha;
  if (targetSteer === 0 && Math.abs(state.steerValue) < 1e-4) {
    state.steerValue = 0;
  }

  const absSpeed = Math.abs(state.speed);
  const steerDir = state.speed < -0.2 ? -1 : 1;
  const targetYawRate = -state.steerValue * steerDir * computeYawRate(absSpeed, offRoad);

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

  const avgYawRate = (prevYawRate + state.yawRate) * 0.5;
  const midYaw = state.yaw + avgYawRate * dt * 0.5;
  state.yaw += avgYawRate * dt;
  return midYaw;
}

/**
 * Stage 1: Longitudinal throttle, progressive braking, nonlinear |v|^1.5 aerodynamic coasting drag,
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
      const next = vForward + p.reverseRecoveryDecel * dt;
      if (next >= 0) {
        const leftoverDt = dt - Math.abs(vForward) / p.reverseRecoveryDecel;
        return leftoverDt > 0 ? Math.min(effectiveMaxSpeed, p.accelRate * leftoverDt) : 0;
      }
      return next;
    }

    if (vForward < effectiveMaxSpeed) {
      const ratio = clamp(vForward / Math.max(1, effectiveMaxSpeed), 0, 1);
      const effAccel = p.accelRate * (1 - p.accelTaper * ratio * ratio);
      return Math.min(effectiveMaxSpeed, vForward + effAccel * dt);
    }

    return Math.max(effectiveMaxSpeed, vForward - p.offRoadDecel * dt);
  }

  if (input.brake && !input.accel) {
    if (vForward > p.reverseThreshold) {
      // Tire traction sharing: straight-line braking stays at 100%, while braking during
      // active steering/sliding modulates longitudinal decel so drift momentum isn't killed.
      const turnLoad = Math.max(Math.abs(state.steerValue), state.slideFactor);
      const lowSpeedBlend = clamp((vForward - 2) / 5, 0, 1);
      const effectiveTurnLoad = turnLoad * lowSpeedBlend;

      state.brakeHoldTime += dt * (1 - 0.85 * effectiveTurnLoad);
      const mult = Math.min(p.brakeMaxMult, 1 + state.brakeHoldTime * p.brakeRampRate);
      const turnBrakeScale = 1 - p.brakeTurnReduction * effectiveTurnLoad;
      const decel = p.brakeBaseDecel * mult * turnBrakeScale * dt;
      return Math.max(0, vForward - decel);
    }

    state.brakeHoldTime = 0;
    const maxRev = p.maxReverseSpeed * (1 - offRoad * 0.35);
    if (vForward > 0) {
      const next = vForward - p.brakeBaseDecel * dt;
      return next <= 0 ? 0 : next;
    }
    return Math.max(-maxRev, vForward - p.reverseAccel * dt);
  }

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
 * Stage 2: Grip-budget lateral slip, progressive slide development, countersteering recovery,
 * gradual grip recovery, and subtle decoupled visual slip angle.
 */
function updateLateralGripAndSlide(state, input, vForward, vLateral, offRoad, dt) {
  const p = CONFIG.player;
  const absForward = Math.abs(vForward);

  // 1. Centripetal cornering demand vs. surface lateral grip budget
  const lateralDemand = absForward * Math.abs(state.yawRate);
  const isTrailBraking = input.brake && !input.accel && vForward > 4 && Math.abs(state.steerValue) > 0.15;
  const brakeGripScale = isTrailBraking
    ? 1 - p.brakeDriftGripShift * Math.abs(state.steerValue)
    : 1;
  const surfaceGripLimit = Math.max(1, p.lateralGripLimit * (1 - offRoad * 0.5) * brakeGripScale);
  const excess = lateralDemand > surfaceGripLimit
    ? (lateralDemand - surfaceGripLimit) / surfaceGripLimit
    : 0;
  const targetSlide = clamp(excess, 0, 1);

  // 2. Countersteering detection:
  // Turning right (steer > 0) creates outward slip to car's left (vLateral < 0).
  // Countersteering left (steer < 0) gives steerValue * vLateral > 0.
  const isCountersteering =
    Math.abs(vLateral) > 0.35 &&
    Math.abs(state.steerValue) > 0.05 &&
    state.steerValue * vLateral > 0;
  const counterStrength = isCountersteering ? Math.abs(state.steerValue) : 0;

  // 3. Progressive slide buildup vs. gradual grip recovery (lifting off gas or countersteering helps recover)
  if (targetSlide > state.slideFactor && !isCountersteering) {
    const buildAlpha = 1 - Math.exp(-p.slideBuildRate * dt);
    state.slideFactor += (targetSlide - state.slideFactor) * buildAlpha;
  } else {
    const throttleBoost = input.accel || isTrailBraking ? 1.0 : 1.35;
    const counterBoost = 1 + counterStrength * p.countersteerAssist * 0.65;
    const recoverRate = p.slideRecoverRate * throttleBoost * counterBoost;
    const recovAlpha = 1 - Math.exp(-recoverRate * dt);
    state.slideFactor += (targetSlide - state.slideFactor) * recovAlpha;
    if (targetSlide === 0 && state.slideFactor < 1e-4) {
      state.slideFactor = 0;
    }
  }

  // 4. Effective lateral grip damping: saturates progressively during slide, stays > 0 for controllability
  const baseGrip = p.gripOnRoad + (p.gripOffRoad - p.gripOnRoad) * offRoad;
  const gripReduction = clamp(p.slideGripReduction, 0, 0.85);
  let effectiveGrip = baseGrip * (1 - gripReduction * state.slideFactor);
  if (isCountersteering) {
    effectiveGrip *= 1 + counterStrength * p.countersteerAssist;
  }

  let nextLat = vLateral * Math.exp(-effectiveGrip * dt);

  // Clamp maximum lateral velocity relative to forward speed so the car never spins out uncontrollably
  const maxLat = Math.max(0.5, absForward * p.maxSlipRatio);
  nextLat = clamp(nextLat, -maxLat, maxLat);
  if (Math.abs(nextLat) < 1e-4 && targetSlide === 0) {
    nextLat = 0;
  }

  // 5. Subtle render-only visual slip angle (strictly separate from physical yaw)
  const slipRatio = absForward > 2 ? clamp(nextLat / Math.max(absForward, 8), -1, 1) : 0;
  const targetVisSlip = clamp(
    slipRatio * p.visualSlipMax * (0.35 + 0.65 * state.slideFactor),
    -p.visualSlipMax,
    p.visualSlipMax,
  );
  const visAlpha = 1 - Math.exp(-8.5 * dt);
  state.visualSlipYaw += (targetVisSlip - state.visualSlipYaw) * visAlpha;
  if (Math.abs(targetVisSlip) < 1e-4 && Math.abs(state.visualSlipYaw) < 1e-4) {
    state.visualSlipYaw = 0;
  }

  return nextLat;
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
  const rawForward = state.vx * fx + state.vz * fz;
  const prevLateral = state.vx * rx + state.vz * rz;

  // Preserve tire-redirected cornering momentum:
  // Rotating the heading while lateral velocity is present projects vLateral negatively onto
  // the new forward axis, which would otherwise act like an invisible brake when steering.
  // Restore most of that geometric projection loss (95% when gripping, 75% at full slide)
  // so normal cornering holds momentum while deep slides still have gentle, natural speed scrub.
  let prevForward = rawForward;
  if (Math.abs(state.speed) > 0.5 && rawForward * state.speed > 0) {
    const projLoss = Math.abs(state.speed) - Math.abs(rawForward);
    if (projLoss > 0) {
      const keepRatio = 0.95 - 0.2 * state.slideFactor;
      prevForward = rawForward + Math.sign(rawForward) * projLoss * keepRatio;
    }
  }

  // 3. Longitudinal speed update (Stage 1)
  const vForward = updateLongitudinalVelocity(state, input, prevForward, off, isBrakingToStop, dt);

  // 4. Grip-budget lateral slip, countersteering & recovery (Stage 2)
  const vLateral = updateLateralGripAndSlide(state, input, vForward, prevLateral, off, dt);

  // Recompose world velocity & integrate world XZ position (no lateral wall near road)
  state.vx = fx * vForward + rx * vLateral;
  state.vz = fz * vForward + rz * vLateral;
  state.x += state.vx * dt;
  state.z += state.vz * dt;
  state.speed = vForward;
  state.lateralSpeed = vLateral;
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
