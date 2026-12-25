import * as THREE from 'three';
import { CONFIG } from './config.js';
import { buildCarMesh } from './carMesh.js';
import {
  NEUTRAL_VEHICLE_STATS,
  getVehicleById,
  selectAiVehicleIds,
} from './vehicleCatalog.js';
import {
  createVehicleVisual,
  disposeVehicleVisual,
  updateVehicleWheels,
} from './vehicleLoader.js';
import {
  resetBotAirborneState,
  resetBotBoostState,
  stepBotBoostPhysics,
  stepBotRampAndAirPhysics,
} from './playerPhysics.js';

// Pre-allocated scratch vectors & structs — zero allocations in update()
const _botPos = new THREE.Vector3();
const _botTan = new THREE.Vector3();
const _botLat = new THREE.Vector3();
const _curvTanA = new THREE.Vector3();
const _curvTanB = new THREE.Vector3();

const _cornerEval = {
  targetSpeed: CONFIG.maxSpeed,
  maxCurvature: 0,
  nearCurvature: 0,
  apexSign: 0,
};

const _traffic = {
  hasBlocker: false,
  blockerDist: Infinity,
  blockerLat: 0,
  blockerSpeed: 0,
  blockerId: -2,
  imminentBlock: false,
  leftOccupied: false,
  rightOccupied: false,
  leftClearDist: Infinity,
  rightClearDist: Infinity,
  trailingThreat: false,
  trailingLat: 0,
};

const _passChoice = {
  viable: false,
  side: 0,
  lane: 0,
};

const _rampDecision = {
  active: false,
  commitLock: false,
  targetLane: 0,
  avoidWall: false,
};

const _boostDecision = {
  active: false,
  targetLane: 0,
};

const _roadblockDecision = {
  active: false,
  targetLane: 0,
  speedCap: Infinity,
  commitLock: false,
  obstacleId: -1,
};

const _candidateLanes = new Float32Array(7);
const _lookaheadDists = [8, 15, 22, 30, 40, 54, 70, 86];

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Simple deterministic mulberry32 PRNG seeded per race.
 */
function createSeededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wrapT(progress) {
  const m = progress % 1;
  return m < 0 ? m + 1 : m;
}

function wrapSignedDeltaT(deltaT) {
  let d = deltaT % 1;
  if (d > 0.5) d -= 1;
  else if (d < -0.5) d += 1;
  return d;
}

/**
 * Pure helper: compute smooth AI target lane when approaching a (potentially off-center) ramp.
 * Clamps each bot's own desiredLane into the ramp's inner safe band [center - safeHalf, center + safeHalf]
 * instead of collapsing all bots to a single point, preventing sudden cross-road swerves and pileups.
 *
 * @param {number} desiredLane
 * @param {{ lateralOffset?: number, halfWidth: number, length: number }} ramp
 * @param {number} distAhead
 * @returns {number}
 */
export function computeBotRampTargetLane(desiredLane, ramp, distAhead) {
  if (distAhead < -ramp.length || distAhead > 44) return desiredLane;
  const rampCenter = ramp.lateralOffset || 0;
  const safeHalf = Math.max(1.2, ramp.halfWidth - 1.5);
  const captureRadius = ramp.halfWidth + 6.5;
  if (Math.abs(desiredLane - rampCenter) > captureRadius) return desiredLane;

  const minLane = rampCenter - safeHalf;
  const maxLane = rampCenter + safeHalf;
  const clamped = Math.max(minLane, Math.min(maxLane, desiredLane));

  // Smoothly blend alignment in over the approach window [44u -> 12u] so lane change is gradual
  const blend = distAhead <= 12 ? 1 : Math.max(0, Math.min(1, (44 - distAhead) / 32));
  return desiredLane + (clamped - desiredLane) * blend;
}

/**
 * Pure helper: compute gradual AI target lane when approaching a reachable offset boost strip.
 * Only captures bots already near the boost lane (never swerves across the road or causes pileups).
 *
 * @param {number} desiredLane
 * @param {{ lateralOffset?: number, halfWidth: number, length: number }} pad
 * @param {number} distAhead
 * @returns {number}
 */
export function computeBotBoostTargetLane(desiredLane, pad, distAhead) {
  if (distAhead < -pad.length || distAhead > 36) return desiredLane;
  const padCenter = pad.lateralOffset || 0;
  const safeHalf = Math.max(1.0, pad.halfWidth - 1.1);
  const captureRadius = pad.halfWidth + 4.5;
  if (Math.abs(desiredLane - padCenter) > captureRadius) return desiredLane;

  const clamped = Math.max(padCenter - safeHalf, Math.min(padCenter + safeHalf, desiredLane));
  const blend = distAhead <= 10 ? 1 : Math.max(0, Math.min(1, (36 - distAhead) / 26));
  return desiredLane + (clamped - desiredLane) * blend;
}

/**
 * Stage 4.2.4: Pure, zero-allocation AI roadblock chicane detection, route selection,
 * smooth steering blend, and speed management.
 * - Looks ahead proportionally to speed & difficulty `lookaheadScale`.
 * - Ignores roadblocks behind (`distAhead < -4.0`).
 * - Evaluates both the immediate barricade and any alternating follow-up barricade in an S-chicane.
 * - Clamps `desiredLane` into the safe open corridor rather than snapping all bots to one rail.
 * - Applies smooth difficulty-scaled speed adjustment when a tight lateral shift is needed.
 */
export function evaluateBotRoadblockDecision(
  bot,
  track,
  desiredLane,
  maxSafeLane,
  prof = _defaultProfile,
  out = _roadblockDecision,
) {
  out.active = false;
  out.targetLane = desiredLane;
  out.speedCap = Infinity;
  out.commitLock = false;
  out.obstacleId = -1;

  const roadblocks = track && track.roadblocks;
  if (!roadblocks || roadblocks.length === 0 || !track.length) return out;
  if (bot.isAirborne) return out;

  const speed = Math.max(0, bot.speed || 0);
  const lookAhead = clamp(34.0 + speed * 1.15 * (prof.lookaheadScale || 1.0), 44.0, 94.0);

  let nearest = null;
  let nearestDist = Infinity;
  for (let i = 0; i < roadblocks.length; i += 1) {
    const rb = roadblocks[i];
    const distAhead = wrapSignedDeltaT(rb.t - bot.t) * track.length;
    if (distAhead >= -4.0 && distAhead <= lookAhead && distAhead < nearestDist) {
      nearest = rb;
      nearestDist = distAhead;
    }
  }

  if (!nearest) return out;

  // Check if a second alternating barricade forms an S-chicane immediately ahead
  let nextRb = null;
  let nextDist = Infinity;
  for (let i = 0; i < roadblocks.length; i += 1) {
    const rb = roadblocks[i];
    if (rb === nearest) continue;
    const d = wrapSignedDeltaT(rb.t - bot.t) * track.length;
    if (d > nearestDist + 10.0 && d < nearestDist + 62.0 && d < nextDist) {
      nextRb = rb;
      nextDist = d;
    }
  }

  // Safe open passage corridor with generous car-width margin (3.1u)
  const safetyMargin = 3.1;
  let safeLo = Math.max(-maxSafeLane, nearest.passMinLat + safetyMargin);
  let safeHi = Math.min(maxSafeLane, nearest.passMaxLat - safetyMargin);
  if (safeLo > safeHi) {
    const mid = clamp(nearest.safePassLane, -maxSafeLane, maxSafeLane);
    safeLo = mid;
    safeHi = mid;
  }

  // Clamp bot's own desiredLane into the safe corridor so multiple bots don't collapse onto one point
  let corridorTarget = clamp(desiredLane, safeLo, safeHi);

  // If an alternating follow-up barricade awaits, smoothly bias toward the inner side of the opening
  // to set up a clean S-chicane exit without abrupt last-second reversals
  if (nextRb && nextRb.blockSide !== nearest.blockSide) {
    const setupBias = clamp(nextRb.safePassLane, safeLo, safeHi);
    corridorTarget = corridorTarget * 0.55 + setupBias * 0.45;
  }

  // Smooth approach blend: starts steering smoothly at lookAhead, fully committed by 34u ahead
  const commitDist = 34.0;
  const blend =
    nearestDist <= commitDist
      ? 1.0
      : clamp((lookAhead - nearestDist) / Math.max(8.0, lookAhead - commitDist), 0, 1);

  out.active = true;
  out.targetLane = desiredLane + (corridorTarget - desiredLane) * blend;
  out.commitLock = nearestDist <= 36.0 && nearestDist >= -3.5;
  out.obstacleId = nearest.id;

  // Speed management: slow proportionally when lateral shift is tight or entering an alternating S-chicane
  const latShift = Math.abs(corridorTarget - bot.lateralOffset);
  const diff = (prof && prof.difficulty) || 'medium';
  const baseFrac =
    diff === 'elite' ? 0.92 : diff === 'hard' ? 0.88 : diff === 'medium' ? 0.83 : 0.77;
  if (nearestDist > 0 && nearestDist < lookAhead * 0.85) {
    const timeAvail = Math.max(0.25, nearestDist / Math.max(speed, 10));
    const latRateNeeded = latShift / timeAvail;
    const maxLatRate = Math.max(4.5, prof.maxLateralSpeed || 7.2);
    if (latRateNeeded > maxLatRate * 0.55 || (nextRb && nextRb.blockSide !== nearest.blockSide && nearestDist < 48)) {
      const urgency = clamp((latRateNeeded / maxLatRate - 0.55) / 0.85, 0, 1);
      const speedFrac = clamp(baseFrac - urgency * 0.16, 0.58, 0.95);
      out.speedCap = (bot.maxSpeed || CONFIG.maxSpeed) * speedFrac;
    }
  }

  return out;
}

/**
 * Stage 4.2.4: Physical fallback collision & recovery if an AI bot is pushed into a roadblock barricade.
 * Prevents bots from ghosting through barricades or getting trapped in collision loops. Zero allocations.
 */
export function resolveBotRoadblockCollision(bot, track, maxSafeLane) {
  const roadblocks = track && track.roadblocks;
  if (!roadblocks || roadblocks.length === 0 || !track.length || bot.isAirborne || (bot.y || 0) > 2.4) {
    return false;
  }

  const bc = CONFIG.bots.botContact;
  const carHalfLat = 1.35;
  const hitLongHalf = 2.2;

  for (let i = 0; i < roadblocks.length; i += 1) {
    const rb = roadblocks[i];
    const distAhead = wrapSignedDeltaT(rb.t - bot.t) * track.length;
    if (Math.abs(distAhead) > hitLongHalf) continue;

    if (bot.lateralOffset > rb.blockMinLat - carHalfLat && bot.lateralOffset < rb.blockMaxLat + carHalfLat) {
      // Push smoothly toward the open passage side so bot never clips through or gets stuck
      const escapeEdge = rb.blockSide < 0 ? rb.blockMaxLat + carHalfLat + 0.25 : rb.blockMinLat - carHalfLat - 0.25;
      const pushDir = rb.blockSide < 0 ? 1 : -1;
      bot.lateralOffset = clamp(escapeEdge, -maxSafeLane, maxSafeLane);
      bot.targetLane = clamp(rb.safePassLane, -maxSafeLane, maxSafeLane);

      if ((bot.contactCooldown || 0) <= 0) {
        bot.speed = Math.max(4.0, (bot.speed || 0) * 0.78);
        bot.contactLatVel = clamp((bot.contactLatVel || 0) + pushDir * 3.8, -bc.maxLatImpulse, bc.maxLatImpulse);
        bot.contactRoll = clamp((bot.contactRoll || 0) - pushDir * 0.08, -(bc.contactRollMax || 0.14), bc.contactRollMax || 0.14);
        bot.contactCooldown = bc.cooldown;
        bot.contactCount = (bot.contactCount || 0) + 1;
      }
      return true;
    }
  }
  return false;
}

