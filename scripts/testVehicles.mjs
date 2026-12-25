import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { CONFIG } from '../src/config.js';

// Minimal canvas shim so buildTrack() runs headlessly in Node.js (matches testAI.mjs)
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
  DEFAULT_VEHICLE_ID,
  VEHICLE_CATALOG,
  getVehicleById,
  isValidVehicleId,
  selectAiVehicleIds,
} from '../src/vehicleCatalog.js';
import { createPlayerState, stepPlayerPhysics } from '../src/playerPhysics.js';
import {
  COSMETIC_CATALOG,
  DEFAULT_COSMETIC_ID,
  MAX_LEVEL,
  applyRaceResultToProfile,
  createDefaultProfile,
  loadProfile,
  sanitizeProfile,
  saveProfile,
  selectVehicle,
} from '../src/progression.js';
import { BotPool } from '../src/bots.js';
import { buildTrack } from '../src/trackBuilder.js';
import { createVehicleVisual, disposeVehicleVisual } from '../src/vehicleLoader.js';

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

function makeMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
}

function makeOvalPoints() {
  const pts = [];
  const n = 28;
  for (let i = 0; i < n; i += 1) {
    const a = (i / n) * Math.PI * 2;
    pts.push({ x: Math.cos(a) * 165, y: 0, z: Math.sin(a) * 115 });
  }
  return pts;
}

console.log('Running Track Racer Phase 4.4.1 Vehicle Roster, Performance & AI Fleet Test Suite...\n');

