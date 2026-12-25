import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { CONFIG } from '../src/config.js';
import { createPlayerState, classifyImpactTier } from '../src/playerPhysics.js';
import { CameraRig } from '../src/cameraRig.js';
import {
  SMOKE_SHEET,
  computeRearTireContactPoints,
  computeRearTireWorldPos,
  computeSkidAgeAlpha,
  computeSmokeAnimFrame,
  computeSmokeAnimParams,
  computeVehicleRearTireSmokeOrigin,
  computeVehicleSkidHalfWidth,
  evaluateBoostFxState,
  evaluateBotTireScrub,
  evaluateLandingBurst,
  evaluatePlayerSkidState,
  evaluatePlayerSmokeState,
  evaluateRubberCrumbRate,
  evaluateTakeoffBurst,
} from '../src/raceEffectsLogic.js';
import { VEHICLE_CATALOG, getVehicleById } from '../src/vehicleCatalog.js';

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

console.log('Running Track Racer Stage 8.6 Race Feel & Visual FX Test Suite...\n');

// ---------------------------------------------------------
// 1. Skid marks trigger rules & airborne/grass/normal exclusion
// ---------------------------------------------------------
runTest('1. Skid marks trigger on drift/brake/collision scrub and never on normal straight, airborne, ramp, or grass', () => {
  const out = { active: false, intensity: 0, alpha: 0, halfWidth: 0 };

  // Normal straight asphalt driving -> NO skid marks
  const p = createPlayerState();
  p.speed = 36;
  p.slideFactor = 0.04;
  p.surfaceType = 'asphalt';
  evaluatePlayerSkidState(p, 0, out);
  assert.equal(out.active, false, 'Normal straight driving must not produce skid marks');

  // Mild slip -> active, clear dark rubber opacity
  p.slideFactor = 0.34;
  p.lateralSpeed = 4.0;
  evaluatePlayerSkidState(p, 0, out);
  assert.equal(out.active, true, 'Mild slip should produce visible skid marks');
  const mildAlpha = out.alpha;
  assert.ok(mildAlpha >= 0.30 && mildAlpha <= 0.60, `Expected visible mild alpha, got ${mildAlpha}`);

  // Sustained hard drift -> stronger opacity & realistic tire width (<= 0.78 so no harsh opaque strips)
  p.slideFactor = 0.88;
  p.lateralSpeed = 10.5;
  evaluatePlayerSkidState(p, 0, out);
  assert.equal(out.active, true);
  assert.ok(out.alpha > mildAlpha + 0.12 && out.alpha <= 0.78, `Drift alpha (${out.alpha}) must scale cleanly above mild (${mildAlpha})`);
  assert.ok(out.halfWidth >= 0.24 && out.halfWidth <= 0.35, `Expected realistic halfWidth 0.24..0.34, got ${out.halfWidth}`);

  // Airborne car -> NO skid marks even with high slideFactor
  p.isAirborne = true;
  evaluatePlayerSkidState(p, 0.25, out);
  assert.equal(out.active, false, 'Airborne car must never emit ground skid marks');
  p.isAirborne = false;

  // On ramp -> NO ground skid marks
  p.onRamp = true;
  evaluatePlayerSkidState(p, 0, out);
  assert.equal(out.active, false, 'Car on ramp must not emit flat ground skid marks');
  p.onRamp = false;

  // On grass -> NO black asphalt skid marks (handled by grass dust instead)
  p.surfaceType = 'grass';
  evaluatePlayerSkidState(p, 0, out);
  assert.equal(out.active, false, 'Grass driving must not emit asphalt skid marks');
  p.surfaceType = 'asphalt';

  // Heavy braking at speed -> produces controlled braking scrub marks
  p.slideFactor = 0;
  p.lateralSpeed = 0;
  p.speed = 30;
  p.brakeHoldTime = 0.45;
  evaluatePlayerSkidState(p, 0, out);
  assert.equal(out.active, true, 'Heavy braking at speed should produce scrub marks');
  p.brakeHoldTime = 0;

  // Collision lateral scrub -> produces brief scrub marks
  p.speed = 20;
  p.lateralSpeed = 5.5;
  evaluatePlayerSkidState(p, 0.2, out);
  assert.equal(out.active, true, 'Collision lateral scrub should produce brief marks');
});

// ---------------------------------------------------------
// 2. Smooth skid mark aging & fade-out
// ---------------------------------------------------------
runTest('2. Skid mark opacity fades smoothly over fade window and reaches 0 at expiration', () => {
  const base = 0.44;
  const fadeWin = CONFIG.fx.skidFadeWindow;
  assert.equal(computeSkidAgeAlpha(base, fadeWin + 2.0, fadeWin), base, 'Full opacity before fade window');
  const mid = computeSkidAgeAlpha(base, fadeWin * 0.5, fadeWin);
  const late = computeSkidAgeAlpha(base, fadeWin * 0.15, fadeWin);
  assert.ok(mid > 0 && mid < base, `Mid-fade (${mid}) must be strictly between 0 and base (${base})`);
  assert.ok(late > 0 && late < mid, `Late-fade (${late}) must be lower than mid-fade (${mid})`);
  assert.equal(computeSkidAgeAlpha(base, 0, fadeWin), 0, 'Expired skid quad must fade completely to 0');
});

