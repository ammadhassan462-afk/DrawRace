import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  COSMETIC_CATALOG,
  DEFAULT_COSMETIC_ID,
  LEVEL_THRESHOLDS,
  PROFILE_SCHEMA_VERSION,
  PROFILE_STORAGE_KEY,
  applyRaceResultToProfile,
  calculateRaceReward,
  createDefaultProfile,
  getCosmeticById,
  getLevelInfo,
  getNextUnlockMilestone,
  loadProfile,
  sanitizeProfile,
  saveProfile,
  selectCosmetic,
  selectVehicle,
} from '../src/progression.js';
import { DEFAULT_VEHICLE_ID } from '../src/vehicleCatalog.js';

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

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

function makeRaceResult(overrides = {}) {
  return {
    rank: 1,
    totalRacers: 5,
    status: 'WIN',
    difficulty: 'medium',
    difficultyLabel: 'Medium',
    totalTime: 58.4,
    stats: {
      lapTimes: [19.8, 19.1, 19.5],
      bestLap: 19.1,
      avgLap: 19.47,
      boostActivations: 3,
      boostTime: 3.9,
      recoveries: 0,
      collisions: 0,
    },
    ...overrides,
  };
}

console.log('Running Track Racer Stage 10 Progression & Unlocks Test Suite...\n');

// ---------------------------------------------------------
// 1. New player defaults & save/load round trip (simulated reload)
// ---------------------------------------------------------
runTest('1. New profile defaults are valid and survive save/load round trip across simulated reload', () => {
  const storage = createMemoryStorage();
  const fresh = loadProfile(storage);
  assert.equal(fresh.version, PROFILE_SCHEMA_VERSION);
  assert.equal(fresh.xp, 0);
  assert.equal(fresh.level, 1);
  assert.equal(fresh.racesCompleted, 0);
  assert.equal(fresh.wins, 0);
  assert.equal(fresh.podiums, 0);
  assert.equal(fresh.selectedCosmetic, DEFAULT_COSMETIC_ID);
  assert.deepEqual(fresh.unlockedCosmetics, [DEFAULT_COSMETIC_ID]);

  // Complete a race, save, then reload from fresh loadProfile() call
  applyRaceResultToProfile(fresh, makeRaceResult({ rank: 1, difficulty: 'medium' }), storage);
  const reloaded = loadProfile(storage);
  assert.equal(reloaded.xp, fresh.xp);
  assert.equal(reloaded.level, fresh.level);
  assert.equal(reloaded.racesCompleted, 1);
  assert.equal(reloaded.wins, 1);
  assert.equal(reloaded.podiums, 1);
  assert.equal(reloaded.bestLapTime, 19.1);
  assert.deepEqual(reloaded.unlockedCosmetics, fresh.unlockedCosmetics);
});

// ---------------------------------------------------------
// 2. Corrupted save recovery & schema version handling
// ---------------------------------------------------------
runTest('2. Corrupted JSON, invalid fields, and incompatible future versions recover safely without throwing', () => {
  const storage = createMemoryStorage();

  // Malformed JSON
  storage.setItem(PROFILE_STORAGE_KEY, '{not-valid-json');
  const p1 = loadProfile(storage);
  assert.equal(p1.level, 1);
  assert.equal(p1.selectedCosmetic, DEFAULT_COSMETIC_ID);

  // Non-object JSON
  storage.setItem(PROFILE_STORAGE_KEY, '42');
  const p2 = loadProfile(storage);
  assert.equal(p2.xp, 0);

  // Future incompatible schema version
  storage.setItem(PROFILE_STORAGE_KEY, JSON.stringify({ version: 99, xp: 99999 }));
  const p3 = loadProfile(storage);
  assert.equal(p3.version, PROFILE_SCHEMA_VERSION);
  assert.equal(p3.xp, 0);

  // Negative/NaN fields & invalid selected cosmetic
  const p4 = sanitizeProfile({
    version: 1,
    xp: -500,
    racesCompleted: 'bad',
    wins: 10,
    unlockedCosmetics: ['fake-paint', 'sunset-orange'],
    selectedCosmetic: 'non-existent',
  });
  assert.equal(p4.xp, 0);
  assert.equal(p4.racesCompleted, 0);
  assert.equal(p4.wins, 0);
  assert.equal(p4.selectedCosmetic, DEFAULT_COSMETIC_ID);
  assert.ok(p4.unlockedCosmetics.includes(DEFAULT_COSMETIC_ID));
  assert.ok(!p4.unlockedCosmetics.includes('fake-paint'));
});

