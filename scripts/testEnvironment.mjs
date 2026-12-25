import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';

// Minimal canvas shim so buildTrack() runs headlessly in Node.js
if (typeof globalThis.document === 'undefined') {
  const noop = () => {};
  const fakeCtx = {
    fillStyle: '', strokeStyle: '', lineWidth: 1,
    fillRect: noop, clearRect: noop, beginPath: noop, moveTo: noop, lineTo: noop,
    closePath: noop, stroke: noop, fill: noop, arc: noop, setLineDash: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
  };
  globalThis.document = { createElement: () => ({ width: 64, height: 64, getContext: () => fakeCtx }) };
}

import {
  ENVIRONMENT_IDS,
  ENVIRONMENT_THEMES,
  TIME_OF_DAY_IDS,
  TIME_OF_DAY_PRESETS,
  computeHeadlightIntensity,
  createEnvironmentCycleFrame,
  evaluateEnvironmentCycle,
  normalizeEnvironmentSelection,
  normalizeTimeOfDaySelection,
  resolveTrackEnvironment,
} from '../src/environmentThemes.js';
import { VEHICLE_CATALOG } from '../src/vehicleCatalog.js';
import {
  VehicleHeadlightSystem,
  getHeadlightSharedAssetStats,
  getVehicleHeadlightLayout,
} from '../src/vehicleHeadlights.js';
import { buildTrack } from '../src/trackBuilder.js';
import {
  buildSceneryColliders,
  createSceneryGroup,
  disposeSceneryColliders,
  planTrackScenery,
  resetSceneryColliders,
} from '../src/sceneryBuilder.js';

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

function makeOvalPoints(rx = 165, rz = 115) {
  const pts = [];
  for (let i = 0; i < 28; i += 1) {
    const a = (i / 28) * Math.PI * 2;
    pts.push({ x: Math.cos(a) * rx, y: 0, z: Math.sin(a) * rz });
  }
  return pts;
}

console.log('Running Track Racer Phase 4.5.2 Environment Theme & Day/Night Preset Test Suite...\n');

// 1. All 4 environment definitions & Day/Night palettes valid
runTest('1. All 4 environment themes & Day/Night presets exist with valid lighting, fog, road & night readability safeguards', () => {
  assert.deepEqual(ENVIRONMENT_IDS, ['alpine', 'desert', 'forest', 'coastal']);
  assert.deepEqual(TIME_OF_DAY_IDS, ['day', 'night']);
  assert.ok(TIME_OF_DAY_PRESETS.auto && TIME_OF_DAY_PRESETS.day && TIME_OF_DAY_PRESETS.night);

  const skySet = new Set();
  for (const id of ENVIRONMENT_IDS) {
    const theme = ENVIRONMENT_THEMES[id];
    assert.ok(theme && theme.id === id && theme.name && theme.shortName, `Missing metadata on ${id}`);
    assert.ok(theme.scenery && Number.isFinite(theme.scenery.treeTint) && Number.isFinite(theme.scenery.boulderTint));
    skySet.add(theme.day.skyColor);

    for (const tod of TIME_OF_DAY_IDS) {
      const p = theme[tod];
      assert.ok(p, `Missing ${tod} preset on ${id}`);
      assert.ok(Number.isFinite(p.skyColor) && Number.isFinite(p.fogColor));
      assert.ok(p.fogNear >= 110 && p.fogFar >= 420 && p.fogFar > p.fogNear, `Unsafe fog on ${id}:${tod}`);
      assert.ok(p.keyIntensity > 1.0 && p.fillIntensity >= 0.70 && p.rimIntensity > 0);
      assert.equal(p.groundRgb.length, 3);
      assert.equal(p.roadRgb.length, 3);
    }

    // Day must preserve directional key dominance (> 2.5x fill)
    assert.ok(theme.day.keyIntensity > theme.day.fillIntensity * 2.5, `Day key must dominate fill on ${id}`);
    // Night visibility safeguards: readable cool fill, lifted road emissive, brighter floodlight bulbs
    assert.ok(theme.night.fillIntensity >= 0.75, `Night fill too dark on ${id}`);
    assert.ok(theme.night.roadEmissiveIntensity >= 0.40, `Night road readability safeguard too low on ${id}`);
    assert.ok(theme.night.emissiveBulbScale >= 1.35, `Night emissive bulbs must stand out on ${id}`);
  }
  assert.equal(skySet.size, 4, 'All 4 environments must have distinct daytime sky colors');
});

// 2. Deterministic Auto environment & Auto Day/Night selection + repeat avoidance
runTest('2. Auto environment & Auto Day/Night are strictly deterministic, cover all presets & avoid consecutive repeats', () => {
  const track = buildTrack(makeOvalPoints());
  const a1 = resolveTrackEnvironment({ track, environment: 'auto', timeOfDay: 'auto' });
  const a2 = resolveTrackEnvironment({ track, environment: 'auto', timeOfDay: 'auto' });
  assert.deepEqual(a1, a2, 'Identical track inputs must produce identical resolved environment');

  const seenEnvs = new Set();
  const seenTimes = new Set();
  for (let seed = 1; seed <= 64; seed += 1) {
    const r = resolveTrackEnvironment({ seed, environment: 'auto', timeOfDay: 'auto' });
    seenEnvs.add(r.id);
    seenTimes.add(r.timeOfDay);
  }
  assert.equal(seenEnvs.size, 4, 'Auto selection must reach all 4 environments');
  assert.equal(seenTimes.size, 2, 'Auto time-of-day must produce both Day and Night');

  // Consecutive repeat avoidance when previousCombo matches
  const noRepeat = resolveTrackEnvironment({
    track,
    environment: 'auto',
    timeOfDay: 'auto',
    previousCombo: a1.comboKey,
  });
  assert.notEqual(noRepeat.comboKey, a1.comboKey, 'Auto selection must avoid repeating previousCombo');
  track.dispose();
});

// 3. Manual environment & Day/Night overrides + invalid value fallback
runTest('3. Manual environment & Day/Night overrides resolve cleanly and invalid inputs fall back safely to Auto', () => {
  for (const id of ENVIRONMENT_IDS) {
    const rDay = resolveTrackEnvironment({ seed: 7, environment: id, timeOfDay: 'day' });
    assert.equal(rDay.id, id);
    assert.equal(rDay.timeOfDay, 'day');

    const rNight = resolveTrackEnvironment({ seed: 7, environment: id, timeOfDay: 'night' });
    assert.equal(rNight.id, id);
    assert.equal(rNight.timeOfDay, 'night');
  }

  assert.equal(normalizeEnvironmentSelection('invalid-biome'), 'auto');
  assert.equal(normalizeEnvironmentSelection(null), 'auto');
  assert.equal(normalizeTimeOfDaySelection('midnight'), 'auto');
  assert.equal(normalizeTimeOfDaySelection(123), 'auto');

  const fb1 = resolveTrackEnvironment({ seed: 42, environment: 'bogus', timeOfDay: 'noon' });
  const fb2 = resolveTrackEnvironment({ seed: 42, environment: 'auto', timeOfDay: 'auto' });
  assert.deepEqual(fb1, fb2, 'Invalid inputs must fall back cleanly to Auto');
});

