import { CONFIG } from './config.js';

/**
 * Phase 4.5.2: Data-Driven Environment Theme System & Static Day/Night Presets.
 *
 * Pure configuration + deterministic resolution module (zero DOM, zero WebGL, zero side effects).
 * Reuses DrawRace's existing 3-light rig (Key + Cool Fill + Cool Rim), built-in Fog, cached
 * 512x512 world textures, and shared InstancedMesh scenery material with zero extra draw calls.
 */

export const ENVIRONMENT_IDS = Object.freeze(['alpine', 'desert', 'forest', 'coastal']);
export const TIME_OF_DAY_IDS = Object.freeze(['day', 'night']);

export const ENVIRONMENT_THEMES = Object.freeze({
  alpine: Object.freeze({
    id: 'alpine',
    name: 'Alpine Pass',
    shortName: 'Alpine',
    day: Object.freeze({
      skyColor: 0x5aa8f5,
      fogColor: 0xc2e2ff,
      fogNear: 125,
      fogFar: 470,
      exposure: 1.135,
      keyColor: 0xf6f9ff,
      keyIntensity: 2.24,
      keyPosition: Object.freeze([178, 134, 102]),
      fillSkyColor: 0xb8e0ff,
      fillGroundColor: 0x628088,
      fillIntensity: 0.86,
      rimColor: 0xb8e2ff,
      rimIntensity: 0.48,
      rimPosition: Object.freeze([-165, 74, -130]),
      // Cool pale alpine turf over neutral-luminance ground texture
      groundRgb: Object.freeze([0.56, 0.74, 0.62]),
      groundEmissive: 0x1c3430,
      groundEmissiveIntensity: 0.30,
      roadRgb: Object.freeze([1.14, 1.20, 1.32]),
      roadEmissive: 0x161c28,
      roadEmissiveIntensity: 0.28,
      shadowColor: 0x162b30,
      shadowOpacity: 0.23,
      emissiveBulbColor: 0xffd54f,
      emissiveBulbScale: 1.0,
    }),
    night: Object.freeze({
      skyColor: 0x0b1c38,
      fogColor: 0x142c52,
      fogNear: 130,
      fogFar: 470,
      exposure: 1.12,
      keyColor: 0xa2ccff,
      keyIntensity: 1.30,
      keyPosition: Object.freeze([160, 136, 110]),
      fillSkyColor: 0x5882c8,
      fillGroundColor: 0x203448,
      fillIntensity: 0.80,
      rimColor: 0x90c6ff,
      rimIntensity: 0.56,
      rimPosition: Object.freeze([-165, 76, -130]),
      groundRgb: Object.freeze([0.34, 0.46, 0.44]),
      groundEmissive: 0x10242c,
      groundEmissiveIntensity: 0.28,
      roadRgb: Object.freeze([1.06, 1.12, 1.22]),
      roadEmissive: 0x1c2638,
      roadEmissiveIntensity: 0.44,
      shadowColor: 0x08101c,
      shadowOpacity: 0.24,
      emissiveBulbColor: 0xffe882,
      emissiveBulbScale: 1.42,
    }),
    scenery: Object.freeze({
      treeTint: 0x8ec8c0,
      boulderTint: 0xd8e6f4,
      treeBudgetMult: 1.0,
      boulderBudgetMult: 1.4,
      minBoulders: 10,
      treeOffsetScale: 1.0,
    }),
  }),

  desert: Object.freeze({
    id: 'desert',
    name: 'Canyon Desert',
    shortName: 'Desert',
    day: Object.freeze({
      skyColor: 0xe4be84,
      fogColor: 0xe6c696,
      fogNear: 130,
      fogFar: 480,
      exposure: 1.135,
      keyColor: 0xffde9e,
      keyIntensity: 2.34,
      keyPosition: Object.freeze([186, 128, 96]),
      fillSkyColor: 0xf4d8b0,
      fillGroundColor: 0xb8844c,
      fillIntensity: 0.86,
      rimColor: 0xffdfb0,
      rimIntensity: 0.44,
      rimPosition: Object.freeze([-165, 72, -130]),
      // Warm golden-ochre desert sand over neutral-luminance ground texture (muted vs curbs/cones)
      groundRgb: Object.freeze([1.06, 0.74, 0.38]),
      groundEmissive: 0x442c12,
      groundEmissiveIntensity: 0.32,
      roadRgb: Object.freeze([1.30, 1.22, 1.12]),
      roadEmissive: 0x1e1812,
      roadEmissiveIntensity: 0.28,
      shadowColor: 0x442b16,
      shadowOpacity: 0.25,
      emissiveBulbColor: 0xffd54f,
      emissiveBulbScale: 1.0,
    }),
    night: Object.freeze({
      skyColor: 0x161428,
      fogColor: 0x2a2034,
      fogNear: 135,
      fogFar: 480,
      exposure: 1.12,
      keyColor: 0xc2ccf6,
      keyIntensity: 1.28,
      keyPosition: Object.freeze([170, 130, 100]),
      fillSkyColor: 0x6c72ae,
      fillGroundColor: 0x463022,
      fillIntensity: 0.78,
      rimColor: 0xb4b8ec,
      rimIntensity: 0.54,
      rimPosition: Object.freeze([-165, 72, -130]),
      // Warm moonlit sand so Desert stays recognizably sandy at Night
      groundRgb: Object.freeze([0.66, 0.46, 0.26]),
      groundEmissive: 0x2a1a0e,
      groundEmissiveIntensity: 0.30,
      roadRgb: Object.freeze([1.10, 1.12, 1.16]),
      roadEmissive: 0x22202c,
      roadEmissiveIntensity: 0.44,
      shadowColor: 0x0e0c16,
      shadowOpacity: 0.24,
      emissiveBulbColor: 0xffdf76,
      emissiveBulbScale: 1.42,
    }),
    scenery: Object.freeze({
      treeTint: 0xb89e52,
      boulderTint: 0xe6884c,
      treeBudgetMult: 0.15,
      boulderBudgetMult: 2.0,
      minBoulders: 16,
      treeOffsetScale: 1.05,
    }),
  }),

  forest: Object.freeze({
    id: 'forest',
    name: 'Emerald Forest',
    shortName: 'Forest',
    day: Object.freeze({
      skyColor: 0x78b8bc,
      fogColor: 0x9bc4ba,
      fogNear: 118,
      fogFar: 440,
      exposure: 1.135,
      keyColor: 0xfff0c8,
      keyIntensity: 2.18,
      keyPosition: Object.freeze([174, 130, 108]),
      fillSkyColor: 0xa0d0cc,
      fillGroundColor: 0x386430,
      fillIntensity: 0.84,
      rimColor: 0x9ad4c8,
      rimIntensity: 0.42,
      rimPosition: Object.freeze([-165, 70, -130]),
      // Deep rich emerald woodland floor over neutral-luminance ground texture
      groundRgb: Object.freeze([0.24, 0.54, 0.19]),
      groundEmissive: 0x0e2c10,
      groundEmissiveIntensity: 0.28,
      roadRgb: Object.freeze([1.18, 1.22, 1.26]),
      roadEmissive: 0x161a22,
      roadEmissiveIntensity: 0.28,
      shadowColor: 0x102814,
      shadowOpacity: 0.26,
      emissiveBulbColor: 0xffd54f,
      emissiveBulbScale: 1.0,
    }),
    night: Object.freeze({
      skyColor: 0x081a24,
      fogColor: 0x102a30,
      fogNear: 122,
      fogFar: 445,
      exposure: 1.12,
      keyColor: 0x98c4f4,
      keyIntensity: 1.26,
      keyPosition: Object.freeze([165, 132, 106]),
      fillSkyColor: 0x4c7c9c,
      fillGroundColor: 0x183420,
      fillIntensity: 0.78,
      rimColor: 0x7ec0d8,
      rimIntensity: 0.54,
      rimPosition: Object.freeze([-165, 70, -130]),
      groundRgb: Object.freeze([0.16, 0.36, 0.16]),
      groundEmissive: 0x0c2212,
      groundEmissiveIntensity: 0.28,
      roadRgb: Object.freeze([1.08, 1.12, 1.20]),
      roadEmissive: 0x1a2632,
      roadEmissiveIntensity: 0.44,
      shadowColor: 0x081214,
      shadowOpacity: 0.24,
      emissiveBulbColor: 0xffe478,
      emissiveBulbScale: 1.42,
    }),
    scenery: Object.freeze({
      treeTint: 0x6ca85a,
      boulderTint: 0x7c9278,
      treeBudgetMult: 1.55,
      boulderBudgetMult: 1.1,
      minBoulders: 4,
      treeOffsetScale: 0.88,
    }),
  }),

  coastal: Object.freeze({
    id: 'coastal',
    name: 'Coastal Circuit',
    shortName: 'Coastal',
    day: Object.freeze({
      skyColor: 0x46c2fa,
      fogColor: 0xb2ecff,
      fogNear: 145,
      fogFar: 530,
      exposure: 1.135,
      keyColor: 0xfff9e8,
      keyIntensity: 2.28,
      keyPosition: Object.freeze([182, 138, 100]),
      fillSkyColor: 0xb8eeff,
      fillGroundColor: 0x72a85c,
      fillIntensity: 0.86,
      rimColor: 0xc4f0ff,
      rimIntensity: 0.44,
      rimPosition: Object.freeze([-165, 74, -130]),
      // Bright airy sunlit coastal turf over neutral-luminance ground texture
      groundRgb: Object.freeze([0.66, 0.86, 0.46]),
      groundEmissive: 0x223e18,
      groundEmissiveIntensity: 0.32,
      roadRgb: Object.freeze([1.26, 1.30, 1.34]),
      roadEmissive: 0x181e28,
      roadEmissiveIntensity: 0.30,
      shadowColor: 0x1a382c,
      shadowOpacity: 0.20,
      emissiveBulbColor: 0xffd54f,
      emissiveBulbScale: 1.0,
    }),
    night: Object.freeze({
      skyColor: 0x0a203e,
      fogColor: 0x14365c,
      fogNear: 145,
      fogFar: 520,
      exposure: 1.12,
      keyColor: 0xa6d4ff,
      keyIntensity: 1.30,
      keyPosition: Object.freeze([170, 138, 102]),
      fillSkyColor: 0x588cc8,
      fillGroundColor: 0x1e384a,
      fillIntensity: 0.80,
      rimColor: 0x94d2ff,
      rimIntensity: 0.56,
      rimPosition: Object.freeze([-165, 74, -130]),
      groundRgb: Object.freeze([0.42, 0.56, 0.38]),
      groundEmissive: 0x102826,
      groundEmissiveIntensity: 0.28,
      roadRgb: Object.freeze([1.08, 1.14, 1.22]),
      roadEmissive: 0x1c283a,
      roadEmissiveIntensity: 0.44,
      shadowColor: 0x08121e,
      shadowOpacity: 0.22,
      emissiveBulbColor: 0xffe882,
      emissiveBulbScale: 1.42,
    }),
    scenery: Object.freeze({
      treeTint: 0x9ce084,
      boulderTint: 0xeee8d4,
      treeBudgetMult: 0.58,
      boulderBudgetMult: 1.1,
      minBoulders: 8,
      treeOffsetScale: 1.12,
    }),
  }),
});

