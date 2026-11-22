import assert from 'node:assert/strict';
import { CONFIG } from '../src/config.js';
import {
  createPlayerState,
  computeOffRoadFactor,
  computeYawRate,
  stepPlayerPhysics,
} from '../src/playerPhysics.js';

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

console.log(`\n${passed} / 8 test groups passed.`);

