import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { resolveCircleCollision } from './playerPhysics.js';

// Stage 4.2 / 4.2.1: Lightweight, deterministic, instanced roadside scenery using 7 audited zero-texture
// Kenney Racing Kit GLBs (71.1 KB total). Each GLB is loaded ONCE, baked into a single vertex-colored
// BufferGeometry, and rendered via static InstancedMesh (<= 7 draw calls total, 1 shared material,
// zero textures, zero shadows, zero per-frame updates or allocations).

const SCENERY_URLS = {
  tree: './assets/models/treeLarge.glb',
  barrier: './assets/models/barrierWall.glb',
  grandstand: './assets/models/grandStand.glb',
  flag: './assets/models/flagCheckers.glb',
  cone: './assets/models/pylon.glb',
  tent: './assets/models/tent.glb',
  lightPost: './assets/models/lightPostModern.glb',
};

// World scale multipliers normalized to DrawRace road scale (road width = 33u, car length ~ 4.4u)
const SCENERY_SCALES = {
  tree: 9.6,        // ~14.5u tall pine tree (varied 0.80x..1.26x)
  barrierX: 12.2,   // 12.2u long segment (overlaps slightly at 11.4u arc step for connected walls)
  barrierY: 22.0,   // ~2.86u tall red/white racing barrier (clearly visible at driving speed)
  barrierZ: 16.0,   // ~1.92u thick solid profile
  grandstand: 14.5, // ~14.5u wide x 13.0u tall landmark grandstand
  flag: 7.8,        // ~9.7u tall checkered track flag
  cone: 14.0,       // ~1.7u wide x 1.82u tall bright orange braking/apex cone
  tent: 11.5,       // ~11.5u wide x 8.05u tall red/white paddock tent
  lightPost: 18.5,  // ~14.4u tall modern trackside floodlight post
  chevronBoard: 1.0, // Procedural native world units (~4.2u wide x 3.8u tall)
  tireStack: 1.0,    // Procedural native world units (~2.2u diameter x 2.25u tall)
  brakeMarker: 1.0,  // Procedural native world units (~1.7u wide x 3.2u tall)
  boulder: 1.0,      // Procedural native world units (~3.4u cluster, varied 0.78x..1.42x)
  roadblock: 1.0,    // Stage 4.2.4: On-road red-and-white striped chicane barricade (14.5u x 2.45u x 1.65u)
};

// Track-profile-specific scenery budgets (Stage 4.2.1 / 4.2.3 / 4.2.4 / 4.2.5)
export const SCENERY_PROFILE_BUDGETS = {
  Speedway: {
    trees: 32,
    barriers: 22,
    grandstands: 3,
    flags: 4,
    cones: 0,
    tents: 3,
    lightPosts: 6,
    chevronBoards: 0,
    tireStacks: 9,
    brakeMarkers: 0,
    boulders: 0,
    roadblockSections: 0,
    roadblockAllowDouble: false,
    treeMinOffset: 14.0,
    treeMaxOffset: 34.0,
    barrierCurvMin: 0.0055,
    barrierCornersMax: 4,
    barrierRunSegments: 6,
  },
  'Flowing Circuit': {
    trees: 52,
    barriers: 18,
    grandstands: 2,
    flags: 4,
    cones: 8,
    tents: 2,
    lightPosts: 4,
    chevronBoards: 6,
    tireStacks: 0,
    brakeMarkers: 3,
    boulders: 16,
    roadblockSections: 1,
    roadblockAllowDouble: false,
    treeMinOffset: 11.5,
    treeMaxOffset: 30.0,
    barrierCurvMin: 0.009,
    barrierCornersMax: 3,
    barrierRunSegments: 5,
  },
  'Technical Circuit': {
    trees: 36,
    barriers: 38,
    grandstands: 3,
    flags: 6,
    cones: 18,
    tents: 2,
    lightPosts: 6,
    chevronBoards: 9,
    tireStacks: 12,
    brakeMarkers: 9,
    boulders: 8,
    roadblockSections: 2,
    roadblockAllowDouble: true,
    treeMinOffset: 12.5,
    treeMaxOffset: 30.0,
    barrierCurvMin: 0.010,
    barrierCornersMax: 6,
    barrierRunSegments: 6,
  },
  'Chicane Sprint': {
    trees: 30,
    barriers: 30,
    grandstands: 2,
    flags: 8,
    cones: 22,
    tents: 0,
    lightPosts: 4,
    chevronBoards: 9,
    tireStacks: 9,
    brakeMarkers: 9,
    boulders: 0,
    roadblockSections: 3,
    roadblockAllowDouble: true,
    treeMinOffset: 12.5,
    treeMaxOffset: 28.0,
    barrierCurvMin: 0.010,
    barrierCornersMax: 6,
    barrierRunSegments: 4,
  },
  'Mixed Circuit': {
    trees: 38,
    barriers: 24,
    grandstands: 2,
    flags: 4,
    cones: 10,
    tents: 2,
    lightPosts: 4,
    chevronBoards: 6,
    tireStacks: 6,
    brakeMarkers: 6,
    boulders: 10,
    roadblockSections: 1,
    roadblockAllowDouble: false,
    treeMinOffset: 12.5,
    treeMaxOffset: 30.0,
    barrierCurvMin: 0.0085,
    barrierCornersMax: 4,
    barrierRunSegments: 6,
  },
};

// Module-level shared asset cache — loaded once, reused across Race Again & Draw New Track
let _assetsPromise = null;
let _cachedAssets = null;
let _sharedMaterial = null;
let _shadowGeo = null;
let _shadowMat = null;
let _emissiveGeo = null;
let _emissiveMat = null;
let _lightPoolGeo = null;
let _lightPoolMat = null;
let _lightPoolTex = null;

/**
 * Phase 4.5.2D: Single cached 128x128 procedural warm-amber radial falloff texture (64 KB VRAM)
 * shared across all Night roadside lantern light pools. Zero external downloads, zero per-lamp copies.
 */
function getSharedLightPoolTexture() {
  if (_lightPoolTex) return _lightPoolTex;
  if (typeof document === 'undefined') return null;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx || typeof ctx.createRadialGradient !== 'function') return null;

  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(255, 210, 126, 0.34)');
  grad.addColorStop(0.32, 'rgba(255, 192, 96, 0.22)');
  grad.addColorStop(0.62, 'rgba(255, 170, 68, 0.08)');
  grad.addColorStop(0.84, 'rgba(255, 155, 52, 0.02)');
  grad.addColorStop(1.0, 'rgba(255, 150, 48, 0.0)');

  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  _lightPoolTex = tex;
  return _lightPoolTex;
}

function wrapT(t) {
  const m = t % 1;
  return m < 0 ? m + 1 : m;
}

function circularDistT(tA, tB) {
  const d = Math.abs(wrapT(tA) - wrapT(tB));
  return d > 0.5 ? 1 - d : d;
}