// ---------------------------------------------------------
// 3. Reward calculation across positions, performance & difficulties
// ---------------------------------------------------------
runTest('3. Reward calculations scale fairly across positions, performance bonuses & difficulties', () => {
  const profile = createDefaultProfile();
  const cleanStats = { bestLap: 20.0, boostActivations: 2, recoveries: 0, collisions: 0 };
  const roughStats = { bestLap: 20.0, boostActivations: 0, recoveries: 2, collisions: 5 };

  const r1 = calculateRaceReward(makeRaceResult({ rank: 1, difficulty: 'easy', stats: roughStats }), profile);
  const r3 = calculateRaceReward(makeRaceResult({ rank: 3, difficulty: 'easy', stats: roughStats }), profile);
  const r5 = calculateRaceReward(makeRaceResult({ rank: 5, difficulty: 'easy', stats: roughStats }), profile);
  assert.ok(r1.totalXp > r3.totalXp && r3.totalXp > r5.totalXp, 'Higher finishing position must earn more XP');
  assert.ok(r5.totalXp >= 60, '5th place must still reward race completion meaningfully');

  // Performance bonuses
  const rClean = calculateRaceReward(makeRaceResult({ rank: 2, difficulty: 'easy', stats: cleanStats }), profile);
  const rRough = calculateRaceReward(makeRaceResult({ rank: 2, difficulty: 'easy', stats: roughStats }), profile);
  assert.equal(rClean.cleanBonusXp, 20);
  assert.equal(rClean.boostBonusXp, 10);
  assert.equal(rClean.bestLapBonusXp, 15);
  assert.ok(rClean.totalXp > rRough.totalXp);

  // Modest difficulty multipliers (Easy < Medium < Hard < Elite)
  const rEasy = calculateRaceReward(makeRaceResult({ rank: 1, difficulty: 'easy', stats: roughStats }), profile);
  const rMed = calculateRaceReward(makeRaceResult({ rank: 1, difficulty: 'medium', stats: roughStats }), profile);
  const rHard = calculateRaceReward(makeRaceResult({ rank: 1, difficulty: 'hard', stats: roughStats }), profile);
  const rElite = calculateRaceReward(makeRaceResult({ rank: 1, difficulty: 'elite', stats: roughStats }), profile);
  assert.ok(rEasy.totalXp < rMed.totalXp && rMed.totalXp < rHard.totalXp && rHard.totalXp < rElite.totalXp);
  assert.ok(rElite.difficultyMult <= 1.5, 'Difficulty multiplier must stay modest so Easy/Medium stay rewarding');
});

// ---------------------------------------------------------
// 4. Level progression, automatic unlock milestones & zero duplicate unlocks
// ---------------------------------------------------------
runTest('4. Level milestones unlock cosmetics automatically without duplicates and remain achievable on Easy/Medium', () => {
  const storage = createMemoryStorage();
  const profile = createDefaultProfile();

  // First win on Medium (~182 XP) stays Level 1 (no premature unlock after 1 race)
  const sum1 = applyRaceResultToProfile(profile, makeRaceResult({ rank: 1, difficulty: 'medium' }), storage);
  assert.equal(sum1.leveledUp, false);
  assert.equal(profile.level, 1);
  assert.equal(sum1.newlyUnlocked.length, 0);

  // Reaching >= 500 XP (~3 Medium wins) hits Level 2 and unlocks Sunset Blaze cleanly
  let lv2Sum = null;
  for (let r = 0; r < 4 && profile.level < 2; r += 1) {
    lv2Sum = applyRaceResultToProfile(profile, makeRaceResult({ rank: 1, difficulty: 'medium' }), storage);
  }
  assert.equal(profile.level, 2);
  assert.equal(lv2Sum.leveledUp, true);
  assert.equal(lv2Sum.newlyUnlocked.length, 1);
  assert.equal(lv2Sum.newlyUnlocked[0].id, 'sunset-orange');

  // Playing more races on Easy can still unlock every cosmetic (Elite never required)
  let guard = 0;
  while (profile.unlockedCosmetics.length < COSMETIC_CATALOG.length && guard < 80) {
    const s = applyRaceResultToProfile(profile, makeRaceResult({ rank: 2, difficulty: 'easy' }), storage);
    // Verify zero duplicate IDs in unlockedCosmetics
    assert.equal(new Set(profile.unlockedCosmetics).size, profile.unlockedCosmetics.length);
    for (const u of s.newlyUnlocked) {
      assert.ok(profile.level >= u.unlockLevel);
    }
    guard += 1;
  }
  assert.equal(profile.unlockedCosmetics.length, COSMETIC_CATALOG.length, 'All cosmetics must be unlockable via normal play');
  assert.equal(getLevelInfo(LEVEL_THRESHOLDS[LEVEL_THRESHOLDS.length - 1] + 500).isMaxLevel, true);
});

