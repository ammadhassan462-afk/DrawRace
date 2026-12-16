import { CONFIG } from './config.js';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Pure, zero-allocation Stage 8.6 helper:
 * Determine whether the player car should emit asphalt/curb rear tire skid marks,
 * along with slip-scaled intensity, alpha, and ribbon half-width.
 *
 * Rules:
 * - Never emits while airborne, on a ramp, or on grass.
 * - Normal straight driving never produces marks.
 * - Triggers progressively on genuine lateral slip/drifting, heavy braking scrub,
 *   or collision-induced lateral scrub.
 *
 * @param {object} player
 * @param {number} collisionScrubTimer
 * @param {{ active: boolean, intensity: number, alpha: number, halfWidth: number }} out
 */
export function evaluatePlayerSkidState(player, collisionScrubTimer, out) {
  const fx = CONFIG.fx;
  const absSpeed = Math.abs(player.speed || 0);
  const surface = player.surfaceType || 'asphalt';

  if (player.isAirborne || player.onRamp || surface === 'grass' || absSpeed < fx.skidMinSpeed) {
    out.active = false;
    out.intensity = 0;
    out.alpha = 0;
    out.halfWidth = 0.14;
    return out;
  }

  const slide = player.slideFactor || 0;
  const latSpeed = Math.abs(player.lateralSpeed || 0);
  const brakeHold = player.brakeHoldTime || 0;

  let intensity = 0;

  // 1. Genuine lateral slip / sustained drifting
  if (slide > fx.skidMinSlide) {
    const slideNorm = clamp((slide - fx.skidMinSlide) / Math.max(0.01, 1 - fx.skidMinSlide), 0, 1);
    const latBoost = clamp(latSpeed / 12.0, 0, 1);
    intensity = Math.max(intensity, 0.25 + 0.75 * (slideNorm * 0.75 + latBoost * 0.25));
  }

  // 2. Heavy braking tire scrub at speed (forward motion only)
  if (brakeHold >= fx.skidBrakeHoldMin && (player.speed || 0) >= fx.skidBrakeSpeedMin) {
    const brakeNorm = clamp((brakeHold - fx.skidBrakeHoldMin) / 0.55, 0, 1);
    const speedNorm = clamp((absSpeed - fx.skidBrakeSpeedMin) / 22.0, 0, 1);
    intensity = Math.max(intensity, 0.22 + 0.42 * brakeNorm * (0.5 + 0.5 * speedNorm));
  }

  // 3. Collision-induced lateral tire scrub
  if (collisionScrubTimer > 0 && latSpeed > 2.2) {
    const colNorm = clamp(latSpeed / 10.0, 0, 1);
    intensity = Math.max(intensity, 0.35 + 0.55 * colNorm);
  }

  if (intensity <= 0.01 || fx.skidIntensity <= 0.02) {
    out.active = false;
    out.intensity = 0;
    out.alpha = 0;
    out.halfWidth = 0.14;
    return out;
  }

  const scaled = clamp(intensity * fx.skidIntensity, 0, 1.25);
  // Stage 4.3.1B: Clear dark rubber contrast (0.34..0.76) and realistic rear-tire half-width (0.24..0.34u)
  out.active = true;
  out.intensity = clamp(intensity, 0, 1);
  out.alpha = clamp((0.34 + 0.42 * out.intensity) * fx.skidIntensity, 0.20, 0.78);
  out.halfWidth = 0.24 + 0.10 * Math.min(1, scaled);
  return out;
}

/**
 * Pure, zero-allocation Stage 8.6 helper:
 * Compute smooth fading opacity for an aging skid quad inside the ring buffer.
 *
 * @param {number} baseAlpha
 * @param {number} remainingLife
 * @param {number} fadeWindow
 * @returns {number}
 */
export function computeSkidAgeAlpha(baseAlpha, remainingLife, fadeWindow) {
  if (remainingLife <= 0 || baseAlpha <= 0) return 0;
  if (fadeWindow <= 0 || remainingLife >= fadeWindow) return baseAlpha;
  const t = clamp(remainingLife / fadeWindow, 0, 1);
  // Smooth ease-out fade so marks dissolve gently instead of popping
  return baseAlpha * t * t;
}

