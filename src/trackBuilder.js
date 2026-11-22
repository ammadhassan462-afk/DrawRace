import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CONFIG } from './config.js';

// Pre-allocated scratch vectors for zero-allocation runtime spline queries
const _tmpTan = new THREE.Vector3();
const _tmpP0 = new THREE.Vector3();
const _tmpP1 = new THREE.Vector3();

/**
 * 2D segment intersection helpers for closed-loop self-intersection validation.
 */
function cross2D(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function onSegment2D(ax, ay, bx, by, px, py) {
  return (
    px >= Math.min(ax, bx) - 1e-6 &&
    px <= Math.max(ax, bx) + 1e-6 &&
    py >= Math.min(ay, by) - 1e-6 &&
    py <= Math.max(ay, by) + 1e-6
  );
}

function segmentsIntersect2D(a, b, c, d) {
  const ax = a.x;
  const ay = a.z !== undefined ? a.z : a.y;
  const bx = b.x;
  const by = b.z !== undefined ? b.z : b.y;
  const cx = c.x;
  const cy = c.z !== undefined ? c.z : c.y;
  const dx = d.x;
  const dy = d.z !== undefined ? d.z : d.y;

  const d1 = cross2D(cx, cy, dx, dy, ax, ay);
  const d2 = cross2D(cx, cy, dx, dy, bx, by);
  const d3 = cross2D(ax, ay, bx, by, cx, cy);
  const d4 = cross2D(ax, ay, bx, by, dx, dy);

  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }

  if (Math.abs(d1) < 1e-6 && onSegment2D(cx, cy, dx, dy, ax, ay)) return true;
  if (Math.abs(d2) < 1e-6 && onSegment2D(cx, cy, dx, dy, bx, by)) return true;
  if (Math.abs(d3) < 1e-6 && onSegment2D(ax, ay, bx, by, cx, cy)) return true;
  if (Math.abs(d4) < 1e-6 && onSegment2D(ax, ay, bx, by, dx, dy)) return true;

  return false;
}

/**
 * Returns true if any two non-adjacent edges of the closed polygon cross each other.
 * Works on `{ x, y }` or `{ x, z }` point arrays.
 * @param {Array<{ x: number, y?: number, z?: number }>} points
 */
