import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { CONFIG } from '../src/config.js';
import {
  TRACK_IDENTITY_DESCRIPTIONS,
  analyzeTrackCharacteristics,
  findSafeBoostPads,
  findSafeRamps,
  prepareTrackPoints,
  validateTrackGeometry,
} from '../src/trackBuilder.js';
import {
  createPlayerState,
  recoverPlayerToTrack,
  stepPlayerPhysics,
} from '../src/playerPhysics.js';
import { BotPool } from '../src/bots.js';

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

/**
 * Build a complete headless track runtime object (identical spline, curvature, projection,
 * ramps, boost pads, and profile to buildTrack, without browser canvas textures).
 */
function buildHeadlessTrack(points2D) {
  const prep = prepareTrackPoints(points2D);
  assert.equal(prep.ok, true, `Expected valid track, got rejection: ${prep.reason}`);
  const curve = new THREE.CatmullRomCurve3(prep.worldPoints, true, 'catmullrom', 0.5);
  const length = curve.getLength();
  const segCount = CONFIG.trackSamples;
  const spaced = curve.getSpacedPoints(segCount);

  const sampleX = new Float32Array(segCount);
  const sampleZ = new Float32Array(segCount);
  const sampleTanX = new Float32Array(segCount);
  const sampleTanZ = new Float32Array(segCount);
  const sampleLatX = new Float32Array(segCount);
  const sampleLatZ = new Float32Array(segCount);

  const halfTotal = CONFIG.roadHalfWidth + CONFIG.curbWidth;
  for (let i = 0; i < segCount; i += 1) {
    const prev = spaced[(i - 1 + segCount) % segCount];
    const next = spaced[(i + 1) % segCount];
    const tx = next.x - prev.x;
    const tz = next.z - prev.z;
    const tLen = Math.hypot(tx, tz) || 1;
    sampleX[i] = spaced[i].x;
    sampleZ[i] = spaced[i].z;
    sampleTanX[i] = tx / tLen;
    sampleTanZ[i] = tz / tLen;
    sampleLatX[i] = -sampleTanZ[i];
    sampleLatZ[i] = sampleTanX[i];
    assert.ok(Number.isFinite(sampleX[i]) && Number.isFinite(sampleZ[i]), 'NaN spline sample');
  }

  // Verify 0 folded ribbon quads
  for (let i = 0; i < segCount; i += 1) {
    const j = (i + 1) % segCount;
    const avgTx = (sampleTanX[i] + sampleTanX[j]) * 0.5;
    const avgTz = (sampleTanZ[i] + sampleTanZ[j]) * 0.5;
    const dotR =
      (sampleX[j] + sampleLatX[j] * halfTotal - (sampleX[i] + sampleLatX[i] * halfTotal)) * avgTx +
      (sampleZ[j] + sampleLatZ[j] * halfTotal - (sampleZ[i] + sampleLatZ[i] * halfTotal)) * avgTz;
    const dotL =
      (sampleX[j] - sampleLatX[j] * halfTotal - (sampleX[i] - sampleLatX[i] * halfTotal)) * avgTx +
      (sampleZ[j] - sampleLatZ[j] * halfTotal - (sampleZ[i] - sampleLatZ[i] * halfTotal)) * avgTz;
    assert.ok(dotR > 0 && dotL > 0, `Folded quad at seg ${i}`);
  }

  const rawCurv = new Float32Array(segCount);
  const sampleCurvature = new Float32Array(segCount);
  const curvSpan = Math.max(1e-4, 2 * (length / segCount));
  for (let i = 0; i < segCount; i += 1) {
    const pIdx = (i - 1 + segCount) % segCount;
    const nIdx = (i + 1) % segCount;
    const cross = sampleTanX[pIdx] * sampleTanZ[nIdx] - sampleTanZ[pIdx] * sampleTanX[nIdx];
    const dot = sampleTanX[pIdx] * sampleTanX[nIdx] + sampleTanZ[pIdx] * sampleTanZ[nIdx];
    rawCurv[i] = Math.atan2(cross, dot) / curvSpan;
  }
  for (let i = 0; i < segCount; i += 1) {
    const pIdx = (i - 1 + segCount) % segCount;
    const nIdx = (i + 1) % segCount;
    sampleCurvature[i] = rawCurv[pIdx] * 0.25 + rawCurv[i] * 0.5 + rawCurv[nIdx] * 0.25;
    assert.ok(Number.isFinite(sampleCurvature[i]), 'NaN curvature');
  }

  const ramps = findSafeRamps(sampleTanX, sampleTanZ, length, CONFIG.roadHalfWidth);
  const boostPads = findSafeBoostPads(sampleTanX, sampleTanZ, length, CONFIG.roadHalfWidth, ramps);
  const profile = analyzeTrackCharacteristics(sampleCurvature, length, ramps, boostPads);

  const tmp0 = new THREE.Vector3();
  const tmp1 = new THREE.Vector3();
  const tmpTan = new THREE.Vector3();
  const wrapT = (t) => {
    const m = t % 1;
    return m < 0 ? m + 1 : m;
  };

  function projectRange(x, z, startIdx, count, out) {
    let bestIdx = ((startIdx % segCount) + segCount) % segCount;
    let bestFrac = 0;
    let bestDSq = Infinity;
    let bestPX = 0;
    let bestPZ = 0;
    for (let s = 0; s < count; s += 1) {
      const i = (((startIdx + s) % segCount) + segCount) % segCount;
      const j = (i + 1) % segCount;
      const ax = sampleX[i];
      const az = sampleZ[i];
      const abx = sampleX[j] - ax;
      const abz = sampleZ[j] - az;
      const abLenSq = abx * abx + abz * abz;
      let u = abLenSq > 1e-8 ? ((x - ax) * abx + (z - az) * abz) / abLenSq : 0;
      if (u < 0) u = 0;
      else if (u > 1) u = 1;
      const px = ax + abx * u;
      const pz = az + abz * u;
      const dSq = (x - px) ** 2 + (z - pz) ** 2;
      if (dSq < bestDSq) {
        bestDSq = dSq;
        bestIdx = i;
        bestFrac = u;
        bestPX = px;
        bestPZ = pz;
      }
    }
    out.t = wrapT((bestIdx + bestFrac) / segCount);
    out.lateralDist = (x - bestPX) * sampleLatX[bestIdx] + (z - bestPZ) * sampleLatZ[bestIdx];
    out.tanX = sampleTanX[bestIdx];
    out.tanZ = sampleTanZ[bestIdx];
    return out;
  }

  return {
    curve,
    length,
    roadHalfWidth: CONFIG.roadHalfWidth,
    curbWidth: CONFIG.curbWidth,
    ramps,
    boostPads,
    profile,
    spacedPoints: spaced,
    getPointAt(t, out) {
      curve.getPointAt(wrapT(t), out);
      out.y = 0;
      return out;
    },
    getTangentAt(t, out) {
      const wt = wrapT(t);
      curve.getPointAt(wrapT(wt - 0.001), tmp0);
      curve.getPointAt(wrapT(wt + 0.001), tmp1);
      out.set(tmp1.x - tmp0.x, 0, tmp1.z - tmp0.z);
      return out.lengthSq() < 1e-8 ? out.set(0, 0, -1) : out.normalize();
    },
    getLateralAt(t, out) {
      this.getTangentAt(t, tmpTan);
      return out.set(-tmpTan.z, 0, tmpTan.x).normalize();
    },
    getCurvatureAt(t) {
      const f = wrapT(t) * segCount;
      const i0 = Math.floor(f) % segCount;
      const i1 = (i0 + 1) % segCount;
      const frac = f - Math.floor(f);
      return sampleCurvature[i0] + (sampleCurvature[i1] - sampleCurvature[i0]) * frac;
    },
    projectPointNear(x, z, hintT, out) {
      const cIdx = Math.floor(wrapT(hintT) * segCount) % segCount;
      return projectRange(x, z, cIdx - 28, 57, out);
    },
    projectPointGlobal(x, z, out) {
      return projectRange(x, z, 0, segCount, out);
    },
    sampleRamp(t, lat, out) {
      out.onRamp = false;
      out.rampId = -1;
      out.u = 0;
      out.height = 0;
      out.slope = 0;
      out.halfWidth = 0;
      out.latCenter = 0;
      const wt = wrapT(t);
      for (let i = 0; i < ramps.length; i += 1) {
        const r = ramps[i];
        const lc = r.lateralOffset || 0;
        if (Math.abs(lat - lc) > r.halfWidth) continue;
        let dt = wt - r.tStart;
        if (dt < -0.5) dt += 1;
        else if (dt > 0.5) dt -= 1;
        if (dt >= 0 && dt <= r.spanT) {
          out.onRamp = true;
          out.rampId = r.id;
          out.u = dt / Math.max(1e-5, r.spanT);
          out.height = r.height * (1.7 * out.u * out.u - 0.7 * out.u * out.u * out.u);
          out.slope = (r.height / r.length) * (3.4 * out.u - 2.1 * out.u * out.u);
          out.halfWidth = r.halfWidth;
          out.latCenter = lc;
          return out;
        }
      }
      return out;
    },
    sampleBoostPad(t, lat, out) {
      out.onBoost = false;
      out.padId = -1;
      out.u = 0;
      const wt = wrapT(t);
      for (let i = 0; i < boostPads.length; i += 1) {
        const b = boostPads[i];
        const lc = b.lateralOffset || 0;
        if (Math.abs(lat - lc) > b.halfWidth) continue;
        let dt = wt - b.tStart;
        if (dt < -0.5) dt += 1;
        else if (dt > 0.5) dt -= 1;
        if (dt >= 0 && dt <= b.spanT) {
          out.onBoost = true;
          out.padId = b.id;
          out.u = dt / Math.max(1e-5, b.spanT);
          return out;
        }
      }
      return out;
    },
  };
}

