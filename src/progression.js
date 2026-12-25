import { CONFIG } from './config.js';
import { DEFAULT_VEHICLE_ID, VEHICLE_CATALOG } from './vehicleCatalog.js';

export const PROFILE_STORAGE_KEY = 'trackracer:profile';
export const PROFILE_SCHEMA_VERSION = 1;

/**
 * Stage 10 / Pre-Phase 4: Rebalanced 10-level progression curve.
 * Early unlocks take ~3–4 races; higher levels require sustained play across any difficulty.
 */
export const LEVEL_THRESHOLDS = [0, 500, 1100, 1800, 2800, 4100, 5600, 7400, 9600, 12500];
export const MAX_LEVEL = LEVEL_THRESHOLDS.length;

/**
 * Stage 10 / Phase 4.4.2: Curated 3-choice paint liveries (Default Factory + 2 clean tints).
 * Applied consistently across Garage 3D previews and live races without duplicating textures.
 */
export const COSMETIC_CATALOG = [
  {
    id: 'classic-blue',
    name: 'Factory',
    bodyHex: 0x0868f8,
    stripeHex: 0xffffff,
    tintHex: null, // Native factory paint on each GLB car
    colorCss: '#3B82F6',
    stripeCss: '#FFFFFF',
    unlockLevel: 1,
  },
  {
    id: 'sunset-orange',
    name: 'Sunset Blaze',
    bodyHex: 0xff6b1a,
    stripeHex: 0xfff3b0,
    tintHex: 0xffa878, // Warm sunlit amber-orange body tint
    colorCss: '#FF6B1A',
    stripeCss: '#FFF3B0',
    unlockLevel: 2,
  },
  {
    id: 'midnight-gold',
    name: 'Midnight Gold',
    bodyHex: 0x1d2b4a,
    stripeHex: 0xf8c808,
    tintHex: 0x9cb4d8, // Cool midnight steel-blue body tint
    colorCss: '#1D2B4A',
    stripeCss: '#F8C808',
    unlockLevel: 4,
  },
];

export const DEFAULT_COSMETIC_ID = COSMETIC_CATALOG[0].id;

const POSITION_BONUS_XP = [60, 40, 25, 15, 10];

const DIFFICULTY_REWARD_MULT = {
  easy: 1.0,
  medium: 1.1,
  hard: 1.25,
  elite: 1.4,
};

/**
 * Look up a cosmetic definition by ID (falls back to default Cobalt Classic).
 * @param {string} id
 */
export function getCosmeticById(id) {
  for (let i = 0; i < COSMETIC_CATALOG.length; i += 1) {
    if (COSMETIC_CATALOG[i].id === id) return COSMETIC_CATALOG[i];
  }
  return COSMETIC_CATALOG[0];
}

/**
 * Compute level & progress details from total XP.
 * @param {number} totalXp
 */
export function getLevelInfo(totalXp) {
  const safeXp = Math.max(0, Math.floor(Number.isFinite(totalXp) ? totalXp : 0));
  let level = 1;
  for (let i = LEVEL_THRESHOLDS.length - 1; i >= 0; i -= 1) {
    if (safeXp >= LEVEL_THRESHOLDS[i]) {
      level = i + 1;
      break;
    }
  }
  const isMaxLevel = level >= MAX_LEVEL;
  const currentThreshold = LEVEL_THRESHOLDS[level - 1];
  const nextThreshold = isMaxLevel ? currentThreshold : LEVEL_THRESHOLDS[level];
  const xpIntoLevel = safeXp - currentThreshold;
  const xpForNextLevel = isMaxLevel ? 0 : nextThreshold - currentThreshold;
  const progressRatio = isMaxLevel ? 1 : Math.min(1, Math.max(0, xpIntoLevel / Math.max(1, xpForNextLevel)));

  return {
    level,
    xp: safeXp,
    isMaxLevel,
    currentThreshold,
    nextThreshold,
    xpIntoLevel,
    xpForNextLevel,
    progressRatio,
  };
}