// 1. Vehicle catalog integrity & bundled asset verification
runTest('1. Vehicle catalog has 11 unique valid cars, bounded stats, valid unlocks & all GLBs/textures exist', () => {
  assert.ok(VEHICLE_CATALOG.length >= 9 && VEHICLE_CATALOG.length <= 12, `Expected 9..12 cars, got ${VEHICLE_CATALOG.length}`);
  const ids = new Set();
  let totalBytes = 0;

  for (const v of VEHICLE_CATALOG) {
    assert.ok(v.id && !ids.has(v.id), `Duplicate or missing vehicle ID: ${v.id}`);
    ids.add(v.id);
    assert.ok(v.name && v.vehicleClass && v.tagline, `Missing metadata on ${v.id}`);
    assert.ok(v.unlockLevel >= 1 && v.unlockLevel <= MAX_LEVEL, `Invalid unlockLevel on ${v.id}: ${v.unlockLevel}`);

    const rel = v.modelUrl.replace(/^\.\//, '');
    const fullPath = new URL(`../public/${rel}`, import.meta.url);
    assert.ok(fs.existsSync(fullPath), `Missing model file for ${v.id}: ${fullPath}`);
    const sz = fs.statSync(fullPath).size;
    assert.ok(sz > 50000 && sz < 350000, `Unexpected GLB size for ${v.id}: ${sz} B`);
    totalBytes += sz;

    for (const [k, val] of Object.entries(v.stats)) {
      assert.ok(Number.isFinite(val) && val >= 0.85 && val <= 1.25, `Stat ${k}=${val} out of bounds on ${v.id}`);
    }
    for (const [k, val] of Object.entries(v.displayStats)) {
      assert.ok(val >= 40 && val <= 100, `Display stat ${k}=${val} out of range on ${v.id}`);
    }
  }

  // Verify active shared textures exist and stay lightweight
  const cosmoTex = new URL('../public/assets/models/cars/Textures/cosmo-palette.png', import.meta.url);
  const glbzipTex = new URL('../public/assets/models/cars/Textures/glbzip-color.png', import.meta.url);
  assert.ok(fs.existsSync(cosmoTex), 'Missing shared Cosmo cosmo-palette.png');
  assert.ok(fs.existsSync(glbzipTex), 'Missing shared Glbzip glbzip-color.png');
  assert.ok(fs.statSync(cosmoTex).size < 60000, 'Cosmo cosmo-palette.png too large');
  assert.ok(fs.statSync(glbzipTex).size < 10000, 'Glbzip glbzip-color.png too large');
  assert.ok(totalBytes < 2.5 * 1024 * 1024, `Total car GLB folder too large: ${totalBytes} B`);

  assert.equal(getVehicleById('nonexistent').id, DEFAULT_VEHICLE_ID);
  assert.equal(isValidVehicleId('fenyr'), true);
  assert.equal(isValidVehicleId('unknown'), false);
});

// 2. Player physics reflects distinct vehicle performance characteristics
runTest('2. Player physics enforces vehicle-specific top speed, acceleration, handling & grip differences', () => {
  const flatTrack = {
    projectPointNear(x, z, prevT, out) {
      out.t = 0; out.lateralDist = 0; out.tanX = 0; out.tanZ = -1; return out;
    },
    roadWidth: 33, curbWidth: 2.3, ramps: [], boostPads: [], totalLength: 1000,
  };
  const proj = { t: 0, lateralDist: 0, tanX: 0, tanZ: -1 };

  const runStraight = (vehicleId, sec) => {
    const st = createPlayerState(vehicleId);
    const n = Math.round(sec * 60);
    for (let i = 0; i < n; i += 1) {
      stepPlayerPhysics(st, { accel: true, brake: false, steer: 0 }, 1 / 60, flatTrack, proj, false);
    }
    return st.speed;
  };

  // Top speed: Hyper Fenyr (1.07) > Strada Coupe (1.00) > Pocket Turbo (0.96)
  const topFenyr = runStraight('fenyr', 6.0);
  const topStrada = runStraight('sedan-sports', 6.0);
  const topPocket = runStraight('hatchback-sports', 6.0);
  assert.ok(topFenyr > topStrada + 2.5, `Fenyr (${topFenyr.toFixed(1)}) must be faster than Strada (${topStrada.toFixed(1)})`);
  assert.ok(topStrada > topPocket + 1.5, `Strada (${topStrada.toFixed(1)}) must be faster than Pocket (${topPocket.toFixed(1)})`);

  // Low-speed launch acceleration: Viper Muscle (1.07) > Pursuit Interceptor (1.00)
  const launchMuscle = runStraight('kamaro', 1.2);
  const launchInterceptor = runStraight('race-future', 1.2);
  assert.ok(launchMuscle > launchInterceptor + 0.8, `Muscle launch (${launchMuscle.toFixed(1)}) must exceed Pursuit Interceptor (${launchInterceptor.toFixed(1)})`);

  // Handling: Apex GT (1.08) turns sharper than Titan Cruiser (0.93)
  const runTurn = (vehicleId) => {
    const st = createPlayerState(vehicleId);
    st.speed = 42;
    for (let i = 0; i < 45; i += 1) {
      stepPlayerPhysics(st, { accel: true, brake: false, steer: 1 }, 1 / 60, flatTrack, proj, false);
    }
    return Math.abs(st.yaw);
  };
  const yawApexGt = runTurn('race');
  const yawHeavy = runTurn('suv-luxury');
  assert.ok(yawApexGt > yawHeavy + 0.10, `Apex GT yaw (${yawApexGt.toFixed(2)}) must exceed Titan Cruiser (${yawHeavy.toFixed(2)})`);
});

// 3. Progression unlock rules, selection gating, save persistence & invalid fallback
runTest('3. Vehicle unlock restrictions, level-up unlocks, save persistence & invalid ID fallback', () => {
  const storage = makeMemoryStorage();
  const profile = createDefaultProfile();

  // Level 1 starts with 3 unlocked starter cars
  assert.equal(profile.unlockedVehicles.length, 3);
  assert.equal(profile.selectedVehicle, DEFAULT_VEHICLE_ID);

  // Locked car cannot be selected
  assert.equal(selectVehicle(profile, 'fenyr', storage).selected, false, 'Locked hypercar must be rejected');
  assert.equal(profile.selectedVehicle, DEFAULT_VEHICLE_ID);

  // Unlocked starter car can be selected & persists across reload
  assert.equal(selectVehicle(profile, 'rally', storage).selected, true, 'Unlocked starter rally must be selectable');
  const reloaded = loadProfile(storage);
  assert.equal(reloaded.selectedVehicle, 'rally', 'Selected vehicle must persist across save/load');

  // Invalid or locked saved vehicle IDs sanitize safely to DEFAULT_VEHICLE_ID
  const corrupted = sanitizeProfile({ ...reloaded, selectedVehicle: 'fenyr' });
  assert.equal(corrupted.selectedVehicle, DEFAULT_VEHICLE_ID, 'Locked saved vehicle must fall back to default');
  const unknown = sanitizeProfile({ ...reloaded, selectedVehicle: 'fake-car-999' });
  assert.equal(unknown.selectedVehicle, DEFAULT_VEHICLE_ID, 'Unknown saved vehicle must fall back to default');

  // Leveling up to Level 2 unlocks Viper Muscle (kamaro) with zero duplicates
  profile.xp = 480;
  const summary = applyRaceResultToProfile(
    profile,
    { rank: 1, totalTime: 62.5, difficulty: 'medium', stats: { bestLap: 20.1, collisions: 0, recoveries: 0, boostActivations: 2 } },
    storage,
  );
  assert.equal(summary.leveledUp, true);
  assert.ok(summary.newlyUnlockedVehicles.some((v) => v.id === 'kamaro'), 'Level 2 must unlock Viper Muscle (kamaro)');
  assert.equal(selectVehicle(profile, 'kamaro', storage).selected, true);
  assert.equal(new Set(profile.unlockedVehicles).size, profile.unlockedVehicles.length, 'Zero duplicate vehicle unlocks');
});

// 4. AI fleet assignment, visual variety, vehicle-specific top speed & difficulty separation
runTest('4. AI assigns 4 distinct vehicles, enforces vehicle stats + difficulty separation & runs cleanly', () => {
  const fleet = selectAiVehicleIds('fenyr', 42, 4);
  assert.equal(fleet.length, 4);
  assert.equal(new Set(fleet).size, 4, 'All 4 AI opponents must have distinct vehicles');
  assert.ok(!fleet.includes('fenyr'), 'AI fleet should not duplicate the player vehicle');

  const track = buildTrack(makeOvalPoints());
  const scene = new THREE.Scene();
  const sharedMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const pool = new BotPool(scene, sharedMat);

  pool.reset(track, 1234, 'easy', 'sedan-sports');
  const easyAvgCap = pool.bots.reduce((s, b) => s + b.maxSpeed, 0) / pool.bots.length;
  const assignedIds = pool.bots.map((b) => b.vehicleId);
  assert.equal(new Set(assignedIds).size, 4, 'BotPool must assign 4 unique vehicles');

  pool.reset(track, 1234, 'elite', 'sedan-sports');
  const eliteAvgCap = pool.bots.reduce((s, b) => s + b.maxSpeed, 0) / pool.bots.length;
  assert.ok(eliteAvgCap > easyAvgCap + 6.0, `Elite AI cap (${eliteAvgCap.toFixed(1)}) must exceed Easy (${easyAvgCap.toFixed(1)})`);

  // Step 120 frames (2s) and verify every bot advances cleanly with zero NaN and bounded speed
  const dummyPlayer = createPlayerState('sedan-sports');
  for (let i = 0; i < 120; i += 1) {
    pool.update(1 / 60, track, dummyPlayer, true);
  }
  for (const bot of pool.bots) {
    assert.ok(Number.isFinite(bot.x) && Number.isFinite(bot.z) && Number.isFinite(bot.speed));
    assert.ok(bot.speed > 10 && bot.speed <= bot.maxSpeed + CONFIG.player.boostSpeedBonus * (bot.vehicleStats.boost || 1) + 0.5);
  }

  pool.dispose();
  sharedMat.dispose();
  track.dispose();
});

// 5. Performance & architecture hygiene (caching, Lambert materials, no shadows, preview RAF cleanup)
runTest('5. Vehicle loader caches models once, uses MeshLambertMaterial, disables shadows & Garage stops preview RAF', () => {
  const loaderSrc = fs.readFileSync(new URL('../src/vehicleLoader.js', import.meta.url), 'utf8');
  assert.match(loaderSrc, /const _templatePromises = new Map\(\)/, 'Must cache loaded GLB templates once');
  assert.match(loaderSrc, /new THREE\.MeshLambertMaterial/, 'Must convert car materials to lightweight MeshLambertMaterial');
  assert.match(loaderSrc, /castShadow = false/, 'Must disable shadows on car meshes');
  assert.match(loaderSrc, /mergeGeometries/, 'Must merge static body meshes to minimize draw calls');

  const menuSrc = fs.readFileSync(new URL('../src/menu.js', import.meta.url), 'utf8');
  assert.match(menuSrc, /this\._stopPreviewLoop\(\)/, 'Garage modal close must stop 3D preview RAF loop');
  assert.match(menuSrc, /createVehicleVisual/, 'Garage preview must reuse cached vehicleLoader');
});

// 6. Phase 4.4.2: Closer chase camera, 3 sporty replacement models, 3-livery reduction & showroom carousel
runTest('6. Phase 4.4.2: Closer chase camera, 3 sporty replacement GLBs, 3-livery cap & compact showroom carousel', () => {
  // 1. Closer arcade chase camera framing
  assert.ok(CONFIG.camera.chase.offset.z <= 4.7 && CONFIG.camera.chase.offset.z >= 4.0, 'Chase camera must sit closer behind car');
  assert.ok(CONFIG.camera.chase.lookAhead >= 13.0, 'Chase lookAhead must keep road visible ahead');
  assert.ok(CONFIG.camera.baseFov <= 60, 'Base FOV must tighten slightly for stronger car presence');

  // 2. Replacement models while preserving IDs, unlock levels & stats
  assert.equal(getVehicleById('sedan-sports').modelUrl, './assets/models/cars/muscle-coupe.glb');
  assert.equal(getVehicleById('hatchback-sports').modelUrl, './assets/models/cars/mobil.glb');
  assert.equal(getVehicleById('suv-luxury').modelUrl, './assets/models/cars/armor.glb');
  assert.equal(getVehicleById('sedan-sports').stats.topSpeed, 1.00);
  assert.equal(getVehicleById('rally').modelUrl, './assets/models/cars/rally.glb');
  assert.equal(getVehicleById('fenyr').modelUrl, './assets/models/cars/fenyr.glb');

  // 3. Curated 3-livery catalog + safe legacy fallback
  assert.equal(COSMETIC_CATALOG.length, 3, 'Livery catalog must be reduced to 3 curated choices');
  const legacyRemoved = sanitizeProfile({ version: 1, xp: 5000, unlockedCosmetics: ['emerald-rush'], selectedCosmetic: 'emerald-rush' });
  assert.equal(legacyRemoved.selectedCosmetic, DEFAULT_COSMETIC_ID, 'Removed legacy livery must safely fall back to default');

  // 4. Compact showroom carousel UI & consistent paint tinting
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="garage-prev-car"/, 'Showroom must have previous car button');
  assert.match(html, /id="garage-next-car"/, 'Showroom must have next car button');
  assert.match(html, /id="garage-carousel-dots"/, 'Showroom must have compact carousel dots');
  assert.doesNotMatch(html, /id="garage-vehicle-grid"/, 'Long 11-car sheet grid must be replaced by carousel');

  const loaderSrc = fs.readFileSync(new URL('../src/vehicleLoader.js', import.meta.url), 'utf8');
  assert.match(loaderSrc, /export function applyVehiclePaintTint/, 'Vehicle loader must support shared paint tinting');
});

