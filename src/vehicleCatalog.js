/**
 * Phase 4.4.1: Centralized Vehicle Roster & Performance Catalog.
 * Single source of truth for player physics, AI fleet assignment, 3D model loading,
 * progression unlocks, and Garage UI display.
 *
 * Active 11-vehicle roster:
 * - lowpoly_cars_free (Cosmo, CC0 1.0): fenyr, ghini, italia, kamaro, lamb, rally, mobil, armor, police
 * - Glb.zip (Game-use compiled distribution license): muscle-coupe (N_Muscle Car_10), sport-gt (Sport Car_39)
 */

export const VEHICLE_CATALOG = Object.freeze([
  // --- Level 1 Starters (3 distinct driving styles available immediately) ---
  {
    id: 'sedan-sports',
    name: 'Strada Coupe',
    vehicleClass: 'Street',
    pack: 'glbzip',
    modelUrl: './assets/models/cars/muscle-coupe.glb',
    unlockLevel: 1,
    tagline: 'Balanced all-rounder with predictable drift control.',
    accentCss: '#2EC4B6',
    bodyHex: 0x2ec4b6,
    // Neutral 1.00 baseline matches frozen DrawRace physics & AI calibration
    stats: Object.freeze({
      topSpeed: 1.00,
      acceleration: 1.00,
      handling: 1.00,
      grip: 1.00,
      weight: 1.00,
      braking: 1.00,
      boost: 1.00,
    }),
    displayStats: Object.freeze({ speed: 74, accel: 74, handling: 76, grip: 76, boost: 74 }),
    modelConfig: Object.freeze({
      targetLength: 4.30,
      yawOffset: Math.PI,
      yOffset: 0,
      wheelRadius: 0.363,
      rearWheels: Object.freeze({ leftX: -0.714, rightX: 0.714, rearZ: 1.302, tireWidth: 0.291 }),
      headlights: Object.freeze({ x: 0.62, y: 0.64, z: -2.10 }),
    }),
  },
  {
    id: 'hatchback-sports',
    name: 'Pocket Turbo',
    vehicleClass: 'Street',
    pack: 'cosmo',
    modelUrl: './assets/models/cars/mobil.glb',
    unlockLevel: 1,
    tagline: 'Featherweight agile coupe built for tight hairpins.',
    accentCss: '#2D6BFF',
    bodyHex: 0x2d6bff,
    stats: Object.freeze({
      topSpeed: 0.96,
      acceleration: 1.04,
      handling: 1.07,
      grip: 1.04,
      weight: 0.90,
      braking: 1.05,
      boost: 0.99,
    }),
    displayStats: Object.freeze({ speed: 66, accel: 82, handling: 90, grip: 84, boost: 72 }),
    modelConfig: Object.freeze({
      targetLength: 4.24,
      yawOffset: Math.PI,
      yOffset: 0,
      wheelRadius: 0.30,
      rearWheels: Object.freeze({ leftX: -0.609, rightX: 0.609, rearZ: 1.130, tireWidth: 0.193 }),
      headlights: Object.freeze({ x: 0.59, y: 0.67, z: -2.08 }),
    }),
  },
  {
    id: 'rally',
    name: 'Apex Rally',
    vehicleClass: 'Rally',
    pack: 'cosmo',
    modelUrl: './assets/models/cars/rally.glb',
    unlockLevel: 1,
    tagline: 'High-grip rally hatch with forgiving slides & punchy launch.',
    accentCss: '#FF6B2B',
    bodyHex: 0xff6b2b,
    stats: Object.freeze({
      topSpeed: 0.97,
      acceleration: 1.05,
      handling: 1.04,
      grip: 1.07,
      weight: 0.96,
      braking: 1.04,
      boost: 1.01,
    }),
    displayStats: Object.freeze({ speed: 69, accel: 85, handling: 84, grip: 92, boost: 76 }),
    modelConfig: Object.freeze({
      targetLength: 4.18,
      yawOffset: Math.PI,
      yOffset: 0,
      wheelRadius: 0.34,
      rearWheels: Object.freeze({ leftX: -0.806, rightX: 0.806, rearZ: 1.373, tireWidth: 0.210 }),
      headlights: Object.freeze({ x: 0.72, y: 0.69, z: -1.99 }),
    }),
  },

  // --- Progression Unlocks (Levels 2 .. 9) ---
  {
    id: 'kamaro',
    name: 'Viper Muscle',
    vehicleClass: 'Muscle',
    pack: 'cosmo',
    modelUrl: './assets/models/cars/kamaro.glb',
    unlockLevel: 2,
    tagline: 'Heavy muscle coupe with fierce torque and wide power-slides.',
    accentCss: '#F8B400',
    bodyHex: 0xf8b400,
    stats: Object.freeze({
      topSpeed: 1.03,
      acceleration: 1.07,
      handling: 0.94,
      grip: 0.95,
      weight: 1.12,
      braking: 0.95,
      boost: 1.05,
    }),
    displayStats: Object.freeze({ speed: 82, accel: 91, handling: 64, grip: 66, boost: 86 }),
    modelConfig: Object.freeze({
      targetLength: 4.42,
      yawOffset: Math.PI,
      yOffset: 0,
      wheelRadius: 0.30,
      rearWheels: Object.freeze({ leftX: -0.711, rightX: 0.711, rearZ: 1.200, tireWidth: 0.214 }),
      headlights: Object.freeze({ x: 0.54, y: 0.53, z: -2.03 }),
    }),
  },
  {
    id: 'suv-luxury',
    name: 'Titan Cruiser',
    vehicleClass: 'Heavy',
    pack: 'cosmo',
    modelUrl: './assets/models/cars/armor.glb',
    unlockLevel: 3,
    tagline: 'Planted heavyweight that shrugs off bumps and owns traffic.',
    accentCss: '#525B6B',
    bodyHex: 0x525b6b,
    stats: Object.freeze({
      topSpeed: 0.99,
      acceleration: 1.02,
      handling: 0.93,
      grip: 1.02,
      weight: 1.18,
      braking: 0.94,
      boost: 1.04,
    }),
    displayStats: Object.freeze({ speed: 72, accel: 78, handling: 61, grip: 80, boost: 83 }),
    modelConfig: Object.freeze({
      targetLength: 4.38,
      yawOffset: Math.PI,
      yOffset: 0,
      wheelRadius: 0.38,
      rearWheels: Object.freeze({ leftX: -0.760, rightX: 0.760, rearZ: 1.392, tireWidth: 0.239 }),
      headlights: Object.freeze({ x: 0.65, y: 0.74, z: -1.96 }),
    }),
  },
  {
    id: 'race',
    name: 'Apex GT',
    vehicleClass: 'Track GT',
    pack: 'glbzip',
    modelUrl: './assets/models/cars/sport-gt.glb',
    unlockLevel: 4,
    tagline: 'Low-slung track coupe with razor steering and late braking.',
    accentCss: '#F59E0B',
    bodyHex: 0xf59e0b,
    stats: Object.freeze({
      topSpeed: 1.02,
      acceleration: 1.03,
      handling: 1.08,
      grip: 1.06,
      weight: 0.88,
      braking: 1.08,
      boost: 0.98,
    }),
    displayStats: Object.freeze({ speed: 80, accel: 81, handling: 94, grip: 90, boost: 70 }),
    modelConfig: Object.freeze({
      targetLength: 4.32,
      yawOffset: Math.PI,
      yOffset: 0,
      wheelRadius: 0.357,
      rearWheels: Object.freeze({ leftX: -0.798, rightX: 0.798, rearZ: 1.302, tireWidth: 0.286 }),
      headlights: Object.freeze({ x: 0.66, y: 0.56, z: -2.06 }),
    }),
  },
  {
    id: 'italia',
    name: 'Corsa GT',
    vehicleClass: 'GT',
    pack: 'cosmo',
    modelUrl: './assets/models/cars/italia.glb',
    unlockLevel: 5,
    tagline: 'Precision mid-engine GT balancing speed, grip, and poise.',
    accentCss: '#D92638',
    bodyHex: 0xd92638,
    stats: Object.freeze({
      topSpeed: 1.04,
      acceleration: 1.02,
      handling: 1.03,
      grip: 1.03,
      weight: 0.98,
      braking: 1.04,
      boost: 1.01,
    }),
    displayStats: Object.freeze({ speed: 85, accel: 79, handling: 82, grip: 82, boost: 77 }),
    modelConfig: Object.freeze({
      targetLength: 4.38,
      yawOffset: Math.PI,
      yOffset: 0,
      wheelRadius: 0.34,
      rearWheels: Object.freeze({ leftX: -0.796, rightX: 0.796, rearZ: 1.461, tireWidth: 0.212 }),
      headlights: Object.freeze({ x: 0.71, y: 0.58, z: -1.99 }),
    }),
  },
  {
    id: 'race-future',
    name: 'Pursuit Interceptor',
    vehicleClass: 'Interceptor',
    pack: 'cosmo',
    modelUrl: './assets/models/cars/police.glb',
    unlockLevel: 6,
    tagline: 'High-speed pursuit cruiser tuned for stability and mega boosts.',
    accentCss: '#3B82F6',
    bodyHex: 0x3b82f6,
    stats: Object.freeze({
      topSpeed: 1.04,
      acceleration: 1.00,
      handling: 1.04,
      grip: 1.02,
      weight: 0.92,
      braking: 1.03,
      boost: 1.08,
    }),
    displayStats: Object.freeze({ speed: 85, accel: 75, handling: 85, grip: 80, boost: 95 }),
    modelConfig: Object.freeze({
      targetLength: 4.38,
      yawOffset: Math.PI,
      yOffset: 0,
      wheelRadius: 0.281,
      rearWheels: Object.freeze({ leftX: -0.595, rightX: 0.595, rearZ: 1.103, tireWidth: 0.181 }),
      headlights: Object.freeze({ x: 0.62, y: 0.68, z: -2.12 }),
    }),
  },
  {
    id: 'lamb',
    name: 'Diablo V10',
    vehicleClass: 'Supercar',
    pack: 'cosmo',
    modelUrl: './assets/models/cars/lamb.glb',
    unlockLevel: 7,
    tagline: 'Aggressive supercar with scorching straights and lively tail.',
    accentCss: '#EF233C',
    bodyHex: 0xef233c,
    stats: Object.freeze({
      topSpeed: 1.06,
      acceleration: 1.05,
      handling: 0.99,
      grip: 0.97,
      weight: 0.97,
      braking: 1.01,
      boost: 1.05,
    }),
    displayStats: Object.freeze({ speed: 91, accel: 86, handling: 74, grip: 70, boost: 86 }),
    modelConfig: Object.freeze({
      targetLength: 4.36,
      yawOffset: Math.PI,
      yOffset: 0,
      wheelRadius: 0.36,
      rearWheels: Object.freeze({ leftX: -0.823, rightX: 0.823, rearZ: 1.295, tireWidth: 0.235 }),
      headlights: Object.freeze({ x: 0.65, y: 0.71, z: -2.09 }),
    }),
  },
  {
    id: 'ghini',
    name: 'Veloce S',
    vehicleClass: 'Supercar',
    pack: 'cosmo',
    modelUrl: './assets/models/cars/ghini.glb',
    unlockLevel: 8,
    tagline: 'Wide-wing track supercar combining high speed with sticky aero.',
    accentCss: '#8D7B68',
    bodyHex: 0x8d7b68,
    stats: Object.freeze({
      topSpeed: 1.05,
      acceleration: 1.03,
      handling: 1.03,
      grip: 1.04,
      weight: 0.99,
      braking: 1.03,
      boost: 1.03,
    }),
    displayStats: Object.freeze({ speed: 88, accel: 82, handling: 83, grip: 85, boost: 81 }),
    modelConfig: Object.freeze({
      targetLength: 4.38,
      yawOffset: Math.PI,
      yOffset: 0,
      wheelRadius: 0.36,
      rearWheels: Object.freeze({ leftX: -0.730, rightX: 0.730, rearZ: 1.254, tireWidth: 0.234 }),
      headlights: Object.freeze({ x: 0.62, y: 0.63, z: -2.10 }),
    }),
  },
  {
    id: 'fenyr',
    name: 'Hyper Fenyr',
    vehicleClass: 'Hypercar',
    pack: 'cosmo',
    modelUrl: './assets/models/cars/fenyr.glb',
    unlockLevel: 9,
    tagline: 'Peak top-speed hypercar rewarding sharp lines and throttle control.',
    accentCss: '#1D5BFF',
    bodyHex: 0x1d5bff,
    stats: Object.freeze({
      topSpeed: 1.07,
      acceleration: 1.06,
      handling: 1.01,
      grip: 0.98,
      weight: 0.94,
      braking: 1.02,
      boost: 1.06,
    }),
    displayStats: Object.freeze({ speed: 95, accel: 89, handling: 78, grip: 72, boost: 90 }),
    modelConfig: Object.freeze({
      targetLength: 4.42,
      yawOffset: Math.PI,
      yOffset: 0,
      wheelRadius: 0.36,
      rearWheels: Object.freeze({ leftX: -0.811, rightX: 0.811, rearZ: 1.438, tireWidth: 0.228 }),
      headlights: Object.freeze({ x: 0.76, y: 0.53, z: -2.00 }),
    }),
  },
]);