/**
 * Pure, zero-allocation Stage 8.6 helper:
 * Determine player rear-tire smoke or grass-dust emission mode, intensity, and spawn rate.
 *
 * Rules:
 * - Strictly disabled when airborne or on ramp.
 * - Normal asphalt driving produces zero smoke.
 * - Mild slip produces light wispy smoke; sustained drifting produces noticeably richer smoke.
 * - Heavy braking at speed produces short controlled scrub smoke.
 * - Grass off-road driving at speed emits restrained earthy dust (never spams).
 *
 * @param {object} player
 * @param {number} collisionScrubTimer
 * @param {{ mode: 'none' | 'drift' | 'brake' | 'grass', intensity: number, rate: number }} out
 */
export function evaluatePlayerSmokeState(player, collisionScrubTimer, out) {
  const fx = CONFIG.fx;
  const absSpeed = Math.abs(player.speed || 0);
  const surface = player.surfaceType || 'asphalt';

  if (player.isAirborne || player.onRamp || absSpeed < 8.5) {
    out.mode = 'none';
    out.intensity = 0;
    out.rate = 0;
    return out;
  }

  const slide = player.slideFactor || 0;
  const brakeHold = player.brakeHoldTime || 0;
  const rateScale = Math.max(0, fx.driftSmokeRate ?? 1.0);

  // 1. Grass / off-road dust puffs (restrained rate, speed-scaled)
  if (surface === 'grass') {
    if (absSpeed < 11.0 || rateScale <= 0.02) {
      out.mode = 'none';
      out.intensity = 0;
      out.rate = 0;
      return out;
    }
    const speedNorm = clamp((absSpeed - 11.0) / 14.0, 0, 1);
    const slipBoost = slide > 0.2 ? 0.35 : 0;
    out.mode = 'grass';
    out.intensity = clamp(0.28 + 0.52 * speedNorm + slipBoost, 0, 1);
    out.rate = fx.grassDustRate * (0.45 + 0.55 * speedNorm) * Math.min(1.4, rateScale);
    return out;
  }

  if (rateScale <= 0.02) {
    out.mode = 'none';
    out.intensity = 0;
    out.rate = 0;
    return out;
  }

  // 2. Stage 4.3.1G: Genuine tire-slip smoke (requires actual lateral slip, never steering alone)
  const absLat = Math.abs(player.lateralSpeed || 0);
  const isCollisionScrub = collisionScrubTimer > 0 && absLat > 2.6;
  // Reject tiny physics blips (slide <= 0.18 or low-slip micro-wobble); allow genuine drift slip
  const hasRealSlip = slide > 0.18 && (absLat >= 1.4 || slide >= 0.22);
  if (hasRealSlip || isCollisionScrub) {
    // Real sustained drifts reach slideFactor ~0.64..0.68; map [0.18..0.66] cleanly to [0..1]
    const slideNorm = clamp((slide - 0.18) / 0.48, 0, 1);
    const speedNorm = clamp((absSpeed - 8.5) / 22.0, 0, 1);
    const colBoost = isCollisionScrub ? 0.48 : 0;
    const intensity = clamp(Math.max(slideNorm * (0.52 + 0.48 * speedNorm), colBoost), 0.08, 1);
    // Per-rear-tire emission rate: ~9/s light wisps -> ~19/s medium drift -> ~29/s heavy surging drift
    out.mode = 'drift';
    out.intensity = intensity;
    out.rate = (8.5 + 21.0 * Math.pow(intensity, 0.90)) * rateScale;
    return out;
  }

  // 3. Short controlled smoke on heavy braking scrub at high speed
  if (brakeHold >= 0.26 && (player.speed || 0) >= 20.0) {
    const brakeNorm = clamp((brakeHold - 0.26) / 0.5, 0, 1);
    const speedNorm = clamp((absSpeed - 20.0) / 20.0, 0, 1);
    const intensity = clamp(0.26 + 0.50 * brakeNorm * speedNorm, 0, 0.78);
    out.mode = 'brake';
    out.intensity = intensity;
    out.rate = (10.0 + 11.0 * intensity) * rateScale;
    return out;
  }

  out.mode = 'none';
  out.intensity = 0;
  out.rate = 0;
  return out;
}