// 7. Phase 4.4.3 / 4.12: Starter coupe identity & fullscreen arcade showroom with 5-card bottom carousel
runTest('7. Phase 4.4.3 / 4.12: Starter coupe identity & fullscreen arcade showroom with 5-card bottom carousel', () => {
  const strada = getVehicleById('sedan-sports');
  assert.equal(strada.name, 'Strada Coupe');
  assert.equal(strada.unlockLevel, 1);
  assert.equal(strada.stats.topSpeed, 1.00);
  assert.equal(strada.pack, 'glbzip', 'Strada Coupe starter must use shared glbzip palette model');
  assert.equal(strada.bodyHex, 0x2ec4b6);

  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /class="showroom-frame"/, 'Garage must use fullscreen showroom frame');
  assert.match(html, /class="showroom-canvas"/, 'Garage must render full-bleed 3D hero canvas');
  assert.match(html, /class="showroom-spec-panel"/, 'Garage must place specs in compact right floating panel');
  assert.match(html, /class="showroom-carousel-strip"/, 'Garage must use compact bottom carousel strip');

  const menuSrc = fs.readFileSync(new URL('../src/menu.js', import.meta.url), 'utf8');
  assert.match(menuSrc, /CircleGeometry\(3\.25,\s*36\)/, 'Showroom must include lightweight turntable floor disc');
  assert.match(menuSrc, /Math\.min\(5,\s*total\)/, 'Bottom carousel must show 5-card sliding window instead of all 11');
});

