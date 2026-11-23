import * as THREE from 'three';
import { CONFIG } from './config.js';
import { buildCarMesh } from './carMesh.js';
import {
  resetBotAirborneState,
  resetBotBoostState,
  stepBotBoostPhysics,
  stepBotRampAndAirPhysics,
} from './playerPhysics.js';

// Pre-allocated scratch vectors — zero allocations in update()
const _botPos = new THREE.Vector3();
const _botTan = new THREE.Vector3();
const _botLat = new THREE.Vector3();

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

export class BotPool {
  /**
   * @param {THREE.Scene} scene
   * @param {THREE.MeshLambertMaterial} sharedCarMaterial
   */
  constructor(scene, sharedCarMaterial) {
    this.scene = scene;
    this.bots = [];
    this._clock = 0;

    const colors = CONFIG.bots.colors;
    for (let i = 0; i < CONFIG.bots.count; i += 1) {
      const colorHex = colors[i % colors.length];
      const mesh = buildCarMesh(colorHex, sharedCarMaterial);
      mesh.rotation.order = 'YXZ';
      this.scene.add(mesh);

      const bot = {
        id: i,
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
      };
      resetBotAirborneState(bot);
      resetBotBoostState(bot);
      this.bots.push(bot);
    }
  }

  /**
   * Place all 4 bots into staggered 2-wide grid slots behind t = 0 (negative progress),
   * using fractional lane offsets of `CONFIG.roadHalfWidth`.
   */
  reset(track, seed = Date.now()) {
    const rand = createSeededRandom(seed);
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

      // Start cleanly in grid slot; base racing lane uses fractional offsets across the wider road
      const startLane = Math.max(-maxSafeLane, Math.min(maxSafeLane, col * gridLaneOffset));
      bot.baseLane = Math.max(-maxSafeLane, Math.min(maxSafeLane, laneFractions[i % laneFractions.length] * hw));
      bot.lateralOffset = startLane;
      bot.prevLateral = startLane;
      bot.avoidOffset = 0;
      bot.speed = 0;
      resetBotAirborneState(bot);
      resetBotBoostState(bot);

      const factor = speedFactorMin + rand() * (speedFactorMax - speedFactorMin);
      bot.maxSpeed = CONFIG.maxSpeed * factor;
      bot.weaveFreq = weaveFreqMin + rand() * (weaveFreqMax - weaveFreqMin);
      const ampFrac = weaveAmpMinFraction + rand() * (weaveAmpMaxFraction - weaveAmpMinFraction);
      bot.weaveAmp = ampFrac * hw;
      bot.weavePhase = rand() * Math.PI * 2;

      this._syncBotTransform(bot, track, 0);
    }
  }

  /**
   * Advance all spline-locked bots with sinusoidal weaving and bump avoidance.
   * Zero per-frame allocations.
   */
  update(dt, track, playerState, isMoving) {
    if (!isMoving) return;

    this._clock += dt;
    const {
      acceleration,
      laneLerp,
      maxSafeLaneFraction,
      avoidLongitudinalDist,
      avoidLateralDist,
      avoidNudgeRate,
      avoidSlowFactor,
    } = CONFIG.bots;
    const maxSafeLane = (track.roadHalfWidth || CONFIG.roadHalfWidth) * maxSafeLaneFraction;
    const count = this.bots.length;

    for (let i = 0; i < count; i += 1) {
      const bot = this.bots[i];

      // Airborne branch: suspend ground accel/braking/weaving/avoidance; follow real jump arc
      if (bot.isAirborne) {
        bot.prevLateral = bot.lateralOffset;
        bot.progress += (bot.speed * dt) / track.length;
        bot.t = wrapT(bot.progress);
        stepBotBoostPhysics(bot, track, dt);
        stepBotRampAndAirPhysics(bot, track, dt);
        this._syncBotTransform(bot, track, 0);
        continue;
      }

      // 1. Bump avoidance against player (world-space proximity, same elevation) and other bots
      let avoidDir = 0;
      let shouldSlow = false;

      // Check against player's real world position when player is near the track & same height
      const pdx = playerState.x - bot.x;
      const pdz = playerState.z - bot.z;
      const pHeightDiff = Math.abs((playerState.y || 0) - bot.y);
      if (pHeightDiff <= 1.35 && pdx * pdx + pdz * pdz < avoidLongitudinalDist * avoidLongitudinalDist) {
        const latDiff = bot.lateralOffset - playerState.lateralDist;
        if (Math.abs(latDiff) < avoidLateralDist) {
          avoidDir += latDiff >= 0 ? 1 : -1;
          const deltaT = ((playerState.t - bot.t + 1.5) % 1) - 0.5;
          if (deltaT > 0) shouldSlow = true;
        }
      }

      // Check against other bots at similar height
      for (let j = 0; j < count; j += 1) {
        if (i === j) continue;
        const other = this.bots[j];
        if (Math.abs(other.y - bot.y) > 1.35) continue;
        const deltaT = ((other.t - bot.t + 1.5) % 1) - 0.5;
        const longDist = deltaT * track.length;
        const latDiff = bot.lateralOffset - other.lateralOffset;
        if (Math.abs(longDist) < avoidLongitudinalDist && Math.abs(latDiff) < avoidLateralDist) {
          avoidDir += latDiff >= 0 ? 1 : -1;
          if (longDist > 0) shouldSlow = true;
        }
      }

      // 2. Speed update (grounded + Stage 7 temporary boost speed bonus)
      const boostBonus = stepBotBoostPhysics(bot, track, dt);
      const baseTarget = shouldSlow ? bot.maxSpeed * avoidSlowFactor : bot.maxSpeed;
      const targetSpeed = baseTarget + boostBonus;
      if (bot.speed < targetSpeed) {
        const accelRate = boostBonus > 0 ? CONFIG.player.boostAccel * 0.9 : acceleration;
        bot.speed = Math.min(targetSpeed, bot.speed + accelRate * dt);
      } else if (bot.speed > targetSpeed) {
        const decelRate = boostBonus === 0 && bot.speed > bot.maxSpeed ? CONFIG.player.boostReturnDecel : acceleration * 1.4;
        bot.speed = Math.max(targetSpeed, bot.speed - decelRate * dt);
      }

      // 3. Advance monotonic progress & wrapped spline t
      bot.progress += (bot.speed * dt) / track.length;
      bot.t = wrapT(bot.progress);

      // 4. Lateral weaving + avoidance nudge across the wider road
      if (avoidDir !== 0) {
        bot.avoidOffset += Math.sign(avoidDir) * avoidNudgeRate * dt;
        bot.avoidOffset = Math.max(-4.5, Math.min(4.5, bot.avoidOffset));
      } else {
        bot.avoidOffset *= Math.exp(-2.2 * dt);
      }

      const weave = Math.sin(this._clock * bot.weaveFreq + bot.weavePhase) * bot.weaveAmp;
      let desiredLane = Math.max(
        -maxSafeLane,
        Math.min(maxSafeLane, bot.baseLane + weave + bot.avoidOffset),
      );

      // Stage 6: Gentle ramp approach alignment targeting the ramp's actual lateral offset
      let approachingRamp = false;
      const ramps = track.ramps;
      if (ramps && ramps.length > 0) {
        for (let r = 0; r < ramps.length; r += 1) {
          const ramp = ramps[r];
          let dtToRamp = ramp.tStart - bot.t;
          if (dtToRamp < -0.5) dtToRamp += 1;
          else if (dtToRamp > 0.5) dtToRamp -= 1;
          const distAhead = dtToRamp * track.length;
          if (distAhead >= -ramp.length && distAhead <= 44) {
            approachingRamp = true;
            desiredLane = computeBotRampTargetLane(desiredLane, ramp, distAhead);
            desiredLane = Math.max(-maxSafeLane, Math.min(maxSafeLane, desiredLane));
            break;
          }
        }
      }

      // Stage 7: Optional gradual boost-strip alignment (only when safe & not avoiding or lining up a ramp)
      const boostPads = track.boostPads;
      if (!approachingRamp && avoidDir === 0 && boostPads && boostPads.length > 0) {
        for (let b = 0; b < boostPads.length; b += 1) {
          const pad = boostPads[b];
          let dtToPad = pad.tStart - bot.t;
          if (dtToPad < -0.5) dtToPad += 1;
          else if (dtToPad > 0.5) dtToPad -= 1;
          const distAhead = dtToPad * track.length;
          if (distAhead >= -pad.length && distAhead <= 36) {
            desiredLane = computeBotBoostTargetLane(desiredLane, pad, distAhead);
            desiredLane = Math.max(-maxSafeLane, Math.min(maxSafeLane, desiredLane));
            break;
          }
        }
      }

      bot.prevLateral = bot.lateralOffset;
      const alpha = 1 - Math.exp(-laneLerp * dt);
      bot.lateralOffset += (desiredLane - bot.lateralOffset) * alpha;

      // 5. Shared Stage 6 ramp climbing, takeoff & pitch update
      stepBotRampAndAirPhysics(bot, track, dt);

      const lateralVel = dt > 0.0001 ? (bot.lateralOffset - bot.prevLateral) / dt : 0;
      const yawHint = Math.max(-0.18, Math.min(0.18, lateralVel * 0.02));

      this._syncBotTransform(bot, track, yawHint);
    }
  }

  _syncBotTransform(bot, track, yawHint) {
    track.getPointAt(bot.t, _botPos);
    track.getTangentAt(bot.t, _botTan);
    track.getLateralAt(bot.t, _botLat);

    _botPos.addScaledVector(_botLat, bot.lateralOffset);
    _botPos.y = bot.y || 0;
    bot.x = _botPos.x;
    bot.z = _botPos.z;
    bot.vx = _botTan.x * bot.speed;
    bot.vz = _botTan.z * bot.speed;
    bot.mesh.position.copy(_botPos);

    const baseYaw = Math.atan2(-_botTan.x, -_botTan.z);
    bot.mesh.rotation.set(bot.pitch || 0, baseYaw - yawHint, 0);
  }

  dispose() {
    for (let i = 0; i < this.bots.length; i += 1) {
      const bot = this.bots[i];
      this.scene.remove(bot.mesh);
      bot.mesh.geometry.dispose();
    }
    this.bots.length = 0;
  }
}