export const DEFAULT_VEHICLE_ID = VEHICLE_CATALOG[0].id;

export const NEUTRAL_VEHICLE_STATS = Object.freeze({
  topSpeed: 1.0,
  acceleration: 1.0,
  handling: 1.0,
  grip: 1.0,
  weight: 1.0,
  braking: 1.0,
  boost: 1.0,
});

/**
 * Look up a vehicle definition by ID (falls back safely to default Strada Coupe).
 * @param {string | null | undefined} id
 */
export function getVehicleById(id) {
  if (typeof id === 'string') {
    for (let i = 0; i < VEHICLE_CATALOG.length; i += 1) {
      if (VEHICLE_CATALOG[i].id === id) return VEHICLE_CATALOG[i];
    }
  }
  return VEHICLE_CATALOG[0];
}

/**
 * Check whether an ID exists in VEHICLE_CATALOG.
 * @param {string} id
 */
export function isValidVehicleId(id) {
  if (typeof id !== 'string') return false;
  for (let i = 0; i < VEHICLE_CATALOG.length; i += 1) {
    if (VEHICLE_CATALOG[i].id === id) return true;
  }
  return false;
}

/**
 * Return the normalized physics stat profile for a vehicle ID or object.
 * Falls back to neutral 1.0 multipliers when omitted (preserving frozen baseline tests).
 * @param {string | object | null | undefined} vehicleOrId
 */