/**
 * Pure, zero-allocation Stage 8.6 helper:
 * Determine whether an AI bot is genuinely scrubbing tires (high cornering G or lateral bump),
 * so bots NEVER emit permanent smoke/skid trails during normal driving.
 *
 * @param {object} bot
 * @param {number} absCurvature
 * @param {{ active: boolean, intensity: number, emitSmoke: boolean }} out
 */
export function evaluateBotTireScrub(bot, absCurvature, out) {
  const fx = CONFIG.fx;
  const speed = bot.speed || 0;

  if (bot.isAirborne || bot.onRamp || speed < 14.0) {
    out.active = false;
    out.intensity = 0;
    out.emitSmoke = false;
    return out;
  }

  const latG = absCurvature * speed * speed;
  const contactVel = Math.abs(bot.contactLatVel || 0);
  let intensity = 0;

  if (latG > fx.botSkidCurvThreshold) {
    intensity = Math.max(intensity, clamp((latG - fx.botSkidCurvThreshold) / 16.0, 0, 1));
  }
  if (contactVel > 2.4) {
    intensity = Math.max(intensity, clamp((contactVel - 2.4) / 5.5, 0, 1));
  }

  if (intensity <= 0.08) {
    out.active = false;
    out.intensity = 0;
    out.emitSmoke = false;
    return out;
  }

  out.active = true;
  out.intensity = intensity;
  // Smoke only on clearly strong bot scrub (hairpin push or hard bump)
  out.emitSmoke = intensity >= 0.34;
  return out;
}

/**
 * Pure, zero-allocation Stage 8.6 helper:
 * Edge-triggered boost activation detection & active 3D boost trail parameters
 * (shared by both player and AI bots).
 *
 * @param {number} boostTimer
 * @param {number} boostTriggerCount
 * @param {number} prevTriggerCount
 * @param {number} speed
 * @param {number} maxSpeed
 * @param {number} boostBonus
 * @param {{ justActivated: boolean, active: boolean, trailLength: number, trailAlpha: number, glowAlpha: number }} out
 */
export function evaluateBoostFxState(
  boostTimer,
  boostTriggerCount,
  prevTriggerCount,
  speed,
  maxSpeed,
  boostBonus,
  out,
) {
  const fxScale = Math.max(0, CONFIG.fx.boostTrailIntensity ?? 1.0);
  out.justActivated = boostTriggerCount > prevTriggerCount;

  if (boostTimer <= 0 || fxScale <= 0.02) {
    out.active = false;
    out.trailLength = 0;
    out.trailAlpha = 0;
    out.glowAlpha = 0;
    return out;
  }

  const dur = Math.max(0.1, CONFIG.player.boostDuration || 1.35);
  const timeNorm = clamp(boostTimer / dur, 0, 1);
  // Crisp fade-out in final 0.25s so trail disappears cleanly when boost ends
  const endFade = clamp(boostTimer / 0.25, 0, 1);
  const speedNorm = clamp(Math.abs(speed || 0) / Math.max(1, maxSpeed + boostBonus), 0, 1);

  out.active = true;
  out.trailLength = (2.6 + 4.4 * speedNorm) * (0.55 + 0.45 * endFade);
  out.trailAlpha = clamp((0.36 + 0.42 * speedNorm) * endFade * fxScale, 0, 0.88);
  out.glowAlpha = clamp((0.42 + 0.32 * timeNorm) * endFade * fxScale, 0, 0.82);
  return out;
}