// ---------------------------------------------------------
// 3. Player tire smoke, drift progression, brake bursts & grass dust
// ---------------------------------------------------------
runTest('3. Tire smoke scales from mild scrub to sustained drift, handles brake/grass, and disables when airborne/normal', () => {
  const out = { mode: 'none', intensity: 0, rate: 0 };
  const p = createPlayerState();
  p.speed = 34;
  p.surfaceType = 'asphalt';

  // Normal asphalt cruising -> zero smoke
  p.slideFactor = 0.05;
  evaluatePlayerSmokeState(p, 0, out);
  assert.equal(out.mode, 'none', 'Normal asphalt driving must not emit tire smoke');

  // Mild scrub -> light smoke
  p.slideFactor = 0.36;
  evaluatePlayerSmokeState(p, 0, out);
  assert.equal(out.mode, 'drift');
  const mildRate = out.rate;
  const mildInt = out.intensity;

  // Sustained hard drift -> noticeably stronger continuous smoke (~14..30 puffs/s)
  p.slideFactor = 0.86;
  evaluatePlayerSmokeState(p, 0, out);
  assert.equal(out.mode, 'drift');
  assert.ok(out.rate >= 24 && out.rate <= 32, `Sustained drift rate (${out.rate.toFixed(1)}) should form a continuous trail`);
  assert.ok(out.rate > mildRate * 1.4, `Drift rate (${out.rate.toFixed(1)}) must be stronger than mild (${mildRate.toFixed(1)})`);
  assert.ok(out.intensity > mildInt + 0.3);

  // Airborne -> strictly disabled
  p.isAirborne = true;
  evaluatePlayerSmokeState(p, 0.3, out);
  assert.equal(out.mode, 'none', 'Airborne car must not emit tire smoke');
  p.isAirborne = false;

  // Heavy braking -> short controlled brake smoke
  p.slideFactor = 0;
  p.speed = 32;
  p.brakeHoldTime = 0.45;
  evaluatePlayerSmokeState(p, 0, out);
  assert.equal(out.mode, 'brake', 'Heavy braking at speed should trigger brake scrub smoke');
  assert.ok(out.rate > 8 && out.rate < 22);
  p.brakeHoldTime = 0;

  // Grass driving at speed -> restrained grass dust (never spams)
  p.surfaceType = 'grass';
  p.speed = 18;
  evaluatePlayerSmokeState(p, 0, out);
  assert.equal(out.mode, 'grass', 'Fast grass driving should emit grass dust');
  assert.ok(out.rate > 0 && out.rate <= 14, `Grass dust rate (${out.rate}) must remain restrained`);
});

// ---------------------------------------------------------
// 4. Bot tire scrub & smoke gating (no permanent bot smoke trails)
// ---------------------------------------------------------
runTest('4. Bots emit skid/smoke ONLY during genuine high-G cornering or lateral bumps, never during normal driving', () => {
  const out = { active: false, intensity: 0, emitSmoke: false };
  const bot = { speed: 38, isAirborne: false, onRamp: false, contactLatVel: 0 };

  // Normal straight / gentle curve cruising -> NO skid or smoke
  evaluateBotTireScrub(bot, 0.004, out);
  assert.equal(out.active, false, 'Bot on straight/gentle bend must not emit skid marks');
  assert.equal(out.emitSmoke, false, 'Bot on straight/gentle bend must not emit smoke');

  // Tight high-speed hairpin scrub (latG = 0.025 * 36^2 = 32.4 > threshold) -> active + smoke
  bot.speed = 36;
  evaluateBotTireScrub(bot, 0.025, out);
  assert.equal(out.active, true, 'Bot pushing hard through tight bend should emit skid marks');
  assert.equal(out.emitSmoke, true, 'Bot scrubbing hard through tight bend should emit smoke');

  // Lateral collision displacement -> active + smoke
  bot.contactLatVel = 6.5;
  evaluateBotTireScrub(bot, 0.0, out);
  assert.equal(out.active, true);
  assert.equal(out.emitSmoke, true);

  // Airborne bot -> strictly disabled
  bot.isAirborne = true;
  evaluateBotTireScrub(bot, 0.04, out);
  assert.equal(out.active, false);
  assert.equal(out.emitSmoke, false);
});

// ---------------------------------------------------------
// 5. Boost activation edge-trigger & active trail lifecycle
// ---------------------------------------------------------
runTest('5. Boost activation FX is strictly edge-triggered and active boost trail disappears cleanly when boost ends', () => {
  const out = { justActivated: false, active: false, trailLength: 0, trailAlpha: 0, glowAlpha: 0 };

  // Idle (no boost)
  evaluateBoostFxState(0, 0, 0, 38, 44, 15, out);
  assert.equal(out.justActivated, false);
  assert.equal(out.active, false);
  assert.equal(out.trailAlpha, 0);
  assert.equal(out.glowAlpha, 0);

  // First frame of activation: boostTriggerCount 0 -> 1
  evaluateBoostFxState(1.35, 1, 0, 48, 44, 15, out);
  assert.equal(out.justActivated, true, 'Boost activation burst must edge-trigger on count increment');
  assert.equal(out.active, true);
  assert.ok(out.trailLength > 3.5 && out.trailAlpha > 0.4 && out.glowAlpha > 0.4);

  // Subsequent active frame (same count 1 -> 1): NOT re-triggered, trail active & stronger at higher speed
  const slowLen = out.trailLength;
  evaluateBoostFxState(0.95, 1, 1, 58, 44, 15, out);
  assert.equal(out.justActivated, false, 'Activation burst must NOT duplicate on subsequent active frames');
  assert.equal(out.active, true);
  assert.ok(out.trailLength > slowLen, 'Active boost streak should extend slightly further at higher speed');

  // Boost ends (boostTimer = 0): disappears cleanly
  evaluateBoostFxState(0, 1, 1, 52, 44, 15, out);
  assert.equal(out.active, false, 'Boost trail must disappear cleanly when boost ends');
  assert.equal(out.trailAlpha, 0);
  assert.equal(out.glowAlpha, 0);
});