export const DIFFICULTY_KEYS = ['easy', 'medium', 'hard', 'elite'];
export const PERSONALITY_KEYS = ['aggressive', 'balanced', 'defensive', 'reckless'];

/**
 * Normalize a race difficulty key to a valid profile ('easy' | 'medium' | 'hard').
 * Defaults to CONFIG.bots.defaultDifficulty ('medium').
 */
export function normalizeDifficulty(key) {
  if (typeof key === 'string') {
    const lower = key.toLowerCase();
    if (CONFIG.bots.difficulties && CONFIG.bots.difficulties[lower]) return lower;
  }
  return CONFIG.bots.defaultDifficulty || 'medium';
}

/**
 * Normalize an AI personality key to a valid profile ('aggressive' | 'balanced' | 'defensive' | 'reckless').
 * Defaults to 'balanced'.
 */
export function normalizePersonality(key) {
  if (typeof key === 'string') {
    const lower = key.toLowerCase();
    if (CONFIG.bots.personalities && CONFIG.bots.personalities[lower]) return lower;
  }
  return 'balanced';
}

/**
 * Stage 8.2: Combine an independent difficulty profile and personality profile into an effective
 * decision-making profile. Zero physics cheats (never alters maxSpeed, accel, grip, or boost duration).
 * Zero allocations when `out` is supplied.
 */
export function resolveBotProfile(difficultyKey, personalityKey, out = {}) {
  const b = CONFIG.bots;
  const diffKey = normalizeDifficulty(difficultyKey);
  const persKey = normalizePersonality(personalityKey);
  const diff = b.difficulties[diffKey];
  const pers = b.personalities[persKey];

  const combinedBrakeMarginScale = diff.brakeMarginScale * pers.brakeMarginScale;

  const isElite = diffKey === 'elite';
  out.difficulty = diffKey;
  out.personality = persKey;
  // Bounded cornering budget (Easy/Medium/Hard unchanged <= 41.5; Elite <= 43.2)
  out.cornerLatAccel = clamp(b.cornerLatAccel * diff.cornerConfidence * pers.cornerRisk, 18.0, isElite ? 43.2 : 41.5);
  // Bounded acceleration (Easy/Medium/Hard unchanged <= 1.06x; Elite <= 1.08x)
  out.accelRate = clamp(
    CONFIG.player.accelRate * (diff.accelScale || 0.85),
    18.0,
    CONFIG.player.accelRate * (isElite ? 1.08 : 1.06),
  );
  out.cornerExitLerp = clamp(diff.cornerExitLerp || 5.0, 3.0, isElite ? 15.5 : 14.0);
  out.brakeMargin = clamp(8.0 * combinedBrakeMarginScale, isElite ? 2.6 : 3.0, 13.5);
  out.planDecelScale = clamp(0.62 / combinedBrakeMarginScale, 0.40, isElite ? 1.16 : 1.08);
  out.lookaheadScale = clamp(diff.lookaheadScale, 0.75, isElite ? 1.40 : 1.35);
  out.apexBiasScale = clamp(diff.apexEfficiency, 0.35, isElite ? 1.88 : 1.72);
  out.boostPowerScale = clamp(diff.boostPowerScale || 1.0, 1.0, 1.18);
  out.trafficLookAhead = clamp(b.trafficLookAhead * diff.trafficReactionScale, 24.0, isElite ? 50.0 : 46.0);
  out.weaveDampen = clamp(diff.weaveDampen !== undefined ? diff.weaveDampen : 1.0, 0.2, 1.0);
  out.boostTrafficSafety = clamp(diff.boostTrafficSafety !== undefined ? diff.boostTrafficSafety : 1.0, 1.0, 1.5);
  out.trailBrakeBlend = clamp(diff.trailBrakeBlend || 0, 0, 0.20);
  // Safety floor >= 3.45u keeps passing clearance strictly above collision radius (2.45u)
  out.laneClearWidth = clamp(
    (b.laneClearWidth * pers.gapTightness) / (0.85 + 0.15 * diff.overtakeReadiness),
    3.45,
    5.4,
  );
  out.overtakeSpeedThreshold = clamp(pers.overtakeThreshold / diff.overtakeReadiness, 0.12, 2.8);
  out.commitDuration = clamp(
    b.laneCommitDuration * pers.commitDurationScale * (0.85 + 0.15 * diff.overtakeReadiness),
    0.55,
    1.45,
  );
  out.battleMaxDuration = clamp(
    b.overtakeMaxDuration * (0.85 + 0.25 * pers.commitDurationScale) * (0.85 + 0.15 * diff.overtakeReadiness),
    3.5,
    6.8,
  );
  out.returnGrace = clamp(b.overtakeClearGrace * pers.returnGraceScale, 0.35, 0.90);
  out.yieldCaution = clamp(pers.yieldCaution / (0.85 + 0.15 * diff.overtakeReadiness), 0.65, 1.35);
  out.defendStrength = clamp(pers.defendStrength * (0.65 + 0.35 * diff.trafficReactionScale), 0, 1.35);
  out.contactAggression = clamp((pers.contactAggression || 1.0) * (0.8 + 0.2 * diff.overtakeReadiness), 0.6, 1.45);
  out.laneLerp = clamp(b.laneLerp * diff.trafficReactionScale * pers.lateralAssertiveness, 2.2, 5.6);
  out.maxLateralSpeed = clamp(
    b.maxLateralSpeed * (0.75 + 0.25 * diff.trafficReactionScale) * (0.8 + 0.2 * pers.lateralAssertiveness),
    5.0,
    9.2,
  );
  out.boostCaptureScale = clamp(diff.boostSkill * pers.boostOpportunism, 0.45, 1.65);
  out.boostCurvatureLimit = clamp(b.sharpCornerCurvature * (0.85 + 0.15 * pers.boostOpportunism), 0.017, 0.029);
  out.rampCaptureScale = clamp(diff.rampSkill * pers.rampAffinity, 0.55, 1.40);
  out.recoveryRateScale = clamp(diff.recoverySpeed, 0.75, 1.32);
  out.mistakeRate = clamp(diff.mistakeRate * pers.mistakeBias, 0.0005, 0.42);
  out.mistakeSeverity = clamp(diff.mistakeSeverity * (0.75 + 0.25 * pers.mistakeBias), 0.12, 1.25);
  out.passSideBias = pers.passSideBias;
  return out;
}

const _defaultProfile = resolveBotProfile('medium', 'balanced', {});

function getBotProfile(bot) {
  return (bot && bot.aiProfile) || _defaultProfile;
}

/**
 * Stage 8.2: Assign independent difficulty and personality to a bot and update its cached aiProfile.
 * Changing difficulty preserves personality; changing personality preserves difficulty.
 */
export function setBotProfile(bot, difficultyKey, personalityKey) {
  const diff = normalizeDifficulty(difficultyKey !== undefined ? difficultyKey : bot.difficulty);
  const pers = normalizePersonality(personalityKey !== undefined ? personalityKey : bot.personality);
  bot.difficulty = diff;
  bot.personality = pers;
  if (!bot.aiProfile) bot.aiProfile = {};
  resolveBotProfile(diff, pers, bot.aiProfile);
  return bot.aiProfile;
}

/**
 * Stage 8.2: Deterministically assign diverse personalities across `count` bots for a race.
 * Guarantees variety (all 4 distinct personalities appear in a 4-bot race) without frame-to-frame changes.
 */
export function assignBotPersonalities(count, seed = 1) {
  const rand = createSeededRandom(seed ^ 0x51a7c3);
  const pool = PERSONALITY_KEYS.slice();
  // Seeded Fisher-Yates shuffle
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }
  const out = new Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = pool[i % pool.length];
  }
  return out;
}

/**
 * Stage 8.1 / 8.2: Reset all AI decision-making, overtaking, cornering, mistake, and recovery fields.
 * Pure JS, zero heap allocations (reuses existing bot.aiProfile if present).
 *
 * @param {object} bot
 */
export function resetBotAIState(bot) {
  bot.aiState = 'CRUISE'; // 'CRUISE' | 'OVERTAKE' | 'YIELD' | 'RECOVER'
  bot.targetLane = bot.lateralOffset || 0;
  bot.overtakeSide = 0;       // -1 = left, +1 = right, 0 = none
  bot.overtakeTargetId = -2;  // -2 = none, -1 = player, 0..N-1 = bot index
  bot.overtakeLane = bot.lateralOffset || 0;
  bot.overtakeTimer = 0;
  bot.laneCommitTimer = 0;
  bot.clearReturnTimer = 0;
  bot.cornerSpeedTarget = bot.maxSpeed || CONFIG.maxSpeed * 0.9;
  bot.lastCornerCurvature = 0;
  bot.stuckTimer = 0;
  bot.offPathTimer = 0;
  bot.recoveryTimer = 0;
  bot.recoveryCooldown = 0;
  bot.recoveryCount = 0;
  bot.recoveryLane = 0;
  // Stage 8.2 deterministic minor mistake state
  bot.mistakeTimer = 0;
  bot.mistakeCooldown = 3.5 + ((bot.id || 0) % 4) * 1.1;
  bot.mistakeLaneOffset = 0;
  bot.mistakeSpeedScale = 1.0;
  bot.mistakeCount = 0;
  // Stage 8.3 lightweight vehicle-to-vehicle contact state
  bot.contactLatVel = 0;
  bot.contactRoll = 0;
  bot.contactCooldown = 0;
  bot.contactCount = 0;
  bot.isBattling = false;
  if (!bot.difficulty) bot.difficulty = CONFIG.bots.defaultDifficulty || 'medium';
  if (!bot.personality) bot.personality = 'balanced';
  if (!bot.aiProfile) bot.aiProfile = {};
  resolveBotProfile(bot.difficulty, bot.personality, bot.aiProfile);
}

/**
 * Stage 8.1: Zero-allocation signed track curvature query (rad / world unit).
 * Positive = right turn (+lateral is inside apex), Negative = left turn (-lateral is inside apex).
 * Uses precomputed `track.getCurvatureAt(t)` when available, with a tangent-difference fallback.
 *
 * @param {object} track
 * @param {number} t
 * @returns {number}
 */
export function sampleTrackCurvature(track, t) {
  if (!track) return 0;
  if (typeof track.getCurvatureAt === 'function') {
    return track.getCurvatureAt(t);
  }
  if (typeof track.getTangentAt === 'function' && track.length > 1) {
    const epsT = Math.min(0.012, 4.0 / track.length);
    track.getTangentAt(wrapT(t - epsT), _curvTanA);
    track.getTangentAt(wrapT(t + epsT), _curvTanB);
    const cross = _curvTanA.x * _curvTanB.z - _curvTanA.z * _curvTanB.x;
    const dot = _curvTanA.x * _curvTanB.x + _curvTanA.z * _curvTanB.z;
    const ds = Math.max(1e-4, 2 * epsT * track.length);
    return Math.atan2(cross, dot) / ds;
  }
  return 0;
}

