import { CONFIG } from './config.js';
import { NEUTRAL_VEHICLE_STATS, getVehiclePhysicsProfile } from './vehicleCatalog.js';

// Pre-allocated scratch objects for zero-allocation ramp, boost, global projection & recovery queries
const _rampScratch = { onRamp: false, rampId: -1, u: 0, height: 0, slope: 0, halfWidth: 0, latCenter: 0 };
const _boostScratch = { onBoost: false, padId: -1, u: 0 };
const _globalProjScratch = { t: 0, lateralDist: 0, tanX: 0, tanZ: -1 };
function makeScratchVec3() {
  return {
    x: 0,
    y: 0,
    z: 0,
    set(x, y, z) {
      this.x = x;
      this.y = y;
      this.z = z;
      return this;
    },
    lengthSq() {
      return this.x * this.x + this.y * this.y + this.z * this.z;
    },
    normalize() {
      const len = Math.hypot(this.x, this.y, this.z) || 1;
      this.x /= len;
      this.y /= len;
      this.z /= len;
      return this;
    },
  };
}
const _recPos = makeScratchVec3();
const _recTan = makeScratchVec3();

/**
 * Create a mutable free-roam player physics state object (zero per-frame allocations).
 * Pure JS — zero Three.js or DOM dependencies so it runs identically in Node tests and browser.
 */
export function createPlayerState(vehicleId = null) {
  return {
    vehicleId: vehicleId || null,
    vehicleStats: vehicleId ? getVehiclePhysicsProfile(vehicleId) : NEUTRAL_VEHICLE_STATS,
    x: 0,
    y: 0,              // Stage 6: Vertical height above road surface (>= 0)
    z: 0,
    vx: 0,
    vy: 0,             // Stage 6: Vertical velocity (world units/sec)
    vz: 0,
    yaw: 0,            // Physical heading in radians; forward = (-sin(yaw), -cos(yaw))
    speed: 0,          // Signed forward speed along heading
    lateralSpeed: 0,   // Signed lateral velocity along car's right vector (+X local)
    yawRate: 0,        // Actual smoothed yaw rate (rad/s) with rotational inertia
    steerValue: 0,     // Smoothed steer input [-1, +1] with asymmetric centering
    brakeHoldTime: 0,  // Accumulated forward braking hold time (seconds) for progressive braking
    slideFactor: 0,    // Progressive grip-loss / slide intensity [0..1]
    cornerLoad: 0,     // Stage 4.1.3C: Normalized cornering load [0..1] from centripetal demand (shared with audio)
    visualSlipYaw: 0,  // Subtle render-only car body slip angle (radians; decoupled from physical yaw)
    // Stage 3: Weight transfer & critically-damped body dynamics (render-only, zero movement coupling)
    weightLong: 0,     // Normalized longitudinal weight shift [-1 rearward accel .. +1 forward brake]
    weightLat: 0,      // Normalized lateral weight shift [-1 right .. +1 left]
    bodyPitch: 0,      // Subtle visual pitch (rad; + nose up on accel, - nose dive on brake)
    bodyPitchVel: 0,   // Internal pitch velocity for critically-damped suspension
    bodyRoll: 0,       // Subtle visual roll (rad; + outward left on right turn, - outward right)
    bodyRollVel: 0,    // Internal roll velocity for critically-damped suspension
    bodyHeave: 0,      // Subtle vertical suspension compression (<= 0, no ground clipping)
    // Stage 6: Ramps, airborne state & landing response
    isAirborne: false,
    onRamp: false,
    rampSlope: 0,
    activeRampId: -1,
    lastRampU: 0,
    rampCooldownId: -1,
    rampCooldownTimer: 0,
    airTime: 0,
    peakJumpHeight: 0,
    lastLandingImpact: 0,   // Normalized landing impact [0..1] from most recent landing
    landingCompression: 0,  // Transient downward suspension compression from landing (decays smoothly)
    airPitch: 0,
    airRoll: 0,
    lastRampImpactSeverity: 0, // Non-zero on frames where car collides with a ramp side/back wall
    // Stage 7: Boost paths & speed pads (temporary bounded boost; normal maxSpeed unchanged)
    boostTimer: 0,
    boostPadCooldownId: -1,
    boostPadCooldownTimer: 0,
    lastBoostPadId: -1,
    onBoostPad: false,
    boostTriggerCount: 0,
    // Track-relative off-road outer boundary & controlled recovery state
    outOfBoundsTimer: 0,
    recoveryCooldown: 0,
    recoveryCount: 0,
    t: 0,              // Nearest spline parameter [0, 1)
    lateralDist: 0,    // Signed lateral distance from track centerline
    offRoadFactor: 0,  // Spatial surface factor: 0 on asphalt -> 1 on grass (ramped across curb)
    surfaceBlend: 0,   // Stage 4: Temporally smoothed surface blend [0..1] (spike-free transitions)
    surfaceType: 'asphalt', // 'asphalt' | 'curb' | 'grass'
    isOffRoad: false,
    isReversing: false,
    isWrongWay: false,
    progress: 0,       // Monotonic progress (laps + t); negative on starting grid
  };
}

/**
 * Phase 4.8.3: Pure, zero-allocation effective engine-audio drive state resolver.
 * Aligns engine audio throttle/brake/boost signals with actual longitudinal physics so
 * Space-bar handbrake deceleration never falsely plays full-throttle acceleration.
 *
 * @param {object} player
 * @param {{ accel?: boolean, brake?: boolean, drift?: boolean }} input
 * @param {{ isAccelerating: boolean, isBraking: boolean, isBoosting: boolean }} out
 */
export function resolveDriveAudioInputs(player, input, out) {
  const speed = player.speed || 0;
  const revThresh = CONFIG.player.reverseThreshold;
  const brake = Boolean(input && input.brake);
  const drift = Boolean(input && input.drift);
  const accel = Boolean(input && input.accel);

  const isHandbrakeForward = drift && !brake && speed > revThresh;
  const isDeceleratingForward = (brake || isHandbrakeForward) && speed > revThresh;

  out.isAccelerating = accel && !isDeceleratingForward;
  out.isBraking = brake || isHandbrakeForward;
  out.isBoosting = (player.boostTimer || 0) > 0 && !brake && !isHandbrakeForward && speed >= 0;
  return out;
}

/**
 * Phase 4.8.3: Pure, zero-allocation analog speedometer needle ratio [0..1].
 * Scales cleanly against the active vehicle's boosted speed ceiling so the needle
 * never saturates early during boost or in faster unlocked vehicles.
 *
 * @param {number} absSpeed
 * @param {{ topSpeed?: number, boost?: number } | null} [vehicleStats]
 * @returns {number}
 */
export function computeSpeedometerRatio(absSpeed, vehicleStats = null) {
  const topScale = Math.max(1, (vehicleStats && vehicleStats.topSpeed) || 1);
  const boostScale = Math.max(1, (vehicleStats && vehicleStats.boost) || 1);
  const ceiling = CONFIG.maxSpeed * topScale + CONFIG.player.boostSpeedBonus * boostScale;
  return clamp(Math.abs(absSpeed || 0) / Math.max(1, ceiling), 0, 1);
}

/**
 * Compute subtle, impact-scaled landing camera shake parameters from normalized landingImpact [0..1].
 * Returns 0 amplitude for soft landings below `landingShakeThreshold`. Zero allocations when `out` is provided.
 * @param {number} landingImpact
 * @param {{ amp: number, duration: number }} [out]
 * @returns {{ amp: number, duration: number }}
 */
export function computeLandingShake(landingImpact, out = { amp: 0, duration: 0 }) {
  const p = CONFIG.player;
  if (landingImpact <= p.landingShakeThreshold) {
    out.amp = 0;
    out.duration = 0;
    return out;
  }
  const t = clamp(
    (landingImpact - p.landingShakeThreshold) / Math.max(0.01, 1 - p.landingShakeThreshold),
    0,
    1,
  );
  out.amp = p.landingShakeAmpMin + (p.landingShakeAmpMax - p.landingShakeAmpMin) * t;
  out.duration = p.landingShakeDuration * (0.75 + 0.25 * t);
  return out;
}

/**
 * Reset all Stage 6 airborne/ramp/landing fields cleanly (safe even when restarting mid-air).
 * @param {ReturnType<typeof createPlayerState>} state
 */
export function resetAirborneState(state) {
  state.y = 0;
  state.vy = 0;
  state.isAirborne = false;
  state.onRamp = false;
  state.rampSlope = 0;
  state.activeRampId = -1;
  state.lastRampU = 0;
  state.rampCooldownId = -1;
  state.rampCooldownTimer = 0;
  state.airTime = 0;
  state.peakJumpHeight = 0;
  state.lastLandingImpact = 0;
  state.landingCompression = 0;
  state.airPitch = 0;
  state.airRoll = 0;
  state.lastRampImpactSeverity = 0;
}