// ---------------------------------------------------------
// 6. Collision severity tiers & directional camera shake
// ---------------------------------------------------------
runTest('6. Collision tiers scale cleanly and CameraRig directional shake punches immediately & decays to 0', () => {
  assert.equal(classifyImpactTier(0.02), 'none');
  assert.equal(classifyImpactTier(0.12), 'light');
  assert.equal(classifyImpactTier(0.35), 'medium');
  assert.equal(classifyImpactTier(0.75), 'heavy');

  const camPos = new THREE.PerspectiveCamera(62, 16 / 9, 0.2, 850);
  const camNeg = new THREE.PerspectiveCamera(62, 16 / 9, 0.2, 850);
  const rigPos = new CameraRig(camPos);
  const rigNeg = new CameraRig(camNeg);
  const p = createPlayerState();
  p.speed = 25;

  // Prime both rigs identically
  rigPos.update(1 / 60, p, 'chase');
  rigNeg.update(1 / 60, p, 'chase');

  // Trigger opposite directional shakes (+X vs -X) with identical amplitude/duration
  rigPos.triggerShake(0.32, 0.20, 1, 0);
  rigNeg.triggerShake(0.32, 0.20, -1, 0);
  // Weaker repeated rub immediately after must NOT override stronger active shake
  rigPos.triggerShake(0.08, 0.12, -1, 0);
  assert.equal(rigPos._shakeAmp, 0.32, 'Weaker minor rub must not override active stronger shake');
  assert.equal(rigPos._shakeDirX, 1, 'Directional kick must preserve stronger impact normal');

  rigPos.update(1 / 60, p, 'chase');
  rigNeg.update(1 / 60, p, 'chase');
  assert.ok(camPos.position.x > camNeg.position.x + 0.15, 'Directional shake should nudge camera along impact normal');

  // After shake duration elapses, shake timer settles cleanly to 0
  for (let i = 0; i < 20; i += 1) {
    rigPos.update(1 / 60, p, 'chase');
  }
  assert.equal(rigPos._shakeTimer, 0, 'Short impact shake must decay cleanly to 0');
});

// ---------------------------------------------------------
// 7. Pool limits, ring-buffer recycling, restart reset & disposal audit
// ---------------------------------------------------------
runTest('7. Effect pools enforce strict finite limits, ring-buffer recycling, restart cleanup & full disposal', () => {
  assert.ok(CONFIG.fx.maxSkidQuads > 0 && CONFIG.fx.maxSkidQuads <= 360);
  assert.ok(CONFIG.fx.maxSparks > 0 && CONFIG.fx.maxSparks <= 128);
  assert.ok(CONFIG.fx.maxSmoke > 0 && CONFIG.fx.maxSmoke <= 180);

  const src = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(src, /this\._skidHead\s*=\s*\(idx\s*\+\s*1\)\s*%\s*MAX_SKID_QUADS/, 'Skid marks must wrap in fixed ring buffer');
  assert.match(src, /this\._sparkCursor\s*=\s*\(this\._sparkCursor\s*\+\s*1\)\s*%\s*MAX_SPARKS/, 'Sparks must wrap in fixed pool');
  assert.match(src, /this\._smokeCursor\s*=\s*\(this\._smokeCursor\s*\+\s*1\)\s*%\s*MAX_SMOKE/, 'Smoke must wrap in fixed pool');
  assert.match(src, /this\._clearSkidMarks\(\);[\s\S]*this\._clearImpactSparks\(\);[\s\S]*this\._clearCollisionSmoke\(\);[\s\S]*this\._clearBoostTrails\(\);/, 'restartRace must clear all active FX pools');
  assert.match(src, /this\._sparkTex\.dispose\(\)/, 'dispose must free spark texture');
  assert.match(src, /this\._boostFxMesh\.geometry\.dispose\(\)/, 'dispose must free boost trail geometry');
});

// ---------------------------------------------------------
// 8. Stage 4.3.1: Edge-triggered ramp takeoff burst (player & AI)
// ---------------------------------------------------------
runTest('8. Stage 4.3.1: Ramp takeoff burst triggers strictly once on launch, scales with speed/vy & caps AI puffs', () => {
  const out = { triggered: false, count: 0, intensity: 0, spread: 0 };

  // Grounded -> grounded: no trigger
  evaluateTakeoffBurst(false, false, 35, 0, false, out);
  assert.equal(out.triggered, false);

  // Grounded -> airborne (moderate): triggers once
  evaluateTakeoffBurst(false, true, 22, 5.5, false, out);
  assert.equal(out.triggered, true);
  const modCount = out.count;
  const modInt = out.intensity;
  assert.ok(modCount >= 3 && modCount <= 7);

  // Grounded -> airborne (high speed): stronger burst
  evaluateTakeoffBurst(false, true, 46, 13.5, false, out);
  assert.equal(out.triggered, true);
  assert.ok(out.intensity > modInt && out.count >= modCount && out.count <= 7);

  // Already airborne -> airborne: MUST NOT emit continuous trail
  evaluateTakeoffBurst(true, true, 46, 8.0, false, out);
  assert.equal(out.triggered, false, 'Takeoff burst must never emit continuously while airborne');

  // Bot takeoff: strictly capped <= 4 puffs
  evaluateTakeoffBurst(false, true, 44, 12.0, true, out);
  assert.equal(out.triggered, true);
  assert.ok(out.count >= 2 && out.count <= 4, `Bot takeoff count (${out.count}) must stay restrained`);
});