// =========================================================
// Synthetic Deterministic Track Archetypes (10 Distinct Shapes)
// =========================================================
const TRACKS = {
  simpleOval: Array.from({ length: 28 }, (_, i) => {
    const a = (i / 28) * Math.PI * 2;
    return { x: 400 + Math.cos(a) * 280, y: 240 + Math.sin(a) * 130 };
  }),
  longStraightHairpins: [
    { x: 100, y: 120 }, { x: 260, y: 120 }, { x: 420, y: 120 }, { x: 580, y: 120 },
    { x: 740, y: 120 }, { x: 820, y: 165 }, { x: 820, y: 245 }, { x: 740, y: 290 },
    { x: 580, y: 290 }, { x: 420, y: 290 }, { x: 260, y: 290 }, { x: 100, y: 290 },
    { x: 40, y: 245 }, { x: 40, y: 165 },
  ],
  technicalChicane: [
    { x: 100, y: 120 }, { x: 240, y: 120 }, { x: 340, y: 65 }, { x: 440, y: 150 },
    { x: 550, y: 75 }, { x: 680, y: 120 }, { x: 740, y: 240 }, { x: 640, y: 350 },
    { x: 500, y: 310 }, { x: 390, y: 380 }, { x: 240, y: 340 }, { x: 90, y: 270 },
  ],
  sweepingSCurves: [
    { x: 110, y: 110 }, { x: 280, y: 70 }, { x: 460, y: 130 }, { x: 640, y: 80 },
    { x: 760, y: 170 }, { x: 700, y: 290 }, { x: 540, y: 260 }, { x: 420, y: 345 },
    { x: 260, y: 310 }, { x: 130, y: 345 }, { x: 60, y: 230 },
  ],
  irregularLoop: [
    { x: 120, y: 90 }, { x: 330, y: 70 }, { x: 510, y: 140 }, { x: 680, y: 90 },
    { x: 750, y: 220 }, { x: 630, y: 340 }, { x: 460, y: 250 }, { x: 370, y: 370 },
    { x: 190, y: 340 }, { x: 80, y: 230 },
  ],
  tightConsecutiveCorners: [
    { x: 120, y: 100 }, { x: 280, y: 100 }, { x: 350, y: 200 }, { x: 460, y: 100 },
    { x: 620, y: 100 }, { x: 680, y: 220 }, { x: 580, y: 340 }, { x: 430, y: 270 },
    { x: 310, y: 360 }, { x: 150, y: 330 }, { x: 90, y: 210 },
  ],
  complexGrandPrix: [
    { x: 90, y: 110 }, { x: 260, y: 90 }, { x: 460, y: 90 }, { x: 660, y: 110 },
    { x: 770, y: 185 }, { x: 730, y: 295 }, { x: 610, y: 300 }, { x: 540, y: 215 },
    { x: 450, y: 215 }, { x: 410, y: 330 }, { x: 510, y: 405 }, { x: 360, y: 455 },
    { x: 200, y: 430 }, { x: 110, y: 340 }, { x: 180, y: 245 }, { x: 80, y: 190 },
  ],
  smallLoop: Array.from({ length: 16 }, (_, i) => {
    const a = (i / 16) * Math.PI * 2;
    return { x: 200 + Math.cos(a) * 32, y: 200 + Math.sin(a) * 24 };
  }),
  hairpinStartLoop: [
    // Starts right on a sharp 90-deg corner vertex (index 0) -> tests straightaway start rotation!
    { x: 100, y: 100 }, { x: 250, y: 100 }, { x: 450, y: 100 }, { x: 650, y: 100 },
    { x: 700, y: 200 }, { x: 650, y: 300 }, { x: 450, y: 300 }, { x: 250, y: 300 },
    { x: 100, y: 300 }, { x: 100, y: 200 },
  ],
  invalidFigure8: Array.from({ length: 24 }, (_, i) => {
    const a = (i / 24) * Math.PI * 2;
    return { x: 400 + Math.sin(a) * 220, y: 240 + Math.sin(a * 2) * 140 };
  }),
};