/**
 * Reset all Stage 7 boost pad fields cleanly on race restart.
 * @param {ReturnType<typeof createPlayerState>} state
 */
export function resetBoostState(state) {
  state.boostTimer = 0;
  state.boostPadCooldownId = -1;
  state.boostPadCooldownTimer = 0;
  state.lastBoostPadId = -1;
  state.onBoostPad = false;
  state.boostTriggerCount = 0;
}

/**
 * Reset all off-road outer-boundary recovery state cleanly on race restart.
 * @param {ReturnType<typeof createPlayerState>} state
 */
export function resetRecoveryState(state) {
  state.outOfBoundsTimer = 0;
  state.recoveryCooldown = 0;
  state.recoveryCount = 0;
}

/**
 * Compute the track-relative maximum permitted lateral distance from centerline before recovery.
 */
export function computeOffRoadBoundaryLimit(
  roadHalfWidth = CONFIG.roadHalfWidth,
  curbWidth = CONFIG.curbWidth,
) {
  return roadHalfWidth + curbWidth + CONFIG.player.offRoadMaxMargin;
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
export function computeOffRoadFactor(
  absLat,
  roadHalfWidth = CONFIG.roadHalfWidth,
  curbWidth = CONFIG.curbWidth,
) {
  const start = roadHalfWidth;
  const end = roadHalfWidth + curbWidth;
  if (absLat <= start) return 0;
  if (absLat >= end) return 1;
  const u = (absLat - start) / Math.max(0.0001, end - start);
  return u * u * (3 - 2 * u);
}

/**
 * Classify surface type from spatial off-road factor.
 * @param {number} offRoadFactor
 * @returns {'asphalt' | 'curb' | 'grass'}
 */
export function classifySurface(offRoadFactor) {
  if (offRoadFactor >= 0.95) return 'grass';
  if (offRoadFactor > 0.02) return 'curb';
  return 'asphalt';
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
 * Stage 1 / Phase 4.8.3: Asymmetric steering centering + rotational yaw inertia,
 * with a modest, bounded speed-dependent yaw turn-in assist when Space drift is held
 * while moving forward on the ground (never active when stationary, reversing, airborne,
 * or countersteering).
 * Returns midpoint yaw for frame-rate-independent curved integration.
 */
function updateSteeringAndYaw(state, targetSteer, offRoad, dt, isDriftHeld = false) {
  const p = CONFIG.player;
  const vs = state.vehicleStats || NEUTRAL_VEHICLE_STATS;
  const handling = vs.handling || 1;
  const weight = vs.weight || 1;

  const isReturning =
    Math.abs(targetSteer) < Math.abs(state.steerValue) ||
    (targetSteer !== 0 && state.steerValue !== 0 && Math.sign(targetSteer) !== Math.sign(state.steerValue));
  const steerRate = (isReturning ? p.steerReturnRate : p.steerTurnRate) * (0.7 + 0.3 * handling);
  const steerAlpha = 1 - Math.exp(-steerRate * dt);
  state.steerValue += (targetSteer - state.steerValue) * steerAlpha;
  if (targetSteer === 0 && Math.abs(state.steerValue) < 1e-4) {
    state.steerValue = 0;
  }

  const absSpeed = Math.abs(state.speed);
  const steerDir = state.speed < -0.2 ? -1 : 1;

  // Phase 4.8.3: Bounded handbrake drift turn-in assist (forward grounded motion above min speed only)
  let driftYawMult = 1;
  const driftMinSpd = p.driftYawMinSpeed ?? 8.0;
  if (isDriftHeld && !state.isAirborne && state.speed > driftMinSpd && Math.abs(state.steerValue) > 1e-4) {
    const isCountersteering =
      Math.abs(state.lateralSpeed) > 0.35 &&
      Math.abs(state.steerValue) > 0.05 &&
      state.steerValue * state.lateralSpeed > 0;
    if (!isCountersteering) {
      const fullSpd = Math.max(driftMinSpd + 1, p.driftYawFullSpeed ?? 22.0);
      const rawBlend = clamp((state.speed - driftMinSpd) / (fullSpd - driftMinSpd), 0, 1);
      const speedBlend = rawBlend * (2 - rawBlend);
      const surfaceScale = 1 - offRoad * 0.45;
      driftYawMult = 1 + (p.driftYawAssistMax ?? 0.22) * speedBlend * surfaceScale;
    }
  }

  const targetYawRate = -state.steerValue * steerDir * computeYawRate(absSpeed, offRoad) * handling * driftYawMult;

  const yawIsSettling =
    Math.abs(targetYawRate) < Math.abs(state.yawRate) ||
    (targetYawRate !== 0 && state.yawRate !== 0 && Math.sign(targetYawRate) !== Math.sign(state.yawRate));
  const yawResponse = (yawIsSettling ? p.yawSettleRate : p.yawAccelRate) * (0.7 + 0.3 * handling) / (0.85 + 0.15 * weight);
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
  const vs = state.vehicleStats || NEUTRAL_VEHICLE_STATS;
  const effectiveMaxSpeed = CONFIG.maxSpeed * (vs.topSpeed || 1) * (1 - offRoad * (1 - p.offRoadSpeedFactor));
  const effAccelRate = p.accelRate * (vs.acceleration || 1);
  const effBrakeBase = (p.brakeBaseDecel * (vs.braking || 1)) / (0.85 + 0.15 * (vs.weight || 1));
  const effBoostBonus = p.boostSpeedBonus * (vs.boost || 1);
  const effBoostAccelBase = p.boostAccel * (vs.boost || 1);

  // Stage 4.1.3C: Physically informed cornering load & induced tire-scrub resistance.
  // Derived from actual centripetal lateral demand (|v * yawRate|) & active slip, never raw stationary steering.
  const lateralDemand = Math.abs(vForward) * Math.abs(state.yawRate);
  const demandStart = p.cornerDragDemandStart ?? 22.0;
  const demandPeak = Math.max(demandStart + 1, p.lateralGripLimit * 1.15);
  const rawCornerLoad =
    !isBrakingToStop && vForward > 2.0
      ? clamp((lateralDemand - demandStart) / (demandPeak - demandStart), 0, 1)
      : 0;
  const loadAlpha = 1 - Math.exp(-10 * dt);
  state.cornerLoad += (rawCornerLoad - state.cornerLoad) * loadAlpha;
  if (rawCornerLoad === 0 && state.cornerLoad < 1e-4) {
    state.cornerLoad = 0;
  }

  // Quadratic induced tire-scrub drag (negligible in gentle curves, meaningful in medium/tight corners)
  const cornerLoad = state.cornerLoad;
  const boostDragScale = state.boostTimer > 0 ? 0.45 : 1.0;
  const coastDragScale = input.accel || input.brake ? 1.0 : 0.14;
  const inducedCornerDrag =
    !isBrakingToStop && vForward > 2.0 && cornerLoad > 0
      ? ((p.cornerDragRate ?? 9.5) * cornerLoad * cornerLoad +
          (p.cornerSlideDragRate ?? 6.5) * state.slideFactor * cornerLoad) *
        boostDragScale *
        coastDragScale *
        dt
      : 0;

  if (isBrakingToStop) {
    state.brakeHoldTime = 0;
    const stopDecel = p.brakeBaseDecel * 1.1 * dt;
    if (vForward > 0) return Math.max(0, vForward - stopDecel);
    if (vForward < 0) return Math.min(0, vForward + stopDecel);
    return 0;
  }

  // Stage 7: Active boost acceleration (smooth, bounded, frame-rate independent; braking/handbrake still overrides)
  const isHandbrakeForward = !!(input.drift && !input.brake && vForward > p.reverseThreshold);

  if (state.boostTimer > 0 && !input.brake && !isHandbrakeForward && vForward >= 0) {
    state.brakeHoldTime = 0;
    const boostCap = effectiveMaxSpeed + effBoostBonus * (1 - offRoad * 0.55);
    let nextBoostV;
    if (vForward < boostCap) {
      const surfaceAccelScale = 1 - offRoad * (1 - p.offRoadAccelFactor);
      const effBoostAccel = effBoostAccelBase * surfaceAccelScale;
      nextBoostV = Math.min(boostCap, vForward + effBoostAccel * dt);
    } else {
      nextBoostV = Math.max(boostCap, vForward - p.boostReturnDecel * dt);
    }
    return Math.max(0, nextBoostV - inducedCornerDrag);
  }

  if (input.accel && !input.brake && !isHandbrakeForward) {
    state.brakeHoldTime = 0;

    if (vForward < 0) {
      const next = vForward + p.reverseRecoveryDecel * dt;
      if (next >= 0) {
        const leftoverDt = dt - Math.abs(vForward) / p.reverseRecoveryDecel;
        return leftoverDt > 0 ? Math.min(effectiveMaxSpeed, effAccelRate * leftoverDt) : 0;
      }
      return next;
    }

    if (vForward < effectiveMaxSpeed) {
      const ratio = clamp(vForward / Math.max(1, effectiveMaxSpeed), 0, 1);
      const surfaceAccelScale = 1 - offRoad * (1 - p.offRoadAccelFactor);
      // Traction-circle sharing: high cornering load leaves less longitudinal grip for acceleration
      const tractionShare = 1 - (p.cornerAccelShare ?? 0.42) * cornerLoad;
      const effAccel = effAccelRate * surfaceAccelScale * tractionShare * (1 - p.accelTaper * ratio * ratio);
      const accelerated = Math.min(effectiveMaxSpeed, vForward + effAccel * dt);
      return Math.max(0, accelerated - inducedCornerDrag);
    }

    // Smooth wind-down after boost ends (on asphalt) or when entering grass above off-road cap
    const bleedDecel = offRoad > 0.05 ? Math.max(p.offRoadDecel, p.boostReturnDecel) : p.boostReturnDecel;
    return Math.max(0, Math.max(effectiveMaxSpeed, vForward - bleedDecel * dt) - inducedCornerDrag);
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
      const decel = effBrakeBase * mult * turnBrakeScale * dt;
      return Math.max(0, vForward - decel);
    }

    state.brakeHoldTime = 0;
    const maxRev = p.maxReverseSpeed * (1 - offRoad * 0.35);
    if (vForward > 0) {
      const next = vForward - effBrakeBase * dt;
      return next <= 0 ? 0 : next;
    }
    return Math.max(-maxRev, vForward - p.reverseAccel * dt);
  }

  if (isHandbrakeForward && !input.accel) {
    // Phase 4.6.1: Spacebar handbrake while coasting slows into drift without ever engaging reverse
    const turnLoad = Math.max(Math.abs(state.steerValue), state.slideFactor);
    const lowSpeedBlend = clamp((vForward - 2) / 5, 0, 1);
    const effectiveTurnLoad = turnLoad * lowSpeedBlend;

    state.brakeHoldTime += dt * (1 - 0.85 * effectiveTurnLoad);
    const mult = Math.min(p.brakeMaxMult, 1 + state.brakeHoldTime * p.brakeRampRate);
    const turnBrakeScale = 1 - p.brakeTurnReduction * effectiveTurnLoad;
    const decel = effBrakeBase * mult * turnBrakeScale * dt;
    return Math.max(0, vForward - decel);
  }

  if (input.accel && (input.brake || isHandbrakeForward)) {
    // Stage 5 / Phase 4.6.1: Simultaneous gas + brake (or Spacebar handbrake) behaves as controlled
    // trail-braking when moving forward (supports quick drift initiation without falling through to coasting)
    // and holds cleanly at rest without reverse creep.
    if (vForward > p.reverseThreshold) {
      const turnLoad = Math.max(Math.abs(state.steerValue), state.slideFactor);
      const lowSpeedBlend = clamp((vForward - 2) / 5, 0, 1);
      const effectiveTurnLoad = turnLoad * lowSpeedBlend;

      state.brakeHoldTime += dt * (0.45 * (1 - 0.85 * effectiveTurnLoad));
      const mult = Math.min(p.brakeMaxMult, 1 + state.brakeHoldTime * p.brakeRampRate);
      const turnBrakeScale = 1 - p.brakeTurnReduction * effectiveTurnLoad;
      const decel = effBrakeBase * 0.55 * mult * turnBrakeScale * dt;
      return Math.max(0, vForward - decel);
    }
    state.brakeHoldTime = 0;
    if (vForward < 0) {
      return Math.min(0, vForward + p.brakeBaseDecel * dt);
    }
    return 0;
  }

  state.brakeHoldTime = 0;
  const absV = Math.abs(vForward);
  if (absV < 1e-4) return 0;

  const aeroDecel = p.coastAeroDrag * absV * Math.sqrt(absV);
  const rollDecel = p.coastRollDrag * (1 + offRoad * 0.75);
  const totalDrop = (aeroDecel + rollDecel) * dt + inducedCornerDrag;

  if (vForward > 0) return Math.max(0, vForward - totalDrop);
  return Math.min(0, vForward + totalDrop);
}

/**
 * Stage 2: Grip-budget lateral slip, progressive slide development, countersteering recovery,
 * gradual grip recovery, and subtle decoupled visual slip angle.
 */
function updateLateralGripAndSlide(state, input, vForward, vLateral, offRoad, dt) {
  const p = CONFIG.player;
  const vs = state.vehicleStats || NEUTRAL_VEHICLE_STATS;
  const gripStat = vs.grip || 1;
  const absForward = Math.abs(vForward);

  // 1. Centripetal cornering demand vs. surface lateral grip budget (scaled by vehicle grip)
  const lateralDemand = absForward * Math.abs(state.yawRate);
  const isTrailBraking = (input.brake || input.drift) && vForward > 4 && Math.abs(state.steerValue) > 0.15;
  const brakeGripScale = isTrailBraking
    ? 1 - p.brakeDriftGripShift * Math.abs(state.steerValue)
    : 1;
  const surfaceGripLimit = Math.max(1, p.lateralGripLimit * gripStat * (1 - offRoad * 0.58) * brakeGripScale);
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
    const surfaceRecoverScale = 1 - offRoad * (1 - p.offRoadSlideRecoverFactor);
    const recoverRate = p.slideRecoverRate * throttleBoost * counterBoost * surfaceRecoverScale;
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
 * Stage 3: Longitudinal & lateral weight transfer + analytic critically-damped suspension
 * for subtle body pitch, roll, and heave. Strictly render-only (never alters physical motion).
 */
function updateBodyDynamics(state, prevSpeed, prevLatSpeed, dt) {
  const p = CONFIG.player;
  const invDt = 1 / Math.max(dt, 1e-4);

  // 1. Longitudinal weight transfer from actual forward acceleration/braking
  //    accel > 0 -> weight shifts rearward (weightLong < 0, nose pitches UP)
  //    accel < 0 -> weight shifts forward  (weightLong > 0, nose dives DOWN)
  const rawLongAccel = clamp((state.speed - prevSpeed) * invDt, -65, 45);
  const targetWeightLong = clamp(-rawLongAccel / Math.max(1, p.weightLongScale), -1, 1);

  // 2. Lateral weight transfer from actual cornering forces (centripetal + lateral slip change)
  //    Turning right (speed > 0, yawRate < 0) pushes weight outward left (weightLat > 0, roll > 0)
  const centripetal = state.speed * state.yawRate;
  const latChange = clamp((state.lateralSpeed - prevLatSpeed) * invDt, -40, 40);
  const effectiveLatForce = -centripetal - latChange * 0.2;
  const targetWeightLat = clamp(effectiveLatForce / Math.max(1, p.weightLatScale), -1, 1);

  // Smooth, gradual weight transfer (no instant snapping)
  const wtAlpha = 1 - Math.exp(-p.weightTransferRate * dt);
  state.weightLong += (targetWeightLong - state.weightLong) * wtAlpha;
  state.weightLat += (targetWeightLat - state.weightLat) * wtAlpha;
  if (Math.abs(targetWeightLong) < 1e-4 && Math.abs(state.weightLong) < 1e-4) state.weightLong = 0;
  if (Math.abs(targetWeightLat) < 1e-4 && Math.abs(state.weightLat) < 1e-4) state.weightLat = 0;

  // 3. Analytic critically-damped spring-damper for pitch & roll (unconditionally stable, zero bounce)
  const omega = Math.max(2, p.suspensionStiffness);
  const expTerm = Math.exp(-omega * dt);

  // Phase 4.8.2: When climbing a ramp, skip flat-road pitch clamp so bodyPitch smoothly tracks ramp incline
  if (!state.onRamp) {
    const targetPitch = -state.weightLong * p.bodyMaxPitch;
    const pitchDiff = state.bodyPitch - targetPitch;
    const pitchTmp = state.bodyPitchVel + omega * pitchDiff;
    state.bodyPitch = clamp(targetPitch + (pitchDiff + pitchTmp * dt) * expTerm, -p.bodyMaxPitch, p.bodyMaxPitch);
    state.bodyPitchVel = (state.bodyPitchVel - pitchTmp * omega * dt) * expTerm;

    if (Math.abs(targetPitch) < 1e-5 && Math.abs(state.bodyPitch) < 1e-5 && Math.abs(state.bodyPitchVel) < 1e-4) {
      state.bodyPitch = 0;
      state.bodyPitchVel = 0;
    }
  } else {
    state.bodyPitchVel = 0;
  }

  const targetRoll = state.weightLat * p.bodyMaxRoll;
  const rollDiff = state.bodyRoll - targetRoll;
  const rollTmp = state.bodyRollVel + omega * rollDiff;
  state.bodyRoll = clamp(targetRoll + (rollDiff + rollTmp * dt) * expTerm, -p.bodyMaxRoll, p.bodyMaxRoll);
  state.bodyRollVel = (state.bodyRollVel - rollTmp * omega * dt) * expTerm;

  if (Math.abs(targetRoll) < 1e-5 && Math.abs(state.bodyRoll) < 1e-5 && Math.abs(state.bodyRollVel) < 1e-4) {
    state.bodyRoll = 0;
    state.bodyRollVel = 0;
  }

  // 4. Subtle bounded vertical suspension compression under load + smooth landing rebound
  if (Math.abs(state.landingCompression) > 1e-4) {
    state.landingCompression *= Math.exp(-p.suspensionStiffness * dt);
    if (Math.abs(state.landingCompression) < 1e-4) state.landingCompression = 0;
  }
  const loadMag = Math.min(1, (Math.abs(state.weightLong) + Math.abs(state.weightLat)) * 0.6);
  const targetHeave = -loadMag * p.bodyMaxHeave;
  state.bodyHeave += (targetHeave - state.bodyHeave) * wtAlpha;
  if (Math.abs(state.bodyHeave) < 1e-5 && loadMag < 1e-4) state.bodyHeave = 0;
  // Combine steady load heave with transient landing compression (clamped so car never clips ground)
  if (state.landingCompression < 0) {
    state.bodyHeave = Math.max(-(p.bodyMaxHeave + p.landingMaxCompression), state.bodyHeave + state.landingCompression * 0.4);
  }
}

/**
 * Pure helper: wrong-way state transition with hysteresis to prevent threshold flickering
 * during sharp turns or off-road repositioning while clearing reliably when aligned correctly.
 *
 * @param {boolean} wasWrongWay
 * @param {number} speed
 * @param {number} headingDot
 * @returns {boolean}
 */
export function evaluateWrongWay(wasWrongWay, speed, headingDot) {
  if (wasWrongWay) {
    // Clear when slowing down or turning back toward the forward track direction
    if (speed <= 1.5 || headingDot > -0.25) return false;
    return true;
  }
  return speed > 3.0 && headingDot < CONFIG.player.wrongWayDotThreshold;
}

/**
 * Controlled arcade recovery: returns an out-of-bounds player cleanly to a safe, obstacle-free
 * asphalt spot at `targetT`, aligned with the track's forward direction, clearing all stale
 * off-road/wrong-way/slip/airborne/boost states without granting any skipped lap progress.
 */
export function recoverPlayerToTrack(state, track, targetT, projScratch) {
  const p = CONFIG.player;
  const roadHW = track.roadHalfWidth !== undefined ? track.roadHalfWidth : CONFIG.roadHalfWidth;

  track.getPointAt(targetT, _recPos);
  track.getTangentAt(targetT, _recTan);
  const tanLen = Math.hypot(_recTan.x, _recTan.z) || 1;
  const tx = _recTan.x / tanLen;
  const tz = _recTan.z / tanLen;
  const lx = -tz;
  const lz = tx;

  // Choose a safe flat asphalt lateral lane (avoid spawning inside a ramp or directly on a boost pad)
  let spawnLat = 0;
  const isBlocked = (lat) => {
    if (track.sampleRamp) {
      track.sampleRamp(targetT, lat, _rampScratch);
      if (_rampScratch.onRamp) return true;
    }
    if (track.sampleBoostPad) {
      track.sampleBoostPad(targetT, lat, _boostScratch);
      if (_boostScratch.onBoost) return true;
    }
    return false;
  };
  if (isBlocked(0)) {
    const sideOffset = roadHW * 0.45;
    if (!isBlocked(-sideOffset)) spawnLat = -sideOffset;
    else if (!isBlocked(sideOffset)) spawnLat = sideOffset;
  }

  state.x = _recPos.x + lx * spawnLat;
  state.z = _recPos.z + lz * spawnLat;
  state.yaw = Math.atan2(-tx, -tz);

  // Gentle, controlled rolling forward speed (no bounce, launch, or spin)
  const safeSpeed = clamp(state.speed > 0 ? state.speed * 0.45 : 0, 0, p.offRoadRecoveryMaxSpeed);
  state.speed = safeSpeed;
  state.vx = tx * safeSpeed;
  state.vz = tz * safeSpeed;
  state.lateralSpeed = 0;
  state.yawRate = 0;
  state.steerValue = 0;
  state.slideFactor = 0;
  state.cornerLoad = 0;
  state.visualSlipYaw = 0;
  state.brakeHoldTime = 0;
  state.weightLong = 0;
  state.weightLat = 0;
  state.bodyPitch = 0;
  state.bodyPitchVel = 0;
  state.bodyRoll = 0;
  state.bodyRollVel = 0;
  state.bodyHeave = 0;

  resetAirborneState(state);
  resetBoostState(state);

  // Sync track-relative state cleanly WITHOUT adding skipped deltaT to state.progress
  state.t = targetT;
  state.lateralDist = spawnLat;
  state.offRoadFactor = 0;
  state.surfaceBlend = 0;
  state.surfaceType = 'asphalt';
  state.isOffRoad = false;
  state.isReversing = false;
  state.isWrongWay = false;
  state.outOfBoundsTimer = 0;
  state.recoveryCooldown = p.offRoadRecoveryCooldown;
  state.recoveryCount += 1;

  if (projScratch) {
    projScratch.t = targetT;
    projScratch.lateralDist = spawnLat;
    projScratch.tanX = tx;
    projScratch.tanZ = tz;
  }
}

/**
 * Windowed nearest-point spline query for anti-exploit progress, with global nearest-segment
 * fallback when off-road so driving across grass and rejoining any road section always resolves
 * true surface (asphalt/curb/grass) and true track direction without stale `state.t`, plus
 * track-relative outer off-road boundary recovery.
 */
function updateTrackProjection(state, track, projScratch, dt) {
  const prevT = state.t;
  const roadHW = track.roadHalfWidth !== undefined ? track.roadHalfWidth : CONFIG.roadHalfWidth;
  const curbW = track.curbWidth !== undefined ? track.curbWidth : CONFIG.curbWidth;

  track.projectPointNear(state.x, state.z, prevT, projScratch);

  let deltaT = projScratch.t - prevT;
  if (deltaT > 0.5) deltaT -= 1;
  else if (deltaT < -0.5) deltaT += 1;

  if (Math.abs(deltaT) <= CONFIG.player.maxProgressStepFraction) {
    state.t = projScratch.t;
    state.progress += deltaT;
  }

  // If windowed projection says off-road, check global nearest road segment so crossing grass
  // to another part of the track never leaves stale off-road drag or opposite-side wrong-way tangent.
  let activeProj = projScratch;
  if (Math.abs(projScratch.lateralDist) > roadHW + curbW && track.projectPointGlobal) {
    track.projectPointGlobal(state.x, state.z, _globalProjScratch);
    if (Math.abs(_globalProjScratch.lateralDist) < Math.abs(projScratch.lateralDist)) {
      activeProj = _globalProjScratch;
      projScratch.t = activeProj.t;
      projScratch.lateralDist = activeProj.lateralDist;
      projScratch.tanX = activeProj.tanX;
      projScratch.tanZ = activeProj.tanZ;

      // Once physically back on the road/curb, resync `state.t` for surface/ramp/boost tracking
      // WITHOUT adding the skipped `deltaT` to `state.progress` (preserves anti-exploit lap guard).
      if (Math.abs(activeProj.lateralDist) <= roadHW + curbW) {
        state.t = activeProj.t;
      }
    }
  }

  const absLat = Math.abs(activeProj.lateralDist);

  // Track-relative outer off-road boundary check (works symmetrically on both sides & all curves)
  if (track.getPointAt && track.getTangentAt && state.recoveryCooldown <= 0) {
    const p = CONFIG.player;
    const maxAllowed = computeOffRoadBoundaryLimit(roadHW, curbW);
    if (absLat > maxAllowed) {
      state.outOfBoundsTimer += dt;
      if (state.outOfBoundsTimer >= p.offRoadRecoveryDelay || absLat > maxAllowed + 12.0) {
        recoverPlayerToTrack(state, track, activeProj.t, projScratch);
        return;
      }
    } else if (absLat < maxAllowed - p.offRoadRecoveryHysteresis) {
      state.outOfBoundsTimer = 0;
    }
  } else {
    state.outOfBoundsTimer = 0;
  }

  state.lateralDist = activeProj.lateralDist;
  state.offRoadFactor = computeOffRoadFactor(absLat, roadHW, curbW);
  state.surfaceType = classifySurface(state.offRoadFactor);
  state.isOffRoad = state.offRoadFactor > 0.05;

  const headX = -Math.sin(state.yaw);
  const headZ = -Math.cos(state.yaw);
  const dot = headX * activeProj.tanX + headZ * activeProj.tanZ;
  state.isWrongWay = evaluateWrongWay(state.isWrongWay, state.speed, dot);
}

/**
 * Classify normalized collision severity [0..1] into discrete feedback tiers.
 * @param {number} severity
 * @returns {'none' | 'light' | 'medium' | 'heavy'}
 */
export function classifyImpactTier(severity) {
  const c = CONFIG.collision;
  if (severity >= c.heavyThreshold) return 'heavy';
  if (severity >= c.mediumThreshold) return 'medium';
  if (severity >= c.lightThreshold) return 'light';
  return 'none';
}

/**
 * Stage 4: Momentum-aware, frame-rate-independent circle collision resolution for
 * player vs. bots or static obstacles (e.g. start/finish arch pillars).
 * - Always depenetrates cleanly so the car never clips or sticks.
 * - Scales speed loss & deflection with normal closing speed and impact angle:
 *   minor side-rubs preserve momentum (~3% loss); heavy head-on hits have real impact (~34% max).
 * - Re-synchronizes (vx, vz, speed, lateralSpeed) and clamps post-impact slip so the car
 *   remains controllable with zero jitter or wild bouncing.
 * - Pure JS, zero heap allocations.
 *
 * @param {ReturnType<typeof createPlayerState>} state
 * @param {number} otherX
 * @param {number} otherZ
 * @param {number} otherVx
 * @param {number} otherVz
 * @param {number} radius
 * @param {{ severity: number, closingSpeed: number, tier?: string, contactX?: number, contactZ?: number, nx?: number, nz?: number } | null} [outInfo=null]
 * @returns {boolean} true if contact occurred
 */
export function resolveCircleCollision(state, otherX, otherZ, otherVx, otherVz, radius, outInfo = null) {
  const dx = state.x - otherX;
  const dz = state.z - otherZ;
  const dSq = dx * dx + dz * dz;
  const radSq = radius * radius;
  if (dSq >= radSq) return false;

  const fx = -Math.sin(state.yaw);
  const fz = -Math.cos(state.yaw);
  const rx = Math.cos(state.yaw);
  const rz = -Math.sin(state.yaw);

  let dist;
  let nx;
  let nz;
  if (dSq > 1e-8) {
    dist = Math.sqrt(dSq);
    nx = dx / dist;
    nz = dz / dist;
  } else {
    // Degenerate center overlap: push cleanly sideways
    dist = 0;
    nx = rx;
    nz = rz;
  }

  // 1. Always depenetrate cleanly (prevents clipping and sticking regardless of cooldown/FPS)
  const overlap = radius - dist + 0.04;
  state.x += nx * overlap;
  state.z += nz * overlap;

  // 2. Normal closing speed (positive only when moving toward obstacle)
  const rvx = state.vx - otherVx;
  const rvz = state.vz - otherVz;
  const closingSpeed = -(rvx * nx + rvz * nz);

  let severity = 0;
  if (closingSpeed > 0.1) {
    const c = CONFIG.collision;
    const p = CONFIG.player;
    severity = clamp(closingSpeed / Math.max(1, CONFIG.maxSpeed), 0, 1);

    // Angle alignment: 0 = pure side-rub, 1 = direct head-on hit
    const headAlign = Math.abs(nx * fx + nz * fz);
    const speedLossFrac =
      c.minSpeedLoss + (c.maxSpeedLoss - c.minSpeedLoss) * severity * (0.35 + 0.65 * headAlign);

    // Controlled normal deflection (capped so car never pinballs wildly)
    const deflect = Math.min(c.maxDeflectSpeed, closingSpeed * (1 + c.restitution));
    const postVx = state.vx + nx * deflect;
    const postVz = state.vz + nz * deflect;

    // Project back into car-local basis so speed & lateralSpeed stay 100% consistent
    const rawForward = postVx * fx + postVz * fz;
    const rawLateral = postVx * rx + postVz * rz;
    const nextForward = rawForward * (1 - speedLossFrac);
    const maxLat = Math.max(3.0, Math.abs(nextForward) * p.maxSlipRatio);
    const nextLateral = clamp(rawLateral, -maxLat, maxLat);

    state.speed = nextForward;
    state.lateralSpeed = nextLateral;
    state.vx = fx * nextForward + rx * nextLateral;
    state.vz = fz * nextForward + rz * nextLateral;

    // Mild yaw stabilization on heavy impact so car stays controllable
    state.yawRate *= 1 - 0.35 * severity;

    // Subtle chassis jolt in Stage 3 suspension velocities (visual-only)
    const sideAlign = nx * rx + nz * rz;
    state.bodyPitchVel = clamp(state.bodyPitchVel - severity * headAlign * 0.45, -1.2, 1.2);
    state.bodyRollVel = clamp(state.bodyRollVel + severity * sideAlign * 0.55, -1.2, 1.2);
  }

  if (outInfo) {
    outInfo.severity = severity;
    outInfo.closingSpeed = closingSpeed > 0 ? closingSpeed : 0;
    outInfo.tier = classifyImpactTier(severity);
    outInfo.contactX = (state.x + otherX) * 0.5;
    outInfo.contactZ = (state.z + otherZ) * 0.5;
    outInfo.nx = nx;
    outInfo.nz = nz;
  }
  return true;
}

/**
 * Stage 6: Airborne physics step (strictly separated from ground grip & surface drag).
 * - Exact midpoint gravity integration for frame-rate independence across 30/60/144 FPS.
 * - Preserves horizontal momentum & drift with gentle air drag only.
 * - Provides limited air steering & subtle pitch/roll orientation control.
 * - Detects landing cleanly at y <= 0 with velocity-based impact, suspension compression,
 *   and smooth re-entry to grounded driving without snapping or teleporting.
 */
function stepAirbornePhysics(state, input, targetSteer, dt) {
  const p = CONFIG.player;

  // 1. Limited air steering (reduced yaw authority; car cannot fly like a plane or spin wildly)
  const steerRate = Math.abs(targetSteer) < Math.abs(state.steerValue) ? p.steerReturnRate : p.steerTurnRate;
  state.steerValue += (targetSteer - state.steerValue) * (1 - Math.exp(-steerRate * dt));
  if (targetSteer === 0 && Math.abs(state.steerValue) < 1e-4) state.steerValue = 0;

  const maxAirYaw = p.yawRateMax * p.airControlRate;
  const targetYawRate = -state.steerValue * maxAirYaw;
  const yawAlpha = 1 - Math.exp(-8.5 * dt);
  const prevYawRate = state.yawRate;
  state.yawRate += (targetYawRate - state.yawRate) * yawAlpha;
  const avgYawRate = (prevYawRate + state.yawRate) * 0.5;
  state.yaw += avgYawRate * dt;

  // 2. Preserve horizontal momentum with very light aerodynamic air drag only (no ground grip!)
  const dragScale = Math.exp(-p.airDrag * dt);
  state.vx *= dragScale;
  state.vz *= dragScale;
  state.x += state.vx * dt;
  state.z += state.vz * dt;

  // Keep speed & lateralSpeed readouts synchronized with current heading
  const fx = -Math.sin(state.yaw);
  const fz = -Math.cos(state.yaw);
  const rx = Math.cos(state.yaw);
  const rz = -Math.sin(state.yaw);
  state.speed = state.vx * fx + state.vz * fz;
  state.lateralSpeed = state.vx * rx + state.vz * rz;
  state.isReversing = state.speed < -0.35;

  // 3. Exact midpoint gravity integration (frame-rate independent jump arc)
  const prevVy = state.vy;
  state.vy -= p.gravity * dt;
  state.y += (prevVy + state.vy) * 0.5 * dt;
  state.airTime += dt;
  if (state.y > state.peakJumpHeight) {
    state.peakJumpHeight = state.y;
  }

  // 4. Visual airborne orientation (flight angle + subtle optional pitch/roll trim)
  const horizSpeed = Math.hypot(state.vx, state.vz);
  const flightAngle = Math.atan2(state.vy, Math.max(horizSpeed, 12)) * p.airPitchScale;
  const inputPitchTrim = input.accel && !input.brake ? 0.055 : input.brake && !input.accel ? -0.055 : 0;
  const targetAirPitch = clamp(flightAngle + inputPitchTrim, -p.airMaxPitch, p.airMaxPitch);
  const targetAirRoll = clamp(state.steerValue * 0.10, -0.12, 0.12);
  const orientAlpha = 1 - Math.exp(-7.5 * dt);
  state.airPitch += (targetAirPitch - state.airPitch) * orientAlpha;
  state.airRoll += (targetAirRoll - state.airRoll) * orientAlpha;

  // Sync Stage 3 visual angles smoothly while airborne so landing has zero visual snap
  state.bodyPitch = state.airPitch;
  state.bodyRoll = state.airRoll;
  state.bodyPitchVel = 0;
  state.bodyRollVel = 0;
  state.bodyHeave *= Math.exp(-8 * dt);
  state.weightLong *= Math.exp(-6 * dt);
  state.weightLat *= Math.exp(-6 * dt);

  // Phase 4.8.2: Smoothly decay grounded slide/load/visual-slip states & clear brake hold while airborne
  state.brakeHoldTime = 0;
  state.slideFactor *= Math.exp(-6.0 * dt);
  if (state.slideFactor < 1e-4) state.slideFactor = 0;
  state.cornerLoad *= Math.exp(-8.0 * dt);
  if (state.cornerLoad < 1e-4) state.cornerLoad = 0;
  state.visualSlipYaw *= Math.exp(-8.5 * dt);
  if (Math.abs(state.visualSlipYaw) < 1e-4) state.visualSlipYaw = 0;

  // 5. Landing detection & response at road/ground level (y <= 0)
  if (state.y <= 0) {
    const impactSpeed = Math.max(0, -state.vy);
    const impactNorm = clamp(
      (impactSpeed - p.landingSoftThreshold) / Math.max(1, p.landingHardThreshold - p.landingSoftThreshold),
      0,
      1,
    );

    state.y = 0;
    state.vy = 0;
    state.isAirborne = false;
    state.onRamp = false;
    state.rampSlope = 0;
    state.lastLandingImpact = impactNorm;

    // Preserve momentum on soft/normal landings; small controlled scrub on very hard landings only
    const hardExcess = impactNorm > 0.6 ? (impactNorm - 0.6) / 0.4 : 0;
    const speedKeep = 1 - p.landingMaxSpeedLoss * hardExcess;
    const nextForward = state.speed * speedKeep;
    const maxLat = Math.max(1.5, Math.abs(nextForward) * p.maxSlipRatio);
    const nextLateral = clamp(state.lateralSpeed * speedKeep, -maxLat, maxLat);

    state.speed = nextForward;
    state.lateralSpeed = nextLateral;
    state.vx = fx * nextForward + rx * nextLateral;
    state.vz = fz * nextForward + rz * nextLateral;

    // Tactile suspension compression & nose-dip impulse into Stage 3 critically-damped suspension
    const feedbackScale = 0.25 + 0.75 * impactNorm;
    state.landingCompression = -p.landingMaxCompression * feedbackScale;
    state.bodyPitchVel = clamp(-feedbackScale * p.landingPitchKick, -1.6, 0);
    state.airPitch = 0;
    state.airRoll = 0;
  }
}

/**
 * Physical side-skirt / back-wall collision when a grounded car runs into the raised body
 * of a ramp instead of entering its low front approach surface.
 * Prevents phasing through the ramp and never applies upward launch velocity.
 */
function resolveRampWallCollision(state, projScratch, rampInfo) {
  const c = CONFIG.collision;
  const p = CONFIG.player;
  const tx = projScratch.tanX;
  const tz = projScratch.tanZ;
  const lx = -tz;
  const lz = tx;

  const fx = -Math.sin(state.yaw);
  const fz = -Math.cos(state.yaw);
  const rx = Math.cos(state.yaw);
  const rz = -Math.sin(state.yaw);

  const velAlongTan = state.vx * tx + state.vz * tz;
  const headingDot = fx * tx + fz * tz;
  const isBackWall = rampInfo.u >= 0.85 && (velAlongTan < -0.5 || headingDot < -0.35);

  let nx;
  let nz;
  if (isBackWall) {
    // Push cleanly out past the vertical back face along +tangent
    nx = tx;
    nz = tz;
    const rampLen = CONFIG.ramps ? CONFIG.ramps.length : 18.0;
    const pushDist = clamp((1.0 - rampInfo.u) * rampLen + 0.35, 0.25, 2.2);
    state.x += nx * pushDist;
    state.z += nz * pushDist;
  } else {
    // Push cleanly outside the left or right ramp side skirt
    const latCenter = rampInfo.latCenter || 0;
    const halfW = rampInfo.halfWidth || (CONFIG.roadHalfWidth * CONFIG.ramps.widthFraction);
    const latOffsetFromRamp = state.lateralDist - latCenter;
    const sideSign = latOffsetFromRamp >= 0 ? 1 : -1;
    nx = lx * sideSign;
    nz = lz * sideSign;
    const targetEdge = halfW + 0.15;
    const pen = Math.max(0.12, targetEdge - Math.abs(latOffsetFromRamp));
    state.x += nx * pen;
    state.z += nz * pen;
    state.lateralDist = latCenter + sideSign * targetEdge;
  }

  // Momentum-aware impact deflection (reuses Stage 4 collision tuning; zero upward launch)
  const closingSpeed = -(state.vx * nx + state.vz * nz);
  let severity = 0;
  if (closingSpeed > 0.1) {
    severity = clamp(closingSpeed / Math.max(1, CONFIG.maxSpeed), 0, 1);
    const headAlign = Math.abs(nx * fx + nz * fz);
    const speedLossFrac =
      c.minSpeedLoss + (c.maxSpeedLoss - c.minSpeedLoss) * severity * (0.35 + 0.65 * headAlign);

    const deflect = Math.min(c.maxDeflectSpeed, closingSpeed * (1 + c.restitution));
    const postVx = state.vx + nx * deflect;
    const postVz = state.vz + nz * deflect;

    const rawForward = postVx * fx + postVz * fz;
    const rawLateral = postVx * rx + postVz * rz;
    const nextForward = rawForward * (1 - speedLossFrac);
    const maxLat = Math.max(3.0, Math.abs(nextForward) * p.maxSlipRatio);
    const nextLateral = clamp(rawLateral, -maxLat, maxLat);

    state.speed = nextForward;
    state.lateralSpeed = nextLateral;
    state.vx = fx * nextForward + rx * nextLateral;
    state.vz = fz * nextForward + rz * nextLateral;
    state.yawRate *= 1 - 0.35 * severity;

    const sideAlign = nx * rx + nz * rz;
    state.bodyPitchVel = clamp(state.bodyPitchVel - severity * headAlign * 0.45, -1.2, 1.2);
    state.bodyRollVel = clamp(state.bodyRollVel + severity * sideAlign * 0.55, -1.2, 1.2);
  }

  state.y = 0;
  state.vy = 0;
  state.isAirborne = false;
  state.onRamp = false;
  state.lastRampImpactSeverity = severity;
}

/**
 * Stage 6: Ramp surface tracking, side/back wall collision & clean directional takeoff when grounded.
 * Only climbs/launches when entering the low front approach surface aligned with ramp travel direction;
 * side or rear impacts against the raised ramp body resolve as physical wall collisions (no jump).
 */
function updateRampAndTakeoff(state, track, projScratch, dt) {
  const p = CONFIG.player;
  track.sampleRamp(state.t, state.lateralDist, _rampScratch);

  const headX = -Math.sin(state.yaw);
  const headZ = -Math.cos(state.yaw);
  const headingDot = headX * projScratch.tanX + headZ * projScratch.tanZ;
  const horizSpd = Math.hypot(state.vx, state.vz);
  const velDot = horizSpd > 0.25 ? (state.vx * projScratch.tanX + state.vz * projScratch.tanZ) / horizSpd : headingDot;
  const isValidForwardEntry = headingDot > 0.50 && velDot > 0.45 && state.speed >= 0;

  const onCooldown =
    _rampScratch.onRamp &&
    _rampScratch.rampId === state.rampCooldownId &&
    state.rampCooldownTimer > 0;

  if (_rampScratch.onRamp) {
    // Physical side/back wall check: if NOT already riding the ramp and ramp height exceeds
    // low front approach clearance (~0.38u), the car hit a solid side skirt or back wall!
    const stepUpClearance = 0.38;
    if (!state.onRamp && _rampScratch.height > state.y + stepUpClearance) {
      resolveRampWallCollision(state, projScratch, _rampScratch);
      return;
    }

    if (!onCooldown && isValidForwardEntry) {
      // Riding up the ramp surface cleanly
      state.onRamp = true;
      state.activeRampId = _rampScratch.rampId;
      state.lastRampU = _rampScratch.u;
      state.y = _rampScratch.height;
      state.rampSlope = _rampScratch.slope;

      // Smoothly tilt visual body pitch up to match ramp incline while climbing
      const rampAngle = clamp(Math.atan(_rampScratch.slope), 0, p.airMaxPitch);
      const pitchAlpha = 1 - Math.exp(-16 * dt);
      state.bodyPitch += (rampAngle - state.bodyPitch) * pitchAlpha;

      // Trigger takeoff cleanly at the ramp lip when moving fast enough
      if (_rampScratch.u >= 0.92 && state.speed >= p.jumpMinSpeed) {
        const launchVy = clamp(state.speed * _rampScratch.slope * p.jumpLaunchScale, 0, p.jumpMaxVy);
        if (launchVy >= p.jumpMinVy) {
          state.isAirborne = true;
          state.onRamp = false;
          state.vy = launchVy;
          state.airTime = 0;
          state.peakJumpHeight = state.y;
          state.airPitch = state.bodyPitch;
          state.airRoll = state.bodyRoll;
          state.rampCooldownId = _rampScratch.rampId;
          state.rampCooldownTimer = p.rampReTriggerCooldown;
        }
      }
      return;
    }

    // Crossing the low front entry laterally or in reverse without hitting the raised body:
    // remain grounded cleanly (no jump, no launch)
    if (!state.onRamp) {
      state.y = 0;
      return;
    }
  }

  // Just left a ramp (either crossed lip between frames or drove off side edge)
  if (state.onRamp) {
    const prevRampId = state.activeRampId;
    const prevU = state.lastRampU;
    const prevSlope = state.rampSlope;
    state.onRamp = false;
    state.activeRampId = -1;
    state.lastRampU = 0;
    state.rampSlope = 0;

    if (prevU >= 0.55 && state.speed >= p.jumpMinSpeed && isValidForwardEntry) {
      const launchVy = clamp(state.speed * prevSlope * p.jumpLaunchScale, 0, p.jumpMaxVy);
      if (launchVy >= p.jumpMinVy) {
        state.isAirborne = true;
        state.vy = launchVy;
        state.airTime = 0;
        state.peakJumpHeight = state.y;
        state.airPitch = state.bodyPitch;
        state.airRoll = state.bodyRoll;
        state.rampCooldownId = prevRampId;
        state.rampCooldownTimer = p.rampReTriggerCooldown;
        return;
      }
    }

    // Drove off ramp edge slowly while elevated -> fall smoothly under gravity (no teleport)
    if (state.y > 0.12) {
      state.isAirborne = true;
      state.vy = 0;
      state.airTime = 0;
      state.peakJumpHeight = state.y;
      state.airPitch = state.bodyPitch;
      state.airRoll = state.bodyRoll;
      state.rampCooldownId = prevRampId;
      state.rampCooldownTimer = p.rampReTriggerCooldown;
      return;
    }

    state.y = 0;
  } else if (state.y > 0) {
    state.y = 0;
  }
}

/**
 * Stage 7: Directional, single-crossing boost pad detection & activation when grounded.
 */
function updateBoostPadInteraction(state, track, projScratch) {
  const p = CONFIG.player;
  track.sampleBoostPad(state.t, state.lateralDist, _boostScratch);

  if (!_boostScratch.onBoost) {
    state.onBoostPad = false;
    return;
  }

  const padId = _boostScratch.padId;
  const alreadyOnSamePad = state.onBoostPad && state.lastBoostPadId === padId;
  const onCooldown = padId === state.boostPadCooldownId && state.boostPadCooldownTimer > 0;
  state.onBoostPad = true;

  if (alreadyOnSamePad || onCooldown) return;

  // Require forward movement aligned with the boost pad direction (no wrong-way activation)
  const headX = -Math.sin(state.yaw);
  const headZ = -Math.cos(state.yaw);
  const headingDot = headX * projScratch.tanX + headZ * projScratch.tanZ;
  if (headingDot <= 0.35 || state.speed < p.boostMinSpeed) return;

  state.boostTimer = p.boostDuration;
  state.boostPadCooldownId = padId;
  state.boostPadCooldownTimer = p.boostCooldown;
  state.lastBoostPadId = padId;
  state.boostTriggerCount += 1;
}

/**
 * Advance the free-roam arcade player physics by `dt` seconds.
 * Pure, deterministic, frame-rate independent, zero heap allocations.
 *
 * @param {ReturnType<typeof createPlayerState>} state
 * @param {{ accel: boolean, brake: boolean, steer: number }} input
 * @param {number} dt
 * @param {{ projectPointNear: Function, sampleRamp?: Function, sampleBoostPad?: Function, length: number, roadHalfWidth?: number, curbWidth?: number } | null} track
 * @param {{ t: number, lateralDist: number, tanX: number, tanZ: number }} projScratch
 * @param {boolean} [isBrakingToStop=false]
 */
export function stepPlayerPhysics(state, input, dt, track, projScratch, isBrakingToStop = false) {
  if (dt <= 0) return;

  state.lastRampImpactSeverity = 0;
  if (state.rampCooldownTimer > 0) {
    state.rampCooldownTimer = Math.max(0, state.rampCooldownTimer - dt);
  }
  if (state.boostPadCooldownTimer > 0) {
    state.boostPadCooldownTimer = Math.max(0, state.boostPadCooldownTimer - dt);
  }
  if (state.boostTimer > 0) {
    state.boostTimer = Math.max(0, state.boostTimer - dt);
  }
  if (state.recoveryCooldown > 0) {
    state.recoveryCooldown = Math.max(0, state.recoveryCooldown - dt);
  }

  const targetSteer = isBrakingToStop ? 0 : input.steer;

  // Stage 6: Dedicated airborne physics path (strictly isolated from ground grip & surface drag)
  if (state.isAirborne) {
    stepAirbornePhysics(state, input, targetSteer, dt);

    const limit = CONFIG.worldSoftBoundary;
    if (state.x > limit) { state.x = limit; if (state.vx > 0) state.vx = 0; }
    else if (state.x < -limit) { state.x = -limit; if (state.vx < 0) state.vx = 0; }
    if (state.z > limit) { state.z = limit; if (state.vz > 0) state.vz = 0; }
    else if (state.z < -limit) { state.z = -limit; if (state.vz < 0) state.vz = 0; }

    if (track) {
      updateTrackProjection(state, track, projScratch, dt);
    }
    return;
  }

  // Stage 4: Smoothly blend active surface factor toward spatial offRoadFactor (zero 1-frame grip spikes)
  const surfAlpha = 1 - Math.exp(-CONFIG.player.surfaceTransitionRate * dt);
  state.surfaceBlend += (state.offRoadFactor - state.surfaceBlend) * surfAlpha;
  if (Math.abs(state.offRoadFactor - state.surfaceBlend) < 1e-4) {
    state.surfaceBlend = state.offRoadFactor;
  }
  state.surfaceType = classifySurface(state.offRoadFactor);

  const off = state.surfaceBlend;

  // 1. Asymmetric steering & yaw angular inertia (with bounded Phase 4.8.3 Space drift turn-in assist)
  const isDriftHeld = !isBrakingToStop && Boolean(input && input.drift);
  const midYaw = updateSteeringAndYaw(state, targetSteer, off, dt, isDriftHeld);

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
      const keepRatio = 0.96 - 0.14 * state.slideFactor;
      prevForward = rawForward + Math.sign(rawForward) * projLoss * keepRatio;
    }
  }

  // 3. Longitudinal speed update (Stage 1)
  const prevSpeedForBody = state.speed;
  const prevLatForBody = state.lateralSpeed;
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

  // 5. Weight transfer, suspension & subtle body dynamics (Stage 3, visual-only)
  updateBodyDynamics(state, prevSpeedForBody, prevLatForBody, dt);

  // Soft boundary ONLY at far edge of the huge ground plane (~990 units from center)
  const limit = CONFIG.worldSoftBoundary;
  let hitWorldEdge = false;
  if (state.x > limit) {
    state.x = limit;
    if (state.vx > 0) {
      state.vx = 0;
      hitWorldEdge = true;
    }
  } else if (state.x < -limit) {
    state.x = -limit;
    if (state.vx < 0) {
      state.vx = 0;
      hitWorldEdge = true;
    }
  }
  if (state.z > limit) {
    state.z = limit;
    if (state.vz > 0) {
      state.vz = 0;
      hitWorldEdge = true;
    }
  } else if (state.z < -limit) {
    state.z = -limit;
    if (state.vz < 0) {
      state.vz = 0;
      hitWorldEdge = true;
    }
  }
  if (hitWorldEdge) {
    state.speed = state.vx * fx + state.vz * fz;
    state.lateralSpeed = state.vx * rx + state.vz * rz;
  }

  // 6. Windowed nearest-point spline query + Stage 6 ramp tracking + Stage 7 boost pads
  if (track) {
    const prevRecCount = state.recoveryCount;
    updateTrackProjection(state, track, projScratch, dt);
    if (state.recoveryCount === prevRecCount) {
      if (track.sampleBoostPad && !state.isAirborne) {
        updateBoostPadInteraction(state, track, projScratch);
      }
      if (track.sampleRamp) {
        updateRampAndTakeoff(state, track, projScratch, dt);
      }
    }
  }
}