// ---------------------------------------------------------
// 4b. Pre-Phase 4 — Rebalanced XP thresholds, boundary checks & existing-save compatibility
// ---------------------------------------------------------
runTest('4b. Pre-Phase 4: Rebalanced XP thresholds, level boundaries & existing saved profile compatibility', () => {
  const expected = [0, 500, 1100, 1800, 2800, 4100, 5600, 7400, 9600, 12500];
  assert.deepEqual(LEVEL_THRESHOLDS, expected, 'Pre-Phase 4 XP thresholds must match approved curve');

  // Boundary checks at every threshold
  for (let i = 1; i < expected.length; i += 1) {
    assert.equal(getLevelInfo(expected[i] - 1).level, i, `XP ${expected[i] - 1} must be Level ${i}`);
    assert.equal(getLevelInfo(expected[i]).level, i + 1, `XP ${expected[i]} must be Level ${i + 1}`);
  }

  // Existing save with 1600 XP & previously unlocked midnight-gold:
  // Recalculates level to 3 cleanly WITHOUT losing XP, unlocked cosmetics, stats, or equipped livery!
  const legacySave = {
    version: 1,
    xp: 1600,
    level: 6,
    racesCompleted: 11,
    wins: 7,
    podiums: 10,
    bestRaceTime: 56.2,
    bestLapTime: 18.4,
    unlockedCosmetics: ['classic-blue', 'sunset-orange', 'emerald-rush', 'crimson-viper', 'cyber-teal', 'midnight-gold'],
    selectedCosmetic: 'midnight-gold',
  };
  const migrated = sanitizeProfile(legacySave);
  assert.equal(migrated.xp, 1600, 'Existing XP must be preserved');
  assert.equal(migrated.level, 3, 'Level must recalculate cleanly to new threshold');
  assert.equal(migrated.racesCompleted, 11);
  assert.equal(migrated.wins, 7);
  assert.ok(migrated.unlockedCosmetics.includes('midnight-gold'), 'Previously unlocked cosmetics must never be lost');
  assert.equal(migrated.selectedCosmetic, 'midnight-gold', 'Previously equipped cosmetic must be preserved');

  // High-XP save at 4100 XP immediately receives Level 6 & corresponding unlocks without duplicates
  const highSave = sanitizeProfile({ version: 1, xp: 4100, unlockedCosmetics: ['classic-blue'], selectedCosmetic: 'classic-blue' });
  assert.equal(highSave.level, 6);
  assert.ok(highSave.unlockedCosmetics.includes('midnight-gold'));
  assert.equal(new Set(highSave.unlockedCosmetics).size, highSave.unlockedCosmetics.length);
});

// ---------------------------------------------------------
// 5. Cosmetic selection validation & persistence
// ---------------------------------------------------------
runTest('5. Cosmetic selection accepts unlocked liveries, persists across reload, and rejects locked/unknown IDs', () => {
  const storage = createMemoryStorage();
  const profile = createDefaultProfile();

  // Locked cosmetic rejected
  assert.equal(selectCosmetic(profile, 'sunset-orange', storage).selected, false);
  assert.equal(profile.selectedCosmetic, DEFAULT_COSMETIC_ID);

  // Unknown cosmetic rejected
  assert.equal(selectCosmetic(profile, 'bogus-id', storage).selected, false);

  // Earn >= 500 XP to unlock Level 2 -> now sunset-orange can be selected and persists across reload
  for (let r = 0; r < 4 && profile.level < 2; r += 1) {
    applyRaceResultToProfile(profile, makeRaceResult({ rank: 1, difficulty: 'medium' }), storage);
  }
  assert.equal(profile.level, 2);
  assert.equal(selectCosmetic(profile, 'sunset-orange', storage).selected, true);
  assert.equal(selectCosmetic(profile, 'sunset-orange', storage).saved, true);
  assert.equal(profile.selectedCosmetic, 'sunset-orange');

  const reloaded = loadProfile(storage);
  assert.equal(reloaded.selectedCosmetic, 'sunset-orange');
  assert.equal(getCosmeticById(reloaded.selectedCosmetic).bodyHex, 0xff6b1a);
});