/**
 * Stage 8.1: Multi-point lookahead corner evaluation using actual track geometry.
 * Computes braking-aware target speed, upcoming curvature severity, and inside-apex direction
 * so bots brake smoothly before sharp turns and carry competitive momentum through sweeps.
 * Zero heap allocations when `out` is supplied.
 *
 * @param {object} track
 * @param {number} t
 * @param {number} currentSpeed
 * @param {number} maxSpeed
 * @param {{ targetSpeed: number, maxCurvature: number, nearCurvature: number, apexSign: number }} [out]
 */
export function evaluateUpcomingCorners(
  track,
  t,
  currentSpeed,
  maxSpeed,
  out = _cornerEval,
  profile = _defaultProfile,
) {
  const b = CONFIG.bots;
  const prof = profile || _defaultProfile;
  const minCornerSpeed = maxSpeed * b.cornerMinSpeedFactor;
  out.targetSpeed = maxSpeed;
  out.maxCurvature = 0;
  out.nearCurvature = 0;
  out.apexSign = 0;

  if (!track || !track.length || track.length <= 1) {
    return out;
  }

  const speedScale = clamp(currentSpeed / Math.max(1, CONFIG.maxSpeed), 0.7, 1.25) * prof.lookaheadScale;
  const planDecel = b.brakeDecel * prof.planDecelScale;
  const cornerLatAccel = prof.cornerLatAccel;
  const brakeMargin = prof.brakeMargin;
  let bestTarget = maxSpeed;
  let maxAbsCurv = 0;
  let nearAbsCurv = 0;
  let apexWeightedSum = 0;

  for (let i = 0; i < _lookaheadDists.length; i += 1) {
    const d = _lookaheadDists[i] * speedScale;
    const sampleT = wrapT(t + d / track.length);
    const k = sampleTrackCurvature(track, sampleT);
    const absK = Math.abs(k);

    if (d <= 76 && absK > maxAbsCurv) maxAbsCurv = absK;
    if (d <= 44 && absK > nearAbsCurv) nearAbsCurv = absK;

    if (absK > b.cornerCurvatureThreshold) {
      // Physical lateral grip budget: v_corner = sqrt(a_lat / |kappa|)
      const vCorner = Math.sqrt(cornerLatAccel / absK);
      // Braking distance equation with difficulty/personality-scaled entry margin
      const brakeDist = Math.max(0, d - brakeMargin);
      let vApproach = Math.sqrt(vCorner * vCorner + 2 * planDecel * brakeDist);
      // Stage 8.4: Elite smooth trail-brake momentum retention on sweeping/medium bends (hairpins unaffected)
      if (prof.trailBrakeBlend > 0 && absK < 0.032) {
        vApproach *= 1 + prof.trailBrakeBlend * (1 - absK / 0.032);
      }
      if (vApproach < bestTarget) {
        bestTarget = vApproach;
      }

      // Weight nearer bends more heavily for racing-line apex bias
      const weight = 1 / (1 + d * 0.035);
      apexWeightedSum += k * weight;
    }
  }

  out.targetSpeed = clamp(bestTarget, minCornerSpeed, maxSpeed);
  out.maxCurvature = maxAbsCurv;
  out.nearCurvature = nearAbsCurv;
  out.apexSign = Math.abs(apexWeightedSum) > 0.004 ? Math.sign(apexWeightedSum) : 0;
  return out;
}

/**
 * Helper: get longitudinal distance & lateral position of a specific target vehicle relative to `bot`.
 * Returns `false` if target is invalid, vertically separated, or far off-road.
 */
function getVehicleRelative(bot, targetId, allBots, playerState, track, out) {
  const roadHW = (track && track.roadHalfWidth) || CONFIG.roadHalfWidth;
  const curbW = (track && track.curbWidth) || CONFIG.curbWidth;
  const botY = bot.y || 0;

  if (targetId === -1) {
    if (!playerState || !Number.isFinite(playerState.t)) return false;
    if (Math.abs((playerState.y || 0) - botY) > 1.35) return false;
    if (Math.abs(playerState.lateralDist) > roadHW + curbW + 4.5) return false;
    const deltaT = wrapSignedDeltaT(playerState.t - bot.t);
    out.longDist = deltaT * track.length;
    out.lat = playerState.lateralDist;
    out.speed = playerState.isWrongWay ? 0 : Math.max(0, playerState.speed || 0);
    return true;
  }

  if (targetId >= 0 && allBots && targetId < allBots.length) {
    const other = allBots[targetId];
    if (!other || other === bot) return false;
    if (Math.abs((other.y || 0) - botY) > 1.35) return false;
    const deltaT = wrapSignedDeltaT(other.t - bot.t);
    out.longDist = deltaT * track.length;
    out.lat = other.lateralOffset;
    out.speed = Math.max(0, other.speed || 0);
    return true;
  }

  return false;
}

const _relTmp = { longDist: 0, lat: 0, speed: 0 };

/**
 * Module-scope helper hoisted out of scanBotTraffic so zero closure objects are allocated per frame.
 */
function inspectTrafficOther(bot, id, allBots, playerState, track, lookAhead, sideRange, blockLatWidth, out) {
  if (!getVehicleRelative(bot, id, allBots, playerState, track, _relTmp)) return;
  const longDist = _relTmp.longDist;
  const otherLat = _relTmp.lat;
  const otherSpeed = _relTmp.speed;
  const latDiff = otherLat - bot.lateralOffset;
  const absLatDiff = Math.abs(latDiff);

  // 1. Ahead blocker in our immediate driving corridor
  if (longDist > 0.4 && longDist < lookAhead && absLatDiff < blockLatWidth) {
    if (longDist < out.blockerDist) {
      out.hasBlocker = true;
      out.blockerDist = longDist;
      out.blockerLat = otherLat;
      out.blockerSpeed = otherSpeed;
      out.blockerId = id;
    }
    if (longDist < 10.5 && absLatDiff < 3.5) {
      out.imminentBlock = true;
    }
  }

  // 2. Side-by-side / alongside car awareness (prevent swerving into adjacent cars)
  if (longDist >= -sideRange && longDist <= sideRange + 1.5) {
    if (latDiff < -0.35 && latDiff > -6.0) {
      out.leftOccupied = true;
      const d = -latDiff;
      if (d < out.leftClearDist) out.leftClearDist = d;
    } else if (latDiff > 0.35 && latDiff < 6.0) {
      out.rightOccupied = true;
      const d = latDiff;
      if (d < out.rightClearDist) out.rightClearDist = d;
    }
  }

  // 3. Stage 8.2: Faster trailing car approaching from behind (for defensive line holding)
  if (longDist < -3.5 && longDist > -18.0 && absLatDiff < 5.5 && otherSpeed > bot.speed + 1.0) {
    out.trailingThreat = true;
    out.trailingLat = otherLat;
  }
}

/**
 * Stage 8.1: Scan nearby opponents and the player to build a structured traffic awareness snapshot.
 * Detects cars directly ahead, imminent collision hazards, and cars alongside on left/right.
 * Zero heap allocations when `out` is supplied.
 */
export function scanBotTraffic(bot, botIndex, allBots, playerState, track, out = _traffic) {
  const b = CONFIG.bots;
  const prof = getBotProfile(bot);
  out.hasBlocker = false;
  out.blockerDist = Infinity;
  out.blockerLat = 0;
  out.blockerSpeed = 0;
  out.blockerId = -2;
  out.imminentBlock = false;
  out.leftOccupied = false;
  out.rightOccupied = false;
  out.leftClearDist = Infinity;
  out.rightClearDist = Infinity;
  out.trailingThreat = false;
  out.trailingLat = 0;

  if (!track || !track.length) return out;

  const lookAhead = prof.trafficLookAhead;
  const sideRange = b.trafficSideRange;
  const blockLatWidth = prof.laneClearWidth;

  // Inspect active (unfinished) player (-1) and all other active (unfinished) bots
  if (!playerState || !playerState.finished) {
    inspectTrafficOther(bot, -1, allBots, playerState, track, lookAhead, sideRange, blockLatWidth, out);
  }
  if (allBots) {
    for (let j = 0; j < allBots.length; j += 1) {
      if (j === botIndex || allBots[j].finished) continue;
      inspectTrafficOther(bot, j, allBots, playerState, track, lookAhead, sideRange, blockLatWidth, out);
    }
  }

  return out;
}

/**
 * Evaluate whether a candidate lateral lane is safely clear of vehicles, other bots' intended lanes,
 * and ramp side-skirt boundaries. Returns a numeric score (higher = better; < -500 = blocked).
 */
function scoreCandidateLane(lane, bot, botIndex, allBots, playerState, track, maxSafeLane, preferredLane) {
  const b = CONFIG.bots;
  const prof = getBotProfile(bot);
  if (Math.abs(lane) > maxSafeLane + 1e-4) return -1000;

  let score = 0;
  const clearW = prof.laneClearWidth;

  // 1. Check clearance against player & all other bots
  const checkVehicle = (id, otherTargetLane, isBot) => {
    if (!getVehicleRelative(bot, id, allBots, playerState, track, _relTmp)) return true;
    const longDist = _relTmp.longDist;
    const otherLat = _relTmp.lat;

    // Relevant traffic window around the bot
    if (longDist < -7.0 || longDist > b.trafficLookAhead) return true;

    const absLat = Math.abs(lane - otherLat);

    // Side-by-side collision check: strictly avoid occupied adjacent lanes
    if (longDist >= -6.5 && longDist <= 8.5 && absLat < clearW) {
      return false;
    }

    // Ahead blocker check
    if (longDist > 0 && longDist < 28.0 && absLat < clearW) {
      return false;
    }

    // Soft spacing penalty so bots keep comfortable lateral separation
    if (longDist > -6.0 && longDist < 24.0 && absLat < clearW + 2.4) {
      score -= (clearW + 2.4 - absLat) * 6.0;
    }

    // Multi-bot gap deconfliction: avoid targeting the exact same narrow gap as another nearby bot
    if (isBot && longDist > -16.0 && longDist < 18.0) {
      const targetDiff = Math.abs(lane - otherTargetLane);
      if (targetDiff < 3.6) {
        score -= (3.6 - targetDiff) * 9.0;
      }
    }

    return true;
  };

  if (!checkVehicle(-1, 0, false)) return -1000;
  if (allBots) {
    for (let j = 0; j < allBots.length; j += 1) {
      if (j === botIndex) continue;
      const other = allBots[j];
      const otherIntent = other.targetLane !== undefined ? other.targetLane : other.lateralOffset;
      if (!checkVehicle(j, otherIntent, true)) return -1000;
    }
  }

  // 2. Ramp side-skirt safety: if a ramp is close ahead, penalize lanes straddling its side wall
  const ramps = track && track.ramps;
  if (ramps && ramps.length > 0) {
    for (let r = 0; r < ramps.length; r += 1) {
      const ramp = ramps[r];
      const distAhead = wrapSignedDeltaT(ramp.tStart - bot.t) * track.length;
      if (distAhead >= -ramp.length && distAhead <= 24.0) {
        const rampCenter = ramp.lateralOffset || 0;
        const distFromRampCenter = Math.abs(lane - rampCenter);
        // Side-wall danger band: [halfWidth - 1.2, halfWidth + 2.0]
        if (distFromRampCenter > ramp.halfWidth - 1.2 && distFromRampCenter < ramp.halfWidth + 2.0) {
          score -= 45.0;
        }
      }
    }
  }

  // 3. Mild preference for smaller lateral deviation from current lane & preferred racing line
  score -= Math.abs(lane - bot.lateralOffset) * 1.1;
  score -= Math.abs(lane - preferredLane) * 0.45;
  return score;
}