/**
 * Pure, zero-allocation Stage 4.3.1 helper:
 * Edge-triggered ramp takeoff dust burst evaluation (fires strictly ONCE on grounded -> airborne).
 * Never emits continuously while airborne.
 *
 * @param {boolean} wasAirborne
 * @param {boolean} isAirborne
 * @param {number} speed
 * @param {number} vy
 * @param {boolean} [isBot=false]
 * @param {{ triggered: boolean, count: number, intensity: number, spread: number }} out
 */
export function evaluateTakeoffBurst(wasAirborne, isAirborne, speed, vy, isBot = false, out) {
  if (wasAirborne || !isAirborne) {
    out.triggered = false;
    out.count = 0;
    out.intensity = 0;
    out.spread = 0;
    return out;
  }

  const speedNorm = clamp((Math.abs(speed || 0) - 8) / 36, 0, 1);
  const vyNorm = clamp((Math.max(0, vy || 0) - 2) / 13, 0, 1);
  const intensity = clamp(0.25 + 0.45 * speedNorm + 0.30 * vyNorm, 0.2, 1);
  const maxPuffs = isBot ? 4 : 7;
  const minPuffs = isBot ? 2 : 3;

  out.triggered = true;
  out.intensity = intensity;
  out.count = Math.min(maxPuffs, Math.max(minPuffs, Math.round(minPuffs + (maxPuffs - minPuffs) * intensity)));
  out.spread = (isBot ? 1.4 : 1.8) + intensity * 1.8;
  return out;
}

/**
 * Pure, zero-allocation Stage 4.3.1 helper:
 * Edge-triggered landing dust burst evaluation (fires strictly ONCE on airborne -> grounded).
 * Scales cleanly from a compact normal landing puff to a wider radial ground-level dust ring on hard landings.
 *
 * @param {boolean} wasAirborne
 * @param {boolean} isAirborne
 * @param {number} impact - normalized landing impact [0..1]
 * @param {boolean} [isBot=false]
 * @param {{ triggered: boolean, isHard: boolean, count: number, intensity: number, ringRadius: number, outwardSpeed: number }} out
 */
export function evaluateLandingBurst(wasAirborne, isAirborne, impact, isBot = false, out) {
  if (!wasAirborne || isAirborne) {
    out.triggered = false;
    out.isHard = false;
    out.count = 0;
    out.intensity = 0;
    out.ringRadius = 0;
    out.outwardSpeed = 0;
    return out;
  }

  const imp = clamp(impact || 0, 0, 1);
  const isHard = imp >= 0.45;
  const maxPuffs = isBot ? 5 : 11;
  const basePuffs = isBot ? 3 : isHard ? 8 : 4;
  const count = Math.min(maxPuffs, Math.max(2, Math.round(basePuffs + imp * (isBot ? 2 : 3))));

  out.triggered = true;
  out.isHard = isHard;
  out.count = count;
  out.intensity = clamp(0.24 + imp * 0.76, 0.24, 1);
  out.ringRadius = isHard ? 1.15 + imp * 0.55 : 0.85;
  out.outwardSpeed = (isBot ? 1.8 : 2.2) + imp * (isHard ? 4.4 : 2.0);
  return out;
}

/**
 * Stage 4.3.1D: Tire-smoke animation parameter grid constants.
 * Active rendering uses procedural `_sharedPuffySmokeTex` in raceScene.js (zero external smoke PNGs).
 */
export const SMOKE_SHEET = Object.freeze({
  cols: 9,
  rows: 8,
  frameCount: 72,
  cellWidth: 96,
  cellHeight: 48,
  sheetWidth: 864,
  sheetHeight: 384,
  flipOffset: 100,
});

/**
 * Pure, zero-allocation Stage 4.3.1D helper:
 * Picks randomized early start frame & restrained playback speed (fps) for each spawned smoke particle
 * so particles never animate in lockstep and never visibly loop before fading out.
 *
 * @param {number} intensity - normalized drift/burst intensity [0..1]
 * @param {number} randStart - deterministic/seeded random in [0..1)
 * @param {number} randSpeed - deterministic/seeded random in [0..1)
 * @param {{ startFrame: number, frameRate: number }} out
 */