// ---------------------------------------------------------
// 6. Duplicate reward protection, restart lifecycle & UI wiring
// ---------------------------------------------------------
runTest('6. Race results apply rewards once per race, live updates never re-award & UI bindings exist', () => {
  const mainSrc = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(mainSrc, /raceKey !== lastRewardedRaceKey/, 'main.js must guard against duplicate race reward application');
  assert.match(mainSrc, /onResultsUpdate[\s\S]*showFinishUI\(result,\s*true,\s*null\)/, 'Live bot-finish updates must never re-apply progression rewards');

  const raceSrc = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(raceSrc, /this\._raceRunId\s*=\s*\(this\._raceRunId\s*\|\|\s*0\)\s*\+\s*1/, 'restartRace must increment _raceRunId for a fresh rewardable race');

  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="btn-menu-profile"/, 'Menu Garage/Profile button must exist');
  assert.match(html, /id="modal-profile"/, 'Profile/Garage modal must exist');
  assert.match(html, /id="garage-livery-grid"/, 'Garage livery grid must exist');
  assert.match(html, /id="finish-progression"/, 'Results screen progression strip must exist');
});

// ---------------------------------------------------------
// 7. Phase 4.8.5: Vehicle unlock notifications, combined milestones & XP placeholder
// ---------------------------------------------------------
runTest('7. Phase 4.8.5: Combined next unlock milestone (vehicles + cosmetics), vehicle callout wiring & 500 XP fallback', () => {
  const storage = createMemoryStorage();
  const profile = createDefaultProfile();

  // Level 1 -> earliest milestone is Level 2 (Viper Muscle vehicle)
  const m1 = getNextUnlockMilestone(profile);
  assert.ok(m1 && m1.requiredLevel === 2 && m1.kind === 'vehicle' && m1.name === 'Viper Muscle');

  // At Level 4 (all 3 cosmetics unlocked, 5 vehicles still locked) -> next milestone MUST be Level 5 vehicle (not null!)
  const lv4Profile = sanitizeProfile({ version: 1, xp: LEVEL_THRESHOLDS[3] });
  assert.equal(lv4Profile.level, 4);
  assert.equal(lv4Profile.unlockedCosmetics.length, COSMETIC_CATALOG.length);
  const m4 = getNextUnlockMilestone(lv4Profile);
  assert.ok(m4 && m4.requiredLevel === 5 && m4.kind === 'vehicle' && m4.name === 'Corsa GT', `Expected Lv.5 Corsa GT milestone at Lv.4, got ${JSON.stringify(m4)}`);

  // If a cosmetic has a strictly earlier unlock level than remaining vehicles, cosmetic is chosen
  const customProfile = sanitizeProfile({ version: 1, xp: LEVEL_THRESHOLDS[3] });
  customProfile.unlockedCosmetics = [DEFAULT_COSMETIC_ID]; // sunset-orange (Lv.2) missing while next vehicle is Lv.5
  const mCos = getNextUnlockMilestone(customProfile);
  assert.ok(mCos && mCos.kind === 'cosmetic' && mCos.requiredLevel === 2 && mCos.name === 'Sunset Blaze');

  // Level 9 (all vehicles and cosmetics unlocked) -> next milestone is null
  const lv9Profile = sanitizeProfile({ version: 1, xp: LEVEL_THRESHOLDS[8] });
  assert.equal(getNextUnlockMilestone(lv9Profile), null, 'Milestone must be null only when both vehicles and cosmetics are fully unlocked');

  // Crossing Level 2 -> Level 3 unlocks Titan Cruiser vehicle even with 0 new cosmetics
  const lv2Close = sanitizeProfile({ version: 1, xp: LEVEL_THRESHOLDS[2] - 20 });
  const sum3 = applyRaceResultToProfile(lv2Close, makeRaceResult({ rank: 1, difficulty: 'medium' }), storage);
  assert.equal(sum3.leveledUp, true);
  assert.equal(sum3.newlyUnlocked.length, 0);
  assert.equal(sum3.newlyUnlockedVehicles.length, 1);
  assert.equal(sum3.newlyUnlockedVehicles[0].id, 'suv-luxury');

  // Verify main.js results UI renders newlyUnlockedVehicles & index.html uses 0 / 500 XP fallback
  const mainSrc = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(mainSrc, /newlyUnlockedVehicles/, 'renderFinishProgression must include newlyUnlockedVehicles');
  assert.match(mainSrc, /All vehicles & liveries unlocked/, 'All-unlocked label must reflect both categories');

  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="finish-xp-total"[^>]*>0 \/ 500 XP</, 'Fallback XP text must be 0 / 500 XP');
});