export function hasSelfIntersection(points) {
  const n = points.length;
  if (n < 4) return false;

  for (let i = 0; i < n; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % n];

    for (let j = i + 2; j < n; j += 1) {
      // Skip the edge that shares vertex 0 with edge 0
      if (i === 0 && j === n - 1) continue;

      const c = points[j];
      const d = points[(j + 1) % n];
      if (segmentsIntersect2D(a, b, c, d)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Normalize 2D points into centered 3D XZ Vector3 array scaled to `worldSize × worldSize`.
 * @param {Array<{ x: number, y?: number, z?: number }>} points2D
 * @param {number} [worldSize=CONFIG.trackWorldSize]
 */
export function normalizePointsToWorld(points2D, worldSize = CONFIG.trackWorldSize) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < points2D.length; i += 1) {
    const px = points2D[i].x;
    const pz = points2D[i].z !== undefined ? points2D[i].z : points2D[i].y;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (pz < minZ) minZ = pz;
    if (pz > maxZ) maxZ = pz;
  }

  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const maxSpan = Math.max(maxX - minX, maxZ - minZ, 1);
  const scale = worldSize / maxSpan;

  const out = [];
  for (let i = 0; i < points2D.length; i += 1) {
    const px = points2D[i].x;
    const pz = points2D[i].z !== undefined ? points2D[i].z : points2D[i].y;
    out.push(new THREE.Vector3((px - cx) * scale, 0, (pz - cz) * scale));
  }
  return out;
}

/**
 * Trim tiny closure-tail overshoot (1-3 points) when the player draws slightly past
 * the start dot before releasing pointerup, preventing false self-intersections at the seam.
 */
function repairClosureOvershoot(points2D) {
  if (!hasSelfIntersection(points2D) || points2D.length <= 12) {
    return { points: points2D, trimmed: false };
  }

  for (let trimEnd = 1; trimEnd <= 3; trimEnd += 1) {
    if (points2D.length - trimEnd < 10) break;
    const candidate = points2D.slice(0, points2D.length - trimEnd);
    if (!hasSelfIntersection(candidate)) {
      return { points: candidate, trimmed: true };
    }
  }

  for (let trimStart = 1; trimStart <= 2; trimStart += 1) {
    if (points2D.length - trimStart < 10) break;
    const candidate = points2D.slice(trimStart);
    if (!hasSelfIntersection(candidate)) {
      return { points: candidate, trimmed: true };
    }
  }

  return { points: points2D, trimmed: false };
}

/**
 * Resample a closed 2D/XZ polygon uniformly by arc length so CatmullRomCurve3
 * never suffers overshoot spikes from uneven drawing speed or closing gaps.
 */
function resampleClosedLoop(worldPoints, targetCount) {
  const n = worldPoints.length;
  if (n < 3) return worldPoints;

  const cumLen = new Float64Array(n + 1);
  cumLen[0] = 0;
  for (let i = 0; i < n; i += 1) {
    const a = worldPoints[i];
    const b = worldPoints[(i + 1) % n];
    cumLen[i + 1] = cumLen[i] + Math.hypot(b.x - a.x, b.z - a.z);
  }
  const totalLen = cumLen[n];
  if (totalLen < 1e-4) return worldPoints;

  const out = new Array(targetCount);
  let seg = 0;
  for (let k = 0; k < targetCount; k += 1) {
    const targetDist = (k / targetCount) * totalLen;
    while (seg < n - 1 && cumLen[seg + 1] < targetDist) {
      seg += 1;
    }
    const segStart = cumLen[seg];
    const segLen = Math.max(cumLen[seg + 1] - segStart, 1e-6);
    const u = (targetDist - segStart) / segLen;
    const a = worldPoints[seg];
    const b = worldPoints[(seg + 1) % n];
    out[k] = new THREE.Vector3(a.x + (b.x - a.x) * u, 0, a.z + (b.z - a.z) * u);
  }
  return out;
}

/**
 * Compute local turning radius at vertex i of a closed XZ loop using circumradius.
 * Straight segments return Infinity; 180-deg spikes return 0.
 */
function localTurnRadius(prev, curr, next) {
  const ax = curr.x - prev.x;
  const az = curr.z - prev.z;
  const bx = next.x - curr.x;
  const bz = next.z - curr.z;
  const cx = next.x - prev.x;
  const cz = next.z - prev.z;

  const a = Math.hypot(ax, az);
  const b = Math.hypot(bx, bz);
  const c = Math.hypot(cx, cz);
  if (a < 1e-5 || b < 1e-5) return 0;

  const cross = Math.abs(ax * bz - az * bx);
  const dot = ax * bx + az * bz;
  if (cross < 1e-5) {
    return dot >= 0 ? Infinity : 0;
  }
  return (a * b * c) / (2 * cross);
}

/**
 * Adaptive local curvature repair: relaxes ONLY vertices whose local turning radius
 * is tighter than `minSafeRadius` (and their 1-ring neighbors with half weight),
 * leaving straightaways and well-shaped curves untouched.
 */
function adaptiveRepairTightTurns(points, minSafeRadius, maxPasses = 28) {
  const n = points.length;
  let curr = points.map((p) => p.clone());
  let repaired = false;

  for (let pass = 0; pass < maxPasses; pass += 1) {
    const weights = new Float32Array(n);
    let anyTight = false;

    for (let i = 0; i < n; i += 1) {
      const prev = curr[(i - 1 + n) % n];
      const p = curr[i];
      const next = curr[(i + 1) % n];
      const radius = localTurnRadius(prev, p, next);

      if (radius < minSafeRadius) {
        anyTight = true;
        const severity = Math.min(1, (minSafeRadius - radius) / minSafeRadius);
        const w = 0.18 + 0.16 * severity; // up to 0.34 per neighbor
        if (w > weights[i]) weights[i] = w;
        const nPrev = (i - 1 + n) % n;
        const nNext = (i + 1) % n;
        if (w * 0.5 > weights[nPrev]) weights[nPrev] = w * 0.5;
        if (w * 0.5 > weights[nNext]) weights[nNext] = w * 0.5;
      }
    }

    if (!anyTight) break;
    repaired = true;

    const nextPts = new Array(n);
    for (let i = 0; i < n; i += 1) {
      const w = weights[i];
      if (w <= 0) {
        nextPts[i] = curr[i];
      } else {
        const prev = curr[(i - 1 + n) % n];
        const p = curr[i];
        const next = curr[(i + 1) % n];
        nextPts[i] = new THREE.Vector3(
          prev.x * w + p.x * (1 - 2 * w) + next.x * w,
          0,
          prev.z * w + p.z * (1 - 2 * w) + next.z * w,
        );
      }
    }
    curr = nextPts;
  }

  return { points: curr, repaired };
}

/**
 * Gently separate non-adjacent control points that are closer than `minClearance`
 * so nearby parallel lanes don't overlap, while preserving overall track layout.
 */
function repairCloseSections(points, minClearance, maxPasses = 10) {
  const n = points.length;
  let curr = points.map((p) => p.clone());
  let repaired = false;

  let totalLen = 0;
  for (let i = 0; i < n; i += 1) {
    const a = curr[i];
    const b = curr[(i + 1) % n];
    totalLen += Math.hypot(b.x - a.x, b.z - a.z);
  }
  const avgSeg = totalLen / Math.max(n, 1);
  const skip = Math.max(3, Math.ceil((minClearance * 1.55) / Math.max(avgSeg, 0.1)));
  const minClearSq = minClearance * minClearance;

  for (let pass = 0; pass < maxPasses; pass += 1) {
    const dxArr = new Float32Array(n);
    const dzArr = new Float32Array(n);
    let anyClose = false;

    for (let i = 0; i < n; i += 1) {
      for (let j = i + skip; j < n; j += 1) {
        if (n - (j - i) < skip) continue;
        const dx = curr[j].x - curr[i].x;
        const dz = curr[j].z - curr[i].z;
        const dSq = dx * dx + dz * dz;
        if (dSq < minClearSq && dSq > 1e-6) {
          anyClose = true;
          const dist = Math.sqrt(dSq);
          const push = Math.min(3.5, (minClearance - dist) * 0.28);
          const nx = dx / dist;
          const nz = dz / dist;
          dxArr[i] -= nx * push;
          dzArr[i] -= nz * push;
          dxArr[j] += nx * push;
          dzArr[j] += nz * push;
        }
      }
    }

    if (!anyClose) break;
    repaired = true;

    for (let i = 0; i < n; i += 1) {
      curr[i].x += dxArr[i];
      curr[i].z += dzArr[i];
    }
  }

  return { points: curr, repaired };
}

/**
 * Check sampled spline ribbon for true folds (inner edge moving backward)
 * and non-adjacent asphalt overlap.
 */
function inspectSampledRibbon(worldPoints) {
  const curve = new THREE.CatmullRomCurve3(worldPoints, true, 'catmullrom', 0.5);
  const segCount = CONFIG.trackSamples;
  const spaced = curve.getSpacedPoints(segCount);

  const halfTotal = CONFIG.roadHalfWidth + CONFIG.curbWidth;
  const tanX = new Float32Array(segCount);
  const tanZ = new Float32Array(segCount);
  const latX = new Float32Array(segCount);
  const latZ = new Float32Array(segCount);

  let totalLen = 0;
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

    const curr = spaced[i];
    const stepNext = spaced[i + 1];
    totalLen += Math.hypot(stepNext.x - curr.x, stepNext.z - curr.z);
  }

  // 1. Fold check (strict <= 0: true inverted/folded quad only)
  const foldIndices = [];
  for (let i = 0; i < segCount; i += 1) {
    const j = (i + 1) % segCount;
    const p0 = spaced[i];
    const p1 = spaced[j];

    const r0x = p0.x + latX[i] * halfTotal;
    const r0z = p0.z + latZ[i] * halfTotal;
    const r1x = p1.x + latX[j] * halfTotal;
    const r1z = p1.z + latZ[j] * halfTotal;

    const l0x = p0.x - latX[i] * halfTotal;
    const l0z = p0.z - latZ[i] * halfTotal;
    const l1x = p1.x - latX[j] * halfTotal;
    const l1z = p1.z - latZ[j] * halfTotal;

    const avgTx = (tanX[i] + tanX[j]) * 0.5;
    const avgTz = (tanZ[i] + tanZ[j]) * 0.5;

    const dotR = (r1x - r0x) * avgTx + (r1z - r0z) * avgTz;
    const dotL = (l1x - l0x) * avgTx + (l1z - l0z) * avgTz;
    if (dotR <= 0 || dotL <= 0) {
      foldIndices.push(i);
    }
  }
  if (foldIndices.length > 0) {
    return { ok: false, code: 'FOLD', foldIndices, segCount };
  }

  // 2. Non-adjacent asphalt overlap check (allow curbs to touch gently, reject overlapping asphalt)
  const minClearance = 2 * CONFIG.roadHalfWidth + 1.0;
  const minClearanceSq = minClearance * minClearance;
  const segLen = totalLen / segCount;
  const skipSamples = Math.max(5, Math.ceil((minClearance * 1.65) / Math.max(segLen, 0.1)));

  for (let i = 0; i < segCount; i += 1) {
    const pi = spaced[i];
    for (let j = i + skipSamples; j < segCount; j += 1) {
      if (segCount - (j - i) < skipSamples) continue;
      const pj = spaced[j];
      const dx = pj.x - pi.x;
      const dz = pj.z - pi.z;
      if (dx * dx + dz * dz < minClearanceSq) {
        return { ok: false, code: 'OVERLAP' };
      }
    }
  }

  return { ok: true, code: 'OK' };
}