// 4. Immutability: resolving & mutating returned object never mutates shared theme definitions
runTest('4. Resolving an environment returns an isolated snapshot and never mutates ENVIRONMENT_THEMES', () => {
  const beforeAlpineSky = ENVIRONMENT_THEMES.alpine.day.skyColor;
  const beforeKeyPos = [...ENVIRONMENT_THEMES.alpine.day.keyPosition];
  const resolved = resolveTrackEnvironment({ environment: 'alpine', timeOfDay: 'day' });
  resolved.skyColor = 0x000000;
  resolved.lighting.keyPosition[0] = 9999;
  resolved.ground.rgb[0] = 99;

  assert.equal(ENVIRONMENT_THEMES.alpine.day.skyColor, beforeAlpineSky);
  assert.deepEqual([...ENVIRONMENT_THEMES.alpine.day.keyPosition], beforeKeyPos);
  assert.notEqual(ENVIRONMENT_THEMES.alpine.day.groundRgb[0], 99);
});

// 5. Integration with trackBuilder, sceneryBuilder (0 extra draw calls) & clean reset across races
runTest('5. Track & scenery integrate environment themes with +0 extra draw calls, distinct budgets & zero stale state', () => {
  const track = buildTrack(makeOvalPoints());
  const desert = resolveTrackEnvironment({ track, environment: 'desert', timeOfDay: 'day' });
  const forest = resolveTrackEnvironment({ track, environment: 'forest', timeOfDay: 'night' });

  track.applyEnvironment(desert);
  assert.equal(track.environment.id, 'desert');
  const desertPlan = planTrackScenery(track);

  track.applyEnvironment(forest);
  assert.equal(track.environment.id, 'forest');
  const forestPlan = planTrackScenery(track);

  assert.ok(desertPlan.trees.length < forestPlan.trees.length, 'Desert must have fewer trees than Emerald Forest');
  assert.ok(desertPlan.boulders.length > 0, 'Desert must place sandstone boulders');

  // Verify createSceneryGroup adds +0 draw calls with environment vs without
  const sharedMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const shadowGeo = new THREE.CircleGeometry(1, 10);
  const shadowMat = new THREE.MeshBasicMaterial({ color: 0x1e3824, transparent: true, opacity: 0.22, depthWrite: false });
  const emissiveGeo = new THREE.IcosahedronGeometry(0.48, 0);
  const emissiveMat = new THREE.MeshBasicMaterial({ color: 0xffd54f });
  const box = new THREE.BoxGeometry(1, 1, 1);
  const geos = {
    tree: box, barrier: box, grandstand: box, flag: box, cone: box, tent: box,
    lightPost: box, chevronLeft: box, chevronRight: box, tireStack: box,
    brakeMarker: box, boulder: box, roadblock: box,
  };
  const assets = { geometries: geos, material: sharedMat, shadowGeo, shadowMat, emissiveGeo, emissiveMat };

  const baseGroup = createSceneryGroup(forestPlan, assets, null);
  const themedGroup = createSceneryGroup(forestPlan, assets, forest);
  assert.equal(themedGroup.drawCalls, baseGroup.drawCalls, 'Environment theme must add +0 scenery draw calls');
  assert.equal(shadowMat.color.getHex(), forest.scenery.shadowColor, 'Shadow material must reflect resolved theme');
  assert.equal(emissiveMat.color.getHex(), forest.scenery.emissiveBulbColor, 'Emissive bulbs must reflect night preset');

  // Switching back to null resets shared shadow/emissive materials cleanly (no stale state)
  const resetGroup = createSceneryGroup(forestPlan, assets, null);
  assert.equal(shadowMat.color.getHex(), 0x1e3824);
  assert.equal(emissiveMat.color.getHex(), 0xffd54f);

  baseGroup.dispose();
  themedGroup.dispose();
  resetGroup.dispose();
  box.dispose();
  sharedMat.dispose();
  shadowGeo.dispose();
  shadowMat.dispose();
  emissiveGeo.dispose();
  emissiveMat.dispose();
  track.dispose();

  // Verify raceScene.js wires resolveTrackEnvironment & _applyEnvironment cleanly without extra lights
  const raceSrc = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(raceSrc, /resolveTrackEnvironment\(/);
  assert.match(raceSrc, /this\._applyEnvironment\(this\.environment\)/);
  assert.match(raceSrc, /this\.environment = null;/);
});

// 6. Phase 4.5.2C: Neutral-luminance ground texture pipeline, distinct palettes & non-zero regional scenery across archetypes
runTest('6. Phase 4.5.2C: Neutral-luminance ground conversion, true Desert sand hue & Alpine/Desert/Coastal rock presence on Speedway', () => {
  const trackSrc = fs.readFileSync(new URL('../src/trackBuilder.js', import.meta.url), 'utf8');
  assert.match(trackSrc, /function convertToNeutralLuminanceTexture\(/, 'trackBuilder must convert grass texture once to neutral luminance');
  assert.match(trackSrc, /srcTex\.dispose\(\)/, 'Original green grass texture must be disposed after neutral conversion (no duplicate GPU copy)');

  // Verify Desert ground is genuinely sandy (R > G > B) in both Day and Night, while Forest is green-dominant (G > R)
  const dDay = ENVIRONMENT_THEMES.desert.day.groundRgb;
  const dNight = ENVIRONMENT_THEMES.desert.night.groundRgb;
  const fDay = ENVIRONMENT_THEMES.forest.day.groundRgb;
  assert.ok(dDay[0] > dDay[1] * 1.25 && dDay[1] > dDay[2] * 1.4, `Desert Day ground must be warm sand (R>G>B), got ${dDay}`);
  assert.ok(dNight[0] > dNight[1] * 1.25 && dNight[1] > dNight[2] * 1.3, `Desert Night ground must stay sandy, got ${dNight}`);
  assert.ok(fDay[1] > fDay[0] * 1.8, `Forest Day ground must be rich green (G>R), got ${fDay}`);

  // Verify Speedway (baseline boulders=0) still receives Alpine, Desert & Coastal boulders and distinct tree densities
  const ovalTrack = buildTrack(makeOvalPoints());
  const counts = {};
  for (const id of ENVIRONMENT_IDS) {
    ovalTrack.applyEnvironment(resolveTrackEnvironment({ track: ovalTrack, environment: id, timeOfDay: 'day' }));
    const p = planTrackScenery(ovalTrack);
    counts[id] = { trees: p.trees.length, boulders: p.boulders.length };
  }
  assert.ok(counts.alpine.boulders >= 4, `Alpine Speedway must have granite boulders, got ${counts.alpine.boulders}`);
  assert.ok(counts.desert.boulders >= 10, `Desert Speedway must have sandstone boulders, got ${counts.desert.boulders}`);
  assert.ok(counts.coastal.boulders >= 3, `Coastal Speedway must have coastal rocks, got ${counts.coastal.boulders}`);
  assert.ok(counts.forest.trees > counts.coastal.trees + 10, `Forest (${counts.forest.trees}) must be noticeably denser than Coastal (${counts.coastal.trees})`);
  assert.ok(counts.desert.trees <= 6, `Desert must keep sparse trees, got ${counts.desert.trees}`);
  ovalTrack.dispose();
});

// 7. Phase 4.5.2D: Night-only lantern light pools (1 instanced draw call at Night, 0 during Day, zero PointLights)
runTest('7. Phase 4.5.2D: Night lantern light pools disabled in Day, +1 static InstancedMesh in Night & clean disposal', () => {
  const track = buildTrack(makeOvalPoints());
  const dayEnv = resolveTrackEnvironment({ track, environment: 'alpine', timeOfDay: 'day' });
  const nightEnv = resolveTrackEnvironment({ track, environment: 'alpine', timeOfDay: 'night' });
  const basePlan = planTrackScenery(track);
  track.applyEnvironment(dayEnv);
  const dayPlan = planTrackScenery(track);
  track.applyEnvironment(nightEnv);
  const nightPlan = planTrackScenery(track);

  assert.equal(dayPlan.lightPosts.length, basePlan.lightPosts.length, 'Day lamp count must remain completely unchanged');
  assert.ok(
    nightPlan.lightPosts.length > dayPlan.lightPosts.length &&
      nightPlan.lightPosts.length <= Math.ceil(dayPlan.lightPosts.length * 1.5),
    `Night lamps (${nightPlan.lightPosts.length}) should increase ~30-40% over Day (${dayPlan.lightPosts.length})`,
  );
  const plan = nightPlan;

  const sharedMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const shadowGeo = new THREE.CircleGeometry(1, 10);
  const shadowMat = new THREE.MeshBasicMaterial({ color: 0x1e3824, transparent: true, opacity: 0.22, depthWrite: false });
  const emissiveGeo = new THREE.IcosahedronGeometry(0.48, 0);
  const emissiveMat = new THREE.MeshBasicMaterial({ color: 0xffd54f });
  const lightPoolGeo = new THREE.PlaneGeometry(2, 2);
  lightPoolGeo.rotateX(-Math.PI * 0.5);
  const lightPoolMat = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 1.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const box = new THREE.BoxGeometry(1, 1, 1);
  const geos = {
    tree: box, barrier: box, grandstand: box, flag: box, cone: box, tent: box,
    lightPost: box, chevronLeft: box, chevronRight: box, tireStack: box,
    brakeMarker: box, boulder: box, roadblock: box,
  };
  const assets = {
    geometries: geos,
    material: sharedMat,
    shadowGeo,
    shadowMat,
    emissiveGeo,
    emissiveMat,
    lightPoolGeo,
    lightPoolMat,
  };

  const dayGroup = createSceneryGroup(plan, assets, dayEnv);
  const nightGroup = createSceneryGroup(plan, assets, nightEnv);

  assert.equal(dayGroup.hasLightPools, false, 'Light pools must be disabled during Day');
  assert.equal(nightGroup.hasLightPools, true, 'Light pools must be active during Night');
  assert.equal(nightGroup.drawCalls, dayGroup.drawCalls + 1, 'Night light pools must add at most 1 static instanced draw call');

  const poolChild = nightGroup.group.children[nightGroup.group.children.length - 1];
  assert.equal(poolChild.count, plan.lightPosts.length, 'One light pool instance per roadside lantern');
  assert.equal(poolChild.castShadow, false);
  assert.equal(poolChild.matrixAutoUpdate, false);

  dayGroup.dispose();
  nightGroup.dispose();
  assert.equal(nightGroup.group.children.length, 0, 'Disposal must clear light pool InstancedMesh cleanly');

  box.dispose();
  sharedMat.dispose();
  shadowGeo.dispose();
  shadowMat.dispose();
  emissiveGeo.dispose();
  emissiveMat.dispose();
  lightPoolGeo.dispose();
  lightPoolMat.dispose();
  track.dispose();

  const scenerySrc = fs.readFileSync(new URL('../src/sceneryBuilder.js', import.meta.url), 'utf8');
  assert.match(scenerySrc, /function getSharedLightPoolTexture\(/, 'Must cache a single shared light-pool texture');
  assert.match(scenerySrc, /THREE\.AdditiveBlending/, 'Light pools must use lightweight additive blending');
  assert.doesNotMatch(scenerySrc, /new THREE\.PointLight|new THREE\.SpotLight/, 'Must never add per-lantern real-time lights');
});

// 8. Phase 4.5.2E: Dynamic Day -> Sunset -> Twilight -> Night Cycle (endpoints, smoothness, pool fade & reset)
runTest('8. Phase 4.5.2E: Dynamic Day->Sunset->Twilight->Night cycle is smooth, preserves endpoints, fades pools & resets', () => {
  assert.equal(normalizeTimeOfDaySelection('cycle'), 'cycle');
  assert.ok(TIME_OF_DAY_PRESETS.cycle);

  const frame = createEnvironmentCycleFrame();
  for (const id of ENVIRONMENT_IDS) {
    const env = resolveTrackEnvironment({ environment: id, timeOfDay: 'cycle' });
    assert.equal(env.isCycle, true);
    const theme = ENVIRONMENT_THEMES[id];

    // Endpoint p=0 matches exact approved Day palette & has 0 lightPoolAlpha
    evaluateEnvironmentCycle(env, 0, frame);
    assert.equal(frame.phase, 'day');
    assert.equal(frame.lightPoolAlpha, 0, `Day lightPoolAlpha must be 0 on ${id}`);
    assert.ok(Math.abs(frame.keyIntensity - theme.day.keyIntensity) < 1e-4);
    assert.ok(Math.abs(frame.groundRgb[0] - theme.day.groundRgb[0]) < 1e-4);

    // Mid-Sunset (p=0.43) warms sky/key; Twilight (p=0.57) cools & dims; Night (p=0.70..1.0) matches exact Night endpoint
    evaluateEnvironmentCycle(env, 0.43, frame);
    assert.equal(frame.phase, 'sunset');
    assert.ok(frame.skyRgb[0] > frame.skyRgb[2], `Sunset sky must be warm (R>B) on ${id}`);

    evaluateEnvironmentCycle(env, 0.57, frame);
    assert.equal(frame.phase, 'twilight');
    assert.ok(frame.lightPoolAlpha > 0.25 && frame.lightPoolAlpha < 0.98, `Twilight pools must be fading in on ${id}`);

    // Night arrives by 65-68% and remains exact approved Night through 100%
    evaluateEnvironmentCycle(env, 0.70, frame);
    assert.equal(frame.phase, 'night');
    assert.equal(frame.lightPoolAlpha, 1, `Night lightPoolAlpha must reach 1.0 by p=0.70 on ${id}`);
    assert.ok(Math.abs(frame.keyIntensity - theme.night.keyIntensity) < 1e-4);

    evaluateEnvironmentCycle(env, 1.0, frame);
    assert.equal(frame.phase, 'night');
    assert.equal(frame.lightPoolAlpha, 1, `Night lightPoolAlpha must stay 1.0 at finish on ${id}`);
    assert.ok(Math.abs(frame.keyIntensity - theme.night.keyIntensity) < 1e-4);
    assert.ok(Math.abs(frame.groundRgb[0] - theme.night.groundRgb[0]) < 1e-4);
    assert.ok(Math.abs(frame.roadEmissiveIntensity - theme.night.roadEmissiveIntensity) < 1e-4);

    // Continuity check across 100 steps (zero abrupt jumps)
    let prevKey = null;
    for (let s = 0; s <= 100; s += 1) {
      evaluateEnvironmentCycle(env, s / 100, frame);
      if (prevKey !== null) {
        assert.ok(Math.abs(frame.keyIntensity - prevKey) < 0.10, `Abrupt keyIntensity jump on ${id} at step ${s}`);
      }
      prevKey = frame.keyIntensity;
    }
  }

  // Phase 4.6.2: Verify normalized lap-count scaling across 1, 3, and 5 laps
  const alpineCycle = resolveTrackEnvironment({ environment: 'alpine', timeOfDay: 'cycle' });
  for (const totalLaps of [1, 3, 5]) {
    // 25% of race -> Day (not yet Night); 43% -> Sunset; 57% -> Twilight; 68% -> Full Night
    evaluateEnvironmentCycle(alpineCycle, (totalLaps * 0.25) / totalLaps, frame);
    assert.equal(frame.phase, 'day', `${totalLaps}-lap race at 25% must still be Day`);
    assert.equal(frame.lightPoolAlpha, 0, `${totalLaps}-lap race at 25% must have 0 lightPoolAlpha`);

    evaluateEnvironmentCycle(alpineCycle, (totalLaps * 0.43) / totalLaps, frame);
    assert.equal(frame.phase, 'sunset', `${totalLaps}-lap race at 43% must be Sunset`);

    evaluateEnvironmentCycle(alpineCycle, (totalLaps * 0.57) / totalLaps, frame);
    assert.equal(frame.phase, 'twilight', `${totalLaps}-lap race at 57% must be Twilight`);

    evaluateEnvironmentCycle(alpineCycle, (totalLaps * 0.68) / totalLaps, frame);
    assert.equal(frame.phase, 'night', `${totalLaps}-lap race at 68% must be Night`);
    assert.equal(frame.lightPoolAlpha, 1, `${totalLaps}-lap race at 68% must have full lantern pools`);
  }
  // Specifically in a 3-lap race, entering Lap 3 (progress = 2.04 / 3 = 0.68) is already full Night!
  evaluateEnvironmentCycle(alpineCycle, 2.04 / 3, frame);
  assert.equal(frame.phase, 'night');
  assert.equal(frame.lightPoolAlpha, 1);

  // Scenery Cycle pool visibility toggle & reset check
  const track = buildTrack(makeOvalPoints());
  const cycleEnv = resolveTrackEnvironment({ track, environment: 'desert', timeOfDay: 'cycle' });
  track.applyEnvironment(cycleEnv);
  const plan = planTrackScenery(track);
  const sharedMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const shadowGeo = new THREE.CircleGeometry(1, 10);
  const shadowMat = new THREE.MeshBasicMaterial({ color: 0x1e3824, transparent: true, opacity: 0.22, depthWrite: false });
  const emissiveGeo = new THREE.IcosahedronGeometry(0.48, 0);
  const emissiveMat = new THREE.MeshBasicMaterial({ color: 0xffd54f });
  const lightPoolGeo = new THREE.PlaneGeometry(2, 2);
  const lightPoolMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 1.0, blending: THREE.AdditiveBlending, depthWrite: false });
  const box = new THREE.BoxGeometry(1, 1, 1);
  const geos = {
    tree: box, barrier: box, grandstand: box, flag: box, cone: box, tent: box,
    lightPost: box, chevronLeft: box, chevronRight: box, tireStack: box,
    brakeMarker: box, boulder: box, roadblock: box,
  };
  const group = createSceneryGroup(plan, { geometries: geos, material: sharedMat, shadowGeo, shadowMat, emissiveGeo, emissiveMat, lightPoolGeo, lightPoolMat }, cycleEnv);
  const poolChild = group.group.children[group.group.children.length - 1];

  assert.equal(poolChild.visible, false, 'Cycle light pools must start invisible during Day');
  assert.equal(lightPoolMat.opacity, 0);
  group.setCycleState(0.55, 0.23, 1, 0.9, 0.5);
  assert.equal(poolChild.visible, true, 'Cycle light pools must become visible during Sunset/Twilight');
  assert.ok(Math.abs(lightPoolMat.opacity - 0.55) < 1e-6);
  group.setCycleState(0, 0.22, 1, 0.84, 0.31);
  assert.equal(poolChild.visible, false, 'Resetting cycle to Day must hide light pools again');

  group.dispose();
  box.dispose();
  sharedMat.dispose();
  shadowGeo.dispose();
  shadowMat.dispose();
  emissiveGeo.dispose();
  emissiveMat.dispose();
  lightPoolGeo.dispose();
  lightPoolMat.dispose();
  track.dispose();

  // Verify RaceScene resets cycle in restartRace & drives from player.progress / CONFIG.totalLaps
  const raceSrc = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(raceSrc, /this\._updateEnvironmentCycle\(0,\s*true\)/, 'restartRace must reset environment cycle to Day');
  assert.match(raceSrc, /this\.player\.progress \|\| 0\) \/ Math\.max\(1,\s*this\.totalLaps/, 'Cycle must be driven by normalized race progress across selected laps');
});

// 9. Stage 4.5.3B: Full 4x4 Biome x Time-of-Day compatibility matrix & identity isolation
runTest('9. Stage 4.5.3B: Full 4x4 Biome x Time-of-Day matrix preserves distinct identity, draw-call ceiling & zero mixing', () => {
  const sharedMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const shadowGeo = new THREE.CircleGeometry(1, 10);
  const shadowMat = new THREE.MeshBasicMaterial({ color: 0x1e3824, transparent: true, opacity: 0.22, depthWrite: false });
  const emissiveGeo = new THREE.IcosahedronGeometry(0.48, 0);
  const emissiveMat = new THREE.MeshBasicMaterial({ color: 0xffd54f });
  const lightPoolGeo = new THREE.PlaneGeometry(2, 2);
  lightPoolGeo.rotateX(-Math.PI * 0.5);
  const lightPoolMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 1.0, blending: THREE.AdditiveBlending, depthWrite: false });
  const box = new THREE.BoxGeometry(1, 1, 1);
  const geos = {
    tree: box, barrier: box, grandstand: box, flag: box, cone: box, tent: box,
    lightPost: box, chevronLeft: box, chevronRight: box, tireStack: box,
    brakeMarker: box, boulder: box, roadblock: box,
  };
  const assets = {
    geometries: geos, material: sharedMat, shadowGeo, shadowMat, emissiveGeo, emissiveMat, lightPoolGeo, lightPoolMat,
  };

  const timeModes = ['day', 'night', 'cycle', 'auto'];
  const groundColorByBiome = new Map();

  for (const envId of ENVIRONMENT_IDS) {
    for (const mode of timeModes) {
      const track = buildTrack(makeOvalPoints());
      const env = resolveTrackEnvironment({ track, seed: 101, environment: envId, timeOfDay: mode });
      assert.equal(env.id, envId, `Resolved biome mismatch for ${envId}:${mode}`);
      if (mode !== 'auto') {
        assert.equal(env.timeOfDay, mode, `Resolved timeOfDay mismatch for ${envId}:${mode}`);
      } else {
        assert.ok(env.timeOfDay === 'day' || env.timeOfDay === 'night', 'Auto mode must resolve to day or night');
      }

      track.applyEnvironment(env);
      const plan = planTrackScenery(track);
      const scenery = createSceneryGroup(plan, assets, env);
      const colliders = buildSceneryColliders(plan);

      const expectPools = env.timeOfDay === 'night' || env.timeOfDay === 'cycle';
      assert.equal(scenery.hasLightPools, expectPools, `Light pool presence mismatch for ${envId}:${mode}`);
      assert.ok(scenery.drawCalls <= 14, `Scenery draw calls (${scenery.drawCalls}) exceeded ceiling on ${envId}:${mode}`);
      assert.equal(shadowMat.color.getHex(), env.scenery.shadowColor, `Shadow tint mismatch on ${envId}:${mode}`);
      assert.equal(emissiveMat.color.getHex(), env.scenery.emissiveBulbColor, `Bulb color mismatch on ${envId}:${mode}`);

      if (mode === 'day') {
        const groundMesh = track.group.children[0];
        groundColorByBiome.set(envId, groundMesh.material.color.getHex());
      }

      scenery.dispose();
      disposeSceneryColliders(colliders);
      assert.equal(colliders.colliders.length, 0);
      assert.equal(colliders.cells.size, 0);
      assert.equal(scenery.group.children.length, 0);
      track.dispose();
    }
  }

  // All 4 biomes must produce 4 distinct rendered ground colors in Day
  assert.equal(new Set(groundColorByBiome.values()).size, 4, 'All 4 biomes must render distinct ground material colors');

  box.dispose();
  sharedMat.dispose();
  shadowGeo.dispose();
  shadowMat.dispose();
  emissiveGeo.dispose();
  emissiveMat.dispose();
  lightPoolGeo.dispose();
  lightPoolMat.dispose();
});