/**
 * Reset all Stage 6 ramp/airborne fields on an AI bot cleanly.
 * @param {object} bot
 */
export function resetBotAirborneState(bot) {
  bot.y = 0;
  bot.vy = 0;
  bot.isAirborne = false;
  bot.onRamp = false;
  bot.rampSlope = 0;
  bot.activeRampId = -1;
  bot.lastRampU = 0;
  bot.rampCooldownId = -1;
  bot.rampCooldownTimer = 0;
  bot.pitch = 0;
  bot.peakJumpHeight = 0;
  bot.lastLandingImpact = 0;
  bot.airLateralVel = 0;
}

/**
 * Stage 6: Shared ramp climbing, takeoff, airborne gravity, and landing physics for AI bots.
 * Reuses exact CONFIG.player Stage 6 jump/gravity/drag/landing parameters and track.sampleRamp
 * so AI cars experience the same physical ramp arcs as the player (zero heap allocations).
 *
 * @param {object} bot
 * @param {{ sampleRamp?: Function, length: number, roadHalfWidth?: number } | null} track
 * @param {number} dt
 */
export function stepBotRampAndAirPhysics(bot, track, dt) {
  if (dt <= 0) return;
  const p = CONFIG.player;

  if (bot.rampCooldownTimer > 0) {
    bot.rampCooldownTimer = Math.max(0, bot.rampCooldownTimer - dt);
  }

  // 1. Airborne branch: exact midpoint gravity, preserved momentum, limited lateral damping, landing
  if (bot.isAirborne) {
    bot.speed *= Math.exp(-p.airDrag * dt);

    const prevVy = bot.vy;
    bot.vy -= p.gravity * dt;
    bot.y += (prevVy + bot.vy) * 0.5 * dt;
    if (bot.y > bot.peakJumpHeight) {
      bot.peakJumpHeight = bot.y;
    }

    // Limited, stable air trajectory correction (keeps bot safely over the road without teleporting)
    bot.airLateralVel *= Math.exp(-2.8 * dt);
    const maxSafeLane = (track && track.roadHalfWidth ? track.roadHalfWidth : CONFIG.roadHalfWidth) * CONFIG.bots.maxSafeLaneFraction;
    bot.lateralOffset = clamp(bot.lateralOffset + bot.airLateralVel * dt, -maxSafeLane, maxSafeLane);

    // Smooth airborne pitch tracking flight angle
    const targetPitch = clamp(
      Math.atan2(bot.vy, Math.max(Math.abs(bot.speed), 12)) * p.airPitchScale,
      -p.airMaxPitch,
      p.airMaxPitch,
    );
    bot.pitch += (targetPitch - bot.pitch) * (1 - Math.exp(-7.5 * dt));

    // Landing detection & smooth re-entry to ground driving
    if (bot.y <= 0) {
      const impactSpeed = Math.max(0, -bot.vy);
      const impactNorm = clamp(
        (impactSpeed - p.landingSoftThreshold) / Math.max(1, p.landingHardThreshold - p.landingSoftThreshold),
        0,
        1,
      );
      bot.y = 0;
      bot.vy = 0;
      bot.isAirborne = false;
      bot.onRamp = false;
      bot.rampSlope = 0;
      bot.airLateralVel = 0;
      bot.lastLandingImpact = impactNorm;

      // Same gentle momentum preservation as player on hard landings
      const hardExcess = impactNorm > 0.6 ? (impactNorm - 0.6) / 0.4 : 0;
      bot.speed *= 1 - p.landingMaxSpeedLoss * hardExcess;
    }
    return;
  }

  // 2. Grounded branch: query shared ramp surface at bot's (t, lateralOffset)
  if (track && track.sampleRamp) {
    track.sampleRamp(bot.t, bot.lateralOffset, _rampScratch);
    const onCooldown =
      _rampScratch.onRamp &&
      _rampScratch.rampId === bot.rampCooldownId &&
      bot.rampCooldownTimer > 0;

    if (_rampScratch.onRamp && !onCooldown && bot.speed >= 0) {
      bot.onRamp = true;
      bot.activeRampId = _rampScratch.rampId;
      bot.lastRampU = _rampScratch.u;
      bot.y = _rampScratch.height;
      bot.rampSlope = _rampScratch.slope;

      const rampAngle = clamp(Math.atan(_rampScratch.slope), 0, p.airMaxPitch);
      bot.pitch += (rampAngle - bot.pitch) * (1 - Math.exp(-16 * dt));

      if (_rampScratch.u >= 0.92 && bot.speed >= p.jumpMinSpeed) {
        const launchVy = clamp(bot.speed * _rampScratch.slope * p.jumpLaunchScale, 0, p.jumpMaxVy);
        if (launchVy >= p.jumpMinVy) {
          bot.isAirborne = true;
          bot.onRamp = false;
          bot.vy = launchVy;
          bot.peakJumpHeight = bot.y;
          bot.rampCooldownId = _rampScratch.rampId;
          bot.rampCooldownTimer = p.rampReTriggerCooldown;
          bot.airLateralVel = clamp((bot.lateralOffset - bot.prevLateral) / Math.max(dt, 1e-4), -4, 4);
        }
      }
      return;
    }

    if (bot.onRamp) {
      const prevRampId = bot.activeRampId;
      const prevU = bot.lastRampU;
      const prevSlope = bot.rampSlope;
      bot.onRamp = false;
      bot.activeRampId = -1;
      bot.lastRampU = 0;
      bot.rampSlope = 0;

      if (prevU >= 0.55 && bot.speed >= p.jumpMinSpeed) {
        const launchVy = clamp(bot.speed * prevSlope * p.jumpLaunchScale, 0, p.jumpMaxVy);
        if (launchVy >= p.jumpMinVy) {
          bot.isAirborne = true;
          bot.vy = launchVy;
          bot.peakJumpHeight = bot.y;
          bot.rampCooldownId = prevRampId;
          bot.rampCooldownTimer = p.rampReTriggerCooldown;
          bot.airLateralVel = clamp((bot.lateralOffset - bot.prevLateral) / Math.max(dt, 1e-4), -4, 4);
          return;
        }
      }

      if (bot.y > 0.12) {
        bot.isAirborne = true;
        bot.vy = 0;
        bot.peakJumpHeight = bot.y;
        bot.rampCooldownId = prevRampId;
        bot.rampCooldownTimer = p.rampReTriggerCooldown;
        bot.airLateralVel = 0;
        return;
      }
      bot.y = 0;
    }
  }

  // Smoothly return grounded bot pitch to level on flat road
  bot.y = 0;
  bot.pitch *= Math.exp(-11 * dt);
  if (Math.abs(bot.pitch) < 1e-4) bot.pitch = 0;
}