console.log('Running Track Racer Stage 11 Track Variety & AI Compatibility Suite...\n');

// ---------------------------------------------------------
// 1. All 9 valid diverse track shapes generate cleanly with 0 folds & valid geometry
// ---------------------------------------------------------
runTest('1. All 9 diverse valid track shapes generate with 0 folded quads, valid curvature & safe features', () => {
  const validKeys = [
    'simpleOval',
    'longStraightHairpins',
    'technicalChicane',
    'sweepingSCurves',
    'irregularLoop',
    'tightConsecutiveCorners',
    'complexGrandPrix',
    'smallLoop',
    'hairpinStartLoop',
  ];

  for (const key of validKeys) {
    const track = buildHeadlessTrack(TRACKS[key]);
    assert.ok(track.length > 750, `${key} length too short: ${track.length}`);
    assert.ok(track.profile && track.profile.archetype, `${key} missing profile classification`);

    // Verify all ramps & boost pads stay inside safe road margins & away from t=0 arch
    for (const r of track.ramps) {
      assert.ok(r.tStart >= CONFIG.ramps.minStartClearT && r.tStart <= 1 - CONFIG.ramps.minStartClearT, `${key} ramp too close to start`);
      assert.ok(Math.abs(r.lateralOffset) + r.halfWidth <= CONFIG.roadHalfWidth - CONFIG.ramps.edgeMargin + 1e-6);
    }
    for (const b of track.boostPads) {
      assert.ok(b.tStart >= CONFIG.boostPads.minStartClearT && b.tStart <= 1 - CONFIG.boostPads.minStartClearT, `${key} boost too close to start`);
      assert.ok(Math.abs(b.lateralOffset) + b.halfWidth <= CONFIG.roadHalfWidth - CONFIG.boostPads.edgeMargin + 1e-6);
    }
  }

  // Invalid self-intersecting figure-8 is rejected cleanly
  const bad = validateTrackGeometry(TRACKS.invalidFigure8);
  assert.equal(bad.ok, false, 'Figure-8 self-intersection must be rejected');
});