/**
 * Return the earliest locked unlock milestone across both vehicles and cosmetics
 * (or null only when all vehicles and cosmetics are unlocked).
 * @param {ReturnType<typeof createDefaultProfile>} profile
 */
export function getNextUnlockMilestone(profile) {
  const ownedCosmetics = new Set(profile.unlockedCosmetics || [DEFAULT_COSMETIC_ID]);
  const ownedVehicles = new Set(profile.unlockedVehicles || [DEFAULT_VEHICLE_ID]);
  let best = null;

  for (let i = 0; i < VEHICLE_CATALOG.length; i += 1) {
    const item = VEHICLE_CATALOG[i];
    if (!ownedVehicles.has(item.id)) {
      const reqLevel = item.unlockLevel;
      if (!best || reqLevel < best.requiredLevel) {
        best = {
          kind: 'vehicle',
          name: item.name,
          vehicle: item,
          cosmetic: null,
          requiredLevel: reqLevel,
          requiredXp: LEVEL_THRESHOLDS[Math.min(reqLevel - 1, LEVEL_THRESHOLDS.length - 1)],
        };
      }
    }
  }

  for (let i = 0; i < COSMETIC_CATALOG.length; i += 1) {
    const item = COSMETIC_CATALOG[i];
    if (!ownedCosmetics.has(item.id)) {
      const reqLevel = item.unlockLevel;
      if (!best || reqLevel < best.requiredLevel) {
        best = {
          kind: 'cosmetic',
          name: item.name,
          vehicle: null,
          cosmetic: item,
          requiredLevel: reqLevel,
          requiredXp: LEVEL_THRESHOLDS[Math.min(reqLevel - 1, LEVEL_THRESHOLDS.length - 1)],
        };
      }
    }
  }

  return best;
}

/**
 * Create a clean default player profile for new players.
 */
export function createDefaultProfile() {
  const starterVehicles = VEHICLE_CATALOG.filter((v) => v.unlockLevel <= 1).map((v) => v.id);
  return {
    version: PROFILE_SCHEMA_VERSION,
    xp: 0,
    level: 1,
    racesCompleted: 0,
    wins: 0,
    podiums: 0,
    bestRaceTime: null,
    bestLapTime: null,
    unlockedCosmetics: [DEFAULT_COSMETIC_ID],
    selectedCosmetic: DEFAULT_COSMETIC_ID,
    unlockedVehicles: starterVehicles.length > 0 ? starterVehicles : [DEFAULT_VEHICLE_ID],
    selectedVehicle: DEFAULT_VEHICLE_ID,
  };
}

/**
 * Validate and sanitize any parsed profile object (handles missing, outdated, or corrupted fields safely).
 * @param {unknown} raw
 */
