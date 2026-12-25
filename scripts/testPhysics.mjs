import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { CONFIG } from '../src/config.js';
import {
  CameraRig,
  createCameraDynamicState,
  resetCameraDynamicState,
  stepCameraDynamicMotion,
  chaseOffsetZForViewport,
  chaseFovForViewport,
  isMobileLandscapeViewport,
} from '../src/cameraRig.js';
import {
  applyKeyDown,
  applyKeyUp,
  clearKeyboardState,
  createKeyboardState,
  resolveDriveInput,
} from '../src/inputState.js';
import {
  createPlayerState,
  computeLandingShake,
  computeOffRoadBoundaryLimit,
  computeOffRoadFactor,
  computeSpeedometerRatio,
  classifyImpactTier,
  classifySurface,
  computeYawRate,
  evaluateWrongWay,
  recoverPlayerToTrack,
  resetAirborneState,
  resetBoostState,
  resetBotAirborneState,
  resetBotBoostState,
  resetRecoveryState,
  resolveCircleCollision,
  resolveDriveAudioInputs,
  stepBotBoostPhysics,
  stepBotRampAndAirPhysics,
  stepPlayerPhysics,
} from '../src/playerPhysics.js';
import { evaluateRampHeight, evaluateRampSlope } from '../src/trackBuilder.js';
import { computeBotBoostTargetLane, computeBotRampTargetLane } from '../src/bots.js';

/**
 * Pure-JS closed circular oval track fixture (zero Three.js / DOM dependencies)
 * matching `trackBuilder.projectPointNear(x, z, hintT, out)` semantics.
 */
function createCircularTrack(radius = 160) {
  const length = 2 * Math.PI * radius;
  const wrapT = (t) => ((t % 1) + 1) % 1;

  return {
    length,
    getStart() {
      // At t = 0: point (radius, 0), moving along -Z (yaw = 0)
      return { x: radius, z: 0, yaw: 0 };
    },
    projectPointNear(x, z, _hintT, out) {
      // Counter-clockwise angle from +X toward -Z so t increases in -Z direction at (radius, 0)
      const angle = Math.atan2(-z, x);
      const t = wrapT(angle / (2 * Math.PI));
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const r = Math.hypot(x, z);

      // Forward tangent along increasing angle: (-sinA, -cosA)
      const tanX = -sinA;
      const tanZ = -cosA;
      // Lateral vector (-tanZ, tanX) = (cosA, -sinA), pointing radially outward
      const latDist = r - radius;

      out.t = t;
      out.lateralDist = latDist;
      out.tanX = tanX;
      out.tanZ = tanZ;
      return out;
    },
  };
}