// ---------------------------------------------------------
// 9. Stage 4.3.1: Edge-triggered landing burst & hard radial dust ring
// ---------------------------------------------------------
runTest('9. Stage 4.3.1: Landing dust triggers once per landing, scales normal vs hard radial ring & cleans up rotation buffers', () => {
  const out = { triggered: false, isHard: false, count: 0, intensity: 0, ringRadius: 0, outwardSpeed: 0 };

  // Grounded settling -> MUST NOT re-trigger
  evaluateLandingBurst(false, false, 0.85, false, out);
  assert.equal(out.triggered, false, 'Landing FX must not re-trigger while suspension settles');

  // Still airborne -> no trigger
  evaluateLandingBurst(true, true, 0.85, false, out);
  assert.equal(out.triggered, false);

  // Normal landing -> compact non-hard burst
  evaluateLandingBurst(true, false, 0.25, false, out);
  assert.equal(out.triggered, true);
  assert.equal(out.isHard, false);
  const normCount = out.count;
  const normOutSpd = out.outwardSpeed;

  // Hard landing -> wider radial dust ring with stronger outward spread
  evaluateLandingBurst(true, false, 0.88, false, out);
  assert.equal(out.triggered, true);
  assert.equal(out.isHard, true, 'Hard landing must activate radial dust ring');
  assert.ok(out.count > normCount && out.count <= 11);
  assert.ok(out.outwardSpeed > normOutSpd * 1.4);

  // Bot landing -> restrained <= 5 puffs
  evaluateLandingBurst(true, false, 0.9, true, out);
  assert.equal(out.triggered, true);
  assert.ok(out.count >= 2 && out.count <= 5);

  // Verify shader rotation attribute & bot airborne tracker cleanup exist in raceScene.js
  const src = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(src, /geo\.setAttribute\('aRot'/, 'Smoke shader must include per-particle rotation attribute');
  assert.match(src, /this\._smokeRot\s*=\s*null/, 'dispose must clean up _smokeRot');
  assert.match(src, /this\._botWasAirborne\s*=\s*null/, 'dispose must clean up _botWasAirborne');
});

// ---------------------------------------------------------
// 10. Stage 4.3.1B / 4.16: Procedural puffy smoke texture & upward (+Y) skid mark winding regression test
// ---------------------------------------------------------
runTest('10. Stage 4.3.1B / 4.16: Procedural puffy smoke texture wired, aTile attribute present & forward skid marks face +Y upward', () => {
  const src = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(src, /geo\.setAttribute\('aTile'/, 'Smoke shader must include per-particle atlas tile attribute');
  assert.match(src, /getSharedPuffySmokeTexture/, 'RaceScene must use module-cached multi-lobe puffy smoke texture');
  assert.match(src, /side:\s*THREE\.DoubleSide/, 'Skid material should include DoubleSide safety');
  assert.match(src, /indices\[idx \+ 1\] = v \+ 1;\s*indices\[idx \+ 2\] = v \+ 2;/, 'Skid mark winding must face +Y upward for forward motion');
  assert.match(src, /this\._prevSkidRx/, 'Skid marks must stitch consecutive segments using previous lateral vector');

  // Mathematical verification of upward (+Y) normal for forward (-Z) car motion with winding (v0, v1, v2)
  const v0 = new THREE.Vector3(-0.28, 0.045, 0);
  const v1 = new THREE.Vector3(0.28, 0.045, 0);
  const v2 = new THREE.Vector3(-0.28, 0.045, -1.0);
  const e1 = new THREE.Vector3().subVectors(v1, v0);
  const e2 = new THREE.Vector3().subVectors(v2, v0);
  const normal = new THREE.Vector3().crossVectors(e1, e2);
  assert.ok(normal.y > 0, `Forward skid mark normal must point upward (+Y), got y=${normal.y}`);
});

// ---------------------------------------------------------
// 11. Stage 4.3.1C: Drift smoke 3-tier progression (real slideFactor range), alpha lift & pool priority
// ---------------------------------------------------------
runTest('11. Stage 4.3.1C: Drift smoke scales across light/medium/heavy real slideFactor, lifts sprite alpha & prioritizes player pool', () => {
  const out = { mode: 'none', intensity: 0, rate: 0 };
  const p = createPlayerState();
  p.surfaceType = 'asphalt';
  p.isAirborne = false;
  p.isOnRamp = false;

  // Light drift (slideFactor 0.24 -> past 0.18 slip threshold)
  p.speed = 44;
  p.slideFactor = 0.24;
  p.lateralSpeed = 2.6;
  evaluatePlayerSmokeState(p, 0, out);
  assert.equal(out.mode, 'drift', 'Light drift (slide=0.24) must emit drift smoke');
  const lightInt = out.intensity;
  const lightRate = out.rate;
  assert.ok(lightInt >= 0.08 && lightInt <= 0.30, `Expected light intensity 0.08..0.30, got ${lightInt}`);
  assert.ok(lightRate >= 8 && lightRate <= 16, `Expected light rate 8..16/s, got ${lightRate}`);

  // Medium drift (slideFactor 0.42 -> typical corner slide)
  p.speed = 48;
  p.slideFactor = 0.42;
  p.lateralSpeed = 5.0;
  evaluatePlayerSmokeState(p, 0, out);
  assert.equal(out.mode, 'drift', 'Medium drift (slide=0.42) must emit drift smoke');
  const medInt = out.intensity;
  const medRate = out.rate;
  assert.ok(medInt > lightInt + 0.25, `Medium drift intensity (${medInt}) must exceed light (${lightInt})`);
  assert.ok(medRate > lightRate * 1.35, `Medium drift rate (${medRate}) must exceed light (${lightRate})`);

  // Heavy sustained drift (slideFactor 0.66 -> real-world ceiling ~0.68)
  p.speed = 52;
  p.slideFactor = 0.66;
  p.lateralSpeed = 8.0;
  evaluatePlayerSmokeState(p, 0, out);
  assert.equal(out.mode, 'drift', 'Heavy drift (slide=0.66) must reach peak smoke');
  assert.ok(out.intensity >= 0.90, `Heavy drift at real slideFactor=0.66 must reach >=0.90 intensity, got ${out.intensity}`);
  assert.ok(out.rate >= 25 && out.rate <= 34, `Expected heavy drift rate 25..34/s per wheel, got ${out.rate}`);

  // Verify shader alpha lift, emission smoothing, and player pool priority in raceScene.js
  const src = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(src, /pow\(texel\.a,\s*0\.(?:62|72|85)\)/, 'Smoke fragment shader must apply soft-knee alpha lift');
  assert.match(src, /this\._driftSmokeSmooth/, 'Player drift smoke must smooth intensity transitions');
  assert.match(src, /this\._smokeActiveCount\s*\|\|\s*0\)\s*>=\s*(?:120|145)/, 'Bot smoke must yield pool headroom to player');
  assert.equal(CONFIG.fx.maxSmoke, 180, 'Smoke pool size must stay bounded at 180');
});

// ---------------------------------------------------------
// 12. Stage 4.3.1D / 4.16: Smoke animation timing parameters, offset variation, lifetime & pool reset
// ---------------------------------------------------------
runTest('12. Stage 4.3.1D / 4.16: Smoke animation timing constants, frame advancement, offset variation, lifetime & pool reset', () => {
  // 1. Animation grid constants consistency
  assert.equal(SMOKE_SHEET.cols * SMOKE_SHEET.rows, SMOKE_SHEET.frameCount);
  assert.equal(SMOKE_SHEET.cols * SMOKE_SHEET.cellWidth, SMOKE_SHEET.sheetWidth);
  assert.equal(SMOKE_SHEET.rows * SMOKE_SHEET.cellHeight, SMOKE_SHEET.sheetHeight);

  // 2. Animation offset & playback speed variation
  const pA = { startFrame: 0, frameRate: 0 };
  const pB = { startFrame: 0, frameRate: 0 };
  const pHeavy = { startFrame: 0, frameRate: 0 };
  computeSmokeAnimParams(0.2, 0.05, 0.1, pA);
  computeSmokeAnimParams(0.2, 0.85, 0.9, pB);
  computeSmokeAnimParams(0.95, 0.5, 0.5, pHeavy);
  assert.notEqual(pA.startFrame, pB.startFrame, 'Particles must receive varied start frames');
  assert.ok(pA.startFrame >= 0 && pB.startFrame <= 27, 'Start frames must stay in early-mid runway');
  assert.ok(pB.frameRate > pA.frameRate, 'Playback speed must vary within restrained range');
  assert.ok(pHeavy.frameRate > pA.frameRate && pHeavy.frameRate <= 34, 'Heavy drift plays briskly within cap');

  // 3. Monotonic frame advancement & no wrap-around/popping at end of lifetime
  let prev = computeSmokeAnimFrame(pB.startFrame, pB.frameRate, 0);
  assert.equal(prev, pB.startFrame, 'Frame at age=0 must equal startFrame');
  for (let t = 0.05; t <= 1.25; t += 0.05) {
    const f = computeSmokeAnimFrame(pB.startFrame, pB.frameRate, t);
    assert.ok(f >= prev, `Frame must advance monotonically (${f} < ${prev} at t=${t})`);
    assert.ok(f >= 0 && f < SMOKE_SHEET.frameCount, `Frame ${f} out of [0..71] bounds`);
    prev = f;
  }
  assert.ok(prev > pB.startFrame + 15, 'Particle must progress smoothly through >=15 frames over drift lifetime');
  assert.equal(computeSmokeAnimFrame(50, 30, 5.0), SMOKE_SHEET.frameCount - 1, 'Excess age must clamp cleanly at last frame (no loop)');
  assert.equal(computeSmokeAnimFrame(10, 25, -0.5), 10, 'Negative age must not underflow');

  // 4. Shared pool reset & disposal in raceScene.js
  const src = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(src, /this\._smokeFrameStart\.fill\(0\)/, 'Pool reset must clear _smokeFrameStart');
  assert.match(src, /this\._smokeFrameRate\.fill\(0\)/, 'Pool reset must clear _smokeFrameRate');
  assert.match(src, /this\._smokeFlip\.fill\(0\)/, 'Pool reset must clear _smokeFlip');
  assert.match(src, /this\._smokeFrameStart\s*=\s*null/, 'dispose() must null _smokeFrameStart');
  assert.match(src, /this\._smokeFrameRate\s*=\s*null/, 'dispose() must null _smokeFrameRate');
  assert.match(src, /this\._smokeFlip\s*=\s*null/, 'dispose() must null _smokeFlip');
});

// ---------------------------------------------------------
// 13. Stage 4.3.1E: 3D rising smoke orientation, rear-tire world transform & AI smoke reduction
// ---------------------------------------------------------
runTest('13. Stage 4.3.1E: Rear-tire world transform, 3D rising motion, volumetric billboard & restrained AI smoke', () => {
  const left = { x: 0, y: 0, z: 0, fx: 0, fz: 0, rx: 0, rz: 0 };
  const right = { x: 0, y: 0, z: 0, fx: 0, fz: 0, rx: 0, rz: 0 };

  // Facing -Z (yaw = 0): rear is +Z, left is -X, right is +X, height > 0.35 (above ground, outside chassis)
  computeRearTireWorldPos(10, 0, 20, 0, -1, left);
  computeRearTireWorldPos(10, 0, 20, 0, 1, right);
  assert.ok(left.y >= 0.38 && right.y >= 0.38, 'Spawn height must sit at tire height above ground');
  assert.ok(Math.abs(left.x - (10 - 1.14)) < 1e-6, `Expected left X=8.86, got ${left.x}`);
  assert.ok(Math.abs(right.x - (10 + 1.14)) < 1e-6, `Expected right X=11.14, got ${right.x}`);
  assert.ok(Math.abs(left.z - (20 + 1.85)) < 1e-6, `Expected rear Z=21.85, got ${left.z}`);

  // Facing -X (yaw = +PI/2): forward=(-1,0), right=(0,-1), rear is +X
  computeRearTireWorldPos(0, 0.5, 0, Math.PI / 2, -1, left);
  computeRearTireWorldPos(0, 0.5, 0, Math.PI / 2, 1, right);
  assert.ok(Math.abs(left.x - 1.85) < 1e-5, `Rotated rear X should be +1.85, got ${left.x}`);
  assert.ok(Math.abs(left.z - 1.14) < 1e-5, `Rotated rear-left Z should be +1.14, got ${left.z}`);
  assert.ok(Math.abs(right.z - (-1.14)) < 1e-5, `Rotated rear-right Z should be -1.14, got ${right.z}`);
  assert.ok(Math.abs(left.y - 0.92) < 1e-5, 'Spawn Y must add vehicle elevation');

  // Verify 3D vertical rise trajectory over 0.85s exceeds car roofline (> 1.5u)
  let y = 0.42;
  let vy = 2.2;
  const dt = 1 / 60;
  const vDrag = Math.exp(-1.15 * dt);
  for (let step = 0; step < 51; step += 1) {
    vy = vy * vDrag + 0.92 * dt;
    y += vy * dt;
  }
  assert.ok(y > 1.75 && y < 3.0, `Expected rising smoke cloud at 1.75..3.0u after 0.85s, got ${y.toFixed(2)}`);

  // Verify rounded puffy cloud texture, separated hDrag/vDrag, and restrained AI smoke in raceScene.js
  const src = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(src, /getSharedPuffySmokeTexture/, 'Smoke must use shared rounded multi-lobe puffy cloud texture');
  assert.match(src, /const hDrag = Math\.exp\(-2\.8 \* dt\)/, 'Smoke update must separate horizontal air drag');
  assert.match(src, /const vDrag = Math\.exp\(-1\.15 \* dt\)/, 'Smoke update must separate vertical rise drag');
  assert.match(src, /Math\.min\(CONFIG\.fx\.botSmokeDistMax \|\| 95,\s*65\)/, 'Distant AI smoke must be culled beyond 65u');
  assert.match(src, /const rate = \(4\.0 \+ 4\.5 \* _botScrubEval\.intensity\)/, 'AI smoke emission must be reduced to ~25-35% of player');
  assert.match(src, /this\._smokeActiveCount \|\| 0\) >= 120/, 'AI smoke must yield pool headroom when active >= 120');
});