/**
 * Stage 8.1: Evaluate viable left/right passing lanes around a slower blocker ahead.
 * Selects the clearest safe side with sufficient road room and traffic clearance.
 * Zero heap allocations when `out` is supplied.
 */
export function selectPassingLane(
  bot,
  botIndex,
  allBots,
  playerState,
  track,
  traffic,
  maxSafeLane,
  preferredLane = 0,
  out = _passChoice,
  apexSign = 0,
) {
  out.viable = false;
  out.side = 0;
  out.lane = bot.lateralOffset;

  if (!traffic || !traffic.hasBlocker) return out;

  const prof = getBotProfile(bot);
  const clearW = prof.laneClearWidth;
  const blockerLat = traffic.blockerLat;

  // Populate 7 deterministic candidate lanes spanning [-maxSafeLane, +maxSafeLane]
  const n = _candidateLanes.length;
  for (let i = 0; i < n; i += 1) {
    const frac = (i / (n - 1)) * 2 - 1; // -1 .. +1
    _candidateLanes[i] = frac * maxSafeLane;
  }

  let bestScore = -500;
  let bestLane = bot.lateralOffset;
  let bestSide = 0;

  // Also test exact left/right pass lanes just outside the blocker's clearance envelope
  const passOffset = clearW + 1.15;
  for (let idx = -2; idx < n; idx += 1) {
    let candLane;
    if (idx === -2) candLane = blockerLat - passOffset;
    else if (idx === -1) candLane = blockerLat + passOffset;
    else candLane = _candidateLanes[idx];

    if (Math.abs(candLane) > maxSafeLane) continue;

    // Must be cleanly outside the blocker's lane
    const sideOffset = candLane - blockerLat;
    if (Math.abs(sideOffset) < clearW) continue;

    const side = sideOffset < 0 ? -1 : 1;

    // Respect immediate side-by-side occupancy before crossing into that side
    if (side < 0 && candLane < bot.lateralOffset - 0.5 && traffic.leftOccupied) continue;
    if (side > 0 && candLane > bot.lateralOffset + 0.5 && traffic.rightOccupied) continue;

    let s = scoreCandidateLane(
      candLane,
      bot,
      botIndex,
      allBots,
      playerState,
      track,
      maxSafeLane,
      preferredLane,
    );
    if (s <= -500) continue;

    // Stage 8.2: Personality-driven passing-side preference (still respects all safety limits)
    if (prof.passSideBias === 'inside' && apexSign !== 0 && side === apexSign) {
      s += 4.5;
    } else if (prof.passSideBias === 'widest') {
      const edgeRoom = maxSafeLane - Math.abs(candLane);
      s += Math.min(4.0, edgeRoom * 0.45) + Math.min(3.0, (Math.abs(sideOffset) - clearW) * 0.5);
    } else if (prof.passSideBias === 'opportunistic') {
      s += 2.5 - Math.abs(sideOffset - passOffset) * 0.25;
    }

    if (s > bestScore) {
      bestScore = s;
      bestLane = candLane;
      bestSide = side;
    }
  }

  if (bestSide !== 0) {
    out.viable = true;
    out.side = bestSide;
    out.lane = clamp(bestLane, -maxSafeLane, maxSafeLane);
  }
  return out;
}

/**
 * Stage 8.1: Traffic-aware ramp approach & takeoff alignment.
 * - Avoids sudden lane changes inside the final commit window before takeoff.
 * - Skips congested/blocked ramps and steers cleanly around raised ramp side skirts if unaligned.
 * - Preserves Stage 6 ramp geometry, launch, and landing physics untouched.
 */
export function evaluateBotRampDecision(
  bot,
  botIndex,
  allBots,
  playerState,
  track,
  desiredLane,
  maxSafeLane,
  out = _rampDecision,
) {
  out.active = false;
  out.commitLock = false;
  out.targetLane = desiredLane;
  out.avoidWall = false;

  const ramps = track && track.ramps;
  if (!ramps || ramps.length === 0 || !track.length) return out;

  const commitDist = CONFIG.bots.rampCommitDist;

  for (let r = 0; r < ramps.length; r += 1) {
    const ramp = ramps[r];
    const distAhead = wrapSignedDeltaT(ramp.tStart - bot.t) * track.length;
    if (distAhead < -ramp.length || distAhead > 48.0) continue;

    const rampCenter = ramp.lateralOffset || 0;
    const safeHalf = Math.max(1.2, ramp.halfWidth - 1.5);
    const botDistFromCenter = Math.abs(bot.lateralOffset - rampCenter);
    const alreadyAligned = botDistFromCenter <= safeHalf + 0.4;

    // 1. Already riding the ramp or inside final takeoff commit window: lock alignment, no sudden swerves!
    if (distAhead <= commitDist) {
      out.active = true;
      if (alreadyAligned || bot.onRamp) {
        out.commitLock = true;
        out.targetLane = clamp(bot.lateralOffset, rampCenter - safeHalf, rampCenter + safeHalf);
        return out;
      }
      // Not aligned when close to ramp: steer cleanly outside ramp side skirt (never clip raised wall)
      const outsideDist = ramp.halfWidth + 2.3;
      const sideSign = bot.lateralOffset >= rampCenter ? 1 : -1;
      let safeBypass = rampCenter + sideSign * outsideDist;
      if (Math.abs(safeBypass) > maxSafeLane) {
        safeBypass = rampCenter - sideSign * outsideDist;
      }
      out.avoidWall = true;
      out.targetLane = clamp(safeBypass, -maxSafeLane, maxSafeLane);
      return out;
    }

    // 2. Approach window (commitDist < distAhead <= 48u): check if ramp is reachable & unobstructed
    const prof = getBotProfile(bot);
    const captureRadius = ramp.halfWidth + 6.5 * prof.rampCaptureScale;
    if (Math.abs(desiredLane - rampCenter) > captureRadius) {
      // Bot is far on the other side of the road; keep driving normally
      return out;
    }

    // Check if another car is directly blocking the ramp entry zone
    let centerBlocked = false;
    let leftSubBlocked = false;
    let rightSubBlocked = false;
    const leftSub = clamp(rampCenter - safeHalf * 0.65, -maxSafeLane, maxSafeLane);
    const rightSub = clamp(rampCenter + safeHalf * 0.65, -maxSafeLane, maxSafeLane);

    const checkRampBlocker = (id) => {
      if (!getVehicleRelative(bot, id, allBots, playerState, track, _relTmp)) return;
      const ld = _relTmp.longDist;
      if (ld < 1.0 || ld > distAhead + ramp.length + 6.0) return;
      if (Math.abs(_relTmp.lat - rampCenter) < 3.6) centerBlocked = true;
      if (Math.abs(_relTmp.lat - leftSub) < 3.4) leftSubBlocked = true;
      if (Math.abs(_relTmp.lat - rightSub) < 3.4) rightSubBlocked = true;
    };

    checkRampBlocker(-1);
    if (allBots) {
      for (let j = 0; j < allBots.length; j += 1) {
        if (j === botIndex) continue;
        checkRampBlocker(j);
      }
    }

    // If all sub-lanes of the ramp are congested, bypass the ramp cleanly instead of piling in
    if (centerBlocked && leftSubBlocked && rightSubBlocked) {
      const outsideDist = ramp.halfWidth + 2.5;
      const sideSign = bot.lateralOffset >= rampCenter ? 1 : -1;
      let bypass = rampCenter + sideSign * outsideDist;
      if (Math.abs(bypass) > maxSafeLane) bypass = rampCenter - sideSign * outsideDist;
      out.active = true;
      out.avoidWall = true;
      out.targetLane = clamp(bypass, -maxSafeLane, maxSafeLane);
      return out;
    }

    // Pick clearest sub-lane on the ramp and blend smoothly
    let aimLane = computeBotRampTargetLane(desiredLane, ramp, distAhead);
    if (centerBlocked) {
      if (!leftSubBlocked && (rightSubBlocked || Math.abs(bot.lateralOffset - leftSub) <= Math.abs(bot.lateralOffset - rightSub))) {
        aimLane = leftSub;
      } else if (!rightSubBlocked) {
        aimLane = rightSub;
      }
    }

    out.active = true;
    out.targetLane = clamp(aimLane, -maxSafeLane, maxSafeLane);
    return out;
  }

  return out;
}

/**
 * Stage 8.1: Context-aware boost pad targeting decision.
 * Considers upcoming corner severity, traffic blocking the pad, active overtaking opportunities,
 * ramp priority, and bot recovery/boost cooldown states.
 * Preserves Stage 7 boost pad activation rules, duration, cooldown, and speed limits.
 */