// 10. Stage 4.5.3B: Repeated-race Sequences A-D & 12-cycle create/dispose lifecycle stress test
runTest('10. Stage 4.5.3B: Sequences A-D (Race Again, Biome Switching, Post-Dispose Guards & 12-Cycle Stress) leak zero resources', () => {
  const sharedMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const shadowGeo = new THREE.CircleGeometry(1, 10);
  const shadowMat = new THREE.MeshBasicMaterial({ color: 0x1e3824, transparent: true, opacity: 0.22, depthWrite: false });
  const emissiveGeo = new THREE.IcosahedronGeometry(0.48, 0);
  const emissiveMat = new THREE.MeshBasicMaterial({ color: 0xffd54f });
  const lightPoolGeo = new THREE.PlaneGeometry(2, 2);
  lightPoolGeo.rotateX(-Math.PI * 0.5);
  const lightPoolMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 1.0, blending: THREE.AdditiveBlending, depthWrite: false });
  const box = new THREE.BoxGeometry(1, 1, 1);
  const geos = {
    tree: box, barrier: box, grandstand: box, flag: box, cone: box, tent: box,
    lightPost: box, chevronLeft: box, chevronRight: box, tireStack: box,
    brakeMarker: box, boulder: box, roadblock: box,
  };
  const assets = {
    geometries: geos, material: sharedMat, shadowGeo, shadowMat, emissiveGeo, emissiveMat, lightPoolGeo, lightPoolMat,
  };

  const scene = new THREE.Scene();
  const frame = createEnvironmentCycleFrame();

  // Sequence A: Same track & environment Race Again (Cycle -> Night -> Reset to Day + knocked cone reset)
  const trackA = buildTrack(makeOvalPoints());
  const envA = resolveTrackEnvironment({ track: trackA, environment: 'alpine', timeOfDay: 'cycle' });
  trackA.applyEnvironment(envA);
  const planA = planTrackScenery(trackA);
  const scA = createSceneryGroup(planA, assets, envA);
  const colsA = buildSceneryColliders(planA);
  scene.add(trackA.group, scA.group);

  evaluateEnvironmentCycle(envA, 1.0, frame);
  trackA.applyEnvironmentFrame(frame);
  scA.setCycleState(frame.lightPoolAlpha, frame.shadowOpacity, frame.bulbRgb[0], frame.bulbRgb[1], frame.bulbRgb[2]);
  assert.equal(lightPoolMat.opacity, 1.0, 'Sequence A: Cycle must reach full Night light-pool opacity');

  // Race Again reset on same track
  evaluateEnvironmentCycle(envA, 0.0, frame);
  trackA.applyEnvironmentFrame(frame);
  scA.setCycleState(frame.lightPoolAlpha, frame.shadowOpacity, frame.bulbRgb[0], frame.bulbRgb[1], frame.bulbRgb[2]);
  resetSceneryColliders(colsA, scA, planA);
  assert.equal(lightPoolMat.opacity, 0.0, 'Sequence A: Race Again must reset light-pool opacity to 0');
  const poolChildA = scA.group.children[scA.group.children.length - 1];
  assert.equal(poolChildA.visible, false, 'Sequence A: Race Again must hide light pools in Day');

  scene.remove(trackA.group, scA.group);
  scA.dispose();
  disposeSceneryColliders(colsA);
  trackA.dispose();

  // Sequence C: Post-dispose guards must prevent stale writes onto shared materials
  const opBeforeStale = lightPoolMat.opacity;
  const colBeforeStale = emissiveMat.color.getHex();
  scA.setCycleState(0.9, 0.99, 0.1, 0.2, 0.3);
  assert.equal(lightPoolMat.opacity, opBeforeStale, 'Post-dispose setCycleState must not mutate shared lightPoolMat');
  assert.equal(emissiveMat.color.getHex(), colBeforeStale, 'Post-dispose setCycleState must not mutate shared emissiveMat');

  // Sequence B & D: 12-cycle create/switch/dispose stress loop across all 4 biomes & all 4 time modes
  const modes = ['cycle', 'day', 'night', 'auto'];
  let prevAutoCombo = null;
  for (let i = 0; i < 12; i += 1) {
    const envId = i % 3 === 0 ? 'auto' : ENVIRONMENT_IDS[i % ENVIRONMENT_IDS.length];
    const tod = modes[i % modes.length];
    const track = buildTrack(makeOvalPoints(155 + (i % 4) * 8, 110 + (i % 3) * 6));
    const env = resolveTrackEnvironment({
      track,
      seed: i + 1,
      environment: envId,
      timeOfDay: tod,
      previousCombo: prevAutoCombo,
    });
    if (env.selection.environment === 'auto') {
      assert.notEqual(env.comboKey, prevAutoCombo, `Auto repeat avoidance failed on cycle ${i}`);
      prevAutoCombo = env.comboKey;
    }

    track.applyEnvironment(env);
    const plan = planTrackScenery(track);
    const sc = createSceneryGroup(plan, assets, env);
    const cols = buildSceneryColliders(plan);
    scene.add(track.group, sc.group);

    if (env.isCycle) {
      evaluateEnvironmentCycle(env, 0.88, frame);
      track.applyEnvironmentFrame(frame);
      sc.setCycleState(frame.lightPoolAlpha, frame.shadowOpacity, frame.bulbRgb[0], frame.bulbRgb[1], frame.bulbRgb[2]);
      assert.ok(lightPoolMat.opacity > 0.9, `Cycle ${i} must fade light pools in by p=0.88`);
    }

    scene.remove(track.group, sc.group);
    sc.dispose();
    disposeSceneryColliders(cols);
    track.dispose();

    assert.equal(scene.children.length, 0, `Scene leaked children on cycle ${i}`);
    assert.equal(sc.group.children.length, 0, `Scenery group leaked children on cycle ${i}`);
    assert.equal(cols.colliders.length, 0, `Colliders leaked entries on cycle ${i}`);
  }

  // Shared cached assets must remain 100% intact after 12 cycles
  assert.ok(box.attributes.position && box.attributes.position.count > 0, 'Shared geometry must stay intact');
  assert.equal(assets.material, sharedMat, 'Shared material must stay intact');
  assert.equal(scene.children.length, 0, 'Final scene must have 0 residual objects');

  box.dispose();
  sharedMat.dispose();
  shadowGeo.dispose();
  shadowMat.dispose();
  emissiveGeo.dispose();
  emissiveMat.dispose();
  lightPoolGeo.dispose();
  lightPoolMat.dispose();
});