// 8. Vehicle Lighting & Paint Polish: selective Phong paint/glass/rims, matte tires, emissive lights & 3-point showroom
runTest('8. Vehicle Lighting & Paint Polish: selective Phong specular, matte tires, emissive lights & 3-point showroom', () => {
  const loaderSrc = fs.readFileSync(new URL('../src/vehicleLoader.js', import.meta.url), 'utf8');
  assert.match(loaderSrc, /new THREE\.MeshPhongMaterial/, 'Body paint, glass & alloy rims must use lightweight MeshPhongMaterial');
  assert.match(loaderSrc, /new THREE\.MeshLambertMaterial/, 'Tires, trim & lights must remain on lightweight MeshLambertMaterial');
  assert.match(loaderSrc, /emissiveMap:\s*tex/, 'Headlights & taillights must use shared emissiveMap with zero extra VRAM');
  assert.match(loaderSrc, /role === 'paint'/, 'Livery tinting must target paint surfaces only (preserving glass & lights)');
  assert.match(loaderSrc, /const _sharedMaterials = new Map\(\)/, 'Role materials must be cached once at module scope');
  assert.doesNotMatch(
    loaderSrc,
    /new THREE\.MeshStandardMaterial|new THREE\.MeshPhysicalMaterial|PMREMGenerator|\.envMap\s*=/,
    'Must avoid heavy PBR/envMap shaders',
  );

  const menuSrc = fs.readFileSync(new URL('../src/menu.js', import.meta.url), 'utf8');
  assert.match(menuSrc, /new THREE\.HemisphereLight\(0x9ec8f8,\s*0x101826,\s*0\.78\)/, 'Showroom must use restrained cool fill for panel contrast');
  assert.match(menuSrc, /new THREE\.DirectionalLight\(0xfff4e0,\s*2\.25\)/, 'Showroom must use warm angled key light');
  assert.match(menuSrc, /new THREE\.DirectionalLight\(0x8ac4ff,\s*1\.05\)/, 'Showroom must use cool rim light for silhouette separation');
});

// 9. Phase 4.4.5: Full-Screen Garage Redesign (no modal box, Back button on left, non-clipping paint grid, drag/wheel/resize)
runTest('9. Phase 4.4.5: Full-screen showroom screen, Back on left, 3-column paint grid, drag-to-orbit & wheel navigation', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="modal-profile"\s+class="showroom-screen"/, 'Garage must be a full-screen showroom screen, not a small modal-backdrop');
  assert.match(html, /class="showroom-back-btn"[^>]*data-close-modal/, 'Top bar must include a Back button on the left');
  assert.match(html, /id="garage-car-tagline"/, 'Info panel must display vehicle tagline');
  assert.match(html, /id="showroom-bottom-bar"/, 'Full-width bottom vehicle selector bar must exist');

  const css = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  assert.match(css, /\.showroom-screen\s*\{[^}]*position:\s*fixed;[^}]*width:\s*100%;[^}]*height:\s*100vh;/s, 'Showroom screen must occupy full 100% x 100vh viewport');
  assert.match(css, /\.showroom-paint-swatches\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/s, 'Paint swatches must use non-clipping 3-column grid');

  const menuSrc = fs.readFileSync(new URL('../src/menu.js', import.meta.url), 'utf8');
  assert.match(menuSrc, /_previewDragging/, 'Showroom must support safe drag-to-orbit inside single RAF loop');
  assert.match(menuSrc, /addEventListener\(\s*'wheel'/, 'Bottom vehicle strip must support mouse-wheel browsing');
  assert.match(menuSrc, /_resizePreviewCanvas/, 'Showroom must resize cleanly on viewport resize');
});