export function sanitizeProfile(raw) {
  const base = createDefaultProfile();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }

  // Reject incompatible future versions gracefully by resetting to clean defaults
  const ver = Number(raw.version);
  if (!Number.isFinite(ver) || ver < 1 || ver > PROFILE_SCHEMA_VERSION) {
    return base;
  }

  const xp = Number.isFinite(Number(raw.xp)) && Number(raw.xp) >= 0 ? Math.floor(Number(raw.xp)) : 0;
  const levelInfo = getLevelInfo(xp);

  const racesCompleted =
    Number.isFinite(Number(raw.racesCompleted)) && Number(raw.racesCompleted) >= 0
      ? Math.floor(Number(raw.racesCompleted))
      : 0;
  const wins =
    Number.isFinite(Number(raw.wins)) && Number(raw.wins) >= 0
      ? Math.min(racesCompleted, Math.floor(Number(raw.wins)))
      : 0;
  const podiums =
    Number.isFinite(Number(raw.podiums)) && Number(raw.podiums) >= 0
      ? Math.min(racesCompleted, Math.max(wins, Math.floor(Number(raw.podiums))))
      : wins;

  const bestRaceTime =
    raw.bestRaceTime !== null && Number.isFinite(Number(raw.bestRaceTime)) && Number(raw.bestRaceTime) > 0
      ? Number(raw.bestRaceTime)
      : null;
  const bestLapTime =
    raw.bestLapTime !== null && Number.isFinite(Number(raw.bestLapTime)) && Number(raw.bestLapTime) > 0
      ? Number(raw.bestLapTime)
      : null;

  // Rebuild valid unlocked set: always includes default + any milestone earned by current level
  const validIds = new Set(COSMETIC_CATALOG.map((c) => c.id));
  const unlockedSet = new Set([DEFAULT_COSMETIC_ID]);
  if (Array.isArray(raw.unlockedCosmetics)) {
    for (let i = 0; i < raw.unlockedCosmetics.length; i += 1) {
      const id = raw.unlockedCosmetics[i];
      if (typeof id === 'string' && validIds.has(id)) {
        unlockedSet.add(id);
      }
    }
  }
  for (let i = 0; i < COSMETIC_CATALOG.length; i += 1) {
    if (levelInfo.level >= COSMETIC_CATALOG[i].unlockLevel) {
      unlockedSet.add(COSMETIC_CATALOG[i].id);
    }
  }

  const unlockedCosmetics = COSMETIC_CATALOG.filter((c) => unlockedSet.has(c.id)).map((c) => c.id);
  const selectedCosmetic =
    typeof raw.selectedCosmetic === 'string' && unlockedSet.has(raw.selectedCosmetic)
      ? raw.selectedCosmetic
      : DEFAULT_COSMETIC_ID;

  // Phase 4.4.1: Rebuild valid unlocked vehicle set (always includes Level 1 starters + level-earned cars)
  const validVehicleIds = new Set(VEHICLE_CATALOG.map((v) => v.id));
  const unlockedVehSet = new Set([DEFAULT_VEHICLE_ID]);
  if (Array.isArray(raw.unlockedVehicles)) {
    for (let i = 0; i < raw.unlockedVehicles.length; i += 1) {
      const id = raw.unlockedVehicles[i];
      if (typeof id === 'string' && validVehicleIds.has(id)) {
        unlockedVehSet.add(id);
      }
    }
  }
  for (let i = 0; i < VEHICLE_CATALOG.length; i += 1) {
    if (levelInfo.level >= VEHICLE_CATALOG[i].unlockLevel) {
      unlockedVehSet.add(VEHICLE_CATALOG[i].id);
    }
  }
  const unlockedVehicles = VEHICLE_CATALOG.filter((v) => unlockedVehSet.has(v.id)).map((v) => v.id);
  const selectedVehicle =
    typeof raw.selectedVehicle === 'string' && unlockedVehSet.has(raw.selectedVehicle)
      ? raw.selectedVehicle
      : DEFAULT_VEHICLE_ID;

  return {
    version: PROFILE_SCHEMA_VERSION,
    xp,
    level: levelInfo.level,
    racesCompleted,
    wins,
    podiums,
    bestRaceTime,
    bestLapTime,
    unlockedCosmetics,
    selectedCosmetic,
    unlockedVehicles,
    selectedVehicle,
  };
}

function getDefaultStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch (error) {
    // Distinguish storage access failures for diagnostics while preserving safe fallback
    if (error.name === 'SecurityError') {
      // Storage access blocked by security policy (private mode / restricted WebView)
    }
    // General storage access failure
  }
  return null;
}

/**
 * Load player profile from versioned localStorage safely (never throws on corrupt data).
 * @param {Storage | null} [storage]
 */
export function loadProfile(storage = getDefaultStorage()) {
  if (!storage) return createDefaultProfile();
  try {
    const rawStr = storage.getItem(PROFILE_STORAGE_KEY);
    if (!rawStr) return createDefaultProfile();
    const parsed = JSON.parse(rawStr);
    return sanitizeProfile(parsed);
  } catch (error) {
    // Distinguish storage access failures from corrupt data for diagnostics
    if (error.name === 'SecurityError') {
      // Storage access blocked by security policy
    }
    // Corrupt JSON, malformed data, or general failure — safe default
    return createDefaultProfile();
  }
}

