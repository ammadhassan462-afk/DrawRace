import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CONFIG } from '../src/config.js';
import { prepareTrackPoints, validateTrackGeometry } from '../src/trackBuilder.js';
import { createPlayerState, stepPlayerPhysics } from '../src/playerPhysics.js';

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
 * Verify that the final 3D ribbon at full width (roadHalfWidth + curbWidth) has
 * ZERO folded quads and ZERO NaN coordinates across all CONFIG.trackSamples segments.
 */
function assertRibbonClean(worldPoints) {
  const curve = new THREE.CatmullRomCurve3(worldPoints, true, 'catmullrom', 0.5);
  const segCount = CONFIG.trackSamples;
  const spaced = curve.getSpacedPoints(segCount);
  const halfTotal = CONFIG.roadHalfWidth + CONFIG.curbWidth;

  const tanX = new Float32Array(segCount);
  const tanZ = new Float32Array(segCount);
  const latX = new Float32Array(segCount);
  const latZ = new Float32Array(segCount);

  for (let i = 0; i < segCount; i += 1) {
    const prev = spaced[(i - 1 + segCount) % segCount];
    const next = spaced[(i + 1) % segCount];
    const tx = next.x - prev.x;
    const tz = next.z - prev.z;
    const len = Math.hypot(tx, tz) || 1;
    tanX[i] = tx / len;
    tanZ[i] = tz / len;
    latX[i] = -tanZ[i];
    latZ[i] = tanX[i];
    assert.ok(Number.isFinite(spaced[i].x) && Number.isFinite(spaced[i].z), 'NaN point in spline');
  }

  for (let i = 0; i < segCount; i += 1) {
    const j = (i + 1) % segCount;
    const p0 = spaced[i];
    const p1 = spaced[j];
    const avgTx = (tanX[i] + tanX[j]) * 0.5;
    const avgTz = (tanZ[i] + tanZ[j]) * 0.5;
    const dotR = (p1.x + latX[j] * halfTotal - (p0.x + latX[i] * halfTotal)) * avgTx +
      (p1.z + latZ[j] * halfTotal - (p0.z + latZ[i] * halfTotal)) * avgTz;
    const dotL = (p1.x - latX[j] * halfTotal - (p0.x - latX[i] * halfTotal)) * avgTx +
      (p1.z - latZ[j] * halfTotal - (p0.z - latZ[i] * halfTotal)) * avgTz;
    assert.ok(dotR > 0 && dotL > 0, `Folded quad at segment ${i} (dotR=${dotR.toFixed(3)}, dotL=${dotL.toFixed(3)})`);
  }

  return curve.getLength();
}

console.log('Running Track Racer Creative Track Validation & Repair Suite...\n');

// 1. Standard oval
const standardOval = Array.from({ length: 24 }, (_, i) => {
  const a = (i / 24) * Math.PI * 2;
  return { x: 400 + Math.cos(a) * 240, y: 240 + Math.sin(a) * 140 };
});
runTest('1. Standard oval -> accepted cleanly with 0 folded quads', () => {
  const res = prepareTrackPoints(standardOval);
  assert.equal(res.ok, true, res.reason);
  assertRibbonClean(res.worldPoints);
});

// 2. Wide irregular loop
const wideIrregular = [
  { x: 100, y: 120 }, { x: 260, y: 80 }, { x: 440, y: 110 }, { x: 610, y: 70 },
  { x: 740, y: 150 }, { x: 710, y: 270 }, { x: 590, y: 310 }, { x: 480, y: 240 },
  { x: 360, y: 340 }, { x: 210, y: 350 }, { x: 90, y: 280 }, { x: 70, y: 190 },
];
runTest('2. Wide irregular loop -> accepted with 0 folded quads', () => {
  const res = prepareTrackPoints(wideIrregular);
  assert.equal(res.ok, true, res.reason);
  assertRibbonClean(res.worldPoints);
});

// 3. Tight S-curve
const tightSCurve = [
  { x: 120, y: 80 }, { x: 300, y: 70 }, { x: 480, y: 90 }, { x: 650, y: 120 },
  { x: 680, y: 210 }, { x: 540, y: 230 }, { x: 440, y: 195 }, { x: 360, y: 255 },
  { x: 470, y: 315 }, { x: 320, y: 370 }, { x: 160, y: 340 }, { x: 90, y: 220 },
];
runTest('3. Tight S-curve -> repaired/accepted with 0 folded quads', () => {
  const res = prepareTrackPoints(tightSCurve);
  assert.equal(res.ok, true, res.reason);
  assertRibbonClean(res.worldPoints);
});

// 4. Track with sharp bends (boxy L-circuit with 90-degree corners & hairpin)
const sharpBends = [
  { x: 100, y: 100 }, { x: 250, y: 100 }, { x: 400, y: 100 }, { x: 550, y: 100 },
  { x: 550, y: 210 }, { x: 360, y: 210 }, { x: 360, y: 330 }, { x: 550, y: 330 },
  { x: 550, y: 420 }, { x: 320, y: 420 }, { x: 100, y: 420 }, { x: 100, y: 260 },
];
runTest('4. Track with sharp bends & 90-deg corners -> locally repaired & accepted', () => {
  const res = prepareTrackPoints(sharpBends);
  assert.equal(res.ok, true, res.reason);
  assertRibbonClean(res.worldPoints);
});

