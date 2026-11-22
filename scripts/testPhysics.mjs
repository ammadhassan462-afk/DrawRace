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

console.log(`\n${passed} / 15 test groups passed.`);