// 11. Phase 4.5.4: Environment & Time Selection UI, defaults (Auto + Cycle), persistence, Race Again & Draw New Track
runTest('11. Phase 4.5.4: Environment (Auto default) & Time (Cycle default) UI wiring, explicit persistence & Race Again retention', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const mainSrc = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const raceSrc = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');

  // 1 & 2. Both selectors exist in Race Setup screen with WORLD & TIME OF DAY labels and Auto & Cycle selected by default
  const setupSrc = fs.readFileSync(new URL('../src/raceSetup.js', import.meta.url), 'utf8');
  assert.match(html, /id="race-setup-world-grid"/, 'Race Setup screen must include world selector #race-setup-world-grid');
  assert.match(html, /id="race-setup-time-grid"/, 'Race Setup screen must include time selector #race-setup-time-grid');
  assert.match(html, /id="race-setup-difficulty-grid"/, 'Race Setup screen must include difficulty selector #race-setup-difficulty-grid');
  assert.match(html, /id="race-setup-lap-grid"/, 'Race Setup screen must include lap selector #race-setup-lap-grid');

  assert.match(setupSrc, /'alpine'/, 'World option Alpine Pass must exist');
  assert.match(setupSrc, /'desert'/, 'World option Canyon Desert must exist');
  assert.match(setupSrc, /'forest'/, 'World option Emerald Forest must exist');
  assert.match(setupSrc, /'coastal'/, 'World option Coastal Circuit must exist');
  assert.match(setupSrc, /'auto'/, 'Time option Auto must exist');
  assert.match(setupSrc, /'day'/, 'Time option Day must exist');
  assert.match(setupSrc, /'night'/, 'Time option Night must exist');
  assert.match(setupSrc, /'cycle'/, 'Time option Cycle must exist');
  assert.match(setupSrc, /let selectedWorld = 'auto'/, 'World must default to Auto');
  assert.match(setupSrc, /let selectedTimeOfDay = 'cycle'/, 'Time must default to Cycle');

  // 3. Explicit environment selection is ALWAYS honored (never shifted by previousCombo) across all 4 biomes
  const track = buildTrack(makeOvalPoints());
  for (const envId of ENVIRONMENT_IDS) {
    const first = resolveTrackEnvironment({ track, environment: envId, timeOfDay: 'cycle' });
    const repeat = resolveTrackEnvironment({
      track,
      environment: envId,
      timeOfDay: 'cycle',
      previousCombo: first.comboKey,
    });
    assert.equal(first.id, envId);
    assert.equal(repeat.id, envId, `Explicit biome ${envId} must persist across Draw New Track even if previousCombo matches`);
  }

  // 4 & 6. Auto chooses one biome per new track and re-evaluates on Draw New Track without repeating previousCombo
  const auto1 = resolveTrackEnvironment({ track, environment: 'auto', timeOfDay: 'cycle', previousCombo: null });
  const auto2 = resolveTrackEnvironment({ track, environment: 'auto', timeOfDay: 'cycle', previousCombo: auto1.comboKey });
  assert.notEqual(auto2.id, auto1.id, 'Draw New Track with Auto environment must re-evaluate and avoid consecutive repeat');

  // 8, 9, 10, 11. Time modes: Day fixed, Night fixed, Cycle dynamic, Auto deterministic Day/Night
  const rDay = resolveTrackEnvironment({ track, environment: 'alpine', timeOfDay: 'day' });
  const rNight = resolveTrackEnvironment({ track, environment: 'alpine', timeOfDay: 'night' });
  const rCycle = resolveTrackEnvironment({ track, environment: 'alpine', timeOfDay: 'cycle' });
  const rAuto = resolveTrackEnvironment({ track, environment: 'alpine', timeOfDay: 'auto' });
  assert.equal(rDay.timeOfDay, 'day');
  assert.equal(rDay.isCycle, false);
  assert.equal(rNight.timeOfDay, 'night');
  assert.equal(rNight.isCycle, false);
  assert.equal(rCycle.timeOfDay, 'cycle');
  assert.equal(rCycle.isCycle, true);
  assert.ok(rAuto.timeOfDay === 'day' || rAuto.timeOfDay === 'night');
  assert.equal(rAuto.isCycle, false);
  track.dispose();

  // 5, 7, 12, 13. Race Setup defaults, COUNTDOWN payload forwarding & Race Again non-reroll verification
  assert.match(setupSrc, /let selectedWorld = 'auto';/, 'Race Setup must default world to auto');
  assert.match(setupSrc, /let selectedTimeOfDay = 'cycle';/, 'Race Setup must default time of day to cycle');
  assert.match(mainSrc, /environment:\s*normalizeEnvironmentSelection\(\(payload && payload\.environment\) || \(raceConfig && raceConfig\.environment\) || 'auto'\)/);
  assert.match(mainSrc, /timeOfDay:\s*normalizeTimeOfDaySelection\(\(payload && payload\.timeOfDay\) || \(raceConfig && raceConfig\.timeOfDay\) || 'cycle'\)/);
  assert.match(mainSrc, /environment:\s*cfg\.environment,\s*timeOfDay:\s*cfg\.timeOfDay/);

  // Race Again calls raceScene.restartRace() which must NEVER re-resolve environment
  const restartMatch = raceSrc.match(/restartRace\(\)\s*\{[\s\S]*?this\.cameraRig\.reset\(\);/);
  assert.ok(restartMatch, 'restartRace() must exist');
  assert.doesNotMatch(restartMatch[0], /resolveTrackEnvironment/, 'Race Again must never reroll Auto environment');
  assert.match(restartMatch[0], /this\._updateEnvironmentCycle\(0,\s*true\)/, 'Race Again must reset active Cycle cleanly to Day');
});