export function evaluateBotBoostDecision(
  bot,
  botIndex,
  allBots,
  playerState,
  track,
  desiredLane,
  maxSafeLane,
  cornerEval,
  traffic,
  rampActive,
  out = _boostDecision,
) {
  out.active = false;
  out.targetLane = desiredLane;

  const boostPads = track && track.boostPads;
  if (!boostPads || boostPads.length === 0 || !track.length) return out;
  if (rampActive || bot.isAirborne || bot.aiState === 'RECOVER') return out;
  // Don't chase another boost pad if already mid-boost
  if (bot.boostTimer > 0.35) return out;
  const prof = getBotProfile(bot);
  const curvLimit = prof.boostCurvatureLimit;
  // Don't chase boost straight into a sharp upcoming corner
  if (
    cornerEval &&
    (cornerEval.nearCurvature > curvLimit ||
      cornerEval.maxCurvature > curvLimit * 1.2)
  ) {
    return out;
  }

  const b = CONFIG.bots;
  const isOvertakingOrStalking = bot.aiState === 'OVERTAKE' || bot.aiState === 'YIELD';

  const padLookAhead = 38.0 + 10.0 * clamp(prof.boostCaptureScale - 1.0, 0, 0.7);
  for (let i = 0; i < boostPads.length; i += 1) {
    const pad = boostPads[i];
    if (pad.id === bot.boostPadCooldownId && bot.boostPadCooldownTimer > 0.25) continue;

    const distAhead = wrapSignedDeltaT(pad.tStart - bot.t) * track.length;
    if (distAhead < -pad.length || distAhead > padLookAhead) continue;

    const padCenter = pad.lateralOffset || 0;
    const safeHalf = Math.max(1.0, pad.halfWidth - 1.1);
    const extraReach = isOvertakingOrStalking ? b.boostCaptureExtra * prof.boostCaptureScale : 0;
    const captureRadius = pad.halfWidth + 4.5 * prof.boostCaptureScale + extraReach;

    // Avoid abrupt last-second swerve if already very close and unaligned
    if (distAhead < 6.0 && Math.abs(bot.lateralOffset - padCenter) > pad.halfWidth + 0.5) continue;
    if (Math.abs(desiredLane - padCenter) > captureRadius) continue;

    // Don't swerve into a side-by-side car to reach a boost pad
    if (padCenter < bot.lateralOffset - 0.8 && traffic && traffic.leftOccupied) continue;
    if (padCenter > bot.lateralOffset + 0.8 && traffic && traffic.rightOccupied) continue;

    // Check if another car is blocking the boost pad or a slower car blocks its immediate exit path
    let padBlocked = false;
    const basePadEnd = pad.length + 4.0;
    const exitClearDist = basePadEnd * (prof.boostTrafficSafety || 1.0);
    const checkPadBlocker = (id) => {
      if (!getVehicleRelative(bot, id, allBots, playerState, track, _relTmp)) return;
      const ld = _relTmp.longDist;
      if (ld <= 0.5 || Math.abs(_relTmp.lat - padCenter) >= 3.8) return;
      if (ld < distAhead + basePadEnd) {
        padBlocked = true;
      } else if (ld < distAhead + exitClearDist && _relTmp.speed < bot.speed - 2.0) {
        padBlocked = true;
      }
    };
    checkPadBlocker(-1);
    if (!padBlocked && allBots) {
      for (let j = 0; j < allBots.length; j += 1) {
        if (j === botIndex) continue;
        checkPadBlocker(j);
        if (padBlocked) break;
      }
    }
    if (padBlocked) continue;

    const clamped = clamp(desiredLane, padCenter - safeHalf, padCenter + safeHalf);
    const blend = distAhead <= 10 ? 1 : clamp((padLookAhead - distAhead) / Math.max(10, padLookAhead - 10), 0, 1);
    out.active = true;
    out.targetLane = clamp(desiredLane + (clamped - desiredLane) * blend, -maxSafeLane, maxSafeLane);
    return out;
  }

  return out;
}

/**
 * Stage 8.1: Stuck, off-path, and wrong-way detection & deliberate recovery for AI bots.
 * Never teleports progress forward or exploits laps. Guards against false triggers during
 * legitimate slow cornering, countdown, race launch, or airborne jumps.
 */
export function evaluateBotRecovery(
  bot,
  botIndex,
  allBots,
  playerState,
  track,
  maxSafeLane,
  isMoving,
  clock,
  dt,
) {
  const b = CONFIG.bots;

  if (bot.recoveryCooldown > 0) {
    bot.recoveryCooldown = Math.max(0, bot.recoveryCooldown - dt);
  }

  // Active recovery state
  if (bot.aiState === 'RECOVER') {
    bot.recoveryTimer -= dt;
    const backOnAsphalt = Math.abs(bot.lateralOffset) <= maxSafeLane + 0.25;
    if (bot.recoveryTimer <= 0 && backOnAsphalt && bot.speed >= 5.0) {
      bot.aiState = 'CRUISE';
      bot.stuckTimer = 0;
      bot.offPathTimer = 0;
    }
    return true;
  }

  // Do not accumulate stuck timers during countdown, initial launch, jumps, or cooldown
  if (!isMoving || bot.isAirborne || clock < 1.5 || bot.recoveryCooldown > 0) {
    bot.stuckTimer = 0;
    bot.offPathTimer = 0;
    return false;
  }

  // 1. Wrong-way / negative speed detection
  const isWrongWay = bot.speed < -0.5;

  // 2. Stationary / stalled detection (excluding legitimate slow hairpin cornering)
  const legitimateSlowCorner =
    bot.cornerSpeedTarget < 22.0 && bot.speed >= bot.cornerSpeedTarget * 0.55;
  const isStalled = !legitimateSlowCorner && bot.speed < b.stuckSpeedThreshold;
  if (isStalled) {
    bot.stuckTimer += dt;
  } else {
    bot.stuckTimer = Math.max(0, bot.stuckTimer - dt * 2.0);
  }

  // 3. Trapped off safe asphalt path
  const isOffPath = Math.abs(bot.lateralOffset) > maxSafeLane + 1.5;
  if (isOffPath) {
    bot.offPathTimer += dt;
  } else {
    bot.offPathTimer = Math.max(0, bot.offPathTimer - dt * 2.0);
  }

  const prof = getBotProfile(bot);
  const stuckThreshold = b.stuckTriggerTime / prof.recoveryRateScale;
  const offPathThreshold = b.offPathTriggerTime / prof.recoveryRateScale;

  if (isWrongWay || bot.stuckTimer >= stuckThreshold || bot.offPathTimer >= offPathThreshold) {
    // Choose the clearest safe asphalt lane without teleporting longitudinal progress
    let bestLane = 0;
    let bestScore = -Infinity;
    const n = _candidateLanes.length;
    for (let i = 0; i < n; i += 1) {
      const cand = ((i / (n - 1)) * 2 - 1) * (maxSafeLane * 0.85);
      const s = scoreCandidateLane(cand, bot, botIndex, allBots, playerState, track, maxSafeLane, 0);
      if (s > bestScore) {
        bestScore = s;
        bestLane = cand;
      }
    }

    bot.aiState = 'RECOVER';
    bot.recoveryTimer = b.recoveryDuration / prof.recoveryRateScale;
    bot.recoveryCooldown = b.recoveryCooldown;
    bot.recoveryCount += 1;
    bot.recoveryLane = clamp(bestLane, -maxSafeLane * 0.85, maxSafeLane * 0.85);
    bot.overtakeSide = 0;
    bot.overtakeTargetId = -2;
    bot.avoidOffset = 0;
    bot.stuckTimer = 0;
    bot.offPathTimer = 0;
    // Clear negative/wrong-way velocity cleanly without advancing progress
    if (bot.speed < 0) bot.speed = 0;
    return true;
  }

  return false;
}

/**
 * Stage 8.2: Deterministic, believable minor driving mistake controller (zero allocations).
 * Produces occasional brief corner-wide drift or throttle hesitation scaled by difficulty & personality.
 * Never causes intentional crashes, off-road escapes, or stalls.
 */
function stepBotMinorMistake(bot, prof, clock, isCornering, dt) {
  if (bot.mistakeTimer > 0) {
    bot.mistakeTimer = Math.max(0, bot.mistakeTimer - dt);
    if (bot.mistakeTimer === 0) {
      bot.mistakeLaneOffset = 0;
      bot.mistakeSpeedScale = 1.0;
    }
    return;
  }

  if (bot.mistakeCooldown > 0) {
    bot.mistakeCooldown = Math.max(0, bot.mistakeCooldown - dt);
    return;
  }

  // Only evaluate occasional mistakes during active racing (> 2.5s) and when grounded/cruising
  if (clock < 2.5 || bot.aiState === 'RECOVER') return;

  // Deterministic pseudo-random trigger from bot id, clock bucket, and mistakeCount
  const hashInput = Math.sin((bot.id + 1) * 12.9898 + Math.floor(clock * 2) * 78.233 + bot.mistakeCount * 37.719) * 43758.5453;
  const roll = hashInput - Math.floor(hashInput);
  const triggerProb = prof.mistakeRate * (isCornering ? 1.35 : 0.75);

  if (roll < triggerProb) {
    const dir = roll < triggerProb * 0.5 ? -1 : 1;
    bot.mistakeTimer = 0.45 + 0.35 * prof.mistakeSeverity;
    bot.mistakeCooldown = 4.2 + (1 - prof.mistakeRate) * 4.0;
    bot.mistakeLaneOffset = dir * (1.2 + 1.5 * prof.mistakeSeverity);
    bot.mistakeSpeedScale = 1.0 - 0.10 * prof.mistakeSeverity;
    bot.mistakeCount += 1;
  } else {
    bot.mistakeCooldown = 1.8;
  }
}

/**
 * Stage 8.1 / 8.2: Complete single-bot AI decision & movement step for a grounded bot.
 * Combines difficulty & personality profiles with cornering speed control, traffic awareness,
 * committed overtaking, defensive line holding, ramp & boost awareness, smooth rate-limited
 * lane changes, occasional believable mistakes, and deliberate recovery.
 * Zero heap allocations.
 */