// ---------------------------------------------------------
// 2. Start/Finish straightaway alignment avoids placing t=0 inside a tight hairpin
// ---------------------------------------------------------
runTest('2. Start/Finish alignment rotates t=0 off sharp corners onto a clean straightaway', () => {
  const track = buildHeadlessTrack(TRACKS.hairpinStartLoop);
  const startCurv = Math.abs(track.getCurvatureAt(0));
  assert.ok(
    startCurv < 0.012,
    `Expected t=0 to sit on a straightaway (|k| < 0.012), got ${startCurv.toFixed(4)}`,
  );
});

// ---------------------------------------------------------
// 3. Different track shapes produce genuinely distinct measurable characteristics
// ---------------------------------------------------------
runTest('3. Different drawn track shapes produce measurably distinct track profiles & racing rhythms', () => {
  const oval = buildHeadlessTrack(TRACKS.simpleOval);
  const chicane = buildHeadlessTrack(TRACKS.technicalChicane);
  const grandPrix = buildHeadlessTrack(TRACKS.complexGrandPrix);

  assert.ok(
    oval.profile.straightRatio > chicane.profile.straightRatio,
    `Oval straightRatio (${oval.profile.straightRatio.toFixed(2)}) should exceed chicane (${chicane.profile.straightRatio.toFixed(2)})`,
  );
  assert.ok(
    chicane.profile.directionChanges >= 2 || grandPrix.profile.directionChanges >= 2,
    `Chicane/GP tracks should register direction changes (${chicane.profile.directionChanges}, ${grandPrix.profile.directionChanges})`,
  );
  assert.ok(
    grandPrix.profile.cornerCount > oval.profile.cornerCount,
    `Complex GP corners (${grandPrix.profile.cornerCount}) should exceed simple oval (${oval.profile.cornerCount})`,
  );
});