// 12. Night Racing Headlights & Road Illumination (per-vehicle placement, Day/Night/Cycle, InstancedMesh, disposal)
runTest('12. Night headlights: per-vehicle mounts, Day/Night/Cycle fade, player vs AI intensity, airborne pool grounding & clean disposal', () => {
  // Every vehicle in catalog has audited front headlight coordinates
  const uniqueHeights = new Set();
  for (const v of VEHICLE_CATALOG) {
    const hl = getVehicleHeadlightLayout(v.id);
    assert.ok(hl && hl.x >= 0.45 && hl.x <= 0.85, `Invalid headlight x on ${v.id}: ${hl?.x}`);
    assert.ok(hl.y >= 0.42 && hl.y <= 0.85, `Invalid headlight y on ${v.id}: ${hl?.y}`);
    assert.ok(hl.z <= -1.90 && hl.z >= -2.25, `Invalid headlight z on ${v.id}: ${hl?.z}`);
    uniqueHeights.add(hl.y);
  }
  assert.ok(uniqueHeights.size >= 5, 'Vehicle headlight heights must reflect distinct model dimensions');

  // Day / Night / Cycle intensity curve (zero separate day/night system)
  const dayEnv = resolveTrackEnvironment({ environment: 'alpine', timeOfDay: 'day' });
  const nightEnv = resolveTrackEnvironment({ environment: 'alpine', timeOfDay: 'night' });
  const cycleEnv = resolveTrackEnvironment({ environment: 'alpine', timeOfDay: 'cycle' });
  assert.equal(computeHeadlightIntensity(dayEnv, 0), 0, 'Day must completely disable headlights');
  assert.equal(computeHeadlightIntensity(nightEnv, 0), 1, 'Night must fully enable headlights');
  assert.equal(computeHeadlightIntensity(cycleEnv, 0.0), 0, 'Cycle Day must disable headlights');
  assert.equal(computeHeadlightIntensity(cycleEnv, 0.40), 0, 'Cycle early Sunset must remain off');
  const lateSunset = computeHeadlightIntensity(cycleEnv, 0.48);
  const twilight = computeHeadlightIntensity(cycleEnv, 0.56);
  const nightCycle = computeHeadlightIntensity(cycleEnv, 0.70);
  assert.ok(lateSunset > 0.02 && lateSunset < 0.25, `Late Sunset should activate subtly, got ${lateSunset}`);
  assert.ok(twilight > lateSunset && twilight < 0.85, `Twilight should ramp smoothly, got ${twilight}`);
  assert.equal(nightCycle, 1, 'Cycle Night must reach full intensity');

  // Frame evaluator matches computeHeadlightIntensity & fades back smoothly toward Day
  const frame = createEnvironmentCycleFrame();
  evaluateEnvironmentCycle(cycleEnv, 0.70, frame);
  assert.equal(frame.headlightIntensity, 1);
  evaluateEnvironmentCycle(cycleEnv, 0.54, frame);
  assert.ok(frame.headlightIntensity > 0.1 && frame.headlightIntensity < 0.7);
  evaluateEnvironmentCycle(cycleEnv, 0.20, frame);
  assert.equal(frame.headlightIntensity, 0);

  // Shared InstancedMesh system + 1 player-only SpotLight (0 shadows, 0 real-time lights for AI)
  const scene = new THREE.Scene();
  const sys = new VehicleHeadlightSystem(scene, 5);
  assert.equal(scene.children.length, 5, 'Headlight system must add 3 shared InstancedMeshes + 1 player SpotLight + 1 target');
  assert.equal(sys.getStats().drawCalls, 0, 'Daytime must incur 0 draw calls');
  assert.equal(sys.getStats().realTimeLights, 0, 'Daytime must have 0 active real-time lights');
  assert.equal(sys.getStats().spotLightShadows, false, 'SpotLight shadows must stay strictly disabled');

  sys.setIntensity(1.0);
  assert.equal(sys.getStats().drawCalls, 3, 'Night must use exactly 3 shared InstancedMesh draw calls for all 5 cars');
  assert.equal(sys.getStats().realTimeLights, 1, 'Night must activate strictly 1 player-only SpotLight (0 for AI)');
  assert.equal(sys.getStats().spotLightShadows, false, 'SpotLight shadows must remain disabled');

  // Create mock player & 4 bot transforms (covering flat road, ramp climbing, airborne pitch & hidden)
  const playerMesh = new THREE.Group();
  playerMesh.rotation.order = 'YXZ';
  playerMesh.position.set(10, 0, -20);
  playerMesh.rotation.set(0.0, Math.PI * 0.25, 0);

  const bots = [];
  for (let i = 0; i < 4; i += 1) {
    const bm = new THREE.Group();
    bm.rotation.order = 'YXZ';
    bm.position.set(20 + i * 5, i === 0 ? 3.2 : i === 1 ? 1.4 : 0, -10);
    bm.rotation.set(i === 0 ? 0.24 : i === 1 ? 0.22 : 0, 0, 0);
    bots.push({
      mesh: bm,
      vehicleId: VEHICLE_CATALOG[i + 1].id,
      onRamp: i === 1,
      isAirborne: i === 0,
    });
  }
  // Hide bot 3 to verify hidden vehicle has zeroed headlight scale
  bots[3].mesh.visible = false;

  // Step several frames so smooth airborne pool fade settles cleanly
  for (let f = 0; f < 30; f += 1) {
    sys.update({ mesh: playerMesh, vehicleId: 'sedan-sports', isHoodView: false, onRamp: false, isAirborne: false }, bots);
  }

  // Verify player wide road beam is strongly dominant over flat-road AI (bot 2 -> slot 3)
  const pCol = new THREE.Color();
  const bCol = new THREE.Color();
  sys._poolMesh.getColorAt(0, pCol); // Player unified wide twin-lobe road beam
  sys._poolMesh.getColorAt(3, bCol); // Bot 2 unified road beam
  assert.ok(pCol.r > bCol.r * 3.5, `Player road beam (${pCol.r.toFixed(2)}) must strongly dominate AI (${bCol.r.toFixed(2)})`);
  assert.ok(bCol.r > 0.10, 'AI headlights must remain visible (not completely removed)');
  assert.ok(pCol.r > pCol.b, 'Headlight illumination must have warm yellow-white color balance');

  // Verify unified wide twin-lobe road beam on flat asphalt: anchored right at front bumper, broad & elongated
  const mat = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  sys._poolMesh.getMatrixAt(0, mat);
  mat.decompose(pos, quat, scl);
  const bumperAnchorDist = Math.hypot(pos.x - playerMesh.position.x, pos.z - playerMesh.position.z);
  assert.ok(Math.abs(pos.y - 0.06) < 1e-4, `Flat road beam must rest flush at y=0.06 (got ${pos.y})`);
  assert.ok(bumperAnchorDist >= 0.90 && bumperAnchorDist <= 1.35, `Road beam must tuck under front overhang with zero dark gap (dist=${bumperAnchorDist.toFixed(2)})`);
  assert.ok(scl.x >= 25 && scl.z >= 38, `Player road beam must provide wide horizontal & long forward visibility (${scl.x.toFixed(1)}x${scl.z.toFixed(1)})`);
  const staticBeamLen = scl.z;
  // Verify acceleration/boost nose-up pitch does not drift or stretch beam away from front bumper
  playerMesh.rotation.x = 0.08;
  sys.update({ mesh: playerMesh, vehicleId: 'sedan-sports', isHoodView: false, onRamp: false, isAirborne: false }, bots);
  sys._poolMesh.getMatrixAt(0, mat);
  mat.decompose(pos, quat, scl);
  const accelAnchorDist = Math.hypot(pos.x - playerMesh.position.x, pos.z - playerMesh.position.z);
  assert.ok(Math.abs(accelAnchorDist - bumperAnchorDist) < 1e-4 && Math.abs(scl.z - staticBeamLen) < 1e-4, 'Acceleration pitch must never drift beam ahead of car');
  playerMesh.rotation.x = 0.0;
  sys.update({ mesh: playerMesh, vehicleId: 'sedan-sports', isHoodView: false, onRamp: false, isAirborne: false }, bots);
  // Verify player SpotLight is positioned between front headlights and aimed ahead in car's yaw direction
  const spotDist = Math.hypot(sys._spotLight.position.x - playerMesh.position.x, sys._spotLight.position.z - playerMesh.position.z);
  assert.ok(spotDist > 1.8 && spotDist < 2.6, `Player SpotLight must sit at front bumper (dist=${spotDist.toFixed(2)})`);
  const targetDirX = sys._spotLightTarget.position.x - sys._spotLight.position.x;
  const targetDirZ = sys._spotLightTarget.position.z - sys._spotLight.position.z;
  assert.ok(targetDirX < -10 && targetDirZ < -10, 'Player SpotLight target must follow vehicle yaw direction');
  const chaseBeamCol = new THREE.Color();
  sys._poolMesh.getColorAt(0, chaseBeamCol);

  // Verify AI road beam is significantly more compact than player
  sys._poolMesh.getMatrixAt(3, mat);
  mat.decompose(pos, quat, scl);
  assert.ok(scl.x <= 14.5 && scl.z <= 20, `AI road beam must stay compact & restrained (${scl.x.toFixed(1)}x${scl.z.toFixed(1)})`);

  // Verify ramp-climbing bot 1 (slot 2) follows upward ramp pitch
  sys._poolMesh.getMatrixAt(2, mat);
  mat.decompose(pos, quat, scl);
  const rampForwardVec = new THREE.Vector3(0, 0, -1).applyQuaternion(quat);
  assert.ok(pos.y > 1.65 && rampForwardVec.y > 0.18, `Ramp-climbing beam must tilt upward along ramp slope (y=${pos.y.toFixed(2)}, fy=${rampForwardVec.y.toFixed(2)})`);

  // Verify airborne upward-pitched bot 0 (slot 1 -> beamIdx 2, poolSlot 1): soft 3D sky glow points upward & NO detached ground beam
  sys._beamMesh.getMatrixAt(2, mat);
  mat.decompose(pos, quat, scl);
  assert.ok(pos.y > 3.8, `Airborne upward beam must project upward along car pitch (y=${pos.y.toFixed(2)})`);
  sys._poolMesh.getMatrixAt(1, mat);
  assert.equal(mat.elements[0], 0, 'Airborne upward-pitched car must not leave a detached beam on flat road');

  // Verify descending & downward-pitched airborne car reconnects road illumination smoothly on asphalt
  bots[0].mesh.position.y = 1.0;
  bots[0].mesh.rotation.x = -0.18;
  for (let f = 0; f < 20; f += 1) {
    sys.update({ mesh: playerMesh, vehicleId: 'sedan-sports', isHoodView: false, onRamp: false, isAirborne: false }, bots);
  }
  sys._poolMesh.getMatrixAt(1, mat);
  mat.decompose(pos, quat, scl);
  assert.ok(mat.elements[0] !== 0 && Math.abs(pos.y - 0.06) < 1e-4, 'Descending downward-pitched car must reconnect road beam on asphalt');

  // Verify hidden bot 3 (slot 4 -> beamIdx 8, poolSlot 4) has zeroed transform matrices
  sys._beamMesh.getMatrixAt(8, mat);
  assert.equal(mat.elements[0], 0, 'Hidden vehicle must have invisible/zeroed headlights');
  assert.equal(mat.elements[5], 0);
  assert.equal(mat.elements[10], 0);
  sys._poolMesh.getMatrixAt(4, mat);
  assert.equal(mat.elements[0], 0, 'Hidden vehicle must have zeroed road beam');

  // Verify hood view hides bumper lens, gently balances brightness, and preserves full wide forward road beam
  playerMesh.visible = false;
  sys.update({ mesh: playerMesh, vehicleId: 'sedan-sports', isHoodView: true, onRamp: false, isAirborne: false }, bots);
  sys._lensMesh.getMatrixAt(0, mat);
  assert.equal(mat.elements[0], 0, 'Hood view must hide player front lens quad');
  assert.equal(mat.elements[5], 0);
  const hoodBeamCol = new THREE.Color();
  sys._poolMesh.getColorAt(0, hoodBeamCol);
  assert.ok(hoodBeamCol.r < chaseBeamCol.r && hoodBeamCol.r > 0.7, 'Hood view must gently balance brightness while staying clearly visible');
  sys._poolMesh.getMatrixAt(0, mat);
  mat.decompose(pos, quat, scl);
  assert.ok(scl.x >= 25 && scl.z >= 38, 'Hood view must preserve wide forward directional beam coverage');

  // Verify player SpotLight tilts upward with airborne/ramp pitch
  playerMesh.visible = true;
  playerMesh.position.set(10, 2.8, -20);
  playerMesh.rotation.set(0.24, 0, 0);
  sys.update({ mesh: playerMesh, vehicleId: 'sedan-sports', isHoodView: false, onRamp: false, isAirborne: true }, bots);
  assert.ok(
    sys._spotLightTarget.position.y > sys._spotLight.position.y + 4.0,
    `Airborne SpotLight must point upward with car pitch (posY=${sys._spotLight.position.y.toFixed(2)}, targetY=${sys._spotLightTarget.position.y.toFixed(2)})`,
  );

  // Shared assets cached at module level
  const assetStats = getHeadlightSharedAssetStats();
  assert.equal(assetStats.cachedGeometries, 3);
  assert.equal(assetStats.cachedTextures, 3);

  // Clean disposal removes all 3 meshes + SpotLight + target from scene
  sys.dispose();
  assert.equal(scene.children.length, 0, 'dispose() must remove all headlight meshes, SpotLight & target from scene');
  assert.equal(sys.getStats().drawCalls, 0);
  assert.equal(sys.getStats().realTimeLights, 0);
  assert.equal(sys.getStats().instancedMeshes, 0);
});

console.log(`\n${passed} / ${passed} Phase 4.5.2 - 4.5.4 environment theme, Day/Night, light pools, dynamic cycle, lifecycle & UI tests passed.`);