/**
 * Repair-first track preparation pipeline shared by both DrawPad validation and 3D buildTrack.
 * Preserves the player's creative layout while locally smoothing tight kinks, trimming minor
 * closure overshoots, and gently separating close parallel lanes before ever rejecting.
 *
 * @param {Array<{ x: number, y?: number, z?: number }>} points2D
 * @returns {{ ok: boolean, repaired: boolean, reason: string, worldPoints: THREE.Vector3[] | null }}
 */
export function prepareTrackPoints(points2D) {
  // 1. Repair minor closure-tail overshoot before checking true self-intersection
  const closure = repairClosureOvershoot(points2D);
  if (hasSelfIntersection(closure.points)) {
    return {
      ok: false,
      repaired: false,
      reason: 'Track crosses itself — draw a non-crossing loop',
      worldPoints: null,
    };
  }

  const halfTotal = CONFIG.roadHalfWidth + CONFIG.curbWidth;
  // Control-polygon radius margin so CatmullRom interpolation never dips below halfTotal
  const minSafeRadius = halfTotal * 1.6;
  const targetClearance = 2 * CONFIG.roadHalfWidth + 2.5;
  const scalesToTry = [
    CONFIG.trackWorldSize,
    Math.round(CONFIG.trackWorldSize * 1.24),
    Math.round(CONFIG.trackWorldSize * 1.42),
  ];

  let lastCode = 'FOLD';

  for (let sIdx = 0; sIdx < scalesToTry.length; sIdx += 1) {
    const worldSize = scalesToTry[sIdx];
    const normalized = normalizePointsToWorld(closure.points, worldSize);

    // Uniform arc-length resampling eliminates uneven finger-speed overshoot & closure kinks
    const controlCount = Math.max(36, Math.min(72, Math.round(normalized.length * 1.35)));
    const resampled = resampleClosedLoop(normalized, controlCount);

    // Adaptive local repair only where curvature is tight (preserves straights & good bends)
    const tightRes = adaptiveRepairTightTurns(resampled, minSafeRadius, 60);
    // Gentle separation only where non-adjacent lanes come too close
    const closeRes = repairCloseSections(tightRes.points, targetClearance, 12);
    let finalPts = closeRes.repaired
      ? adaptiveRepairTightTurns(closeRes.points, minSafeRadius, 24).points
      : closeRes.points;

    let targetedRepair = false;

    // Targeted local relaxation on any remaining folded CatmullRom spline segments
    for (let fixIter = 0; fixIter < 10; fixIter += 1) {
      if (hasSelfIntersection(finalPts)) {
        lastCode = 'CROSS';
        break;
      }

      const check = inspectSampledRibbon(finalPts);
      if (check.ok) {
        const wasRepaired =
          closure.trimmed || tightRes.repaired || closeRes.repaired || targetedRepair || sIdx > 0;
        return {
          ok: true,
          repaired: wasRepaired,
          reason: wasRepaired ? 'Track ready (tight corners smoothed)' : '',
          worldPoints: finalPts,
        };
      }

      lastCode = check.code;
      if (check.code === 'FOLD' && check.foldIndices && check.foldIndices.length > 0) {
        targetedRepair = true;
        const n = finalPts.length;
        const weights = new Float32Array(n);
        for (let k = 0; k < check.foldIndices.length; k += 1) {
          const ctrlIdx = Math.floor((check.foldIndices[k] / check.segCount) * n) % n;
          for (let off = -2; off <= 2; off += 1) {
            const idx = (ctrlIdx + off + n) % n;
            const w = off === 0 ? 0.34 : Math.abs(off) === 1 ? 0.24 : 0.12;
            if (w > weights[idx]) weights[idx] = w;
          }
        }
        const nextPts = new Array(n);
        for (let i = 0; i < n; i += 1) {
          const w = weights[i];
          if (w <= 0) {
            nextPts[i] = finalPts[i];
          } else {
            const prev = finalPts[(i - 1 + n) % n];
            const p = finalPts[i];
            const next = finalPts[(i + 1) % n];
            nextPts[i] = new THREE.Vector3(
              prev.x * w + p.x * (1 - 2 * w) + next.x * w,
              0,
              prev.z * w + p.z * (1 - 2 * w) + next.z * w,
            );
          }
        }
        finalPts = nextPts;
      } else if (check.code === 'OVERLAP') {
        const sep = repairCloseSections(finalPts, targetClearance + 1.5, 6);
        if (!sep.repaired) break;
        targetedRepair = true;
        finalPts = sep.points;
      } else {
        break;
      }
    }
  }

  if (lastCode === 'OVERLAP') {
    return {
      ok: false,
      repaired: false,
      reason: 'Two track sections overlap — leave a little space between lanes',
      worldPoints: null,
    };
  }

  return {
    ok: false,
    repaired: false,
    reason: 'Sharp corner couldn\'t be smoothed — round out the sharpest spike',
    worldPoints: null,
  };
}