function createSeededRng(seed) {
  let s = (seed >>> 0) || 1337;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function computeTrackSeed(track) {
  const len = Math.round((track.length || 500) * 10);
  const p0 = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  track.getPointAt(0.13, p0);
  track.getPointAt(0.61, p1);
  const h =
    Math.imul(len, 73856093) ^
    Math.imul(Math.round(p0.x * 10), 19349663) ^
    Math.imul(Math.round(p0.z * 10), 83492791) ^
    Math.imul(Math.round(p1.x * 10), 2971215073);
  return (h >>> 0) || 4242;
}

/**
 * Find distinct corner curvature peaks around the entire closed circuit, sorted sharpest-first.
 * Prevents front-loading all barriers onto the first corner and creates natural gaps between corners.
 */
function findDistinctCornerPeaks(spCurv, sampleCount, minCurv, maxCorners, minGapT = 0.085) {
  const candidates = [];
  for (let i = 0; i < sampleCount; i += 1) {
    const prev = Math.abs(spCurv[(i - 1 + sampleCount) % sampleCount]);
    const curr = Math.abs(spCurv[i]);
    const next = Math.abs(spCurv[(i + 1) % sampleCount]);
    if (curr >= minCurv && curr >= prev && curr >= next) {
      candidates.push({ t: i / sampleCount, curv: spCurv[i], absCurv: curr });
    }
  }
  candidates.sort((a, b) => b.absCurv - a.absCurv);

  const selected = [];
  for (let i = 0; i < candidates.length && selected.length < maxCorners; i += 1) {
    const c = candidates[i];
    let tooClose = false;
    for (let j = 0; j < selected.length; j += 1) {
      if (circularDistT(c.t, selected[j].t) < minGapT) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) selected.push(c);
  }

  // Fallback for ultra-smooth circular ovals where local maxima may be sparse
  if (selected.length === 0) {
    const ranked = [];
    for (let i = 0; i < sampleCount; i += 1) {
      const absC = Math.abs(spCurv[i]);
      if (absC >= minCurv * 0.7) {
        ranked.push({ t: i / sampleCount, curv: spCurv[i], absCurv: absC });
      }
    }
    ranked.sort((a, b) => b.absCurv - a.absCurv);
    for (let i = 0; i < ranked.length && selected.length < Math.min(2, maxCorners); i += 1) {
      const c = ranked[i];
      let tooClose = false;
      for (let j = 0; j < selected.length; j += 1) {
        if (circularDistT(c.t, selected[j].t) < 0.22) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) selected.push(c);
    }
  }

  return selected;
}

/**
 * Pure, deterministic, track-aware scenery placement planner (zero Three.js rendering side effects).
 * Safely keeps every prop outside the drivable road, curbs, starting grid, ramps, and boost pads.
 *
 * @param {object} track - built track from buildTrack()
 */
export function planTrackScenery(track) {
  const archetype = (track && track.profile && track.profile.archetype) || 'Mixed Circuit';
  const baseBudget = SCENERY_PROFILE_BUDGETS[archetype] || SCENERY_PROFILE_BUDGETS['Mixed Circuit'];
  const envScenery = track && track.environment && track.environment.scenery ? track.environment.scenery : null;
  const isNightEnv = !!(
    track &&
    track.environment &&
    (track.environment.timeOfDay === 'night' || track.environment.timeOfDay === 'cycle')
  );
  const offsetScale = envScenery && envScenery.treeOffsetScale ? envScenery.treeOffsetScale : 1.0;
  const budget = envScenery
    ? {
        ...baseBudget,
        trees: Math.max(0, Math.min(72, Math.round(baseBudget.trees * (envScenery.treeBudgetMult ?? 1)))),
        boulders: Math.max(
          envScenery.minBoulders || 0,
          Math.min(28, Math.round(baseBudget.boulders * (envScenery.boulderBudgetMult ?? 1))),
        ),
        // Phase 4.5.2D.1: +30-40% Night-only roadside lamps (Day completely unaffected)
        lightPosts: isNightEnv
          ? Math.min(7, Math.round(baseBudget.lightPosts * 1.35))
          : baseBudget.lightPosts,
        treeMinOffset: Math.max(10.0, baseBudget.treeMinOffset * offsetScale),
        treeMaxOffset: Math.max(22.0, baseBudget.treeMaxOffset * offsetScale),
      }
    : baseBudget;

  const plan = {
    archetype,
    trees: [],
    barriers: [],
    grandstands: [],
    flags: [],
    cones: [],
    tents: [],
    lightPosts: [],
    chevronBoards: [],
    tireStacks: [],
    brakeMarkers: [],
    boulders: [],
    roadblocks: [],
  };

  if (!track || !track.length || track.length < 40 || typeof track.getPointAt !== 'function') {
    return plan;
  }

  const trackLen = track.length;
  const roadEdge = (track.roadHalfWidth || 16.5) + (track.curbWidth || 2.3);
  const rng = createSeededRng(computeTrackSeed(track));

  // Sample spline once into flat arrays for fast, accurate global road-clearance checks
  const sampleCount = 160;
  const spX = new Float32Array(sampleCount);
  const spZ = new Float32Array(sampleCount);
  const spCurv = new Float32Array(sampleCount);
  const tmpPt = new THREE.Vector3();
  const tmpTan = new THREE.Vector3();
  const tmpLat = new THREE.Vector3();

  for (let i = 0; i < sampleCount; i += 1) {
    const t = i / sampleCount;
    track.getPointAt(t, tmpPt);
    spX[i] = tmpPt.x;
    spZ[i] = tmpPt.z;
    spCurv[i] = typeof track.getCurvatureAt === 'function' ? track.getCurvatureAt(t) : 0;
  }

  // Plan roadblocks first so signs & roadside props never clash with chicane openings
  plan.roadblocks = planTrackRoadblocks(track, budget, rng);

  const allPlaced = []; // { x, z, radius } for cross-prop spacing

  function isClearOfFeatures(t, marginUnits) {
    const gridClearT = Math.max(36, marginUnits) / trackLen;
    if (circularDistT(t, 0) < gridClearT) return false;

    const ramps = track.ramps || [];
    for (let i = 0; i < ramps.length; i += 1) {
      const r = ramps[i];
      // Protect ramp approach (-18u), ramp body, and full forward landing zone (+52u ahead of takeoff lip)
      const rStart = wrapT(r.tStart || 0);
      const forwardDistT = wrapT(t - rStart);
      const backDistT = wrapT(rStart - t);
      const approachT = 18 / trackLen;
      const bodyAndLandingT = ((r.length || 18) + 52) / trackLen;
      if (backDistT < approachT || forwardDistT < bodyAndLandingT) return false;
    }

    const pads = track.boostPads || [];
    for (let i = 0; i < pads.length; i += 1) {
      const b = pads[i];
      const bMid = wrapT((b.tStart || 0) + (b.spanT || 0) * 0.5);
      const bClearT = ((b.length || 16) * 0.5 + 20) / trackLen;
      if (circularDistT(t, bMid) < bClearT) return false;
    }

    const rbs = plan.roadblocks || [];
    for (let i = 0; i < rbs.length; i += 1) {
      if (circularDistT(t, rbs[i].t) < 16 / trackLen) return false;
    }
    return true;
  }

  function isClearOfAllRoad(x, z, extraClearance) {
    const minDist = roadEdge + extraClearance;
    const minDistSq = minDist * minDist;
    for (let i = 0; i < sampleCount; i += 1) {
      const dx = x - spX[i];
      const dz = z - spZ[i];
      if (dx * dx + dz * dz < minDistSq) return false;
    }
    return true;
  }

  function isClearOfProps(x, z, minSep) {
    for (let i = 0; i < allPlaced.length; i += 1) {
      const p = allPlaced[i];
      const sep = Math.max(minSep, p.radius);
      const dx = x - p.x;
      const dz = z - p.z;
      if (dx * dx + dz * dz < sep * sep) return false;
    }
    return true;
  }

  function registerProp(list, x, z, rotY, scale, radius, scaleY = null, scaleZ = null) {
    const entry =
      scaleY !== null && scaleZ !== null
        ? { x, y: 0, z, rotY, scaleX: scale, scaleY, scaleZ }
        : { x, y: 0, z, rotY, scale };
    list.push(entry);
    allPlaced.push({ x, z, radius });
  }

  // 1. GRANDSTANDS — selective spectator landmarks along straight/gentle sections, facing inward
  const gsSlots = Math.max(12, Math.floor(trackLen / 45));
  for (let i = 0; i < gsSlots && plan.grandstands.length < budget.grandstands; i += 1) {
    const t = wrapT((i + 0.35) / gsSlots);
    if (!isClearOfFeatures(t, 42)) continue;
    const curv = Math.abs(track.getCurvatureAt ? track.getCurvatureAt(t) : 0);
    if (curv > 0.015) continue;

    track.getPointAt(t, tmpPt);
    track.getLateralAt(t, tmpLat);
    const side = i % 2 === 0 ? 1 : -1;
    const offset = roadEdge + 16.0;
    const x = tmpPt.x + tmpLat.x * side * offset;
    const z = tmpPt.z + tmpLat.z * side * offset;

    if (!isClearOfAllRoad(x, z, 13.0)) continue;
    if (!isClearOfProps(x, z, 85.0)) continue;

    const rotY = Math.atan2(-tmpLat.x * side, -tmpLat.z * side);
    registerProp(plan.grandstands, x, z, rotY, SCENERY_SCALES.grandstand, 24.0);
  }

  // 2. ROADSIDE BARRIERS — connected outer-edge barrier runs distributed across distinct corners
  const cornerPeaks = findDistinctCornerPeaks(
    spCurv,
    sampleCount,
    budget.barrierCurvMin,
    budget.barrierCornersMax,
    0.085,
  );
  const barrierOffset = roadEdge + 3.6;
  const barrierArcStep = 11.4; // slightly shorter than 12.2u barrierX so adjacent segments join cleanly

  for (let c = 0; c < cornerPeaks.length && plan.barriers.length < budget.barriers; c += 1) {
    const peak = cornerPeaks[c];
    const outerSide = peak.curv > 0 ? -1 : 1;
    // Compensate centerline dt for outer-arc expansion so segments stay cleanly connected
    const outerArcFactor = 1 + barrierOffset * peak.absCurv;
    const stepT = barrierArcStep / (trackLen * Math.max(1, outerArcFactor));
    const segs = Math.min(budget.barrierRunSegments, budget.barriers - plan.barriers.length);
    const halfSpan = (segs - 1) * 0.5;

    for (let s = 0; s < segs && plan.barriers.length < budget.barriers; s += 1) {
      const t = wrapT(peak.t + (s - halfSpan) * stepT);
      if (!isClearOfFeatures(t, 28)) continue;

      // Stay on outer side of the corner; stop segment if curvature flips sign sharply
      const localCurv = track.getCurvatureAt ? track.getCurvatureAt(t) : peak.curv;
      if (Math.abs(localCurv) > 0.004 && Math.sign(localCurv) !== Math.sign(peak.curv)) continue;

      track.getPointAt(t, tmpPt);
      track.getTangentAt(t, tmpTan);
      track.getLateralAt(t, tmpLat);

      const x = tmpPt.x + tmpLat.x * outerSide * barrierOffset;
      const z = tmpPt.z + tmpLat.z * outerSide * barrierOffset;

      if (!isClearOfAllRoad(x, z, 2.8)) continue;
      // Allow consecutive barrier segments to sit 9.5u apart while still respecting large props
      if (!isClearOfProps(x, z, 9.2)) continue;

      // barrierWall.glb spans local +X; rotate so local +X aligns parallel to track tangent
      const rotY = Math.atan2(-tmpTan.z, tmpTan.x);
      registerProp(
        plan.barriers,
        x,
        z,
        rotY,
        SCENERY_SCALES.barrierX,
        6.2,
        SCENERY_SCALES.barrierY,
        SCENERY_SCALES.barrierZ,
      );
    }
  }

  // 3. PADDOCK TENTS — selective spectator/paddock canopies on gentle straights
  if (budget.tents > 0) {
    const tentSlots = Math.max(12, Math.floor(trackLen / 55));
    for (let i = 0; i < tentSlots && plan.tents.length < budget.tents; i += 1) {
      const t = wrapT((i + 0.68) / tentSlots);
      if (!isClearOfFeatures(t, 38)) continue;
      const curv = Math.abs(track.getCurvatureAt ? track.getCurvatureAt(t) : 0);
      if (curv > 0.014) continue;

      track.getPointAt(t, tmpPt);
      track.getLateralAt(t, tmpLat);
      const side = i % 2 === 0 ? -1 : 1;
      const offset = roadEdge + 14.5;
      const x = tmpPt.x + tmpLat.x * side * offset;
      const z = tmpPt.z + tmpLat.z * side * offset;

      if (!isClearOfAllRoad(x, z, 11.0)) continue;
      if (!isClearOfProps(x, z, 34.0)) continue;

      const rotY = Math.atan2(-tmpLat.x * side, -tmpLat.z * side);
      registerProp(plan.tents, x, z, rotY, SCENERY_SCALES.tent, 15.0);
    }
  }

  // 4. TRACKSIDE LIGHT POSTS — sparse vertical landmarks along straights and key corner entries
  if (budget.lightPosts > 0) {
    const lpSlots = isNightEnv ? Math.max(budget.lightPosts * 4, 20) : Math.max(budget.lightPosts * 3, 14);
    const lpSpacing = isNightEnv ? 38.0 : 48.0;
    for (let i = 0; i < lpSlots && plan.lightPosts.length < budget.lightPosts; i += 1) {
      const t = wrapT((i + 0.15) / lpSlots);
      if (!isClearOfFeatures(t, 34)) continue;
      const curv = track.getCurvatureAt ? track.getCurvatureAt(t) : 0;
      const side = Math.abs(curv) > 0.008 ? (curv > 0 ? -1 : 1) : i % 2 === 0 ? 1 : -1;

      track.getPointAt(t, tmpPt);
      track.getLateralAt(t, tmpLat);
      const offset = roadEdge + 6.4;
      const x = tmpPt.x + tmpLat.x * side * offset;
      const z = tmpPt.z + tmpLat.z * side * offset;

      if (!isClearOfAllRoad(x, z, 4.8)) continue;
      if (!isClearOfProps(x, z, lpSpacing)) continue;

      // lightPostModern.glb lamp arm extends along +Z; point directly inward toward road
      const rotY = Math.atan2(-tmpLat.x * side, -tmpLat.z * side);
      registerProp(plan.lightPosts, x, z, rotY, SCENERY_SCALES.lightPost, 9.0);
    }
  }

  // 5. FLAGS — Start/Finish framing + selective chicane/corner visual cues
  if (budget.flags >= 2) {
    track.getPointAt(0, tmpPt);
    track.getTangentAt(0, tmpTan);
    track.getLateralAt(0, tmpLat);
    const flagOffset = roadEdge + 7.0;
    const baseRot = Math.atan2(tmpTan.x, tmpTan.z);
    for (const side of [-1, 1]) {
      const fx = tmpPt.x + tmpLat.x * side * flagOffset;
      const fz = tmpPt.z + tmpLat.z * side * flagOffset;
      if (isClearOfAllRoad(fx, fz, 5.2) && isClearOfProps(fx, fz, 8.0)) {
        registerProp(plan.flags, fx, fz, baseRot + side * 0.4, SCENERY_SCALES.flag, 7.0);
      }
    }
  }

  const remainingFlags = budget.flags - plan.flags.length;
  if (remainingFlags > 0) {
    const flagSlots = Math.max(remainingFlags * 3, 12);
    for (let i = 0; i < flagSlots && plan.flags.length < budget.flags; i += 1) {
      const t = wrapT((i + 0.5) / flagSlots);
      if (!isClearOfFeatures(t, 34)) continue;
      const curv = track.getCurvatureAt ? track.getCurvatureAt(t) : 0;
      const side = Math.abs(curv) > 0.01 ? (curv > 0 ? -1 : 1) : i % 2 === 0 ? 1 : -1;

      track.getPointAt(t, tmpPt);
      track.getTangentAt(t, tmpTan);
      track.getLateralAt(t, tmpLat);

      const offset = roadEdge + 6.8;
      const x = tmpPt.x + tmpLat.x * side * offset;
      const z = tmpPt.z + tmpLat.z * side * offset;

      if (!isClearOfAllRoad(x, z, 5.2)) continue;
      if (!isClearOfProps(x, z, 34.0)) continue;

      const rotY = Math.atan2(tmpTan.x, tmpTan.z) + side * 0.35;
      registerProp(plan.flags, x, z, rotY, SCENERY_SCALES.flag, 8.0);
    }
  }

  // 6. CORNER / CHICANE MARKER CONES — intentional 3-cone braking/entry clusters approaching turns
  if (budget.cones > 0 && cornerPeaks.length > 0) {
    const coneOffset = roadEdge + 2.4;
    const coneSpacingT = 4.2 / trackLen;
    const approachLeadT = 26.0 / trackLen;

    for (let c = 0; c < cornerPeaks.length && plan.cones.length < budget.cones; c += 1) {
      const peak = cornerPeaks[c];
      const outerSide = peak.curv > 0 ? -1 : 1;
      // Place a 3-cone braking/entry marker cluster leading into the corner on the outer edge
      for (let k = 0; k < 3 && plan.cones.length < budget.cones; k += 1) {
        const t = wrapT(peak.t - approachLeadT - k * coneSpacingT);
        if (!isClearOfFeatures(t, 24)) continue;

        track.getPointAt(t, tmpPt);
        track.getLateralAt(t, tmpLat);
        const x = tmpPt.x + tmpLat.x * outerSide * coneOffset;
        const z = tmpPt.z + tmpLat.z * outerSide * coneOffset;

        if (!isClearOfAllRoad(x, z, 1.8)) continue;
        if (!isClearOfProps(x, z, 3.2)) continue;

        registerProp(plan.cones, x, z, 0, SCENERY_SCALES.cone, 2.2);
      }
    }
  }

  // 7. TREES — Stage 4.2.5 even sector-based distribution around the entire circuit (no front-loading or bare straights)
  const treeSectors = Math.max(1, budget.trees);
  for (let i = 0; i < treeSectors && plan.trees.length < budget.trees; i += 1) {
    let placed = false;
    for (let attempt = 0; attempt < 3 && !placed; attempt += 1) {
      const sectorFrac = (i + 0.15 + rng() * 0.70) / treeSectors;
      const t = wrapT(sectorFrac);
      if (!isClearOfFeatures(t, 28)) continue;

      const curv = track.getCurvatureAt ? track.getCurvatureAt(t) : 0;
      const absCurv = Math.abs(curv);
      // Alternate sides with organic jitter so long straights have depth on both sides without mirrored symmetry
      let side = (i + attempt) % 2 === 0 ? 1 : -1;
      if (rng() < 0.22) side = -side;
      if (absCurv > 0.014) {
        // On sharper corners, keep trees strictly on the outer side to preserve inner-apex sightlines
        side = curv > 0 ? -1 : 1;
      }

      track.getPointAt(t, tmpPt);
      track.getLateralAt(t, tmpLat);

      const extraBack = absCurv > 0.014 ? 5.5 : 0.0;
      const offset =
        roadEdge +
        budget.treeMinOffset +
        extraBack +
        rng() * Math.max(5, budget.treeMaxOffset - budget.treeMinOffset);
      const x = tmpPt.x + tmpLat.x * side * offset;
      const z = tmpPt.z + tmpLat.z * side * offset;

      if (!isClearOfAllRoad(x, z, 9.5)) continue;
      if (!isClearOfProps(x, z, 15.0)) continue;

      const rotY = rng() * Math.PI * 2;
      const scale = SCENERY_SCALES.tree * (0.82 + rng() * 0.42);
      registerProp(plan.trees, x, z, rotY, scale, 9.5);
      placed = true;
    }
  }

  // 8. Stage 4.2.5: DIRECTIONAL CHEVRON BOARDS — accurately matched to left/right turn curvature, entry-to-apex
  if (budget.chevronBoards > 0 && cornerPeaks.length > 0) {
    const chevOffset = roadEdge + 7.4;
    const offsetsFromApex = [-18.0, -6.0, 4.0]; // Strictly entry-to-apex arc (never far past apex)
    for (let c = 0; c < cornerPeaks.length && plan.chevronBoards.length < budget.chevronBoards; c += 1) {
      const peak = cornerPeaks[c];
      const turnDir = peak.curv > 0 ? 'right' : 'left';
      const outerSide = peak.curv > 0 ? -1 : 1;
      for (let dIdx = 0; dIdx < offsetsFromApex.length && plan.chevronBoards.length < budget.chevronBoards; dIdx += 1) {
        const t = wrapT(peak.t + offsetsFromApex[dIdx] / trackLen);
        if (!isClearOfFeatures(t, 24)) continue;

        track.getPointAt(t, tmpPt);
        track.getTangentAt(t, tmpTan);
        track.getLateralAt(t, tmpLat);

        const x = tmpPt.x + tmpLat.x * outerSide * chevOffset;
        const z = tmpPt.z + tmpLat.z * outerSide * chevOffset;
        if (!isClearOfAllRoad(x, z, 5.8)) continue;

        // Avoid overlapping other chevron boards, trees, grandstands, tents, or light posts
        let blocked = false;
        for (let k = 0; k < plan.chevronBoards.length; k += 1) {
          const other = plan.chevronBoards[k];
          const dx = x - other.x;
          const dz = z - other.z;
          if (dx * dx + dz * dz < 8.0 * 8.0) {
            blocked = true;
            break;
          }
        }
        if (blocked) continue;
        for (let k = 0; k < plan.trees.length; k += 1) {
          const tr = plan.trees[k];
          const dx = x - tr.x;
          const dz = z - tr.z;
          if (dx * dx + dz * dz < 6.5 * 6.5) {
            blocked = true;
            break;
          }
        }
        if (blocked) continue;

        // Board front (+Z) faces approaching driver (-tangent angled gently inward toward asphalt)
        const faceX = -tmpTan.x * 0.78 - tmpLat.x * outerSide * 0.62;
        const faceZ = -tmpTan.z * 0.78 - tmpLat.z * outerSide * 0.62;
        const rotY = Math.atan2(faceX, faceZ);
        plan.chevronBoards.push({
          x,
          y: 0,
          z,
          rotY,
          scale: SCENERY_SCALES.chevronBoard,
          turnDir,
          t,
        });
        allPlaced.push({ x, z, radius: 3.2 });
      }
    }
  }

  // 9. Stage 4.2.3 Priority 2: TIRE STACKS — solid outer-corner runoff & chicane protection clusters
  if (budget.tireStacks > 0 && cornerPeaks.length > 0) {
    const tireOffset = roadEdge + 3.4;
    const tireClusterStepT = 2.6 / trackLen;
    const tireLeadT = (budget.barrierRunSegments * 5.8 + 7.5) / trackLen;
    for (let c = 0; c < cornerPeaks.length && plan.tireStacks.length < budget.tireStacks; c += 1) {
      const peak = cornerPeaks[c];
      const outerSide = peak.curv > 0 ? -1 : 1;
      for (let k = 0; k < 3 && plan.tireStacks.length < budget.tireStacks; k += 1) {
        const t = wrapT(peak.t + tireLeadT + k * tireClusterStepT);
        if (!isClearOfFeatures(t, 26)) continue;

        track.getPointAt(t, tmpPt);
        track.getLateralAt(t, tmpLat);
        const x = tmpPt.x + tmpLat.x * outerSide * tireOffset;
        const z = tmpPt.z + tmpLat.z * outerSide * tireOffset;

        if (!isClearOfAllRoad(x, z, 2.5)) continue;
        if (!isClearOfProps(x, z, 2.3)) continue;

        registerProp(plan.tireStacks, x, z, rng() * Math.PI * 2, SCENERY_SCALES.tireStack, 1.8);
      }
    }
  }

  // 10. Stage 4.2.5: ORDERED BRAKING DISTANCE MARKERS — 3-step progression (72u / 48u / 24u BEFORE corner)
  if (budget.brakeMarkers > 0 && cornerPeaks.length > 0) {
    const markerOffset = roadEdge + 4.6;
    const leadDists = [72.0, 48.0, 24.0];
    for (let c = 0; c < cornerPeaks.length && plan.brakeMarkers.length < budget.brakeMarkers; c += 1) {
      const peak = cornerPeaks[c];
      const outerSide = peak.curv > 0 ? -1 : 1;
      for (let mIdx = 0; mIdx < leadDists.length && plan.brakeMarkers.length < budget.brakeMarkers; mIdx += 1) {
        const leadDist = leadDists[mIdx];
        const t = wrapT(peak.t - leadDist / trackLen);
        if (!isClearOfFeatures(t, 24)) continue;

        track.getPointAt(t, tmpPt);
        track.getTangentAt(t, tmpTan);
        track.getLateralAt(t, tmpLat);

        const x = tmpPt.x + tmpLat.x * outerSide * markerOffset;
        const z = tmpPt.z + tmpLat.z * outerSide * markerOffset;
        if (!isClearOfAllRoad(x, z, 3.6)) continue;
        if (!isClearOfProps(x, z, 4.2)) continue;

        // Board front (+Z) faces directly into oncoming driver (-tangent)
        const rotY = Math.atan2(-tmpTan.x, -tmpTan.z);
        plan.brakeMarkers.push({
          x,
          y: 0,
          z,
          rotY,
          scale: SCENERY_SCALES.brakeMarker,
          distBeforeCorner: leadDist,
          cornerT: peak.t,
          t,
        });
        allPlaced.push({ x, z, radius: 2.8 });
      }
    }
  }

  // 11. Stage 4.2.5: LOW-POLY ROADSIDE BOULDERS — even sector distribution out in natural grass
  if (budget.boulders > 0) {
    const rockSectors = Math.max(1, budget.boulders);
    for (let i = 0; i < rockSectors && plan.boulders.length < budget.boulders; i += 1) {
      const t = wrapT((i + 0.25 + rng() * 0.50) / rockSectors);
      if (!isClearOfFeatures(t, 28)) continue;

      const curv = track.getCurvatureAt ? track.getCurvatureAt(t) : 0;
      const side = Math.abs(curv) > 0.014 ? (curv > 0 ? -1 : 1) : i % 2 === 0 ? -1 : 1;

      track.getPointAt(t, tmpPt);
      track.getLateralAt(t, tmpLat);
      const offset = roadEdge + 12.0 + rng() * 20.0;
      const x = tmpPt.x + tmpLat.x * side * offset;
      const z = tmpPt.z + tmpLat.z * side * offset;

      if (!isClearOfAllRoad(x, z, 10.5)) continue;
      if (!isClearOfProps(x, z, 10.5)) continue;

      const rotY = rng() * Math.PI * 2;
      const scale = SCENERY_SCALES.boulder * (0.78 + rng() * 0.64);
      registerProp(plan.boulders, x, z, rotY, scale, 5.5);
    }
  }

  return plan;
}

/**
 * Stage 4.2.4: Pure, deterministic planner for on-road red-and-white roadblock chicane obstacles.
 * Strictly validates straightness, visibility, start/finish clearance, ramp/landing clearance,
 * boost-pad clearance, road width, and generous open passage width (>= 15u).
 * Shared by both player OBB collision and AI obstacle navigation.
 *
 * @param {object} track
 * @param {object} [budgetOverride]
 * @param {() => number} [rngOverride]
 */
export function planTrackRoadblocks(track, budgetOverride = null, rngOverride = null) {
  const result = [];
  if (!track || !track.length || track.length < 260 || typeof track.getPointAt !== 'function') {
    return result;
  }
  const roadHW = track.roadHalfWidth || 16.5;
  if (roadHW < 14.0) return result; // Never narrow a tight road

  const archetype = (track.profile && track.profile.archetype) || 'Mixed Circuit';
  const budget = budgetOverride || SCENERY_PROFILE_BUDGETS[archetype] || SCENERY_PROFILE_BUDGETS['Mixed Circuit'];
  const maxSections = budget.roadblockSections || 0;
  if (maxSections <= 0) return result;

  const trackLen = track.length;
  const rng = rngOverride || createSeededRng(computeTrackSeed(track) ^ 0x51a7c3);
  const rbHalfWidth = 7.25; // 14.5u wide barricade -> leaves >= 18.5u wide open passage on 33u road!
  const doubleSpacing = 46.0; // Longitudinal distance between alternating S-chicane barricades
  const minSectionGapT = 115.0 / trackLen;
  const maxCurvAllowed = 0.0088;

  const tmpPt = new THREE.Vector3();
  const tmpLat = new THREE.Vector3();

  function isSafeRoadblockT(t) {
    // 1. Clear of Start/Finish arch & grid (±65u)
    if (circularDistT(t, 0) < 65.0 / trackLen) return false;

    // 2. Clear of every ramp approach (-28u), body, and full landing zone (+65u)
    const ramps = track.ramps || [];
    for (let i = 0; i < ramps.length; i += 1) {
      const r = ramps[i];
      const rStart = wrapT(r.tStart || 0);
      if (wrapT(rStart - t) < 28.0 / trackLen) return false;
      if (wrapT(t - rStart) < ((r.length || 18) + 65.0) / trackLen) return false;
    }

    // 3. Clear of every boost pad (-24u before through +36u after)
    const pads = track.boostPads || [];
    for (let i = 0; i < pads.length; i += 1) {
      const b = pads[i];
      const bStart = wrapT(b.tStart || 0);
      if (wrapT(bStart - t) < 24.0 / trackLen) return false;
      if (wrapT(t - bStart) < ((b.length || 16) + 36.0) / trackLen) return false;
    }

    // 4. Straightness & visibility window: low curvature across [-32u, +32u]
    if (typeof track.getCurvatureAt === 'function') {
      for (const offsetU of [-32, -20, -10, 0, 10, 20, 32]) {
        const sampleT = wrapT(t + offsetU / trackLen);
        if (Math.abs(track.getCurvatureAt(sampleT)) > maxCurvAllowed) return false;
      }
    }
    return true;
  }

  // Score candidate t positions around the circuit (prefer straightest, clearest stretches)
  const slots = 48;
  const candidates = [];
  for (let i = 0; i < slots; i += 1) {
    const t = wrapT((i + 0.5) / slots);
    if (!isSafeRoadblockT(t)) continue;
    let curvSum = 0;
    if (typeof track.getCurvatureAt === 'function') {
      for (const d of [-18, 0, 18]) {
        curvSum += Math.abs(track.getCurvatureAt(wrapT(t + d / trackLen)));
      }
    }
    candidates.push({ t, score: curvSum });
  }
  candidates.sort((a, b) => a.score - b.score);

  const sectionTs = [];
  let startSide = rng() < 0.5 ? -1 : 1;

  function pushBarricade(t, blockSide, sectionId) {
    // Barricade covers [roadEdge side] inward by 14.5u; open passage is on the opposite side
    const latCenter = blockSide * (roadHW - rbHalfWidth);
    const blockMinLat = latCenter - rbHalfWidth;
    const blockMaxLat = latCenter + rbHalfWidth;
    const passMinLat = blockSide < 0 ? blockMaxLat : -roadHW;
    const passMaxLat = blockSide < 0 ? roadHW : blockMinLat;
    const safePassLane = (passMinLat + passMaxLat) * 0.5;

    track.getPointAt(t, tmpPt);
    track.getLateralAt(t, tmpLat);
    const x = tmpPt.x + tmpLat.x * latCenter;
    const z = tmpPt.z + tmpLat.z * latCenter;
    // Align local +X (barricade width) along track lateral vector (perpendicular to road)
    const rotY = Math.atan2(-tmpLat.z, tmpLat.x);

    result.push({
      id: result.length,
      sectionId,
      t,
      x,
      y: 0,
      z,
      rotY,
      scale: SCENERY_SCALES.roadblock,
      blockSide,
      latCenter,
      halfWidth: rbHalfWidth,
      blockMinLat,
      blockMaxLat,
      passMinLat,
      passMaxLat,
      safePassLane,
    });
  }

  for (let i = 0; i < candidates.length && sectionTs.length < maxSections; i += 1) {
    const t0 = candidates[i].t;
    let tooClose = false;
    for (let j = 0; j < sectionTs.length; j += 1) {
      if (circularDistT(t0, sectionTs[j]) < minSectionGapT) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const sectionId = sectionTs.length;
    const side0 = sectionId % 2 === 0 ? startSide : -startSide;
    pushBarricade(t0, side0, sectionId);

    // On Technical & Chicane Sprint, upgrade the first eligible long straight into an alternating S-chicane
    if (budget.roadblockAllowDouble && sectionId < 2) {
      const t1 = wrapT(t0 + doubleSpacing / trackLen);
      let secondClear = isSafeRoadblockT(t1);
      if (secondClear) {
        for (let j = 0; j < sectionTs.length; j += 1) {
          if (circularDistT(t1, sectionTs[j]) < minSectionGapT * 0.75) {
            secondClear = false;
            break;
          }
        }
      }
      if (secondClear) {
        pushBarricade(t1, -side0, sectionId);
      }
    }

    sectionTs.push(t0);
  }

  return result;
}

/**
 * Bake a loaded GLTF scene's sub-meshes into a single vertex-colored BufferGeometry
 * centered on XZ with minY = 0 so it sits flush on the grass plane (1 draw call per prop type).
 */
function bakeGltfToSingleGeometry(root) {
  root.updateMatrixWorld(true);
  const parts = [];
  const color = new THREE.Color();

  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry) return;
    let g = obj.geometry.clone();
    g.applyMatrix4(obj.matrixWorld);
    if (g.index) {
      const nonIdx = g.toNonIndexed();
      g.dispose();
      g = nonIdx;
    }
    if (!g.attributes.normal) {
      g.computeVertexNormals();
    }

    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (mat && mat.color) {
      color.copy(mat.color);
    } else {
      color.setHex(0xffffff);
    }

    const pos = g.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i += 1) {
      colors[i * 3] = color.r;
      colors[i * 3 + 1] = color.g;
      colors[i * 3 + 2] = color.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    // Keep only position, normal, color so mergeGeometries never fails on mismatched UV attributes
    for (const attrName of Object.keys(g.attributes)) {
      if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'color') {
        g.deleteAttribute(attrName);
      }
    }
    parts.push(g);
  });

  if (parts.length === 0) return null;
  const merged = mergeGeometries(parts, false);
  for (let i = 0; i < parts.length; i += 1) {
    parts[i].dispose();
  }
  if (!merged) return null;

  merged.computeBoundingBox();
  const bb = merged.boundingBox;
  if (bb) {
    const cx = (bb.min.x + bb.max.x) * 0.5;
    const cz = (bb.min.z + bb.max.z) * 0.5;
    merged.translate(-cx, -bb.min.y, -cz);
  }
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Helper to create a non-indexed, vertex-colored, UV-stripped primitive part for procedural scenery.
 */