// ---------------------------------------------------------
// 4. Projection, wrong-way detection, lap validation & off-road recovery across diverse shapes
// ---------------------------------------------------------
runTest('4. Projection, lap validation & off-road recovery remain stable across chicanes, S-curves & GP layouts', () => {
  const projNear = { t: 0, lateralDist: 0, tanX: 0, tanZ: -1 };
  const projGlob = { t: 0, lateralDist: 0, tanX: 0, tanZ: -1 };
  const p = new THREE.Vector3();
  const lat = new THREE.Vector3();

  for (const key of ['technicalChicane', 'sweepingSCurves', 'complexGrandPrix', 'irregularLoop']) {
    const track = buildHeadlessTrack(TRACKS[key]);
    // Sample 24 points around the loop offset +6u laterally and verify near & global projections match
    for (let k = 0; k < 24; k += 1) {
      const t = k / 24;
      track.getPointAt(t, p);
      track.getLateralAt(t, lat);
      const wx = p.x + lat.x * 6.0;
      const wz = p.z + lat.z * 6.0;
      track.projectPointNear(wx, wz, t, projNear);
      track.projectPointGlobal(wx, wz, projGlob);
      assert.ok(Math.abs(projNear.lateralDist - 6.0) < 0.8, `${key} near projection drift at t=${t}: ${projNear.lateralDist}`);
      assert.ok(Math.abs(projGlob.lateralDist - 6.0) < 0.8, `${key} global projection drift at t=${t}: ${projGlob.lateralDist}`);
    }

    // Verify off-road recovery places car cleanly back on safe asphalt without lap exploit
    const state = createPlayerState();
    track.getPointAt(0.25, p);
    track.getLateralAt(0.25, lat);
    state.x = p.x + lat.x * 50;
    state.z = p.z + lat.z * 50;
    state.t = 0.25;
    state.progress = 0.25;
    const prevProg = state.progress;
    recoverPlayerToTrack(state, track, 0.25);
    assert.ok(Math.abs(state.lateralDist) < CONFIG.roadHalfWidth * 0.6, `${key} recovery did not place on safe asphalt: ${state.lateralDist}`);
    assert.ok(state.progress <= prevProg + 0.05, `${key} recovery must not grant skipped lap progress`);
  }
});

// ---------------------------------------------------------
// 5. Full 4-bot AI compatibility across 5 diverse track archetypes (zero NaNs, escapes, or stuck bots)
// ---------------------------------------------------------
runTest('5. AI BotPool navigates oval, long-straight hairpins, chicanes, S-curves & complex GP cleanly', () => {
  const aiTracks = [
    'simpleOval',
    'longStraightHairpins',
    'technicalChicane',
    'sweepingSCurves',
    'complexGrandPrix',
  ];
  const maxSafeLane = CONFIG.roadHalfWidth * CONFIG.bots.maxSafeLaneFraction;

  for (const key of aiTracks) {
    const track = buildHeadlessTrack(TRACKS[key]);
    const scene = new THREE.Scene();
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const pool = new BotPool(scene, mat);
    pool.reset(track, 1100 + aiTracks.indexOf(key), 'hard');

    const player = createPlayerState();
    player.t = 0.5;
    player.lateralDist = 28; // out of bots' way

    for (let step = 0; step < 60 * 18; step += 1) {
      pool.update(1 / 60, track, player, true);
      for (const b of pool.bots) {
        assert.ok(Number.isFinite(b.x) && Number.isFinite(b.z) && Number.isFinite(b.speed), `${key} bot NaN state`);
        assert.ok(Math.abs(b.lateralOffset) <= maxSafeLane + 0.15, `${key} bot left safe road: ${b.lateralOffset.toFixed(2)}`);
      }
    }

    for (const b of pool.bots) {
      assert.ok(b.progress > 0.35, `${key} bot stalled/stuck: progress=${b.progress.toFixed(3)}`);
    }

    pool.dispose();
    mat.dispose();
  }
});