/**
 * Reset all Stage 7 boost pad fields on an AI bot cleanly.
 * @param {object} bot
 */
export function resetBotBoostState(bot) {
  bot.boostTimer = 0;
  bot.boostPadCooldownId = -1;
  bot.boostPadCooldownTimer = 0;
  bot.lastBoostPadId = -1;
  bot.onBoostPad = false;
  bot.boostTriggerCount = 0;
}

/**
 * Stage 7: Shared boost pad detection & timer update for AI bots.
 * Reuses CONFIG.player boost parameters and track.sampleBoostPad with single-crossing & cooldown protection.
 * Returns the active temporary speed bonus (0 when not boosting).
 *
 * @param {object} bot
 * @param {{ sampleBoostPad?: Function } | null} track
 * @param {number} dt
 * @returns {number}
 */
export function stepBotBoostPhysics(bot, track, dt) {
  if (dt <= 0) return 0;
  const p = CONFIG.player;

  if (bot.boostPadCooldownTimer > 0) {
    bot.boostPadCooldownTimer = Math.max(0, bot.boostPadCooldownTimer - dt);
  }
  if (bot.boostTimer > 0) {
    bot.boostTimer = Math.max(0, bot.boostTimer - dt);
  }

  if (!bot.isAirborne && track && track.sampleBoostPad) {
    track.sampleBoostPad(bot.t, bot.lateralOffset, _boostScratch);
    if (!_boostScratch.onBoost) {
      bot.onBoostPad = false;
    } else {
      const padId = _boostScratch.padId;
      const alreadyOnSame = bot.onBoostPad && bot.lastBoostPadId === padId;
      const onCooldown = padId === bot.boostPadCooldownId && bot.boostPadCooldownTimer > 0;
      bot.onBoostPad = true;

      if (!alreadyOnSame && !onCooldown && bot.speed >= p.boostMinSpeed) {
        bot.boostTimer = p.boostDuration;
        bot.boostPadCooldownId = padId;
        bot.boostPadCooldownTimer = p.boostCooldown;
        bot.lastBoostPadId = padId;
        bot.boostTriggerCount += 1;
      }
    }
  }

  return bot.boostTimer > 0 ? p.boostSpeedBonus * 0.85 : 0;
}