/**
 * Validate a drawn 2D loop using the repair-first pipeline.
 * @param {Array<{ x: number, y?: number, z?: number }>} points2D
 * @returns {{ ok: boolean, repaired: boolean, reason: string }}
 */
export function validateTrackGeometry(points2D) {
  const res = prepareTrackPoints(points2D);
  return { ok: res.ok, repaired: res.repaired, reason: res.reason };
}

/**
 * Procedural 512x512 asphalt texture with subtle surface grain, edge lines, and dashed center line.
 */
function createAsphaltTexture() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  // Base slate asphalt
  ctx.fillStyle = CONFIG.world.asphalt;
  ctx.fillRect(0, 0, size, size);

  // Subtle asphalt grain speckles (deterministic pseudo-random so it tiles cleanly)
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 4200; i += 1) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 2 + rand() * 3;
    const shade = rand() > 0.5 ? 'rgba(255,255,255,0.055)' : 'rgba(20,22,30,0.08)';
    ctx.fillStyle = shade;
    ctx.fillRect(x, y, w, w);
  }

  // Subtle darker tire-wear tracks
  ctx.fillStyle = 'rgba(30, 32, 42, 0.14)';
  ctx.fillRect(size * 0.2, 0, size * 0.14, size);
  ctx.fillRect(size * 0.66, 0, size * 0.14, size);

  // Crisp white road shoulder lines
  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.fillRect(10, 0, 10, size);
  ctx.fillRect(size - 20, 0, 10, size);

  // Dashed white center line
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  const dashWidth = 14;
  ctx.fillRect((size - dashWidth) * 0.5, 48, dashWidth, 180);
  ctx.fillRect((size - dashWidth) * 0.5, 304, dashWidth, 180);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Procedural 512x512 red/white alternating curb stripe texture.
 */