// 5. Narrow section between nearby segments (peanut / dumbbell)
const narrowPeanut = [
  { x: 120, y: 100 }, { x: 260, y: 80 }, { x: 380, y: 145 }, { x: 500, y: 80 },
  { x: 650, y: 100 }, { x: 700, y: 210 }, { x: 650, y: 320 }, { x: 500, y: 340 },
  { x: 380, y: 220 }, { x: 260, y: 340 }, { x: 120, y: 320 }, { x: 70, y: 210 },
];
runTest('5. Narrow section between nearby segments -> separated/accepted with 0 folds', () => {
  const res = prepareTrackPoints(narrowPeanut);
  assert.equal(res.ok, true, res.reason);
  assertRibbonClean(res.worldPoints);
});

// 6. Figure-eight (true self-intersection -> MUST be rejected with clear message)
const figure8 = Array.from({ length: 24 }, (_, i) => {
  const a = (i / 24) * Math.PI * 2;
  return { x: 400 + Math.sin(a) * 220, y: 240 + Math.sin(a * 2) * 140 };
});
runTest('6. Figure-eight self-intersection -> rejected with clear message', () => {
  const res = validateTrackGeometry(figure8);
  assert.equal(res.ok, false);
  assert.match(res.reason, /crosses itself/i);
});

// 7. Nearly closed track + minor closure overshoot (player stops slightly short or overshoots start dot)
const nearlyClosed = Array.from({ length: 20 }, (_, i) => {
  const a = (i / 24) * Math.PI * 2; // stops at ~300 deg leaving a 60-deg closing gap
  return { x: 400 + Math.cos(a) * 220, y: 240 + Math.sin(a) * 140 };
});
const slightOvershoot = [
  ...standardOval,
  { x: standardOval[0].x - 10, y: standardOval[0].y + 25 }, // tiny tail overshoot crossing seam
];
runTest('7. Nearly closed gap & slight closure overshoot -> auto-repaired & accepted', () => {
  const r1 = prepareTrackPoints(nearlyClosed);
  assert.equal(r1.ok, true, r1.reason);
  assertRibbonClean(r1.worldPoints);

  const r2 = prepareTrackPoints(slightOvershoot);
  assert.equal(r2.ok, true, r2.reason);
  assertRibbonClean(r2.worldPoints);
});

// 8. Very small valid drawing (60x45px loop -> scales up cleanly to 420x420)
const verySmallLoop = Array.from({ length: 16 }, (_, i) => {
  const a = (i / 16) * Math.PI * 2;
  return { x: 200 + Math.cos(a) * 30, y: 200 + Math.sin(a) * 22 };
});
runTest('8. Very small drawing (60x45px loop) -> scales & accepted with 0 folds', () => {
  const res = prepareTrackPoints(verySmallLoop);
  assert.equal(res.ok, true, res.reason);
  assertRibbonClean(res.worldPoints);
});

// 9. Very large winding drawing (1200x700px multi-corner circuit)
const veryLargeWinding = [
  { x: 80, y: 120 }, { x: 340, y: 70 }, { x: 640, y: 130 }, { x: 960, y: 60 },
  { x: 1180, y: 180 }, { x: 1120, y: 420 }, { x: 940, y: 640 }, { x: 700, y: 540 },
  { x: 520, y: 660 }, { x: 240, y: 620 }, { x: 60, y: 450 }, { x: 150, y: 290 },
];
runTest('9. Very large winding drawing -> accepted with 0 folds', () => {
  const res = prepareTrackPoints(veryLargeWinding);
  assert.equal(res.ok, true, res.reason);
  assertRibbonClean(res.worldPoints);
});

// 10. Creative asymmetric track with sharp inner kink (previously triggered "Track too tight, redraw")
const tightCreativeTrack = [
  { x: 150, y: 100 }, { x: 350, y: 90 }, { x: 550, y: 110 }, { x: 660, y: 190 },
  { x: 630, y: 310 }, { x: 510, y: 340 }, { x: 450, y: 230 }, { x: 410, y: 225 },
  { x: 370, y: 340 }, { x: 220, y: 360 }, { x: 110, y: 280 }, { x: 100, y: 170 },
];
runTest('10. Creative asymmetric track with tight inner bend -> repaired, accepted & drivable', () => {
  const res = prepareTrackPoints(tightCreativeTrack);
  assert.equal(res.ok, true, res.reason);
  const trackLen = assertRibbonClean(res.worldPoints);
  assert.ok(trackLen > 700, `Expected reasonable track length, got ${trackLen}`);

  // Quick physics drivability sanity check on the repaired track
  const s = createPlayerState();
  const proj = { t: 0, lateralDist: 0, tanX: 0, tanZ: -1 };
  for (let i = 0; i < 60; i += 1) {
    stepPlayerPhysics(s, { accel: true, brake: false, steer: 0 }, 1 / 60, null, proj, false);
  }
  assert.ok(s.speed > 18, `Player car should accelerate normally, got ${s.speed}`);
});

console.log(`\n${passed} / 10 creative track tests passed.`);

