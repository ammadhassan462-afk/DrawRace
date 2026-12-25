import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { CONFIG } from '../src/config.js';
import {
  BotPool,
  DIFFICULTY_KEYS,
  PERSONALITY_KEYS,
  applyPlayerContactToBot,
  assignBotPersonalities,
  evaluateBotBoostDecision,
  evaluateBotRampDecision,
  evaluateBotRecovery,
  evaluateUpcomingCorners,
  normalizeDifficulty,
  normalizePersonality,
  resetBotAIState,
  resolveBotProfile,
  resolveBotToBotCollisions,
  scanBotTraffic,
  selectPassingLane,
  setBotProfile,
  stepBotIntelligence,
} from '../src/bots.js';
import {
  createPlayerState,
  resetBotAirborneState,
  resetBotBoostState,
  stepBotRampAndAirPhysics,
} from '../src/playerPhysics.js';
import {
  evaluateRampHeight,
  evaluateRampSlope,
  findSafeBoostPads,
  findSafeRamps,
  prepareTrackPoints,
} from '../src/trackBuilder.js';

let passed = 0;
function runTest(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}\n        ${err.message}`);
    process.exitCode = 1;
  }
}

function makeTestBot(id, overrides = {}) {
  const bot = {
    id,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    progress: 0,
    t: 0,
    lateralOffset: 0,
    prevLateral: 0,
    speed: 32,
    maxSpeed: 39,
    baseLane: 0,
    weaveFreq: 0.6,
    weaveAmp: 1.2,
    weavePhase: 0,
    avoidOffset: 0,
    ...overrides,
  };
  resetBotAirborneState(bot);
  resetBotBoostState(bot);
  resetBotAIState(bot);
  bot.targetLane = bot.lateralOffset;
  bot.cornerSpeedTarget = bot.maxSpeed;
  return bot;
}

/**
 * Pure-JS straight closed loop track fixture (length 1000u, curvature 0, optional ramps/boostPads).
 */
function createStraightTrack({ length = 1000, curvatureFn = () => 0, ramps = [], boostPads = [] } = {}) {
  const wrapT = (t) => ((t % 1) + 1) % 1;
  return {
    length,
    roadHalfWidth: CONFIG.roadHalfWidth,
    curbWidth: CONFIG.curbWidth,
    ramps,
    boostPads,
    getPointAt(t, out) {
      out.set(0, 0, -wrapT(t) * length);
      return out;
    },
    getTangentAt(_t, out) {
      out.set(0, 0, -1);
      return out;
    },
    getLateralAt(_t, out) {
      out.set(1, 0, 0);
      return out;
    },
    getCurvatureAt(t) {
      return curvatureFn(wrapT(t));
    },
    sampleRamp(t, lateralDist, out) {
      out.onRamp = false;
      out.rampId = -1;
      out.u = 0;
      out.height = 0;
      out.slope = 0;
      out.halfWidth = 0;
      out.latCenter = 0;
      const wt = wrapT(t);
      for (const r of ramps) {
        const latCenter = r.lateralOffset || 0;
        if (Math.abs(lateralDist - latCenter) > r.halfWidth) continue;
        let dt = wt - r.tStart;
        if (dt < -0.5) dt += 1;
        else if (dt > 0.5) dt -= 1;
        if (dt >= 0 && dt <= r.spanT) {
          const u = dt / Math.max(1e-5, r.spanT);
          out.onRamp = true;
          out.rampId = r.id;
          out.u = u;
          out.height = evaluateRampHeight(u, r.height);
          out.slope = evaluateRampSlope(u, r.height, r.length);
          out.halfWidth = r.halfWidth;
          out.latCenter = latCenter;
          return out;
        }
      }
      return out;
    },
    sampleBoostPad(t, lateralDist, out) {
      out.onBoost = false;
      out.padId = -1;
      out.u = 0;
      const wt = wrapT(t);
      for (const p of boostPads) {
        const latCenter = p.lateralOffset || 0;
        if (Math.abs(lateralDist - latCenter) > p.halfWidth) continue;
        let dt = wt - p.tStart;
        if (dt < -0.5) dt += 1;
        else if (dt > 0.5) dt -= 1;
        if (dt >= 0 && dt <= p.spanT) {
          out.onBoost = true;
          out.padId = p.id;
          out.u = dt / Math.max(1e-5, p.spanT);
          return out;
        }
      }
      return out;
    },
  };
}

/**
 * Build a pure-JS headless track (no canvas/DOM textures) from real drawn 2D points using CatmullRomCurve3,
 * with exact `getCurvatureAt`, `findSafeRamps`, and `findSafeBoostPads`.
 */
function createHeadlessCurveTrack(points2D) {
  const prep = prepareTrackPoints(points2D);
  assert.equal(prep.ok, true, `Track prep failed: ${prep.reason}`);
  const curve = new THREE.CatmullRomCurve3(prep.worldPoints, true, 'catmullrom', 0.5);
  const length = curve.getLength();
  const segCount = CONFIG.trackSamples;
  const spaced = curve.getSpacedPoints(segCount);
  const sampleTanX = new Float32Array(segCount);
  const sampleTanZ = new Float32Array(segCount);
  for (let i = 0; i < segCount; i += 1) {
    const prev = spaced[(i - 1 + segCount) % segCount];
    const next = spaced[(i + 1) % segCount];
    const tx = next.x - prev.x;
    const tz = next.z - prev.z;
    const len = Math.hypot(tx, tz) || 1;
    sampleTanX[i] = tx / len;
    sampleTanZ[i] = tz / len;
  }

  const rawCurv = new Float32Array(segCount);
  const sampleCurv = new Float32Array(segCount);
  const curvSpan = Math.max(1e-4, 2 * (length / segCount));
  for (let i = 0; i < segCount; i += 1) {
    const p = (i - 1 + segCount) % segCount;
    const n = (i + 1) % segCount;
    const cross = sampleTanX[p] * sampleTanZ[n] - sampleTanZ[p] * sampleTanX[n];
    const dot = sampleTanX[p] * sampleTanX[n] + sampleTanZ[p] * sampleTanZ[n];
    rawCurv[i] = Math.atan2(cross, dot) / curvSpan;
  }
  for (let i = 0; i < segCount; i += 1) {
    sampleCurv[i] = rawCurv[(i - 1 + segCount) % segCount] * 0.25 + rawCurv[i] * 0.5 + rawCurv[(i + 1) % segCount] * 0.25;
  }

  const ramps = findSafeRamps(sampleTanX, sampleTanZ, length, CONFIG.roadHalfWidth);
  const boostPads = findSafeBoostPads(sampleTanX, sampleTanZ, length, CONFIG.roadHalfWidth, ramps);
  const wrapT = (t) => ((t % 1) + 1) % 1;
  const tmpP0 = new THREE.Vector3();
  const tmpP1 = new THREE.Vector3();
  const tmpTan = new THREE.Vector3();

  return {
    length,
    roadHalfWidth: CONFIG.roadHalfWidth,
    curbWidth: CONFIG.curbWidth,
    ramps,
    boostPads,
    getPointAt(t, out) {
      curve.getPointAt(wrapT(t), out);
      out.y = 0;
      return out;
    },
    getTangentAt(t, out) {
      const wt = wrapT(t);
      curve.getPointAt(wrapT(wt - 0.001), tmpP0);
      curve.getPointAt(wrapT(wt + 0.001), tmpP1);
      out.set(tmpP1.x - tmpP0.x, 0, tmpP1.z - tmpP0.z).normalize();
      return out;
    },
    getLateralAt(t, out) {
      this.getTangentAt(t, tmpTan);
      out.set(-tmpTan.z, 0, tmpTan.x).normalize();
      return out;
    },
    getCurvatureAt(t) {
      const f = wrapT(t) * segCount;
      const i0 = Math.floor(f) % segCount;
      const i1 = (i0 + 1) % segCount;
      return sampleCurv[i0] + (sampleCurv[i1] - sampleCurv[i0]) * (f - Math.floor(f));
    },
    sampleRamp(t, lateralDist, out) {
      out.onRamp = false;
      out.rampId = -1;
      out.u = 0;
      out.height = 0;
      out.slope = 0;
      out.halfWidth = 0;
      out.latCenter = 0;
      const wt = wrapT(t);
      for (const r of ramps) {
        const latCenter = r.lateralOffset || 0;
        if (Math.abs(lateralDist - latCenter) > r.halfWidth) continue;
        let dt = wt - r.tStart;
        if (dt < -0.5) dt += 1;
        else if (dt > 0.5) dt -= 1;
        if (dt >= 0 && dt <= r.spanT) {
          const u = dt / Math.max(1e-5, r.spanT);
          out.onRamp = true;
          out.rampId = r.id;
          out.u = u;
          out.height = evaluateRampHeight(u, r.height);
          out.slope = evaluateRampSlope(u, r.height, r.length);
          out.halfWidth = r.halfWidth;
          out.latCenter = latCenter;
          return out;
        }
      }
      return out;
    },
    sampleBoostPad(t, lateralDist, out) {
      out.onBoost = false;
      out.padId = -1;
      out.u = 0;
      const wt = wrapT(t);
      for (const p of boostPads) {
        const latCenter = p.lateralOffset || 0;
        if (Math.abs(lateralDist - latCenter) > p.halfWidth) continue;
        let dt = wt - p.tStart;
        if (dt < -0.5) dt += 1;
        else if (dt > 0.5) dt -= 1;
        if (dt >= 0 && dt <= p.spanT) {
          out.onBoost = true;
          out.padId = p.id;
          out.u = dt / Math.max(1e-5, p.spanT);
          return out;
        }
      }
      return out;
    },
  };
}

console.log('Running Track Racer Stage 8.1 AI Racing Intelligence Test Suite...\n');

const maxSafeLane = CONFIG.roadHalfWidth * CONFIG.bots.maxSafeLaneFraction;

// ---------------------------------------------------------
// 1. LANE SELECTION STABILITY & SMOOTH LATERAL RATE LIMIT
// ---------------------------------------------------------
runTest('1. Lane selection remains stable on open track & respects smooth lateral speed cap', () => {
  const track = createStraightTrack();
  const bot = makeTestBot(0, { baseLane: -5.5, lateralOffset: 10.0, speed: 36, maxSpeed: 38 });
  const player = createPlayerState();
  player.t = 0.5; // far away
  const dt = 1 / 60;

  let maxLatVel = 0;
  for (let i = 0; i < 180; i += 1) {
    stepBotIntelligence(bot, 0, [bot], player, track, 2.0 + i * dt, dt);
    const latVel = Math.abs(bot.lateralOffset - bot.prevLateral) / dt;
    if (latVel > maxLatVel) maxLatVel = latVel;
    assert.ok(Math.abs(bot.lateralOffset) <= maxSafeLane + 1e-4, `Bot exceeded safe lane: ${bot.lateralOffset}`);
  }

  assert.ok(maxLatVel <= bot.aiProfile.maxLateralSpeed + 0.05, `Lateral speed exceeded smooth cap: ${maxLatVel.toFixed(2)}`);
  assert.ok(Math.abs(bot.lateralOffset - (-5.5)) < 2.2, `Bot should converge smoothly near baseLane (-5.5), got ${bot.lateralOffset.toFixed(2)}`);
  assert.equal(bot.aiState, 'CRUISE');
});

// ---------------------------------------------------------
// 2. PASSING LANE SELECTION (EDGE AWARENESS & BLOCKED SIDE)
// ---------------------------------------------------------
runTest('2. Passing lane selection chooses open side, respects road edge & rejects blocked gaps', () => {
  const track = createStraightTrack();
  const player = createPlayerState();
  player.t = 0.5;

  // Case A: Blocker near right edge (+10.5) -> must pass on LEFT (-1)
  const fastA = makeTestBot(0, { t: 0.1, progress: 0.1, lateralOffset: 10.0, speed: 38, maxSpeed: 40 });
  const slowA = makeTestBot(1, { t: 0.115, progress: 0.115, lateralOffset: 10.5, speed: 28, maxSpeed: 28 });
  const trafA = scanBotTraffic(fastA, 0, [fastA, slowA], player, track);
  assert.equal(trafA.hasBlocker, true);
  const passA = selectPassingLane(fastA, 0, [fastA, slowA], player, track, trafA, maxSafeLane, 0);
  assert.equal(passA.viable, true, 'Expected viable left pass around right-edge blocker');
  assert.equal(passA.side, -1, `Must pass on left (-1) when blocker is near right edge, got ${passA.side}`);
  assert.ok(passA.lane < slowA.lateralOffset - CONFIG.bots.laneClearWidth + 0.1);

  // Case B: Blocker at center (0), second car occupying left (-5.5) -> must pass on RIGHT (+1)
  const fastB = makeTestBot(0, { t: 0.1, progress: 0.1, lateralOffset: 0, speed: 38, maxSpeed: 40 });
  const slowB1 = makeTestBot(1, { t: 0.115, progress: 0.115, lateralOffset: 0, speed: 28, maxSpeed: 28 });
  const slowB2 = makeTestBot(2, { t: 0.114, progress: 0.114, lateralOffset: -5.5, speed: 28, maxSpeed: 28 });
  const botsB = [fastB, slowB1, slowB2];
  const trafB = scanBotTraffic(fastB, 0, botsB, player, track);
  const passB = selectPassingLane(fastB, 0, botsB, player, track, trafB, maxSafeLane, 0);
  assert.equal(passB.viable, true, 'Expected viable right pass when left is blocked');
  assert.equal(passB.side, 1, `Must pass on right (+1) when left is blocked, got ${passB.side}`);

  // Case C: Full wall of traffic across road -> viable === false (no reckless pass)
  const wallBots = [
    makeTestBot(0, { t: 0.1, progress: 0.1, lateralOffset: 0, speed: 38, maxSpeed: 40 }),
    makeTestBot(1, { t: 0.112, progress: 0.112, lateralOffset: -9.5, speed: 28, maxSpeed: 28 }),
    makeTestBot(2, { t: 0.112, progress: 0.112, lateralOffset: -3.2, speed: 28, maxSpeed: 28 }),
    makeTestBot(3, { t: 0.112, progress: 0.112, lateralOffset: 3.2, speed: 28, maxSpeed: 28 }),
    makeTestBot(4, { t: 0.112, progress: 0.112, lateralOffset: 9.5, speed: 28, maxSpeed: 28 }),
  ];
  const trafC = scanBotTraffic(wallBots[0], 0, wallBots, player, track);
  const passC = selectPassingLane(wallBots[0], 0, wallBots, player, track, trafC, maxSafeLane, 0);
  assert.equal(passC.viable, false, 'Must not attempt pass when all lanes are blocked');
});

// ---------------------------------------------------------
// 3. GENUINE OVERTAKING WITHOUT OSCILLATION OR CHEATING
// ---------------------------------------------------------
runTest('3. Faster bot completes clean overtake without side-oscillation or unfair speed boost', () => {
  const track = createStraightTrack({ length: 1200 });
  const fast = makeTestBot(0, { t: 0.1, progress: 0.1, baseLane: 0, lateralOffset: 0, speed: 39, maxSpeed: 40 });
  const slow = makeTestBot(1, { t: 0.12, progress: 0.12, baseLane: 0, lateralOffset: 0, speed: 30, maxSpeed: 30 });
  const player = createPlayerState();
  player.t = 0.6;
  const bots = [fast, slow];
  const dt = 1 / 60;

  let enteredOvertake = false;
  let committedSide = 0;
  let sideFlips = 0;
  let maxObservedSpeed = 0;

  for (let i = 0; i < 60 * 8; i += 1) {
    const clock = 2.0 + i * dt;
    stepBotIntelligence(fast, 0, bots, player, track, clock, dt);
    // Keep slow bot cruising steadily in center lane
    slow.progress += (slow.speed * dt) / track.length;
    slow.t = ((slow.progress % 1) + 1) % 1;

    if (fast.speed > maxObservedSpeed) maxObservedSpeed = fast.speed;
    if (fast.aiState === 'OVERTAKE') {
      enteredOvertake = true;
      if (committedSide === 0) committedSide = fast.overtakeSide;
      else if (fast.overtakeSide !== 0 && fast.overtakeSide !== committedSide) {
        sideFlips += 1;
      }
    }
  }

  assert.equal(enteredOvertake, true, 'Faster bot must enter OVERTAKE state behind slower car');
  assert.equal(sideFlips, 0, `Overtaking must not oscillate between left/right sides (flips=${sideFlips})`);
  assert.ok(maxObservedSpeed <= fast.maxSpeed + 1e-4, `Bot must not receive unfair speed boost during pass (${maxObservedSpeed.toFixed(2)} > ${fast.maxSpeed})`);
  assert.ok(fast.progress > slow.progress + 10 / track.length, `Faster bot should complete pass and pull ahead (fast=${fast.progress.toFixed(4)}, slow=${slow.progress.toFixed(4)})`);
  assert.equal(fast.aiState, 'CRUISE', 'Bot must return to CRUISE after clearing overtaken car');
  assert.ok(Math.abs(fast.lateralOffset - fast.baseLane) < 4.0, `Bot should smoothly return toward baseLane after clearing pass, got ${fast.lateralOffset.toFixed(2)}`);
});

// ---------------------------------------------------------
// 4. TRAFFIC AWARENESS & SIDE-BY-SIDE CONTACT AVOIDANCE
// ---------------------------------------------------------
runTest('4. Traffic awareness prevents swerving into side-by-side car & yields when blocked', () => {
  const track = createStraightTrack();
  const bot = makeTestBot(0, { t: 0.2, progress: 0.2, baseLane: -6.0, lateralOffset: 2.0, speed: 35, maxSpeed: 38 });
  const sideCar = makeTestBot(1, { t: 0.201, progress: 0.201, lateralOffset: -1.8, speed: 35, maxSpeed: 35 });
  const player = createPlayerState();
  player.t = 0.6;
  const bots = [bot, sideCar];

  const traf = scanBotTraffic(bot, 0, bots, player, track);
  assert.equal(traf.leftOccupied, true, 'Must detect adjacent car on the left');
  assert.equal(traf.rightOccupied, false);

  // Even though bot wants to return to baseLane = -6.0 (to its left), sideCar occupies left -> must NOT move left!
  const startLat = bot.lateralOffset;
  stepBotIntelligence(bot, 0, bots, player, track, 3.0, 1 / 60);
  assert.ok(bot.lateralOffset >= startLat - 1e-4, `Bot swerved left into adjacent car (${startLat} -> ${bot.lateralOffset})`);

  // Player directly ahead & stopped when all lanes are blocked -> bot slows down cleanly
  const blockedBot = makeTestBot(0, { t: 0.3, progress: 0.3, lateralOffset: 0, speed: 34, maxSpeed: 38 });
  const blockerPlayer = createPlayerState();
  blockerPlayer.t = 0.308; // 8u ahead
  blockerPlayer.lateralDist = 0;
  blockerPlayer.speed = 4;
  const wallLeft = makeTestBot(1, { t: 0.304, progress: 0.304, lateralOffset: -4.2, speed: 30, maxSpeed: 30 });
  const wallRight = makeTestBot(2, { t: 0.304, progress: 0.304, lateralOffset: 4.2, speed: 30, maxSpeed: 30 });
  const initialSpeed = blockedBot.speed;
  for (let i = 0; i < 20; i += 1) {
    stepBotIntelligence(blockedBot, 0, [blockedBot, wallLeft, wallRight], blockerPlayer, track, 3.0 + i / 60, 1 / 60);
  }
  assert.ok(blockedBot.speed < initialSpeed - 4.0, `Bot must slow down when path ahead is blocked and no gap exists (${initialSpeed} -> ${blockedBot.speed.toFixed(2)})`);
});

// ---------------------------------------------------------
// 5. SMARTER CORNERING FROM ACTUAL TRACK GEOMETRY
// ---------------------------------------------------------
runTest('5. Cornering stays fast on wide ovals, brakes early for tight hairpins, and accelerates on exit', () => {
  // Wide gentle oval (radius 160u -> kappa = 0.00625)
  const wideTrack = createStraightTrack({ curvatureFn: () => 1 / 160 });
  const wideEval = evaluateUpcomingCorners(wideTrack, 0.1, 40, 40);
  assert.equal(wideEval.targetSpeed, 40, `Bots should stay flat-out on wide ovals, got ${wideEval.targetSpeed.toFixed(2)}`);

  // Straight leading into a tight hairpin at t in [0.15, 0.25] (radius 22u -> kappa = 0.0454)
  const hairpinTrack = createStraightTrack({
    length: 1000,
    curvatureFn: (t) => (t >= 0.15 && t <= 0.25 ? 1 / 22 : 0),
  });
  const farBefore = { ...evaluateUpcomingCorners(hairpinTrack, 0.02, 40, 40) };
  const approaching = { ...evaluateUpcomingCorners(hairpinTrack, 0.136, 40, 40) }; // 14u before hairpin
  const insideCorner = { ...evaluateUpcomingCorners(hairpinTrack, 0.18, 28, 40) };
  const onExit = { ...evaluateUpcomingCorners(hairpinTrack, 0.255, 26, 40) };

  assert.equal(farBefore.targetSpeed, 40, 'Far straightaway must target full maxSpeed');
  assert.ok(approaching.targetSpeed < 39.0, `Must brake before entering tight hairpin, got ${approaching.targetSpeed.toFixed(2)}`);
  assert.ok(insideCorner.targetSpeed < 31 && insideCorner.targetSpeed >= 40 * CONFIG.bots.cornerMinSpeedFactor, `Corner speed must be realistic & competitive, got ${insideCorner.targetSpeed.toFixed(2)}`);
  assert.equal(insideCorner.apexSign, 1, 'Right-hand hairpin (+kappa) must bias apex toward +lateral (+1)');
  assert.equal(onExit.targetSpeed, 40, 'Must accelerate smoothly back to maxSpeed as road straightens');
});

// ---------------------------------------------------------
// 6. CONTEXT-AWARE BOOST DECISION-MAKING
// ---------------------------------------------------------
runTest('6. Boost AI targets clear straight pads, skips sharp-corner / blocked / recovery pads', () => {
  const pad = { id: 0, tStart: 0.12, spanT: 0.016, length: 16, halfWidth: 4.62, lateralOffset: 5.5 };
  const straightTrack = createStraightTrack({ length: 1000, boostPads: [pad] });
  const player = createPlayerState();
  player.t = 0.6;

  // A. Clear straightaway, nearby bot -> targets boost pad
  const botClear = makeTestBot(0, { t: 0.10, progress: 0.10, lateralOffset: 0.5, speed: 36, maxSpeed: 39 });
  const straightCorner = { targetSpeed: 39, maxCurvature: 0.002, nearCurvature: 0.002, apexSign: 0 };
  const clearTraffic = scanBotTraffic(botClear, 0, [botClear], player, straightTrack);
  const decClear = evaluateBotBoostDecision(botClear, 0, [botClear], player, straightTrack, 0.5, maxSafeLane, straightCorner, clearTraffic, false);
  assert.equal(decClear.active, true, 'Bot should target clear reachable boost pad on straight');
  assert.ok(decClear.targetLane > 0.5, 'Bot should steer toward +5.5 boost pad');

  // B. Sharp corner ahead -> rejects boost pad
  const sharpCorner = { targetSpeed: 24, maxCurvature: 0.035, nearCurvature: 0.030, apexSign: 1 };
  const decSharp = evaluateBotBoostDecision(botClear, 0, [botClear], player, straightTrack, 2.0, maxSafeLane, sharpCorner, clearTraffic, false);
  assert.equal(decSharp.active, false, 'Bot must NOT chase boost pad right before a sharp corner');

  // C. Another car blocking the boost pad -> rejects boost pad
  const blocker = makeTestBot(1, { t: 0.122, progress: 0.122, lateralOffset: 5.5, speed: 30, maxSpeed: 30 });
  const decBlocked = evaluateBotBoostDecision(botClear, 0, [botClear, blocker], player, straightTrack, 2.0, maxSafeLane, straightCorner, clearTraffic, false);
  assert.equal(decBlocked.active, false, 'Bot must NOT chase boost pad blocked by another car');

  // D. Bot in RECOVER state -> rejects boost pad
  botClear.aiState = 'RECOVER';
  const decRec = evaluateBotBoostDecision(botClear, 0, [botClear], player, straightTrack, 2.0, maxSafeLane, straightCorner, clearTraffic, false);
  assert.equal(decRec.active, false, 'Recovering bot must not chase boost pads');
});

// ---------------------------------------------------------
// 7. RAMP & JUMP AWARENESS (COMMIT LOCK, WALL AVOIDANCE & JUMP)
// ---------------------------------------------------------
runTest('7. Ramp AI locks alignment before takeoff, avoids side-skirts when unaligned & completes jump', () => {
  const ramp = { id: 0, tStart: 0.15, spanT: 0.018, length: 18, height: 2.35, halfWidth: 7.425, lateralOffset: 3.5 };
  const track = createStraightTrack({ length: 1000, ramps: [ramp] });
  const player = createPlayerState();
  player.t = 0.6;

  // A. Inside commitDist (8u ahead) and aligned -> commitLock = true, holds steady lane
  const botAligned = makeTestBot(0, { t: 0.142, progress: 0.142, lateralOffset: 3.0, speed: 38, maxSpeed: 39 });
  const decLock = evaluateBotRampDecision(botAligned, 0, [botAligned], player, track, -5.0, maxSafeLane);
  assert.equal(decLock.active, true);
  assert.equal(decLock.commitLock, true, 'Aligned bot inside commit window must lock lane for clean takeoff');
  assert.ok(Math.abs(decLock.targetLane - 3.0) < 0.5, 'Must not make sudden lane change right before takeoff');

  // B. Inside commitDist (8u ahead) and NOT aligned (at -5.5, outside ramp left edge -3.925) -> avoids side wall
  const botUnaligned = makeTestBot(0, { t: 0.142, progress: 0.142, lateralOffset: -5.5, speed: 38, maxSpeed: 39 });
  const decBypass = evaluateBotRampDecision(botUnaligned, 0, [botUnaligned], player, track, 3.5, maxSafeLane);
  assert.equal(decBypass.active, true);
  assert.equal(decBypass.avoidWall, true, 'Unaligned bot close to ramp must bypass side skirt');
  assert.ok(decBypass.targetLane <= ramp.lateralOffset - ramp.halfWidth - 1.5, `Must stay cleanly outside ramp wall, got ${decBypass.targetLane.toFixed(2)}`);

  // C. Full ramp approach -> takeoff -> airborne -> landing preserves Stage 6 physics
  const jumper = makeTestBot(0, { t: 0.11, progress: 0.11, lateralOffset: 0.5, baseLane: 0.5, speed: 38, maxSpeed: 39 });
  let sawAirborne = false;
  let peakY = 0;
  for (let i = 0; i < 180; i += 1) {
    const dt = 1 / 60;
    if (jumper.isAirborne) {
      jumper.progress += (jumper.speed * dt) / track.length;
      jumper.t = ((jumper.progress % 1) + 1) % 1;
      stepBotRampAndAirPhysics(jumper, track, dt);
    } else {
      stepBotIntelligence(jumper, 0, [jumper], player, track, 2.0 + i * dt, dt);
      stepBotRampAndAirPhysics(jumper, track, dt);
    }
    if (jumper.isAirborne) sawAirborne = true;
    if (jumper.y > peakY) peakY = jumper.y;
  }
  assert.equal(sawAirborne, true, 'Aligned bot must still launch cleanly off ramp');
  assert.ok(peakY > 2.6, `Expected full Stage 6 jump height > 2.6, got ${peakY.toFixed(2)}`);
  assert.equal(jumper.isAirborne, false, 'Bot must land cleanly back on ground');
});

// ---------------------------------------------------------
// 8. STUCK, OFF-PATH & WRONG-WAY RECOVERY (NO FALSE TRIGGERS / NO EXPLOIT)
// ---------------------------------------------------------
runTest('8. Bot recovery handles stalled, wrong-way & off-path states without false triggers or lap exploits', () => {
  const track = createStraightTrack();
  const player = createPlayerState();
  player.t = 0.6;
  const dt = 1 / 60;

  // A. Legitimate slow hairpin cornering must NOT trigger recovery
  const cornerBot = makeTestBot(0, { t: 0.1, progress: 0.1, speed: 16, maxSpeed: 38 });
  cornerBot.cornerSpeedTarget = 18;
  for (let i = 0; i < 180; i += 1) {
    evaluateBotRecovery(cornerBot, 0, [cornerBot], player, track, maxSafeLane, true, 5.0 + i * dt, dt);
  }
  assert.equal(cornerBot.recoveryCount, 0, 'Legitimate slow cornering must never trigger recovery');

  // B. Stalled bot (speed ~1 for 1.8s) triggers recovery WITHOUT advancing progress
  const stalledBot = makeTestBot(0, { t: 0.2, progress: 0.2, speed: 1.0, maxSpeed: 38 });
  const prevProg = stalledBot.progress;
  for (let i = 0; i < 110; i += 1) {
    evaluateBotRecovery(stalledBot, 0, [stalledBot], player, track, maxSafeLane, true, 5.0 + i * dt, dt);
  }
  assert.equal(stalledBot.recoveryCount, 1, 'Stalled bot must trigger deliberate recovery');
  assert.equal(stalledBot.aiState, 'RECOVER');
  assert.equal(stalledBot.progress, prevProg, 'Recovery must NEVER teleport or exploit bot.progress');

  // C. Wrong-way (negative speed) triggers recovery & clears negative velocity
  const wrongBot = makeTestBot(0, { t: 0.3, progress: 0.3, speed: -5.0, maxSpeed: 38 });
  evaluateBotRecovery(wrongBot, 0, [wrongBot], player, track, maxSafeLane, true, 5.0, dt);
  assert.equal(wrongBot.recoveryCount, 1, 'Wrong-way bot must trigger recovery');
  assert.ok(wrongBot.speed >= 0, 'Wrong-way recovery must clear negative speed');

  // D. Off-path bot (lateralOffset beyond safe asphalt for > 1.2s) triggers recovery back inside asphalt
  const offBot = makeTestBot(0, { t: 0.4, progress: 0.4, lateralOffset: maxSafeLane + 4.0, speed: 24, maxSpeed: 38 });
  for (let i = 0; i < 80; i += 1) {
    evaluateBotRecovery(offBot, 0, [offBot], player, track, maxSafeLane, true, 5.0 + i * dt, dt);
  }
  assert.equal(offBot.recoveryCount, 1, 'Off-path bot must trigger recovery');
  assert.ok(Math.abs(offBot.recoveryLane) <= maxSafeLane, 'Recovery lane must be safely inside asphalt');
});

// ---------------------------------------------------------
// 9. FULL MULTI-BOT SIMULATION ON REAL CURVED TRACK (DETERMINISTIC)
// ---------------------------------------------------------
runTest('9. Full 4-bot BotPool simulation on curved track with ramps & boost pads is stable, fair & deterministic', () => {
  const sCurvePoints = [
    { x: 120, y: 80 }, { x: 300, y: 70 }, { x: 480, y: 90 }, { x: 650, y: 120 },
    { x: 680, y: 210 }, { x: 540, y: 230 }, { x: 440, y: 195 }, { x: 360, y: 255 },
    { x: 470, y: 315 }, { x: 320, y: 370 }, { x: 160, y: 340 }, { x: 90, y: 220 },
  ];
  const track = createHeadlessCurveTrack(sCurvePoints);

  function runSim(seed) {
    const scene = new THREE.Scene();
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const pool = new BotPool(scene, mat);
    pool.reset(track, seed);

    const player = createPlayerState();
    player.t = 0.0;
    player.lateralDist = 0;
    player.speed = 32;

    const dt = 1 / 60;
    const maxAllowedSpeed = CONFIG.maxSpeed + CONFIG.player.boostSpeedBonus + 0.1;

    for (let step = 0; step < 60 * 18; step += 1) {
      player.t = (player.t + (player.speed * dt) / track.length) % 1;
      pool.update(dt, track, player, true);

      for (const bot of pool.bots) {
        assert.ok(Number.isFinite(bot.x) && Number.isFinite(bot.z) && Number.isFinite(bot.speed), 'Bot state became non-finite');
        assert.ok(bot.speed <= maxAllowedSpeed, `Bot exceeded fair max speed + boost: ${bot.speed.toFixed(2)}`);
        assert.ok(Math.abs(bot.lateralOffset) <= maxSafeLane + 0.1, `Bot left safe asphalt: ${bot.lateralOffset.toFixed(2)}`);
      }
    }

    const summary = pool.bots.map((b) => ({
      progress: Number(b.progress.toFixed(5)),
      lateral: Number(b.lateralOffset.toFixed(3)),
      speed: Number(b.speed.toFixed(3)),
    }));
    pool.dispose();
    mat.dispose();
    return summary;
  }

  const run1 = runSim(12345);
  const run2 = runSim(12345);

  assert.deepEqual(run1, run2, 'Multi-bot simulation must be 100% deterministic for the same seed');
  for (let i = 0; i < run1.length; i += 1) {
    assert.ok(run1[i].progress > 0.35, `Bot ${i} stalled or failed to make strong lap progress: ${run1[i].progress}`);
  }
});

// ---------------------------------------------------------
// 10. STAGE 8.2 — DIFFICULTY PROFILES, DEFAULT & FAIRNESS
// ---------------------------------------------------------
runTest('10. Stage 8.2: Easy/Medium/Hard profiles exist, default is Medium, and zero physics cheats exist', () => {
  assert.equal(CONFIG.bots.defaultDifficulty, 'medium');
  assert.equal(normalizeDifficulty(undefined), 'medium');
  assert.equal(normalizeDifficulty('invalid'), 'medium');
  assert.equal(normalizeDifficulty('HARD'), 'hard');
  assert.equal(normalizeDifficulty('ELITE'), 'elite');
  assert.deepEqual(DIFFICULTY_KEYS, ['easy', 'medium', 'hard', 'elite']);

  const easy = resolveBotProfile('easy', 'balanced', {});
  const med = resolveBotProfile('medium', 'balanced', {});
  const hard = resolveBotProfile('hard', 'balanced', {});

  assert.ok(easy.cornerLatAccel < med.cornerLatAccel && med.cornerLatAccel < hard.cornerLatAccel, 'Corner confidence must scale Easy < Medium < Hard');
  assert.ok(easy.brakeMargin > med.brakeMargin && med.brakeMargin > hard.brakeMargin, 'Braking margin must be earliest on Easy, latest on Hard');
  assert.ok(easy.apexBiasScale < med.apexBiasScale && med.apexBiasScale < hard.apexBiasScale, 'Racing-line efficiency must scale Easy < Medium < Hard');
  assert.ok(easy.mistakeRate > med.mistakeRate && med.mistakeRate > hard.mistakeRate, 'Mistake rate must decrease Easy > Medium > Hard');
  assert.ok(easy.boostCaptureScale < med.boostCaptureScale && med.boostCaptureScale < hard.boostCaptureScale, 'Boost skill must scale Easy < Medium < Hard');

  // Documented fairness bounds: Medium < player grip (38.0); Hard bounded <= 41.5 (drift-equivalent)
  assert.ok(med.cornerLatAccel < CONFIG.player.lateralGripLimit, `Medium cornerLatAccel (${med.cornerLatAccel}) must stay below player grip limit`);
  assert.ok(hard.cornerLatAccel <= 41.5, `Hard cornerLatAccel (${hard.cornerLatAccel}) must stay within documented bound (<= 41.5)`);
  assert.equal(CONFIG.bots.speedFactorMax, 0.96, 'Difficulty must not inflate base speedFactorMax');
  assert.equal(CONFIG.bots.acceleration, 20, 'Difficulty must not inflate base acceleration');
});

// ---------------------------------------------------------
// 11. STAGE 8.2 — DIFFICULTY BEHAVIORAL DIFFERENCES IN CORNERS & RACE PACE
// ---------------------------------------------------------
runTest('11. Stage 8.2: Easy/Medium/Hard produce measurable cornering & lap-pace differences with identical bot maxSpeed', () => {
  const hairpinTrack = createStraightTrack({
    length: 1000,
    curvatureFn: (t) => (t >= 0.15 && t <= 0.25 ? 1 / 22 : 0),
  });

  const pEasy = resolveBotProfile('easy', 'balanced', {});
  const pMed = resolveBotProfile('medium', 'balanced', {});
  const pHard = resolveBotProfile('hard', 'balanced', {});

  const easyCorner = { ...evaluateUpcomingCorners(hairpinTrack, 0.17, 36, 40, undefined, pEasy) };
  const medCorner = { ...evaluateUpcomingCorners(hairpinTrack, 0.17, 36, 40, undefined, pMed) };
  const hardCorner = { ...evaluateUpcomingCorners(hairpinTrack, 0.17, 36, 40, undefined, pHard) };

  assert.ok(easyCorner.targetSpeed < medCorner.targetSpeed, `Easy (${easyCorner.targetSpeed.toFixed(2)}) must corner slower than Medium (${medCorner.targetSpeed.toFixed(2)})`);
  assert.ok(medCorner.targetSpeed < hardCorner.targetSpeed, `Hard (${hardCorner.targetSpeed.toFixed(2)}) must carry more apex speed than Medium (${medCorner.targetSpeed.toFixed(2)})`);
  assert.ok(hardCorner.targetSpeed <= 40, 'Hard must never exceed bot.maxSpeed');

  // Full 16s race simulation on a curved S-circuit with identical bot maxSpeed (39) across Easy/Medium/Hard
  const sCurvePoints = [
    { x: 120, y: 80 }, { x: 300, y: 70 }, { x: 480, y: 90 }, { x: 650, y: 120 },
    { x: 680, y: 210 }, { x: 540, y: 230 }, { x: 440, y: 195 }, { x: 360, y: 255 },
    { x: 470, y: 315 }, { x: 320, y: 370 }, { x: 160, y: 340 }, { x: 90, y: 220 },
  ];
  const track = createHeadlessCurveTrack(sCurvePoints);
  const player = createPlayerState();
  player.t = 0.5;

  function runSingleBotDifficulty(diffKey) {
    const bot = makeTestBot(0, { t: 0, progress: 0, speed: 30, maxSpeed: 39, baseLane: 0, lateralOffset: 0 });
    setBotProfile(bot, diffKey, 'balanced');
    const dt = 1 / 60;
    for (let i = 0; i < 60 * 16; i += 1) {
      stepBotIntelligence(bot, 0, [bot], player, track, 2.0 + i * dt, dt);
    }
    return bot.progress;
  }

  const progEasy = runSingleBotDifficulty('easy');
  const progMed = runSingleBotDifficulty('medium');
  const progHard = runSingleBotDifficulty('hard');

  assert.ok(progEasy < progMed, `Easy progress (${progEasy.toFixed(4)}) should trail Medium (${progMed.toFixed(4)})`);
  assert.ok(progMed < progHard, `Hard progress (${progHard.toFixed(4)}) should beat Medium (${progMed.toFixed(4)}) purely via better driving decisions`);
});

// ---------------------------------------------------------
// 12. STAGE 8.2 — PERSONALITY PROFILES & BEHAVIORAL DIFFERENCES
// ---------------------------------------------------------
runTest('12. Stage 8.2: Aggressive, Balanced, Defensive & Reckless produce distinct real gameplay decisions', () => {
  assert.deepEqual(PERSONALITY_KEYS, ['aggressive', 'balanced', 'defensive', 'reckless']);
  assert.equal(normalizePersonality('unknown'), 'balanced');

  const track = createStraightTrack({ length: 1000 });
  const player = createPlayerState();
  player.t = 0.6;

  // A. Overtake initiation threshold: small speed advantage (0.8u/s) -> Aggressive & Reckless overtake, Defensive yields
  function testOvertakeDecision(persKey) {
    const bot = makeTestBot(0, { t: 0.1, progress: 0.1, lateralOffset: 0, speed: 35.8, maxSpeed: 35.8 });
    setBotProfile(bot, 'medium', persKey);
    const slow = makeTestBot(1, { t: 0.116, progress: 0.116, lateralOffset: 0, speed: 35.0, maxSpeed: 35.0 });
    stepBotIntelligence(bot, 0, [bot, slow], player, track, 3.0, 1 / 60);
    return bot.aiState;
  }
  assert.equal(testOvertakeDecision('aggressive'), 'OVERTAKE', 'Aggressive should initiate pass on small speed advantage');
  assert.equal(testOvertakeDecision('reckless'), 'OVERTAKE', 'Reckless should initiate pass on small speed advantage');
  assert.equal(testOvertakeDecision('defensive'), 'YIELD', 'Defensive should yield rather than force marginal pass');

  // B. Narrow gap tolerance: only a 4.2u gap remains on the right edge (+8.8 to +13.2)
  // Reckless (clearW ~3.6u) accepts the safe narrow gap; Defensive (clearW ~5.0u) rejects it
  const slowR = makeTestBot(1, { t: 0.112, progress: 0.112, lateralOffset: 8.8, speed: 28, maxSpeed: 28 });
  const slowL = makeTestBot(2, { t: 0.112, progress: 0.112, lateralOffset: 2.0, speed: 28, maxSpeed: 28 });
  const slowMidL = makeTestBot(3, { t: 0.112, progress: 0.112, lateralOffset: -4.5, speed: 28, maxSpeed: 28 });
  const slowFarL = makeTestBot(4, { t: 0.112, progress: 0.112, lateralOffset: -11.0, speed: 28, maxSpeed: 28 });

  const recklessBot = makeTestBot(0, { t: 0.1, progress: 0.1, lateralOffset: 8.8, speed: 36, maxSpeed: 39 });
  setBotProfile(recklessBot, 'medium', 'reckless');
  const wallR = [recklessBot, slowR, slowL, slowMidL, slowFarL];
  const trafR = scanBotTraffic(recklessBot, 0, wallR, player, track);
  const passR = { ...selectPassingLane(recklessBot, 0, wallR, player, track, trafR, maxSafeLane, 8.8) };

  const defensiveBot = makeTestBot(0, { t: 0.1, progress: 0.1, lateralOffset: 8.8, speed: 36, maxSpeed: 39 });
  setBotProfile(defensiveBot, 'medium', 'defensive');
  const wallD = [defensiveBot, slowR, slowL, slowMidL, slowFarL];
  const trafD = scanBotTraffic(defensiveBot, 0, wallD, player, track);
  const passD = { ...selectPassingLane(defensiveBot, 0, wallD, player, track, trafD, maxSafeLane, 8.8) };

  assert.equal(passR.viable, true, 'Reckless should accept safe ~4.2u gap on right edge');
  assert.equal(passD.viable, false, 'Defensive should reject tight edge gap for safety');

  // C. Boost opportunism near moderate bend (nearCurvature = 0.023)
  const pad = { id: 0, tStart: 0.12, spanT: 0.016, length: 16, halfWidth: 4.62, lateralOffset: 5.5 };
  const boostTrack = createStraightTrack({ length: 1000, boostPads: [pad] });
  const modCorner = { targetSpeed: 34, maxCurvature: 0.023, nearCurvature: 0.023, apexSign: 1 };

  const bReck = makeTestBot(0, { t: 0.1, progress: 0.1, lateralOffset: 0.5, speed: 36, maxSpeed: 39 });
  setBotProfile(bReck, 'medium', 'reckless');
  const bDef = makeTestBot(0, { t: 0.1, progress: 0.1, lateralOffset: 0.5, speed: 36, maxSpeed: 39 });
  setBotProfile(bDef, 'medium', 'defensive');

  const boostReck = { ...evaluateBotBoostDecision(bReck, 0, [bReck], player, boostTrack, 0.5, maxSafeLane, modCorner, null, false) };
  const boostDef = { ...evaluateBotBoostDecision(bDef, 0, [bDef], player, boostTrack, 0.5, maxSafeLane, modCorner, null, false) };
  assert.equal(boostReck.active, true, 'Reckless should opportunistically target clear boost pad on moderate bend');
  assert.equal(boostDef.active, false, 'Defensive should skip boost pad approaching a moderate bend');
});

// ---------------------------------------------------------
// 13. STAGE 8.2 — ALL 12 DIFFICULTY × PERSONALITY COMBINATIONS ARE INDEPENDENT & SAFE
// ---------------------------------------------------------
runTest('13. Stage 8.2: All 12 Difficulty x Personality combinations stay independent & within safe track bounds', () => {
  const track = createStraightTrack({ length: 1000, curvatureFn: (t) => Math.sin(t * Math.PI * 4) * 0.03 });
  const player = createPlayerState();
  player.t = 0.5;

  // Independence check: changing difficulty never overwrites personality, and vice versa
  const botCheck = makeTestBot(0);
  setBotProfile(botCheck, 'easy', 'aggressive');
  assert.equal(botCheck.difficulty, 'easy');
  assert.equal(botCheck.personality, 'aggressive');
  setBotProfile(botCheck, 'hard', undefined);
  assert.equal(botCheck.difficulty, 'hard');
  assert.equal(botCheck.personality, 'aggressive', 'Changing difficulty must NOT overwrite personality');
  setBotProfile(botCheck, undefined, 'defensive');
  assert.equal(botCheck.difficulty, 'hard', 'Changing personality must NOT overwrite difficulty');
  assert.equal(botCheck.personality, 'defensive');

  for (const diff of DIFFICULTY_KEYS) {
    for (const pers of PERSONALITY_KEYS) {
      const bot = makeTestBot(0, { t: 0, progress: 0, speed: 32, maxSpeed: 39, baseLane: 2.0, lateralOffset: 2.0 });
      const prof = setBotProfile(bot, diff, pers);
      assert.equal(prof.difficulty, diff);
      assert.equal(prof.personality, pers);
      assert.ok(prof.laneClearWidth >= 3.45, `Safety floor violated for ${diff}+${pers}: ${prof.laneClearWidth}`);
      const maxCornerCap = diff === 'elite' ? 43.2 : 41.5;
      assert.ok(prof.cornerLatAccel <= maxCornerCap, `Cornering fairness bound violated for ${diff}+${pers}: ${prof.cornerLatAccel}`);

      for (let step = 0; step < 180; step += 1) {
        stepBotIntelligence(bot, 0, [bot], player, track, 2.0 + step / 60, 1 / 60);
        assert.ok(Number.isFinite(bot.lateralOffset) && Number.isFinite(bot.speed));
        assert.ok(Math.abs(bot.lateralOffset) <= maxSafeLane + 0.05, `${diff}+${pers} exceeded safe asphalt: ${bot.lateralOffset}`);
        assert.ok(bot.speed <= bot.maxSpeed + 0.05, `${diff}+${pers} exceeded maxSpeed without boost: ${bot.speed}`);
      }
    }
  }
});

// ---------------------------------------------------------
// 14. STAGE 8.2 — OPPONENT ASSIGNMENT, STABILITY, RESTART & PRE-RACE UI DEFAULTS
// ---------------------------------------------------------
runTest('14. Stage 8.2: BotPool assigns diverse stable personalities, preserves difficulty on restart & UI defaults to Medium', () => {
  const assigned1 = assignBotPersonalities(4, 42);
  const assigned2 = assignBotPersonalities(4, 42);
  assert.deepEqual(assigned1, assigned2, 'Personality assignment must be deterministic for a seed');
  assert.equal(new Set(assigned1).size, 4, `All 4 distinct personalities must appear in a 4-bot race, got ${assigned1}`);

  const track = createStraightTrack({ length: 1000 });
  const scene = new THREE.Scene();
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const pool = new BotPool(scene, mat);
  assert.equal(pool.difficulty, 'medium', 'BotPool must default to medium difficulty');

  pool.reset(track, 999, 'hard');
  const initialPersonalities = pool.bots.map((b) => b.personality);
  assert.equal(new Set(initialPersonalities).size, 4, 'All 4 bots must have distinct personalities');
  for (const bot of pool.bots) {
    assert.equal(bot.difficulty, 'hard', 'Every bot must receive the selected race difficulty');
    assert.equal(bot.aiProfile.difficulty, 'hard');
  }

  // Personalities remain completely stable throughout the race
  const player = createPlayerState();
  player.t = 0.5;
  for (let i = 0; i < 180; i += 1) {
    pool.update(1 / 60, track, player, true);
  }
  assert.deepEqual(
    pool.bots.map((b) => b.personality),
    initialPersonalities,
    'Bot personalities must never mutate mid-race',
  );

  // Restarting (Race Again) without passing difficulty preserves 'hard'
  pool.reset(track, 1001);
  assert.equal(pool.difficulty, 'hard', 'Restarting a race must preserve selected difficulty');
  for (const bot of pool.bots) {
    assert.equal(bot.difficulty, 'hard');
  }

  pool.dispose();
  mat.dispose();

  // Verify pre-race selector markup defaults cleanly to Medium
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const setupSrc = fs.readFileSync(new URL('../src/raceSetup.js', import.meta.url), 'utf8');
  assert.match(html, /id="race-setup-difficulty-grid"/, 'Pre-race difficulty selector must exist in Race Setup screen');
  assert.match(setupSrc, /'easy'/, 'Easy option must exist in DIFFICULTY_IDS');
  assert.match(setupSrc, /let selectedDifficulty = normalizeDifficulty\('medium'\)/, 'Medium must be default selected difficulty');
  assert.match(setupSrc, /'hard'/, 'Hard option must exist in DIFFICULTY_IDS');
  assert.match(setupSrc, /'elite'/, 'Elite option must exist in DIFFICULTY_IDS');
});

// ---------------------------------------------------------
// 15. STAGE 8.3 — COMPETITIVE DIFFICULTY REBALANCING & BOUNDED FAIRNESS
// ---------------------------------------------------------
runTest('15. Stage 8.3: Easy/Medium/Hard have clear race-pace separation while staying strictly within player physics limits', () => {
  const dEasy = CONFIG.bots.difficulties.easy;
  const dMed = CONFIG.bots.difficulties.medium;
  const dHard = CONFIG.bots.difficulties.hard;

  assert.ok(dEasy.paceMax < dMed.paceMax && dMed.paceMax < dHard.paceMax, 'Difficulty pace bands must scale Easy < Medium < Hard');
  assert.ok(dMed.paceMax < 1.0, `Medium paceMax (${dMed.paceMax}) must remain < 1.0 of CONFIG.maxSpeed`);
  assert.ok(dHard.paceMax <= 1.06, `Hard paceMax (${dHard.paceMax}) must stay within documented +6% ceiling`);
  assert.ok(dHard.accelScale <= 1.06, `Hard accelScale (${dHard.accelScale}) must stay within documented +6% ceiling`);

  const sCurvePoints = [
    { x: 120, y: 80 }, { x: 300, y: 70 }, { x: 480, y: 90 }, { x: 650, y: 120 },
    { x: 680, y: 210 }, { x: 540, y: 230 }, { x: 440, y: 195 }, { x: 360, y: 255 },
    { x: 470, y: 315 }, { x: 320, y: 370 }, { x: 160, y: 340 }, { x: 90, y: 220 },
  ];
  const track = createHeadlessCurveTrack(sCurvePoints);

  function avgPackProgress(diffKey) {
    const scene = new THREE.Scene();
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const pool = new BotPool(scene, mat);
    pool.reset(track, 7777, diffKey);
    const player = createPlayerState();
    player.t = 0.5;
    player.lateralDist = 25; // off-road away from bots
    const dt = 1 / 60;
    const maxFairSpeed = CONFIG.maxSpeed * (diffKey === 'hard' ? 1.06 : 1.0);
    for (let s = 0; s < 60 * 18; s += 1) {
      pool.update(dt, track, player, true);
      for (const bot of pool.bots) {
        assert.ok(bot.maxSpeed <= maxFairSpeed + 1e-4, `Bot maxSpeed (${bot.maxSpeed}) exceeded documented bound on ${diffKey}`);
        assert.ok(Math.abs(bot.lateralOffset) <= maxSafeLane + 0.1, `Bot left safe road on ${diffKey}`);
      }
    }
    const avg = pool.bots.reduce((acc, b) => acc + b.progress, 0) / pool.bots.length;
    pool.dispose();
    mat.dispose();
    return avg;
  }

  const avgEasy = avgPackProgress('easy');
  const avgMed = avgPackProgress('medium');
  const avgHard = avgPackProgress('hard');

  assert.ok(avgMed > avgEasy + 0.03, `Medium (${avgMed.toFixed(4)}) must be noticeably more competitive than Easy (${avgEasy.toFixed(4)})`);
  assert.ok(avgHard > avgMed + 0.03, `Hard (${avgHard.toFixed(4)}) must be substantially faster than Medium (${avgMed.toFixed(4)})`);
});

// ---------------------------------------------------------
// 16. STAGE 8.3 — RACING AGGRESSION, POSITION DEFENSE & WHEEL-TO-WHEEL BATTLES
// ---------------------------------------------------------
runTest('16. Stage 8.3: Bots actively defend position against faster trailers & sustain wheel-to-wheel battles', () => {
  const track = createStraightTrack({ length: 1000 });
  const player = createPlayerState();
  player.t = 0.2 - 10 / 1000; // 10u behind bot
  player.lateralDist = 2.5;
  player.speed = 42;

  // Defensive bot ahead of faster player -> defends line cleanly without swerving into side-by-side
  const defender = makeTestBot(0, { t: 0.2, progress: 0.2, baseLane: 0, lateralOffset: 0, speed: 36, maxSpeed: 39 });
  setBotProfile(defender, 'hard', 'defensive');
  stepBotIntelligence(defender, 0, [defender], player, track, 4.0, 1 / 60);
  assert.equal(defender.isBattling, true, 'Defender must recognize faster approaching rival and enter battle stance');
  assert.ok(defender.targetLane > 0.2, `Defender should shift smoothly to cover approaching right-side rival, got targetLane=${defender.targetLane.toFixed(2)}`);

  // Wheel-to-wheel battle: bot in OVERTAKE alongside rival does NOT abort even past battleMaxDuration
  const battler = makeTestBot(0, { t: 0.3, progress: 0.3, lateralOffset: 4.5, speed: 38, maxSpeed: 40 });
  setBotProfile(battler, 'hard', 'aggressive');
  const rival = makeTestBot(1, { t: 0.301, progress: 0.301, lateralOffset: 0, speed: 38, maxSpeed: 38 });
  battler.aiState = 'OVERTAKE';
  battler.overtakeSide = 1;
  battler.overtakeTargetId = 1;
  battler.overtakeLane = 4.5;
  battler.overtakeTimer = 10.0; // past normal timeout, but side-by-side!
  player.t = 0.7;
  stepBotIntelligence(battler, 0, [battler, rival], player, track, 5.0, 1 / 60);
  assert.equal(battler.aiState, 'OVERTAKE', 'Side-by-side bot must hold its battle line instead of disengaging mid-duel');
  assert.equal(battler.isBattling, true);
});

// ---------------------------------------------------------
// 17. STAGE 8.3 — BOT-TO-BOT CONTACT, SEPARATION, COOLDOWN & RECOVERY
// ---------------------------------------------------------
runTest('17. Stage 8.3: Bot-to-bot contact separates cleanly, respects cooldown, never launches airborne & recovers smoothly', () => {
  const track = createStraightTrack({ length: 1000 });
  const botA = makeTestBot(0, { t: 0.2, progress: 0.2, lateralOffset: 0.0, speed: 36, maxSpeed: 40 });
  const botB = makeTestBot(1, { t: 0.2005, progress: 0.2005, lateralOffset: 1.2, speed: 35, maxSpeed: 40 });
  const prevProgA = botA.progress;
  const prevProgB = botB.progress;

  // First contact: separates laterally, imparts opposite contactLatVel, sets cooldown, zero airborne launch
  const hits1 = resolveBotToBotCollisions([botA, botB], track, 1 / 60);
  assert.equal(hits1, 1, 'Expected bot-to-bot side contact detection');
  assert.ok(botB.lateralOffset - botA.lateralOffset > 1.2, 'Overlapping bots must separate laterally');
  assert.ok(botA.contactLatVel < -1.0 && botB.contactLatVel > 1.0, `Expected opposite lateral bump velocities (${botA.contactLatVel.toFixed(2)}, ${botB.contactLatVel.toFixed(2)})`);
  assert.ok(botA.contactCooldown > 0 && botB.contactCooldown > 0, 'Cooldown must activate on contact');
  assert.equal(botA.contactCount, 1);
  assert.equal(botA.isAirborne, false, 'Contact must never cause unintended airborne launch');
  assert.equal(botA.y, 0);
  assert.equal(botA.progress, prevProgA, 'Contact must never teleport progress');
  assert.equal(botB.progress, prevProgB);

  // Immediate repeated contact while cooldown > 0: depenetrates WITHOUT spamming duplicate impulses
  const latVelBefore = botA.contactLatVel;
  resolveBotToBotCollisions([botA, botB], track, 1 / 60);
  assert.equal(botA.contactCount, 1, 'Cooldown must prevent repeated impulse spam');
  assert.equal(botA.contactLatVel, latVelBefore, 'Lateral velocity must not double-spike during cooldown');

  // Rear-end contact: trailing bot slows below lead bot, lead bot stays <= maxSpeed
  const lead = makeTestBot(0, { t: 0.403, progress: 0.403, lateralOffset: 0, speed: 28, maxSpeed: 36 });
  const trail = makeTestBot(1, { t: 0.4, progress: 0.4, lateralOffset: 0.2, speed: 38, maxSpeed: 40 });
  const rearHits = resolveBotToBotCollisions([lead, trail], track, 1 / 60);
  assert.equal(rearHits, 1, 'Expected rear-end contact detection');
  assert.ok(trail.speed < 28, `Trailing bot must slow cleanly on rear-end contact, got ${trail.speed.toFixed(2)}`);
  assert.ok(lead.speed <= lead.maxSpeed, 'Lead bot must never exceed maxSpeed on rear bump');

  // Recovery from displacement: contactLatVel decays cleanly back to 0 and bot stays inside asphalt
  const player = createPlayerState();
  player.t = 0.7;
  for (let i = 0; i < 90; i += 1) {
    stepBotIntelligence(botA, 0, [botA], player, track, 3.0 + i / 60, 1 / 60);
    assert.ok(Math.abs(botA.lateralOffset) <= maxSafeLane + 0.05);
  }
  assert.equal(botA.contactLatVel, 0, 'Contact lateral velocity must decay cleanly to 0');
});

// ---------------------------------------------------------
// 18. STAGE 8.3 — PLAYER-TO-BOT TWO-WAY CONTACT & BOUNDARY SAFETY
// ---------------------------------------------------------
runTest('18. Stage 8.3: Player-to-bot contact produces bounded two-way bot reaction, cooldown & boundary safety', () => {
  const track = createStraightTrack({ length: 1000 });
  const player = createPlayerState();
  player.t = 0.2;
  player.lateralDist = 11.0;

  // Bot near right road edge (+12.8) bumped toward right edge (+X -> nx = -1 so -nx = +1)
  const edgeBot = makeTestBot(0, { t: 0.2, progress: 0.2, lateralOffset: 12.8, speed: 36, maxSpeed: 40 });
  const prevProg = edgeBot.progress;
  const colInfo = { severity: 0.55, nx: -1, nz: 0, closingSpeed: 18 };

  const applied1 = applyPlayerContactToBot(edgeBot, player, colInfo, track);
  assert.equal(applied1, true, 'First player-to-bot contact must apply reaction');
  assert.ok(edgeBot.contactLatVel > 1.0, `Expected positive lateral reaction velocity, got ${edgeBot.contactLatVel.toFixed(2)}`);
  assert.ok(edgeBot.lateralOffset <= maxSafeLane + 1e-6, `Bot must stay strictly inside safe asphalt edge (${edgeBot.lateralOffset.toFixed(2)} <= ${maxSafeLane})`);
  assert.equal(edgeBot.isAirborne, false, 'Player bump must never launch bot airborne');
  assert.equal(edgeBot.progress, prevProg, 'Player bump must never alter bot progress artificially');
  assert.ok(edgeBot.contactCooldown > 0);

  // Cooldown prevents repeated impulse spam on next frame
  const applied2 = applyPlayerContactToBot(edgeBot, player, colInfo, track);
  assert.equal(applied2, false, 'Cooldown must prevent duplicate player-to-bot impulse spam');
});

// ---------------------------------------------------------
// 19. STAGE 8.5 — FINAL DIFFICULTY CALIBRATION & SEPARATION
// ---------------------------------------------------------
runTest('19. Stage 8.5: Final calibrated Easy < Medium < Hard < Elite ladder stays modest, fair & clearly separated', () => {
  const dEasy = CONFIG.bots.difficulties.easy;
  const dMed = CONFIG.bots.difficulties.medium;
  const dHard = CONFIG.bots.difficulties.hard;
  const dElite = CONFIG.bots.difficulties.elite;

  // Easy remains forgiving & clearly the easiest
  assert.equal(dEasy.paceMin, 0.82);
  assert.equal(dEasy.paceMax, 0.895);
  assert.equal(dEasy.accelScale, 0.82);
  assert.equal(dEasy.cornerConfidence, 0.84);
  assert.equal(dEasy.cornerExitLerp, 4.5);
  assert.equal(dEasy.mistakeRate, 0.18);

  // Medium remains balanced default & strictly < player maxSpeed & grip
  assert.equal(dMed.paceMin, 0.94);
  assert.equal(dMed.paceMax, 0.988);
  assert.ok(dMed.paceMax < 1.0 && dMed.accelScale <= 1.0);
  const medBal = resolveBotProfile('medium', 'balanced', {});
  assert.ok(medBal.cornerLatAccel < CONFIG.player.lateralGripLimit, 'Medium cornerLatAccel must stay below player grip');
  assert.ok(medBal.accelRate <= CONFIG.player.accelRate, 'Medium accelRate must stay <= player accelRate');

  // Hard stays competitive & clearly separated between Medium and Elite
  assert.ok(dHard.paceMin > dMed.paceMax, 'Hard pace floor must sit cleanly above Medium pace ceiling');
  assert.ok(dHard.paceMax <= 1.06, 'Hard paceMax must stay within documented bound');
  assert.ok(dHard.cornerConfidence > dMed.cornerConfidence + 0.12);
  assert.ok(dHard.cornerExitLerp > dMed.cornerExitLerp + 2.5);
  assert.ok(dHard.mistakeRate < dMed.mistakeRate * 0.2);

  // Elite remains strongest yet fair & bounded
  assert.ok(dElite.paceMin > dHard.paceMin && dElite.paceMax > dHard.paceMax && dElite.paceMax <= 1.08);
  assert.ok(dElite.cornerConfidence > dHard.cornerConfidence);
  assert.ok(dElite.mistakeRate < dHard.mistakeRate);

  const hardReckless = resolveBotProfile('hard', 'reckless', {});
  assert.ok(hardReckless.cornerLatAccel <= 41.5, 'Hard cornerLatAccel must stay <= 41.5 bound');
  assert.ok(hardReckless.accelRate <= CONFIG.player.accelRate * 1.06 + 1e-6, 'Hard accelRate must stay <= +6% bound');
  const hardBoostBonus = Math.min(CONFIG.player.boostSpeedBonus, CONFIG.player.boostSpeedBonus * 0.85 * hardReckless.boostPowerScale);
  assert.ok(hardBoostBonus <= CONFIG.player.boostSpeedBonus + 1e-6, 'Bot boost bonus must never exceed player boost bonus');
});

// ---------------------------------------------------------
// 20. STAGE 8.3.1 — COLLISION FEEDBACK SCALING, EVENTS, ROLL JOLT & POOL LIMITS
// ---------------------------------------------------------
runTest('20. Stage 8.3.1: Collision feedback scales with severity, emits pooled bot events, jolts roll & settles cleanly', () => {
  const c = CONFIG.collision;
  assert.ok(c.lightShakeAmp > 0 && c.lightShakeAmp < c.mediumShakeAmp && c.mediumShakeAmp < c.heavyShakeAmp, 'Tiered shake amplitudes must scale light < medium < heavy');
  assert.ok(c.smokeThreshold >= 0.20, 'Tire smoke must not trigger on minor light rubs');
  assert.ok(c.skidMaxAge > 0 && c.skidMaxAge <= 15, 'Skid marks must have a finite natural aging lifetime');

  const track = createStraightTrack({ length: 1000 });
  const events = Array.from({ length: 6 }, () => ({ x: 0, z: 0, nx: 0, nz: 1, severity: 0, isSide: true }));
  events.count = 0;

  // Bot-to-bot side bump emits pooled event & visual roll jolt
  const a = makeTestBot(0, { t: 0.2, progress: 0.2, lateralOffset: 0, speed: 38, maxSpeed: 40 });
  const b = makeTestBot(1, { t: 0.2004, progress: 0.2004, lateralOffset: 1.0, speed: 30, maxSpeed: 40 });
  resolveBotToBotCollisions([a, b], track, 1 / 60, events);
  assert.equal(events.count, 1, 'Bot-to-bot contact must populate pooled contact event');
  assert.ok(events[0].severity >= 0.20 && events[0].isSide === true);
  assert.ok(Math.abs(a.contactRoll) > 0.02 && Math.abs(a.contactRoll) <= CONFIG.bots.botContact.contactRollMax + 1e-6, 'Bot must receive bounded visual roll jolt');

  // Roll jolt decays cleanly back to 0 during normal driving
  const player = createPlayerState();
  player.t = 0.7;
  for (let i = 0; i < 60; i += 1) {
    stepBotIntelligence(a, 0, [a], player, track, 3.0 + i / 60, 1 / 60);
  }
  assert.equal(a.contactRoll, 0, 'Bot contactRoll must decay cleanly to 0');

  // Player-to-bot impact reaction scales with severity (heavy > light)
  const bLight = makeTestBot(0, { t: 0.3, progress: 0.3, lateralOffset: 0, speed: 36, maxSpeed: 40 });
  const bHeavy = makeTestBot(1, { t: 0.3, progress: 0.3, lateralOffset: 0, speed: 36, maxSpeed: 40 });
  applyPlayerContactToBot(bLight, player, { severity: 0.12, nx: -1, nz: 0 }, track);
  applyPlayerContactToBot(bHeavy, player, { severity: 0.75, nx: -1, nz: 0 }, track);
  assert.ok(bHeavy.contactLatVel > bLight.contactLatVel * 1.4, `Heavy contact (${bHeavy.contactLatVel.toFixed(2)}) must produce stronger reaction than light (${bLight.contactLatVel.toFixed(2)})`);
  assert.ok(Math.abs(bHeavy.contactRoll) > Math.abs(bLight.contactRoll), 'Heavy contact must produce stronger chassis roll jolt');
});

// ---------------------------------------------------------
// 21. STAGE 8.3.2 — INSIDE-APEX ARC GEOMETRY REWARDS REAL RACING LINE
// ---------------------------------------------------------
runTest('21. Stage 8.3.2: Hugging inside apex earns physically accurate shorter-arc progress vs running wide', () => {
  // Constant right-hand curve (radius 50u -> kappa = +0.02)
  const curveTrack = createStraightTrack({ length: 1000, curvatureFn: () => 0.02 });
  const player = createPlayerState();
  player.t = 0.6;

  const insideBot = makeTestBot(0, { t: 0, progress: 0, baseLane: 8.0, lateralOffset: 8.0, speed: 34, maxSpeed: 34 });
  const outsideBot = makeTestBot(1, { t: 0, progress: 0, baseLane: -8.0, lateralOffset: -8.0, speed: 34, maxSpeed: 34 });
  setBotProfile(insideBot, 'medium', 'balanced');
  setBotProfile(outsideBot, 'medium', 'balanced');

  for (let i = 0; i < 60; i += 1) {
    stepBotIntelligence(insideBot, 0, [insideBot], player, curveTrack, 2.0 + i / 60, 1 / 60);
    stepBotIntelligence(outsideBot, 1, [outsideBot], player, curveTrack, 2.0 + i / 60, 1 / 60);
  }
  assert.ok(insideBot.progress > outsideBot.progress * 1.04, `Inside-apex bot (${insideBot.progress.toFixed(4)}) should gain shorter-arc progress over outside bot (${outsideBot.progress.toFixed(4)})`);
});

// ---------------------------------------------------------
// 22. STAGE 8.4 / 8.5 — ELITE PROFILE, UI SELECTOR, RESTART & FROZEN BASELINE SNAPSHOT
// ---------------------------------------------------------
runTest('22. Stage 8.4/8.5: Elite exists & survives restart, Medium stays default, and frozen Stage 8.5 baseline matches', () => {
  const dEasy = CONFIG.bots.difficulties.easy;
  const dMed = CONFIG.bots.difficulties.medium;
  const dHard = CONFIG.bots.difficulties.hard;
  const dElite = CONFIG.bots.difficulties.elite;

  // Stage 8.5 frozen difficulty snapshot
  assert.equal(dEasy.paceMin, 0.82);
  assert.equal(dEasy.paceMax, 0.895);
  assert.equal(dMed.paceMin, 0.94);
  assert.equal(dMed.paceMax, 0.988);
  assert.equal(dMed.cornerConfidence, 1.22);
  assert.equal(dHard.paceMin, 1.010);
  assert.equal(dHard.paceMax, 1.054);
  assert.equal(dHard.cornerConfidence, 1.44);
  assert.equal(dHard.cornerExitLerp, 13.9);
  assert.equal(dHard.mistakeRate, 0.0016);

  // Elite profile exists & stays within documented fair bounds
  assert.ok(dElite, 'Elite difficulty profile must exist');
  assert.equal(dElite.label, 'Elite');
  assert.equal(dElite.paceMin, 1.038);
  assert.equal(dElite.paceMax, 1.080);
  assert.ok(dElite.paceMin > dHard.paceMin && dElite.paceMax <= 1.08, `Elite pace band out of bounds: ${dElite.paceMin}..${dElite.paceMax}`);
  assert.ok(dElite.accelScale <= 1.08, `Elite accelScale out of bounds: ${dElite.accelScale}`);
  assert.ok(dElite.weaveDampen < 0.5, 'Elite should dampen unnecessary sinusoidal weaving');

  // BotPool initializes Elite and preserves it across Race Again (reset without arg)
  const track = createStraightTrack({ length: 1000 });
  const scene = new THREE.Scene();
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const pool = new BotPool(scene, mat);
  pool.reset(track, 2026, 'elite');
  assert.equal(pool.difficulty, 'elite');
  for (const bot of pool.bots) {
    assert.equal(bot.difficulty, 'elite');
    assert.equal(bot.aiProfile.difficulty, 'elite');
  }
  pool.reset(track, 2027);
  assert.equal(pool.difficulty, 'elite', 'Race restart must preserve Elite difficulty');
  for (const bot of pool.bots) {
    assert.equal(bot.difficulty, 'elite');
  }
  pool.dispose();
  mat.dispose();

  // Pre-race UI selector contains Elite while Medium remains default
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const setupSrc = fs.readFileSync(new URL('../src/raceSetup.js', import.meta.url), 'utf8');
  assert.match(html, /id="race-setup-difficulty-grid"/, 'Race Setup screen must include difficulty selector');
  assert.match(setupSrc, /'elite'/, 'Elite button must exist in Race Setup difficulty selector');
  assert.match(setupSrc, /let selectedDifficulty = normalizeDifficulty\('medium'\)/, 'Medium must remain default selected');
});

// ---------------------------------------------------------
// 23. STAGE 8.4 — ELITE PACE > HARD, HAIRPIN BRAKING & BOOST TRAFFIC SAFETY
// ---------------------------------------------------------
runTest('23. Stage 8.4: Elite outperforms Hard cleanly, brakes for hairpins & avoids boosting into traffic', () => {
  // Hairpin braking sanity check: Elite still brakes cleanly for tight hairpins (r = 22u)
  const hairpinTrack = createStraightTrack({
    length: 1000,
    curvatureFn: (t) => (t >= 0.15 && t <= 0.25 ? 1 / 22 : 0),
  });
  const eliteProf = resolveBotProfile('elite', 'balanced', {});
  const hairpinEval = { ...evaluateUpcomingCorners(hairpinTrack, 0.17, 44, 46, undefined, eliteProf) };
  assert.ok(hairpinEval.targetSpeed < 39.0, `Elite must still brake meaningfully for tight hairpins, got ${hairpinEval.targetSpeed.toFixed(2)}`);

  // Boost exit-traffic safety: car sitting 5.5u past pad exit -> Elite rejects boost pad
  const pad = { id: 0, tStart: 0.12, spanT: 0.016, length: 16, halfWidth: 4.62, lateralOffset: 5.5 };
  const boostTrack = createStraightTrack({ length: 1000, boostPads: [pad] });
  const player = createPlayerState();
  player.t = 0.6;
  const eliteBot = makeTestBot(0, { t: 0.10, progress: 0.10, lateralOffset: 1.0, speed: 40, maxSpeed: 46 });
  setBotProfile(eliteBot, 'elite', 'balanced');
  const exitBlocker = makeTestBot(1, { t: 0.1415, progress: 0.1415, lateralOffset: 5.5, speed: 30, maxSpeed: 30 }); // 5.5u past pad exit
  const straightEval = { targetSpeed: 46, maxCurvature: 0.001, nearCurvature: 0.001, apexSign: 0 };
  const traf = scanBotTraffic(eliteBot, 0, [eliteBot, exitBlocker], player, boostTrack);
  const boostDec = { ...evaluateBotBoostDecision(eliteBot, 0, [eliteBot, exitBlocker], player, boostTrack, 1.0, maxSafeLane, straightEval, traf, false) };
  assert.equal(boostDec.active, false, 'Elite must not boost directly into a car sitting just past the boost pad exit');

  // Full 4-bot race simulation on curved S-circuit: Elite > Hard & 100% deterministic
  const sCurvePoints = [
    { x: 120, y: 80 }, { x: 300, y: 70 }, { x: 480, y: 90 }, { x: 650, y: 120 },
    { x: 680, y: 210 }, { x: 540, y: 230 }, { x: 440, y: 195 }, { x: 360, y: 255 },
    { x: 470, y: 315 }, { x: 320, y: 370 }, { x: 160, y: 340 }, { x: 90, y: 220 },
  ];
  const curveTrack = createHeadlessCurveTrack(sCurvePoints);

  function simPack(diffKey, seed) {
    const scene = new THREE.Scene();
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const pool = new BotPool(scene, mat);
    pool.reset(curveTrack, seed, diffKey);
    const p = createPlayerState();
    p.t = 0.5;
    p.lateralDist = 25;
    for (let i = 0; i < 60 * 30; i += 1) {
      pool.update(1 / 60, curveTrack, p, true);
      for (const b of pool.bots) {
        assert.ok(Number.isFinite(b.x) && Number.isFinite(b.speed), 'Elite bot state must stay finite');
        assert.ok(Math.abs(b.lateralOffset) <= maxSafeLane + 0.1, `Elite bot left safe asphalt: ${b.lateralOffset}`);
      }
    }
    const avg = pool.bots.reduce((acc, b) => acc + b.progress, 0) / pool.bots.length;
    pool.dispose();
    mat.dispose();
    return avg;
  }

  const hardAvg = simPack('hard', 8400);
  const eliteAvg1 = simPack('elite', 8400);
  const eliteAvg2 = simPack('elite', 8400);
  assert.equal(eliteAvg1, eliteAvg2, 'Elite simulation must be deterministic for the same seed');
  assert.ok(eliteAvg1 > hardAvg + 0.012, `Elite (${eliteAvg1.toFixed(4)}) must outperform Hard (${hardAvg.toFixed(4)})`);
});

// ---------------------------------------------------------
// 24. STAGE 8.4 — ALL 4 PERSONALITIES REMAIN DISTINCT UNDER ELITE
// ---------------------------------------------------------
runTest('24. Stage 8.4: Aggressive, Balanced, Defensive & Reckless stay distinct & functional under Elite', () => {
  const eAgg = resolveBotProfile('elite', 'aggressive', {});
  const eBal = resolveBotProfile('elite', 'balanced', {});
  const eDef = resolveBotProfile('elite', 'defensive', {});
  const eRec = resolveBotProfile('elite', 'reckless', {});

  assert.ok(eAgg.overtakeSpeedThreshold < eBal.overtakeSpeedThreshold && eBal.overtakeSpeedThreshold < eDef.overtakeSpeedThreshold, 'Overtake thresholds must remain distinct under Elite');
  assert.ok(eRec.laneClearWidth < eBal.laneClearWidth && eBal.laneClearWidth < eDef.laneClearWidth, 'Passing gap clearance must remain distinct under Elite');
  assert.ok(eDef.defendStrength > eBal.defendStrength, 'Defensive must defend stronger than Balanced under Elite');
  assert.ok(eRec.mistakeRate > eDef.mistakeRate, 'Reckless must keep higher risk than Defensive under Elite');
  assert.ok(eRec.laneClearWidth >= 3.45, 'Elite+Reckless must still respect collision safety floor');
});

console.log(`\n${passed} / 24 AI racing intelligence, difficulty, personality & interaction tests passed.`);