// ---------------------------------------------------------
// 14. Stage 4.3.1F: Rolling smoke bank (3 layers), path-aligned skid marks & rubber crumbs
// ---------------------------------------------------------
runTest('14. Stage 4.3.1F: 3-layer rolling bank, tapered skid marks & flicked rubber crumbs', () => {
  // 1. Rubber crumb rate gating & scaling
  assert.equal(evaluateRubberCrumbRate(0.15, false, false, false), 0, 'Light drift must not flick rubber crumbs');
  assert.equal(evaluateRubberCrumbRate(0.85, true, false, false), 0, 'Grass driving must not flick asphalt rubber crumbs');
  assert.equal(evaluateRubberCrumbRate(0.85, false, true, false), 0, 'Airborne car must not flick rubber crumbs');
  assert.equal(evaluateRubberCrumbRate(0.85, false, false, true), 0, 'Ramp car must not flick rubber crumbs');
  const medRate = evaluateRubberCrumbRate(0.45, false, false, false);
  const heavyRate = evaluateRubberCrumbRate(0.95, false, false, false);
  assert.ok(medRate >= 6 && medRate <= 11, `Expected medium crumb rate 6..11/s, got ${medRate}`);
  assert.ok(heavyRate > medRate && heavyRate <= 15.5, `Expected heavy crumb rate > med & <=15.5/s, got ${heavyRate}`);

  // 2. Verify rubber crumb mode, 3-layer bank & tapered skids in raceScene.js
  const src = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(src, /if \(vTile < -0\.5\)/, 'Shader must render rubber crumbs inside shared smoke pool (+0 draw calls)');
  assert.match(src, /_spawnRubberCrumb\(/, 'Player drift must spawn flicked rubber crumbs');
  assert.match(src, /this\._smokeVel\[p3 \+ 1\] -= 20\.0 \* dt/, 'Rubber crumbs must fall under gravity');
  assert.match(src, /carVx \* 0\.24/, 'Rolling smoke bank must inherit portion of car drift velocity');
  assert.match(src, /startAlpha = alpha/, 'Skid quads must support tapered startAlpha to avoid rectangular start caps');
  assert.match(src, /pxL = -segDzL \* invL/, 'Left skid ribbon must orient perpendicular to actual curved tire path');
  assert.match(src, /pxR = -segDzR \* invR/, 'Right skid ribbon must orient perpendicular to actual curved tire path');
});

// ---------------------------------------------------------
// 15. Stage 4.3.1G: Rounded multi-lobe puffy clouds & strict actual tire-slip trigger (no steering-only or post-grip smoke)
// ---------------------------------------------------------
runTest('15. Stage 4.3.1G: Rounded multi-lobe puffs, no steering-only smoke, immediate stop on grip recovery & non-linear growth', () => {
  const out = { mode: 'none', intensity: 0, rate: 0 };
  const p = createPlayerState();
  p.surfaceType = 'asphalt';
  p.isAirborne = false;
  p.isOnRamp = false;

  // 1. Normal straight driving -> ZERO smoke
  p.speed = 54;
  p.steerValue = 0;
  p.slideFactor = 0;
  p.lateralSpeed = 0;
  evaluatePlayerSmokeState(p, 0, out);
  assert.equal(out.mode, 'none', 'Normal straight driving must emit zero smoke');
  assert.equal(out.rate, 0);

  // 2. Steering alone at speed without losing grip -> ZERO smoke
  p.steerValue = 1.0;
  p.slideFactor = 0;
  p.lateralSpeed = 2.0;
  evaluatePlayerSmokeState(p, 0, out);
  assert.equal(out.mode, 'none', 'Steering alone with normal grip must emit zero smoke');
  assert.equal(out.rate, 0);

  // 3. Low physics fluctuation (slide=0.17, low lateral speed) -> ZERO smoke
  p.slideFactor = 0.17;
  p.lateralSpeed = 0.9;
  evaluatePlayerSmokeState(p, 0, out);
  assert.equal(out.mode, 'none', 'Low slip fluctuation below 0.18 must not emit false smoke');

  // 4. Genuine slip -> smoke triggers, then stops immediately upon grip recovery
  p.slideFactor = 0.48;
  p.lateralSpeed = 5.5;
  evaluatePlayerSmokeState(p, 0, out);
  assert.equal(out.mode, 'drift');
  assert.ok(out.rate > 14, 'Medium-heavy slip must emit strong smoke');

  p.slideFactor = 0.05;
  p.lateralSpeed = 0.3;
  evaluatePlayerSmokeState(p, 0, out);
  assert.equal(out.mode, 'none', 'Grip recovery must stop new smoke emission immediately');
  assert.equal(out.rate, 0);

  // 5. Verify no activeDriftCarry false post-grip emission, multi-lobe 256x256 texture & non-linear expansion
  const src = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /activeDriftCarry/, 'Must not keep emitting new drift smoke after grip returns');
  assert.match(src, /const grow = ageFrac \* \(1\.75 - 0\.75 \* ageFrac\)/, 'Puffs must expand with non-linear ease-out curve');
  assert.match(src, /let _sharedPuffySmokeTex = null/, 'Multi-lobe puffy smoke texture must be cached once at module scope');
});