// ---------------------------------------------------------
// 6. Stage 11.1 — Deterministic Track Identity Classification & Preview Binding
// ---------------------------------------------------------
runTest('6. Stage 11.1: Track Identity classifies Speedway, Flowing, Technical, Chicane, Mixed fallback & edge cases deterministically', () => {
  // Deterministic geometry-backed checks on synthetic curvature profiles
  const n = 320;

  // Speedway: mostly straight (>60%) with 2 gentle bends
  const speedwayK = new Float32Array(n);
  for (let i = 40; i < 65; i += 1) speedwayK[i] = 0.016;
  for (let i = 200; i < 225; i += 1) speedwayK[i] = 0.016;
  const pSpeed = analyzeTrackCharacteristics(speedwayK, 1200);
  assert.equal(pSpeed.archetype, 'Speedway');
  assert.equal(pSpeed.description, TRACK_IDENTITY_DESCRIPTIONS.Speedway);

  // Technical Circuit: multiple tight corners (>= 3 tight peaks)
  const techK = new Float32Array(n);
  for (let i = 20; i < 50; i += 1) techK[i] = 0.028;
  for (let i = 100; i < 130; i += 1) techK[i] = 0.029;
  for (let i = 180; i < 210; i += 1) techK[i] = 0.027;
  for (let i = 250; i < 280; i += 1) techK[i] = 0.026;
  const pTech = analyzeTrackCharacteristics(techK, 1100);
  assert.equal(pTech.archetype, 'Technical Circuit');
  assert.equal(pTech.description, TRACK_IDENTITY_DESCRIPTIONS['Technical Circuit']);

  // Chicane Sprint: frequent alternating L/R direction reversals
  const chicaneK = new Float32Array(n);
  for (let i = 20; i < 45; i += 1) chicaneK[i] = 0.018;
  for (let i = 45; i < 70; i += 1) chicaneK[i] = -0.018;
  for (let i = 120; i < 145; i += 1) chicaneK[i] = 0.019;
  for (let i = 145; i < 170; i += 1) chicaneK[i] = -0.019;
  const pChicane = analyzeTrackCharacteristics(chicaneK, 1150);
  assert.equal(pChicane.archetype, 'Chicane Sprint');
  assert.equal(pChicane.description, TRACK_IDENTITY_DESCRIPTIONS['Chicane Sprint']);

  // Flowing / Mixed fallback: moderate sweeping bends (~40% straight, 2 sweeping corners)
  const flowingK = new Float32Array(n);
  for (let i = 0; i < 95; i += 1) flowingK[i] = 0.010;
  for (let i = 160; i < 255; i += 1) flowingK[i] = 0.010;
  const pFlow = analyzeTrackCharacteristics(flowingK, 1180);
  assert.equal(pFlow.archetype, 'Flowing Circuit');
  assert.equal(pFlow.description, TRACK_IDENTITY_DESCRIPTIONS['Flowing Circuit']);

  // Empty / edge-case curvature falls back safely without throwing
  const pEmpty = analyzeTrackCharacteristics(new Float32Array(0), 0);
  assert.equal(pEmpty.archetype, 'Flowing Circuit');

  // validateTrackGeometry returns deterministic profile for valid drawn tracks & null for invalid
  const v1 = validateTrackGeometry(TRACKS.simpleOval);
  const v2 = validateTrackGeometry(TRACKS.simpleOval);
  assert.equal(v1.ok, true);
  assert.ok(v1.profile && v1.profile.archetype && v1.profile.description);
  assert.equal(v1.profile.archetype, v2.profile.archetype, 'Classification must be deterministic');
  assert.equal(v1.profile.cornerCount, v2.profile.cornerCount);

  const vBad = validateTrackGeometry(TRACKS.invalidFigure8);
  assert.equal(vBad.ok, false);
  assert.equal(vBad.profile, null);

  // Track preview UI element exists in index.html
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="track-preview-bar"/, 'Track preview bar must exist on DRAW screen');
  assert.match(html, /id="track-preview-identity"/);
  assert.match(html, /id="track-preview-desc"/);
});

console.log(`\n${passed} / 6 Stage 11 / 11.1 track variety, identity & AI compatibility tests passed.`);