let passed = 0;
let total = 0;
function runTest(name, fn) {
  total += 1;
  try {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}\n        ${err.message}`);
    process.exitCode = 1;
  }
}

const proj = { t: 0, lateralDist: 0, tanX: 0, tanZ: -1 };

console.log('Running Track Racer Stage 1 Physics Test Suite...\n');

// ---------------------------------------------------------
// 1. ACCELERATION
// ---------------------------------------------------------
runTest('Acceleration: smooth launch from rest, never exceeds maxSpeed, reaches top speed', () => {
  const s = createPlayerState();
  const dt = 1 / 60;
  let prevSpeed = -1;
  let t50 = null;

  for (let i = 1; i <= 60 * 5; i += 1) {
    stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, null, proj, false);
    assert.ok(s.speed >= prevSpeed - 1e-9, `Speed should be monotonically non-decreasing (${s.speed} < ${prevSpeed})`);
    assert.ok(s.speed <= CONFIG.maxSpeed + 1e-6, `Speed exceeded maxSpeed: ${s.speed}`);
    if (t50 === null && s.speed >= CONFIG.maxSpeed * 0.5) t50 = i * dt;
    prevSpeed = s.speed;
  }

  assert.ok(t50 !== null && t50 > 0.5 && t50 < 2.2, `Unexpected 0-50% time: ${t50}s`);
  assert.ok(s.speed >= CONFIG.maxSpeed * 0.98, `Did not reach >=98% maxSpeed in 5s: ${s.speed}`);
});

// ---------------------------------------------------------
// 2. PROGRESSIVE BRAKING
// ---------------------------------------------------------
runTest('Progressive braking: decelerates smoothly, firms up while held, stops without zero jitter', () => {
  const s = createPlayerState();
  s.speed = CONFIG.maxSpeed;
  s.vz = -CONFIG.maxSpeed; // yaw = 0 -> forward is -Z
  const dt = 1 / 60;

  // Measure early decel vs sustained decel
  const v0 = s.speed;
  stepPlayerPhysics(s, { accel: false, brake: true, steer: 0 }, dt, null, proj, false);
  const earlyDecel = (v0 - s.speed) / dt;

  // Hold brake for 0.45 s more (still positive forward speed)
  let prevV = s.speed;
  for (let i = 0; i < 25; i += 1) {
    prevV = s.speed;
    stepPlayerPhysics(s, { accel: false, brake: true, steer: 0 }, dt, null, proj, false);
  }
  const lateDecel = (prevV - s.speed) / dt;
  assert.ok(lateDecel > earlyDecel * 1.15, `Expected progressive brake buildup (early=${earlyDecel.toFixed(1)}, late=${lateDecel.toFixed(1)})`);

  // Continue braking until speed hits 0 (isBrakingToStop=true simulates clean stop without reverse)
  const sStop = createPlayerState();
  sStop.speed = CONFIG.maxSpeed;
  sStop.vz = -CONFIG.maxSpeed;
  let stopFrames = 0;
  for (let i = 0; i < 60 * 3; i += 1) {
    stepPlayerPhysics(sStop, { accel: false, brake: false, steer: 0 }, dt, null, proj, true);
    assert.ok(sStop.speed >= 0, `Speed oscillated negative while stopping: ${sStop.speed}`);
    if (sStop.speed === 0 && stopFrames === 0) stopFrames = i + 1;
  }
  assert.ok(stopFrames > 20 && stopFrames < 120, `Stop time should be smooth (0.33-2s), got ${(stopFrames / 60).toFixed(2)}s`);
});

// ---------------------------------------------------------
// 3. NONLINEAR AERODYNAMIC COASTING DRAG
// ---------------------------------------------------------
runTest('Coasting drag: stronger at high speed (|v|^1.5), settles cleanly to 0 without oscillation', () => {
  const dt = 1 / 60;
  const sHigh = createPlayerState();
  sHigh.speed = 40;
  sHigh.vz = -40;
  stepPlayerPhysics(sHigh, { accel: false, brake: false, steer: 0 }, dt, null, proj, false);
  const highDecel = (40 - sHigh.speed) / dt;

  const sLow = createPlayerState();
  sLow.speed = 8;
  sLow.vz = -8;
  stepPlayerPhysics(sLow, { accel: false, brake: false, steer: 0 }, dt, null, proj, false);
  const lowDecel = (8 - sLow.speed) / dt;

  assert.ok(highDecel > lowDecel * 1.8, `Aero drag should decel much faster at high speed (high=${highDecel.toFixed(2)}, low=${lowDecel.toFixed(2)})`);

  // Coast from v=20 all the way to a complete stop
  const sCoast = createPlayerState();
  sCoast.speed = 20;
  sCoast.vz = -20;
  for (let i = 0; i < 60 * 6; i += 1) {
    stepPlayerPhysics(sCoast, { accel: false, brake: false, steer: 0 }, dt, null, proj, false);
    assert.ok(sCoast.speed >= 0, `Coasting should never oscillate negative: ${sCoast.speed}`);
  }
  assert.equal(sCoast.speed, 0, `Car should eventually settle to exact 0, got ${sCoast.speed}`);
});

// ---------------------------------------------------------
// 4. STEERING YAW INERTIA & ASYMMETRIC CENTERING
// ---------------------------------------------------------
runTest('Steering: smooth yaw inertia buildup, faster asymmetric release centering, usable low speed', () => {
  const dt = 1 / 60;

  // Standstill: 0 yaw rate
  const sIdle = createPlayerState();
  stepPlayerPhysics(sIdle, { accel: false, brake: false, steer: 1 }, dt, null, proj, false);
  assert.equal(sIdle.yawRate, 0, 'Standstill must not spin in place');

  // Low speed (v = 8): usable turning
  const lowYaw = computeYawRate(8, 0);
  const peakYaw = computeYawRate(CONFIG.player.yawRatePeakSpeed, 0);
  const highYaw = computeYawRate(CONFIG.maxSpeed, 0);
  assert.ok(lowYaw > 0.8 && lowYaw < peakYaw, `Low-speed yaw rate should be usable (${lowYaw})`);
  assert.ok(highYaw < peakYaw, `High-speed yaw rate should ease down (${highYaw} < ${peakYaw})`);

  // Smooth buildup (not instantaneous on frame 1) + asymmetric release centering
  const s = createPlayerState();
  s.speed = 22;
  s.vz = -22;

  // Build up steer right for 0.4 s
  stepPlayerPhysics(s, { accel: true, brake: false, steer: 1 }, dt, null, proj, false);
  const frame1YawRate = Math.abs(s.yawRate);
  for (let i = 0; i < 24; i += 1) {
    stepPlayerPhysics(s, { accel: true, brake: false, steer: 1 }, dt, null, proj, false);
  }
  const steadyYawRate = Math.abs(s.yawRate);
  assert.ok(frame1YawRate < steadyYawRate * 0.25, `Yaw buildup must be smooth, not instant (f1=${frame1YawRate.toFixed(3)}, steady=${steadyYawRate.toFixed(3)})`);

  // Release steering: must not snap to 0 on frame 1, and must settle cleanly within 0.35 s
  stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, null, proj, false);
  const releaseFrame1 = Math.abs(s.yawRate);
  assert.ok(releaseFrame1 > steadyYawRate * 0.35, `Release must not snap yawRate instantly to 0 (rel1=${releaseFrame1.toFixed(3)})`);

  for (let i = 0; i < 22; i += 1) {
    stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, null, proj, false);
  }
  assert.ok(Math.abs(s.yawRate) < 0.08, `Yaw rate should settle cleanly within ~0.35s, got ${s.yawRate}`);

  // Verify asymmetric rates in config
  assert.ok(CONFIG.player.steerReturnRate > CONFIG.player.steerTurnRate, 'steerReturnRate should exceed steerTurnRate');
  assert.ok(CONFIG.player.yawSettleRate > CONFIG.player.yawAccelRate, 'yawSettleRate should exceed yawAccelRate');
});

// ---------------------------------------------------------
// 5. REVERSE & DIRECTION TRANSITIONS
// ---------------------------------------------------------
runTest('Reverse: forward->reverse & reverse->forward transitions are smooth with no oscillation and cap enforced', () => {
  const dt = 1 / 60;
  const s = createPlayerState();
  s.speed = 18;
  s.vz = -18;

  // Hold brake: must smoothly cross 0 (no jump straight from >+1 to negative) and reach reverse cap
  let sawZeroOrNear = false;
  let prevV = s.speed;
  for (let i = 0; i < 60 * 3; i += 1) {
    stepPlayerPhysics(s, { accel: false, brake: true, steer: 0 }, dt, null, proj, false);
    if (prevV > 0.5) {
      assert.ok(s.speed >= 0, `Jumped straight from ${prevV} to negative ${s.speed} in one frame`);
    }
    if (Math.abs(s.speed) <= 0.2) sawZeroOrNear = true;
    assert.ok(s.speed >= -CONFIG.player.maxReverseSpeed - 1e-6, `Exceeded maxReverseSpeed: ${s.speed}`);
    prevV = s.speed;
  }
  assert.ok(sawZeroOrNear, 'Should pass smoothly through zero before reversing');
  assert.ok(s.speed <= -CONFIG.player.maxReverseSpeed * 0.95, `Should reach reverse cap, got ${s.speed}`);
  assert.equal(s.isReversing, true);

  // Reverse -> Forward: press gas from full reverse; must transition to positive within 0.4 s with monotonic increase
  let prevRev = s.speed;
  for (let i = 0; i < 24; i += 1) {
    stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, null, proj, false);
    assert.ok(s.speed >= prevRev - 1e-9, `Reverse-to-forward speed oscillated: ${s.speed} < ${prevRev}`);
    prevRev = s.speed;
  }
  assert.ok(s.speed > 2.0 && !s.isReversing, `Expected clean forward recovery within 0.4s, got ${s.speed}`);
});

// ---------------------------------------------------------
// 6. FRAME-RATE INDEPENDENCE (30, 60, 144 FPS)
// ---------------------------------------------------------
runTest('Frame-rate independence: 5 s mixed maneuver matches within 2% at 30, 60, and 144 FPS', () => {
  function runManeuver(fps) {
    const dt = 1 / fps;
    const s = createPlayerState();
    const totalSteps = Math.round(5.0 * fps);
    let dist = 0;
    for (let i = 0; i < totalSteps; i += 1) {
      const t = i * dt;
      const input = {
        accel: t < 3.4,
        brake: t >= 3.4 && t < 4.1,
        steer: t >= 1.0 && t < 2.4 ? 1 : t >= 2.4 && t < 3.0 ? -0.6 : 0,
      };
      const px = s.x;
      const pz = s.z;
      stepPlayerPhysics(s, input, dt, null, proj, false);
      dist += Math.hypot(s.x - px, s.z - pz);
    }
    return { dist, yaw: s.yaw, speed: s.speed };
  }

  const r30 = runManeuver(30);
  const r60 = runManeuver(60);
  const r144 = runManeuver(144);

  const distSpreadPct = ((Math.max(r30.dist, r60.dist, r144.dist) - Math.min(r30.dist, r60.dist, r144.dist)) / r60.dist) * 100;
  const yawSpread = Math.max(r30.yaw, r60.yaw, r144.yaw) - Math.min(r30.yaw, r60.yaw, r144.yaw);

  assert.ok(distSpreadPct < 2.0, `Distance spread ${distSpreadPct.toFixed(3)}% exceeded 2% (30=${r30.dist.toFixed(2)}, 60=${r60.dist.toFixed(2)}, 144=${r144.dist.toFixed(2)})`);
  assert.ok(yawSpread < 0.08, `Yaw spread ${yawSpread.toFixed(4)} rad too large across FPS`);
});

// ---------------------------------------------------------
// 7. OFF-ROAD PRESERVATION & NO-STEER BEND DEPARTURE
// ---------------------------------------------------------
runTest('Off-road preservation: car leaves curved road freely with no steer, caps smoothly at 0.45x on grass', () => {
  const track = createCircularTrack(160);
  const start = track.getStart();
  const s = createPlayerState();
  s.x = start.x;
  s.z = start.z;
  s.yaw = start.yaw;

  const dt = 1 / 60;
  for (let i = 0; i < 60 * 5; i += 1) {
    stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, track, proj, false);
  }

  assert.equal(s.yaw, 0, `Heading must stay constant with steer=0, got ${s.yaw}`);
  assert.ok(Math.abs(s.lateralDist) > CONFIG.roadHalfWidth + CONFIG.curbWidth + 10, `Car should leave road freely, lateralDist=${s.lateralDist}`);
  assert.equal(s.offRoadFactor, 1);
  const expectedGrassCap = CONFIG.maxSpeed * CONFIG.player.offRoadSpeedFactor;
  assert.ok(Math.abs(s.speed - expectedGrassCap) < 0.6, `Expected grass speed ~${expectedGrassCap}, got ${s.speed.toFixed(2)}`);

  // Verify smooth curb ramp
  assert.equal(computeOffRoadFactor(CONFIG.roadHalfWidth), 0);
  assert.ok(computeOffRoadFactor(CONFIG.roadHalfWidth + CONFIG.curbWidth * 0.5) > 0.4);
  assert.equal(computeOffRoadFactor(CONFIG.roadHalfWidth + CONFIG.curbWidth), 1);
});

// ---------------------------------------------------------
// 8. ANTI-EXPLOIT LAP PROGRESSION PRESERVATION
// ---------------------------------------------------------
runTest('Lap exploit protection: reversing across t=0 cannot farm laps and huge t-jumps are rejected', () => {
  const track = createCircularTrack(160);
  const start = track.getStart();
  const s = createPlayerState();
  s.x = start.x;
  s.z = start.z - 10; // slightly ahead of t=0
  s.yaw = start.yaw;
  track.projectPointNear(s.x, s.z, 0, proj);
  s.t = proj.t;
  s.progress = proj.t;

  const dt = 1 / 60;
  // Reverse back across t = 0
  for (let i = 0; i < 60 * 3; i += 1) {
    stepPlayerPhysics(s, { accel: false, brake: true, steer: 0 }, dt, track, proj, false);
  }
  assert.ok(s.progress < 0, `Progress should go negative after reversing across t=0, got ${s.progress}`);

  // Drive forward back across t = 0
  for (let i = 0; i < 60 * 2.5; i += 1) {
    stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, track, proj, false);
  }
  const lap = Math.max(1, Math.floor(s.progress) + 1);
  assert.equal(lap, 1, `Reversing and re-crossing t=0 must not increment lap (progress=${s.progress})`);

  // Teleport car to opposite side of track in one frame: deltaT (~0.5) must be rejected
  const prevProgress = s.progress;
  s.x = -160;
  s.z = 0;
  stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, track, proj, false);
  assert.equal(s.progress, prevProgress, 'Implausible single-frame t jump must be rejected');
});

// ---------------------------------------------------------
// 9. STAGE 2 — STABLE NORMAL CORNERING BELOW GRIP LIMIT
// ---------------------------------------------------------
runTest('Stage 2: normal cornering below grip limit stays planted (slideFactor = 0)', () => {
  const dt = 1 / 60;
  const s = createPlayerState();
  s.speed = 18;
  s.vz = -18;

  // Gentle 45% turn at moderate speed -> lateralDemand (~18 * 0.9 = 16.2) well below grip limit (38)
  for (let i = 0; i < 60; i += 1) {
    stepPlayerPhysics(s, { accel: false, brake: false, steer: 0.45 }, dt, null, proj, false);
    assert.equal(s.slideFactor, 0, `Normal turn should stay below grip limit, got slideFactor=${s.slideFactor}`);
  }
  assert.ok(Math.abs(s.lateralSpeed) < 2.2, `Expected tight lateral tracking below grip limit, got vLat=${s.lateralSpeed.toFixed(2)}`);
});

// ---------------------------------------------------------
// 10. STAGE 2 — PROGRESSIVE LATERAL SLIP & NO VELOCITY SPIKES
// ---------------------------------------------------------
runTest('Stage 2: exceeding grip limit develops progressive lateral slip with no sudden spikes & clamped visual slip', () => {
  const dt = 1 / 60;
  const s = createPlayerState();
  s.speed = CONFIG.maxSpeed;
  s.vz = -CONFIG.maxSpeed;

  let prevLat = 0;
  let maxLatStep = 0;
  let maxSlide = 0;
  let maxVisSlip = 0;

  // Aggressive full-lock high-speed cornering for 1.2 s
  for (let i = 0; i < 72; i += 1) {
    stepPlayerPhysics(s, { accel: true, brake: false, steer: 1 }, dt, null, proj, false);
    const stepDelta = Math.abs(s.lateralSpeed - prevLat);
    if (stepDelta > maxLatStep) maxLatStep = stepDelta;
    if (s.slideFactor > maxSlide) maxSlide = s.slideFactor;
    if (Math.abs(s.visualSlipYaw) > maxVisSlip) maxVisSlip = Math.abs(s.visualSlipYaw);
    prevLat = s.lateralSpeed;
  }

  assert.ok(maxSlide > 0.4, `Expected meaningful slide buildup above grip limit, got ${maxSlide.toFixed(3)}`);
  assert.ok(Math.abs(s.lateralSpeed) > 2.5, `Expected noticeable controlled lateral slip, got ${s.lateralSpeed.toFixed(2)}`);
  assert.ok(maxLatStep < 2.0, `Lateral velocity spiked abruptly in one frame: delta=${maxLatStep.toFixed(2)}`);
  assert.ok(maxVisSlip > 0.01 && maxVisSlip <= CONFIG.player.visualSlipMax + 1e-6, `Visual slip should be subtle & clamped, got ${maxVisSlip.toFixed(4)}`);
});

// ---------------------------------------------------------
// 11. STAGE 2 — COUNTERSTEERING RECOVERY
// ---------------------------------------------------------
runTest('Stage 2: countersteering recovers lateral slide faster than neutral release without snapping', () => {
  const dt = 1 / 60;

  function buildSlide() {
    const s = createPlayerState();
    s.speed = CONFIG.maxSpeed;
    s.vz = -CONFIG.maxSpeed;
    for (let i = 0; i < 60; i += 1) {
      stepPlayerPhysics(s, { accel: true, brake: false, steer: 1 }, dt, null, proj, false);
    }
    return s;
  }

  const sNeutral = buildSlide();
  const sCounter = buildSlide();
  const initialLat = Math.abs(sCounter.lateralSpeed);
  assert.ok(initialLat > 2.0, `Expected active slide before recovery test, got ${initialLat}`);

  // Frame 1 of countersteer must not instantly snap lateral speed to 0
  stepPlayerPhysics(sCounter, { accel: true, brake: false, steer: -0.8 }, dt, null, proj, false);
  assert.ok(Math.abs(sCounter.lateralSpeed) > initialLat * 0.4, 'Countersteer must not snap lateral velocity instantly');
  stepPlayerPhysics(sNeutral, { accel: true, brake: false, steer: 0 }, dt, null, proj, false);

  // Over 0.25 s, countersteering should reduce lateral slide more strongly than neutral release
  for (let i = 0; i < 14; i += 1) {
    stepPlayerPhysics(sCounter, { accel: true, brake: false, steer: -0.8 }, dt, null, proj, false);
    stepPlayerPhysics(sNeutral, { accel: true, brake: false, steer: 0 }, dt, null, proj, false);
  }

  assert.ok(
    Math.abs(sCounter.lateralSpeed) < Math.abs(sNeutral.lateralSpeed) * 0.85,
    `Countersteer should reduce slide faster (counter=${Math.abs(sCounter.lateralSpeed).toFixed(2)}, neutral=${Math.abs(sNeutral.lateralSpeed).toFixed(2)})`,
  );
});

// ---------------------------------------------------------
// 12. STAGE 2 — GRADUAL GRIP RECOVERY & NO UNCONTROLLABLE SPIN
// ---------------------------------------------------------
runTest('Stage 2: gradual grip recovery on release/lift-off and zero uncontrollable spin under sustained full steer', () => {
  const dt = 1 / 60;
  const s = createPlayerState();
  s.speed = CONFIG.maxSpeed;
  s.vz = -CONFIG.maxSpeed;

  // Sustained full-lock high-speed turn for 3 seconds: must stay bounded, never spin out
  for (let i = 0; i < 180; i += 1) {
    stepPlayerPhysics(s, { accel: true, brake: false, steer: 1 }, dt, null, proj, false);
    const maxAllowedLat = Math.max(0.5, Math.abs(s.speed) * CONFIG.player.maxSlipRatio) + 1e-4;
    assert.ok(Math.abs(s.lateralSpeed) <= maxAllowedLat, `Lateral slip exceeded safe clamp: ${s.lateralSpeed}`);
    assert.ok(Math.abs(s.yawRate) <= CONFIG.player.yawRateMax + 1e-4, `Yaw rate ran away: ${s.yawRate}`);
  }

  const peakSlide = s.slideFactor;
  assert.ok(peakSlide > 0.45, `Expected sustained slide, got ${peakSlide}`);

  // Release steer & lift throttle -> grip recovers gradually (not instant on frame 1, clean within 1.0 s)
  stepPlayerPhysics(s, { accel: false, brake: false, steer: 0 }, dt, null, proj, false);
  assert.ok(s.slideFactor > peakSlide * 0.5, 'Grip recovery should be gradual, not instant');

  for (let i = 0; i < 60; i += 1) {
    stepPlayerPhysics(s, { accel: false, brake: false, steer: 0 }, dt, null, proj, false);
  }
  assert.ok(s.slideFactor < 0.08, `Expected grip to recover cleanly within 1s, got slideFactor=${s.slideFactor}`);
  assert.ok(Math.abs(s.lateralSpeed) < 0.25, `Expected lateral slip to settle, got vLat=${s.lateralSpeed}`);
});

// ---------------------------------------------------------
// 13. STAGE 2 — HIGH-SPEED SLIDE FRAME-RATE INDEPENDENCE (30 / 60 / 144 FPS)
// ---------------------------------------------------------
runTest('Stage 2: high-speed slide + countersteer maneuver is frame-rate independent (30, 60, 144 FPS)', () => {
  function simSlide(fps) {
    const dt = 1 / fps;
    const s = createPlayerState();
    s.speed = CONFIG.maxSpeed;
    s.vz = -CONFIG.maxSpeed;
    const steps = Math.round(3.0 * fps);
    let dist = 0;
    for (let i = 0; i < steps; i += 1) {
      const t = i * dt;
      const steer = t < 1.2 ? 1 : t < 1.6 ? -0.6 : 0;
      const px = s.x;
      const pz = s.z;
      stepPlayerPhysics(s, { accel: t < 2.2, brake: false, steer }, dt, null, proj, false);
      dist += Math.hypot(s.x - px, s.z - pz);
    }
    return { dist, yaw: s.yaw };
  }

  const r30 = simSlide(30);
  const r60 = simSlide(60);
  const r144 = simSlide(144);
  const spreadPct = ((Math.max(r30.dist, r60.dist, r144.dist) - Math.min(r30.dist, r60.dist, r144.dist)) / r60.dist) * 100;
  assert.ok(spreadPct < 2.0, `Slide distance spread ${spreadPct.toFixed(3)}% exceeded 2%`);
});

// ---------------------------------------------------------
// 14. STAGE 2 — COAST + CORNERING MOMENTUM REGRESSION TEST
// ---------------------------------------------------------
runTest('Stage 2: steering while coasting retains momentum (no invisible-brake speed crash)', () => {
  const dt = 1 / 60;
  const sStraight = createPlayerState();
  sStraight.speed = CONFIG.maxSpeed;
  sStraight.vz = -CONFIG.maxSpeed;

  const sSteer = createPlayerState();
  sSteer.speed = CONFIG.maxSpeed;
  sSteer.vz = -CONFIG.maxSpeed;

  for (let i = 0; i < 60; i += 1) {
    stepPlayerPhysics(sStraight, { accel: false, brake: false, steer: 0 }, dt, null, proj, false);
    stepPlayerPhysics(sSteer, { accel: false, brake: false, steer: 1 }, dt, null, proj, false);
  }

  const straightLoss = CONFIG.maxSpeed - sStraight.speed;
  const steerLoss = CONFIG.maxSpeed - sSteer.speed;
  const extraCornerLoss = steerLoss - straightLoss;

  assert.ok(straightLoss > 4.0 && straightLoss < 9.0, `Straight 1s coast loss should be gentle (4..9), got ${straightLoss.toFixed(2)}`);
  assert.ok(extraCornerLoss >= 0 && extraCornerLoss < 2.5, `Steering while coasting added too much extra decel: +${extraCornerLoss.toFixed(2)}/s`);
  assert.ok(sSteer.speed > CONFIG.maxSpeed * 0.75, `Car lost too much momentum while coast-steering: ${sSteer.speed.toFixed(2)}`);
});

// ---------------------------------------------------------
// 15. STAGE 2 — BRAKE + TURN DRIFT SUSTAIN & SYMMETRY TEST
// ---------------------------------------------------------
runTest('Stage 2: brake + turn slows car smoothly without killing drift momentum; straight brake stays strong & L/R symmetrical', () => {
  const dt = 1 / 60;

  // 1. Straight-line brake from maxSpeed must still stop within ~1.1 s
  const sStraight = createPlayerState();
  sStraight.speed = CONFIG.maxSpeed;
  sStraight.vz = -CONFIG.maxSpeed;
  for (let i = 0; i < 65; i += 1) {
    stepPlayerPhysics(sStraight, { accel: false, brake: true, steer: 0 }, dt, null, proj, false);
  }
  assert.ok(sStraight.speed <= 0.1, `Straight brake must still stop strongly within ~1.1s, got ${sStraight.speed.toFixed(2)}`);

  // 2. Brake + steer LEFT and RIGHT from maxSpeed: symmetrical, still slows car, sustains drift > 2s
  const sLeft = createPlayerState();
  sLeft.speed = CONFIG.maxSpeed;
  sLeft.vz = -CONFIG.maxSpeed;
  const sRight = createPlayerState();
  sRight.speed = CONFIG.maxSpeed;
  sRight.vz = -CONFIG.maxSpeed;

  for (let i = 0; i < 60; i += 1) {
    stepPlayerPhysics(sLeft, { accel: false, brake: true, steer: -1 }, dt, null, proj, false);
    stepPlayerPhysics(sRight, { accel: false, brake: true, steer: 1 }, dt, null, proj, false);
  }
  const spd1s = sRight.speed;
  assert.ok(Math.abs(sLeft.speed - sRight.speed) < 1e-6, 'Left and right brake-turn must be symmetrical');
  assert.ok(Math.abs(sLeft.lateralSpeed + sRight.lateralSpeed) < 1e-6, 'Left and right lateral slip must be symmetrical');
  assert.ok(spd1s < CONFIG.maxSpeed * 0.82 && spd1s > CONFIG.maxSpeed * 0.55, `1s brake-turn should slow noticeably yet keep drift speed, got ${spd1s.toFixed(2)}`);
  assert.ok(sRight.slideFactor > 0.6, `Expected active drift during brake-turn, got slideFactor=${sRight.slideFactor.toFixed(2)}`);

  // Continue to 2.0 s: car should still have positive forward drift momentum (not dead-stopped)
  for (let i = 0; i < 60; i += 1) {
    stepPlayerPhysics(sRight, { accel: false, brake: true, steer: 1 }, dt, null, proj, false);
  }
  assert.ok(sRight.speed > 12 && sRight.speed < spd1s, `2s brake-turn should keep slowing smoothly with momentum, got ${sRight.speed.toFixed(2)}`);
});

// ---------------------------------------------------------
// 16. STAGE 3 — LONGITUDINAL WEIGHT TRANSFER & PITCH TEST
// ---------------------------------------------------------
runTest('Stage 3: longitudinal weight transfer squats on accel, dives on brake, and settles cleanly', () => {
  const dt = 1 / 60;
  const s = createPlayerState();

  // Frame 1 acceleration: gradual transition (not instant snap to max pitch)
  stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, null, proj, false);
  const frame1Pitch = s.bodyPitch;
  assert.ok(frame1Pitch >= 0 && frame1Pitch < CONFIG.player.bodyMaxPitch * 0.25, `Frame 1 pitch should ramp gradually, got ${frame1Pitch.toFixed(4)}`);

  // Continue accelerating for 0.45 s: weight shifts rearward (< 0), nose pitches up (> 0)
  let peakAccelPitch = frame1Pitch;
  for (let i = 0; i < 27; i += 1) {
    stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, null, proj, false);
    if (s.bodyPitch > peakAccelPitch) peakAccelPitch = s.bodyPitch;
  }
  assert.ok(s.weightLong < -0.25, `Accel should shift weight rearward (weightLong < -0.25), got ${s.weightLong.toFixed(3)}`);
  assert.ok(peakAccelPitch > 0.01 && peakAccelPitch <= CONFIG.player.bodyMaxPitch + 1e-6, `Accel should pitch nose up within bounds, got ${peakAccelPitch.toFixed(4)}`);

  // Reach cruising speed, then hard brake: weight shifts forward (> 0), nose dives (< 0)
  for (let i = 0; i < 90; i += 1) {
    stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, null, proj, false);
  }
  let minBrakePitch = 0;
  let maxBrakeWeight = 0;
  for (let i = 0; i < 35; i += 1) {
    stepPlayerPhysics(s, { accel: false, brake: true, steer: 0 }, dt, null, proj, false);
    if (s.bodyPitch < minBrakePitch) minBrakePitch = s.bodyPitch;
    if (s.weightLong > maxBrakeWeight) maxBrakeWeight = s.weightLong;
  }
  assert.ok(maxBrakeWeight > 0.5, `Hard braking should shift weight forward (weightLong > 0.5), got ${maxBrakeWeight.toFixed(3)}`);
  assert.ok(minBrakePitch < -0.015 && minBrakePitch >= -CONFIG.player.bodyMaxPitch - 1e-6, `Hard braking should dive nose down within bounds, got ${minBrakePitch.toFixed(4)}`);

  // Brake to a complete stop, then release controls and let suspension settle
  for (let i = 0; i < 60 && s.speed > 0.01; i += 1) {
    stepPlayerPhysics(s, { accel: false, brake: true, steer: 0 }, dt, null, proj, false);
  }
  for (let i = 0; i < 90; i += 1) {
    stepPlayerPhysics(s, { accel: false, brake: false, steer: 0 }, dt, null, proj, false);
  }
  assert.ok(Math.abs(s.weightLong) < 0.02, `weightLong should settle near 0 at standstill, got ${s.weightLong.toFixed(4)}`);
  assert.ok(Math.abs(s.bodyPitch) < 0.002, `bodyPitch should settle near 0 at standstill, got ${s.bodyPitch.toFixed(4)}`);
});

// ---------------------------------------------------------
// 17. STAGE 3 — LATERAL WEIGHT TRANSFER, SYMMETRY & ROLL TEST
// ---------------------------------------------------------
runTest('Stage 3: lateral weight transfer responds to cornering force, is L/R symmetrical, and settles cleanly', () => {
  const dt = 1 / 60;

  // 1. At standstill with full steer held, lateral force is zero -> zero roll
  const sIdle = createPlayerState();
  for (let i = 0; i < 30; i += 1) {
    stepPlayerPhysics(sIdle, { accel: false, brake: false, steer: 1 }, dt, null, proj, false);
  }
  assert.ok(Math.abs(sIdle.weightLat) < 1e-6, `Standstill steer must not produce lateral weight transfer, got ${sIdle.weightLat}`);
  assert.ok(Math.abs(sIdle.bodyRoll) < 1e-6, `Standstill steer must not produce body roll, got ${sIdle.bodyRoll}`);

  // 2. High-speed left vs right turn: exact opposite symmetry
  const sLeft = createPlayerState();
  const sRight = createPlayerState();
  sLeft.speed = CONFIG.maxSpeed;
  sLeft.vz = -CONFIG.maxSpeed;
  sRight.speed = CONFIG.maxSpeed;
  sRight.vz = -CONFIG.maxSpeed;

  for (let i = 0; i < 45; i += 1) {
    stepPlayerPhysics(sLeft, { accel: true, brake: false, steer: -1 }, dt, null, proj, false);
    stepPlayerPhysics(sRight, { accel: true, brake: false, steer: 1 }, dt, null, proj, false);
  }

  assert.ok(Math.abs(sLeft.weightLat + sRight.weightLat) < 1e-6, 'Left and right weightLat must be symmetrical');
  assert.ok(Math.abs(sLeft.bodyRoll + sRight.bodyRoll) < 1e-6, 'Left and right bodyRoll must be symmetrical');
  assert.ok(sRight.weightLat > 0.35, `Right turn should shift weight outward left (> 0.35), got ${sRight.weightLat.toFixed(3)}`);
  assert.ok(sRight.bodyRoll > 0.02 && sRight.bodyRoll <= CONFIG.player.bodyMaxRoll + 1e-6, `Right turn roll out of expected range: ${sRight.bodyRoll.toFixed(4)}`);
  assert.ok(sLeft.bodyRoll < -0.02 && sLeft.bodyRoll >= -CONFIG.player.bodyMaxRoll - 1e-6, `Left turn roll out of expected range: ${sLeft.bodyRoll.toFixed(4)}`);

  // 3. Straighten out: roll returns smoothly toward 0
  for (let i = 0; i < 90; i += 1) {
    stepPlayerPhysics(sRight, { accel: true, brake: false, steer: 0 }, dt, null, proj, false);
  }
  assert.ok(Math.abs(sRight.bodyRoll) < 0.005, `bodyRoll should settle near 0 after straightening, got ${sRight.bodyRoll.toFixed(4)}`);
});

// ---------------------------------------------------------
// 18. STAGE 3 — SUSPENSION BOUNDS, DAMPING & FPS STABILITY TEST
// ---------------------------------------------------------
runTest('Stage 3: body dynamics stay bounded, critically damped (no bounce), and stable across 30/60/144 FPS', () => {
  // 1. Aggressive maneuver sequence: bounds + zero NaN + non-positive heave
  const dt = 1 / 60;
  const s = createPlayerState();
  const phases = [
    { frames: 80, input: { accel: true, brake: false, steer: 0 } },
    { frames: 40, input: { accel: false, brake: true, steer: 1 } },
    { frames: 40, input: { accel: true, brake: false, steer: -1 } },
    { frames: 30, input: { accel: false, brake: true, steer: 0 } },
    { frames: 90, input: { accel: false, brake: false, steer: 0 } },
  ];

  for (const phase of phases) {
    for (let i = 0; i < phase.frames; i += 1) {
      stepPlayerPhysics(s, phase.input, dt, null, proj, false);
      assert.ok(Number.isFinite(s.bodyPitch) && Number.isFinite(s.bodyRoll) && Number.isFinite(s.bodyHeave), 'Body dynamics produced non-finite value');
      assert.ok(Math.abs(s.bodyPitch) <= CONFIG.player.bodyMaxPitch + 1e-6, `bodyPitch exceeded bound: ${s.bodyPitch}`);
      assert.ok(Math.abs(s.bodyRoll) <= CONFIG.player.bodyMaxRoll + 1e-6, `bodyRoll exceeded bound: ${s.bodyRoll}`);
      assert.ok(s.bodyHeave <= 1e-6 && s.bodyHeave >= -CONFIG.player.bodyMaxHeave - 1e-6, `bodyHeave out of [-max, 0]: ${s.bodyHeave}`);
    }
  }

  // 2. Critically-damped roll recovery from cornering: no oscillatory sign flips around 0
  const sDamp = createPlayerState();
  sDamp.speed = CONFIG.maxSpeed;
  sDamp.vz = -CONFIG.maxSpeed;
  for (let i = 0; i < 40; i += 1) {
    stepPlayerPhysics(sDamp, { accel: true, brake: false, steer: 1 }, dt, null, proj, false);
  }
  assert.ok(sDamp.bodyRoll > 0.02, 'Precondition: positive roll before recovery');
  let signOvershoot = 0;
  for (let i = 0; i < 90; i += 1) {
    stepPlayerPhysics(sDamp, { accel: true, brake: false, steer: 0 }, dt, null, proj, false);
    if (sDamp.bodyRoll < -0.002) signOvershoot += 1;
  }
  assert.strictEqual(signOvershoot, 0, `Critically damped roll recovery oscillated past 0 on ${signOvershoot} frames`);

  // 3. Cross-FPS consistency (30 / 60 / 144 FPS) during 0.5 s high-speed corner
  const runFpsRoll = (fps) => {
    const st = createPlayerState();
    st.speed = CONFIG.maxSpeed;
    st.vz = -CONFIG.maxSpeed;
    const stepDt = 1 / fps;
    const steps = Math.round(0.5 * fps);
    for (let i = 0; i < steps; i += 1) {
      stepPlayerPhysics(st, { accel: true, brake: false, steer: 1 }, stepDt, null, proj, false);
    }
    return st.bodyRoll;
  };

  const roll30 = runFpsRoll(30);
  const roll60 = runFpsRoll(60);
  const roll144 = runFpsRoll(144);
  assert.ok(Math.abs(roll30 - roll60) < 0.008, `30 vs 60 FPS roll diverged: ${roll30.toFixed(4)} vs ${roll60.toFixed(4)}`);
  assert.ok(Math.abs(roll144 - roll60) < 0.005, `144 vs 60 FPS roll diverged: ${roll144.toFixed(4)} vs ${roll60.toFixed(4)}`);
});

// ---------------------------------------------------------
// 19. STAGE 4 — SURFACE INTERACTION & SMOOTH TRANSITIONS
// ---------------------------------------------------------
runTest('Stage 4: asphalt/curb/grass surfaces produce distinct grip/traction with spike-free transitions', () => {
  const dt = 1 / 60;

  // 1. Compare identical cornering at moderate speed (below grass cap) on asphalt vs. grass
  const sAsphalt = createPlayerState();
  sAsphalt.speed = 19;
  sAsphalt.vz = -19;

  const sGrass = createPlayerState();
  sGrass.speed = 19;
  sGrass.vz = -19;
  sGrass.offRoadFactor = 1;
  sGrass.surfaceBlend = 1;

  for (let i = 0; i < 30; i += 1) {
    stepPlayerPhysics(sAsphalt, { accel: false, brake: false, steer: 0.85 }, dt, null, proj, false);
    stepPlayerPhysics(sGrass, { accel: false, brake: false, steer: 0.85 }, dt, null, proj, false);
  }

  assert.ok(sGrass.slideFactor > sAsphalt.slideFactor + 0.12, `Grass should slide noticeably more than asphalt at same speed (grass=${sGrass.slideFactor.toFixed(2)}, asphalt=${sAsphalt.slideFactor.toFixed(2)})`);
  assert.ok(Math.abs(sGrass.lateralSpeed) > Math.abs(sAsphalt.lateralSpeed), `Grass should carry more lateral slip than asphalt (${Math.abs(sGrass.lateralSpeed).toFixed(2)} vs ${Math.abs(sAsphalt.lateralSpeed).toFixed(2)})`);

  // 1b. Compare standing launch traction on asphalt vs. grass
  const sLaunchA = createPlayerState();
  const sLaunchG = createPlayerState();
  sLaunchG.offRoadFactor = 1;
  sLaunchG.surfaceBlend = 1;
  for (let i = 0; i < 60; i += 1) {
    stepPlayerPhysics(sLaunchA, { accel: true, brake: false, steer: 0 }, dt, null, proj, false);
    stepPlayerPhysics(sLaunchG, { accel: true, brake: false, steer: 0 }, dt, null, proj, false);
  }
  assert.ok(sLaunchG.speed < sLaunchA.speed * 0.8, `Grass launch traction should be noticeably lower than asphalt (${sLaunchG.speed.toFixed(2)} vs ${sLaunchA.speed.toFixed(2)})`);

  // 2. Smooth transition from asphalt -> grass: surfaceBlend ramps smoothly (no 1-frame jump)
  const sTrans = createPlayerState();
  sTrans.speed = 30;
  sTrans.vz = -30;
  sTrans.offRoadFactor = 1; // abrupt spatial step to simulate crossing edge fast
  stepPlayerPhysics(sTrans, { accel: true, brake: false, steer: 0.5 }, dt, null, proj, false);
  assert.ok(sTrans.surfaceBlend > 0.05 && sTrans.surfaceBlend < 0.45, `surfaceBlend should ramp smoothly on frame 1, got ${sTrans.surfaceBlend.toFixed(3)}`);

  // 3. Surface classification & road/curb boundary alignment
  assert.equal(classifySurface(computeOffRoadFactor(0)), 'asphalt');
  assert.equal(classifySurface(computeOffRoadFactor(CONFIG.roadHalfWidth)), 'asphalt');
  assert.equal(classifySurface(computeOffRoadFactor(CONFIG.roadHalfWidth + CONFIG.curbWidth * 0.5)), 'curb');
  assert.equal(classifySurface(computeOffRoadFactor(CONFIG.roadHalfWidth + CONFIG.curbWidth)), 'grass');
});

// ---------------------------------------------------------
// 20. STAGE 4 — REFINED MOMENTUM-AWARE COLLISION RESPONSE
// ---------------------------------------------------------
runTest('Stage 4: minor side-rub preserves momentum, heavy hit slows meaningfully, zero sticking & FPS-consistent', () => {
  const info = { severity: 0, closingSpeed: 0 };

  // 1. Minor glancing side-rub against a co-moving bot -> 'light' tier (no shake), preserves momentum
  const sRub = createPlayerState();
  sRub.x = 0;
  sRub.z = 0;
  sRub.speed = 36;
  sRub.vx = -4.2;
  sRub.vz = -36;
  const hitRub = resolveCircleCollision(sRub, -2.0, 0, 0, -35, CONFIG.collision.radius, info);
  assert.equal(hitRub, true, 'Expected side-rub contact');
  assert.equal(info.tier, 'light', `Minor side-rub should classify as 'light', got ${info.tier} (sev=${info.severity.toFixed(3)})`);
  assert.ok(sRub.speed > 33.0, `Minor side-rub must not destroy momentum, got speed=${sRub.speed.toFixed(2)}`);
  assert.ok(Math.hypot(sRub.x - (-2.0), sRub.z) >= CONFIG.collision.radius, 'Car must depenetrate cleanly after side-rub');

  // 1b. Medium glancing collision -> 'medium' tier (brief shake + medium sparks)
  const sMed = createPlayerState();
  sMed.x = 0;
  sMed.z = 0;
  sMed.speed = 36;
  sMed.vz = -36;
  const hitMed = resolveCircleCollision(sMed, -1.2, -1.5, 0, -14, CONFIG.collision.radius, info);
  assert.equal(hitMed, true, 'Expected medium contact');
  assert.equal(info.tier, 'medium', `Medium impact should classify as 'medium', got ${info.tier} (sev=${info.severity.toFixed(3)})`);
  assert.ok(Number.isFinite(info.contactX) && Number.isFinite(info.contactZ), 'Contact coordinates must be finite');

  // 2. Heavy head-on impact against a stationary arch pillar -> 'heavy' tier (strong shake + full sparks)
  const sHeavy = createPlayerState();
  sHeavy.x = 0;
  sHeavy.z = 0;
  sHeavy.speed = 40;
  sHeavy.vz = -40;
  const hitHeavy = resolveCircleCollision(sHeavy, 0, -1.2, 0, 0, CONFIG.collision.pillarRadius, info);
  assert.equal(hitHeavy, true, 'Expected heavy head-on contact');
  assert.equal(info.tier, 'heavy', `Heavy head-on impact should classify as 'heavy', got ${info.tier} (sev=${info.severity.toFixed(3)})`);
  assert.ok(info.severity > 0.75, `Heavy head-on severity should be high, got ${info.severity.toFixed(3)}`);
  assert.equal(classifyImpactTier(0.01), 'none', 'Sub-threshold graze must classify as none');
  const lossFrac = 1 - sHeavy.speed / 40;
  assert.ok(lossFrac > 0.18 && lossFrac < 0.65, `Heavy impact should cause meaningful but non-destructive speed loss, got ${(lossFrac * 100).toFixed(1)}%`);
  assert.ok(Math.hypot(sHeavy.x, sHeavy.z - (-1.2)) >= CONFIG.collision.pillarRadius, 'Car must not clip into pillar');

  // 3. Controllability after impact & zero NaN across subsequent physics steps
  for (let i = 0; i < 45; i += 1) {
    stepPlayerPhysics(sHeavy, { accel: true, brake: false, steer: 0.4 }, 1 / 60, null, proj, false);
  }
  assert.ok(Number.isFinite(sHeavy.x) && Number.isFinite(sHeavy.speed) && sHeavy.speed > 15, 'Car must recover cleanly after heavy impact');

  // 4. Frame-rate consistency: velocity-based collision impulse is identical regardless of FPS
  const runImpactAtFps = (fps) => {
    const st = createPlayerState();
    st.speed = 32;
    st.vz = -32;
    resolveCircleCollision(st, -1.5, -1.5, 0, -10, CONFIG.collision.radius, info);
    // Advance 0.25s post-impact at given FPS
    const steps = Math.round(0.25 * fps);
    for (let i = 0; i < steps; i += 1) {
      stepPlayerPhysics(st, { accel: true, brake: false, steer: 0 }, 1 / fps, null, proj, false);
    }
    return st.speed;
  };
  const spd30 = runImpactAtFps(30);
  const spd60 = runImpactAtFps(60);
  const spd144 = runImpactAtFps(144);
  assert.ok(Math.abs(spd30 - spd60) < 0.6, `30 vs 60 FPS post-collision speed diverged: ${spd30.toFixed(2)} vs ${spd60.toFixed(2)}`);
  assert.ok(Math.abs(spd144 - spd60) < 0.4, `144 vs 60 FPS post-collision speed diverged: ${spd144.toFixed(2)} vs ${spd60.toFixed(2)}`);
});

// ---------------------------------------------------------
// 21. STAGE 4 — TRACK WIDTH & BOUNDARY ALIGNMENT
// ---------------------------------------------------------
runTest('Stage 4: wider default road width aligns physics off-road boundaries with visual asphalt & curb edges', () => {
  assert.ok(CONFIG.roadHalfWidth >= 16.0, `Expected modestly widened roadHalfWidth (>= 16.0), got ${CONFIG.roadHalfWidth}`);
  assert.equal(computeOffRoadFactor(CONFIG.roadHalfWidth - 0.1), 0, 'Inside road edge must be full asphalt');
  assert.equal(computeOffRoadFactor(CONFIG.roadHalfWidth), 0, 'Exact road edge must be asphalt');
  const midCurb = computeOffRoadFactor(CONFIG.roadHalfWidth + CONFIG.curbWidth * 0.5);
  assert.ok(midCurb > 0.4 && midCurb < 0.6, `Mid-curb should be ~0.5 blend, got ${midCurb.toFixed(3)}`);
  assert.equal(computeOffRoadFactor(CONFIG.roadHalfWidth + CONFIG.curbWidth), 1, 'Outer curb edge must reach full grass');
});

// ---------------------------------------------------------
// 22. STAGE 5 — SIMULTANEOUS INPUT & TRAIL-BRAKE DRIFT INITIATION
// ---------------------------------------------------------
runTest('Stage 5: simultaneous gas+brake acts as controlled trail-brake (no dead coast, no standstill reverse creep)', () => {
  const dt = 1 / 60;

  // 1. At standstill, holding gas + brake must stay cleanly at 0 (no reverse creep)
  const sIdle = createPlayerState();
  for (let i = 0; i < 30; i += 1) {
    stepPlayerPhysics(sIdle, { accel: true, brake: true, steer: 0 }, dt, null, proj, false);
  }
  assert.equal(sIdle.speed, 0, `Standstill gas+brake must remain 0, got ${sIdle.speed}`);
  assert.equal(sIdle.isReversing, false);

  // 2. Straight moving gas + brake decelerates faster than coasting, gentler than pure brake
  const sCoast = createPlayerState();
  const sOverlap = createPlayerState();
  const sBrake = createPlayerState();
  sCoast.speed = sOverlap.speed = sBrake.speed = 36;
  sCoast.vz = sOverlap.vz = sBrake.vz = -36;
  for (let i = 0; i < 30; i += 1) {
    stepPlayerPhysics(sCoast, { accel: false, brake: false, steer: 0 }, dt, null, proj, false);
    stepPlayerPhysics(sOverlap, { accel: true, brake: true, steer: 0 }, dt, null, proj, false);
    stepPlayerPhysics(sBrake, { accel: false, brake: true, steer: 0 }, dt, null, proj, false);
  }
  assert.ok(sOverlap.speed < sCoast.speed - 3, `Gas+brake should slow faster than coast (${sOverlap.speed.toFixed(2)} vs ${sCoast.speed.toFixed(2)})`);
  assert.ok(sOverlap.speed > sBrake.speed + 3, `Gas+brake should be gentler than full brake (${sOverlap.speed.toFixed(2)} vs ${sBrake.speed.toFixed(2)})`);

  // 3. Gas + brake + steer initiates a controlled drift while retaining cornering speed
  const sDrift = createPlayerState();
  sDrift.speed = 38;
  sDrift.vz = -38;
  for (let i = 0; i < 35; i += 1) {
    stepPlayerPhysics(sDrift, { accel: true, brake: true, steer: 1 }, dt, null, proj, false);
  }
  assert.ok(sDrift.slideFactor > 0.35, `Expected active trail-brake drift on gas+brake+steer, got slideFactor=${sDrift.slideFactor.toFixed(2)}`);
  assert.ok(sDrift.speed > 28, `Trail-brake drift should retain strong momentum, got speed=${sDrift.speed.toFixed(2)}`);
});

// ---------------------------------------------------------
// 23. STAGE 5 — LINKED S-CURVE MOMENTUM FLOW & SMOOTH RECOVERY
// ---------------------------------------------------------
runTest('Stage 5: linked S-curve transitions preserve flowing momentum and recover grip cleanly across 30/60/144 FPS', () => {
  const runSCurve = (fps) => {
    const dt = 1 / fps;
    const s = createPlayerState();
    s.speed = CONFIG.maxSpeed;
    s.vz = -CONFIG.maxSpeed;

    // 0.65s right turn -> 0.65s left turn -> 0.65s straight exit
    const segSteps = Math.round(0.65 * fps);
    let minSpeed = s.speed;
    for (let i = 0; i < segSteps; i += 1) {
      stepPlayerPhysics(s, { accel: true, brake: false, steer: 1 }, dt, null, proj, false);
      if (s.speed < minSpeed) minSpeed = s.speed;
    }
    const midYawRate = s.yawRate;
    for (let i = 0; i < segSteps; i += 1) {
      stepPlayerPhysics(s, { accel: true, brake: false, steer: -1 }, dt, null, proj, false);
      if (s.speed < minSpeed) minSpeed = s.speed;
    }
    const leftYawRate = s.yawRate;
    for (let i = 0; i < segSteps; i += 1) {
      stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, null, proj, false);
    }
    return { s, minSpeed, midYawRate, leftYawRate };
  };

  const r30 = runSCurve(30);
  const r60 = runSCurve(60);
  const r144 = runSCurve(144);

  assert.ok(r60.midYawRate < -0.8 && r60.leftYawRate > 0.8, 'S-curve must transition cleanly from right turn to left turn');
  assert.ok(r60.minSpeed > CONFIG.maxSpeed * 0.85, `Linked S-curve should preserve flowing speed, got minSpeed=${r60.minSpeed.toFixed(2)}`);
  assert.ok(r60.s.slideFactor < 0.15, `Straight exit should recover grip smoothly, got slideFactor=${r60.s.slideFactor.toFixed(3)}`);
  assert.ok(Math.abs(r30.s.speed - r60.s.speed) < 0.8, `30 vs 60 FPS S-curve speed diverged: ${r30.s.speed.toFixed(2)} vs ${r60.s.speed.toFixed(2)}`);
  assert.ok(Math.abs(r144.s.speed - r60.s.speed) < 0.5, `144 vs 60 FPS S-curve speed diverged: ${r144.s.speed.toFixed(2)} vs ${r60.s.speed.toFixed(2)}`);
});

/**
 * Pure-JS straight track fixture with a single ramp from z = -20 to z = -38 (moving along -Z).
 */
function createStraightRampTrack(lateralOffset = 0) {
  const length = 400;
  const rampLen = CONFIG.ramps.length;
  const rampHeight = CONFIG.ramps.height;
  const rampStartT = 20 / length;
  const rampSpanT = rampLen / length;
  const rampHalfW = CONFIG.roadHalfWidth * CONFIG.ramps.widthFraction;

  return {
    length,
    roadHalfWidth: CONFIG.roadHalfWidth,
    curbWidth: CONFIG.curbWidth,
    ramps: [{ id: 0, tStart: rampStartT, spanT: rampSpanT, length: rampLen, height: rampHeight, halfWidth: rampHalfW, lateralOffset }],
    projectPointNear(x, z, _hintT, out) {
      const dist = -z;
      out.t = ((dist / length) % 1 + 1) % 1;
      out.lateralDist = x;
      out.tanX = 0;
      out.tanZ = -1;
      return out;
    },
    sampleRamp(t, lateralDist, out) {
      out.onRamp = false;
      out.rampId = -1;
      out.u = 0;
      out.height = 0;
      out.slope = 0;
      out.halfWidth = 0;
      out.latCenter = 0;
      if (Math.abs(lateralDist - lateralOffset) > rampHalfW) return out;
      const dt = t - rampStartT;
      if (dt >= 0 && dt <= rampSpanT) {
        const u = dt / rampSpanT;
        out.onRamp = true;
        out.rampId = 0;
        out.u = u;
        out.height = evaluateRampHeight(u, rampHeight);
        out.slope = evaluateRampSlope(u, rampHeight, rampLen);
        out.halfWidth = rampHalfW;
        out.latCenter = lateralOffset;
      }
      return out;
    },
  };
}

// ---------------------------------------------------------
// 24. STAGE 6 — RAMP TAKEOFF, SPEED SCALING & NO RE-TRIGGER
// ---------------------------------------------------------
runTest('Stage 6: ramp launches cleanly at moderate & high speed, scales height with speed, and never re-triggers', () => {
  const rampTrack = createStraightRampTrack();
  const dt = 1 / 60;

  const runJump = (initSpeed) => {
    const s = createPlayerState();
    s.z = -10;
    s.speed = initSpeed;
    s.vz = -initSpeed;
    let launched = false;
    let launchCount = 0;
    let launchSpeed = 0;
    let preLaunchSpeed = 0;
    let wasAir = false;
    for (let i = 0; i < 150; i += 1) {
      const spdBefore = s.speed;
      stepPlayerPhysics(s, { accel: false, brake: false, steer: 0 }, dt, rampTrack, proj, false);
      if (!wasAir && s.isAirborne) {
        launched = true;
        launchCount += 1;
        preLaunchSpeed = spdBefore;
        launchSpeed = s.speed;
      }
      wasAir = s.isAirborne;
    }
    return { s, launched, launchCount, preLaunchSpeed, launchSpeed };
  };

  const med = runJump(24);
  const fast = runJump(42);

  assert.equal(med.launched, true, 'Moderate speed (24) must launch off ramp');
  assert.equal(fast.launched, true, 'High speed (42) must launch off ramp');
  assert.equal(med.launchCount, 1, `Ramp must launch exactly once, got ${med.launchCount}`);
  assert.equal(fast.launchCount, 1, `Ramp must launch exactly once, got ${fast.launchCount}`);
  assert.ok(fast.s.peakJumpHeight > med.s.peakJumpHeight + 0.3, `Higher speed must jump higher (fast=${fast.s.peakJumpHeight.toFixed(2)}, med=${med.s.peakJumpHeight.toFixed(2)})`);
  assert.ok(fast.s.peakJumpHeight > 3.6 && fast.s.peakJumpHeight < 6.0, `Adjusted high-speed jump height should be taller yet controllable (3.6..6.0), got ${fast.s.peakJumpHeight.toFixed(2)}`);
  assert.ok(fast.launchSpeed >= fast.preLaunchSpeed * 0.98, `Takeoff must preserve pre-launch momentum (${fast.launchSpeed.toFixed(2)} vs ${fast.preLaunchSpeed.toFixed(2)})`);
  assert.equal(fast.s.isAirborne, false, 'Car must land cleanly within 2.5s');
  assert.equal(fast.s.y, 0, 'Car must rest at y=0 after landing');
});

// ---------------------------------------------------------
// 25. STAGE 6 — AIRBORNE GRAVITY, LIMITED AIR CONTROL & LATERAL MOMENTUM
// ---------------------------------------------------------
runTest('Stage 6: airborne gravity, preserved momentum/drift, and strictly limited air steering', () => {
  const dt = 1 / 60;
  const s = createPlayerState();
  s.y = 3.0;
  s.vy = 8.0;
  s.speed = 36;
  s.vx = 6.0;    // Carrying lateral drift velocity into the jump
  s.vz = -36.0;
  s.lateralSpeed = 6.0;
  s.isAirborne = true;
  s.offRoadFactor = 1; // Even over grass, ground off-road slowdown must NOT apply mid-air!
  s.surfaceBlend = 1;

  const initHorizSpeed = Math.hypot(s.vx, s.vz);
  const initVx = s.vx;
  const maxAllowedAirYaw = CONFIG.player.yawRateMax * CONFIG.player.airControlRate + 0.05;

  // Step 0.25s in mid-air with full steer + full brake held
  for (let i = 0; i < 15; i += 1) {
    const prevVy = s.vy;
    stepPlayerPhysics(s, { accel: false, brake: true, steer: 1 }, dt, null, proj, false);
    assert.equal(s.isAirborne, true, 'Should remain airborne during ascent/apex');
    assert.ok(Math.abs((prevVy - s.vy) / dt - CONFIG.player.gravity) < 1e-5, 'Gravity must apply exact downward accel');
    assert.ok(Math.abs(s.yawRate) <= maxAllowedAirYaw, `Air yaw rate exceeded limited control: ${s.yawRate.toFixed(3)}`);
  }

  // Horizontal speed and ballistic drift velocity must be preserved (no ground brake or ground grip yank)
  const postHorizSpeed = Math.hypot(s.vx, s.vz);
  assert.ok(postHorizSpeed > initHorizSpeed * 0.96, `Airborne momentum dropped too much: ${postHorizSpeed.toFixed(2)} vs ${initHorizSpeed.toFixed(2)}`);
  assert.ok(s.vx > initVx * 0.95, `Ground lateral grip must not pull airborne car: vx=${s.vx.toFixed(2)} vs ${initVx.toFixed(2)}`);
  assert.ok(Math.abs(s.yaw) > 0.02 && Math.abs(s.yaw) < 0.25, `Limited air steer should adjust orientation gently, got yaw=${s.yaw.toFixed(3)}`);
});

// ---------------------------------------------------------
// 26. STAGE 6 — LANDING DETECTION, SOFT VS HARD IMPACT & RECOVERY
// ---------------------------------------------------------
runTest('Stage 6: soft vs hard landings produce scaled impact & compression and return smoothly to ground driving', () => {
  const dt = 1 / 60;

  // Soft landing (low drop)
  const sSoft = createPlayerState();
  sSoft.y = 0.45;
  sSoft.vy = 0;
  sSoft.speed = 32;
  sSoft.vz = -32;
  sSoft.isAirborne = true;
  for (let i = 0; i < 30 && sSoft.isAirborne; i += 1) {
    stepPlayerPhysics(sSoft, { accel: true, brake: false, steer: 0 }, dt, null, proj, false);
  }
  assert.equal(sSoft.isAirborne, false, 'Soft drop must land cleanly');
  assert.equal(sSoft.y, 0, 'Soft landing must clamp y=0');
  assert.ok(sSoft.lastLandingImpact < 0.25, `Soft landing impact should be low, got ${sSoft.lastLandingImpact.toFixed(3)}`);
  assert.ok(sSoft.speed > 31.0, `Soft landing must preserve momentum, got ${sSoft.speed.toFixed(2)}`);

  // Hard landing (high drop with downward speed)
  const sHard = createPlayerState();
  sHard.y = 3.5;
  sHard.vy = -10.0;
  sHard.speed = 36;
  sHard.vz = -36;
  sHard.isAirborne = true;
  for (let i = 0; i < 40 && sHard.isAirborne; i += 1) {
    stepPlayerPhysics(sHard, { accel: true, brake: false, steer: 0 }, dt, null, proj, false);
  }
  assert.equal(sHard.isAirborne, false, 'Hard drop must land cleanly');
  assert.equal(sHard.y, 0, 'Hard landing must clamp y=0 (no sinking)');
  assert.ok(sHard.lastLandingImpact > 0.75, `Hard landing impact should be high, got ${sHard.lastLandingImpact.toFixed(3)}`);
  assert.ok(sHard.landingCompression < sSoft.landingCompression, 'Hard landing must produce stronger suspension compression');
  assert.ok(sHard.speed > 32.0, `Hard landing must not kill all speed, got ${sHard.speed.toFixed(2)}`);

  // Landing camera shake scaling: soft -> 0 shake; medium/hard -> subtle bounded shake (< heavy collision shake)
  const shakeSoft = computeLandingShake(sSoft.lastLandingImpact);
  const shakeMed = computeLandingShake(0.5);
  const shakeHard = computeLandingShake(sHard.lastLandingImpact);
  assert.equal(shakeSoft.amp, 0, `Soft landing must produce 0 camera shake, got ${shakeSoft.amp}`);
  assert.ok(shakeMed.amp > 0 && shakeHard.amp > shakeMed.amp, `Landing shake must scale with impact (med=${shakeMed.amp.toFixed(3)}, hard=${shakeHard.amp.toFixed(3)})`);
  assert.ok(shakeHard.amp < CONFIG.collision.heavyShakeAmp, `Landing shake (${shakeHard.amp.toFixed(3)}) must stay subtler than heavy collision shake (${CONFIG.collision.heavyShakeAmp})`);
  assert.ok(shakeHard.duration > 0.1 && shakeHard.duration <= 0.25, `Landing shake duration must be brief, got ${shakeHard.duration.toFixed(3)}`);

  // Normal ground driving works cleanly after landing
  for (let i = 0; i < 45; i += 1) {
    stepPlayerPhysics(sHard, { accel: true, brake: false, steer: 0.4 }, dt, null, proj, false);
  }
  assert.equal(sHard.isAirborne, false);
  assert.equal(sHard.y, 0);
  assert.ok(sHard.speed > 36 && Math.abs(sHard.yawRate) > 0.4, 'Car must accelerate & steer normally after landing');
});

// ---------------------------------------------------------
// 27. STAGE 6 — RESET / RESTART WHILE AIRBORNE
// ---------------------------------------------------------
runTest('Stage 6: resetAirborneState cleanly resets mid-air jump & cooldown state', () => {
  const s = createPlayerState();
  s.y = 4.2;
  s.vy = 9.5;
  s.isAirborne = true;
  s.onRamp = true;
  s.airTime = 0.45;
  s.peakJumpHeight = 4.2;
  s.lastLandingImpact = 0.85;
  s.landingCompression = -0.12;
  s.rampCooldownId = 0;
  s.rampCooldownTimer = 0.4;

  resetAirborneState(s);
  assert.equal(s.y, 0);
  assert.equal(s.vy, 0);
  assert.equal(s.isAirborne, false);
  assert.equal(s.onRamp, false);
  assert.equal(s.airTime, 0);
  assert.equal(s.peakJumpHeight, 0);
  assert.equal(s.lastLandingImpact, 0);
  assert.equal(s.landingCompression, 0);
  assert.equal(s.rampCooldownId, -1);
  assert.equal(s.rampCooldownTimer, 0);
});

// ---------------------------------------------------------
// 28. STAGE 6 — FRAME-RATE INDEPENDENCE (30 / 60 / 144 FPS)
// ---------------------------------------------------------
runTest('Stage 6: full airborne parabolic arc & landing match closely across 30, 60, and 144 FPS', () => {
  const runArc = (fps) => {
    const dt = 1 / fps;
    const s = createPlayerState();
    s.y = 2.35;
    s.vy = 8.5;
    s.speed = 40;
    s.vz = -40;
    s.isAirborne = true;
    const steps = Math.round(1.2 * fps);
    for (let i = 0; i < steps; i += 1) {
      stepPlayerPhysics(s, { accel: true, brake: false, steer: 0.3 }, dt, null, proj, false);
    }
    return { peak: s.peakJumpHeight, impact: s.lastLandingImpact, speed: s.speed };
  };

  const a30 = runArc(30);
  const a60 = runArc(60);
  const a144 = runArc(144);

  assert.ok(Math.abs(a30.peak - a60.peak) < 0.08, `30 vs 60 FPS peak jump height diverged: ${a30.peak.toFixed(3)} vs ${a60.peak.toFixed(3)}`);
  assert.ok(Math.abs(a144.peak - a60.peak) < 0.04, `144 vs 60 FPS peak jump height diverged: ${a144.peak.toFixed(3)} vs ${a60.peak.toFixed(3)}`);
  assert.ok(Math.abs(a30.impact - a60.impact) < 0.06, `30 vs 60 FPS landing impact diverged: ${a30.impact.toFixed(3)} vs ${a60.impact.toFixed(3)}`);
  assert.ok(Math.abs(a144.impact - a60.impact) < 0.04, `144 vs 60 FPS landing impact diverged: ${a144.impact.toFixed(3)} vs ${a60.impact.toFixed(3)}`);
});

// ---------------------------------------------------------
// 29. STAGE 6 — AI BOT RAMP DETECTION, TAKEOFF, ARC & LANDING
// ---------------------------------------------------------
runTest('Stage 6: AI bots ride ramps (no phasing), launch by speed, never re-trigger, and land cleanly', () => {
  const rampTrack = createStraightRampTrack();
  const dt = 1 / 60;

  const runBotJump = (initSpeed, laneOffset = 0) => {
    const bot = {
      t: 10 / rampTrack.length,
      progress: 10 / rampTrack.length,
      lateralOffset: laneOffset,
      prevLateral: laneOffset,
      speed: initSpeed,
    };
    resetBotAirborneState(bot);

    let sawOnRamp = false;
    let launchCount = 0;
    let wasAir = false;
    let maxPitch = 0;
    for (let i = 0; i < 150; i += 1) {
      bot.prevLateral = bot.lateralOffset;
      bot.progress += (bot.speed * dt) / rampTrack.length;
      bot.t = ((bot.progress % 1) + 1) % 1;
      stepBotRampAndAirPhysics(bot, rampTrack, dt);

      if (bot.onRamp && bot.y > 0.2) sawOnRamp = true;
      if (!wasAir && bot.isAirborne) launchCount += 1;
      if (Math.abs(bot.pitch) > maxPitch) maxPitch = Math.abs(bot.pitch);
      wasAir = bot.isAirborne;
    }
    return { bot, sawOnRamp, launchCount, maxPitch };
  };

  const med = runBotJump(26, 0);
  const fast = runBotJump(40, 0);

  assert.equal(med.sawOnRamp, true, 'Moderate-speed bot must climb ramp surface (not phase through)');
  assert.equal(fast.sawOnRamp, true, 'Fast bot must climb ramp surface (not phase through)');
  assert.equal(med.launchCount, 1, `Bot must launch exactly once, got ${med.launchCount}`);
  assert.equal(fast.launchCount, 1, `Bot must launch exactly once, got ${fast.launchCount}`);
  assert.ok(fast.bot.peakJumpHeight > med.bot.peakJumpHeight + 0.3, `Faster bot must jump higher (fast=${fast.bot.peakJumpHeight.toFixed(2)}, med=${med.bot.peakJumpHeight.toFixed(2)})`);
  assert.ok(fast.bot.peakJumpHeight > 3.5 && fast.bot.peakJumpHeight < 6.0, `Bot jump height out of expected range: ${fast.bot.peakJumpHeight.toFixed(2)}`);
  assert.ok(fast.maxPitch > 0.08 && fast.maxPitch <= CONFIG.player.airMaxPitch + 1e-4, `Bot pitch should tilt cleanly in air, got ${fast.maxPitch.toFixed(3)}`);
  assert.equal(fast.bot.isAirborne, false, 'Bot must land cleanly');
  assert.equal(fast.bot.y, 0, 'Bot must rest at y=0 after landing');
  assert.ok(fast.bot.speed > 34, `Bot must preserve momentum after landing, got ${fast.bot.speed.toFixed(2)}`);
  assert.ok(Math.abs(fast.bot.pitch) < 0.02, `Bot pitch must settle back to 0 on road, got ${fast.bot.pitch.toFixed(4)}`);
});

// ---------------------------------------------------------
// 30. STAGE 6 — OFF-CENTER NARROWER (0.45) RAMPS, AI TARGETING & FPS STABILITY
// ---------------------------------------------------------
runTest('Stage 6: AI smoothly targets Left & Right 0.45-width offset ramps without abrupt snaps across 30/60/144 FPS', () => {
  assert.equal(CONFIG.ramps.widthFraction, 0.45, `Expected ramp widthFraction 0.45, got ${CONFIG.ramps.widthFraction}`);

  const leftTrack = createStraightRampTrack(-5.5);
  const rightTrack = createStraightRampTrack(5.5);

  // 1. Verify smooth gradual AI lane targeting (no abrupt snap at 40u, fully aligned by 10u, far lane uncaptured)
  const leftRamp = leftTrack.ramps[0];
  const farAhead = computeBotRampTargetLane(2.0, leftRamp, 40);
  const closeAhead = computeBotRampTargetLane(2.0, leftRamp, 10);
  assert.ok(farAhead > closeAhead && farAhead < 2.0, `AI approach should blend gradually (40u=${farAhead.toFixed(2)}, 10u=${closeAhead.toFixed(2)})`);
  assert.ok(Math.abs(closeAhead - leftRamp.lateralOffset) <= leftRamp.halfWidth - 1.4, `AI should align safely onto left ramp deck, got ${closeAhead.toFixed(2)}`);
  assert.equal(computeBotRampTargetLane(12.0, leftRamp, 10), 12.0, 'Far opposite-side bot must not swerve violently across road');

  // 2. Bots approach and jump BOTH Left (-5.5) and Right (+5.5) offset ramps across 30 / 60 / 144 FPS
  const runOffsetBot = (track, startLane, fps) => {
    const dt = 1 / fps;
    const ramp = track.ramps[0];
    const b = {
      t: 0,
      progress: 0,
      lateralOffset: startLane,
      prevLateral: startLane,
      speed: 38,
    };
    resetBotAirborneState(b);
    const steps = Math.round(2.1 * fps);
    for (let i = 0; i < steps; i += 1) {
      b.prevLateral = b.lateralOffset;
      b.progress += (b.speed * dt) / track.length;
      b.t = ((b.progress % 1) + 1) % 1;
      if (!b.isAirborne) {
        const distAhead = (ramp.tStart - b.t) * track.length;
        const target = computeBotRampTargetLane(startLane, ramp, distAhead);
        b.lateralOffset += (target - b.lateralOffset) * (1 - Math.exp(-CONFIG.bots.laneLerp * dt));
      }
      stepBotRampAndAirPhysics(b, track, dt);
    }
    return b;
  };

  const bLeft60 = runOffsetBot(leftTrack, 0.5, 60);
  const bRight30 = runOffsetBot(rightTrack, -0.5, 30);
  const bRight60 = runOffsetBot(rightTrack, -0.5, 60);
  const bRight144 = runOffsetBot(rightTrack, -0.5, 144);

  assert.ok(bLeft60.peakJumpHeight > 3.2, `Bot must jump cleanly on Left-offset ramp, got peak=${bLeft60.peakJumpHeight.toFixed(2)}`);
  assert.ok(bRight60.peakJumpHeight > 3.2, `Bot must jump cleanly on Right-offset ramp, got peak=${bRight60.peakJumpHeight.toFixed(2)}`);
  assert.equal(bLeft60.isAirborne, false);
  assert.equal(bRight60.isAirborne, false);
  assert.ok(Math.abs(bRight30.peakJumpHeight - bRight60.peakJumpHeight) < 0.25, '30 vs 60 FPS offset-ramp bot jump diverged');
  assert.ok(Math.abs(bRight144.peakJumpHeight - bRight60.peakJumpHeight) < 0.12, '144 vs 60 FPS offset-ramp bot jump diverged');
});

/**
 * Pure-JS straight track fixture with a boost pad from z = -15 to z = -31 (and optional ramp after it).
 */
function createStraightBoostTrack(padOffset = 0, withRampAfter = false) {
  const length = 400;
  const padLen = CONFIG.boostPads.length;
  const padStartT = 15 / length;
  const padSpanT = padLen / length;
  const padHalfW = CONFIG.roadHalfWidth * CONFIG.boostPads.widthFraction;

  const rampLen = CONFIG.ramps.length;
  const rampHeight = CONFIG.ramps.height;
  const rampStartT = 70 / length;
  const rampSpanT = rampLen / length;
  const rampHalfW = CONFIG.roadHalfWidth * CONFIG.ramps.widthFraction;

  return {
    length,
    roadHalfWidth: CONFIG.roadHalfWidth,
    curbWidth: CONFIG.curbWidth,
    boostPads: [{ id: 0, tStart: padStartT, spanT: padSpanT, length: padLen, halfWidth: padHalfW, lateralOffset: padOffset }],
    projectPointNear(x, z, _hintT, out) {
      const dist = -z;
      out.t = ((dist / length) % 1 + 1) % 1;
      out.lateralDist = x;
      out.tanX = 0;
      out.tanZ = -1;
      return out;
    },
    sampleBoostPad(t, lateralDist, out) {
      out.onBoost = false;
      out.padId = -1;
      out.u = 0;
      if (Math.abs(lateralDist - padOffset) > padHalfW) return out;
      const dt = t - padStartT;
      if (dt >= 0 && dt <= padSpanT) {
        out.onBoost = true;
        out.padId = 0;
        out.u = dt / padSpanT;
      }
      return out;
    },
    sampleRamp: withRampAfter
      ? (t, lateralDist, out) => {
          out.onRamp = false;
          out.rampId = -1;
          out.u = 0;
          out.height = 0;
          out.slope = 0;
          if (Math.abs(lateralDist) > rampHalfW) return out;
          const dt = t - rampStartT;
          if (dt >= 0 && dt <= rampSpanT) {
            const u = dt / rampSpanT;
            out.onRamp = true;
            out.rampId = 0;
            out.u = u;
            out.height = evaluateRampHeight(u, rampHeight);
            out.slope = evaluateRampSlope(u, rampHeight, rampLen);
          }
          return out;
        }
      : undefined,
  };
}

// ---------------------------------------------------------
// 31. STAGE 7 — BOOST ACTIVATION, SINGLE-CROSSING & DIRECTIONAL CHECK
// ---------------------------------------------------------
runTest('Stage 7: boost pad activates once per forward crossing, never auto-jumps, and ignores wrong-way', () => {
  const track = createStraightBoostTrack(0);
  const dt = 1 / 60;

  // 1. Forward crossing activates strictly once, never auto-jumps
  const s = createPlayerState();
  s.z = -10;
  s.speed = 28;
  s.vz = -28;
  for (let i = 0; i < 60; i += 1) {
    stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, track, proj, false);
    assert.equal(s.isAirborne, false, 'Boost pad must never auto-jump the car');
  }
  assert.equal(s.boostTriggerCount, 1, `Single pad crossing must trigger exactly once, got ${s.boostTriggerCount}`);
  assert.ok(s.boostTimer > 0.2, `Boost should remain active after crossing, got timer=${s.boostTimer.toFixed(2)}`);

  // 2. Wrong-way crossing (yaw = PI, moving +Z across pad) must NOT activate boost
  const sWrong = createPlayerState();
  sWrong.z = -35;
  sWrong.yaw = Math.PI;
  sWrong.speed = 28;
  sWrong.vz = 28;
  for (let i = 0; i < 50; i += 1) {
    stepPlayerPhysics(sWrong, { accel: true, brake: false, steer: 0 }, dt, track, proj, false);
  }
  assert.equal(sWrong.boostTriggerCount, 0, `Wrong-way crossing must not trigger boost, got ${sWrong.boostTriggerCount}`);

  // 3. Reset clears boost state cleanly
  resetBoostState(s);
  assert.equal(s.boostTimer, 0);
  assert.equal(s.boostTriggerCount, 0);
});

// ---------------------------------------------------------
// 32. STAGE 7 — BOOST SPEED CEILING, SMOOTH RETURN, BRAKE OVERRIDE & FPS
// ---------------------------------------------------------
runTest('Stage 7: boost accelerates cleanly to bounded cap, winds down smoothly, obeys brake, and is FPS-independent', () => {
  const track = createStraightBoostTrack(0);
  const baseMax = CONFIG.maxSpeed;
  const expectedCap = baseMax + CONFIG.player.boostSpeedBonus;

  const runBoostCurve = (fps) => {
    const dt = 1 / fps;
    const s = createPlayerState();
    s.z = -10;
    s.speed = baseMax;
    s.vz = -baseMax;
    let peakSpeed = 0;
    const steps = Math.round(3.2 * fps);
    for (let i = 0; i < steps; i += 1) {
      stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, track, proj, false);
      if (s.speed > peakSpeed) peakSpeed = s.speed;
      assert.ok(s.speed <= expectedCap + 1e-4, `Boost speed exceeded cap: ${s.speed.toFixed(2)} > ${expectedCap}`);
    }
    return { peakSpeed, finalSpeed: s.speed };
  };

  const c30 = runBoostCurve(30);
  const c60 = runBoostCurve(60);
  const c144 = runBoostCurve(144);

  assert.equal(CONFIG.maxSpeed, baseMax, 'Normal CONFIG.maxSpeed must never be mutated');
  assert.equal(CONFIG.player.boostAccel, 44.0, 'Expected stronger boostAccel 44.0');
  assert.equal(CONFIG.player.boostSpeedBonus, 15.0, 'Expected boostSpeedBonus 15.0 (59.0u/s cap)');
  assert.equal(CONFIG.camera.boostFovBonus, 8.0, 'Expected boostFovBonus +8.0 deg');
  assert.ok(c60.peakSpeed > baseMax + 12, `Stronger boost must surge well past normal top speed, got peak=${c60.peakSpeed.toFixed(2)}`);
  assert.ok(Math.abs(c60.finalSpeed - baseMax) < 0.5, `Speed must return smoothly to normal maxSpeed after boost, got ${c60.finalSpeed.toFixed(2)}`);
  assert.ok(Math.abs(c30.peakSpeed - c60.peakSpeed) < 0.8, `30 vs 60 FPS boost peak diverged: ${c30.peakSpeed.toFixed(2)} vs ${c60.peakSpeed.toFixed(2)}`);
  assert.ok(Math.abs(c144.peakSpeed - c60.peakSpeed) < 0.4, `144 vs 60 FPS boost peak diverged: ${c144.peakSpeed.toFixed(2)} vs ${c60.peakSpeed.toFixed(2)}`);

  // Braking during active boost must still decelerate strongly
  const sBrake = createPlayerState();
  sBrake.speed = expectedCap;
  sBrake.vz = -expectedCap;
  sBrake.boostTimer = 1.2;
  for (let i = 0; i < 30; i += 1) {
    stepPlayerPhysics(sBrake, { accel: false, brake: true, steer: 0 }, 1 / 60, null, proj, false);
  }
  assert.ok(sBrake.speed < expectedCap - 16, `Braking during boost must remain effective, got ${sBrake.speed.toFixed(2)}`);
});

// ---------------------------------------------------------
// 33. STAGE 7 — BOOST + DRIFT CONTROLLABILITY & BOOST-INTO-RAMP
// ---------------------------------------------------------
runTest('Stage 7: boost stays controllable while drifting and carries extra speed into a taller ramp jump', () => {
  const dt = 1 / 60;

  // 1. Boost while steering/drifting stays bounded & controllable
  const sDrift = createPlayerState();
  sDrift.speed = CONFIG.maxSpeed;
  sDrift.vz = -CONFIG.maxSpeed;
  sDrift.boostTimer = 1.2;
  for (let i = 0; i < 45; i += 1) {
    stepPlayerPhysics(sDrift, { accel: true, brake: false, steer: 1 }, dt, null, proj, false);
    assert.ok(Number.isFinite(sDrift.x) && Number.isFinite(sDrift.lateralSpeed));
  }
  assert.ok(Math.abs(sDrift.lateralSpeed) <= Math.abs(sDrift.speed) * CONFIG.player.maxSlipRatio + 0.2, 'Boost drift slip stayed bounded');

  // 2. Boost before a ramp yields a higher jump than normal top-speed approach
  const comboTrack = createStraightBoostTrack(0, true);
  const runRampRun = (startX) => {
    const s = createPlayerState();
    s.x = startX;
    s.z = -10;
    s.speed = CONFIG.maxSpeed;
    s.vz = -CONFIG.maxSpeed;
    for (let i = 0; i < 180; i += 1) {
      stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, comboTrack, proj, false);
    }
    return s.peakJumpHeight;
  };

  // Both hit the ramp (halfW = 7.425), only x=0 hits the boost pad (halfW = 4.62), x=6 misses boost pad but hits ramp
  const boostedPeak = runRampRun(0);
  const normalPeak = runRampRun(6.0);
  assert.ok(boostedPeak > normalPeak + 0.35, `Boost before ramp should jump higher (${boostedPeak.toFixed(2)} vs ${normalPeak.toFixed(2)})`);
});

// ---------------------------------------------------------
// 34. STAGE 7 — AI BOOST DETECTION, OFFSET TARGETING & COOLDOWN
// ---------------------------------------------------------
runTest('Stage 7: AI gradually targets reachable offset boost strips, activates once, and returns to normal speed', () => {
  const track = createStraightBoostTrack(6.5);
  const pad = track.boostPads[0];
  const dt = 1 / 60;

  // 1. Gradual targeting for nearby lane; far opposite lane ignored (no abrupt cross-road swerve)
  const nearMid = computeBotBoostTargetLane(2.5, pad, 24);
  const nearClose = computeBotBoostTargetLane(2.5, pad, 8);
  assert.ok(nearMid > 2.5 && nearClose > nearMid, `AI should blend gradually toward boost pad (24u=${nearMid.toFixed(2)}, 8u=${nearClose.toFixed(2)})`);
  assert.ok(Math.abs(nearClose - pad.lateralOffset) <= pad.halfWidth - 1.0, 'AI aligned cleanly onto boost strip');
  assert.equal(computeBotBoostTargetLane(-8.0, pad, 8), -8.0, 'Far opposite-lane bot must not swerve across road for boost');

  // 2. Bot crosses boost pad once, gains bounded bonus, then returns smoothly to normal
  const bot = { t: 0, progress: 0, lateralOffset: 6.5, prevLateral: 6.5, speed: 36, maxSpeed: 38 };
  resetBotAirborneState(bot);
  resetBotBoostState(bot);

  let maxBonus = 0;
  for (let i = 0; i < 150; i += 1) {
    bot.progress += (bot.speed * dt) / track.length;
    bot.t = ((bot.progress % 1) + 1) % 1;
    const bonus = stepBotBoostPhysics(bot, track, dt);
    if (bonus > maxBonus) maxBonus = bonus;
    const target = bot.maxSpeed + bonus;
    if (bot.speed < target) bot.speed = Math.min(target, bot.speed + (bonus > 0 ? CONFIG.player.boostAccel * 0.9 : 20) * dt);
    else if (bot.speed > target) bot.speed = Math.max(target, bot.speed - CONFIG.player.boostReturnDecel * dt);
  }

  assert.equal(bot.boostTriggerCount, 1, `AI bot must activate pad strictly once, got ${bot.boostTriggerCount}`);
  assert.ok(maxBonus > 5, `AI bot must receive meaningful boost bonus, got ${maxBonus}`);
  assert.equal(bot.boostTimer, 0, 'AI boost timer must expire cleanly');
  assert.ok(Math.abs(bot.speed - bot.maxSpeed) < 0.5, `AI bot must return smoothly to normal maxSpeed, got ${bot.speed.toFixed(2)}`);
});

// ---------------------------------------------------------
// 35. STAGE 7.5 — DYNAMIC CAMERA MOTION, BOUNDS, DRIFT & RESET
// ---------------------------------------------------------
runTest('Stage 7.5: dynamic camera responds smoothly to accel/brake/corner/drift, stays bounded, scales in hood & resets cleanly', () => {
  const dt = 1 / 60;
  const d = CONFIG.camera.dynamic;

  // 1. Acceleration pulls camera subtly backward (+Z), braking pushes subtly forward (-Z)
  const dynAccel = createCameraDynamicState();
  const pAccel = createPlayerState();
  pAccel.speed = 24;
  pAccel.weightLong = -0.8; // accelerating
  for (let i = 0; i < 35; i += 1) {
    stepCameraDynamicMotion(dynAccel, pAccel, 'chase', dt);
  }
  assert.ok(dynAccel.offsetZ > 0.15 && dynAccel.offsetZ <= d.maxLongBack + 1e-6, `Accel should pull camera back within bounds, got ${dynAccel.offsetZ.toFixed(3)}`);

  const dynBrake = createCameraDynamicState();
  const pBrake = createPlayerState();
  pBrake.speed = 12;
  pBrake.weightLong = 0.9; // braking
  for (let i = 0; i < 35; i += 1) {
    stepCameraDynamicMotion(dynBrake, pBrake, 'chase', dt);
  }
  assert.ok(dynBrake.offsetZ < -0.10 && dynBrake.offsetZ >= -d.maxLongForward - 1e-6, `Brake should shift camera forward within bounds, got ${dynBrake.offsetZ.toFixed(3)}`);

  // 2. Cornering & drift lateral response: exact L/R symmetry, zero at standstill, strictly bounded
  const dynIdle = createCameraDynamicState();
  const pIdle = createPlayerState();
  pIdle.steerValue = 1; // standstill steer only -> zero actual cornering force
  for (let i = 0; i < 30; i += 1) stepCameraDynamicMotion(dynIdle, pIdle, 'chase', dt);
  assert.equal(dynIdle.offsetX, 0, 'Standstill steering must produce 0 lateral camera shift');

  const dynR = createCameraDynamicState();
  const dynL = createCameraDynamicState();
  const pR = createPlayerState();
  const pL = createPlayerState();
  pR.speed = pL.speed = 40;
  pR.weightLat = 0.85; pR.lateralSpeed = -9; pR.slideFactor = 0.8;
  pL.weightLat = -0.85; pL.lateralSpeed = 9; pL.slideFactor = 0.8;
  for (let i = 0; i < 45; i += 1) {
    stepCameraDynamicMotion(dynR, pR, 'chase', dt);
    stepCameraDynamicMotion(dynL, pL, 'chase', dt);
  }
  assert.ok(Math.abs(dynR.offsetX + dynL.offsetX) < 1e-6, 'L/R lateral camera shift must be symmetrical');
  assert.ok(Math.abs(dynR.extraRoll + dynL.extraRoll) < 1e-6, 'L/R corner lean must be symmetrical');
  assert.ok(dynR.offsetX < -0.3 && Math.abs(dynR.offsetX) <= d.maxLateral + 1e-6, `Drift lateral shift out of bounds: ${dynR.offsetX.toFixed(3)}`);
  assert.ok(Math.abs(dynR.extraRoll) <= d.cornerLean + 1e-6, `Corner lean exceeded bound: ${dynR.extraRoll.toFixed(4)}`);

  // 3. Hood mode keeps offsets strictly restrained
  const dynHood = createCameraDynamicState();
  for (let i = 0; i < 45; i += 1) stepCameraDynamicMotion(dynHood, pR, 'hood', dt);
  assert.ok(Math.abs(dynHood.offsetX) <= d.maxLateral * d.hoodScale + 1e-6, `Hood offsetX exceeded bound: ${dynHood.offsetX.toFixed(4)}`);

  // 4. Settling back to rest produces zero residual accumulation; reset zeroes immediately
  const pRest = createPlayerState();
  for (let i = 0; i < 120; i += 1) stepCameraDynamicMotion(dynR, pRest, 'chase', dt);
  assert.ok(Math.abs(dynR.offsetX) < 0.002 && Math.abs(dynR.offsetZ) < 0.002 && Math.abs(dynR.extraRoll) < 0.001, 'Dynamic offsets must settle cleanly to 0 at rest');

  dynAccel.offsetX = 0.5; dynAccel.offsetZ = 0.6; dynAccel.extraRoll = 0.01;
  resetCameraDynamicState(dynAccel);
  assert.equal(dynAccel.offsetX, 0);
  assert.equal(dynAccel.offsetZ, 0);
  assert.equal(dynAccel.extraRoll, 0);
});

// ---------------------------------------------------------
// 36. STAGE 7.5 — CAMERA RIG INTEGRATION, BOOST FOV, SHAKE & FPS CONSISTENCY
// ---------------------------------------------------------
runTest('Stage 7.5: CameraRig preserves Chase/Hood, Boost +8 FOV, impact/landing shakes & 30/60/144 FPS consistency', () => {
  const cam = new THREE.PerspectiveCamera(CONFIG.camera.baseFov, 16 / 9, 0.2, 850);
  const rig = new CameraRig(cam);

  // 1. Boost FOV surge + return works in Chase mode without clipping ground
  const p = createPlayerState();
  p.speed = CONFIG.maxSpeed;
  p.boostTimer = 1.2;
  for (let i = 0; i < 60; i += 1) {
    rig.update(1 / 60, p, 'chase');
    assert.ok(cam.position.y > 1.0, `Chase camera clipped too low: y=${cam.position.y.toFixed(2)}`);
  }
  assert.ok(cam.fov > CONFIG.camera.baseFov + CONFIG.camera.maxFovBoost + 6.5, `Boost FOV surge must remain active, got ${cam.fov.toFixed(2)}`);

  p.boostTimer = 0;
  for (let i = 0; i < 90; i += 1) rig.update(1 / 60, p, 'chase');
  assert.ok(Math.abs(cam.fov - (CONFIG.camera.baseFov + CONFIG.camera.maxFovBoost)) < 0.5, `FOV must return cleanly after boost, got ${cam.fov.toFixed(2)}`);

  // 2. Hood mode + collision/landing shake still work cleanly
  rig.setMode('hood');
  rig.triggerShake(0.25, 0.2);
  rig.update(1 / 60, p, 'hood');
  assert.ok(Number.isFinite(cam.position.x) && cam.position.y > 0.5, 'Hood camera with shake must stay valid & above road');

  // 3. Cross-FPS dynamic offset consistency (30 / 60 / 144 FPS)
  const runDynFps = (fps) => {
    const dyn = createCameraDynamicState();
    const st = createPlayerState();
    st.speed = 38;
    st.weightLong = -0.6;
    st.weightLat = 0.7;
    st.lateralSpeed = -7;
    st.slideFactor = 0.6;
    const steps = Math.round(0.4 * fps);
    for (let i = 0; i < steps; i += 1) stepCameraDynamicMotion(dyn, st, 'chase', 1 / fps);
    return dyn;
  };
  const f30 = runDynFps(30);
  const f60 = runDynFps(60);
  const f144 = runDynFps(144);
  assert.ok(Math.abs(f30.offsetZ - f60.offsetZ) < 0.01 && Math.abs(f144.offsetZ - f60.offsetZ) < 0.01, 'Dynamic offsetZ must be FPS-independent');
  assert.ok(Math.abs(f30.offsetX - f60.offsetX) < 0.01 && Math.abs(f144.offsetX - f60.offsetX) < 0.01, 'Dynamic offsetX must be FPS-independent');
});

/**
 * Pure-JS 320-segment closed circular track matching `buildTrack()`'s EXACT windowed
 * `projectPointNear` (+-28 segs around hintT) + `projectPointGlobal` semantics.
 */
function createWindowedCircularTrack(radius = 160) {
  const segCount = CONFIG.trackSamples;
  const length = 2 * Math.PI * radius;
  const wrapT = (t) => ((t % 1) + 1) % 1;
  const sx = new Float32Array(segCount);
  const sz = new Float32Array(segCount);
  const stx = new Float32Array(segCount);
  const stz = new Float32Array(segCount);
  const slx = new Float32Array(segCount);
  const slz = new Float32Array(segCount);

  for (let i = 0; i < segCount; i += 1) {
    const a = (i / segCount) * Math.PI * 2;
    const cosA = Math.cos(a);
    const sinA = Math.sin(a);
    sx[i] = cosA * radius;
    sz[i] = -sinA * radius;
    stx[i] = -sinA;
    stz[i] = -cosA;
    slx[i] = cosA;
    slz[i] = -sinA;
  }

  function projectRange(x, z, startIdx, count, out) {
    let bestIdx = ((startIdx % segCount) + segCount) % segCount;
    let bestFrac = 0;
    let bestDSq = Infinity;
    let bestPX = 0;
    let bestPZ = 0;
    for (let step = 0; step < count; step += 1) {
      const i = (((startIdx + step) % segCount) + segCount) % segCount;
      const j = (i + 1) % segCount;
      const ax = sx[i]; const az = sz[i];
      const abx = sx[j] - ax; const abz = sz[j] - az;
      const abLenSq = abx * abx + abz * abz;
      let u = abLenSq > 1e-8 ? ((x - ax) * abx + (z - az) * abz) / abLenSq : 0;
      if (u < 0) u = 0; else if (u > 1) u = 1;
      const px = ax + abx * u; const pz = az + abz * u;
      const dx = x - px; const dz = z - pz;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDSq) {
        bestDSq = dSq; bestIdx = i; bestFrac = u; bestPX = px; bestPZ = pz;
      }
    }
    out.t = wrapT((bestIdx + bestFrac) / segCount);
    out.lateralDist = (x - bestPX) * slx[bestIdx] + (z - bestPZ) * slz[bestIdx];
    out.tanX = stx[bestIdx];
    out.tanZ = stz[bestIdx];
    return out;
  }

  return {
    length,
    roadHalfWidth: CONFIG.roadHalfWidth,
    curbWidth: CONFIG.curbWidth,
    getPointAt(t, out) {
      const a = wrapT(t) * Math.PI * 2;
      out.set(Math.cos(a) * radius, 0, -Math.sin(a) * radius);
      return out;
    },
    getTangentAt(t, out) {
      const a = wrapT(t) * Math.PI * 2;
      out.set(-Math.sin(a), 0, -Math.cos(a));
      return out;
    },
    projectPointNear(x, z, hintT, out) {
      const centerIdx = Math.floor(wrapT(hintT) * segCount) % segCount;
      return projectRange(x, z, centerIdx - 28, 57, out);
    },
    projectPointGlobal(x, z, out) {
      return projectRange(x, z, 0, segCount, out);
    },
  };
}

// ---------------------------------------------------------
// 37. BUGFIX A — WRONG-WAY DETECTION, HYSTERESIS & OFF-ROAD RECOVERY
// ---------------------------------------------------------
runTest('Bugfix A: wrong-way recovers after cutting across grass to opposite road, avoids flicker & still catches wrong-way', () => {
  const track = createWindowedCircularTrack(160);
  const dt = 1 / 60;

  // 1. Hysteresis unit check: enters < -0.45, holds in [-0.45, -0.25], clears > -0.25 or low speed
  assert.equal(evaluateWrongWay(false, 20, 0.9), false);
  assert.equal(evaluateWrongWay(false, 20, -0.40), false, 'Should not flicker into wrong-way above -0.45');
  assert.equal(evaluateWrongWay(false, 20, -0.50), true, 'Genuinely opposite heading triggers wrong-way');
  assert.equal(evaluateWrongWay(true, 20, -0.35), true, 'Hysteresis prevents flickering near -0.45');
  assert.equal(evaluateWrongWay(true, 20, -0.20), false, 'Turning back toward forward clears wrong-way');
  assert.equal(evaluateWrongWay(true, 1.0, -0.90), false, 'Slowing to near stop clears wrong-way');

  // 2. Start on road at t=0 (160, 0) facing forward (-Z, yaw=0) -> NOT wrong way
  const s = createPlayerState();
  s.x = 160; s.z = 0; s.yaw = 0; s.speed = 25; s.vz = -25; s.t = 0; s.progress = 0;
  stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, track, proj, false);
  assert.equal(s.isWrongWay, false, 'Driving forward on road must not show WRONG WAY');

  // 3. Drive across infield grass to opposite side of track (-160, 0) where true tangent is +Z (yaw = PI)
  //    Old stale t=0 had tangent -Z (180 deg opposite!). Driving forward (+Z) on rejoined road MUST NOT stick wrong-way!
  const prevProgress = s.progress;
  s.x = -160;
  s.z = 0;
  s.yaw = Math.PI; // facing +Z = exact correct forward tangent at t=0.5!
  s.speed = 25;
  s.vx = 0;
  s.vz = 25;
  s.isWrongWay = true; // simulate having been marked wrong-way while crossing infield
  for (let i = 0; i < 10; i += 1) {
    stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, track, proj, false);
  }
  assert.equal(s.isWrongWay, false, 'Rejoining opposite road in correct direction must clear WRONG WAY');
  assert.ok(Math.abs(s.t - 0.5) < 0.05, `state.t must resync to rejoined road (~0.5), got ${s.t.toFixed(3)}`);
  assert.ok(s.progress < prevProgress + 0.1, `Infield shortcut must NOT skip lap progress (progress=${s.progress.toFixed(3)})`);

  // 4. Driving genuinely backwards on the rejoined road (yaw = 0, moving -Z against +Z tangent) triggers WRONG WAY
  s.yaw = 0; s.speed = 20; s.vx = 0; s.vz = -20;
  stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, track, proj, false);
  assert.equal(s.isWrongWay, true, 'Driving genuinely against track direction must trigger WRONG WAY');
});

// ---------------------------------------------------------
// 38. BUGFIX B — OFF-ROAD GRASS PENALTY CLEANUP ON ROAD RE-ENTRY
// ---------------------------------------------------------
runTest('Bugfix B: grass penalty clears cleanly after cutting across grass to another road section & repeated transitions', () => {
  const track = createWindowedCircularTrack(160);
  const dt = 1 / 60;

  // 1. Start at t=0, drive into infield grass -> off-road penalty activates
  const s = createPlayerState();
  s.x = 120; s.z = 0; s.yaw = 0; s.speed = 30; s.vz = -30; s.t = 0;
  for (let i = 0; i < 45; i += 1) {
    stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, track, proj, false);
  }
  assert.equal(s.surfaceType, 'grass', 'Infield position must classify as grass');
  assert.equal(s.offRoadFactor, 1, 'Grass must set offRoadFactor = 1');
  assert.ok(s.speed < CONFIG.maxSpeed * 0.6, `Grass slowdown must apply off-road, got ${s.speed.toFixed(2)}`);

  // 2. Rejoin road on the OPPOSITE side of the track (-160, 0, facing +Z = yaw PI) while state.t is still near 0!
  s.x = -160; s.z = 0; s.yaw = Math.PI; s.vx = 0; s.vz = s.speed;
  stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, track, proj, false);
  assert.equal(s.surfaceType, 'asphalt', `Rejoining road must immediately classify as asphalt, got ${s.surfaceType}`);
  assert.equal(s.offRoadFactor, 0, `Rejoining road must clear offRoadFactor to 0, got ${s.offRoadFactor}`);
  assert.equal(s.isOffRoad, false, 'isOffRoad must clear on road re-entry');

  // 3. Accelerate on rejoined road: surfaceBlend settles to 0 and car recovers full road speed (> 40 u/s)
  for (let i = 0; i < 180; i += 1) {
    // Keep car following the circular road tangent cleanly
    const ang = Math.atan2(-s.z, s.x);
    s.x = Math.cos(ang) * 160;
    s.z = -Math.sin(ang) * 160;
    s.yaw = Math.atan2(Math.sin(ang), Math.cos(ang));
    s.vx = -Math.sin(s.yaw) * s.speed;
    s.vz = -Math.cos(s.yaw) * s.speed;
    stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, dt, track, proj, false);
  }
  assert.ok(s.surfaceBlend < 0.01, `surfaceBlend must fully recover to 0 on road, got ${s.surfaceBlend.toFixed(4)}`);
  assert.ok(s.speed > CONFIG.maxSpeed * 0.96, `Full road top speed must recover after grass re-entry, got ${s.speed.toFixed(2)}`);

  // 4. Curb zone still works properly
  const curbLat = CONFIG.roadHalfWidth + CONFIG.curbWidth * 0.5;
  assert.equal(classifySurface(computeOffRoadFactor(curbLat)), 'curb');
});

// ---------------------------------------------------------
// 39. OFF-ROAD BOUNDARY — BOTH SIDES, PERMITTED CUTS & SAFE RECOVERY
// ---------------------------------------------------------
runTest('Off-road boundary: permits short grass cuts, recovers beyond limit on both L/R sides without lap exploit', () => {
  const track = createWindowedCircularTrack(160);
  const dt = 1 / 60;
  const maxAllowed = computeOffRoadBoundaryLimit(CONFIG.roadHalfWidth, CONFIG.curbWidth);

  // 1. Short grass corner-cut (~8u past curb, well inside boundary): stays penalized, NO recovery
  const sCut = createPlayerState();
  sCut.x = 160 - (CONFIG.roadHalfWidth + CONFIG.curbWidth + 8);
  sCut.z = 0;
  sCut.yaw = 0;
  sCut.speed = 24;
  sCut.vz = -24;
  sCut.t = 0;
  for (let i = 0; i < 15; i += 1) {
    stepPlayerPhysics(sCut, { accel: true, brake: false, steer: 0 }, dt, track, proj, false);
  }
  assert.equal(sCut.recoveryCount, 0, 'Short grass excursion must NOT trigger recovery');
  assert.equal(sCut.surfaceType, 'grass', 'Short grass excursion must still apply grass surface');

  // 2. Exceed outer boundary on RIGHT/OUTSIDE of curve (radius + maxAllowed + 6) -> triggers clean recovery
  const sOut = createPlayerState();
  sOut.x = 160 + maxAllowed + 6;
  sOut.z = 0;
  sOut.yaw = Math.PI; // facing wrong way off-road
  sOut.speed = 20;
  sOut.vz = 20;
  sOut.t = 0;
  sOut.progress = 0.05;
  sOut.isWrongWay = true;
  for (let i = 0; i < 30; i += 1) {
    stepPlayerPhysics(sOut, { accel: true, brake: false, steer: 0 }, dt, track, proj, false);
  }
  assert.equal(sOut.recoveryCount, 1, `Outside-edge escape must trigger recovery once, got ${sOut.recoveryCount}`);
  assert.ok(Math.abs(sOut.lateralDist) < CONFIG.roadHalfWidth, `Recovered car must be on asphalt, got lat=${sOut.lateralDist.toFixed(2)}`);
  assert.equal(sOut.surfaceType, 'asphalt', 'Recovered car must have asphalt surface');
  assert.equal(sOut.offRoadFactor, 0);
  assert.equal(sOut.surfaceBlend, 0);
  assert.equal(sOut.isOffRoad, false);
  assert.equal(sOut.isWrongWay, false, 'Recovery must clear wrong-way and align forward');
  assert.ok(sOut.speed <= CONFIG.player.offRoadRecoveryMaxSpeed + 2.0, `Recovered speed must be controlled, got ${sOut.speed.toFixed(2)}`);

  // 3. Exceed outer boundary on LEFT/INSIDE of curve (radius - maxAllowed - 18) -> triggers recovery & NO progress skip
  const sIn = createPlayerState();
  sIn.x = -(160 - (maxAllowed + 18)); // deep inside near opposite side t=0.5 while state.t=0!
  sIn.z = 0;
  sIn.yaw = 0;
  sIn.speed = 18;
  sIn.vz = -18;
  sIn.t = 0;
  sIn.progress = 0.05;
  const initProg = sIn.progress;
  stepPlayerPhysics(sIn, { accel: true, brake: false, steer: 0 }, dt, track, proj, false);
  assert.equal(sIn.recoveryCount, 1, 'Inside-edge deep escape must trigger recovery');
  assert.ok(sIn.progress <= initProg + 0.02, `Recovery must NOT grant free lap/race progress (prog=${sIn.progress.toFixed(3)})`);
  assert.equal(sIn.isWrongWay, false);

  // 4. Immediate follow-up frames during cooldown must not double-trigger
  for (let i = 0; i < 15; i += 1) {
    stepPlayerPhysics(sIn, { accel: true, brake: false, steer: 0 }, dt, track, proj, false);
  }
  assert.equal(sIn.recoveryCount, 1, 'Recovery must not flicker or re-trigger repeatedly');
});

// ---------------------------------------------------------
// 40. OFF-ROAD RECOVERY — OBSTACLE AVOIDANCE & RESTART CLEANUP
// ---------------------------------------------------------
runTest('Off-road recovery avoids spawning inside ramps/boost pads and resetRecoveryState clears cleanly', () => {
  const track = createWindowedCircularTrack(160);
  // Add a center ramp covering lateralDist in [-7, +7] at t = 0.25
  track.sampleRamp = (t, lat, out) => {
    out.onRamp = Math.abs(t - 0.25) < 0.05 && Math.abs(lat) <= 7.0;
    out.rampId = out.onRamp ? 0 : -1;
    out.u = 0.5;
    out.height = out.onRamp ? 1.0 : 0;
    out.slope = out.onRamp ? 0.1 : 0;
    return out;
  };

  const s = createPlayerState();
  s.speed = 30;
  recoverPlayerToTrack(s, track, 0.25, proj);
  assert.ok(Math.abs(s.lateralDist) > 7.0 && Math.abs(s.lateralDist) < CONFIG.roadHalfWidth, `Recovery should dodge center ramp onto open asphalt lane, got lat=${s.lateralDist.toFixed(2)}`);
  assert.equal(s.isAirborne, false);
  assert.equal(s.offRoadFactor, 0);

  resetRecoveryState(s);
  assert.equal(s.outOfBoundsTimer, 0);
  assert.equal(s.recoveryCooldown, 0);
  assert.equal(s.recoveryCount, 0);
});

// ---------------------------------------------------------
// 41. RAMP SIDE COLLISION (LEFT/RIGHT), LATERAL CROSSING & REVERSE/BACK WALL
// ---------------------------------------------------------
runTest('Ramp bugfix: left/right side impacts collide without launching; lateral crossing & reverse/back wall never launch', () => {
  const rampTrack = createStraightRampTrack(0);
  const rampHalfW = CONFIG.roadHalfWidth * CONFIG.ramps.widthFraction; // 7.425
  const dt = 1 / 60;

  // 1. Left-side approach straight into raised ramp side skirt (z = -32 -> u = 0.67, h ~ 1.33u)
  const sLeft = createPlayerState();
  sLeft.x = -(rampHalfW + 0.5);
  sLeft.z = -32;
  sLeft.t = 32 / rampTrack.length;
  sLeft.yaw = -Math.PI / 2; // facing +X (directly into left side of ramp)
  sLeft.speed = 26;
  sLeft.vx = 26;
  sLeft.vz = 0;
  let leftHit = false;
  for (let i = 0; i < 20; i += 1) {
    stepPlayerPhysics(sLeft, { accel: true, brake: false, steer: 0 }, dt, rampTrack, proj, false);
    assert.equal(sLeft.isAirborne, false, 'Left-side ramp impact must never launch airborne');
    assert.equal(sLeft.vy, 0, 'Left-side ramp impact must never produce upward velocity');
    if (sLeft.lastRampImpactSeverity > 0.1) leftHit = true;
  }
  assert.equal(leftHit, true, 'Left-side approach must register a physical side-wall collision');
  assert.ok(sLeft.x <= -rampHalfW + 0.05, `Car must not pass through left side of ramp (x=${sLeft.x.toFixed(2)})`);

  // 2. Right-side approach straight into raised ramp side skirt (z = -32 -> u = 0.67)
  const sRight = createPlayerState();
  sRight.x = rampHalfW + 0.5;
  sRight.z = -32;
  sRight.t = 32 / rampTrack.length;
  sRight.yaw = Math.PI / 2; // facing -X (directly into right side of ramp)
  sRight.speed = 26;
  sRight.vx = -26;
  sRight.vz = 0;
  let rightHit = false;
  for (let i = 0; i < 20; i += 1) {
    stepPlayerPhysics(sRight, { accel: true, brake: false, steer: 0 }, dt, rampTrack, proj, false);
    assert.equal(sRight.isAirborne, false, 'Right-side ramp impact must never launch airborne');
    assert.equal(sRight.vy, 0, 'Right-side ramp impact must never produce upward velocity');
    if (sRight.lastRampImpactSeverity > 0.1) rightHit = true;
  }
  assert.equal(rightHit, true, 'Right-side approach must register a physical side-wall collision');
  assert.ok(sRight.x >= rampHalfW - 0.05, `Car must not pass through right side of ramp (x=${sRight.x.toFixed(2)})`);

  // 3. Lateral perpendicular crossing across low front entry (z = -22 -> u = 0.11, h ~ 0.05u) -> stays grounded, no launch
  const sCross = createPlayerState();
  sCross.x = -(rampHalfW + 1);
  sCross.z = -22;
  sCross.t = 22 / rampTrack.length;
  sCross.yaw = -Math.PI / 2; // moving +X perpendicular to ramp
  sCross.speed = 24;
  sCross.vx = 24;
  sCross.vz = 0;
  for (let i = 0; i < 45; i += 1) {
    stepPlayerPhysics(sCross, { accel: true, brake: false, steer: 0 }, dt, rampTrack, proj, false);
    assert.equal(sCross.isAirborne, false, 'Perpendicular lateral crossing must not launch');
    assert.equal(sCross.vy, 0);
  }

  // 4. Reverse / takeoff-end approach (z = -38.5 -> moving +Z into back wall at z = -38) -> blocked, no launch
  const sBack = createPlayerState();
  sBack.x = 0;
  sBack.z = -38.5;
  sBack.t = 38.5 / rampTrack.length;
  sBack.yaw = Math.PI; // facing +Z (wrong-way into back wall)
  sBack.speed = 25;
  sBack.vx = 0;
  sBack.vz = 25;
  let backHit = false;
  for (let i = 0; i < 20; i += 1) {
    stepPlayerPhysics(sBack, { accel: true, brake: false, steer: 0 }, dt, rampTrack, proj, false);
    assert.equal(sBack.isAirborne, false, 'Takeoff-end/back-wall impact must never launch');
    assert.equal(sBack.vy, 0);
    if (sBack.lastRampImpactSeverity > 0.1) backHit = true;
  }
  assert.equal(backHit, true, 'Approaching from takeoff end must collide with back wall');
  assert.ok(sBack.z <= -37.8, `Car must not pass through ramp back wall (z=${sBack.z.toFixed(2)})`);

  // 5. Reverse gear backing onto low front entry -> stays grounded, no forward launch
  const sRev = createPlayerState();
  sRev.x = 0;
  sRev.z = -18;
  sRev.t = 18 / rampTrack.length;
  sRev.yaw = Math.PI; // nose pointing +Z, reversing along -Z
  sRev.speed = -10;
  sRev.vz = -10;
  for (let i = 0; i < 30; i += 1) {
    stepPlayerPhysics(sRev, { accel: false, brake: true, steer: 0 }, dt, rampTrack, proj, false);
    assert.equal(sRev.isAirborne, false, 'Reverse approach must not trigger forward launch');
    assert.equal(sRev.vy, 0);
  }
});

// ---------------------------------------------------------
// 42. RAMP DIAGONAL VALID ENTRY VS. DIAGONAL SIDE IMPACT
// ---------------------------------------------------------
runTest('Ramp bugfix: valid diagonal front entry still launches cleanly; diagonal side impact collides without launch', () => {
  const rampTrack = createStraightRampTrack(0);
  const rampHalfW = CONFIG.roadHalfWidth * CONFIG.ramps.widthFraction;
  const dt = 1 / 60;

  // 1. Valid diagonal entry (~20 deg off-axis onto low front approach) -> launches cleanly!
  const sDiagOk = createPlayerState();
  const angleOk = -0.34; // ~19.5 deg right-diagonal forward (-Z with slight +X)
  sDiagOk.x = -3.2;
  sDiagOk.z = -12;
  sDiagOk.yaw = angleOk;
  sDiagOk.speed = 38;
  sDiagOk.vx = -Math.sin(angleOk) * 38;
  sDiagOk.vz = -Math.cos(angleOk) * 38;
  let launched = false;
  for (let i = 0; i < 120; i += 1) {
    stepPlayerPhysics(sDiagOk, { accel: true, brake: false, steer: 0 }, dt, rampTrack, proj, false);
    if (sDiagOk.isAirborne) launched = true;
  }
  assert.equal(launched, true, 'Valid diagonal front entry must still trigger a proper jump');
  assert.ok(sDiagOk.peakJumpHeight > 3.2, `Valid diagonal jump should reach strong height, got ${sDiagOk.peakJumpHeight.toFixed(2)}`);

  // 2. Diagonal side impact (~35 deg off-axis hitting the raised left side skirt at z = -31, u = 0.61) -> collision only!
  const sDiagSide = createPlayerState();
  const angleSide = -0.62; // ~35.5 deg diagonal into left side wall
  sDiagSide.x = -(rampHalfW + 0.8);
  sDiagSide.z = -31;
  sDiagSide.yaw = angleSide;
  sDiagSide.speed = 32;
  sDiagSide.vx = -Math.sin(angleSide) * 32;
  sDiagSide.vz = -Math.cos(angleSide) * 32;
  let sideHit = false;
  for (let i = 0; i < 20; i += 1) {
    stepPlayerPhysics(sDiagSide, { accel: true, brake: false, steer: 0 }, dt, rampTrack, proj, false);
    assert.equal(sDiagSide.isAirborne, false, 'Diagonal side impact must NEVER launch airborne');
    assert.equal(sDiagSide.vy, 0, 'Diagonal side impact must NEVER apply upward launch velocity');
    if (sDiagSide.lastRampImpactSeverity > 0.05) sideHit = true;
  }
  assert.equal(sideHit, true, 'Diagonal side impact must register physical side-wall collision');
});

// ---------------------------------------------------------
// 43. STAGE 7.6 — CLOSER CHASE CAMERA & SMOOTH REVERSE ORBIT
// ---------------------------------------------------------
runTest('Stage 7.6: chase camera is modestly closer, reverse orbit activates only on sustained reverse & returns smoothly', () => {
  assert.ok(CONFIG.camera.chase.offset.z <= 4.8 && CONFIG.camera.chase.offset.z >= 4.0, `Expected closer Phase 4.4.2 chase offset.z (4.0..4.8), got ${CONFIG.camera.chase.offset.z}`);
  assert.ok(CONFIG.camera.chase.offset.y >= 2.2 && CONFIG.camera.chase.offset.y <= 2.65, `Expected balanced chase offset.y, got ${CONFIG.camera.chase.offset.y}`);

  const cam = new THREE.PerspectiveCamera(CONFIG.camera.baseFov, 16 / 9, 0.2, 850);
  const rig = new CameraRig(cam);
  const p = createPlayerState();
  const dt = 1 / 60;

  // 1. Forward braking / brief slow reverse tap (< reverseEnterDelay) must NOT flip camera
  p.speed = 12;
  rig.update(dt, p, 'chase');
  assert.ok(cam.position.z > 4.0, `Normal chase camera must sit behind car (+Z), got z=${cam.position.z.toFixed(2)}`);

  p.speed = -1.2;
  p.isReversing = true;
  for (let i = 0; i < 30; i += 1) rig.update(dt, p, 'chase');
  assert.equal(rig._dyn.reverseActive, false, 'Slow momentary reverse below threshold must not trigger orbit');
  assert.equal(rig._dyn.reverseAngle, 0);

  // Brief tap at -4 u/s for 0.15s (< 0.32s delay) must NOT trigger orbit
  p.speed = -4.0;
  for (let i = 0; i < 9; i += 1) rig.update(dt, p, 'chase');
  assert.equal(rig._dyn.reverseActive, false, 'Brief reverse tap must not trigger orbit');

  // 2. Sustained reverse (-6 u/s): gentle start on activation frame, smooth elastic side-arc to front (-Z)
  let sawSideArc = false;
  let firstActiveAngle = null;
  for (let i = 0; i < 140; i += 1) {
    const wasActive = rig._dyn.reverseActive;
    rig.update(dt, p, 'chase');
    if (!wasActive && rig._dyn.reverseActive) {
      firstActiveAngle = rig._dyn.reverseAngle;
    }
    const distFromCar = Math.hypot(cam.position.x, cam.position.z);
    assert.ok(distFromCar > 3.5, `Reverse orbit must stay outside car radius (never clip), got dist=${distFromCar.toFixed(2)}`);
    if (cam.position.x > 2.5) sawSideArc = true;
  }
  assert.equal(rig._dyn.reverseActive, true, 'Sustained reverse must activate reverse camera');
  assert.ok(firstActiveAngle !== null && firstActiveAngle < 0.02, `Reverse orbit must start gently (no initial jerk), got f1=${firstActiveAngle?.toFixed(4)}`);
  assert.equal(sawSideArc, true, 'Camera must orbit smoothly around side of car (not cut straight through)');
  assert.ok(cam.position.z < -3.5, `Reverse chase camera must reach front of car (-Z), got z=${cam.position.z.toFixed(2)}`);

  // 3. Returning to forward driving smoothly restores normal rear chase position (+Z) without snapping
  p.speed = 10;
  p.isReversing = false;
  for (let i = 0; i < 120; i += 1) rig.update(dt, p, 'chase');
  assert.equal(rig._dyn.reverseActive, false, 'Forward driving must clear reverseActive');
  assert.ok(rig._dyn.reverseAngle < 0.08, `Reverse angle must return smoothly near 0, got ${rig._dyn.reverseAngle.toFixed(3)}`);
  assert.ok(cam.position.z > 4.0, `Camera must return behind car (+Z), got z=${cam.position.z.toFixed(2)}`);

  // 4. Reset immediately clears reverse state & angular velocity
  rig._dyn.reverseActive = true;
  rig._dyn.reverseAngle = 2.0;
  rig._dyn.reverseAngleVel = 1.5;
  rig.reset();
  assert.equal(rig._dyn.reverseActive, false);
  assert.equal(rig._dyn.reverseAngle, 0);
  assert.equal(rig._dyn.reverseAngleVel, 0);
});

// ---------------------------------------------------------
// 44. STAGE 7.6 — HOOD CAM REVERSE IMMUNITY & CROSS-FPS CONSISTENCY
// ---------------------------------------------------------
runTest('Stage 7.6: hood camera ignores reverse orbit & chase reverse orbit is FPS-independent (30/60/144 FPS)', () => {
  const cam = new THREE.PerspectiveCamera(CONFIG.camera.baseFov, 16 / 9, 0.2, 850);
  const rig = new CameraRig(cam);
  rig.setMode('hood');

  const p = createPlayerState();
  p.speed = -8;
  p.isReversing = true;
  for (let i = 0; i < 60; i += 1) rig.update(1 / 60, p, 'hood');
  assert.equal(rig._dyn.reverseActive, false, 'Hood camera must never engage reverse orbit');
  assert.equal(rig._dyn.reverseAngle, 0);
  assert.ok(Math.abs(cam.position.x) < 0.25 && cam.position.y > 1.0, 'Hood camera must stay cleanly mounted on hood');

  // Cross-FPS reverse orbit progression consistency (mid-transition at 1.1s)
  const runRevOrbit = (fps) => {
    const dyn = createCameraDynamicState();
    const st = createPlayerState();
    st.speed = -7;
    st.isReversing = true;
    const steps = Math.round(1.1 * fps);
    for (let i = 0; i < steps; i += 1) stepCameraDynamicMotion(dyn, st, 'chase', 1 / fps);
    return dyn.reverseAngle;
  };
  const r30 = runRevOrbit(30);
  const r60 = runRevOrbit(60);
  const r144 = runRevOrbit(144);
  assert.ok(r60 > 1.0 && r60 < Math.PI * 0.85, `Gradual mid-transition reverse angle expected at 1.1s, got ${r60.toFixed(3)}`);
  assert.ok(Math.abs(r30 - r60) < 0.12 && Math.abs(r144 - r60) < 0.08, `Reverse orbit diverged across FPS (30=${r30.toFixed(3)}, 60=${r60.toFixed(3)}, 144=${r144.toFixed(3)})`);
});

// ---------------------------------------------------------
// 45. STAGE 4.1.3C — PROGRESSIVE CORNERING RESISTANCE & DRIFT VIABILITY
// ---------------------------------------------------------
runTest('Stage 4.1.3C: cornering resistance scales smoothly from straight -> gentle -> medium -> tight without hurting stationary/low-speed steering or drift', () => {
  const runTurn = (steer, secs, fps = 60, startSpeed = CONFIG.maxSpeed) => {
    const dt = 1 / fps;
    const s = createPlayerState();
    s.speed = startSpeed;
    s.vz = -startSpeed;
    let maxStepDrop = 0;
    const steps = Math.round(secs * fps);
    for (let i = 0; i < steps; i += 1) {
      const prevV = s.speed;
      stepPlayerPhysics(s, { accel: true, brake: false, steer }, dt, null, proj, false);
      const drop = prevV - s.speed;
      if (drop > maxStepDrop) maxStepDrop = drop;
    }
    return { s, maxStepDrop };
  };

  // 1. Straight line: zero cornering resistance, stays at 100% maxSpeed
  const straight = runTurn(0, 2.0);
  assert.ok(Math.abs(straight.s.speed - CONFIG.maxSpeed) < 0.05, 'Straight speed must remain at maxSpeed');
  assert.equal(straight.s.cornerLoad, 0);

  // 2. Stationary / low-speed steering: zero cornering penalty, responsive launch
  const stationary = createPlayerState();
  for (let i = 0; i < 30; i += 1) {
    stepPlayerPhysics(stationary, { accel: false, brake: false, steer: 1 }, 1 / 60, null, proj, false);
  }
  assert.equal(stationary.speed, 0);
  assert.equal(stationary.cornerLoad, 0, 'Stationary steering must not trigger cornerLoad');

  // 3. Gentle corner: minimal speed loss (carries >= 97% speed)
  const gentle = runTurn(0.35, 2.0);
  assert.ok(gentle.s.speed >= CONFIG.maxSpeed * 0.97, `Gentle corner lost too much speed: ${gentle.s.speed.toFixed(2)}`);

  // 4. Medium corner: noticeable progressive speed loss (< 95% maxSpeed)
  const medium = runTurn(0.65, 2.0);
  assert.ok(
    medium.s.speed < CONFIG.maxSpeed * 0.95 && medium.s.speed > CONFIG.maxSpeed * 0.80,
    `Medium corner speed out of expected range: ${medium.s.speed.toFixed(2)}`,
  );

  // 5. Tight corner: meaningful speed loss (< 82% maxSpeed), progressive (no sudden spike), drift viable
  const tight60 = runTurn(1.0, 2.0, 60);
  const tight30 = runTurn(1.0, 2.0, 30);
  const tight144 = runTurn(1.0, 2.0, 144);
  assert.ok(
    tight60.s.speed < CONFIG.maxSpeed * 0.82 && tight60.s.speed > CONFIG.maxSpeed * 0.65,
    `Tight corner speed out of expected arcade range: ${tight60.s.speed.toFixed(2)}`,
  );
  assert.ok(tight60.s.slideFactor > 0.45, `Drift must remain viable in tight corners, got slide=${tight60.s.slideFactor.toFixed(2)}`);
  assert.ok(tight60.maxStepDrop < 0.35, `Cornering speed loss must be progressive, got maxStepDrop=${tight60.maxStepDrop.toFixed(3)}`);
  assert.ok(Math.abs(tight30.s.speed - tight60.s.speed) < 0.7 && Math.abs(tight144.s.speed - tight60.s.speed) < 0.4, 'Cornering resistance must be FPS-independent');
});

// ---------------------------------------------------------
// 46. PHASE 4.6.1 — WASD + ARROWS INTERCHANGEABLE CONTROLS & SPACEBAR DRIFT
// ---------------------------------------------------------
runTest('Phase 4.6.1: Spacebar drift activates existing drift physics without reversing, releases cleanly & WASD/Arrows stay interchangeable', () => {
  const dt = 1 / 60;

  // 1. Spacebar drift (accel + steer + drift) builds meaningfully more slideFactor than steering without drift
  const sNoDrift = createPlayerState();
  sNoDrift.speed = 32;
  sNoDrift.vz = -32;
  const sDrift = createPlayerState();
  sDrift.speed = 32;
  sDrift.vz = -32;
  for (let i = 0; i < 35; i += 1) {
    stepPlayerPhysics(sNoDrift, { accel: true, brake: false, drift: false, steer: 1 }, dt, null, proj, false);
    stepPlayerPhysics(sDrift, { accel: true, brake: false, drift: true, steer: 1 }, dt, null, proj, false);
  }
  assert.ok(
    sDrift.slideFactor > sNoDrift.slideFactor + 0.10,
    `Spacebar drift (${sDrift.slideFactor.toFixed(3)}) must increase slideFactor over normal turn (${sNoDrift.slideFactor.toFixed(3)})`,
  );
  assert.ok(sDrift.speed > 12, `Gas + Spacebar drift must preserve forward drift momentum, got ${sDrift.speed.toFixed(2)}`);

  // 2. Releasing Spacebar allows grip & slideFactor to recover cleanly
  const slidePeak = sDrift.slideFactor;
  for (let i = 0; i < 60; i += 1) {
    stepPlayerPhysics(sDrift, { accel: true, brake: false, drift: false, steer: 0 }, dt, null, proj, false);
  }
  assert.ok(sDrift.slideFactor < slidePeak * 0.2, `Releasing Spacebar must recover grip cleanly, got ${sDrift.slideFactor.toFixed(3)}`);

  // 3. Holding Spacebar at standstill or low speed NEVER engages reverse (unlike S / ArrowDown)
  const sStandstill = createPlayerState();
  for (let i = 0; i < 30; i += 1) {
    stepPlayerPhysics(sStandstill, { accel: false, brake: false, drift: true, steer: 0 }, dt, null, proj, false);
  }
  assert.equal(sStandstill.speed, 0, 'Spacebar handbrake at standstill must never reverse');
  assert.equal(sStandstill.isReversing, false);

  // 4. Verify RaceScene delegates to inputState, blurs focused buttons on restart & includes HUD controls hint
  const raceSrc = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(raceSrc, /applyKeyDown\(this\._keys,\s*event,\s*this\.phase\)/, 'RaceScene must use applyKeyDown');
  assert.match(raceSrc, /applyKeyUp\(this\._keys,\s*event\)/, 'RaceScene must use applyKeyUp');
  assert.match(raceSrc, /clearKeyboardState\(this\._keys\)/, 'Focus loss / Race Again / Finish must call clearKeyboardState');
  assert.match(raceSrc, /resolveDriveInput\(this\._keys,\s*this\._touch,\s*_frameInput\)/, 'Frame tick must resolve independent keys');
  assert.match(raceSrc, /document\.activeElement\.blur\(\)/, 'restartRace must blur focused buttons so Space never clicks HUD');

  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="race-controls-hint"/, 'Race HUD must include subtle desktop controls hint');
  assert.match(html, /WASD \/ ARROWS[\s\S]*SPACE/, 'Controls hint must show WASD / ARROWS and SPACE drift');
});

// ---------------------------------------------------------
// 47. PHASE 4.6.3 — MULTI-KEY INPUT STATE RELIABILITY (SAME-ACTION, MIXED, RAPID, MODIFIERS & GUARDS)
// ---------------------------------------------------------
runTest('Phase 4.6.3: Independent multi-key tracking (ArrowRight+D, W+ArrowUp, mixed combos, rapid transitions, guards & reset)', () => {
  const keys = createKeyboardState();
  const touch = { left: null, right: null, accel: null, brake: null };
  const out = { left: false, right: false, accel: false, brake: false, drift: false, steer: 0 };
  const down = (code, extra = {}) => applyKeyDown(keys, { code, repeat: false, ...extra }, extra.phase || 'RACE');
  const up = (code) => applyKeyUp(keys, { code });

  // 1. Same-action overlap: ArrowRight + D -> releasing either keeps steering right!
  down('ArrowRight');
  down('KeyD');
  resolveDriveInput(keys, touch, out);
  assert.equal(out.steer, 1);
  up('ArrowRight');
  resolveDriveInput(keys, touch, out);
  assert.equal(out.steer, 1, 'Releasing ArrowRight while D is held must keep steering right');
  down('ArrowRight');
  up('KeyD');
  resolveDriveInput(keys, touch, out);
  assert.equal(out.steer, 1, 'Releasing D while ArrowRight is held must keep steering right');
  up('ArrowRight');
  resolveDriveInput(keys, touch, out);
  assert.equal(out.steer, 0);

  // 2. Same-action overlap: ArrowLeft + A, ArrowUp + W, ArrowDown + S
  down('ArrowLeft'); down('KeyA'); up('ArrowLeft');
  assert.equal(resolveDriveInput(keys, touch, out).steer, -1);
  up('KeyA');

  down('KeyW'); down('ArrowUp'); up('KeyW');
  assert.equal(resolveDriveInput(keys, touch, out).accel, true);
  up('ArrowUp');
  assert.equal(resolveDriveInput(keys, touch, out).accel, false);

  down('KeyS'); down('ArrowDown'); up('ArrowDown');
  assert.equal(resolveDriveInput(keys, touch, out).brake, true);
  up('KeyS');

  // 3. Mixed WASD + Arrow combinations + Spacebar drift simultaneously
  const mixedCombos = [
    ['KeyW', 'ArrowRight', 1],
    ['ArrowUp', 'KeyD', 1],
    ['ArrowUp', 'KeyA', -1],
    ['KeyW', 'KeyD', 1],
    ['ArrowUp', 'ArrowRight', 1],
    ['KeyW', 'ArrowLeft', -1],
  ];
  for (const [kAccel, kSteer, expectSteer] of mixedCombos) {
    clearKeyboardState(keys);
    down(kAccel);
    down(kSteer);
    const spDown = down('Space');
    assert.equal(spDown.preventDefault, true, 'Space keydown must request preventDefault');
    resolveDriveInput(keys, touch, out);
    assert.equal(out.accel, true, `${kAccel}+${kSteer}+Space must accelerate`);
    assert.equal(out.steer, expectSteer, `${kAccel}+${kSteer}+Space steer mismatch`);
    assert.equal(out.drift, true, `${kAccel}+${kSteer}+Space must activate drift`);
    const spUp = up('Space');
    assert.equal(spUp.preventDefault, true, 'Space keyup must request preventDefault');
    resolveDriveInput(keys, touch, out);
    assert.equal(out.drift, false);
    assert.equal(out.accel, true);
    assert.equal(out.steer, expectSteer);
  }

  // 4. Opposing directional inputs cancel deterministically to 0
  clearKeyboardState(keys);
  down('KeyA'); down('ArrowRight');
  assert.equal(resolveDriveInput(keys, touch, out).steer, 0, 'Opposing A + ArrowRight must cancel to 0');
  up('KeyA');
  assert.equal(resolveDriveInput(keys, touch, out).steer, 1, 'Releasing A leaves ArrowRight active');
  clearKeyboardState(keys);

  // 5. Modifier shortcuts (Ctrl+W, Alt+D, Meta+A), text inputs & FINISH phase must NOT latch driving keys
  assert.equal(down('KeyW', { ctrlKey: true }).handled, false);
  assert.equal(down('KeyD', { altKey: true }).handled, false);
  assert.equal(down('KeyA', { metaKey: true }).handled, false);
  assert.equal(down('KeyW', { target: { tagName: 'INPUT' } }).handled, false);
  assert.equal(down('Space', { target: { tagName: 'TEXTAREA' } }).handled, false);
  down('KeyW', { phase: 'FINISH' });
  down('Space', { phase: 'FINISH' });
  resolveDriveInput(keys, touch, out);
  assert.equal(out.accel, false);
  assert.equal(out.drift, false);

  // 6. Camera toggle ignores repeat; keyup clears even in FINISH; focus loss clears all slots
  assert.equal(down('KeyC', { repeat: false }).toggleCamera, true);
  assert.equal(down('KeyC', { repeat: true }).toggleCamera, false);
  down('KeyW'); down('KeyD'); down('Space');
  clearKeyboardState(keys);
  resolveDriveInput(keys, touch, out);
  assert.deepEqual(out, { left: false, right: false, accel: false, brake: false, drift: false, steer: 0 });
});

// ---------------------------------------------------------
// 48. PHASE 4.8.2 — AIRBORNE STATE DECAY, RAMP CLIMB PITCH & CORNERLOAD RESET HYGIENE
// ---------------------------------------------------------
runTest('Phase 4.8.2: airborne state decays smoothly (FPS-independent), ramp pitch climbs past flat clamp without takeoff pop & cornerLoad resets cleanly', () => {
  const dt = 1 / 60;

  // 1. Airborne decay of slideFactor, cornerLoad, visualSlipYaw & immediate brakeHoldTime clear
  const runAirFlight = (fps) => {
    const stepDt = 1 / fps;
    const s = createPlayerState();
    s.isAirborne = true;
    s.y = 2.0;
    s.vy = 10.0;
    s.speed = 36;
    s.vz = -36;
    s.slideFactor = 0.72;
    s.cornerLoad = 0.85;
    s.visualSlipYaw = -0.14;
    s.brakeHoldTime = 0.65;
    const steps = Math.round(0.45 * fps);
    let firstFrameSlide = null;
    for (let i = 0; i < steps; i += 1) {
      stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, stepDt, null, proj, false);
      if (i === 0) firstFrameSlide = s.slideFactor;
    }
    return { s, firstFrameSlide };
  };

  const air30 = runAirFlight(30);
  const air60 = runAirFlight(60);
  const air144 = runAirFlight(144);

  // Smooth decay (not an abrupt 1-frame snap to 0 for visual/state floats), while brakeHoldTime clears immediately
  assert.ok(air60.firstFrameSlide > 0.50 && air60.firstFrameSlide < 0.72, `slideFactor should decay smoothly, got frame1=${air60.firstFrameSlide.toFixed(4)}`);
  assert.equal(air60.s.brakeHoldTime, 0, 'brakeHoldTime must clear during flight');
  assert.ok(air60.s.slideFactor < 0.10, `slideFactor must decay toward 0 during flight, got ${air60.s.slideFactor.toFixed(4)}`);
  assert.ok(air60.s.cornerLoad < 0.05, `cornerLoad must decay toward 0 during flight, got ${air60.s.cornerLoad.toFixed(4)}`);
  assert.ok(Math.abs(air60.s.visualSlipYaw) < 0.01, `visualSlipYaw must smoothly approach 0 during flight, got ${air60.s.visualSlipYaw.toFixed(4)}`);

  // Frame-rate independence across 30 / 60 / 144 FPS
  assert.ok(
    Math.abs(air30.s.slideFactor - air60.s.slideFactor) < 0.005 &&
      Math.abs(air144.s.slideFactor - air60.s.slideFactor) < 0.005,
    'Airborne slideFactor decay must be FPS-independent',
  );
  assert.ok(
    Math.abs(air30.s.cornerLoad - air60.s.cornerLoad) < 0.005 &&
      Math.abs(air144.s.cornerLoad - air60.s.cornerLoad) < 0.005,
    'Airborne cornerLoad decay must be FPS-independent',
  );
  assert.ok(
    Math.abs(air30.s.visualSlipYaw - air60.s.visualSlipYaw) < 0.002 &&
      Math.abs(air144.s.visualSlipYaw - air60.s.visualSlipYaw) < 0.002,
    'Airborne visualSlipYaw decay must be FPS-independent',
  );

  // Horizontal speed must match a clean jump with zero pre-existing slide/load
  const cleanAir = createPlayerState();
  cleanAir.isAirborne = true;
  cleanAir.y = 2.0;
  cleanAir.vy = 10.0;
  cleanAir.speed = 36;
  cleanAir.vz = -36;
  for (let i = 0; i < Math.round(0.45 * 60); i += 1) {
    stepPlayerPhysics(cleanAir, { accel: true, brake: false, steer: 0 }, dt, null, proj, false);
  }
  assert.ok(Math.abs(air60.s.speed - cleanAir.speed) < 1e-6, 'Airborne cleanup must not alter horizontal flight speed');

  // 2. Ramp climb pitch rises smoothly past flat-road bodyMaxPitch & transitions into airPitch without popping
  const rampTrack = createStraightRampTrack(0);
  const sr = createPlayerState();
  sr.speed = 36;
  sr.vz = -36;
  let peakOnRampPitch = 0;
  let takeoffPitchJump = null;
  let prevPitch = 0;
  let wasAir = false;
  for (let i = 0; i < 120; i += 1) {
    prevPitch = sr.bodyPitch;
    wasAir = sr.isAirborne;
    stepPlayerPhysics(sr, { accel: true, brake: false, steer: 0 }, dt, rampTrack, proj, false);
    if (sr.onRamp && sr.bodyPitch > peakOnRampPitch) {
      peakOnRampPitch = sr.bodyPitch;
    }
    if (!wasAir && sr.isAirborne && takeoffPitchJump === null) {
      takeoffPitchJump = Math.abs(sr.airPitch - prevPitch);
      break;
    }
  }
  assert.ok(
    peakOnRampPitch > CONFIG.player.bodyMaxPitch + 0.04,
    `Ramp climb bodyPitch must rise smoothly past flat-road clamp (${CONFIG.player.bodyMaxPitch}), got ${peakOnRampPitch.toFixed(4)}`,
  );
  assert.ok(
    takeoffPitchJump !== null && takeoffPitchJump < 0.03,
    `Ramp-to-air pitch transition must be smooth with no artificial pop, got jump=${takeoffPitchJump?.toFixed(4)}`,
  );

  // Flat-road pitch remains strictly bounded by bodyMaxPitch
  const sFlat = createPlayerState();
  for (let i = 0; i < 60; i += 1) {
    stepPlayerPhysics(sFlat, { accel: true, brake: false, steer: 0 }, dt, null, proj, false);
    assert.ok(
      Math.abs(sFlat.bodyPitch) <= CONFIG.player.bodyMaxPitch + 1e-6,
      `Flat-road bodyPitch must stay within +-bodyMaxPitch, got ${sFlat.bodyPitch.toFixed(4)}`,
    );
  }

  // 3. Reset hygiene: recoverPlayerToTrack() and RaceScene.restartRace() both clear cornerLoad
  const circTrack = createWindowedCircularTrack(160);
  const sRec = createPlayerState();
  sRec.cornerLoad = 0.82;
  sRec.slideFactor = 0.60;
  recoverPlayerToTrack(sRec, circTrack, 0.25, proj);
  assert.equal(sRec.cornerLoad, 0, 'recoverPlayerToTrack() must reset cornerLoad to 0');
  assert.equal(sRec.slideFactor, 0, 'recoverPlayerToTrack() must still reset slideFactor to 0');

  const raceSrc = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  const restartMatch = raceSrc.match(/restartRace\(\)\s*\{[\s\S]*?resetAirborneState\(this\.player\)/);
  assert.ok(restartMatch && /this\.player\.cornerLoad\s*=\s*0;/.test(restartMatch[0]), 'RaceScene.restartRace() must reset this.player.cornerLoad = 0');
});

// ---------------------------------------------------------
// 49. PHASE 4.8.3 — HANDBRAKE DRIFT TURN-IN ASSIST, AUDIO ALIGNMENT & SPEEDOMETER SCALE
// ---------------------------------------------------------
runTest('Phase 4.8.3: bounded Space drift yaw turn-in assist, airborne/low-speed guards, release recovery, audio alignment & speedometer scaling', () => {
  const dt = 1 / 60;

  // 1. Valid drift condition (forward at speed): Space gives modest, smooth extra turn-in vs normal steering without spinout
  const sNormal = createPlayerState();
  const sDrift = createPlayerState();
  sNormal.speed = sDrift.speed = 32;
  sNormal.vz = sDrift.vz = -32;
  let maxSingleStepYaw = 0;
  for (let i = 0; i < 20; i += 1) {
    const prevYaw = sDrift.yaw;
    stepPlayerPhysics(sNormal, { accel: true, brake: false, drift: false, steer: 1 }, dt, null, proj, false);
    stepPlayerPhysics(sDrift, { accel: true, brake: false, drift: true, steer: 1 }, dt, null, proj, false);
    const stepYaw = Math.abs(sDrift.yaw - prevYaw);
    if (stepYaw > maxSingleStepYaw) maxSingleStepYaw = stepYaw;
  }
  const absYawNormal = Math.abs(sNormal.yawRate);
  const absYawDrift = Math.abs(sDrift.yawRate);
  assert.ok(
    absYawDrift > absYawNormal * 1.08 && absYawDrift < absYawNormal * 1.35,
    `Space drift yawRate (${absYawDrift.toFixed(3)}) must be modestly higher than normal (${absYawNormal.toFixed(3)})`,
  );
  assert.ok(maxSingleStepYaw < 0.06, `Drift turn-in must remain smooth with no instant snap, got maxStep=${maxSingleStepYaw.toFixed(4)}`);
  assert.ok(
    Math.abs(sDrift.lateralSpeed) <= Math.abs(sDrift.speed) * CONFIG.player.maxSlipRatio + 0.55,
    'Drift slip must remain strictly bounded (no spinout)',
  );

  // 2. Releasing Space smoothly returns yawRate back to normal steering target for its current speed
  for (let i = 0; i < 35; i += 1) {
    stepPlayerPhysics(sDrift, { accel: true, brake: false, drift: false, steer: 1 }, dt, null, proj, false);
  }
  const expectedNormalYaw = computeYawRate(Math.abs(sDrift.speed), 0);
  assert.ok(
    Math.abs(Math.abs(sDrift.yawRate) - expectedNormalYaw) < 0.03,
    `Releasing Space must return yawRate to normal steering (${Math.abs(sDrift.yawRate).toFixed(3)} vs expected ${expectedNormalYaw.toFixed(3)})`,
  );

  // 3. No assist while stationary, below driftYawMinSpeed, or reversing
  const sZero = createPlayerState();
  stepPlayerPhysics(sZero, { accel: false, brake: false, drift: true, steer: 1 }, dt, null, proj, false);
  assert.equal(sZero.yawRate, 0, 'Stationary Space drift must produce 0 yawRate');

  const sLowA = createPlayerState();
  const sLowB = createPlayerState();
  sLowA.speed = sLowB.speed = CONFIG.player.driftYawMinSpeed - 1.0;
  sLowA.vz = sLowB.vz = -(CONFIG.player.driftYawMinSpeed - 1.0);
  stepPlayerPhysics(sLowA, { accel: false, brake: false, drift: false, steer: 1 }, dt, null, proj, false);
  stepPlayerPhysics(sLowB, { accel: false, brake: false, drift: true, steer: 1 }, dt, null, proj, false);
  assert.ok(
    Math.abs(sLowA.yawRate - sLowB.yawRate) < 1e-6,
    `Below driftYawMinSpeed, yawRate must match normal steering (${sLowA.yawRate.toFixed(5)} vs ${sLowB.yawRate.toFixed(5)})`,
  );

  // 4. No assist while airborne
  const sAirA = createPlayerState();
  const sAirB = createPlayerState();
  sAirA.isAirborne = sAirB.isAirborne = true;
  sAirA.y = sAirB.y = 2.5;
  sAirA.vy = sAirB.vy = 6.0;
  sAirA.speed = sAirB.speed = 32;
  sAirA.vz = sAirB.vz = -32;
  for (let i = 0; i < 15; i += 1) {
    stepPlayerPhysics(sAirA, { accel: true, brake: false, drift: false, steer: 1 }, dt, null, proj, false);
    stepPlayerPhysics(sAirB, { accel: true, brake: false, drift: true, steer: 1 }, dt, null, proj, false);
  }
  assert.ok(
    Math.abs(sAirA.yawRate - sAirB.yawRate) < 1e-6,
    'Airborne yawRate must be unaffected by Space drift',
  );

  // 5. Effective drive audio alignment reflects handbrake deceleration & boost override
  const audioOut = { isAccelerating: false, isBraking: false, isBoosting: false };
  const pAudio = createPlayerState();
  pAudio.speed = 32;
  pAudio.boostTimer = 1.0;

  // Normal W + boost -> accelerating & boosting, not braking
  resolveDriveAudioInputs(pAudio, { accel: true, brake: false, drift: false }, audioOut);
  assert.deepEqual(audioOut, { isAccelerating: true, isBraking: false, isBoosting: true });

  // W + Space while moving forward -> physically trail-braking (must NOT falsely report full throttle or boost)
  resolveDriveAudioInputs(pAudio, { accel: true, brake: false, drift: true }, audioOut);
  assert.deepEqual(audioOut, { isAccelerating: false, isBraking: true, isBoosting: false });

  // Space alone while moving forward -> handbrake decelerating
  resolveDriveAudioInputs(pAudio, { accel: false, brake: false, drift: true }, audioOut);
  assert.deepEqual(audioOut, { isAccelerating: false, isBraking: true, isBoosting: false });

  // Space at standstill -> not braking/reversing
  pAudio.speed = 0;
  pAudio.boostTimer = 0;
  resolveDriveAudioInputs(pAudio, { accel: false, brake: false, drift: true }, audioOut);
  assert.deepEqual(audioOut, { isAccelerating: false, isBraking: false, isBoosting: false });

  // 6. Speedometer needle scaling accommodates normal top speed, unlocked faster vehicles & boost
  const starterNorm = computeSpeedometerRatio(CONFIG.maxSpeed, null);
  const starterBoost = computeSpeedometerRatio(CONFIG.maxSpeed + CONFIG.player.boostSpeedBonus, null);
  assert.ok(starterNorm > 0.70 && starterNorm < 0.82, `Normal top speed needle should leave boost headroom, got ${starterNorm.toFixed(3)}`);
  assert.ok(Math.abs(starterBoost - 1.0) < 1e-6, `Boosted starter top speed should reach 1.0, got ${starterBoost.toFixed(3)}`);

  const hyperStats = { topSpeed: 1.07, boost: 1.06 };
  const hyperNorm = computeSpeedometerRatio(CONFIG.maxSpeed * 1.07, hyperStats);
  const hyperBoost = computeSpeedometerRatio(CONFIG.maxSpeed * 1.07 + CONFIG.player.boostSpeedBonus * 1.06, hyperStats);
  assert.ok(hyperNorm < 0.85 && hyperBoost > hyperNorm && Math.abs(hyperBoost - 1.0) < 1e-6, 'Hypercar speedometer must scale cleanly through boost');

  // Verify RaceScene wires both helpers
  const raceSrc = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(raceSrc, /resolveDriveAudioInputs\(this\.player,\s*_frameInput,\s*_audioDriveScratch\)/, 'RaceScene must align drive audio inputs');
  assert.match(raceSrc, /computeSpeedometerRatio\(absSpeed,\s*this\.player\.vehicleStats\)/, 'RaceScene must use computeSpeedometerRatio');
});

// ---------------------------------------------------------
// 37. STAGE 7.5 / 2.7.2B — MOBILE CAMERA FRAMING & RESIZE
// ---------------------------------------------------------
runTest('Mobile chase framing moves the camera closer at 844x390 landscape', () => {
  const near = chaseOffsetZForViewport('chase', CONFIG.camera.chase.offset.z, 844, 390);
  assert.equal(near, 2.3, `844x390 chase offset should be 2.3, got ${near}`);
});

runTest('Mobile chase framing moves the camera closer at 780x360 landscape', () => {
  const near = chaseOffsetZForViewport('chase', CONFIG.camera.chase.offset.z, 780, 360);
  assert.equal(near, 2.3, `780x360 chase offset should be 2.3, got ${near}`);
});

runTest('Desktop 1920x1080 chase framing is unchanged', () => {
  const far = chaseOffsetZForViewport('chase', CONFIG.camera.chase.offset.z, 1920, 1080);
  assert.equal(far, CONFIG.camera.chase.offset.z, 'Desktop chase offset must remain unchanged');
});

runTest('Mobile portrait does not apply chase framing', () => {
  const far = chaseOffsetZForViewport('chase', CONFIG.camera.chase.offset.z, 390, 844);
  assert.equal(far, CONFIG.camera.chase.offset.z, 'Portrait chase offset must remain unchanged');
});

runTest('Hood camera is never affected by mobile chase framing', () => {
  const hood = chaseOffsetZForViewport('hood', CONFIG.camera.hood.offset.z, 844, 390);
  assert.equal(hood, CONFIG.camera.hood.offset.z, 'Hood offset must remain unchanged on mobile');
});

runTest('RaceScene registers a one-shot orientationchange resize path', () => {
  const raceSrc = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(raceSrc, /window\.addEventListener\(\s*'orientationchange'\s*,\s*this\._onOrientationChange\s*\)/, 'RaceScene must listen to orientationchange');
  assert.match(raceSrc, /_handleOrientationChange\(\s*\)\s*\{[\s\S]*?requestAnimationFrame/, 'Orientation handler must schedule a one-shot resize');
  assert.match(raceSrc, /cancelAnimationFrame\(this\._orientationRafId\)/, 'Orientation handler must cancel any pending reschedule');
  assert.match(raceSrc, /this\._handleResize\(\s*\)/, 'Orientation handler must reuse the existing guarded resize');
  assert.match(raceSrc, /window\.removeEventListener\(\s*'orientationchange'\s*,\s*this\._onOrientationChange\s*\)/, 'RaceScene must remove the orientationchange listener on dispose');
});

runTest('RaceResize guard suppresses no-op resizes and keeps camera aspect consistent', () => {
  const raceSrc = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(raceSrc, /width\s*===\s*this\._lastWidth\s*&&\s*height\s*===\s*this\._lastHeight\s*&&\s*dpr\s*===\s*this\._lastDpr/, 'Resize must suppress no-op dimension/DPR changes');
  assert.match(raceSrc, /this\.camera\.aspect\s*=\s*width\s*\/\s*height/, 'Resize must update camera aspect from settled dimensions');
  assert.match(raceSrc, /this\.renderer\.setSize\(width,\s*height,\s*false\)/, 'Resize must apply settled dimensions to the renderer');
});

// ---------------------------------------------------------
// 38. STAGE 2.7.2E — MOBILE RACING CAMERA COMPOSITION
// ---------------------------------------------------------
runTest('Mobile landscape detection works at 844x390 and 780x360', () => {
  assert.ok(isMobileLandscapeViewport(844, 390), '844x390 must be detected as mobile landscape');
  assert.ok(isMobileLandscapeViewport(780, 360), '780x360 must be detected as mobile landscape');
});

runTest('Mobile landscape detection requires landscape orientation', () => {
  assert.ok(!isMobileLandscapeViewport(390, 844), 'Portrait 390x844 must not be mobile landscape');
  assert.ok(!isMobileLandscapeViewport(360, 780), 'Portrait 360x780 must not be mobile landscape');
});

runTest('Mobile landscape detection excludes ultrawide desktop', () => {
  assert.ok(!isMobileLandscapeViewport(3440, 1440), 'Ultrawide desktop 3440x1440 must not be mobile (tall)');
  assert.ok(!isMobileLandscapeViewport(1920, 1080), 'Desktop 1920x1080 must not be mobile (tall)');
});

runTest('Desktop base FOV remains 59 degrees', () => {
  assert.equal(CONFIG.camera.baseFov, 59, 'Desktop base FOV must remain 59');
});

runTest('Desktop max speed FOV reaches 73 degrees (no boost)', () => {
  const target = chaseFovForViewport(1, false, false);
  assert.equal(target, 73, `Desktop top-speed FOV must be 73, got ${target}`);
});

runTest('Desktop boost-pad FOV reaches 81 degrees', () => {
  const target = chaseFovForViewport(1, true, false);
  assert.equal(target, 81, `Desktop boosted FOV must be 81, got ${target}`);
});

runTest('Mobile base FOV remains 59 degrees', () => {
  const target = chaseFovForViewport(0, false, true);
  assert.equal(target, 59, `Mobile base FOV must be 59, got ${target}`);
});

runTest('Mobile max speed FOV reaches configured maximum (66 degrees)', () => {
  const target = chaseFovForViewport(1, false, true);
  assert.equal(target, 66, `Mobile top-speed FOV must be 66, got ${target}`);
});

runTest('Mobile boost-pad FOV applies bonus (70 degrees at top speed + boost)', () => {
  const target = chaseFovForViewport(1, true, true);
  assert.equal(target, 70, `Mobile boosted FOV must be 70, got ${target}`);
});

runTest('Mobile FOV stays below desktop FOV at equivalent speed', () => {
  const desktop = chaseFovForViewport(0.5, false, false);
  const mobile = chaseFovForViewport(0.5, false, true);
  assert.ok(mobile < desktop, `Mobile FOV (${mobile}) must be below desktop (${desktop}) at mid speed`);
});

runTest('Mobile speed-dependent FOV interpolates smoothly with speed ratio', () => {
  const fov0 = chaseFovForViewport(0, false, true);
  const fovHalf = chaseFovForViewport(0.5, false, true);
  const fovFull = chaseFovForViewport(1, false, true);
  assert.ok(fovHalf > fov0 && fovHalf < fovFull, `Mobile FOV must rise with speed: ${fov0} -> ${fovHalf} -> ${fovFull}`);
});

runTest('CameraRig returns FOV to base after speed reduction and boost expiration', () => {
  const cam = new THREE.PerspectiveCamera(CONFIG.camera.baseFov, 16 / 9, 0.2, 850);
  const rig = new CameraRig(cam);
  const p = createPlayerState();

  // Accelerate to top speed with boost active -> FOV climbs toward mobile max+boost.
  p.speed = CONFIG.maxSpeed;
  p.boostTimer = 1.0;
  for (let i = 0; i < 120; i += 1) rig.update(1 / 60, p, 'chase');
  const boostedFov = cam.fov;
  assert.ok(boostedFov > CONFIG.camera.baseFov, `FOV should rise under boost, got ${boostedFov}`);

  // Drop speed and end boost -> FOV returns toward base.
  p.speed = 0;
  p.boostTimer = 0;
  for (let i = 0; i < 120; i += 1) rig.update(1 / 60, p, 'chase');
  assert.ok(Math.abs(cam.fov - CONFIG.camera.baseFov) < 0.5, `FOV must return to base ${CONFIG.camera.baseFov}, got ${cam.fov}`);
});

runTest('Existing 30/60/144 FPS camera consistency remains intact', () => {
  const st = createPlayerState();
  st.speed = 38;
  st.weightLong = -0.6;
  st.weightLat = 0.7;
  st.lateralSpeed = -7;
  st.slideFactor = 0.6;
  const runDynFps = (fps) => {
    const dyn = createCameraDynamicState();
    const steps = Math.round(0.4 * fps);
    for (let i = 0; i < steps; i += 1) stepCameraDynamicMotion(dyn, st, 'chase', 1 / fps);
    return { offsetX: dyn.offsetX, offsetZ: dyn.offsetZ };
  };
  const f30 = runDynFps(30);
  const f60 = runDynFps(60);
  const f144 = runDynFps(144);
  assert.ok(Math.abs(f30.offsetZ - f60.offsetZ) < 0.01 && Math.abs(f144.offsetZ - f60.offsetZ) < 0.01, 'Dynamic offsetZ must be FPS-independent');
  assert.ok(Math.abs(f30.offsetX - f60.offsetX) < 0.01 && Math.abs(f144.offsetX - f60.offsetX) < 0.01, 'Dynamic offsetX must be FPS-independent');
});

console.log(`\n${passed} / ${total} test groups passed.`);