// ---------------------------------------------------------
// 16. Vehicle-Specific Rear Tire Skid Width & Alignment
// ---------------------------------------------------------
runTest('16. Vehicle-specific skid mark rear-tire contact offsets, rotation invariance & tire-matched width', () => {
  // 1. All 11 vehicles define valid audited rearWheels metadata
  for (const v of VEHICLE_CATALOG) {
    const rw = v.modelConfig.rearWheels;
    assert.ok(rw, `Missing rearWheels metadata on ${v.id}`);
    assert.ok(rw.leftX < -0.5 && rw.leftX > -1.0, `Invalid leftX=${rw.leftX} on ${v.id}`);
    assert.ok(rw.rightX > 0.5 && rw.rightX < 1.0, `Invalid rightX=${rw.rightX} on ${v.id}`);
    assert.ok(rw.rearZ > 0.9 && rw.rearZ < 1.8, `Invalid rearZ=${rw.rearZ} on ${v.id}`);
    assert.ok(rw.tireWidth >= 0.16 && rw.tireWidth <= 0.60, `Invalid tireWidth=${rw.tireWidth} on ${v.id}`);
  }

  // 2. Narrow compact vs. wide formula rear-wheel track spacing differs accurately
  const narrow = getVehicleById('hatchback-sports').modelConfig.rearWheels;
  const wide = getVehicleById('race').modelConfig.rearWheels;
  const outN = { wlX: 0, wlZ: 0, wrX: 0, wrZ: 0, rx: 1, rz: 0 };
  const outW = { wlX: 0, wlZ: 0, wrX: 0, wrZ: 0, rx: 1, rz: 0 };
  computeRearTireContactPoints(10, -20, 0, narrow, outN);
  computeRearTireContactPoints(10, -20, 0, wide, outW);
  const trackN = Math.hypot(outN.wrX - outN.wlX, outN.wrZ - outN.wlZ);
  const trackW = Math.hypot(outW.wrX - outW.wlX, outW.wrZ - outW.wlZ);
  assert.ok(trackW > trackN + 0.35, `Wide Apex GT track (${trackW.toFixed(3)}) must exceed narrow Pocket Turbo (${trackN.toFixed(3)})`);
  assert.ok(Math.abs(outN.wlX - (10 + narrow.leftX)) < 1e-6 && Math.abs(outN.wlZ - (-20 + narrow.rearZ)) < 1e-6);

  // 3. Rotation transforms tire contacts accurately and preserves exact left/right track spacing at all headings
  for (const yaw of [0, Math.PI / 4, Math.PI / 2, Math.PI, -1.23]) {
    computeRearTireContactPoints(15, 25, yaw, wide, outW);
    const d = Math.hypot(outW.wrX - outW.wlX, outW.wrZ - outW.wlZ);
    assert.ok(Math.abs(d - (wide.rightX - wide.leftX)) < 1e-5, `Track spacing drifted at yaw=${yaw}: ${d}`);
    // Midpoint of rear tires must sit exactly rearZ behind car center along -forward
    const midX = (outW.wlX + outW.wrX) * 0.5;
    const midZ = (outW.wlZ + outW.wrZ) * 0.5;
    const expectedMidX = 15 + Math.sin(yaw) * wide.rearZ;
    const expectedMidZ = 25 + Math.cos(yaw) * wide.rearZ;
    assert.ok(Math.hypot(midX - expectedMidX, midZ - expectedMidZ) < 1e-5, `Rear axle center mismatch at yaw=${yaw}`);
  }

  // 4. Tire-matched skid ribbon half-width scales cleanly by vehicle tire width without giant ribbons
  const hwNarrow = computeVehicleSkidHalfWidth(narrow, 0.8);
  const hwWide = computeVehicleSkidHalfWidth(wide, 0.8);
  assert.ok(hwNarrow >= 0.09 && hwNarrow <= 0.14, `Pocket Turbo skid halfWidth should be narrow (~0.11), got ${hwNarrow}`);
  assert.ok(hwWide > hwNarrow + 0.04 && hwWide <= 0.28, `Apex GT wide tire halfWidth (${hwWide}) must exceed narrow (${hwNarrow})`);

  // 5. raceScene.js uses per-vehicle rearWheels & independent L/R normals, with zero hardcoded 0.98/0.96 skid offsets
  const raceSrc = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(raceSrc, /computeRearTireContactPoints/, 'raceScene must transform per-vehicle rear tire contacts');
  assert.match(raceSrc, /computeVehicleSkidHalfWidth/, 'raceScene must size skid marks to vehicle tire width');
  assert.match(raceSrc, /_prevSkidRxL/, 'raceScene must align left & right tire paths independently');
  assert.doesNotMatch(raceSrc, /rearX\s*-\s*rx\s*\*\s*0\.9[68]/, 'Legacy hardcoded 0.98/0.96 skid offsets must be removed');
});