export function stepBotIntelligence(bot, botIndex, allBots, playerState, track, clock, dt) {
  const b = CONFIG.bots;
  const prof = getBotProfile(bot);
  const roadHW = (track && track.roadHalfWidth) || CONFIG.roadHalfWidth;
  const maxSafeLane = roadHW * b.maxSafeLaneFraction;

  // Decrement hysteresis, grace & contact cooldown timers
  if (bot.laneCommitTimer > 0) bot.laneCommitTimer = Math.max(0, bot.laneCommitTimer - dt);
  if (bot.clearReturnTimer > 0) bot.clearReturnTimer = Math.max(0, bot.clearReturnTimer - dt);
  if (bot.contactCooldown > 0) bot.contactCooldown = Math.max(0, bot.contactCooldown - dt);

  // 1. Stuck / wrong-way / off-path recovery check
  const isRecovering = evaluateBotRecovery(
    bot,
    botIndex,
    allBots,
    playerState,
    track,
    maxSafeLane,
    true,
    clock,
    dt,
  );

  // 2. Cornering speed & upcoming geometry evaluation (uses difficulty + personality profile)
  evaluateUpcomingCorners(track, bot.t, bot.speed, bot.maxSpeed, _cornerEval, prof);
  bot.lastCornerCurvature = _cornerEval.maxCurvature;
  const isCornering = _cornerEval.nearCurvature > b.cornerCurvatureThreshold;

  // Stage 8.2: Occasional deterministic minor driving mistake (strictly bounded & safe)
  stepBotMinorMistake(bot, prof, clock, isCornering, dt);

  // Asymmetric smoothing: react promptly when slowing for a bend, punchy difficulty-scaled corner exit
  const cornerLerpRate = _cornerEval.targetSpeed < bot.cornerSpeedTarget ? 8.0 : prof.cornerExitLerp;
  bot.cornerSpeedTarget += (_cornerEval.targetSpeed - bot.cornerSpeedTarget) * (1 - Math.exp(-cornerLerpRate * dt));

  // 3. Traffic awareness scan (player + other bots)
  scanBotTraffic(bot, botIndex, allBots, playerState, track, _traffic);

  // 4. Preferred racing line: base lane + difficulty-scaled apex efficiency + gentle flow + active defense
  const apexBias =
    _cornerEval.apexSign *
    roadHW *
    b.cornerApexBiasFraction *
    prof.apexBiasScale *
    clamp(_cornerEval.nearCurvature / 0.025, 0, 1);
  // Subtle natural variation (dampened during corners, traffic, and on Elite for purposeful lines)
  const weaveScale = (_traffic.hasBlocker || isCornering ? 0.20 : 0.38) * (prof.weaveDampen ?? 1.0);
  const gentleWeave = Math.sin(clock * bot.weaveFreq + bot.weavePhase) * bot.weaveAmp * weaveScale;

  // Stage 8.3: Active position defense when a faster rival closes from behind (no swerving into side-by-side cars)
  let defendBias = 0;
  bot.isBattling = false;
  if (_traffic.trailingThreat && prof.defendStrength > 0.30 && !_traffic.leftOccupied && !_traffic.rightOccupied) {
    bot.isBattling = true;
    if (_cornerEval.apexSign !== 0) {
      // Protect the inside apex line heading into a corner
      defendBias = _cornerEval.apexSign * 3.4 * prof.defendStrength;
    } else {
      // Smoothly cover the approaching attacker's lane without snapping across the full road
      const coverDelta = clamp(_traffic.trailingLat - bot.lateralOffset, -3.6, 3.6);
      defendBias = coverDelta * Math.min(0.85, 0.45 * prof.defendStrength);
    }
  }

  const preferredLane = clamp(
    bot.baseLane + apexBias + gentleWeave + defendBias + (bot.mistakeLaneOffset || 0),
    -maxSafeLane,
    maxSafeLane,
  );

  // 5. Intelligent lane selection, sustained wheel-to-wheel battles & overtaking state machine
  let desiredLane = preferredLane;
  let trafficSpeedCap = bot.maxSpeed;

  if (isRecovering) {
    desiredLane = bot.recoveryLane;
    // Controlled forward recovery speed (never a fake burst)
    trafficSpeedCap = Math.min(bot.maxSpeed * 0.72, bot.cornerSpeedTarget);
  } else {
    // Check if an active overtake has completed or stalled
    if (bot.aiState === 'OVERTAKE') {
      bot.overtakeTimer += dt;
      const hasTarget = getVehicleRelative(bot, bot.overtakeTargetId, allBots, playerState, track, _relTmp);
      const targetCleared = !hasTarget || _relTmp.longDist < -b.overtakeClearDist || _relTmp.longDist > 48.0;
      const isSideBySide = hasTarget && _relTmp.longDist >= -4.8 && _relTmp.longDist <= 5.5;
      if (isSideBySide) bot.isBattling = true;

      if (targetCleared) {
        bot.aiState = 'CRUISE';
        bot.overtakeSide = 0;
        bot.overtakeTargetId = -2;
        bot.overtakeTimer = 0;
        bot.clearReturnTimer = prof.returnGrace;
        bot.laneCommitTimer = Math.max(bot.laneCommitTimer, 0.55);
      } else if (bot.overtakeTimer > prof.battleMaxDuration && !isSideBySide && _relTmp.longDist > 3.5) {
        // Stalled pass attempt (not actively wheel-to-wheel): gracefully abort & re-evaluate
        bot.aiState = 'YIELD';
        bot.overtakeSide = 0;
        bot.overtakeTargetId = -2;
        bot.overtakeTimer = 0;
        bot.laneCommitTimer = prof.commitDuration;
      } else {
        // Hold committed passing line firmly during wheel-to-wheel battle
        let holdLane = bot.overtakeLane;
        const latGap = (holdLane - _relTmp.lat) * bot.overtakeSide;
        if (latGap < prof.laneClearWidth + 0.25) {
          const adjusted = _relTmp.lat + bot.overtakeSide * (prof.laneClearWidth + 0.55);
          if (Math.abs(adjusted) <= maxSafeLane) {
            holdLane = adjusted;
            bot.overtakeLane = adjusted;
          }
        }
        desiredLane = holdLane;

        // If another car blocks our passing lane ahead, slow safely or abort if too tight
        if (_traffic.hasBlocker && _traffic.blockerId !== bot.overtakeTargetId && _traffic.blockerDist < 14.0) {
          const safeFollow = Math.max(4.0, _traffic.blockerSpeed * 0.94);
          trafficSpeedCap = Math.min(trafficSpeedCap, safeFollow);
          if (_traffic.blockerDist < 8.0 && !isSideBySide) {
            bot.aiState = 'YIELD';
            bot.overtakeSide = 0;
            bot.overtakeTargetId = -2;
            bot.laneCommitTimer = prof.commitDuration;
          }
        }
      }
    }

    if (bot.aiState !== 'OVERTAKE') {
      if (_traffic.hasBlocker) {
        const fasterThanBlocker =
          bot.maxSpeed > _traffic.blockerSpeed + prof.overtakeSpeedThreshold ||
          bot.speed > _traffic.blockerSpeed + prof.overtakeSpeedThreshold + 0.35 ||
          (_traffic.blockerDist < 15.0 && _traffic.blockerSpeed < bot.maxSpeed * 0.97);

        // Evaluate passing opportunity when not locked by recent lane-switch cooldown
        if (fasterThanBlocker && bot.laneCommitTimer <= 0) {
          selectPassingLane(
            bot,
            botIndex,
            allBots,
            playerState,
            track,
            _traffic,
            maxSafeLane,
            preferredLane,
            _passChoice,
            _cornerEval.apexSign,
          );
          if (_passChoice.viable) {
            bot.aiState = 'OVERTAKE';
            bot.overtakeSide = _passChoice.side;
            bot.overtakeTargetId = _traffic.blockerId;
            bot.overtakeLane = _passChoice.lane;
            bot.overtakeTimer = 0;
            bot.laneCommitTimer = prof.commitDuration;
            bot.isBattling = true;
            desiredLane = bot.overtakeLane;
          } else {
            bot.aiState = 'YIELD';
          }
        } else if (_traffic.blockerDist < 16.5 * prof.yieldCaution) {
          bot.aiState = 'YIELD';
        }

        if (bot.aiState === 'YIELD') {
          // Stay steady (don't oscillate) and pressure closely without rear-ending
          desiredLane = bot.targetLane;
          const yieldWindow = 14.0 * prof.yieldCaution;
          const gapFrac = clamp((_traffic.blockerDist - 5.2) / Math.max(4.0, yieldWindow), 0, 1);
          const yieldSpeed = _traffic.blockerSpeed * (0.90 + 0.10 * gapFrac);
          trafficSpeedCap = Math.min(trafficSpeedCap, Math.max(3.5, yieldSpeed));
        }
      } else {
        bot.aiState = 'CRUISE';
        // Hold lane briefly right after clearing a pass before smoothly returning to preferred racing line
        desiredLane = bot.clearReturnTimer > 0 ? bot.targetLane : preferredLane;
      }
    }

    // Immediate rear-end protection if still very close behind a blocker
    if (_traffic.imminentBlock) {
      trafficSpeedCap = Math.min(trafficSpeedCap, Math.max(2.5, _traffic.blockerSpeed * 0.88));
    }

    // 6. Ramp & jump awareness (takes priority over boost pads & gentle racing-line return)
    evaluateBotRampDecision(bot, botIndex, allBots, playerState, track, desiredLane, maxSafeLane, _rampDecision);
    if (_rampDecision.active) {
      desiredLane = _rampDecision.targetLane;
    }

    // 7. Context-aware boost pad targeting
    evaluateBotBoostDecision(
      bot,
      botIndex,
      allBots,
      playerState,
      track,
      desiredLane,
      maxSafeLane,
      _cornerEval,
      _traffic,
      _rampDecision.active,
      _boostDecision,
    );
    if (_boostDecision.active) {
      desiredLane = _boostDecision.targetLane;
    }

    // 7b. Stage 4.2.4: Roadblock chicane awareness (takes priority over boost/overtake/weave)
    evaluateBotRoadblockDecision(bot, track, desiredLane, maxSafeLane, prof, _roadblockDecision);
    if (_roadblockDecision.active) {
      desiredLane = _roadblockDecision.targetLane;
      if (_roadblockDecision.speedCap < trafficSpeedCap) {
        trafficSpeedCap = _roadblockDecision.speedCap;
      }
    }

    // 8. Side-by-side contact avoidance guard: never steer laterally into an adjacent car
    if (!_rampDecision.commitLock && !_roadblockDecision.commitLock) {
      if (desiredLane < bot.lateralOffset - 0.15 && _traffic.leftOccupied) {
        desiredLane = Math.max(desiredLane, bot.lateralOffset);
      } else if (desiredLane > bot.lateralOffset + 0.15 && _traffic.rightOccupied) {
        desiredLane = Math.min(desiredLane, bot.lateralOffset);
      }
    }
  }

  desiredLane = clamp(desiredLane, -maxSafeLane, maxSafeLane);
  bot.targetLane = desiredLane;

  // 9. Speed update: bounded difficulty pace + vehicle-specific stats + real Stage 7 boost pad bonus
  const vs = bot.vehicleStats || NEUTRAL_VEHICLE_STATS;
  const rawBoostBonus = stepBotBoostPhysics(bot, track, dt);
  const boostScale = vs.boost || 1.0;
  const boostBonus = Math.min(CONFIG.player.boostSpeedBonus * boostScale, rawBoostBonus * (prof.boostPowerScale || 1.0) * boostScale);
  const mistakeScale = isRecovering ? 1.0 : (bot.mistakeSpeedScale || 1.0);
  const gripCornerScale = 0.55 + 0.45 * (vs.grip || 1.0);
  const baseTarget = Math.min(bot.cornerSpeedTarget * gripCornerScale * mistakeScale, trafficSpeedCap, bot.maxSpeed);
  const targetSpeed = baseTarget + boostBonus;

  if (bot.speed < targetSpeed) {
    const accelRate = boostBonus > 0
      ? CONFIG.player.boostAccel * 0.95 * boostScale
      : prof.accelRate * (vs.acceleration || 1.0);
    bot.speed = Math.min(targetSpeed, bot.speed + accelRate * dt);
  } else if (bot.speed > targetSpeed) {
    const isPostBoostWindDown = boostBonus === 0 && bot.speed > bot.maxSpeed;
    const brakeScale = (vs.braking || 1.0) / (0.85 + 0.15 * (vs.weight || 1.0));
    const decelRate = isPostBoostWindDown ? CONFIG.player.boostReturnDecel : b.brakeDecel * brakeScale;
    bot.speed = Math.max(targetSpeed, bot.speed - decelRate * dt);
  }

  // 10. Advance monotonic progress & wrapped spline t (with physically faithful inside-apex arc scaling)
  if (track && track.length > 0) {
    const localCurv = sampleTrackCurvature(track, bot.t);
    const arcScale = clamp(1 / Math.max(0.85, 1 - localCurv * bot.lateralOffset), 0.94, 1.08);
    bot.progress += (bot.speed * arcScale * dt) / track.length;
    bot.t = wrapT(bot.progress);
  }

  // 11. Smooth, rate-limited lateral movement + decaying Stage 8.3 contact displacement velocity
  bot.prevLateral = bot.lateralOffset;
  const handlingScale = 0.70 + 0.30 * (vs.handling || 1.0);
  const latLerpRate = (_roadblockDecision.commitLock ? prof.laneLerp * 1.35 : prof.laneLerp) * handlingScale;
  const alpha = 1 - Math.exp(-latLerpRate * dt);
  let stepLat = (desiredLane - bot.lateralOffset) * alpha;
  const latCap = (_rampDecision.commitLock
    ? prof.maxLateralSpeed * 0.35
    : _roadblockDecision.commitLock
      ? prof.maxLateralSpeed * 1.25
      : prof.maxLateralSpeed) * handlingScale;
  const maxStep = latCap * dt;
  stepLat = clamp(stepLat, -maxStep, maxStep);

  // Integrate decaying contact bump velocity smoothly without snapping or escaping track bounds
  if (bot.contactLatVel) {
    const bc = b.botContact;
    stepLat += bot.contactLatVel * dt;
    bot.contactLatVel *= Math.exp(-bc.latDamping * dt);
    if (Math.abs(bot.contactLatVel) < 0.05) bot.contactLatVel = 0;
  }
  if (bot.contactRoll) {
    const bc = b.botContact;
    bot.contactRoll *= Math.exp(-(bc.contactRollDamping || 8.5) * dt);
    if (Math.abs(bot.contactRoll) < 0.002) bot.contactRoll = 0;
  }

  const loBound = Math.min(-maxSafeLane, bot.lateralOffset);
  const hiBound = Math.max(maxSafeLane, bot.lateralOffset);
  bot.lateralOffset = clamp(bot.lateralOffset + stepLat, loBound, hiBound);

  // Stage 4.2.4: Physical roadblock collision & recovery fallback (prevents clipping/trapping)
  resolveBotRoadblockCollision(bot, track, maxSafeLane);
}