function createCurbTexture() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  const bands = 4;
  const bandHeight = size / bands;
  for (let i = 0; i < bands; i += 1) {
    ctx.fillStyle = i % 2 === 0 ? CONFIG.world.curbRed : '#FFFFFF';
    ctx.fillRect(0, i * bandHeight, size, bandHeight);
  }

  // Subtle shading bevel at outer curb edge
  const edgeGrad = ctx.createLinearGradient(0, 0, size, 0);
  edgeGrad.addColorStop(0, 'rgba(0,0,0,0.14)');
  edgeGrad.addColorStop(0.18, 'rgba(0,0,0,0)');
  edgeGrad.addColorStop(0.82, 'rgba(0,0,0,0)');
  edgeGrad.addColorStop(1, 'rgba(0,0,0,0.14)');
  ctx.fillStyle = edgeGrad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Procedural 512x512 sunlit cartoon meadow grass texture with subtle mowed bands
 * so speed is visually readable at all times.
 */
function createGrassTexture() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = CONFIG.world.grassLit;
  ctx.fillRect(0, 0, size, size);

  // Subtle alternating sunlit/shaded bands (cartoon arcade turf)
  ctx.fillStyle = 'rgba(74, 148, 40, 0.24)';
  ctx.fillRect(0, 0, size, size * 0.5);

  ctx.fillStyle = 'rgba(74, 148, 40, 0.14)';
  ctx.fillRect(0, 0, size * 0.5, size);

  // Crisp subtle tufts for motion reference
  let seed = 4242;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 600; i += 1) {
    const x = rand() * size;
    const y = rand() * size;
    ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,200,0.12)' : 'rgba(34,92,20,0.16)';
    ctx.fillRect(x, y, 4 + rand() * 5, 3 + rand() * 4);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  const repeat = Math.round(CONFIG.groundSize / 24);
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = 4;
  return tex;
}

/**
 * Procedural 256x256 black-and-white checkered start/finish strip texture.
 */
function createStartLineTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  const cols = 8;
  const rows = 4;
  const cw = size / cols;
  const ch = size / rows;

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      ctx.fillStyle = (r + c) % 2 === 0 ? '#FFFFFF' : '#141A26';
      ctx.fillRect(c * cw, r * ch, cw, ch);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Build a flat BufferGeometry ribbon between two lateral offsets [offsetA, offsetB]
 * along the sampled closed loop. Strictly flat on XZ (y = elevation), zero twisting.
 */