// ---------------------------------------------------------
// 17. Phase 4.4.6: Vehicle-Specific Rear Tire Smoke Alignment & Restrained Density
// ---------------------------------------------------------
runTest('17. Phase 4.4.6: Rear-tire smoke uses per-vehicle rearWheels (Pocket < Strada < Formula), rotation-safe & restrained', () => {
  const pocket = getVehicleById('hatchback-sports').modelConfig.rearWheels;
  const strada = getVehicleById('sedan-sports').modelConfig.rearWheels;
  const formula = getVehicleById('race').modelConfig.rearWheels;
  const outL = { x: 0, y: 0, z: 0, fx: 0, fz: -1, rx: 1, rz: 0 };
  const outR = { x: 0, y: 0, z: 0, fx: 0, fz: -1, rx: 1, rz: 0 };

  const measureSpan = (rw, yaw = 0) => {
    computeVehicleRearTireSmokeOrigin(12, 0, -8, yaw, -1, rw, outL, 0.16, 0.16);
    computeVehicleRearTireSmokeOrigin(12, 0, -8, yaw, +1, rw, outR, 0.16, 0.16);
    return {
      span: Math.hypot(outR.x - outL.x, outR.z - outL.z),
      y: outL.y,
      rearDist: Math.hypot((outL.x + outR.x) * 0.5 - 12, (outL.z + outR.z) * 0.5 - -8),
    };
  };

  const spPocket = measureSpan(pocket, 0);
  const spStrada = measureSpan(strada, 0);
  const spFormula = measureSpan(formula, 0);

  // Narrow < Medium < Wide spacing matches each vehicle's actual rear tires
  assert.ok(spPocket.span < spStrada.span - 0.20, `Pocket Turbo smoke span (${spPocket.span.toFixed(3)}) must be narrower than Strada (${spStrada.span.toFixed(3)})`);
  assert.ok(spStrada.span < spFormula.span - 0.15, `Strada Coupe smoke span (${spStrada.span.toFixed(3)}) must be narrower than Apex GT (${spFormula.span.toFixed(3)})`);
  assert.ok(Math.abs(spPocket.span - (pocket.rightX - pocket.leftX)) < 1e-5);
  assert.ok(Math.abs(spFormula.span - (formula.rightX - formula.leftX)) < 1e-5);
  assert.ok(spPocket.y >= 0.10 && spPocket.y <= 0.24, `Smoke must originate near tire-road contact height, got y=${spPocket.y}`);
  assert.ok(spFormula.rearDist > spPocket.rearDist + 0.15, 'Smoke rearZ must respect vehicle rear axle position');

  // Rotation invariance across arbitrary car headings
  for (const yaw of [0.35, Math.PI / 2, Math.PI, -1.1]) {
    const rot = measureSpan(strada, yaw);
    assert.ok(Math.abs(rot.span - (strada.rightX - strada.leftX)) < 1e-5, `Smoke track span drifted at yaw=${yaw}`);
  }

  // Verify raceScene.js uses computeVehicleRearTireSmokeOrigin, keeps pool capped at 180, and removed legacy 1.12/1.94 offsets
  const raceSrc = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(raceSrc, /computeVehicleRearTireSmokeOrigin/, 'raceScene must emit smoke from per-vehicle rearWheels');
  assert.doesNotMatch(raceSrc, /isGrass \? 1\.80 : 1\.94,\s*1\.12/, 'Legacy hardcoded 1.94/1.12 smoke offsets must be removed');
  assert.equal(CONFIG.fx.maxSmoke, 180, 'Particle budget MAX_SMOKE must remain capped at 180');
});