/**
 * Save sanitized player profile to localStorage safely.
 * @param {ReturnType<typeof createDefaultProfile>} profile
 * @param {Storage | null} [storage]
 * @returns {boolean}
 */
export function saveProfile(profile, storage = getDefaultStorage()) {
  if (!storage) return false;
  try {
    const clean = sanitizeProfile(profile);
    storage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(clean));
    return true;
  } catch (error) {
    // Distinguish storage failure types for diagnostics while preserving boolean contract
    if (error.name === 'QuotaExceededError') {
      // Storage quota exceeded — cannot persist profile
    } else if (error.name === 'SecurityError') {
      // Storage access blocked by security policy
    }
    // General storage access failure
    return false;
  }
}

/**
 * Select an unlocked cosmetic on the profile (rejects locked or unknown IDs cleanly).
 * @param {ReturnType<typeof createDefaultProfile>} profile
 * @param {string} cosmeticId
 * @param {Storage | null} [storage]
 * @returns {boolean}
 */
export function selectCosmetic(profile, cosmeticId, storage = getDefaultStorage()) {
  if (!profile || !Array.isArray(profile.unlockedCosmetics)) return { selected: false, saved: false };
  if (!profile.unlockedCosmetics.includes(cosmeticId)) return { selected: false, saved: false };
  profile.selectedCosmetic = cosmeticId;
  const saved = saveProfile(profile, storage);
  return { selected: true, saved };
}

/**
 * Phase 4.4.1: Select an unlocked vehicle on the profile (rejects locked or unknown IDs cleanly).
 * @param {ReturnType<typeof createDefaultProfile>} profile
 * @param {string} vehicleId
 * @param {Storage | null} [storage]
 * @returns {boolean}
 */
export function selectVehicle(profile, vehicleId, storage = getDefaultStorage()) {
  if (!profile || !Array.isArray(profile.unlockedVehicles)) return { selected: false, saved: false };
  if (!profile.unlockedVehicles.includes(vehicleId)) return { selected: false, saved: false };
  profile.selectedVehicle = vehicleId;
  const saved = saveProfile(profile, storage);
  return { selected: true, saved };
}

/**
 * Transparent, deterministic Stage 10 reward calculation from a valid completed race result.
 * Rewards participation + position + reliable performance bonuses, with a modest difficulty multiplier.
 *
 * @param {ReturnType<import('./raceResults.js').RaceTracker['buildResultsSnapshot']>} result
 * @param {ReturnType<typeof createDefaultProfile>} profile
 */
export function calculateRaceReward(result, profile) {
  const rank = Math.max(1, Math.min(5, Math.floor(result.rank || 5)));
  const stats = result.stats || {};
  const diffKey = typeof result.difficulty === 'string' ? result.difficulty.toLowerCase() : 'medium';
  const diffMult = DIFFICULTY_REWARD_MULT[diffKey] || 1.0;

  const baseXp = 60;
  const positionXp = POSITION_BONUS_XP[rank - 1] || 10;

  // Reliable performance bonuses only
  const cleanBonusXp = (stats.collisions ?? 99) <= 1 && (stats.recoveries ?? 99) === 0 ? 20 : 0;
  const boostBonusXp = (stats.boostActivations ?? 0) >= 2 ? 10 : 0;
  const hasNewBestLap =
    stats.bestLap !== null &&
    Number.isFinite(stats.bestLap) &&
    stats.bestLap > 0 &&
    (profile.bestLapTime === null || stats.bestLap < profile.bestLapTime);
  const bestLapBonusXp = hasNewBestLap ? 15 : 0;

  const subtotalXp = baseXp + positionXp + cleanBonusXp + boostBonusXp + bestLapBonusXp;
  const totalXp = Math.round(subtotalXp * diffMult);

  const breakdown = [
    { label: 'Race Finish', xp: baseXp },
    { label: `${rank === 1 ? '1st' : rank === 2 ? '2nd' : rank === 3 ? '3rd' : `${rank}th`} Place`, xp: positionXp },
  ];
  if (cleanBonusXp > 0) breakdown.push({ label: 'Clean Race', xp: cleanBonusXp });
  if (boostBonusXp > 0) breakdown.push({ label: 'Boost Bonus', xp: boostBonusXp });
  if (bestLapBonusXp > 0) breakdown.push({ label: 'Best Lap Record', xp: bestLapBonusXp });

  return {
    baseXp,
    positionXp,
    cleanBonusXp,
    boostBonusXp,
    bestLapBonusXp,
    subtotalXp,
    difficulty: diffKey,
    difficultyLabel: result.difficultyLabel || (CONFIG.bots.difficulties[diffKey]?.label || 'Medium'),
    difficultyMult: diffMult,
    totalXp,
    breakdown,
  };
}