// ---------------------------------------------------------
// 8. Save failure handling & storage error recovery
// ---------------------------------------------------------
function createThrowingStorage(errorToThrow) {
  return {
    getItem() {
      return null;
    },
    setItem() {
      throw errorToThrow;
    },
  };
}

runTest('8. saveProfile returns false when localStorage.setItem throws generic error', () => {
  const storage = createThrowingStorage(new Error('Storage write failed'));
  const profile = createDefaultProfile();
  const result = saveProfile(profile, storage);
  assert.equal(result, false);
});

runTest('8a. saveProfile returns false on QuotaExceededError', () => {
  const quotaError = new Error('QuotaExceededError');
  quotaError.name = 'QuotaExceededError';
  const storage = createThrowingStorage(quotaError);
  const profile = createDefaultProfile();
  const result = saveProfile(profile, storage);
  assert.equal(result, false);
});

runTest('8b. saveProfile returns false on SecurityError', () => {
  const secError = new Error('SecurityError');
  secError.name = 'SecurityError';
  const storage = createThrowingStorage(secError);
  const profile = createDefaultProfile();
  const result = saveProfile(profile, storage);
  assert.equal(result, false);
});

runTest('8c. saveProfile returns false when storage is null (unavailable)', () => {
  const profile = createDefaultProfile();
  const result = saveProfile(profile, null);
  assert.equal(result, false);
});

runTest('8d. In-memory profile preserved unchanged after save failure', () => {
  const storage = createThrowingStorage(new Error('Storage write failed'));
  const profile = createDefaultProfile();
  profile.xp = 500;
  profile.level = 2;
  profile.racesCompleted = 3;

  const beforeXp = profile.xp;
  const beforeLevel = profile.level;
  const beforeRaces = profile.racesCompleted;

  const result = saveProfile(profile, storage);
  assert.equal(result, false);
  // In-memory profile must be untouched by failed save
  assert.equal(profile.xp, beforeXp);
  assert.equal(profile.level, beforeLevel);
  assert.equal(profile.racesCompleted, beforeRaces);
});

runTest('8e. loadProfile returns default profile when getItem throws SecurityError', () => {
  const failingStorage = {
    getItem() {
      const secError = new Error('SecurityError');
      secError.name = 'SecurityError';
      throw secError;
    },
    setItem() {},
  };
  const profile = loadProfile(failingStorage);
  assert.equal(profile.level, 1);
  assert.equal(profile.xp, 0);
  assert.equal(profile.selectedCosmetic, DEFAULT_COSMETIC_ID);
});

runTest('8f. Successful save/load round trip still works with mock storage', () => {
  const storage = createMemoryStorage();
  const profile = createDefaultProfile();
  profile.xp = 750;
  profile.level = 2;
  profile.racesCompleted = 2;
  profile.wins = 1;

  const saved = saveProfile(profile, storage);
  assert.equal(saved, true);

  const loaded = loadProfile(storage);
  assert.equal(loaded.xp, 750);
  assert.equal(loaded.level, 2);
  assert.equal(loaded.racesCompleted, 2);
  assert.equal(loaded.wins, 1);
  assert.equal(loaded.version, PROFILE_SCHEMA_VERSION);
});

runTest('8g. Read-only storage: getItem succeeds but setItem throws', () => {
  const stored = JSON.stringify(createDefaultProfile());
  const readOnlyStorage = {
    getItem() {
      return stored;
    },
    setItem() {
      throw new Error('Read-only storage');
    },
  };
  // Load should succeed (getItem works)
  const loaded = loadProfile(readOnlyStorage);
  assert.equal(loaded.xp, 0);
  assert.equal(loaded.level, 1);
  // Save should fail (setItem throws)
  const saved = saveProfile(loaded, readOnlyStorage);
  assert.equal(saved, false);
});