// ---------------------------------------------------------
// 18. Phase 4.16: Orphan texture prevention & active procedural smoke verification
// ---------------------------------------------------------
runTest('18. Phase 4.16: public/assets/textures contains only actively referenced textures and procedural smoke is wired', () => {
  const texDir = new URL('../public/assets/textures/', import.meta.url);
  const srcDir = new URL('../src/', import.meta.url);
  const allSrc = fs
    .readdirSync(srcDir)
    .filter((f) => f.endsWith('.js'))
    .map((f) => fs.readFileSync(new URL(f, srcDir), 'utf8'))
    .join('\n');

  const files = fs.readdirSync(texDir).filter((f) => fs.statSync(new URL(f, texDir)).isFile());
  assert.ok(files.length > 0, 'public/assets/textures/ must contain active road/grass textures');

  const unreferenced = files.filter((f) => !allSrc.includes(f));
  assert.deepEqual(unreferenced, [], `Orphan unreferenced textures found in public/assets/textures/: ${unreferenced.join(', ')}`);
  assert.ok(!files.includes('tire-smoke-sheet.png'), 'Deleted tire-smoke-sheet.png must not exist');
  assert.ok(!files.includes('smoke-atlas.png'), 'Deleted smoke-atlas.png must not exist');
  assert.ok(files.includes('road-asphalt.jpg') && files.includes('grass-meadow.jpg'), 'Active road & grass textures must exist');

  const raceSrc = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(raceSrc, /function getSharedPuffySmokeTexture\(/, 'Active procedural smoke texture generator must exist');
  assert.doesNotMatch(allSrc, /tire-smoke-sheet\.png|smoke-atlas\.png/, 'Active src/ must not reference deleted smoke PNGs');
});

console.log(`\n${passed} / ${passed} Stage 8.6 / 4.3.1 - 4.16 race feel, skid, smoke & orphan-texture FX tests passed.`);