function makeColoredPart(rawGeom, hex, tx = 0, ty = 0, tz = 0, sx = 1, sy = 1, sz = 1, rz = 0) {
  const g = rawGeom.index ? rawGeom.toNonIndexed() : rawGeom.clone();
  rawGeom.dispose();
  if (sx !== 1 || sy !== 1 || sz !== 1) g.scale(sx, sy, sz);
  if (rz !== 0) g.rotateZ(rz);
  if (tx !== 0 || ty !== 0 || tz !== 0) g.translate(tx, ty, tz);
  g.computeVertexNormals();
  for (const attrName of Object.keys(g.attributes)) {
    if (attrName !== 'position' && attrName !== 'normal') {
      g.deleteAttribute(attrName);
    }
  }
  const c = new THREE.Color(hex);
  const pos = g.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i += 1) {
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

function finalizeProceduralParts(parts) {
  const merged = mergeGeometries(parts, false);
  for (let i = 0; i < parts.length; i += 1) parts[i].dispose();
  if (!merged) return null;
  merged.computeBoundingBox();
  if (merged.boundingBox) {
    const bb = merged.boundingBox;
    merged.translate(-(bb.min.x + bb.max.x) * 0.5, -bb.min.y, -(bb.min.z + bb.max.z) * 0.5);
  }
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Stage 4.2.5: High-contrast yellow-and-black directional chevron board (~60 tris).
 * `direction`: 'right' (arrow points > toward +X when viewed from +Z) or 'left' (points < toward -X).
 */
export function buildChevronBoardGeometry(direction = 'right') {
  const dirSign = direction === 'left' ? -1 : 1;
  const parts = [
    // Two dark-steel support posts
    makeColoredPart(new THREE.BoxGeometry(0.24, 3.0, 0.24), 0x374151, -1.35, 1.5, 0),
    makeColoredPart(new THREE.BoxGeometry(0.24, 3.0, 0.24), 0x374151, 1.35, 1.5, 0),
    // High-contrast racing-yellow backing board (never blends into red barriers or green grass)
    makeColoredPart(new THREE.BoxGeometry(4.4, 1.45, 0.22), 0xfacc15, 0, 3.15, 0),
    // Bold black directional chevron arrows pointing toward `direction` on front (+Z) face
    makeColoredPart(new THREE.BoxGeometry(0.42, 0.96, 0.08), 0x111827, -0.82, 3.36, 0.14, 1, 1, 1, 0.60 * dirSign),
    makeColoredPart(new THREE.BoxGeometry(0.42, 0.96, 0.08), 0x111827, -0.82, 2.92, 0.14, 1, 1, 1, -0.60 * dirSign),
    makeColoredPart(new THREE.BoxGeometry(0.42, 0.96, 0.08), 0x111827, 0.82, 3.36, 0.14, 1, 1, 1, 0.60 * dirSign),
    makeColoredPart(new THREE.BoxGeometry(0.42, 0.96, 0.08), 0x111827, 0.82, 2.92, 0.14, 1, 1, 1, -0.60 * dirSign),
  ];
  return finalizeProceduralParts(parts);
}

/** Stage 4.2.3 Priority 2: Low-poly 3-tier red/white/charcoal racing tire stack (~96 tris). */
export function buildTireStackGeometry() {
  const parts = [
    makeColoredPart(new THREE.CylinderGeometry(1.08, 1.12, 0.74, 8), 0x2b303a, 0, 0.37, 0),
    makeColoredPart(new THREE.CylinderGeometry(1.06, 1.08, 0.74, 8), 0xe53935, 0.04, 1.11, -0.02),
    makeColoredPart(new THREE.CylinderGeometry(1.04, 1.06, 0.74, 8), 0xf3f4f6, -0.03, 1.85, 0.03),
  ];
  return finalizeProceduralParts(parts);
}

/** Stage 4.2.3 Priority 3: Low-poly roadside braking/distance marker sign (~36 tris). */
export function buildBrakeMarkerGeometry() {
  const parts = [
    makeColoredPart(new THREE.BoxGeometry(0.22, 2.0, 0.22), 0x374151, 0, 1.0, 0),
    makeColoredPart(new THREE.BoxGeometry(1.7, 1.5, 0.18), 0xf8fafc, 0, 2.45, 0),
    makeColoredPart(new THREE.BoxGeometry(1.45, 0.26, 0.06), 0xe53935, 0, 2.82, 0.11),
    makeColoredPart(new THREE.BoxGeometry(1.45, 0.22, 0.06), 0x1e293b, 0, 2.38, 0.11),
    makeColoredPart(new THREE.BoxGeometry(1.45, 0.22, 0.06), 0x1e293b, 0, 1.98, 0.11),
  ];
  return finalizeProceduralParts(parts);
}

/** Stage 4.2.3 Priority 4: Low-poly faceted roadside rock/boulder cluster (~72 tris). */
export function buildBoulderGeometry() {
  const parts = [
    makeColoredPart(new THREE.DodecahedronGeometry(1.65, 0), 0x8b939c, 0, 0.95, 0, 1.15, 0.68, 0.98),
    makeColoredPart(new THREE.DodecahedronGeometry(0.95, 0), 0x767f89, 1.25, 0.52, 0.55, 1.0, 0.65, 0.92),
  ];
  return finalizeProceduralParts(parts);
}

/**
 * Stage 4.2.4: Low-poly red-and-white striped on-road chicane barricade (14.5u wide x 2.45u tall x 1.65u deep).
 * Distinct from roadside barriers: A-frame steel legs, bold alternating red/white striped top & lower rails,
 * and bright yellow warning beacons on top corners so it reads clearly from chase and hood cameras.
 */
export function buildRoadblockGeometry() {
  const parts = [];
  const totalW = 14.5;
  // 3 sturdy dark-steel A-frame legs/feet flush with asphalt (minY = 0)
  for (const lx of [-5.8, 0, 5.8]) {
    parts.push(makeColoredPart(new THREE.BoxGeometry(0.55, 0.28, 1.65), 0x263238, lx, 0.14, 0));
    parts.push(makeColoredPart(new THREE.BoxGeometry(0.42, 2.05, 0.42), 0x374151, lx, 1.15, 0));
  }
  // 8 bold alternating red-and-white striped main barricade segments (upper rail + lower rail)
  const stripes = 8;
  const segW = totalW / stripes;
  for (let i = 0; i < stripes; i += 1) {
    const sx = -totalW * 0.5 + (i + 0.5) * segW;
    const hexUpper = i % 2 === 0 ? 0xe53935 : 0xf8fafc;
    const hexLower = i % 2 === 0 ? 0xf8fafc : 0xe53935;
    parts.push(makeColoredPart(new THREE.BoxGeometry(segW, 0.82, 0.48), hexUpper, sx, 1.72, 0));
    parts.push(makeColoredPart(new THREE.BoxGeometry(segW, 0.48, 0.44), hexLower, sx, 0.88, 0));
  }
  // Bright amber/yellow warning beacons on both top ends for long-range visibility
  parts.push(makeColoredPart(new THREE.BoxGeometry(0.58, 0.34, 0.52), 0xfacc15, -6.4, 2.28, 0));
  parts.push(makeColoredPart(new THREE.BoxGeometry(0.58, 0.34, 0.52), 0xfacc15, 6.4, 2.28, 0));
  return finalizeProceduralParts(parts);
}

/**
 * Load & cache the 7 audited Kenney scenery GLBs + 4 lightweight procedural geometries ONCE at module scope.
 * Never re-fetches or re-decodes across Race Again or Draw New Track.
 */
export function loadSceneryAssets() {
  if (_cachedAssets) return Promise.resolve(_cachedAssets);
  if (_assetsPromise) return _assetsPromise;

  const loader = new GLTFLoader();
  const entries = Object.entries(SCENERY_URLS);

  _assetsPromise = Promise.all(
    entries.map(
      ([key, url]) =>
        new Promise((resolve) => {
          loader.load(
            url,
            (gltf) => {
              try {
                const geom = bakeGltfToSingleGeometry(gltf.scene);
                resolve([key, geom]);
              } catch {
                resolve([key, null]);
              }
            },
            undefined,
            () => resolve([key, null]),
          );
        }),
    ),
  ).then((results) => {
    const geos = Object.create(null);
    for (let i = 0; i < results.length; i += 1) {
      const [key, geom] = results[i];
      if (geom) geos[key] = geom;
    }
    // Stage 4.2.3 / 4.2.4 / 4.2.5: Procedural zero-texture vertex-colored prop geometries (share 1 material)
    geos.chevronLeft = buildChevronBoardGeometry('left');
    geos.chevronRight = buildChevronBoardGeometry('right');
    geos.chevronBoard = geos.chevronRight;
    geos.tireStack = buildTireStackGeometry();
    geos.brakeMarker = buildBrakeMarkerGeometry();
    geos.boulder = buildBoulderGeometry();
    geos.roadblock = buildRoadblockGeometry();

    if (!_sharedMaterial) {
      // Stage 4.2.6 / 4.2.7A: flatShading for crisp low-poly facets + subtle cool shadow-lift under ACES
      _sharedMaterial = new THREE.MeshLambertMaterial({
        vertexColors: true,
        flatShading: true,
        emissive: 0x1a2228,
        emissiveIntensity: 0.24,
      });
    }
    if (!_shadowGeo) {
      _shadowGeo = new THREE.CircleGeometry(1, 10);
      _shadowGeo.rotateX(-Math.PI * 0.5);
    }
    if (!_shadowMat) {
      _shadowMat = new THREE.MeshBasicMaterial({
        color: 0x1e3824,
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
      });
    }
    if (!_emissiveGeo) {
      _emissiveGeo = new THREE.IcosahedronGeometry(0.48, 0);
    }
    if (!_emissiveMat) {
      _emissiveMat = new THREE.MeshBasicMaterial({ color: 0xffd54f });
    }
    if (!_lightPoolGeo) {
      _lightPoolGeo = new THREE.PlaneGeometry(2, 2);
      _lightPoolGeo.rotateX(-Math.PI * 0.5);
    }
    if (!_lightPoolMat) {
      _lightPoolMat = new THREE.MeshBasicMaterial({
        map: getSharedLightPoolTexture(),
        transparent: true,
        opacity: 1.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
    }
    _cachedAssets = {
      geometries: geos,
      material: _sharedMaterial,
      shadowGeo: _shadowGeo,
      shadowMat: _shadowMat,
      emissiveGeo: _emissiveGeo,
      emissiveMat: _emissiveMat,
      lightPoolGeo: _lightPoolGeo,
      lightPoolMat: _lightPoolMat,
    };
    return _cachedAssets;
  });

  return _assetsPromise;
}

/**
 * Build a static THREE.Group containing up to 7 InstancedMeshes (1 draw call per active prop type).
 * Reuses shared cached BufferGeometries & shared MeshLambertMaterial.
 *
 * @param {ReturnType<typeof planTrackScenery>} plan
 * @param {{ geometries: Record<string, THREE.BufferGeometry>, material: THREE.Material }} assets
 */
export function createSceneryGroup(plan, assets, environment = null) {
  const group = new THREE.Group();
  group.name = 'track-scenery';
  group.matrixAutoUpdate = false;

  if (!plan || !assets || !assets.geometries || !assets.material) {
    return { group, drawCalls: 0, totalInstances: 0, dispose() {} };
  }

  const dummy = new THREE.Object3D();
  const tintColor = new THREE.Color();
  const envScenery = environment && environment.scenery ? environment.scenery : null;
  const instancedMeshes = [];
  const meshesByKey = Object.create(null);
  let totalInstances = 0;

  // Split directional chevron boards into left-turn (<) and right-turn (>) instanced meshes
  const chevronLeftItems = [];
  const chevronRightItems = [];
  if (plan.chevronBoards && plan.chevronBoards.length > 0) {
    for (let i = 0; i < plan.chevronBoards.length; i += 1) {
      const cb = plan.chevronBoards[i];
      if (cb.turnDir === 'left') chevronLeftItems.push(cb);
      else chevronRightItems.push(cb);
    }
  }

  const mappings = [
    ['tree', plan.trees],
    ['barrier', plan.barriers],
    ['grandstand', plan.grandstands],
    ['flag', plan.flags],
    ['cone', plan.cones],
    ['tent', plan.tents],
    ['lightPost', plan.lightPosts],
    ['chevronLeft', chevronLeftItems],
    ['chevronRight', chevronRightItems],
    ['tireStack', plan.tireStacks],
    ['brakeMarker', plan.brakeMarkers],
    ['boulder', plan.boulders],
    ['roadblock', plan.roadblocks],
  ];

  for (let m = 0; m < mappings.length; m += 1) {
    const [key, items] = mappings[m];
    const geom = assets.geometries[key];
    if (!geom || !items || items.length === 0) continue;

    const mesh = new THREE.InstancedMesh(geom, assets.material, items.length);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = true;
    mesh.matrixAutoUpdate = false;

    const tintHex =
      envScenery && key === 'tree'
        ? envScenery.treeTint
        : envScenery && key === 'boulder'
          ? envScenery.boulderTint
          : null;
    if (tintHex !== null && tintHex !== undefined) {
      tintColor.setHex(tintHex);
    }

    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      dummy.position.set(it.x, it.y, it.z);
      dummy.rotation.set(0, it.rotY, 0);
      if (it.scaleX !== undefined) {
        dummy.scale.set(it.scaleX, it.scaleY, it.scaleZ);
      } else {
        dummy.scale.setScalar(it.scale);
      }
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      if (tintHex !== null && tintHex !== undefined) {
        mesh.setColorAt(i, tintColor);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
    instancedMeshes.push(mesh);
    meshesByKey[key] = mesh;
    totalInstances += items.length;
  }

  // Stage 4.2.6 + Phase 4.5.2: 1-draw-call grounded contact shadow pass (reuses shared material)
  if (assets.shadowGeo && assets.shadowMat) {
    assets.shadowMat.color.setHex(envScenery ? envScenery.shadowColor : 0x1e3824);
    assets.shadowMat.opacity = envScenery ? envScenery.shadowOpacity : 0.22;
    const shadowSpecs = [];
    const sunShiftX = -0.45;
    const sunShiftZ = -0.25;

    for (let i = 0; i < (plan.trees ? plan.trees.length : 0); i += 1) {
      const it = plan.trees[i];
      const r = (it.scale / SCENERY_SCALES.tree) * 4.2;
      shadowSpecs.push({ x: it.x + sunShiftX * 3.4, z: it.z + sunShiftZ * 3.4, rotY: 0, sx: r, sz: r });
    }
    for (let i = 0; i < (plan.grandstands ? plan.grandstands.length : 0); i += 1) {
      const it = plan.grandstands[i];
      shadowSpecs.push({ x: it.x + sunShiftX * 3.0, z: it.z + sunShiftZ * 3.0, rotY: it.rotY, sx: 8.6, sz: 8.6 });
    }
    for (let i = 0; i < (plan.tents ? plan.tents.length : 0); i += 1) {
      const it = plan.tents[i];
      shadowSpecs.push({ x: it.x + sunShiftX * 2.4, z: it.z + sunShiftZ * 2.4, rotY: it.rotY, sx: 6.6, sz: 6.6 });
    }
    for (let i = 0; i < (plan.barriers ? plan.barriers.length : 0); i += 1) {
      const it = plan.barriers[i];
      shadowSpecs.push({ x: it.x + sunShiftX * 1.1, z: it.z + sunShiftZ * 1.1, rotY: it.rotY, sx: 6.4, sz: 1.7 });
    }
    for (let i = 0; i < (plan.tireStacks ? plan.tireStacks.length : 0); i += 1) {
      const it = plan.tireStacks[i];
      shadowSpecs.push({ x: it.x + sunShiftX * 0.9, z: it.z + sunShiftZ * 0.9, rotY: 0, sx: 1.45, sz: 1.45 });
    }
    for (let i = 0; i < (plan.boulders ? plan.boulders.length : 0); i += 1) {
      const it = plan.boulders[i];
      const r = it.scale * 2.1;
      shadowSpecs.push({ x: it.x + sunShiftX * 1.2, z: it.z + sunShiftZ * 1.2, rotY: it.rotY, sx: r * 1.15, sz: r });
    }
    for (let i = 0; i < (plan.roadblocks ? plan.roadblocks.length : 0); i += 1) {
      const it = plan.roadblocks[i];
      shadowSpecs.push({ x: it.x + sunShiftX * 1.0, z: it.z + sunShiftZ * 1.0, rotY: it.rotY, sx: 7.5, sz: 1.65 });
    }

    if (shadowSpecs.length > 0) {
      const shadowMesh = new THREE.InstancedMesh(assets.shadowGeo, assets.shadowMat, shadowSpecs.length);
      shadowMesh.castShadow = false;
      shadowMesh.receiveShadow = false;
      shadowMesh.frustumCulled = true;
      shadowMesh.matrixAutoUpdate = false;
      for (let i = 0; i < shadowSpecs.length; i += 1) {
        const s = shadowSpecs[i];
        dummy.position.set(s.x, 0.04, s.z);
        dummy.rotation.set(0, s.rotY, 0);
        dummy.scale.set(s.sx, 1, s.sz);
        dummy.updateMatrix();
        shadowMesh.setMatrixAt(i, dummy.matrix);
      }
      shadowMesh.instanceMatrix.needsUpdate = true;
      shadowMesh.computeBoundingSphere();
      group.add(shadowMesh);
      instancedMeshes.push(shadowMesh);
    }
  }

  // Stage 4.2.6 + Phase 4.5.2: 1-draw-call restrained warm-amber emissive accents (pop cleanly at Night)
  if (assets.emissiveGeo && assets.emissiveMat) {
    const bulbScale = envScenery && envScenery.emissiveBulbScale ? envScenery.emissiveBulbScale : 1.0;
    assets.emissiveMat.color.setHex(envScenery ? envScenery.emissiveBulbColor : 0xffd54f);
    const glowSpecs = [];
    for (let i = 0; i < (plan.lightPosts ? plan.lightPosts.length : 0); i += 1) {
      const it = plan.lightPosts[i];
      // Lamp head sits at ~14.1u height, extended ~2.3u along local +Z
      const gx = it.x + Math.sin(it.rotY) * 2.3;
      const gz = it.z + Math.cos(it.rotY) * 2.3;
      glowSpecs.push({ x: gx, y: 14.05, z: gz, s: 1.25 * bulbScale });
    }
    for (let i = 0; i < (plan.roadblocks ? plan.roadblocks.length : 0); i += 1) {
      const it = plan.roadblocks[i];
      const cosR = Math.cos(it.rotY);
      const sinR = Math.sin(it.rotY);
      for (const lx of [-6.4, 6.4]) {
        glowSpecs.push({
          x: it.x + lx * cosR,
          y: 2.48,
          z: it.z - lx * sinR,
          s: 0.72 * bulbScale,
        });
      }
    }

    if (glowSpecs.length > 0) {
      const glowMesh = new THREE.InstancedMesh(assets.emissiveGeo, assets.emissiveMat, glowSpecs.length);
      glowMesh.castShadow = false;
      glowMesh.receiveShadow = false;
      glowMesh.frustumCulled = true;
      glowMesh.matrixAutoUpdate = false;
      for (let i = 0; i < glowSpecs.length; i += 1) {
        const g = glowSpecs[i];
        dummy.position.set(g.x, g.y, g.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.setScalar(g.s);
        dummy.updateMatrix();
        glowMesh.setMatrixAt(i, dummy.matrix);
      }
      glowMesh.instanceMatrix.needsUpdate = true;
      glowMesh.computeBoundingSphere();
      group.add(glowMesh);
      instancedMeshes.push(glowMesh);
    }
  }

  // Phase 4.5.2D / 4.5.2E: Localized Night & Cycle warm lantern light pools (1 static InstancedMesh, 0 during Day)
  let poolMesh = null;
  const isNight = !!(environment && environment.timeOfDay === 'night');
  const isCycle = !!(environment && environment.timeOfDay === 'cycle');
  if (
    (isNight || isCycle) &&
    assets.lightPoolGeo &&
    assets.lightPoolMat &&
    plan.lightPosts &&
    plan.lightPosts.length > 0
  ) {
    const count = plan.lightPosts.length;
    poolMesh = new THREE.InstancedMesh(assets.lightPoolGeo, assets.lightPoolMat, count);
    poolMesh.castShadow = false;
    poolMesh.receiveShadow = false;
    poolMesh.frustumCulled = true;
    poolMesh.matrixAutoUpdate = false;
    // In Cycle mode start invisible in Daylight (0 draw calls, 0 overdraw until Sunset/Twilight fade-in)
    poolMesh.visible = isNight;
    assets.lightPoolMat.opacity = isNight ? 1.0 : 0.0;
    for (let i = 0; i < count; i += 1) {
      const it = plan.lightPosts[i];
      // Project 13.5u inward along lamp arm (+Z) so oval pool lands squarely on the asphalt & near curb
      const px = it.x + Math.sin(it.rotY) * 13.5;
      const pz = it.z + Math.cos(it.rotY) * 13.5;
      dummy.position.set(px, 0.038, pz);
      dummy.rotation.set(0, it.rotY, 0);
      // Elongated oval along road tangent (X=16.5u half-len, Z=11.5u half-width across lanes)
      dummy.scale.set(16.5, 1, 11.5);
      dummy.updateMatrix();
      poolMesh.setMatrixAt(i, dummy.matrix);
    }
    poolMesh.instanceMatrix.needsUpdate = true;
    poolMesh.computeBoundingSphere();
    group.add(poolMesh);
    instancedMeshes.push(poolMesh);
  }

  let disposed = false;

  return {
    group,
    drawCalls: instancedMeshes.length,
    totalInstances,
    hasLightPools: !!poolMesh,
    setCycleState(lightPoolAlpha, shadowOpacity, bulbR, bulbG, bulbB) {
      if (disposed) return;
      if (poolMesh && assets.lightPoolMat) {
        const a = lightPoolAlpha > 0.005 ? Math.min(1, lightPoolAlpha) : 0;
        poolMesh.visible = a > 0;
        assets.lightPoolMat.opacity = a;
      }
      if (assets.shadowMat && Number.isFinite(shadowOpacity)) {
        assets.shadowMat.opacity = shadowOpacity;
      }
      if (assets.emissiveMat && Number.isFinite(bulbR)) {
        assets.emissiveMat.color.setRGB(bulbR, bulbG, bulbB);
      }
    },
    displaceCone(instanceIndex, x, z, dirX, dirZ, scale) {
      if (disposed) return;
      const coneMesh = meshesByKey.cone;
      if (!coneMesh || instanceIndex < 0 || instanceIndex >= coneMesh.count) return;
      _coneDummy.position.set(x, 0.55, z);
      _coneDummy.rotation.set(Math.PI * 0.44, Math.atan2(dirX, dirZ), 0);
      _coneDummy.scale.setScalar(scale);
      _coneDummy.updateMatrix();
      coneMesh.setMatrixAt(instanceIndex, _coneDummy.matrix);
      coneMesh.instanceMatrix.needsUpdate = true;
    },
    resetCones(sourcePlan) {
      if (disposed) return;
      const coneMesh = meshesByKey.cone;
      if (!coneMesh || !sourcePlan || !sourcePlan.cones) return;
      const cones = sourcePlan.cones;
      const n = Math.min(coneMesh.count, cones.length);
      for (let i = 0; i < n; i += 1) {
        const it = cones[i];
        _coneDummy.position.set(it.x, it.y, it.z);
        _coneDummy.rotation.set(0, it.rotY, 0);
        _coneDummy.scale.setScalar(it.scale);
        _coneDummy.updateMatrix();
        coneMesh.setMatrixAt(i, _coneDummy.matrix);
      }
      coneMesh.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      // Dispose per-track InstancedMesh instance buffers ONLY; keep shared cached geometries & material!
      for (let i = 0; i < instancedMeshes.length; i += 1) {
        instancedMeshes[i].dispose();
      }
      instancedMeshes.length = 0;
      for (const k in meshesByKey) {
        meshesByKey[k] = null;
      }
      poolMesh = null;
      group.clear();
    },
  };
}

// ---------------------------------------------------------------------------
// Stage 4.2.2: Lightweight Scenery Collision System (OBB + Circle + Spatial Grid)
// Zero mesh collision, zero rigid-body libs, zero per-frame allocations.
// ---------------------------------------------------------------------------

const _coneDummy = new THREE.Object3D();
const _singleColScratch = {
  severity: 0,
  closingSpeed: 0,
  tier: 'none',
  contactX: 0,
  contactZ: 0,
  nx: 0,
  nz: 0,
};

export const SCENERY_COLLISION_SPECS = {
  carRadius: 1.35,           // Player car XZ collision radius (width ~2.1u)
  gridCellSize: 48.0,        // Spatial hash cell size (world units)
  barrier: { shape: 'obb', hx: 6.1, hz: 0.96, maxHeight: 3.1 },
  tree: { shape: 'circle', radius: 0.85, maxHeight: 11.0 },       // Trunk only (not canopy)
  lightPost: { shape: 'circle', radius: 0.45, maxHeight: 13.0 },  // Narrow pole base
  tent: { shape: 'obb', hx: 5.4, hz: 5.4, maxHeight: 8.5 },
  grandstand: { shape: 'obb', hx: 7.0, hz: 7.0, maxHeight: 12.5 },
  tireStack: { shape: 'circle', radius: 1.1, maxHeight: 3.0 },   // Solid 3-tier tire stack
  roadblock: { shape: 'obb', hx: 7.25, hz: 0.85, maxHeight: 2.6 }, // Stage 4.2.4: Solid on-road chicane barricade
  cone: { shape: 'cone', radius: 0.65, maxHeight: 2.0, knockDist: 3.6, speedKeep: 0.97 },
};

function hashGridCell(cx, cz) {
  return ((cx + 32768) << 16) | ((cz + 32768) & 0xffff);
}

/**
 * Build static scenery collision descriptors and a lightweight spatial hash grid ONCE per track.
 * Flags are intentionally excluded (non-collidable).
 *
 * @param {ReturnType<typeof planTrackScenery>} plan
 */
export function buildSceneryColliders(plan) {
  const cellSize = SCENERY_COLLISION_SPECS.gridCellSize;
  const invCellSize = 1 / cellSize;
  const carR = SCENERY_COLLISION_SPECS.carRadius;
  const colliders = [];
  const cells = new Map();

  if (!plan) {
    return { colliders, cells, cellSize, invCellSize };
  }

  function addCollider(entry, boundRadius) {
    const idx = colliders.length;
    entry.id = idx;
    entry.broadRadiusSq = (boundRadius + carR + 0.5) * (boundRadius + carR + 0.5);
    colliders.push(entry);

    const span = boundRadius + carR + 0.5;
    const minCx = Math.floor((entry.x - span) * invCellSize);
    const maxCx = Math.floor((entry.x + span) * invCellSize);
    const minCz = Math.floor((entry.z - span) * invCellSize);
    const maxCz = Math.floor((entry.z + span) * invCellSize);
    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cz = minCz; cz <= maxCz; cz += 1) {
        const key = hashGridCell(cx, cz);
        let bucket = cells.get(key);
        if (!bucket) {
          bucket = [];
          cells.set(key, bucket);
        }
        bucket.push(idx);
      }
    }
  }

  // 1. Barriers — solid oriented boxes (smooth sliding along connected corner walls)
  const bSpec = SCENERY_COLLISION_SPECS.barrier;
  const bBound = Math.hypot(bSpec.hx, bSpec.hz);
  for (let i = 0; i < (plan.barriers ? plan.barriers.length : 0); i += 1) {
    const it = plan.barriers[i];
    addCollider(
      {
        kind: 'barrier',
        shape: 'obb',
        x: it.x,
        z: it.z,
        cosR: Math.cos(it.rotY),
        sinR: Math.sin(it.rotY),
        hx: bSpec.hx,
        hz: bSpec.hz,
        radius: 0,
        maxHeight: bSpec.maxHeight,
        instanceIndex: i,
        knocked: false,
        scale: it.scaleX || SCENERY_SCALES.barrierX,
      },
      bBound,
    );
  }

  // 2. Trees — solid narrow trunk circle
  const tSpec = SCENERY_COLLISION_SPECS.tree;
  for (let i = 0; i < (plan.trees ? plan.trees.length : 0); i += 1) {
    const it = plan.trees[i];
    addCollider(
      {
        kind: 'tree',
        shape: 'circle',
        x: it.x,
        z: it.z,
        cosR: 1,
        sinR: 0,
        hx: 0,
        hz: 0,
        radius: tSpec.radius,
        maxHeight: tSpec.maxHeight,
        instanceIndex: i,
        knocked: false,
        scale: it.scale,
      },
      tSpec.radius,
    );
  }

  // 3. Floodlight Posts — solid narrow pole circle
  const lSpec = SCENERY_COLLISION_SPECS.lightPost;
  for (let i = 0; i < (plan.lightPosts ? plan.lightPosts.length : 0); i += 1) {
    const it = plan.lightPosts[i];
    addCollider(
      {
        kind: 'lightPost',
        shape: 'circle',
        x: it.x,
        z: it.z,
        cosR: 1,
        sinR: 0,
        hx: 0,
        hz: 0,
        radius: lSpec.radius,
        maxHeight: lSpec.maxHeight,
        instanceIndex: i,
        knocked: false,
        scale: it.scale,
      },
      lSpec.radius,
    );
  }

  // 4. Tents — solid main footprint OBB
  const tentSpec = SCENERY_COLLISION_SPECS.tent;
  const tentBound = Math.hypot(tentSpec.hx, tentSpec.hz);
  for (let i = 0; i < (plan.tents ? plan.tents.length : 0); i += 1) {
    const it = plan.tents[i];
    addCollider(
      {
        kind: 'tent',
        shape: 'obb',
        x: it.x,
        z: it.z,
        cosR: Math.cos(it.rotY),
        sinR: Math.sin(it.rotY),
        hx: tentSpec.hx,
        hz: tentSpec.hz,
        radius: 0,
        maxHeight: tentSpec.maxHeight,
        instanceIndex: i,
        knocked: false,
        scale: it.scale,
      },
      tentBound,
    );
  }

  // 5. Grandstands — solid outer footprint OBB
  const gsSpec = SCENERY_COLLISION_SPECS.grandstand;
  const gsBound = Math.hypot(gsSpec.hx, gsSpec.hz);
  for (let i = 0; i < (plan.grandstands ? plan.grandstands.length : 0); i += 1) {
    const it = plan.grandstands[i];
    addCollider(
      {
        kind: 'grandstand',
        shape: 'obb',
        x: it.x,
        z: it.z,
        cosR: Math.cos(it.rotY),
        sinR: Math.sin(it.rotY),
        hx: gsSpec.hx,
        hz: gsSpec.hz,
        radius: 0,
        maxHeight: gsSpec.maxHeight,
        instanceIndex: i,
        knocked: false,
        scale: it.scale,
      },
      gsBound,
    );
  }

  // 6. Cones — lightweight knock-away circle (never blocks or traps)
  const cSpec = SCENERY_COLLISION_SPECS.cone;
  for (let i = 0; i < (plan.cones ? plan.cones.length : 0); i += 1) {
    const it = plan.cones[i];
    addCollider(
      {
        kind: 'cone',
        shape: 'cone',
        x: it.x,
        z: it.z,
        cosR: 1,
        sinR: 0,
        hx: 0,
        hz: 0,
        radius: cSpec.radius,
        maxHeight: cSpec.maxHeight,
        instanceIndex: i,
        knocked: false,
        scale: it.scale,
      },
      cSpec.radius,
    );
  }

  // 6b. Stage 4.2.3: Tire Stacks — solid runoff protection circles
  const tsSpec = SCENERY_COLLISION_SPECS.tireStack;
  for (let i = 0; i < (plan.tireStacks ? plan.tireStacks.length : 0); i += 1) {
    const it = plan.tireStacks[i];
    addCollider(
      {
        kind: 'tireStack',
        shape: 'circle',
        x: it.x,
        z: it.z,
        cosR: 1,
        sinR: 0,
        hx: 0,
        hz: 0,
        radius: tsSpec.radius,
        maxHeight: tsSpec.maxHeight,
        instanceIndex: i,
        knocked: false,
        scale: it.scale,
      },
      tsSpec.radius,
    );
  }

  // 6c. Stage 4.2.4: Roadblock Chicanes — solid on-road oriented boxes (shared with AI navigation)
  const rbSpec = SCENERY_COLLISION_SPECS.roadblock;
  const rbBound = Math.hypot(rbSpec.hx, rbSpec.hz);
  for (let i = 0; i < (plan.roadblocks ? plan.roadblocks.length : 0); i += 1) {
    const it = plan.roadblocks[i];
    addCollider(
      {
        kind: 'roadblock',
        shape: 'obb',
        x: it.x,
        z: it.z,
        cosR: Math.cos(it.rotY),
        sinR: Math.sin(it.rotY),
        hx: it.halfWidth || rbSpec.hx,
        hz: rbSpec.hz,
        radius: 0,
        maxHeight: rbSpec.maxHeight,
        instanceIndex: i,
        knocked: false,
        scale: it.scale,
      },
      rbBound,
    );
  }

  // 7. Flags, Chevron Boards, Braking Markers & Distant Boulders — intentionally non-collidable

  return { colliders, cells, cellSize, invCellSize };
}

/**
 * Reset transient knocked-cone state on Race Again (zero allocations).
 */
export function resetSceneryColliders(colliderSystem, sceneryHandle = null, plan = null) {
  if (!colliderSystem || !colliderSystem.colliders) return;
  const list = colliderSystem.colliders;
  for (let i = 0; i < list.length; i += 1) {
    list[i].knocked = false;
  }
  if (sceneryHandle && typeof sceneryHandle.resetCones === 'function' && plan) {
    sceneryHandle.resetCones(plan);
  }
}

/**
 * Clean up all collision data when disposing/regenerating a track.
 */
export function disposeSceneryColliders(colliderSystem) {
  if (!colliderSystem) return;
  if (colliderSystem.colliders) colliderSystem.colliders.length = 0;
  if (colliderSystem.cells) colliderSystem.cells.clear();
}

/**
 * Zero-allocation per-frame player-vs-scenery collision resolution using the prebuilt spatial grid.
 * Reuses `resolveCircleCollision` from playerPhysics.js for consistent momentum/sliding/anti-stuck feel.
 *
 * @param {object} player
 * @param {ReturnType<typeof buildSceneryColliders>} colliderSystem
 * @param {{ severity: number, closingSpeed: number, contactX: number, contactZ: number, nx: number, nz: number }} outBest
 * @param {object | null} [sceneryHandle=null]
 * @returns {boolean} true if any scenery contact occurred
 */
export function resolvePlayerSceneryCollisions(player, colliderSystem, outBest, sceneryHandle = null) {
  if (outBest) {
    outBest.severity = 0;
    outBest.closingSpeed = 0;
  }
  if (!player || !colliderSystem || !colliderSystem.cells || colliderSystem.cells.size === 0) {
    return false;
  }

  const cx = Math.floor(player.x * colliderSystem.invCellSize);
  const cz = Math.floor(player.z * colliderSystem.invCellSize);
  const bucket = colliderSystem.cells.get(hashGridCell(cx, cz));
  if (!bucket || bucket.length === 0) return false;

  const colliders = colliderSystem.colliders;
  const carR = SCENERY_COLLISION_SPECS.carRadius;
  const py = player.y || 0;
  let hitAny = false;
  let bestSev = 0;

  for (let i = 0; i < bucket.length; i += 1) {
    const col = colliders[bucket[i]];
    if (!col || col.knocked) continue;
    if (py > col.maxHeight) continue;

    const dx = player.x - col.x;
    const dz = player.z - col.z;
    if (dx * dx + dz * dz > col.broadRadiusSq) continue;

    if (col.shape === 'circle') {
      if (resolveCircleCollision(player, col.x, col.z, 0, 0, carR + col.radius, _singleColScratch)) {
        hitAny = true;
        if (_singleColScratch.severity > bestSev) {
          bestSev = _singleColScratch.severity;
          if (outBest) {
            outBest.severity = _singleColScratch.severity;
            outBest.closingSpeed = _singleColScratch.closingSpeed;
            outBest.contactX = _singleColScratch.contactX;
            outBest.contactZ = _singleColScratch.contactZ;
            outBest.nx = _singleColScratch.nx;
            outBest.nz = _singleColScratch.nz;
          }
        }
      }
    } else if (col.shape === 'obb') {
      // Transform player offset into prop's local XZ frame
      const lx = dx * col.cosR - dz * col.sinR;
      const lz = dx * col.sinR + dz * col.cosR;

      let clx = lx < -col.hx ? -col.hx : lx > col.hx ? col.hx : lx;
      let clz = lz < -col.hz ? -col.hz : lz > col.hz ? col.hz : lz;

      // If car center penetrated inside the OBB, snap closest point to nearest outer face so car pushes outward
      const inside = Math.abs(lx) < col.hx && Math.abs(lz) < col.hz;
      if (inside) {
        const penX = col.hx - Math.abs(lx);
        const penZ = col.hz - Math.abs(lz);
        if (penX < penZ) {
          const sgn = lx >= 0 ? 1 : -1;
          // Push car cleanly outside the nearest X face before velocity resolution
          const outLx = sgn * (col.hx + carR + 0.06);
          player.x = col.x + outLx * col.cosR + lz * col.sinR;
          player.z = col.z - outLx * col.sinR + lz * col.cosR;
          clx = sgn * col.hx;
        } else {
          const sgn = lz >= 0 ? 1 : -1;
          const outLz = sgn * (col.hz + carR + 0.06);
          player.x = col.x + lx * col.cosR + outLz * col.sinR;
          player.z = col.z - lx * col.sinR + outLz * col.cosR;
          clz = sgn * col.hz;
        }
      }

      // Transform closest point back to world XZ and resolve via shared circle-vs-point helper
      const closestX = col.x + clx * col.cosR + clz * col.sinR;
      const closestZ = col.z - clx * col.sinR + clz * col.cosR;
      if (resolveCircleCollision(player, closestX, closestZ, 0, 0, carR, _singleColScratch) || inside) {
        hitAny = true;
        const sev = inside ? Math.max(_singleColScratch.severity, 0.25) : _singleColScratch.severity;
        if (sev > bestSev) {
          bestSev = sev;
          if (outBest) {
            outBest.severity = sev;
            outBest.closingSpeed = _singleColScratch.closingSpeed;
            outBest.contactX = closestX;
            outBest.contactZ = closestZ;
            outBest.nx = _singleColScratch.nx;
            outBest.nz = _singleColScratch.nz;
          }
        }
      }
    } else if (col.shape === 'cone') {
      // Lightweight knock-away cone: soft grazing scrub, displaces once, never traps or stops the car
      const hitR = carR + col.radius;
      if (dx * dx + dz * dz < hitR * hitR) {
        col.knocked = true;
        hitAny = true;
        const keep = SCENERY_COLLISION_SPECS.cone.speedKeep;
        player.speed *= keep;
        player.vx *= keep;
        player.vz *= keep;

        // Displace cone slightly forward/away along car velocity (or outward normal if stationary)
        const vLen = Math.hypot(player.vx, player.vz);
        let dirX = vLen > 1.0 ? player.vx / vLen : -dx;
        let dirZ = vLen > 1.0 ? player.vz / vLen : -dz;
        const dLen = Math.hypot(dirX, dirZ) || 1;
        dirX /= dLen;
        dirZ /= dLen;

        if (sceneryHandle && typeof sceneryHandle.displaceCone === 'function') {
          const knockDist = SCENERY_COLLISION_SPECS.cone.knockDist;
          sceneryHandle.displaceCone(
            col.instanceIndex,
            col.x + dirX * knockDist,
            col.z + dirZ * knockDist,
            dirX,
            dirZ,
            col.scale,
          );
        }

        const coneSev = Math.min(0.18, 0.08 + Math.abs(player.speed) * 0.0022);
        if (coneSev > bestSev) {
          bestSev = coneSev;
          if (outBest) {
            outBest.severity = coneSev;
            outBest.closingSpeed = Math.abs(player.speed) * 0.2;
            outBest.contactX = col.x;
            outBest.contactZ = col.z;
            outBest.nx = -dirX;
            outBest.nz = -dirZ;
          }
        }
      }
    }
  }

  return hitAny;
}