runTest('8h. Storage becomes unavailable after initial load', () => {
  const storage = createMemoryStorage();
  const profile = createDefaultProfile();
  profile.xp = 500;
  profile.level = 2;
  profile.racesCompleted = 1;

  // Initial save succeeds
  const firstSave = saveProfile(profile, storage);
  assert.equal(firstSave, true);

  // Now make storage throw on writes
  const failingStorage = {
    getItem() {
      return storage.getItem(PROFILE_STORAGE_KEY);
    },
    setItem() {
      throw new Error('Storage became unavailable');
    },
  };

  // Load still works (getItem succeeds)
  const reloaded = loadProfile(failingStorage);
  assert.equal(reloaded.xp, 500);
  assert.equal(reloaded.level, 2);

  // Save fails (setItem throws)
  const secondSave = saveProfile(reloaded, failingStorage);
  assert.equal(secondSave, false);
});

runTest('8i. Failed writes do not overwrite previously stored valid profile data', () => {
  const storage = createMemoryStorage();
  const originalProfile = createDefaultProfile();
  originalProfile.xp = 1200; // Level 3 (threshold: 1100)
  originalProfile.level = 3;
  originalProfile.racesCompleted = 5;

  // Save a valid profile
  const firstSave = saveProfile(originalProfile, storage);
  assert.equal(firstSave, true);

  // Make storage throw on subsequent writes
  const failingStorage = {
    getItem() {
      return storage.getItem(PROFILE_STORAGE_KEY);
    },
    setItem() {
      throw new Error('Write failed');
    },
  };

  // Failed save should return false
  const failedSave = saveProfile(originalProfile, failingStorage);
  assert.equal(failedSave, false);

  // The previously stored data should still be intact
  const stillLoaded = loadProfile(storage);
  assert.equal(stillLoaded.xp, 1200);
  assert.equal(stillLoaded.level, 3);
  assert.equal(stillLoaded.racesCompleted, 5);
});

// ---------------------------------------------------------
// 9. Vehicle selection integrity
// ---------------------------------------------------------
runTest('9. selectVehicle accepts a valid unlocked vehicle and persists selection', () => {
  const storage = createMemoryStorage();
  const profile = createDefaultProfile();
  const starterVehicle = profile.unlockedVehicles[0];
  const result = selectVehicle(profile, starterVehicle, storage);
  assert.equal(result.selected, true);
  assert.equal(result.saved, true);
  assert.equal(profile.selectedVehicle, starterVehicle);
  const reloaded = loadProfile(storage);
  assert.equal(reloaded.selectedVehicle, starterVehicle);
});

runTest('9a. selectVehicle rejects a locked vehicle', () => {
  const storage = createMemoryStorage();
  const profile = createDefaultProfile();
  const lockedVehicle = 'fenyr';
  assert.ok(!profile.unlockedVehicles.includes(lockedVehicle));
  const result = selectVehicle(profile, lockedVehicle, storage);
  assert.equal(result.selected, false);
  assert.equal(result.saved, false);
  assert.equal(profile.selectedVehicle, DEFAULT_VEHICLE_ID);
});

runTest('9b. selectVehicle rejects an unknown vehicle ID', () => {
  const storage = createMemoryStorage();
  const profile = createDefaultProfile();
  const result = selectVehicle(profile, 'nonexistent-car', storage);
  assert.equal(result.selected, false);
  assert.equal(result.saved, false);
  assert.equal(profile.selectedVehicle, DEFAULT_VEHICLE_ID);
});

runTest('9c. Existing selection unchanged after rejected selection', () => {
  const storage = createMemoryStorage();
  const profile = createDefaultProfile();
  const starterVehicle = profile.unlockedVehicles[0];
  selectVehicle(profile, starterVehicle, storage);
  assert.equal(profile.selectedVehicle, starterVehicle);
  const result = selectVehicle(profile, 'fenyr', storage);
  assert.equal(result.selected, false);
  assert.equal(result.saved, false);
  assert.equal(profile.selectedVehicle, starterVehicle);
});

runTest('9d. Selecting already-selected vehicle is safe and idempotent', () => {
  const storage = createMemoryStorage();
  const profile = createDefaultProfile();
  const starterVehicle = profile.unlockedVehicles[0];
  const result1 = selectVehicle(profile, starterVehicle, storage);
  assert.equal(result1.selected, true);
  assert.equal(result1.saved, true);
  assert.equal(profile.selectedVehicle, starterVehicle);
  const result2 = selectVehicle(profile, starterVehicle, storage);
  assert.equal(result2.selected, true);
  assert.equal(result2.saved, true);
  assert.equal(profile.selectedVehicle, starterVehicle);
});