export const TIME_OF_DAY_PRESETS = Object.freeze({
  auto: Object.freeze({ id: 'auto', label: 'Auto' }),
  day: Object.freeze({ id: 'day', label: 'Day' }),
  night: Object.freeze({ id: 'night', label: 'Night' }),
  cycle: Object.freeze({ id: 'cycle', label: 'Cycle' }),
});

/**
 * Normalize an environment selection ('auto' or valid theme ID).
 * Invalid or unknown values safely fall back to 'auto'.
 */
export function normalizeEnvironmentSelection(value) {
  if (typeof value === 'string') {
    const k = value.trim().toLowerCase();
    if (k === 'auto' || ENVIRONMENT_THEMES[k]) return k;
  }
  return 'auto';
}

/**
 * Normalize a time-of-day selection ('auto', 'day', 'night', or 'cycle').
 * Invalid or unknown values safely fall back to 'auto'.
 */
export function normalizeTimeOfDaySelection(value) {
  if (typeof value === 'string') {
    const k = value.trim().toLowerCase();
    if (k === 'auto' || k === 'day' || k === 'night' || k === 'cycle') return k;
  }
  return 'auto';
}

/**
 * Compute a stable 32-bit deterministic hash from track geometry/profile or an explicit numeric seed.
 */
export function computeTrackEnvironmentSeed(track = null, explicitSeed = null) {
  let h = 2166136261 >>> 0;
  const mix = (n) => {
    const v = Math.round((Number.isFinite(n) ? n : 0) * 100) | 0;
    h ^= v;
    h = Math.imul(h, 16777619) >>> 0;
  };

  if (Number.isFinite(explicitSeed)) {
    mix(explicitSeed);
  }

  if (track) {
    mix(track.length || 0);
    const prof = track.profile;
    if (prof) {
      mix(prof.cornerCount || 0);
      mix(prof.tightCornerCount || 0);
      mix(prof.directionChanges || 0);
      mix(prof.straightRatio || 0);
      const arch = prof.archetype || '';
      for (let i = 0; i < arch.length; i += 1) {
        mix(arch.charCodeAt(i));
      }
    }
    const pts = track.spacedPoints;
    if (pts && pts.length > 0) {
      const idxA = 0;
      const idxB = Math.floor(pts.length * 0.33);
      const idxC = Math.floor(pts.length * 0.67);
      mix(pts[idxA].x);
      mix(pts[idxA].z);
      mix(pts[idxB].x);
      mix(pts[idxB].z);
      mix(pts[idxC].x);
      mix(pts[idxC].z);
    }
  }

  // Final avalanche mix
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Deterministically resolve an immutable runtime environment snapshot for a track.
 * Never mutates ENVIRONMENT_THEMES or TIME_OF_DAY_PRESETS.
 *
 * @param {{
 *   track?: object | null,
 *   seed?: number | null,
 *   environment?: string | null,
 *   timeOfDay?: string | null,
 *   previousCombo?: string | null,
 * }} [options]
 */
export function resolveTrackEnvironment(options = {}) {
  const envPref = normalizeEnvironmentSelection(options.environment);
  const timePref = normalizeTimeOfDaySelection(options.timeOfDay);
  const hash = computeTrackEnvironmentSeed(options.track || null, options.seed ?? null);

  let envIdx = envPref === 'auto' ? hash % ENVIRONMENT_IDS.length : ENVIRONMENT_IDS.indexOf(envPref);
  if (envIdx < 0) envIdx = 0;

  // Auto time-of-day: deterministic ~75% Day, ~25% Night so daytime remains primary while Night adds variety
  let timeOfDay = timePref;
  if (timeOfDay === 'auto') {
    timeOfDay = ((hash >>> 4) & 3) === 0 ? 'night' : 'day';
  }

  // Optional consecutive repeat avoidance when caller supplies previousCombo and environment is Auto
  const prevCombo = typeof options.previousCombo === 'string' ? options.previousCombo : null;
  if (prevCombo && envPref === 'auto') {
    const candidate = `${ENVIRONMENT_IDS[envIdx]}:${timeOfDay}`;
    if (candidate === prevCombo) {
      envIdx = (envIdx + 1) % ENVIRONMENT_IDS.length;
    }
  }

  const envId = ENVIRONMENT_IDS[envIdx];
  const theme = ENVIRONMENT_THEMES[envId];
  const isCycle = timeOfDay === 'cycle';
  // Cycle starts cleanly in Daylight (progress = 0.0) and smoothly transitions to Night (progress = 1.0)
  const palette = isCycle ? theme.day : theme[timeOfDay] || theme.day;
  const fallbackLt = (CONFIG.world && CONFIG.world.lighting) || {};

  return {
    id: theme.id,
    name: theme.name,
    shortName: theme.shortName,
    timeOfDay,
    isCycle,
    comboKey: `${theme.id}:${timeOfDay}`,
    selection: { environment: envPref, timeOfDay: timePref },
    seed: hash,
    skyColor: palette.skyColor,
    fogColor: palette.fogColor,
    fogNear: palette.fogNear,
    fogFar: palette.fogFar,
    exposure: palette.exposure ?? fallbackLt.toneMappingExposure ?? 1.135,
    lighting: {
      keyColor: palette.keyColor,
      keyIntensity: palette.keyIntensity,
      keyPosition: [palette.keyPosition[0], palette.keyPosition[1], palette.keyPosition[2]],
      fillSkyColor: palette.fillSkyColor,
      fillGroundColor: palette.fillGroundColor,
      fillIntensity: palette.fillIntensity,
      rimColor: palette.rimColor,
      rimIntensity: palette.rimIntensity,
      rimPosition: [palette.rimPosition[0], palette.rimPosition[1], palette.rimPosition[2]],
    },
    ground: {
      rgb: [palette.groundRgb[0], palette.groundRgb[1], palette.groundRgb[2]],
      emissive: palette.groundEmissive,
      emissiveIntensity: palette.groundEmissiveIntensity,
    },
    road: {
      rgb: [palette.roadRgb[0], palette.roadRgb[1], palette.roadRgb[2]],
      emissive: palette.roadEmissive,
      emissiveIntensity: palette.roadEmissiveIntensity,
    },
    scenery: {
      treeTint: theme.scenery.treeTint,
      boulderTint: theme.scenery.boulderTint,
      treeBudgetMult: theme.scenery.treeBudgetMult,
      boulderBudgetMult: theme.scenery.boulderBudgetMult,
      minBoulders: theme.scenery.minBoulders ?? 0,
      treeOffsetScale: theme.scenery.treeOffsetScale ?? 1.0,
      shadowColor: palette.shadowColor,
      shadowOpacity: palette.shadowOpacity,
      emissiveBulbColor: palette.emissiveBulbColor,
      emissiveBulbScale: palette.emissiveBulbScale,
    },
  };
}

// ---------------------------------------------------------------------------
// Phase 4.5.2E: Zero-Allocation Dynamic Day -> Sunset -> Twilight -> Night Cycle
// ---------------------------------------------------------------------------

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / Math.max(1e-5, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function hexToRgbInto(hex, out, offset) {
  out[offset] = ((hex >> 16) & 255) / 255;
  out[offset + 1] = ((hex >> 8) & 255) / 255;
  out[offset + 2] = (hex & 255) / 255;
}

function lerpHexInto(hexA, hexB, t, out, offset) {
  const ar = ((hexA >> 16) & 255) / 255;
  const ag = ((hexA >> 8) & 255) / 255;
  const ab = (hexA & 255) / 255;
  const br = ((hexB >> 16) & 255) / 255;
  const bg = ((hexB >> 8) & 255) / 255;
  const bb = (hexB & 255) / 255;
  out[offset] = ar + (br - ar) * t;
  out[offset + 1] = ag + (bg - ag) * t;
  out[offset + 2] = ab + (bb - ab) * t;
}

function lerp3HexInto(hexA, hexB, hexC, wA, wB, wC, out, offset) {
  const ar = ((hexA >> 16) & 255) / 255;
  const ag = ((hexA >> 8) & 255) / 255;
  const ab = (hexA & 255) / 255;
  const br = ((hexB >> 16) & 255) / 255;
  const bg = ((hexB >> 8) & 255) / 255;
  const bb = (hexB & 255) / 255;
  const cr = ((hexC >> 16) & 255) / 255;
  const cg = ((hexC >> 8) & 255) / 255;
  const cb = (hexC & 255) / 255;
  out[offset] = ar * wA + br * wB + cr * wC;
  out[offset + 1] = ag * wA + bg * wB + cg * wC;
  out[offset + 2] = ab * wA + bb * wB + cb * wC;
}

// Per-theme warm Sunset & deep Twilight sky/fog accents so Alpine/Desert/Forest/Coastal stay distinct
const CYCLE_WAYPOINTS = Object.freeze({
  alpine: Object.freeze({ sunsetSky: 0xdc8c68, sunsetFog: 0xe8a87e, twilightSky: 0x222c5a, twilightFog: 0x2f3b6e }),
  desert: Object.freeze({ sunsetSky: 0xeb8d4c, sunsetFog: 0xf0a668, twilightSky: 0x32264e, twilightFog: 0x463258 }),
  forest: Object.freeze({ sunsetSky: 0xd48a5e, sunsetFog: 0xdfa274, twilightSky: 0x1e2e4c, twilightFog: 0x283e58 }),
  coastal: Object.freeze({ sunsetSky: 0xe6966a, sunsetFog: 0xf0b286, twilightSky: 0x203262, twilightFog: 0x2e4676 }),
});

// Module-scope scratch triples for strictly zero-allocation per-frame cycle evaluation
const _cycleScratchA = [0, 0, 0];
const _cycleScratchB = [0, 0, 0];

/**
 * Create a reusable scratch frame object for evaluateEnvironmentCycle (zero per-frame allocations).
 */
export function createEnvironmentCycleFrame() {
  return {
    progress: 0,
    phase: 'day',
    skyRgb: [0, 0, 0],
    fogRgb: [0, 0, 0],
    fogNear: 130,
    fogFar: 480,
    exposure: 1.135,
    keyRgb: [1, 1, 1],
    keyIntensity: 2.2,
    keyPos: [178, 134, 102],
    fillSkyRgb: [0.7, 0.85, 1],
    fillGroundRgb: [0.4, 0.5, 0.4],
    fillIntensity: 0.85,
    rimRgb: [0.7, 0.85, 1],
    rimIntensity: 0.44,
    groundRgb: [0.6, 0.8, 0.5],
    groundEmissiveRgb: [0.1, 0.2, 0.1],
    groundEmissiveIntensity: 0.3,
    roadRgb: [1.2, 1.24, 1.3],
    roadEmissiveRgb: [0.1, 0.12, 0.16],
    roadEmissiveIntensity: 0.28,
    shadowOpacity: 0.22,
    lightPoolAlpha: 0,
    headlightIntensity: 0,
    bulbRgb: [1, 0.84, 0.31],
  };
}

/**
 * Pure, zero-allocation evaluator for the smooth Day -> Sunset -> Twilight -> Night cycle
 * driven by normalized race progress [0..1] (scales automatically across 1, 3, and 5 laps).
 *
 * Phases (Phase 4.6.2 rebalanced):
 * - 0.00..0.35: Day (begins warming gently into Sunset around 0.26..0.35)
 * - 0.35..0.50: Sunset (warm golden low-angle light, lantern pools begin gentle fade-in)
 * - 0.50..0.65: Twilight (deep blue/violet dusk, pools & bulbs brighten)
 * - 0.65..1.00: Night (reaches exact approved Night palette & full light-pool intensity by 0.68+)
 *
 * @param {ReturnType<typeof resolveTrackEnvironment>} env
 * @param {number} progress - normalized race progress [0..1]
 * @param {ReturnType<typeof createEnvironmentCycleFrame>} out
 */
export function evaluateEnvironmentCycle(env, progress, out) {
  const theme = (env && ENVIRONMENT_THEMES[env.id]) || ENVIRONMENT_THEMES.alpine;
  const day = theme.day;
  const night = theme.night;
  const wp = CYCLE_WAYPOINTS[theme.id] || CYCLE_WAYPOINTS.alpine;

  const p = clamp01(Number.isFinite(progress) ? progress : 0);
  out.progress = p;
  out.phase = p < 0.35 ? 'day' : p < 0.50 ? 'sunset' : p < 0.65 ? 'twilight' : 'night';

  // Smooth phase transition weights (piecewise C1 smoothstep, zero abrupt switches)
  const wSunset = smoothstep(0.26, 0.42, p) * (1 - smoothstep(0.46, 0.58, p));
  const wTwilight = smoothstep(0.45, 0.56, p) * (1 - smoothstep(0.58, 0.68, p));
  const wNight = smoothstep(0.56, 0.68, p);
  const wDay = Math.max(0, 1 - smoothstep(0.26, 0.42, p));
  const wSum = Math.max(1e-5, wDay + wSunset + wTwilight + wNight);
  const nDay = wDay / wSum;
  const nSun = wSunset / wSum;
  const nTwi = wTwilight / wSum;
  const nNit = wNight / wSum;

  // Monotonic Day->Night progression scalar [0..1] for terrain/road/fog distances
  const tNight = smoothstep(0.26, 0.68, p);

  // Sky & Fog (4-stop smooth blend preserving exact Day at p=0 and exact Night at p>=0.90)
  lerp3HexInto(day.skyColor, wp.sunsetSky, wp.twilightSky, nDay, nSun, nTwi, _cycleScratchA, 0);
  hexToRgbInto(night.skyColor, out.skyRgb, 0);
  out.skyRgb[0] = _cycleScratchA[0] + out.skyRgb[0] * nNit;
  out.skyRgb[1] = _cycleScratchA[1] + out.skyRgb[1] * nNit;
  out.skyRgb[2] = _cycleScratchA[2] + out.skyRgb[2] * nNit;

  lerp3HexInto(day.fogColor, wp.sunsetFog, wp.twilightFog, nDay, nSun, nTwi, _cycleScratchB, 0);
  hexToRgbInto(night.fogColor, out.fogRgb, 0);
  out.fogRgb[0] = _cycleScratchB[0] + out.fogRgb[0] * nNit;
  out.fogRgb[1] = _cycleScratchB[1] + out.fogRgb[1] * nNit;
  out.fogRgb[2] = _cycleScratchB[2] + out.fogRgb[2] * nNit;

  out.fogNear = lerp(day.fogNear, night.fogNear, tNight);
  out.fogFar = lerp(day.fogFar, night.fogFar, tNight);
  out.exposure = lerp(day.exposure, night.exposure, tNight);

  // Key Light (warm golden Sunset -> cool violet Twilight -> approved Night moonlight)
  lerp3HexInto(day.keyColor, 0xffab58, 0x9ca6ea, nDay, nSun, nTwi, _cycleScratchA, 0);
  hexToRgbInto(night.keyColor, out.keyRgb, 0);
  out.keyRgb[0] = _cycleScratchA[0] + out.keyRgb[0] * nNit;
  out.keyRgb[1] = _cycleScratchA[1] + out.keyRgb[1] * nNit;
  out.keyRgb[2] = _cycleScratchA[2] + out.keyRgb[2] * nNit;
  out.keyIntensity = day.keyIntensity * nDay + 1.88 * nSun + 1.44 * nTwi + night.keyIntensity * nNit;
  // Subtle lower sun elevation during sunset, returning smoothly to Night moonlight position
  const sunDip = nSun * 0.28 + nTwi * 0.12;
  out.keyPos[0] = lerp(day.keyPosition[0], night.keyPosition[0], tNight);
  out.keyPos[1] = lerp(day.keyPosition[1], night.keyPosition[1], tNight) * (1 - sunDip);
  out.keyPos[2] = lerp(day.keyPosition[2], night.keyPosition[2], tNight);

  // Fill Light (Hemisphere)
  lerp3HexInto(day.fillSkyColor, 0xe0a28a, 0x6876bc, nDay, nSun, nTwi, _cycleScratchA, 0);
  hexToRgbInto(night.fillSkyColor, out.fillSkyRgb, 0);
  out.fillSkyRgb[0] = _cycleScratchA[0] + out.fillSkyRgb[0] * nNit;
  out.fillSkyRgb[1] = _cycleScratchA[1] + out.fillSkyRgb[1] * nNit;
  out.fillSkyRgb[2] = _cycleScratchA[2] + out.fillSkyRgb[2] * nNit;
  lerpHexInto(day.fillGroundColor, night.fillGroundColor, tNight, out.fillGroundRgb, 0);
  out.fillIntensity = day.fillIntensity * nDay + 0.78 * nSun + 0.76 * nTwi + night.fillIntensity * nNit;

  // Rim Light
  lerp3HexInto(day.rimColor, 0xffba7a, 0x90a8f2, nDay, nSun, nTwi, _cycleScratchA, 0);
  hexToRgbInto(night.rimColor, out.rimRgb, 0);
  out.rimRgb[0] = _cycleScratchA[0] + out.rimRgb[0] * nNit;
  out.rimRgb[1] = _cycleScratchA[1] + out.rimRgb[1] * nNit;
  out.rimRgb[2] = _cycleScratchA[2] + out.rimRgb[2] * nNit;
  out.rimIntensity = day.rimIntensity * nDay + 0.50 * nSun + 0.54 * nTwi + night.rimIntensity * nNit;

  // Ground (preserves Alpine/Desert/Forest/Coastal identity with subtle warm sunset tint)
  out.groundRgb[0] = lerp(day.groundRgb[0], night.groundRgb[0], tNight) + nSun * 0.09;
  out.groundRgb[1] = lerp(day.groundRgb[1], night.groundRgb[1], tNight) + nSun * 0.02;
  out.groundRgb[2] = Math.max(0.05, lerp(day.groundRgb[2], night.groundRgb[2], tNight) - nSun * 0.04);
  lerpHexInto(day.groundEmissive, night.groundEmissive, tNight, out.groundEmissiveRgb, 0);
  out.groundEmissiveIntensity = lerp(day.groundEmissiveIntensity, night.groundEmissiveIntensity, tNight);

  // Road (preserves asphalt readability & smoothly reaches exact Night road state)
  out.roadRgb[0] = lerp(day.roadRgb[0], night.roadRgb[0], tNight) + nSun * 0.04;
  out.roadRgb[1] = lerp(day.roadRgb[1], night.roadRgb[1], tNight) + nSun * 0.01;
  out.roadRgb[2] = lerp(day.roadRgb[2], night.roadRgb[2], tNight);
  lerpHexInto(day.roadEmissive, night.roadEmissive, tNight, out.roadEmissiveRgb, 0);
  out.roadEmissiveIntensity = lerp(day.roadEmissiveIntensity, night.roadEmissiveIntensity, tNight);

  // Contact shadows + Night lantern light pools & emissive bulbs
  out.shadowOpacity = lerp(day.shadowOpacity, night.shadowOpacity, tNight);
  // Completely 0 during Day (0..0.34), smoothly fades in across Sunset & Twilight, full 1.0 by Night (0.66+)
  out.lightPoolAlpha = smoothstep(0.34, 0.66, p);
  // Vehicle headlights: 0 during Day & bright Sunset, subtle late Sunset, gradual Twilight ramp, full 1.0 by Night
  out.headlightIntensity = smoothstep(0.42, 0.68, p);
  lerpHexInto(day.emissiveBulbColor, night.emissiveBulbColor, smoothstep(0.32, 0.64, p), out.bulbRgb, 0);

  return out;
}

/**
 * Pure helper resolving vehicle headlight intensity [0..1] directly from the existing
 * environment time-of-day state (reuses Cycle progression; zero separate day/night system).
 * - Day: 0 (completely disabled)
 * - Night: 1 (fully enabled)
 * - Cycle: smooth C1 fade-in/fade-out across late Sunset (0.42+) -> Twilight -> Night (0.68+)
 *
 * @param {{ timeOfDay?: string, isCycle?: boolean } | null | undefined} env
 * @param {number} [cycleProgress=0]
 * @returns {number}
 */
export function computeHeadlightIntensity(env, cycleProgress = 0) {
  if (!env) return 0;
  if (env.isCycle || env.timeOfDay === 'cycle') {
    const p = clamp01(Number.isFinite(cycleProgress) ? cycleProgress : 0);
    return smoothstep(0.42, 0.68, p);
  }
  return env.timeOfDay === 'night' ? 1 : 0;
}