/**
 * Apply a completed race result to the player profile, unlock any newly reached cosmetic milestones,
 * persist to storage, and return a complete summary for the Results UI.
 *
 * Caller must ensure this is invoked strictly once per completed race.
 *
 * @param {ReturnType<typeof createDefaultProfile>} profile
 * @param {ReturnType<import('./raceResults.js').RaceTracker['buildResultsSnapshot']>} result
 * @param {Storage | null} [storage]
 */
export function applyRaceResultToProfile(profile, result, storage = getDefaultStorage()) {
  const beforeLevel = getLevelInfo(profile.xp);
  const reward = calculateRaceReward(result, profile);

  profile.xp += reward.totalXp;
  profile.racesCompleted += 1;
  if (result.rank === 1) profile.wins += 1;
  if (result.rank <= 3) profile.podiums += 1;

  if (Number.isFinite(result.totalTime) && result.totalTime > 0) {
    if (profile.bestRaceTime === null || result.totalTime < profile.bestRaceTime) {
      profile.bestRaceTime = result.totalTime;
    }
  }
  const bestLap = result.stats ? result.stats.bestLap : null;
  if (bestLap !== null && Number.isFinite(bestLap) && bestLap > 0) {
    if (profile.bestLapTime === null || bestLap < profile.bestLapTime) {
      profile.bestLapTime = bestLap;
    }
  }

  const afterLevel = getLevelInfo(profile.xp);
  profile.level = afterLevel.level;

  // Automatically unlock any cosmetics whose level milestone is now met (zero duplicates)
  const owned = new Set(profile.unlockedCosmetics);
  const newlyUnlocked = [];
  for (let i = 0; i < COSMETIC_CATALOG.length; i += 1) {
    const item = COSMETIC_CATALOG[i];
    if (afterLevel.level >= item.unlockLevel && !owned.has(item.id)) {
      owned.add(item.id);
      profile.unlockedCosmetics.push(item.id);
      newlyUnlocked.push(item);
    }
  }

  // Phase 4.4.1: Automatically unlock any vehicles whose level milestone is now met (zero duplicates)
  if (!Array.isArray(profile.unlockedVehicles)) {
    profile.unlockedVehicles = VEHICLE_CATALOG.filter((v) => v.unlockLevel <= 1).map((v) => v.id);
  }
  const ownedVehicles = new Set(profile.unlockedVehicles);
  const newlyUnlockedVehicles = [];
  for (let i = 0; i < VEHICLE_CATALOG.length; i += 1) {
    const veh = VEHICLE_CATALOG[i];
    if (afterLevel.level >= veh.unlockLevel && !ownedVehicles.has(veh.id)) {
      ownedVehicles.add(veh.id);
      profile.unlockedVehicles.push(veh.id);
      newlyUnlockedVehicles.push(veh);
    }
  }

  const saveOk = saveProfile(profile, storage);

  return {
    reward,
    before: beforeLevel,
    after: afterLevel,
    leveledUp: afterLevel.level > beforeLevel.level,
    newlyUnlocked,
    newlyUnlockedVehicles,
    nextMilestone: getNextUnlockMilestone(profile),
    totalXp: profile.xp,
    saved: saveOk,
  };
}