/**
 * Stage 8.3: Lightweight, deterministic bot-to-bot contact resolution for spline + lateralOffset bots.
 * - Uses elliptical car envelope (longHalf x latHalf) at matching elevation (|dy| <= 1.35).
 * - Always applies small bounded lateral separation (no overlapping/vibrating, no teleporting).
 * - Applies cooldown-gated lateral bump velocity & controlled momentum disturbance.
 * - Never launches cars airborne, never teleports progress, and always respects [-maxSafeLane, +maxSafeLane].
 * Zero heap allocations.
 */
export function resolveBotToBotCollisions(bots, track, dt = 1 / 60, outEvents = null) {
  if (!bots || bots.length < 2 || !track || !track.length) return 0;
  const b = CONFIG.bots;
  const bc = b.botContact;
  const roadHW = track.roadHalfWidth || CONFIG.roadHalfWidth;
  const maxSafeLane = roadHW * b.maxSafeLaneFraction;
  const count = bots.length;
  let contactsResolved = 0;
  let eventCount = 0;

  for (let i = 0; i < count; i += 1) {
    const botA = bots[i];
    if (botA.isAirborne || botA.finished) continue;
    for (let j = i + 1; j < count; j += 1) {
      const botB = bots[j];
      if (botB.isAirborne || botB.finished) continue;
      if (Math.abs((botA.y || 0) - (botB.y || 0)) > 1.35) continue;

      const longDist = wrapSignedDeltaT(botB.t - botA.t) * track.length;
      if (Math.abs(longDist) >= bc.longHalf) continue;

      const latDist = botB.lateralOffset - botA.lateralOffset;
      if (Math.abs(latDist) >= bc.latHalf) continue;

      // Elliptical overlap test matching car footprint
      const nxLong = longDist / bc.longHalf;
      const nxLat = latDist / bc.latHalf;
      if (nxLong * nxLong + nxLat * nxLat >= 1.0) continue;

      contactsResolved += 1;

      const isRearEnd = Math.abs(longDist) > bc.longHalf * 0.58 && Math.abs(latDist) < bc.latHalf * 0.65;
      const pushSign = latDist >= 0 ? 1 : -1;

      // 1. Always-active gentle bounded lateral separation (prevents sticking/overlapping)
      const latOverlap = bc.latHalf - Math.abs(latDist);
      const sep = Math.min(bc.maxSepStep, latOverlap * 0.52);
      botA.lateralOffset = clamp(botA.lateralOffset - pushSign * sep, -maxSafeLane, maxSafeLane);
      botB.lateralOffset = clamp(botB.lateralOffset + pushSign * sep, -maxSafeLane, maxSafeLane);

      // Prevent rear car ghosting through lead car on rear-end contact
      if (isRearEnd) {
        const lead = longDist > 0 ? botB : botA;
        const trail = longDist > 0 ? botA : botB;
        if (trail.speed > lead.speed) {
          trail.speed = Math.max(0, Math.min(trail.speed, lead.speed * 0.96));
        }
      }

      // 2. Cooldown-gated impulse & momentum disturbance (prevents jitter/spam)
      if ((botA.contactCooldown || 0) <= 0 && (botB.contactCooldown || 0) <= 0) {
        const relSpeed = Math.abs((botA.speed || 0) - (botB.speed || 0));
        const speedNorm = clamp(relSpeed / Math.max(1, CONFIG.maxSpeed), 0, 1);
        const rollMax = bc.contactRollMax || 0.14;
        const severity = clamp(0.18 + 0.55 * speedNorm + (isRearEnd ? 0.14 : 0.08), 0.12, 0.85);

        if (isRearEnd) {
          const lead = longDist > 0 ? botB : botA;
          const trail = longDist > 0 ? botA : botB;
          const loss = bc.rearSpeedLoss * (0.65 + 0.55 * speedNorm);
          trail.speed = Math.max(0, trail.speed * (1 - loss));
          // Slight bounded forward bump on lead car (never exceeds lead.maxSpeed!)
          lead.speed = Math.min(lead.maxSpeed, lead.speed + Math.min(1.6, relSpeed * 0.15));
          trail.contactLatVel = clamp((trail.contactLatVel || 0) - pushSign * 1.8, -bc.maxLatImpulse, bc.maxLatImpulse);
          lead.contactLatVel = clamp((lead.contactLatVel || 0) + pushSign * 1.4, -bc.maxLatImpulse, bc.maxLatImpulse);
          trail.contactRoll = clamp((trail.contactRoll || 0) + pushSign * rollMax * 0.5, -rollMax, rollMax);
          lead.contactRoll = clamp((lead.contactRoll || 0) - pushSign * rollMax * 0.4, -rollMax, rollMax);
        } else {
          const bump = Math.min(bc.maxLatImpulse, bc.sideBumpBase * (0.85 + 0.45 * speedNorm));
          botA.contactLatVel = clamp((botA.contactLatVel || 0) - pushSign * bump, -bc.maxLatImpulse, bc.maxLatImpulse);
          botB.contactLatVel = clamp((botB.contactLatVel || 0) + pushSign * bump, -bc.maxLatImpulse, bc.maxLatImpulse);
          const loss = bc.sideSpeedLoss * (0.7 + 0.6 * speedNorm);
          botA.speed = Math.max(0, botA.speed * (1 - loss));
          botB.speed = Math.max(0, botB.speed * (1 - loss));
          const rollJolt = rollMax * (0.55 + 0.45 * speedNorm);
          botA.contactRoll = clamp((botA.contactRoll || 0) + pushSign * rollJolt, -rollMax, rollMax);
          botB.contactRoll = clamp((botB.contactRoll || 0) - pushSign * rollJolt, -rollMax, rollMax);
        }

        botA.contactCooldown = bc.cooldown;
        botB.contactCooldown = bc.cooldown;
        botA.contactCount = (botA.contactCount || 0) + 1;
        botB.contactCount = (botB.contactCount || 0) + 1;

        if (outEvents && eventCount < outEvents.length) {
          const evt = outEvents[eventCount];
          evt.x = (botA.x + botB.x) * 0.5;
          evt.z = (botA.z + botB.z) * 0.5;
          const dx = botB.x - botA.x;
          const dz = botB.z - botA.z;
          const dLen = Math.hypot(dx, dz) || 1;
          evt.nx = dx / dLen;
          evt.nz = dz / dLen;
          evt.severity = severity;
          evt.isSide = !isRearEnd;
          eventCount += 1;
        }
      }
    }
  }

  if (outEvents) {
    outEvents.count = eventCount;
  }
  return contactsResolved;
}

/**
 * Stage 8.3: Two-way player-to-bot contact reaction.
 * Called when `resolveCircleCollision(player, bot)` detects contact so bots physically react
 * with controlled lateral displacement & momentum disturbance instead of acting like immovable rails.
 * Zero allocations, cooldown-gated, strictly bounded inside asphalt, never launches airborne.
 */
export function applyPlayerContactToBot(bot, playerState, colInfo, track) {
  if (!bot || !colInfo || !track || bot.isAirborne) return false;
  const b = CONFIG.bots;
  const bc = b.botContact;
  const roadHW = track.roadHalfWidth || CONFIG.roadHalfWidth;
  const maxSafeLane = roadHW * b.maxSafeLaneFraction;

  // Project opposite contact normal (-nx, -nz, pointing from player -> bot) onto track lateral & tangent
  track.getLateralAt(bot.t, _botLat);
  track.getTangentAt(bot.t, _botTan);
  const pushX = -(colInfo.nx || 0);
  const pushZ = -(colInfo.nz || 0);
  const latProj = pushX * _botLat.x + pushZ * _botLat.z;
  const tanProj = pushX * _botTan.x + pushZ * _botTan.z;
  const latSign = Math.abs(latProj) > 0.08
    ? Math.sign(latProj)
    : (bot.lateralOffset >= (playerState ? playerState.lateralDist : 0) ? 1 : -1);

  // 1. Small bounded immediate separation so vehicles never stick or clip
  const sep = Math.min(bc.maxSepStep * 0.85, 0.22 + 0.20 * (colInfo.severity || 0));
  bot.lateralOffset = clamp(bot.lateralOffset + latSign * sep, -maxSafeLane, maxSafeLane);

  // 2. Cooldown-gated lateral bump velocity & controlled momentum disturbance
  if ((bot.contactCooldown || 0) > 0) return false;

  const sev = clamp(colInfo.severity || 0.15, 0.08, 1.0);
  const latMag = Math.min(bc.maxLatImpulse, bc.playerPushScale * (0.35 + 0.65 * sev) * (0.45 + 0.55 * Math.abs(latProj)));
  bot.contactLatVel = clamp((bot.contactLatVel || 0) + latSign * latMag, -bc.maxLatImpulse, bc.maxLatImpulse);
  const rollMax = bc.contactRollMax || 0.14;
  bot.contactRoll = clamp((bot.contactRoll || 0) - latSign * rollMax * (0.45 + 0.55 * sev), -rollMax, rollMax);

  if (tanProj > 0.45) {
    // Player bumped bot from behind: small controlled forward nudge (strictly <= bot.maxSpeed)
    bot.speed = Math.min(bot.maxSpeed, bot.speed + Math.min(2.2, sev * 4.0));
  } else {
    // Side or front-quarter contact: controlled speed scrub
    const speedLoss = (bc.sideSpeedLoss + 0.09 * sev) * (0.4 + 0.6 * Math.abs(tanProj));
    bot.speed = Math.max(0, bot.speed * (1 - speedLoss));
  }

  bot.contactCooldown = bc.cooldown;
  bot.contactCount = (bot.contactCount || 0) + 1;
  return true;
}