export function computeSmokeAnimParams(intensity, randStart, randSpeed, out) {
  const inten = clamp(intensity || 0, 0, 1);
  const rStart = clamp(randStart || 0, 0, 0.9999);
  const rSpeed = clamp(randSpeed || 0, 0, 0.9999);
  // Early-to-mid billowing start frames (0..27) leave 44..71 frames of forward runway over ~0.85..1.25s lifetime
  out.startFrame = Math.floor(rStart * 28);
  // Restrained speed variation: 21..27 fps on light wisps, up to 27..33 fps on heavy drifts
  out.frameRate = 21.0 + inten * 6.0 + rSpeed * 6.0;
  return out;
}

/**
 * Pure, zero-allocation Stage 4.3.1D helper:
 * Advances a particle's sprite-sheet frame smoothly by age and clamps cleanly at frameCount - 1
 * (no abrupt jumps, no popping, no wrap-around looping at end of life).
 *
 * @param {number} startFrame
 * @param {number} frameRate
 * @param {number} ageSec
 * @param {number} [frameCount=SMOKE_SHEET.frameCount]
 * @returns {number} integer frame index in [0 .. frameCount - 1]
 */
export function computeSmokeAnimFrame(startFrame, frameRate, ageSec, frameCount = SMOKE_SHEET.frameCount) {
  const maxIdx = Math.max(0, (frameCount | 0) - 1);
  const raw = Math.floor((startFrame || 0) + Math.max(0, ageSec || 0) * Math.max(0, frameRate || 0));
  if (raw <= 0) return 0;
  if (raw >= maxIdx) return maxIdx;
  return raw;
}

/**
 * Pure, zero-allocation Stage 4.3.1E helper:
 * Transforms car-local rear tire smoke origin (outside chassis & rear bumper, at tire height)
 * into world-space coordinates accounting for vehicle yaw + drift visual slip angle.
 * Car mesh (carMesh.js) faces -Z: chassis Z in [-2.1, +2.1], rear wheels at x=±1.02, y=0.38, z=+1.28..+1.66.
 *
 * @param {number} carX
 * @param {number} carY
 * @param {number} carZ
 * @param {number} visYaw
 * @param {number} side - -1 (rear-left) or +1 (rear-right)
 * @param {{ x: number, y: number, z: number, fx: number, fz: number, rx: number, rz: number }} out
 * @param {number} [rearOffset=1.85]
 * @param {number} [lateralOffset=1.14]
 * @param {number} [heightOffset=0.42]
 */
export function computeRearTireWorldPos(
  carX,
  carY,
  carZ,
  visYaw,
  side,
  out,
  rearOffset = 1.85,
  lateralOffset = 1.14,
  heightOffset = 0.42,
) {
  const fx = -Math.sin(visYaw);
  const fz = -Math.cos(visYaw);
  const rx = Math.cos(visYaw);
  const rz = -Math.sin(visYaw);
  out.fx = fx;
  out.fz = fz;
  out.rx = rx;
  out.rz = rz;
  // Backward is -forward (+Z in car local space)
  out.x = carX - fx * rearOffset + rx * (side * lateralOffset);
  out.y = (carY || 0) + heightOffset;
  out.z = carZ - fz * rearOffset + rz * (side * lateralOffset);
  return out;
}

/**
 * Pure, zero-allocation Phase 4.4.6 helper:
 * Computes world-space rear-tire smoke/debris origin directly from a vehicle's audited
 * or runtime-extracted `rearWheels` contact metadata (same source of truth as skid marks).
 *
 * @param {number} carX
 * @param {number} carY
 * @param {number} carZ
 * @param {number} visYaw
 * @param {number} side - negative for rear-left, positive for rear-right (or fractional for center blend)
 * @param {{ leftX?: number, rightX?: number, rearZ?: number } | null | undefined} rearWheels
 * @param {{ x: number, y: number, z: number, fx: number, fz: number, rx: number, rz: number }} out
 * @param {number} [backPad=0.16]
 * @param {number} [heightOffset=0.16]
 */