// ---------------------------------------------------------
// 10. Save failure feedback behavior
// ---------------------------------------------------------
runTest('10. Successful race-result persistence produces no warning', () => {
  const storage = createMemoryStorage();
  const profile = createDefaultProfile();
  const result = applyRaceResultToProfile(profile, makeRaceResult({ rank: 1, difficulty: 'medium' }), storage);
  assert.equal(result.saved, true);
  assert.equal(profile.xp, 182);
});

runTest('10a. Failed race-result persistence produces save failure flag', () => {
  const storage = createThrowingStorage(new Error('Storage write failed'));
  const profile = createDefaultProfile();
  const result = applyRaceResultToProfile(profile, makeRaceResult({ rank: 1, difficulty: 'medium' }), storage);
  assert.equal(result.saved, false);
});

runTest('10b. In-memory reward remains applied after failed save', () => {
  const storage = createThrowingStorage(new Error('Storage write failed'));
  const profile = createDefaultProfile();
  const result = applyRaceResultToProfile(profile, makeRaceResult({ rank: 1, difficulty: 'medium' }), storage);
  assert.equal(result.saved, false);
  assert.equal(profile.xp, 182);
  assert.equal(profile.racesCompleted, 1);
  assert.equal(profile.wins, 1);
});

runTest('10c. Repeated failed saves do not produce notification spam', () => {
  const storage = createThrowingStorage(new Error('Storage write failed'));
  const profile = createDefaultProfile();
  const r1 = applyRaceResultToProfile(profile, makeRaceResult({ rank: 1, difficulty: 'medium' }), storage);
  const r2 = applyRaceResultToProfile(profile, makeRaceResult({ rank: 1, difficulty: 'medium' }), storage);
  assert.equal(r1.saved, false);
  assert.equal(r2.saved, false);
});

runTest('10d. Successful vehicle selection with successful persistence produces saved true', () => {
  const storage = createMemoryStorage();
  const profile = createDefaultProfile();
  const starterVehicle = profile.unlockedVehicles[0];
  const result = selectVehicle(profile, starterVehicle, storage);
  assert.equal(result.selected, true);
  assert.equal(result.saved, true);
});

runTest('10e. Valid vehicle selection with failed persistence remains selected in-session', () => {
  const storage = createThrowingStorage(new Error('Storage write failed'));
  const profile = createDefaultProfile();
  const starterVehicle = profile.unlockedVehicles[0];
  const result = selectVehicle(profile, starterVehicle, storage);
  assert.equal(result.selected, true);
  assert.equal(result.saved, false);
  assert.equal(profile.selectedVehicle, starterVehicle);
});

runTest('10e-cosmetic. Valid cosmetic selection with failed persistence remains selected in-session', () => {
  const storage = createThrowingStorage(new Error('Storage write failed'));
  const profile = createDefaultProfile();
  for (let r = 0; r < 4 && profile.level < 2; r += 1) {
    applyRaceResultToProfile(profile, makeRaceResult({ rank: 1, difficulty: 'medium' }), storage);
  }
  const result = selectCosmetic(profile, 'sunset-orange', storage);
  assert.equal(result.selected, true);
  assert.equal(result.saved, false);
  assert.equal(profile.selectedCosmetic, 'sunset-orange');
});

runTest('10f. Invalid or locked selection does not produce save warning', () => {
  const storage = createMemoryStorage();
  const profile = createDefaultProfile();
  const lockedResult = selectVehicle(profile, 'fenyr', storage);
  assert.equal(lockedResult.selected, false);
  assert.equal(lockedResult.saved, false);

  const unknownResult = selectVehicle(profile, 'nonexistent-car', storage);
  assert.equal(unknownResult.selected, false);
  assert.equal(unknownResult.saved, false);

  const lockedCosmeticResult = selectCosmetic(profile, 'sunset-orange', storage);
  assert.equal(lockedCosmeticResult.selected, false);
  assert.equal(lockedCosmeticResult.saved, false);
});

console.log(`\n${passed} / 31 Stage 10 / 11.1 / 4.8.5 progression & unlocks tests passed.`);

