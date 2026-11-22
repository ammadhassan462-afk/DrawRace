import * as THREE from 'three';
import { CONFIG } from './config.js';
import { buildCarMesh } from './carMesh.js';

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
      this.scene.add(mesh);

      this.bots.push({
        id: i,
        colorHex,
        colorCss: `#${colorHex.toString(16).padStart(6, '0')}`,
        mesh,
        x: 0,
        z: 0,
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
      });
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

    const hw = CONFIG.roadHalfWidth;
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
    const maxSafeLane = CONFIG.roadHalfWidth * maxSafeLaneFraction;
    const count = this.bots.length;

    for (let i = 0; i < count; i += 1) {
      const bot = this.bots[i];

      // 1. Bump avoidance against player (world-space proximity) and other bots
      let avoidDir = 0;
      let shouldSlow = false;

      // Check against player's real world position when player is near the track
      const pdx = playerState.x - bot.x;
      const pdz = playerState.z - bot.z;
      if (pdx * pdx + pdz * pdz < avoidLongitudinalDist * avoidLongitudinalDist) {
        const latDiff = bot.lateralOffset - playerState.lateralDist;
        if (Math.abs(latDiff) < avoidLateralDist) {
          avoidDir += latDiff >= 0 ? 1 : -1;
          const deltaT = ((playerState.t - bot.t + 1.5) % 1) - 0.5;
          if (deltaT > 0) shouldSlow = true;
        }
      }

      // Check against other bots
      for (let j = 0; j < count; j += 1) {
        if (i === j) continue;
        const other = this.bots[j];
        const deltaT = ((other.t - bot.t + 1.5) % 1) - 0.5;
        const longDist = deltaT * track.length;
        const latDiff = bot.lateralOffset - other.lateralOffset;
        if (Math.abs(longDist) < avoidLongitudinalDist && Math.abs(latDiff) < avoidLateralDist) {
          avoidDir += latDiff >= 0 ? 1 : -1;
          if (longDist > 0) shouldSlow = true;
        }
      }

      // 2. Speed update
      const targetSpeed = shouldSlow ? bot.maxSpeed * avoidSlowFactor : bot.maxSpeed;
      if (bot.speed < targetSpeed) {
        bot.speed = Math.min(targetSpeed, bot.speed + acceleration * dt);
      } else if (bot.speed > targetSpeed) {
        bot.speed = Math.max(targetSpeed, bot.speed - acceleration * 1.4 * dt);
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
      const desiredLane = Math.max(
        -maxSafeLane,
        Math.min(maxSafeLane, bot.baseLane + weave + bot.avoidOffset),
      );
      bot.prevLateral = bot.lateralOffset;
      const alpha = 1 - Math.exp(-laneLerp * dt);
      bot.lateralOffset += (desiredLane - bot.lateralOffset) * alpha;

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
    bot.x = _botPos.x;
    bot.z = _botPos.z;
    bot.mesh.position.copy(_botPos);

    const baseYaw = Math.atan2(-_botTan.x, -_botTan.z);
    bot.mesh.rotation.set(0, baseYaw - yawHint, 0);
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