function buildRibbonGeometry(samples, laterals, distances, offsetA, offsetB, elevation, vTileLength) {
  const segCount = samples.length - 1; // samples[segCount] === samples[0]
  const vertCount = (segCount + 1) * 2;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices = new Uint32Array(segCount * 6);

  // Ensure offsetA > offsetB so triangle winding (b, a, d) and (a, c, d) always faces +Y
  const outer = Math.max(offsetA, offsetB);
  const inner = Math.min(offsetA, offsetB);

  for (let i = 0; i <= segCount; i += 1) {
    const idx = i % segCount;
    const p = samples[idx];
    const lat = laterals[idx];
    const vCoord = distances[i] / vTileLength;

    const v0 = i * 2;
    const v1 = v0 + 1;

    // Vertex 0 (+outer along lateral)
    positions[v0 * 3] = p.x + lat.x * outer;
    positions[v0 * 3 + 1] = elevation;
    positions[v0 * 3 + 2] = p.z + lat.z * outer;

    // Vertex 1 (+inner along lateral)
    positions[v1 * 3] = p.x + lat.x * inner;
    positions[v1 * 3 + 1] = elevation;
    positions[v1 * 3 + 2] = p.z + lat.z * inner;

    // Up-facing normals
    normals[v0 * 3] = 0;
    normals[v0 * 3 + 1] = 1;
    normals[v0 * 3 + 2] = 0;
    normals[v1 * 3] = 0;
    normals[v1 * 3 + 1] = 1;
    normals[v1 * 3 + 2] = 0;

    // UVs
    uvs[v0 * 2] = 1;
    uvs[v0 * 2 + 1] = vCoord;
    uvs[v1 * 2] = 0;
    uvs[v1 * 2 + 1] = vCoord;
  }

  for (let i = 0; i < segCount; i += 1) {
    const a = i * 2;
    const b = a + 1;
    const c = (i + 1) * 2;
    const d = c + 1;
    const base = i * 6;

    // CCW when viewed from +Y: (b, a, d) and (a, c, d)
    indices[base] = b;
    indices[base + 1] = a;
    indices[base + 2] = d;

    indices[base + 3] = a;
    indices[base + 4] = c;
    indices[base + 5] = d;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Merge two indexed BufferGeometries that share identical attribute layout (used to combine left+right curbs into 1 draw call).
 */
function mergeSimpleGeometries(geoA, geoB) {
  const posA = geoA.attributes.position.array;
  const posB = geoB.attributes.position.array;
  const normA = geoA.attributes.normal.array;
  const normB = geoB.attributes.normal.array;
  const uvA = geoA.attributes.uv.array;
  const uvB = geoB.attributes.uv.array;
  const idxA = geoA.index.array;
  const idxB = geoB.index.array;

  const vertOffset = posA.length / 3;

  const positions = new Float32Array(posA.length + posB.length);
  positions.set(posA, 0);
  positions.set(posB, posA.length);

  const normals = new Float32Array(normA.length + normB.length);
  normals.set(normA, 0);
  normals.set(normB, normA.length);

  const uvs = new Float32Array(uvA.length + uvB.length);
  uvs.set(uvA, 0);
  uvs.set(uvB, uvA.length);

  const indices = new Uint32Array(idxA.length + idxB.length);
  indices.set(idxA, 0);
  for (let i = 0; i < idxB.length; i += 1) {
    indices[idxA.length + i] = idxB[i] + vertOffset;
  }

  geoA.dispose();
  geoB.dispose();

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Build the flat checkered Start/Finish strip quad at t = 0.
 */
function buildStartStripMesh(origin, tangent, lateral, texture) {
  const hw = CONFIG.roadHalfWidth;
  const hl = CONFIG.startLineLength * 0.5;
  const y = 0.04;

  // 4 corners on XZ plane
  const positions = new Float32Array([
    origin.x - lateral.x * hw - tangent.x * hl, y, origin.z - lateral.z * hw - tangent.z * hl, // 0: left-back
    origin.x + lateral.x * hw - tangent.x * hl, y, origin.z + lateral.z * hw - tangent.z * hl, // 1: right-back
    origin.x - lateral.x * hw + tangent.x * hl, y, origin.z - lateral.z * hw + tangent.z * hl, // 2: left-front
    origin.x + lateral.x * hw + tangent.x * hl, y, origin.z + lateral.z * hw + tangent.z * hl, // 3: right-front
  ]);

  const normals = new Float32Array([
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
  ]);

  const uvs = new Float32Array([
    0, 0,
    1, 0,
    0, 1,
    1, 1,
  ]);

  // CCW from +Y: (0, 1, 2) and (1, 3, 2)
  const indices = new Uint16Array([0, 1, 2, 1, 3, 2]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();

  const mat = new THREE.MeshLambertMaterial({
    map: texture,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  return new THREE.Mesh(geo, mat);
}

/**
 * Build the Start/Finish Arch Gate at t = 0 as ONE merged BufferGeometry with vertex colors (1 draw call).
 * Two steel-gray pillars flanking the road + overhead arcade-blue banner with checkered ends.
 */
function buildStartArchMesh(origin, tangent) {
  const spanHalf = CONFIG.roadHalfWidth + CONFIG.curbWidth + 0.9;
  const pillarHeight = 7.4;
  const bannerY = 6.2;
  const bannerHeight = 1.7;
  const bannerDepth = 0.55;
  const tmpColor = new THREE.Color();

  const parts = [];
  function addBox(w, h, d, hex, x, y, z) {
    const raw = new THREE.BoxGeometry(w, h, d);
    const geo = raw.toNonIndexed();
    raw.dispose();
    geo.deleteAttribute('uv');
    geo.translate(x, y, z);
    const count = geo.attributes.position.count;
    const colors = new Float32Array(count * 3);
    tmpColor.setHex(hex);
    for (let i = 0; i < count; i += 1) {
      colors[i * 3] = tmpColor.r;
      colors[i * 3 + 1] = tmpColor.g;
      colors[i * 3 + 2] = tmpColor.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    parts.push(geo);
  }

  // Left & right pillars + concrete bases
  addBox(0.75, pillarHeight, 0.75, 0x5c6b7e, -spanHalf, pillarHeight * 0.5, 0);
  addBox(0.75, pillarHeight, 0.75, 0x5c6b7e, spanHalf, pillarHeight * 0.5, 0);
  addBox(1.25, 0.65, 1.25, 0x3b4758, -spanHalf, 0.325, 0);
  addBox(1.25, 0.65, 1.25, 0x3b4758, spanHalf, 0.325, 0);

  // Overhead frame rail (top & bottom dark-blue trim)
  const totalSpan = spanHalf * 2 + 0.75;
  addBox(totalSpan, 0.22, bannerDepth + 0.14, 0x082858, 0, bannerY + bannerHeight * 0.5 + 0.1, 0);
  addBox(totalSpan, 0.22, bannerDepth + 0.14, 0x082858, 0, bannerY - bannerHeight * 0.5 - 0.1, 0);

  // Center arcade-blue banner
  const centerWidth = totalSpan * 0.52;
  addBox(centerWidth, bannerHeight, bannerDepth, 0x0858d8, 0, bannerY, 0);

  // Checkered left & right banner wings (2 rows × 4 cols on each side)
  const sideWidth = (totalSpan - centerWidth) * 0.5;
  const cols = 4;
  const rows = 2;
  const cellW = sideWidth / cols;
  const cellH = bannerHeight / rows;

  for (let side = -1; side <= 1; side += 2) {
    const startX = side * (centerWidth * 0.5);
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const isDark = (r + c) % 2 === 0;
        const cx = startX + side * ((c + 0.5) * cellW);
        const cy = bannerY - bannerHeight * 0.5 + (r + 0.5) * cellH;
        addBox(cellW, cellH, bannerDepth, isDark ? 0x162032 : 0xffffff, cx, cy, 0);
      }
    }
  }

  const mergedGeo = mergeGeometries(parts, false);
  for (let i = 0; i < parts.length; i += 1) {
    parts[i].dispose();
  }
  mergedGeo.computeBoundingSphere();

  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const archMesh = new THREE.Mesh(mergedGeo, mat);
  archMesh.position.set(origin.x, 0, origin.z);
  // Align local -Z with forward tangent so pillars sit along local +-X (across the road)
  archMesh.rotation.y = Math.atan2(-tangent.x, -tangent.z);
  archMesh.castShadow = false;
  archMesh.receiveShadow = false;
  return archMesh;
}

/**
 * Build the complete 3D track (spline, road ribbon, curbs, start strip, ground plane).
 * @param {Array<{ x: number, y?: number, z?: number }>} points2D
 */
export function buildTrack(points2D) {
  const prepared = prepareTrackPoints(points2D);
  const worldPoints = prepared.worldPoints || normalizePointsToWorld(points2D, CONFIG.trackWorldSize);
  const curve = new THREE.CatmullRomCurve3(worldPoints, true, 'catmullrom', 0.5);
  const length = curve.getLength();

  const segCount = CONFIG.trackSamples;
  const spaced = curve.getSpacedPoints(segCount); // length = segCount + 1

  // Precompute XZ laterals, cumulative distances, and flat lookup tables for windowed nearest-point projection
  const laterals = new Array(segCount);
  const distances = new Float32Array(segCount + 1);
  const sampleX = new Float32Array(segCount);
  const sampleZ = new Float32Array(segCount);
  const sampleTanX = new Float32Array(segCount);
  const sampleTanZ = new Float32Array(segCount);
  const sampleLatX = new Float32Array(segCount);
  const sampleLatZ = new Float32Array(segCount);
  distances[0] = 0;

  for (let i = 0; i < segCount; i += 1) {
    const prev = spaced[(i - 1 + segCount) % segCount];
    const next = spaced[(i + 1) % segCount];
    const tx = next.x - prev.x;
    const tz = next.z - prev.z;
    const tLen = Math.hypot(tx, tz) || 1;
    const ux = tx / tLen;
    const uz = tz / tLen;
    // Lateral vector strictly on XZ plane: (-tangent.z, 0, tangent.x) normalized
    laterals[i] = new THREE.Vector3(-uz, 0, ux);

    const curr = spaced[i];
    sampleX[i] = curr.x;
    sampleZ[i] = curr.z;
    sampleTanX[i] = ux;
    sampleTanZ[i] = uz;
    sampleLatX[i] = -uz;
    sampleLatZ[i] = ux;

    const stepNext = spaced[i + 1];
    distances[i + 1] = distances[i] + Math.hypot(stepNext.x - curr.x, stepNext.z - curr.z);
  }

  // Textures (all procedural 512/256 power-of-2)
  const asphaltTex = createAsphaltTexture();
  const curbTex = createCurbTexture();
  const grassTex = createGrassTexture();
  const startLineTex = createStartLineTexture();

  // 1. Road ribbon (flat BufferGeometry)
  const roadGeo = buildRibbonGeometry(
    spaced,
    laterals,
    distances,
    CONFIG.roadHalfWidth,
    -CONFIG.roadHalfWidth,
    0.02,
    18,
  );
  const roadMat = new THREE.MeshLambertMaterial({ map: asphaltTex });
  const roadMesh = new THREE.Mesh(roadGeo, roadMat);

  // 2. Red/white curbs on both edges (merged into 1 mesh = 1 draw call)
  const rightCurbGeo = buildRibbonGeometry(
    spaced,
    laterals,
    distances,
    CONFIG.roadHalfWidth + CONFIG.curbWidth,
    CONFIG.roadHalfWidth,
    0.025,
    10,
  );
  const leftCurbGeo = buildRibbonGeometry(
    spaced,
    laterals,
    distances,
    -CONFIG.roadHalfWidth,
    -(CONFIG.roadHalfWidth + CONFIG.curbWidth),
    0.025,
    10,
  );
  const curbsGeo = mergeSimpleGeometries(rightCurbGeo, leftCurbGeo);
  const curbsMat = new THREE.MeshLambertMaterial({ map: curbTex });
  const curbsMesh = new THREE.Mesh(curbsGeo, curbsMat);

  // 3. Checkered start/finish strip at t = 0
  const startPos = curve.getPointAt(0, new THREE.Vector3());
  const startTan = curve.getTangentAt(0, new THREE.Vector3());
  startTan.y = 0;
  startTan.normalize();
  const startLat = new THREE.Vector3(-startTan.z, 0, startTan.x).normalize();
  const startMesh = buildStartStripMesh(startPos, startTan, startLat, startLineTex);

  // 4. Merged Start/Finish Arch Gate at t = 0 (1 draw call)
  const archMesh = buildStartArchMesh(startPos, startTan);

  // 5. Sunlit meadow grass ground plane
  const groundGeo = new THREE.PlaneGeometry(CONFIG.groundSize, CONFIG.groundSize);
  groundGeo.rotateX(-Math.PI / 2);
  const groundMat = new THREE.MeshLambertMaterial({ map: grassTex });
  const groundMesh = new THREE.Mesh(groundGeo, groundMat);

  const group = new THREE.Group();
  group.add(groundMesh, roadMesh, curbsMesh, startMesh, archMesh);

  function wrapT(t) {
    const wrapped = t % 1;
    return wrapped < 0 ? wrapped + 1 : wrapped;
  }

  /**
   * Write world position at spline parameter t into pre-allocated `out`.
   */
  function getPointAt(t, out) {
    curve.getPointAt(wrapT(t), out);
    out.y = 0;
    return out;
  }

  /**
   * Write unit XZ forward tangent at spline parameter t into pre-allocated `out`.
   */
  function getTangentAt(t, out) {
    const wt = wrapT(t);
    const eps = 0.001;
    curve.getPointAt(wrapT(wt - eps), _tmpP0);
    curve.getPointAt(wrapT(wt + eps), _tmpP1);
    out.set(_tmpP1.x - _tmpP0.x, 0, _tmpP1.z - _tmpP0.z);
    if (out.lengthSq() < 1e-8) {
      out.set(0, 0, -1);
    } else {
      out.normalize();
    }
    return out;
  }

  /**
   * Write unit XZ lateral vector (-tangent.z, 0, tangent.x) at t into pre-allocated `out`.
   */
  function getLateralAt(t, out) {
    getTangentAt(t, _tmpTan);
    out.set(-_tmpTan.z, 0, _tmpTan.x);
    if (out.lengthSq() < 1e-8) {
      out.set(1, 0, 0);
    } else {
      out.normalize();
    }
    return out;
  }

  /**
   * Windowed nearest-point projection onto the closed track centerline around `hintT`.
   * Writes { t, lateralDist, tanX, tanZ } into caller-supplied `out` with zero allocations.
   */
  function projectPointNear(x, z, hintT, out) {
    const wrappedHint = wrapT(hintT);
    const centerIdx = Math.floor(wrappedHint * segCount) % segCount;
    const halfWindow = 28;

    let bestIdx = centerIdx;
    let bestSegFrac = 0;
    let bestDistSq = Infinity;
    let bestProjX = 0;
    let bestProjZ = 0;

    for (let offset = -halfWindow; offset <= halfWindow; offset += 1) {
      const i = (centerIdx + offset + segCount) % segCount;
      const j = (i + 1) % segCount;

      const ax = sampleX[i];
      const az = sampleZ[i];
      const abx = sampleX[j] - ax;
      const abz = sampleZ[j] - az;
      const abLenSq = abx * abx + abz * abz;
      let u = 0;
      if (abLenSq > 1e-8) {
        u = ((x - ax) * abx + (z - az) * abz) / abLenSq;
        if (u < 0) u = 0;
        else if (u > 1) u = 1;
      }

      const px = ax + abx * u;
      const pz = az + abz * u;
      const dx = x - px;
      const dz = z - pz;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
        bestSegFrac = u;
        bestProjX = px;
        bestProjZ = pz;
      }
    }

    const tx = sampleTanX[bestIdx];
    const tz = sampleTanZ[bestIdx];
    const lx = sampleLatX[bestIdx];
    const lz = sampleLatZ[bestIdx];

    out.t = wrapT((bestIdx + bestSegFrac) / segCount);
    out.lateralDist = (x - bestProjX) * lx + (z - bestProjZ) * lz;
    out.tanX = tx;
    out.tanZ = tz;
    return out;
  }

  function dispose() {
    roadGeo.dispose();
    roadMat.dispose();
    asphaltTex.dispose();

    curbsGeo.dispose();
    curbsMat.dispose();
    curbTex.dispose();

    startMesh.geometry.dispose();
    startMesh.material.dispose();
    startLineTex.dispose();

    archMesh.geometry.dispose();
    archMesh.material.dispose();

    groundGeo.dispose();
    groundMat.dispose();
    grassTex.dispose();
  }

  return {
    curve,
    length,
    spacedPoints: spaced,
    group,
    getPointAt,
    getTangentAt,
    getLateralAt,
    projectPointNear,
    dispose,
  };
}