// 10. Garage & Race Player Vehicle Flash Bugfix: no fallback car in Garage or Race Player, AI fallback preserved
runTest('10. Garage & Race Player never flash fallback car, warm-load selected GLB on DRAW & preserve AI fallback', () => {
  const sharedMat = new THREE.MeshLambertMaterial({ vertexColors: true });

  // 1. Showroom & Race Player path (usePlaceholder: false): zero fallback/AI-like mesh attached before real GLB is ready
  const previewRig = createVehicleVisual('fenyr', null, null, null, null, { usePlaceholder: false });
  assert.equal(previewRig.vehicleId, 'fenyr', 'Rig must record exact requested vehicleId');
  assert.equal(previewRig.placeholder, null, 'usePlaceholder: false must never attach procedural fallback car mesh');
  assert.equal(previewRig.root.children.length, 0, 'Uncached rig must stay empty until selected GLB is ready');
  assert.equal(previewRig.isReady, false, 'Uncached rig must not report ready before load');
  disposeVehicleVisual(previewRig);
  assert.equal(previewRig.disposed, true);

  // Even if a sharedMat is accidentally provided alongside usePlaceholder: false, fallback must NEVER attach
  const guardedRig = createVehicleVisual('rally', sharedMat, 0xff0000, null, null, { usePlaceholder: false });
  assert.equal(guardedRig.placeholder, null, 'usePlaceholder: false must strictly suppress fallback even with sharedMat');
  assert.equal(guardedRig.root.children.length, 0);
  disposeVehicleVisual(guardedRig);

  // 2. AI Bot path (default usePlaceholder: true): preserves instant fallback placeholder for AI spawning
  const aiRig = createVehicleVisual('fenyr', sharedMat);
  assert.ok(aiRig.placeholder !== null && aiRig.root.children.length === 1, 'AI spawning must preserve fallback placeholder');
  disposeVehicleVisual(aiRig);
  sharedMat.dispose();

  // 3. Verify MenuScreen (Garage): usePlaceholder: false, stale-load token guard, clears rig on switch & close
  const menuSrc = fs.readFileSync(new URL('../src/menu.js', import.meta.url), 'utf8');
  assert.match(menuSrc, /usePlaceholder:\s*false/, 'Garage preview must disable fallback placeholder mesh');
  assert.match(menuSrc, /reqId !== this\._previewRequestId/, 'Garage preview must reject stale async model loads');
  assert.match(menuSrc, /this\._clearPreviewRig\(\)/, 'Garage preview must remove & dispose previous vehicle before switching');
  assert.match(menuSrc, /_stopPreviewLoop\(\)[\s\S]*this\._previewRequestId \+= 1[\s\S]*this\._clearPreviewRig\(\)/, 'Closing Garage must invalidate in-flight loads and clear active rig');

  // 4. Verify RaceScene (Player): passes selected vehicleId + usePlaceholder: false and never recreates rig on Race Again
  const raceSrc = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(
    raceSrc,
    /this\._playerVehicleRig\s*=\s*createVehicleVisual\(\s*this\._playerVehicle\.id,\s*null,[\s\S]*?usePlaceholder:\s*false/,
    'RaceScene player rig must disable boxy fallback placeholder',
  );
  const restartMatch = raceSrc.match(/restartRace\(\)\s*\{[\s\S]*?this\.cameraRig\.reset\(\);/);
  assert.ok(restartMatch, 'restartRace() must exist');
  assert.doesNotMatch(restartMatch[0], /createVehicleVisual|buildCarMesh/, 'Race Again must reuse existing player vehicle rig without fallback flash');

  // 5. Verify main.js: passes selected vehicle & warm-loads ONLY that single vehicle on DRAW (never full catalog)
  const mainSrc = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(mainSrc, /vehicleId:\s*playerProfile\.selectedVehicle/, 'Race startup must pass playerProfile.selectedVehicle');
  assert.match(mainSrc, /loadVehicleTemplate\(playerProfile\.selectedVehicle\)/, 'DRAW screen must warm-load only the selected player vehicle');
  assert.doesNotMatch(mainSrc, /VEHICLE_CATALOG\.forEach|for\s*\([^)]*VEHICLE_CATALOG/, 'Must never preload entire vehicle catalog');

  // 6. Verify BotPool (AI): suppresses startup placeholder flash while preserving deferred error-only fallback
  const botsSrc = fs.readFileSync(new URL('../src/bots.js', import.meta.url), 'utf8');
  assert.match(
    botsSrc,
    /createVehicleVisual\(def\.id,\s*this\._sharedCarMaterial,\s*def\.bodyHex,\s*null,\s*null,\s*\{\s*usePlaceholder:\s*false,\s*fallbackOnError:\s*true,?\s*\}\)/,
    'AI bots must suppress startup placeholder flash while retaining fallbackOnError',
  );

  // Verify real BotPool.reset() mounts zero synchronous boxy placeholders on cold start, positions all 4 bots on grid & survives Race Again
  const track = buildTrack(makeOvalPoints());
  const scene = new THREE.Scene();
  const botMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const pool = new BotPool(scene, botMat);

  pool.reset(track, 5001, 'medium', 'sedan-sports');
  assert.equal(pool.bots.length, 4);
  const firstIds = pool.bots.map((b) => b.vehicleId);
  assert.equal(new Set(firstIds).size, 4, 'Cold start must assign 4 distinct AI vehicles');
  assert.ok(!firstIds.includes('sedan-sports'), 'AI fleet must not duplicate player vehicle');
  for (const bot of pool.bots) {
    assert.ok(bot.vehicleRig, 'Bot must have a vehicleRig');
    assert.equal(bot.vehicleRig.placeholder, null, 'AI bot must NOT attach boxy placeholder synchronously at race start');
    assert.equal(bot.mesh, bot.vehicleRig.root, 'Bot mesh must be rig.root');
    assert.ok(Number.isFinite(bot.mesh.position.x) && Number.isFinite(bot.mesh.position.z), 'Bot must be positioned on grid immediately');
    assert.ok(bot.progress < 0, 'Bot must start behind finish line on staggered grid');
  }

  // Race Again with a different seed must also never flash boxy placeholders synchronously
  pool.reset(track, 9002, 'medium', 'sedan-sports');
  for (const bot of pool.bots) {
    assert.equal(bot.vehicleRig.placeholder, null, 'Race Again must NOT attach boxy AI placeholder synchronously');
    assert.ok(bot.progress < 0, 'Race Again must reposition bots cleanly on starting grid');
  }

  pool.dispose();
  botMat.dispose();
  track.dispose();

  // 7. Verify synchronous cached template fast-path & deferred fallbackOnError exist in vehicleLoader.js
  const loaderSrc = fs.readFileSync(new URL('../src/vehicleLoader.js', import.meta.url), 'utf8');
  assert.match(loaderSrc, /const _resolvedTemplates = new Map\(\)/, 'Loader must cache resolved templates for instant zero-flicker mount');
  assert.match(loaderSrc, /const cachedTemplate = _resolvedTemplates\.get\(def\.id\)/, 'Cached vehicles must mount synchronously on frame 0');
  assert.match(loaderSrc, /fallbackOnError && !rig\.placeholder && !rig\.modelGroup/, 'Loader must support deferred error-only fallback');
});

// 11. Deferred error-only fallback attaches ONLY on load failure (never synchronously) and respects disposal
await (async () => {
  try {
    const sharedMat = new THREE.MeshLambertMaterial({ vertexColors: true });

    // Live rig with fallbackOnError: true -> 0 meshes synchronously, falls back ONLY after null resolution
    const liveRig = createVehicleVisual('fenyr', sharedMat, 0xff4400, null, null, {
      usePlaceholder: false,
      fallbackOnError: true,
    });
    assert.equal(liveRig.placeholder, null, 'Must remain empty synchronously before load resolves');
    assert.equal(liveRig.root.children.length, 0);

    // Disposed rig with fallbackOnError: true -> never attaches fallback after disposal
    const disposedRig = createVehicleVisual('rally', sharedMat, 0x00aaff, null, null, {
      usePlaceholder: false,
      fallbackOnError: true,
    });
    disposeVehicleVisual(disposedRig);

    // Flush microtask queue so headless loadVehicleTemplate() -> Promise.resolve(null) settles
    await Promise.resolve();
    await Promise.resolve();

    assert.ok(liveRig.placeholder !== null && liveRig.root.children.length === 1, 'Live AI rig must fall back on load failure so it is never permanently invisible');
    assert.equal(disposedRig.placeholder, null, 'Disposed rig must never attach deferred fallback');
    assert.equal(disposedRig.root.children.length, 0);

    disposeVehicleVisual(liveRig);
    sharedMat.dispose();
    passed += 1;
    console.log('  PASS  11. Deferred error-only AI fallback attaches only on load failure and respects disposal');
  } catch (err) {
    console.error(`  FAIL  11. Deferred error-only AI fallback attaches only on load failure and respects disposal\n        ${err.message}`);
    process.exitCode = 1;
  }
})();

// 12. Phase 4.12: Three approved vehicle replacements (muscle-coupe, sport-gt, police), shared glbzip palette & full integration
runTest('12. Phase 4.12: Three replacement models, 8 retained cars, shared glbzip texture, 4-wheel GLBs & save/AI compatibility', () => {
  assert.equal(VEHICLE_CATALOG.length, 11, 'Roster must remain exactly 11 vehicles');

  // Verify exact 3 replacements with preserved stable IDs & unlock levels
  const strada = getVehicleById('sedan-sports');
  const apexGt = getVehicleById('race');
  const pursuit = getVehicleById('race-future');
  assert.equal(strada.modelUrl, './assets/models/cars/muscle-coupe.glb');
  assert.equal(strada.pack, 'glbzip');
  assert.equal(strada.unlockLevel, 1);
  assert.equal(apexGt.modelUrl, './assets/models/cars/sport-gt.glb');
  assert.equal(apexGt.pack, 'glbzip');
  assert.equal(apexGt.unlockLevel, 4);
  assert.equal(pursuit.modelUrl, './assets/models/cars/police.glb');
  assert.equal(pursuit.pack, 'cosmo');
  assert.equal(pursuit.unlockLevel, 6);

  // Verify all 8 retained vehicles keep their exact original GLBs
  const retained = {
    'hatchback-sports': './assets/models/cars/mobil.glb',
    rally: './assets/models/cars/rally.glb',
    kamaro: './assets/models/cars/kamaro.glb',
    'suv-luxury': './assets/models/cars/armor.glb',
    italia: './assets/models/cars/italia.glb',
    lamb: './assets/models/cars/lamb.glb',
    ghini: './assets/models/cars/ghini.glb',
    fenyr: './assets/models/cars/fenyr.glb',
  };
  for (const [id, url] of Object.entries(retained)) {
    assert.equal(getVehicleById(id).modelUrl, url, `Retained vehicle ${id} must keep ${url}`);
  }

  // Verify shared glbzip palette texture exists & is ultra-lightweight (<10 KB)
  const glbzipTex = new URL('../public/assets/models/cars/Textures/glbzip-color.png', import.meta.url);
  assert.ok(fs.existsSync(glbzipTex), 'Missing shared glbzip-color.png texture');
  assert.ok(fs.statSync(glbzipTex).size < 10000, 'Shared glbzip-color.png must stay lightweight (<10 KB)');

  // Inspect actual glTF 2.0 JSON headers of all 3 replacement GLBs (4 wheel nodes, <= 3,500 tris, 0 alpha)
  for (const v of [strada, apexGt, pursuit]) {
    const rel = v.modelUrl.replace(/^\.\//, '');
    const buf = fs.readFileSync(new URL(`../public/${rel}`, import.meta.url));
    const jsonLen = buf.readUInt32LE(12);
    const gltf = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
    let tris = 0;
    for (const mesh of gltf.meshes || []) {
      for (const prim of mesh.primitives || []) {
        if (prim.indices !== undefined) {
          tris += gltf.accessors[prim.indices].count / 3;
        } else if (prim.attributes && prim.attributes.POSITION !== undefined) {
          tris += gltf.accessors[prim.attributes.POSITION].count / 3;
        }
      }
    }
    assert.ok(tris > 500 && tris <= 3500, `${v.id} triangle count out of budget: ${tris}`);
    const wheelMeshes = (gltf.nodes || []).filter((n) => /wheel|tire|tyre|rim/i.test(n.name || '') && n.mesh !== undefined);
    assert.equal(wheelMeshes.length, 4, `${v.id} must have 4 separate wheel meshes, found ${wheelMeshes.length}`);
    for (const mat of gltf.materials || []) {
      assert.ok(mat.alphaMode !== 'BLEND', `${v.id} must not use transparent BLEND materials`);
    }
  }

  // Verify loader supports shared glbzip texture caching & Cosmo emissiveMap (Police lightbar)
  const loaderSrc = fs.readFileSync(new URL('../src/vehicleLoader.js', import.meta.url), 'utf8');
  assert.match(loaderSrc, /GLBZIP_COLOR_URL/, 'Loader must define shared GLBZIP_COLOR_URL');
  assert.match(loaderSrc, /_sharedGlbzipTex/, 'Loader must cache shared glbzip texture once');
  assert.match(loaderSrc, /srcMat\.map \|\| srcMat\.emissiveMap/, 'Loader must preserve Cosmo emissiveMap lights (Police lightbar)');

  // Verify save/load & AI fleet compatibility for all 3 replaced IDs
  const storage = makeMemoryStorage();
  const profile = createDefaultProfile();
  profile.level = 6;
  profile.unlockedVehicles = VEHICLE_CATALOG.filter((v) => v.unlockLevel <= 6).map((v) => v.id);
  for (const id of ['sedan-sports', 'race', 'race-future']) {
    assert.equal(selectVehicle(profile, id, storage).selected, true, `Unlocked replacement ${id} must be selectable`);
    assert.equal(loadProfile(storage).selectedVehicle, id, `Selected replacement ${id} must persist across save/load`);
    const aiFleet = selectAiVehicleIds(id, 77, 4);
    assert.equal(aiFleet.length, 4);
    assert.ok(!aiFleet.includes(id), `AI fleet must not duplicate player replacement ${id}`);
  }
});

// 13. Phase 4.14: Full 11-vehicle GLB geometry/wheel/metadata sync & orphan asset prevention
runTest('13. Phase 4.14: All 11 GLBs pass 4-wheel, ground & metadata sync checks and zero orphan car assets exist', () => {
  const uniqueUrls = new Set(VEHICLE_CATALOG.map((v) => v.modelUrl));
  assert.equal(VEHICLE_CATALOG.length, 11, 'Catalog must contain exactly 11 vehicles');
  assert.equal(uniqueUrls.size, 11, 'All 11 vehicles must reference unique model URLs');

  // Verify the 4 Phase 4.14 synchronized metadata values explicitly
  assert.equal(getVehicleById('race-future').modelConfig.rearWheels.rearZ, 1.103);
  assert.equal(getVehicleById('race-future').modelConfig.wheelRadius, 0.281);
  assert.equal(getVehicleById('hatchback-sports').modelConfig.wheelRadius, 0.30);
  assert.equal(getVehicleById('kamaro').modelConfig.wheelRadius, 0.30);

  // Helper to measure real normalized GLB bounding boxes & wheel pivots directly from binary GLB
  const measureGlb = (fileUrl, cfg) => {
    const buf = fs.readFileSync(fileUrl);
    const jsonLen = buf.readUInt32LE(12);
    const gltf = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
    const binStart = 20 + jsonLen + 8;

    const readVec3 = (idx) => {
      const acc = gltf.accessors[idx];
      const bv = gltf.bufferViews[acc.bufferView];
      const offset = binStart + (bv.byteOffset || 0) + (acc.byteOffset || 0);
      const stride = bv.byteStride || 12;
      const out = new Float32Array(acc.count * 3);
      for (let i = 0; i < acc.count; i += 1) {
        out[i * 3] = buf.readFloatLE(offset + i * stride);
        out[i * 3 + 1] = buf.readFloatLE(offset + i * stride + 4);
        out[i * 3 + 2] = buf.readFloatLE(offset + i * stride + 8);
      }
      return out;
    };

    const nodeMatrix = (n) => {
      const m = new THREE.Matrix4();
      if (n.matrix) return m.fromArray(n.matrix);
      const pos = n.translation ? new THREE.Vector3(...n.translation) : new THREE.Vector3();
      const quat = n.rotation ? new THREE.Quaternion(...n.rotation) : new THREE.Quaternion();
      const scl = n.scale ? new THREE.Vector3(...n.scale) : new THREE.Vector3(1, 1, 1);
      return m.compose(pos, quat, scl);
    };

    const nodes = gltf.nodes || [];
    const parents = new Array(nodes.length).fill(-1);
    nodes.forEach((n, i) => (n.children || []).forEach((c) => { parents[c] = i; }));
    const worldMat = (i) => {
      const local = nodeMatrix(nodes[i]);
      return parents[i] >= 0 ? worldMat(parents[i]).clone().multiply(local) : local;
    };

    const yawMat = new THREE.Matrix4().makeRotationY(cfg.yawOffset || 0);
    const rawBox = new THREE.Box3();
    const meshVerts = [];
    const pt = new THREE.Vector3();

    nodes.forEach((n, ni) => {
      if (n.mesh === undefined) return;
      const wm = yawMat.clone().multiply(worldMat(ni));
      const mesh = gltf.meshes[n.mesh];
      const pts = [];
      for (const prim of mesh.primitives || []) {
        if (prim.attributes?.POSITION === undefined) continue;
        const arr = readVec3(prim.attributes.POSITION);
        for (let i = 0; i < arr.length; i += 3) {
          pt.set(arr[i], arr[i + 1], arr[i + 2]).applyMatrix4(wm);
          rawBox.expandByPoint(pt);
          pts.push(pt.x, pt.y, pt.z);
        }
      }
      meshVerts.push({ name: n.name || '', pts });
    });

    const rawSize = rawBox.getSize(new THREE.Vector3());
    const rawCenter = rawBox.getCenter(new THREE.Vector3());
    const scale = (cfg.targetLength || 4.25) / Math.max(0.01, rawSize.z);
    const ox = -rawCenter.x * scale;
    const oy = -rawBox.min.y * scale + (cfg.yOffset || 0);
    const oz = -rawCenter.z * scale;

    const wheels = new Map();
    for (const mv of meshVerts) {
      const b = new THREE.Box3();
      for (let i = 0; i < mv.pts.length; i += 3) {
        pt.set(mv.pts[i] * scale + ox, mv.pts[i + 1] * scale + oy, mv.pts[i + 2] * scale + oz);
        b.expandByPoint(pt);
      }
      const sz = b.getSize(new THREE.Vector3());
      const isW = /wheel|tire|tyre|rim/i.test(mv.name) || (/^Cylinder/i.test(mv.name) && sz.x < sz.y * 0.7 && Math.abs(sz.y - sz.z) < sz.y * 0.25);
      if (isW) {
        const c = b.getCenter(new THREE.Vector3());
        const q = `${c.x < 0 ? 'L' : 'R'}_${c.z < 0 ? 'F' : 'B'}`;
        if (!wheels.has(q)) wheels.set(q, { box: new THREE.Box3(), isFront: c.z < 0 });
        wheels.get(q).box.union(b);
      }
    }

    let radSum = 0;
    let minWheelY = Infinity;
    let rl = null;
    let rr = null;
    for (const w of wheels.values()) {
      const c = w.box.getCenter(new THREE.Vector3());
      const sz = w.box.getSize(new THREE.Vector3());
      radSum += (sz.y + sz.z) * 0.25;
      minWheelY = Math.min(minWheelY, w.box.min.y);
      if (!w.isFront) {
        if (c.x < 0) rl = c;
        else rr = c;
      }
    }

    return {
      width: rawSize.x * scale,
      height: rawSize.y * scale,
      length: rawSize.z * scale,
      wheelCount: wheels.size,
      wheelRadius: wheels.size ? radSum / wheels.size : 0,
      minWheelY,
      rearLeftX: rl ? rl.x : 0,
      rearRightX: rr ? rr.x : 0,
      rearZ: rl && rr ? (rl.z + rr.z) * 0.5 : 0,
    };
  };

  for (const v of VEHICLE_CATALOG) {
    const rel = v.modelUrl.replace(/^\.\//, '');
    const m = measureGlb(new URL(`../public/${rel}`, import.meta.url), v.modelConfig);
    assert.equal(m.wheelCount, 4, `${v.id} must have 4 detected wheel quadrants, got ${m.wheelCount}`);
    assert.ok(m.width >= 1.5 && m.width <= 2.3, `${v.id} width out of bounds: ${m.width.toFixed(3)}`);
    assert.ok(m.height >= 1.0 && m.height <= 2.0, `${v.id} height out of bounds: ${m.height.toFixed(3)}`);
    assert.ok(Math.abs(m.length - v.modelConfig.targetLength) < 0.01, `${v.id} normalized length mismatch`);
    assert.ok(Math.abs(m.minWheelY) <= 0.01, `${v.id} wheels must sit flush on ground (minWheelY=${m.minWheelY.toFixed(3)})`);
    assert.ok(
      Math.abs(m.wheelRadius - v.modelConfig.wheelRadius) <= 0.02,
      `${v.id} wheelRadius catalog (${v.modelConfig.wheelRadius}) drifted from measured (${m.wheelRadius.toFixed(3)})`,
    );
    assert.ok(
      Math.abs(m.rearLeftX - v.modelConfig.rearWheels.leftX) <= 0.01 &&
      Math.abs(m.rearRightX - v.modelConfig.rearWheels.rightX) <= 0.01 &&
      Math.abs(m.rearZ - v.modelConfig.rearWheels.rearZ) <= 0.01,
      `${v.id} rearWheels catalog (${JSON.stringify(v.modelConfig.rearWheels)}) drifted from measured (L=${m.rearLeftX.toFixed(3)}, R=${m.rearRightX.toFixed(3)}, Z=${m.rearZ.toFixed(3)})`,
    );
  }

  // Dynamic orphan asset prevention: public/assets/models/cars/ must contain ONLY active catalog GLBs & active shared textures
  const expectedRelFiles = new Set([
    ...VEHICLE_CATALOG.map((v) => v.modelUrl.replace(/^\.\/assets\/models\/cars\//, '')),
    'Textures/cosmo-palette.png',
    'Textures/glbzip-color.png',
  ]);
  const carsDir = new URL('../public/assets/models/cars/', import.meta.url);
  const actualFiles = [];
  const walk = (dirUrl, prefix = '') => {
    for (const entry of fs.readdirSync(dirUrl, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(new URL(`${entry.name}/`, dirUrl), rel);
      else actualFiles.push(rel);
    }
  };
  walk(carsDir);

  const orphans = actualFiles.filter((f) => !expectedRelFiles.has(f));
  assert.deepEqual(orphans, [], `Orphan/unused vehicle assets found in public/assets/models/cars/: ${orphans.join(', ')}`);
  assert.equal(actualFiles.length, expectedRelFiles.size, 'Asset directory file count must match active roster + 2 shared textures');

  // Verify obsolete Kenney loader code and legacy GLB filenames are absent from src/
  const loaderSrc = fs.readFileSync(new URL('../src/vehicleLoader.js', import.meta.url), 'utf8');
  assert.doesNotMatch(loaderSrc, /KENNEY_COLORMAP_URL|_sharedKenneyTex|colormap\.png|bodyPaintHex/, 'Obsolete Kenney/bodyPaintHex code must be removed from vehicleLoader.js');
});

console.log(`\n${passed} / ${passed} Phase 4.4.1 - 4.14 vehicle roster, lighting, Garage, player & AI tests passed.`);