export class BotPool {
  /**
   * @param {THREE.Scene} scene
   * @param {THREE.MeshLambertMaterial} sharedCarMaterial
   */
  constructor(scene, sharedCarMaterial) {
    this.scene = scene;
    this._sharedCarMaterial = sharedCarMaterial;
    this.bots = [];
    this._clock = 0;
    this.difficulty = normalizeDifficulty(CONFIG.bots.defaultDifficulty);
    // Pre-allocated zero-allocation bot-to-bot contact event buffer (max 6 pairs for 4 bots)
    this.lastContactEvents = Array.from({ length: 6 }, () => ({
      x: 0,
      z: 0,
      nx: 0,
      nz: 1,
      severity: 0,
      isSide: true,
    }));
    this.lastContactEvents.count = 0;

    const colors = CONFIG.bots.colors;
    for (let i = 0; i < CONFIG.bots.count; i += 1) {
      const colorHex = colors[i % colors.length];
      const mesh = buildCarMesh(colorHex, sharedCarMaterial);
      mesh.rotation.order = 'YXZ';
      this.scene.add(mesh);

      const bot = {
        id: i,
        vehicleId: null,
        vehicleName: `Bot ${i + 1}`,
        vehicleStats: NEUTRAL_VEHICLE_STATS,
        vehicleRig: null,
        colorHex,
        colorCss: `#${colorHex.toString(16).padStart(6, '0')}`,
        mesh,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        progress: 0,
        t: 0,
        lateralOffset: 0,
        speed: 0,
        maxSpeed: CONFIG.maxSpeed * 0.9,
        baseLane: 0,
        weaveFreq: 0.7,
        weaveAmp: 1.0,
        weavePhase: 0,
        avoidOffset: 0,
        prevLateral: 0,
        finished: false,
      };
      resetBotAirborneState(bot);
      resetBotBoostState(bot);
      resetBotAIState(bot);
      this.bots.push(bot);
    }
  }

  /**
   * Phase 4.4.1: Assign distinct audited vehicles from VEHICLE_CATALOG to all AI bots,
   * mounting cached GLB visuals and applying each vehicle's real performance characteristics.
   */
  assignVehicles(playerVehicleId, seed = 1) {
    const chosenIds = selectAiVehicleIds(playerVehicleId, seed, this.bots.length);
    for (let i = 0; i < this.bots.length; i += 1) {
      const bot = this.bots[i];
      const vId = chosenIds[i % chosenIds.length];
      const def = getVehicleById(vId);
      if (bot.vehicleId === def.id && bot.vehicleRig) {
        bot.vehicleStats = def.stats;
        continue;
      }
      // Remove previous visual cleanly without disposing shared template assets
      if (bot.mesh) {
        this.scene.remove(bot.mesh);
        if (!bot.vehicleRig && bot.mesh.geometry) {
          bot.mesh.geometry.dispose();
        }
      }
      if (bot.vehicleRig) {
        disposeVehicleVisual(bot.vehicleRig);
      }
      const rig = createVehicleVisual(def.id, this._sharedCarMaterial, def.bodyHex, null, null, {
        usePlaceholder: false,
        fallbackOnError: true,
      });
      this.scene.add(rig.root);
      bot.vehicleId = def.id;
      bot.vehicleName = def.name;
      bot.vehicleStats = def.stats;
      bot.vehicleRig = rig;
      bot.mesh = rig.root;
      bot.colorHex = def.bodyHex;
      bot.colorCss = def.accentCss;
    }
  }

  /**
   * Stage 8.2 / 8.3: Update race difficulty across all bots while preserving each bot's personality
   * and recalculating bounded race pace within the selected difficulty band + vehicle topSpeed.
   */
  setDifficulty(difficultyKey) {
    this.difficulty = normalizeDifficulty(difficultyKey);
    const diffCfg = CONFIG.bots.difficulties[this.difficulty];
    const pMin = diffCfg && diffCfg.paceMin !== undefined ? diffCfg.paceMin : CONFIG.bots.speedFactorMin;
    const pMax = diffCfg && diffCfg.paceMax !== undefined ? diffCfg.paceMax : CONFIG.bots.speedFactorMax;
    for (let i = 0; i < this.bots.length; i += 1) {
      const bot = this.bots[i];
      const seedFrac = bot.paceSeed !== undefined ? bot.paceSeed : 0.5;
      const vehTop = bot.vehicleStats ? bot.vehicleStats.topSpeed : 1.0;
      bot.maxSpeed = CONFIG.maxSpeed * (pMin + seedFrac * (pMax - pMin)) * vehTop;
      setBotProfile(bot, this.difficulty, bot.personality);
    }
  }

  /**
   * Place all 4 bots into staggered 2-wide grid slots behind t = 0 (negative progress),
   * using fractional lane offsets of `CONFIG.roadHalfWidth`, applying race difficulty
   * and deterministically assigning diverse AI personalities & vehicles for the race.
   */
  reset(track, seed = Date.now(), difficulty = this.difficulty, playerVehicleId = null) {
    this.difficulty = normalizeDifficulty(difficulty);
    if (playerVehicleId) {
      this.assignVehicles(playerVehicleId, seed);
    }
    const rand = createSeededRandom(seed);
    const assignedPersonalities = assignBotPersonalities(this.bots.length, seed);
    const diffCfg = CONFIG.bots.difficulties[this.difficulty];
    const { startBackOffset, rowSpacing, laneOffsetFraction } = CONFIG.grid;
    const {
      laneFractions,
      maxSafeLaneFraction,
      speedFactorMin,
      speedFactorMax,
      weaveFreqMin,
      weaveFreqMax,
      weaveAmpMinFraction,
      weaveAmpMaxFraction,
    } = CONFIG.bots;

    const paceMin = diffCfg && diffCfg.paceMin !== undefined ? diffCfg.paceMin : speedFactorMin;
    const paceMax = diffCfg && diffCfg.paceMax !== undefined ? diffCfg.paceMax : speedFactorMax;

    const hw = track.roadHalfWidth || CONFIG.roadHalfWidth;
    const gridLaneOffset = hw * laneOffsetFraction;
    const maxSafeLane = hw * maxSafeLaneFraction;

    this._clock = 0;

    for (let i = 0; i < this.bots.length; i += 1) {
      const bot = this.bots[i];
      const row = Math.floor(i / 2);
      const col = i % 2 === 0 ? -1 : 1;
      const stagger = col > 0 ? rowSpacing * 0.35 : 0;
      const distBack = startBackOffset + row * rowSpacing + stagger;

      bot.progress = -(distBack / track.length);
      bot.t = wrapT(bot.progress);

      // Start cleanly in grid slot; base racing lane spreads bots across the road width
      const startLane = clamp(col * gridLaneOffset, -maxSafeLane, maxSafeLane);
      bot.baseLane = clamp(laneFractions[i % laneFractions.length] * hw, -maxSafeLane, maxSafeLane);
      bot.lateralOffset = startLane;
      bot.prevLateral = startLane;
      bot.avoidOffset = 0;
      bot.speed = 0;

      const paceSeed = rand();
      bot.paceSeed = paceSeed;
      const factor = paceMin + paceSeed * (paceMax - paceMin);
      const vehTop = bot.vehicleStats ? bot.vehicleStats.topSpeed : 1.0;
      bot.maxSpeed = CONFIG.maxSpeed * factor * vehTop;
      bot.weaveFreq = weaveFreqMin + rand() * (weaveFreqMax - weaveFreqMin);
      const ampFrac = weaveAmpMinFraction + rand() * (weaveAmpMaxFraction - weaveAmpMinFraction);
      bot.weaveAmp = ampFrac * hw;
      bot.weavePhase = rand() * Math.PI * 2;

      resetBotAirborneState(bot);
      resetBotBoostState(bot);
      resetBotAIState(bot);
      setBotProfile(bot, this.difficulty, assignedPersonalities[i]);
      bot.targetLane = startLane;
      bot.cornerSpeedTarget = bot.maxSpeed;
      bot.finished = false;

      this._syncBotTransform(bot, track, 0);
    }
  }

  /**
   * Advance all AI bots with Stage 8.1-8.3 racing intelligence, aggression, and
   * lightweight bot-to-bot contact interaction. Zero per-frame allocations.
   */
  update(dt, track, playerState, isMoving) {
    if (!isMoving) return;

    this._clock += dt;
    const count = this.bots.length;

    for (let i = 0; i < count; i += 1) {
      const bot = this.bots[i];

      // Stage 9: Finished bots stop active racing and coast smoothly to a halt past the finish line
      if (bot.finished) {
        bot.prevLateral = bot.lateralOffset;
        bot.boostTimer = 0;
        bot.contactLatVel = 0;
        if (Math.abs(bot.contactRoll || 0) > 0.001) {
          bot.contactRoll *= Math.exp(-8 * dt);
        } else {
          bot.contactRoll = 0;
        }
        if (bot.speed > 0.05) {
          bot.speed = Math.max(0, bot.speed - 18 * dt);
          bot.t = wrapT(bot.t + (bot.speed * dt) / track.length);
        } else {
          bot.speed = 0;
        }
        if (bot.isAirborne) {
          stepBotRampAndAirPhysics(bot, track, dt);
        }
        continue;
      }

      // Airborne branch: suspend ground accel/braking/lane changes; follow real Stage 6 jump arc
      if (bot.isAirborne) {
        bot.prevLateral = bot.lateralOffset;
        bot.progress += (bot.speed * dt) / track.length;
        bot.t = wrapT(bot.progress);
        stepBotBoostPhysics(bot, track, dt);
        stepBotRampAndAirPhysics(bot, track, dt);
        continue;
      }

      // Grounded Stage 8.1-8.3 AI decision & movement step
      stepBotIntelligence(bot, i, this.bots, playerState, track, this._clock, dt);

      // Shared Stage 6 ramp climbing, takeoff & pitch update
      stepBotRampAndAirPhysics(bot, track, dt);
    }

    // Stage 8.3 / 8.3.1: Lightweight deterministic bot-to-bot contact & separation pass + event capture
    resolveBotToBotCollisions(this.bots, track, dt, this.lastContactEvents);

    // Sync final world transforms, velocities & wheel animations for all bots
    for (let i = 0; i < count; i += 1) {
      const bot = this.bots[i];
      const lateralVel = !bot.isAirborne && dt > 0.0001 ? (bot.lateralOffset - bot.prevLateral) / dt : 0;
      const yawHint = clamp(lateralVel * 0.02, -0.18, 0.18);
      this._syncBotTransform(bot, track, yawHint);
      if (bot.vehicleRig) {
        updateVehicleWheels(bot.vehicleRig, bot.speed, clamp(yawHint * 4.5, -1, 1), dt);
      }
    }
  }

  _syncBotTransform(bot, track, yawHint) {
    track.getPointAt(bot.t, _botPos);
    track.getTangentAt(bot.t, _botTan);
    // Derive unit XZ lateral directly from unit tangent (eliminates redundant getLateralAt call)
    _botLat.set(-_botTan.z, 0, _botTan.x);

    _botPos.addScaledVector(_botLat, bot.lateralOffset);
    _botPos.y = bot.y || 0;
    bot.x = _botPos.x;
    bot.z = _botPos.z;
    bot.vx = _botTan.x * bot.speed;
    bot.vz = _botTan.z * bot.speed;
    bot.mesh.position.copy(_botPos);

    const baseYaw = Math.atan2(-_botTan.x, -_botTan.z);
    bot.mesh.rotation.set(bot.pitch || 0, baseYaw - yawHint, bot.contactRoll || 0);
  }

  dispose() {
    for (let i = 0; i < this.bots.length; i += 1) {
      const bot = this.bots[i];
      this.scene.remove(bot.mesh);
      if (bot.vehicleRig) {
        disposeVehicleVisual(bot.vehicleRig);
        bot.vehicleRig = null;
      } else if (bot.mesh.geometry) {
        bot.mesh.geometry.dispose();
      }
    }
    this.bots.length = 0;
  }
}