export function getVehiclePhysicsProfile(vehicleOrId) {
  if (!vehicleOrId) return NEUTRAL_VEHICLE_STATS;
  if (typeof vehicleOrId === 'string') {
    return getVehicleById(vehicleOrId).stats;
  }
  if (vehicleOrId.stats) return vehicleOrId.stats;
  return NEUTRAL_VEHICLE_STATS;
}

/**
 * Deterministically select a varied fleet of AI opponent vehicles from the roster.
 * - Avoids duplicating the player's car or assigning identical models to bots.
 * - Balances performance classes near the player's car so races stay competitive & varied.
 *
 * @param {string} playerVehicleId
 * @param {number} [seed=1]
 * @param {number} [count=4]
 * @returns {string[]}
 */
export function selectAiVehicleIds(playerVehicleId, seed = 1, count = 4) {
  const playerCar = getVehicleById(playerVehicleId);
  const playerSpeed = playerCar.stats.topSpeed;

  // Exclude player's exact car so all 5 cars on the grid look distinct
  const candidates = VEHICLE_CATALOG.filter((v) => v.id !== playerCar.id);

  // Sort by closeness to player's topSpeed tier with deterministic seeded jitter
  let s = ((seed | 0) * 1664525 + 1013904223) >>> 0;
  const nextRand = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };

  const scored = candidates.map((v) => {
    const tierDiff = Math.abs(v.stats.topSpeed - playerSpeed);
    return { id: v.id, score: tierDiff * 2.2 + nextRand() * 0.14 };
  });
  scored.sort((a, b) => a.score - b.score);

  const chosen = [];
  for (let i = 0; i < count && i < scored.length; i += 1) {
    chosen.push(scored[i].id);
  }
  return chosen;
}