export function computeVehicleRearTireSmokeOrigin(
  carX,
  carY,
  carZ,
  visYaw,
  side,
  rearWheels,
  out,
  backPad = 0.16,
  heightOffset = 0.16,
) {
  const rearZ = rearWheels && Number.isFinite(rearWheels.rearZ) ? rearWheels.rearZ : 1.28;
  const latMag =
    side < 0
      ? Math.abs(rearWheels && Number.isFinite(rearWheels.leftX) ? rearWheels.leftX : -0.74)
      : Math.abs(rearWheels && Number.isFinite(rearWheels.rightX) ? rearWheels.rightX : 0.74);
  return computeRearTireWorldPos(carX, carY, carZ, visYaw, side, out, rearZ + backPad, latMag, heightOffset);
}

/**
 * Pure, zero-allocation Stage 4.3.1F helper:
 * Evaluates flicked dark rubber crumb emission rate (crumbs/sec) during medium-to-heavy asphalt drifting.
 * Strictly 0 on straight driving, light scrub (< 0.30), grass, airborne, or ramps.
 *
 * @param {number} intensity - normalized drift intensity [0..1]
 * @param {boolean} isOffRoad
 * @param {boolean} isAirborne
 * @param {boolean} isOnRamp
 * @returns {number} crumbs per second (0 or 6..15)
 */
export function evaluateRubberCrumbRate(intensity, isOffRoad, isAirborne, isOnRamp) {
  if (isOffRoad || isAirborne || isOnRamp) return 0;
  const inten = clamp(intensity || 0, 0, 1);
  if (inten < 0.30) return 0;
  const t = clamp((inten - 0.30) / 0.70, 0, 1);
  return 6.0 + 9.0 * t;
}

/**
 * Pure, zero-allocation vehicle-specific rear tire contact transform:
 * Transforms a vehicle's actual rear-left (leftX, rearZ) and rear-right (rightX, rearZ)
 * wheel pivot contact offsets into world XZ coordinates using current car position & heading.
 * Local frame: -Z forward, +Z rear, -X left, +X right.
 *
 * @param {number} carX
 * @param {number} carZ
 * @param {number} yaw
 * @param {{ leftX: number, rightX: number, rearZ: number, tireWidth?: number } | null | undefined} rearWheels
 * @param {{ wlX: number, wlZ: number, wrX: number, wrZ: number, rx: number, rz: number }} out
 */
export function computeRearTireContactPoints(carX, carZ, yaw, rearWheels, out) {
  const leftX = rearWheels && Number.isFinite(rearWheels.leftX) ? rearWheels.leftX : -0.74;
  const rightX = rearWheels && Number.isFinite(rearWheels.rightX) ? rearWheels.rightX : 0.74;
  const rearZ = rearWheels && Number.isFinite(rearWheels.rearZ) ? rearWheels.rearZ : 1.28;

  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);

  // Rear axle center is along -forward (+Z local)
  const axleX = carX - fx * rearZ;
  const axleZ = carZ - fz * rearZ;

  out.wlX = axleX + rx * leftX;
  out.wlZ = axleZ + rz * leftX;
  out.wrX = axleX + rx * rightX;
  out.wrZ = axleZ + rz * rightX;
  out.rx = rx;
  out.rz = rz;
  return out;
}

/**
 * Pure, zero-allocation tire-matched skid ribbon half-width.
 * Sizes each skid trail to the vehicle's actual rear tire tread width (no giant ribbons).
 *
 * @param {{ tireWidth?: number } | null | undefined} rearWheels
 * @param {number} intensity - normalized slip intensity [0..1]
 * @returns {number} half-width in world units
 */
export function computeVehicleSkidHalfWidth(rearWheels, intensity) {
  const tread = rearWheels && Number.isFinite(rearWheels.tireWidth) ? rearWheels.tireWidth : 0.22;
  const baseHalf = clamp(tread * 0.54, 0.095, 0.23);
  const inten = clamp(intensity || 0, 0, 1);
  return baseHalf * (0.94 + 0.18 * inten);
}




