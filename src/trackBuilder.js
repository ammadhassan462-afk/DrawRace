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
 * Stage 11: Rotate the cyclic control-point array index (zero geometry change!) so t = 0
 * (Start/Finish arch & 5-car starting grid) sits on a clean straight/flowing section rather
 * than inside a tight hairpin when the player began drawing at a sharp corner.
 */
function rotateStartToBestStraight(points) {
  const n = points.length;
  if (n < 12) return points;

  const bendAt = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const prev = points[(i - 1 + n) % n];
    const curr = points[i];
    const next = points[(i + 1) % n];
    const ax = curr.x - prev.x;
    const az = curr.z - prev.z;
    const bx = next.x - curr.x;
    const bz = next.z - curr.z;
    const aLen = Math.hypot(ax, az) || 1;
    const bLen = Math.hypot(bx, bz) || 1;
    const dot = Math.max(-1, Math.min(1, (ax * bx + az * bz) / (aLen * bLen)));
    bendAt[i] = 1 - dot; // 0 = perfectly straight, 2 = 180-deg reversal
  }

  // Score a 5-vertex window around each index (grid behind t=0 + launch straight ahead)
  let bestIdx = 0;
  let bestScore = Infinity;
  let zeroScore = 0;
  for (let i = 0; i < n; i += 1) {
    const score =
      bendAt[(i - 2 + n) % n] * 1.15 +
      bendAt[(i - 1 + n) % n] * 1.3 +
      bendAt[i] * 1.4 +
      bendAt[(i + 1) % n] * 1.2 +
      bendAt[(i + 2) % n] * 0.95;
    if (i === 0) zeroScore = score;
    if (score < bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  // Only rotate if index 0 is actually in a meaningful bend compared to the cleanest straight
  if (bestIdx === 0 || zeroScore <= bestScore + 0.045) {
    return points;
  }

  const rotated = new Array(n);
  for (let i = 0; i < n; i += 1) {
    rotated[i] = points[(bestIdx + i) % n];
  }
  return rotated;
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
  // Control-polygon radius margin: preserves intentional chicanes/bends while keeping CatmullRom fold-free
  const minSafeRadius = halfTotal * 1.54;
  const targetClearance = 2 * CONFIG.roadHalfWidth + 2.5;
  const scalesToTry = [
    CONFIG.trackWorldSize,
    Math.round(CONFIG.trackWorldSize * 1.24),
    Math.round(CONFIG.trackWorldSize * 1.42),
    Math.round(CONFIG.trackWorldSize * 1.58),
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

    // Align t=0 onto a clean straightaway BEFORE ribbon fold verification so exact returned samples are verified
    finalPts = rotateStartToBestStraight(finalPts);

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
 * Validate a drawn 2D loop using the repair-first pipeline and attach lightweight
 * Stage 11.1 track identity characteristics when valid.
 * @param {Array<{ x: number, y?: number, z?: number }>} points2D
 * @returns {{ ok: boolean, repaired: boolean, reason: string, profile: ReturnType<typeof analyzeTrackCharacteristics> | null }}
 */
export function validateTrackGeometry(points2D) {
  const res = prepareTrackPoints(points2D);
  if (!res.ok || !res.worldPoints) {
    return { ok: false, repaired: false, reason: res.reason, profile: null };
  }
  const profile = analyzePreparedTrack(res.worldPoints);
  return { ok: true, repaired: res.repaired, reason: res.reason, profile };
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

  // Neutral-luminance mottled ground fallback so theme color tinting works cleanly on frame 0
  ctx.fillStyle = '#B8B8B8';
  ctx.fillRect(0, 0, size, size);

  ctx.fillStyle = 'rgba(130, 130, 130, 0.24)';
  ctx.fillRect(0, 0, size, size * 0.5);

  ctx.fillStyle = 'rgba(145, 145, 145, 0.14)';
  ctx.fillRect(0, 0, size * 0.5, size);

  let seed = 4242;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 600; i += 1) {
    const x = rand() * size;
    const y = rand() * size;
    ctx.fillStyle = rand() > 0.5 ? 'rgba(235,235,235,0.16)' : 'rgba(105,105,105,0.18)';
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
 * Phase 4.5.2C: Convert the 512x512 grass-meadow.jpg into a single cached neutral-luminance
 * CanvasTexture ONCE at load time, preserving 100% of its natural grain & micro-variation
 * while removing its green-channel bias so Alpine/Desert/Forest/Coastal tints render true-to-hue.
 * Immediately disposes the original loaded Texture so only 1 GPU ground texture exists.
 */
function convertToNeutralLuminanceTexture(srcTex) {
  if (!srcTex || !srcTex.image || typeof document === 'undefined') return srcTex;
  try {
    const img = srcTex.image;
    const w = img.naturalWidth || img.width || 512;
    const h = img.naturalHeight || img.height || 512;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof ctx.getImageData !== 'function') return srcTex;

    ctx.drawImage(img, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    const pxCount = w * h;

    // Pass 1: measure mean Rec.709 luminance
    let sumLum = 0;
    for (let i = 0; i < d.length; i += 4) {
      sumLum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    }
    const meanLum = pxCount > 0 ? sumLum / pxCount : 80;

    // Pass 2: normalize grain around neutral sRGB 178 (~0.70) while amplifying subtle surface detail
    for (let i = 0; i < d.length; i += 4) {
      const lum = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      const v = Math.max(92, Math.min(238, Math.round(178 + (lum - meanLum) * 1.45)));
      d[i] = v;
      d[i + 1] = v;
      d[i + 2] = v;
    }
    ctx.putImageData(imgData, 0, 0);

    const neutral = new THREE.CanvasTexture(canvas);
    neutral.colorSpace = THREE.SRGBColorSpace;
    neutral.wrapS = THREE.RepeatWrapping;
    neutral.wrapT = THREE.RepeatWrapping;
    const repeat = Math.round(CONFIG.groundSize / 34);
    neutral.repeat.set(repeat, repeat);
    neutral.generateMipmaps = true;
    neutral.minFilter = THREE.LinearMipmapLinearFilter;
    neutral.anisotropy = 4;
    neutral.needsUpdate = true;

    // Original green texture is not referenced anywhere else — dispose to avoid duplicate GPU memory
    srcTex.dispose();
    return neutral;
  } catch {
    return srcTex;
  }
}

// Stage 4.2.7: Module-level cached external surface textures (512x512 optimized JPEGs, loaded ONCE).
// Reused across Race Again & Draw New Track; never disposed per-track.
const WORLD_TEXTURE_URLS = {
  road: './assets/textures/road-asphalt.jpg',
  grass: './assets/textures/grass-meadow.jpg',
};
let _sharedRoadTex = null;
let _sharedGrassTex = null;
let _worldTexPromise = null;

export function loadSharedWorldTextures() {
  if (_sharedRoadTex && _sharedGrassTex) {
    return Promise.resolve({ road: _sharedRoadTex, grass: _sharedGrassTex });
  }
  if (_worldTexPromise) return _worldTexPromise;
  if (typeof window === 'undefined' || typeof Image === 'undefined') {
    return Promise.resolve({ road: null, grass: null });
  }

  const loader = new THREE.TextureLoader();
  const loadOne = (url, configure) =>
    new Promise((resolve) => {
      loader.load(
        url,
        (tex) => {
          configure(tex);
          resolve(tex);
        },
        undefined,
        () => resolve(null),
      );
    });

  _worldTexPromise = Promise.all([
    loadOne(WORLD_TEXTURE_URLS.road, (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.anisotropy = 4;
    }),
    loadOne(WORLD_TEXTURE_URLS.grass, (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      const repeat = Math.round(CONFIG.groundSize / 34);
      tex.repeat.set(repeat, repeat);
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.anisotropy = 4;
    }),
  ]).then(([road, grass]) => {
    if (road) _sharedRoadTex = road;
    if (grass) _sharedGrassTex = convertToNeutralLuminanceTexture(grass);
    return { road: _sharedRoadTex, grass: _sharedGrassTex };
  });

  return _worldTexPromise;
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
function buildStartStripMesh(origin, tangent, lateral, texture, roadHalfWidth = CONFIG.roadHalfWidth) {
  const hw = roadHalfWidth;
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
function buildStartArchMesh(origin, tangent, roadHalfWidth = CONFIG.roadHalfWidth, curbWidth = CONFIG.curbWidth) {
  const spanHalf = roadHalfWidth + curbWidth + 0.9;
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
 * Smooth ramp surface height profile for normalized progress u in [0, 1].
 * Flush with road at u = 0 (f(0) = 0, f'(0) = 0) and clean takeoff lip at u = 1 (f(1) = 1, f'(1) = 1.3).
 */
export function evaluateRampHeight(u, height) {
  const t = u < 0 ? 0 : u > 1 ? 1 : u;
  return height * (1.7 * t * t - 0.7 * t * t * t);
}

/**
 * Analytical vertical slope dy/ds (rise per world unit) along the ramp at normalized progress u.
 */
export function evaluateRampSlope(u, height, length) {
  const t = u < 0 ? 0 : u > 1 ? 1 : u;
  return (height / Math.max(0.1, length)) * (3.4 * t - 2.1 * t * t);
}

/**
 * Compute deterministic, road-bounded lateral offset for a ramp from its index & track seed.
 * Cycles deterministically across Left, Right, and Center slots (never all centered) while
 * guaranteeing the full ramp width stays strictly inside `roadHalfWidth - edgeMargin`.
 */
export function computeRampLateralOffset(rampIndex, seedIdx, roadHalfWidth, halfWidth) {
  const cfg = CONFIG.ramps;
  const edgeMargin = cfg.edgeMargin !== undefined ? cfg.edgeMargin : 2.0;
  const offsetScale = cfg.offsetScale !== undefined ? cfg.offsetScale : 0.78;
  const maxSafeOffset = Math.max(0, roadHalfWidth - halfWidth - edgeMargin);
  if (maxSafeOffset < 0.5) return 0;

  // Deterministic Left / Right / Center pattern seeded by track geometry (consistent per track)
  const baseSide = seedIdx % 2 === 0 ? -1 : 1;
  const slot = rampIndex % 3;
  const dir = slot === 0 ? baseSide : slot === 1 ? -baseSide : 0;
  return dir * maxSafeOffset * offsetScale;
}

/**
 * Scan the sampled track spline to find 1-2 safe, straight, well-cleared ramp placements.
 * Guarantees ramps sit well away from the t=0 start/finish arch & grid and have a clear
 * landing stretch ahead so the player never launches into an immediate barrier or hairpin.
 */
export function findSafeRamps(sampleTanX, sampleTanZ, totalLength, roadHalfWidth) {
  const segCount = sampleTanX.length;
  const cfg = CONFIG.ramps;
  if (!cfg || cfg.maxCount <= 0 || totalLength < cfg.length + cfg.landingClearance + 40) {
    return [];
  }

  const rampSpanT = cfg.length / totalLength;
  const landingSpanT = cfg.landingClearance / totalLength;
  const windowSegs = Math.max(4, Math.ceil((rampSpanT + landingSpanT) * segCount));
  const minClear = cfg.minStartClearT;
  const maxStartT = 1 - minClear - rampSpanT - landingSpanT * 0.5;
  if (maxStartT <= minClear) return [];

  // Score every candidate segment by maximum curvature (1 - dot) across ramp + landing zone
  const candidates = [];
  for (let i = 0; i < segCount; i += 1) {
    const tStart = i / segCount;
    if (tStart < minClear || tStart > maxStartT) continue;

    let totalBend = 0;
    let maxStepBend = 0;
    const tx0 = sampleTanX[i];
    const tz0 = sampleTanZ[i];

    for (let step = 1; step <= windowSegs; step += 1) {
      const prev = (i + step - 1) % segCount;
      const curr = (i + step) % segCount;
      const stepDot = sampleTanX[prev] * sampleTanX[curr] + sampleTanZ[prev] * sampleTanZ[curr];
      const stepBend = Math.max(0, 1 - stepDot);
      totalBend += stepBend;
      if (stepBend > maxStepBend) maxStepBend = stepBend;

      const alignDot = tx0 * sampleTanX[curr] + tz0 * sampleTanZ[curr];
      totalBend += Math.max(0, 1 - alignDot) * 0.25;
    }

    candidates.push({ idx: i, tStart, score: totalBend + maxStepBend * 6 });
  }

  candidates.sort((a, b) => a.score - b.score);

  const selected = [];
  const halfWidth = roadHalfWidth * cfg.widthFraction;
  for (let c = 0; c < candidates.length && selected.length < cfg.maxCount; c += 1) {
    const cand = candidates[c];
    // Stage 11: Never force a ramp into a sharp corner on purely twisty/technical tracks
    if (selected.length === 0 && cand.score > 0.65) break;
    // For a second ramp, require a genuinely clean straight stretch (not a tight curve)
    if (selected.length > 0 && cand.score > 0.35) break;

    let tooClose = false;
    for (let s = 0; s < selected.length; s += 1) {
      let dt = Math.abs(cand.tStart - selected[s].tStart);
      if (dt > 0.5) dt = 1 - dt;
      if (dt < cfg.minSpacingT) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const seedIdx = selected.length === 0 ? cand.idx : selected[0]._seedIdx;
    const lateralOffset = computeRampLateralOffset(selected.length, seedIdx, roadHalfWidth, halfWidth);

    selected.push({
      id: selected.length,
      _seedIdx: seedIdx,
      tStart: cand.tStart,
      tEnd: (cand.tStart + rampSpanT) % 1,
      spanT: rampSpanT,
      length: cfg.length,
      height: cfg.height,
      halfWidth,
      lateralOffset,
    });
  }

  return selected;
}

/**
 * Build all track ramps as ONE merged vertex-colored BufferGeometry (1 draw call).
 * Follows the exact track spline & lateral basis so ramps blend seamlessly with the road,
 * feature high-contrast yellow/orange edge rails and deck chevrons, and have solid skirts/back.
 */
function buildRampsMesh(ramps, curve) {
  if (!ramps || ramps.length === 0) return null;

  const slices = 12;
  const positions = [];
  const normals = [];
  const colors = [];
  const p = new THREE.Vector3();
  const pPrev = new THREE.Vector3();
  const pNext = new THREE.Vector3();
  const tmpColor = new THREE.Color();

  function pushQuad(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, hex) {
    // Compute flat face normal from (b - a) x (c - a)
    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const acx = cx - ax;
    const acy = cy - ay;
    const acz = cz - az;
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;

    tmpColor.setHex(hex);
    const verts = [
      ax, ay, az,
      bx, by, bz,
      cx, cy, cz,
      ax, ay, az,
      cx, cy, cz,
      dx, dy, dz,
    ];
    for (let i = 0; i < 6; i += 1) {
      positions.push(verts[i * 3], verts[i * 3 + 1], verts[i * 3 + 2]);
      normals.push(nx, ny, nz);
      colors.push(tmpColor.r, tmpColor.g, tmpColor.b);
    }
  }

  const baseElevation = 0.025;
  const railFrac = 0.10; // Bright yellow/orange warning rails along outer 10% of ramp deck

  for (let r = 0; r < ramps.length; r += 1) {
    const ramp = ramps[r];
    const hw = ramp.halfWidth;
    const innerHw = hw * (1 - railFrac);

    // Pre-sample slice cross-sections along the spline
    const cxArr = new Float64Array(slices + 1);
    const czArr = new Float64Array(slices + 1);
    const lxArr = new Float64Array(slices + 1);
    const lzArr = new Float64Array(slices + 1);
    const yArr = new Float64Array(slices + 1);

    for (let s = 0; s <= slices; s += 1) {
      const u = s / slices;
      const t = (ramp.tStart + u * ramp.spanT) % 1;
      const tPrev = (t - 0.001 + 1) % 1;
      const tNext = (t + 0.001) % 1;
      curve.getPointAt(t, p);
      curve.getPointAt(tPrev, pPrev);
      curve.getPointAt(tNext, pNext);

      const tx = pNext.x - pPrev.x;
      const tz = pNext.z - pPrev.z;
      const tLen = Math.hypot(tx, tz) || 1;
      const ux = tx / tLen;
      const uz = tz / tLen;

      const latOff = ramp.lateralOffset || 0;
      const latX = -uz;
      const latZ = ux;

      cxArr[s] = p.x + latX * latOff;
      czArr[s] = p.z + latZ * latOff;
      lxArr[s] = latX;
      lzArr[s] = latZ;
      yArr[s] = baseElevation + evaluateRampHeight(u, ramp.height);
    }

    for (let s = 0; s < slices; s += 1) {
      const x0 = cxArr[s];
      const z0 = czArr[s];
      const lx0 = lxArr[s];
      const lz0 = lzArr[s];
      const y0 = yArr[s];

      const x1 = cxArr[s + 1];
      const z1 = czArr[s + 1];
      const lx1 = lxArr[s + 1];
      const lz1 = lzArr[s + 1];
      const y1 = yArr[s + 1];

      // Stage 4.2.5: High-contrast arcade ramp deck + bright orange takeoff lip + raised 3D warning rails
      const isLip = s >= slices - 2;
      const isBand = s % 2 === 1;
      const deckColor = isLip ? 0xff6d00 : isBand ? 0xffb300 : 0x263238;
      const railColor = s % 2 === 0 ? 0xe53935 : 0xf8fafc;
      const skirtColor = s % 2 === 0 ? 0x37474f : 0x263238;
      const railLift0 = s === 0 ? 0.08 : 0.36;
      const railLift1 = 0.36;

      // Center driving deck (CCW from +Y: left0 -> right0 -> right1 -> left1)
      pushQuad(
        x0 - lx0 * innerHw, y0, z0 - lz0 * innerHw,
        x0 + lx0 * innerHw, y0, z0 + lz0 * innerHw,
        x1 + lx1 * innerHw, y1, z1 + lz1 * innerHw,
        x1 - lx1 * innerHw, y1, z1 - lz1 * innerHw,
        deckColor,
      );

      // Left raised warning rail top & inner curb face (makes 3D upward slope unmistakable from afar)
      pushQuad(
        x0 - lx0 * hw, y0 + railLift0, z0 - lz0 * hw,
        x0 - lx0 * innerHw, y0 + railLift0, z0 - lz0 * innerHw,
        x1 - lx1 * innerHw, y1 + railLift1, z1 - lz1 * innerHw,
        x1 - lx1 * hw, y1 + railLift1, z1 - lz1 * hw,
        railColor,
      );
      pushQuad(
        x0 - lx0 * innerHw, y0, z0 - lz0 * innerHw,
        x1 - lx1 * innerHw, y1, z1 - lz1 * innerHw,
        x1 - lx1 * innerHw, y1 + railLift1, z1 - lz1 * innerHw,
        x0 - lx0 * innerHw, y0 + railLift0, z0 - lz0 * innerHw,
        railColor,
      );

      // Right raised warning rail top & inner curb face
      pushQuad(
        x0 + lx0 * innerHw, y0 + railLift0, z0 + lz0 * innerHw,
        x0 + lx0 * hw, y0 + railLift0, z0 + lz0 * hw,
        x1 + lx1 * hw, y1 + railLift1, z1 + lz1 * hw,
        x1 + lx1 * innerHw, y1 + railLift1, z1 + lz1 * innerHw,
        railColor,
      );
      pushQuad(
        x0 + lx0 * innerHw, y0 + railLift0, z0 + lz0 * innerHw,
        x1 + lx1 * innerHw, y1 + railLift1, z1 + lz1 * innerHw,
        x1 + lx1 * innerHw, y1, z1 + lz1 * innerHw,
        x0 + lx0 * innerHw, y0, z0 + lz0 * innerHw,
        railColor,
      );

      // Left vertical side skirt (faces outward -lat, extends up to rail top)
      pushQuad(
        x0 - lx0 * hw, baseElevation, z0 - lz0 * hw,
        x0 - lx0 * hw, y0 + railLift0, z0 - lz0 * hw,
        x1 - lx1 * hw, y1 + railLift1, z1 - lz1 * hw,
        x1 - lx1 * hw, baseElevation, z1 - lz1 * hw,
        skirtColor,
      );

      // Right vertical side skirt (faces outward +lat, extends up to rail top)
      pushQuad(
        x0 + lx0 * hw, baseElevation, z0 + lz0 * hw,
        x1 + lx1 * hw, baseElevation, z1 + lz1 * hw,
        x1 + lx1 * hw, y1 + railLift1, z1 + lz1 * hw,
        x0 + lx0 * hw, y0 + railLift0, z0 + lz0 * hw,
        skirtColor,
      );
    }

    // Solid back wall at u = 1 (faces forward into landing zone)
    const xb = cxArr[slices];
    const zb = czArr[slices];
    const lxb = lxArr[slices];
    const lzb = lzArr[slices];
    const yb = yArr[slices];
    pushQuad(
      xb - lxb * hw, baseElevation, zb - lzb * hw,
      xb - lxb * hw, yb, zb - lzb * hw,
      xb + lxb * hw, yb, zb + lzb * hw,
      xb + lxb * hw, baseElevation, zb + lzb * hw,
      0x1e2c44,
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeBoundingSphere();

  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
}

/**
 * Compute deterministic, road-bounded lateral offset for a boost pad from its index & track seed.
 * Cycles deterministically across Right / Left / Center racing-line slots inside `roadHalfWidth - edgeMargin`.
 */
export function computeBoostLateralOffset(padIndex, seedIdx, roadHalfWidth, halfWidth) {
  const cfg = CONFIG.boostPads;
  const edgeMargin = cfg.edgeMargin !== undefined ? cfg.edgeMargin : 2.2;
  const offsetScale = cfg.offsetScale !== undefined ? cfg.offsetScale : 0.80;
  const maxSafeOffset = Math.max(0, roadHalfWidth - halfWidth - edgeMargin);
  if (maxSafeOffset < 0.5) return 0;

  // Opposite initial polarity from ramps for varied racing-line decisions across the lap
  const baseSide = seedIdx % 2 === 0 ? 1 : -1;
  const slot = padIndex % 3;
  const dir = slot === 0 ? baseSide : slot === 1 ? -baseSide : 0;
  return dir * maxSafeOffset * offsetScale;
}

/**
 * Scan the sampled track spline to find 2-3 safe, deterministic boost pad placements.
 * Strictly avoids the t=0 start/finish arch, ramp approach/body/landing zones, and sharp hairpins.
 */
export function findSafeBoostPads(sampleTanX, sampleTanZ, totalLength, roadHalfWidth, ramps = []) {
  const segCount = sampleTanX.length;
  const cfg = CONFIG.boostPads;
  if (!cfg || cfg.maxCount <= 0 || totalLength < cfg.length + cfg.exitClearance + 40) {
    return [];
  }

  const padSpanT = cfg.length / totalLength;
  const exitSpanT = cfg.exitClearance / totalLength;
  const windowSegs = Math.max(4, Math.ceil((padSpanT + exitSpanT) * segCount));
  const minClear = cfg.minStartClearT;
  const maxStartT = 1 - minClear - padSpanT;
  if (maxStartT <= minClear) return [];

  const rampClearT = cfg.minRampClearDist / totalLength;
  const landingClearT = (CONFIG.ramps ? CONFIG.ramps.landingClearance : 46) / totalLength;

  const candidates = [];
  for (let i = 0; i < segCount; i += 1) {
    const tStart = i / segCount;
    if (tStart < minClear || tStart > maxStartT) continue;

    // Reject any candidate overlapping or too close to a ramp's approach, body, or landing zone
    let nearRamp = false;
    for (let r = 0; r < ramps.length; r += 1) {
      const ramp = ramps[r];
      let rel = tStart - ramp.tStart;
      if (rel < -0.5) rel += 1;
      else if (rel > 0.5) rel -= 1;
      if (rel > -(padSpanT + rampClearT) && rel < ramp.spanT + landingClearT + rampClearT * 0.4) {
        nearRamp = true;
        break;
      }
    }
    if (nearRamp) continue;

    // Score by curvature across pad + exit zone so boosts never fire into an immediate hairpin
    let totalBend = 0;
    let maxStepBend = 0;
    const tx0 = sampleTanX[i];
    const tz0 = sampleTanZ[i];
    for (let step = 1; step <= windowSegs; step += 1) {
      const prev = (i + step - 1) % segCount;
      const curr = (i + step) % segCount;
      const stepDot = sampleTanX[prev] * sampleTanX[curr] + sampleTanZ[prev] * sampleTanZ[curr];
      const stepBend = Math.max(0, 1 - stepDot);
      totalBend += stepBend;
      if (stepBend > maxStepBend) maxStepBend = stepBend;

      const alignDot = tx0 * sampleTanX[curr] + tz0 * sampleTanZ[curr];
      totalBend += Math.max(0, 1 - alignDot) * 0.25;
    }

    candidates.push({ idx: i, tStart, score: totalBend + maxStepBend * 6 });
  }

  candidates.sort((a, b) => a.score - b.score);

  const selected = [];
  const halfWidth = roadHalfWidth * cfg.widthFraction;
  for (let c = 0; c < candidates.length && selected.length < cfg.maxCount; c += 1) {
    const cand = candidates[c];
    // Stage 11: Avoid forcing a boost pad into a sharp hairpin when track has no clean flow
    if (selected.length === 0 && cand.score > 0.85) break;
    // For 2nd & 3rd pads, require clean flowing road (avoid tight hairpins)
    if (selected.length > 0 && cand.score > 0.45) break;

    let tooClose = false;
    for (let s = 0; s < selected.length; s += 1) {
      let dt = Math.abs(cand.tStart - selected[s].tStart);
      if (dt > 0.5) dt = 1 - dt;
      if (dt < cfg.minSpacingT) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const seedIdx = selected.length === 0 ? cand.idx : selected[0]._seedIdx;
    const lateralOffset = computeBoostLateralOffset(selected.length, seedIdx, roadHalfWidth, halfWidth);

    selected.push({
      id: selected.length,
      _seedIdx: seedIdx,
      tStart: cand.tStart,
      tEnd: (cand.tStart + padSpanT) % 1,
      spanT: padSpanT,
      length: cfg.length,
      halfWidth,
      lateralOffset,
    });
  }

  return selected;
}

/**
 * Procedural 256x512 arcade boost-pad chevron texture (electric cyan & lime-yellow arrows on navy).
 * Direction of travel is +V (pointing forward along the spline).
 */
function createBoostPadTexture() {
  const w = 256;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  // Deep translucent-feel navy racing strip base
  ctx.fillStyle = '#0B2447';
  ctx.fillRect(0, 0, w, h);

  // Crisp glowing cyan side border rails
  ctx.fillStyle = '#00E5FF';
  ctx.fillRect(6, 0, 14, h);
  ctx.fillRect(w - 20, 0, 14, h);

  // 4 forward-pointing chevron arrows (note Canvas Y=0 is UV V=1 = forward!)
  const chevCount = 4;
  const bandH = h / chevCount;
  for (let i = 0; i < chevCount; i += 1) {
    const topY = i * bandH + 14;
    const midY = topY + bandH * 0.42;
    const botY = topY + bandH * 0.72;

    ctx.beginPath();
    ctx.moveTo(w * 0.5, topY);
    ctx.lineTo(w - 34, midY);
    ctx.lineTo(w - 34, botY);
    ctx.lineTo(w * 0.5, topY + (botY - midY));
    ctx.lineTo(34, botY);
    ctx.lineTo(34, midY);
    ctx.closePath();

    ctx.fillStyle = i % 2 === 0 ? '#00E5FF' : '#B8FF2E';
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Build all boost pads as ONE merged flat BufferGeometry (1 draw call, zero z-fighting).
 */
function buildBoostPadsMesh(boostPads, curve, texture) {
  if (!boostPads || boostPads.length === 0) return null;

  const slices = 8;
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  const p = new THREE.Vector3();
  const pPrev = new THREE.Vector3();
  const pNext = new THREE.Vector3();
  const y = 0.036;

  let vertBase = 0;
  for (let b = 0; b < boostPads.length; b += 1) {
    const pad = boostPads[b];
    const hw = pad.halfWidth;
    const latOff = pad.lateralOffset || 0;

    for (let s = 0; s <= slices; s += 1) {
      const u = s / slices;
      const t = (pad.tStart + u * pad.spanT) % 1;
      const tPrev = (t - 0.001 + 1) % 1;
      const tNext = (t + 0.001) % 1;
      curve.getPointAt(t, p);
      curve.getPointAt(tPrev, pPrev);
      curve.getPointAt(tNext, pNext);

      const tx = pNext.x - pPrev.x;
      const tz = pNext.z - pPrev.z;
      const tLen = Math.hypot(tx, tz) || 1;
      const lx = -(tz / tLen);
      const lz = tx / tLen;

      const cx = p.x + lx * latOff;
      const cz = p.z + lz * latOff;

      // Left vertex (v0) & Right vertex (v1)
      positions.push(cx - lx * hw, y, cz - lz * hw);
      positions.push(cx + lx * hw, y, cz + lz * hw);
      normals.push(0, 1, 0, 0, 1, 0);
      uvs.push(0, u, 1, u);
    }

    for (let s = 0; s < slices; s += 1) {
      const l0 = vertBase + s * 2;
      const r0 = l0 + 1;
      const l1 = l0 + 2;
      const r1 = l0 + 3;
      // CCW from +Y: (l0, r0, r1) and (l0, r1, l1)
      indices.push(l0, r0, r1, l0, r1, l1);
    }
    vertBase += (slices + 1) * 2;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeBoundingSphere();

  const mat = new THREE.MeshLambertMaterial({
    map: texture,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
}

export const TRACK_IDENTITY_DESCRIPTIONS = {
  Speedway: 'Long straights. Maximum speed opportunities.',
  'Flowing Circuit': 'Sweeping turns. Keep your momentum.',
  'Technical Circuit': 'Tight corners. Precision matters.',
  'Chicane Sprint': 'Rapid direction changes. Stay sharp.',
};

/**
 * Stage 11 / 11.1: Lightweight deterministic track characteristics classifier derived purely
 * from precomputed curvature samples, track length, and placed features (zero extra spline queries).
 *
 * @param {Float32Array} sampleCurvature
 * @param {number} length
 * @param {Array<object>} [ramps=[]]
 * @param {Array<object>} [boostPads=[]]
 */
export function analyzeTrackCharacteristics(sampleCurvature, length, ramps = [], boostPads = []) {
  const n = sampleCurvature ? sampleCurvature.length : 0;
  if (n === 0 || !Number.isFinite(length) || length <= 0) {
    return {
      archetype: 'Flowing Circuit',
      description: TRACK_IDENTITY_DESCRIPTIONS['Flowing Circuit'],
      length: 0,
      straightRatio: 0,
      avgCurvature: 0,
      maxCurvature: 0,
      cornerCount: 0,
      tightCornerCount: 0,
      directionChanges: 0,
      rampCount: ramps.length,
      boostCount: boostPads.length,
    };
  }

  let straightCount = 0;
  let sumAbsK = 0;
  let maxAbsK = 0;

  // Detect contiguous corner clusters (|k| >= 0.013) & direction reversals (chicanes / S-curves)
  let inCorner = false;
  let curSign = 0;
  let curPeak = 0;
  let cornerCount = 0;
  let tightCornerCount = 0;
  let directionChanges = 0;
  let prevCornerSign = 0;
  let firstCornerSign = 0;

  for (let i = 0; i < n; i += 1) {
    const k = sampleCurvature[i];
    const absK = Math.abs(k);
    sumAbsK += absK;
    if (absK > maxAbsK) maxAbsK = absK;
    if (absK < 0.0075) straightCount += 1;

    const sign = k >= 0 ? 1 : -1;
    if (absK >= 0.013) {
      if (!inCorner) {
        inCorner = true;
        curSign = sign;
        curPeak = absK;
      } else if (sign !== curSign) {
        // Direct left<->right reversal without straight in between (classic chicane / S-bend)
        cornerCount += 1;
        if (curPeak >= 0.023) tightCornerCount += 1;
        if (firstCornerSign === 0) firstCornerSign = curSign;
        if (prevCornerSign !== 0 && prevCornerSign !== curSign) directionChanges += 1;
        prevCornerSign = curSign;
        curSign = sign;
        curPeak = absK;
      } else if (absK > curPeak) {
        curPeak = absK;
      }
    } else if (inCorner) {
      cornerCount += 1;
      if (curPeak >= 0.023) tightCornerCount += 1;
      if (firstCornerSign === 0) firstCornerSign = curSign;
      if (prevCornerSign !== 0 && prevCornerSign !== curSign) directionChanges += 1;
      prevCornerSign = curSign;
      inCorner = false;
      curPeak = 0;
    }
  }
  if (inCorner) {
    cornerCount += 1;
    if (curPeak >= 0.023) tightCornerCount += 1;
    if (firstCornerSign === 0) firstCornerSign = curSign;
    if (prevCornerSign !== 0 && prevCornerSign !== curSign) directionChanges += 1;
    prevCornerSign = curSign;
  }
  if (cornerCount >= 2 && firstCornerSign !== 0 && prevCornerSign !== 0 && firstCornerSign !== prevCornerSign) {
    directionChanges += 1;
  }

  const straightRatio = straightCount / n;
  const avgCurvature = sumAbsK / n;

  // Deterministic, geometry-backed classification with Flowing Circuit as honest mixed fallback
  let archetype = 'Flowing Circuit';
  if (directionChanges >= 3 && cornerCount >= 4) {
    archetype = 'Chicane Sprint';
  } else if (straightRatio >= 0.48 && tightCornerCount <= 2 && directionChanges <= 2) {
    archetype = 'Speedway';
  } else if (tightCornerCount >= 3 || (straightRatio < 0.28 && avgCurvature >= 0.011)) {
    archetype = 'Technical Circuit';
  }

  return {
    archetype,
    description: TRACK_IDENTITY_DESCRIPTIONS[archetype],
    length,
    straightRatio,
    avgCurvature,
    maxCurvature: maxAbsK,
    cornerCount,
    tightCornerCount,
    directionChanges,
    rampCount: ramps.length,
    boostCount: boostPads.length,
  };
}

/**
 * Stage 11.1: Lightweight one-shot preview analyzer for validated `worldPoints` on the DRAW screen.
 * Uses the exact same spline & curvature sampling as buildTrack without creating any Three.js meshes.
 * @param {THREE.Vector3[]} worldPoints
 */
export function analyzePreparedTrack(worldPoints) {
  if (!worldPoints || worldPoints.length < 4) {
    return analyzeTrackCharacteristics(new Float32Array(0), 0);
  }
  const curve = new THREE.CatmullRomCurve3(worldPoints, true, 'catmullrom', 0.5);
  const length = curve.getLength();
  const segCount = CONFIG.trackSamples;
  const spaced = curve.getSpacedPoints(segCount);

  const sampleTanX = new Float32Array(segCount);
  const sampleTanZ = new Float32Array(segCount);
  for (let i = 0; i < segCount; i += 1) {
    const prev = spaced[(i - 1 + segCount) % segCount];
    const next = spaced[(i + 1) % segCount];
    const tx = next.x - prev.x;
    const tz = next.z - prev.z;
    const tLen = Math.hypot(tx, tz) || 1;
    sampleTanX[i] = tx / tLen;
    sampleTanZ[i] = tz / tLen;
  }

  const rawCurvature = new Float32Array(segCount);
  const sampleCurvature = new Float32Array(segCount);
  const curvSpanDist = Math.max(1e-4, 2 * (length / segCount));
  for (let i = 0; i < segCount; i += 1) {
    const prevIdx = (i - 1 + segCount) % segCount;
    const nextIdx = (i + 1) % segCount;
    const cross = sampleTanX[prevIdx] * sampleTanZ[nextIdx] - sampleTanZ[prevIdx] * sampleTanX[nextIdx];
    const dot = sampleTanX[prevIdx] * sampleTanX[nextIdx] + sampleTanZ[prevIdx] * sampleTanZ[nextIdx];
    rawCurvature[i] = Math.atan2(cross, dot) / curvSpanDist;
  }
  for (let i = 0; i < segCount; i += 1) {
    const prevIdx = (i - 1 + segCount) % segCount;
    const nextIdx = (i + 1) % segCount;
    sampleCurvature[i] = rawCurvature[prevIdx] * 0.25 + rawCurvature[i] * 0.5 + rawCurvature[nextIdx] * 0.25;
  }

  return analyzeTrackCharacteristics(sampleCurvature, length);
}

/**
 * Build the complete 3D track (spline, road ribbon, curbs, start strip, ground plane).
 * @param {Array<{ x: number, y?: number, z?: number }>} points2D
 * @param {{ roadHalfWidth?: number, curbWidth?: number }} [options]
 */
export function buildTrack(points2D, options = {}) {
  const roadHalfWidth = options.roadHalfWidth !== undefined ? options.roadHalfWidth : CONFIG.roadHalfWidth;
  const curbWidth = options.curbWidth !== undefined ? options.curbWidth : CONFIG.curbWidth;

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

  // Stage 8.1: Precompute lightly-smoothed signed curvature (rad / world unit; + = right turn, - = left turn)
  const rawCurvature = new Float32Array(segCount);
  const sampleCurvature = new Float32Array(segCount);
  const curvSpanDist = Math.max(1e-4, 2 * (length / segCount));
  for (let i = 0; i < segCount; i += 1) {
    const prevIdx = (i - 1 + segCount) % segCount;
    const nextIdx = (i + 1) % segCount;
    const cross = sampleTanX[prevIdx] * sampleTanZ[nextIdx] - sampleTanZ[prevIdx] * sampleTanX[nextIdx];
    const dot = sampleTanX[prevIdx] * sampleTanX[nextIdx] + sampleTanZ[prevIdx] * sampleTanZ[nextIdx];
    rawCurvature[i] = Math.atan2(cross, dot) / curvSpanDist;
  }
  for (let i = 0; i < segCount; i += 1) {
    const prevIdx = (i - 1 + segCount) % segCount;
    const nextIdx = (i + 1) % segCount;
    sampleCurvature[i] = rawCurvature[prevIdx] * 0.25 + rawCurvature[i] * 0.5 + rawCurvature[nextIdx] * 0.25;
  }

  // Textures: use cached Stage 4.2.7 512x512 world textures if ready, with instant procedural fallback
  const fallbackAsphaltTex = _sharedRoadTex ? null : createAsphaltTexture();
  const asphaltTex = _sharedRoadTex || fallbackAsphaltTex;
  const curbTex = createCurbTexture();
  const fallbackGrassTex = _sharedGrassTex ? null : createGrassTexture();
  const grassTex = _sharedGrassTex || fallbackGrassTex;
  const startLineTex = createStartLineTexture();

  // 1. Road ribbon (flat BufferGeometry; 28u tile length aligns dashed center markings cleanly)
  const roadGeo = buildRibbonGeometry(
    spaced,
    laterals,
    distances,
    roadHalfWidth,
    -roadHalfWidth,
    0.02,
    28,
  );
  const roadMat = new THREE.MeshLambertMaterial({
    map: asphaltTex,
    emissive: _sharedRoadTex ? 0x161a22 : 0x000000,
    emissiveIntensity: 0.28,
  });
  if (_sharedRoadTex) {
    roadMat.color.setRGB(1.24, 1.26, 1.30);
  }
  const roadMesh = new THREE.Mesh(roadGeo, roadMat);

  // 2. Red/white curbs on both edges (merged into 1 mesh = 1 draw call)
  const rightCurbGeo = buildRibbonGeometry(
    spaced,
    laterals,
    distances,
    roadHalfWidth + curbWidth,
    roadHalfWidth,
    0.025,
    12,
  );
  const leftCurbGeo = buildRibbonGeometry(
    spaced,
    laterals,
    distances,
    -roadHalfWidth,
    -(roadHalfWidth + curbWidth),
    0.025,
    12,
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
  const startMesh = buildStartStripMesh(startPos, startTan, startLat, startLineTex, roadHalfWidth);

  // 4. Merged Start/Finish Arch Gate at t = 0 (1 draw call) + aligned pillar collider positions
  const archMesh = buildStartArchMesh(startPos, startTan, roadHalfWidth, curbWidth);
  const pillarSpanHalf = roadHalfWidth + curbWidth + 0.9;
  const archPillars = [
    { x: startPos.x - startLat.x * pillarSpanHalf, z: startPos.z - startLat.z * pillarSpanHalf },
    { x: startPos.x + startLat.x * pillarSpanHalf, z: startPos.z + startLat.z * pillarSpanHalf },
  ];

  // 5. Stage 6: Safe straightaway ramps (1 merged draw call, zero seams)
  const ramps = findSafeRamps(sampleTanX, sampleTanZ, length, roadHalfWidth);
  const rampsMesh = buildRampsMesh(ramps, curve);

  // 6. Stage 7: Deterministic offset boost strips / speed pads (1 merged draw call, zero z-fighting)
  const boostPads = findSafeBoostPads(sampleTanX, sampleTanZ, length, roadHalfWidth, ramps);
  const boostPadTex = boostPads.length > 0 ? createBoostPadTexture() : null;
  const boostPadsMesh = boostPads.length > 0 ? buildBoostPadsMesh(boostPads, curve, boostPadTex) : null;

  // Stage 11: Internal measurable track characteristics profile (zero extra spline queries)
  const profile = analyzeTrackCharacteristics(sampleCurvature, length, ramps, boostPads);

  // 7. Ground terrain plane (Phase 4.5.2C: neutral luminance base tinted cleanly per environment)
  const groundGeo = new THREE.PlaneGeometry(CONFIG.groundSize, CONFIG.groundSize);
  groundGeo.rotateX(-Math.PI / 2);
  const groundMat = new THREE.MeshLambertMaterial({
    map: grassTex,
    color: 0xffffff,
    emissive: 0x203c18,
    emissiveIntensity: 0.30,
  });
  groundMat.color.setRGB(0.52, 0.84, 0.32);
  const groundMesh = new THREE.Mesh(groundGeo, groundMat);

  let isDisposed = false;
  let activeEnv = null;
  let hasActiveCycleFrame = false;

  function applyRoadAndGroundLook(env) {
    const rRgb = env && env.road ? env.road.rgb : [1.24, 1.26, 1.30];
    const rEm = env && env.road ? env.road.emissive : 0x161a22;
    const rEmInt = env && env.road ? env.road.emissiveIntensity : 0.28;
    const gRgb = env && env.ground ? env.ground.rgb : [0.52, 0.84, 0.32];
    const gEm = env && env.ground ? env.ground.emissive : 0x203c18;
    const gEmInt = env && env.ground ? env.ground.emissiveIntensity : 0.30;

    if (roadMat.map === _sharedRoadTex || env) {
      roadMat.color.setRGB(rRgb[0], rRgb[1], rRgb[2]);
      roadMat.emissive.setHex(rEm);
      roadMat.emissiveIntensity = rEmInt;
      roadMat.needsUpdate = true;
    }
    groundMat.color.setRGB(gRgb[0], gRgb[1], gRgb[2]);
    groundMat.emissive.setHex(gEm);
    groundMat.emissiveIntensity = gEmInt;
    groundMat.needsUpdate = true;
  }

  function applyEnvironment(env) {
    activeEnv = env || null;
    hasActiveCycleFrame = false;
    trackApi.environment = activeEnv;
    applyRoadAndGroundLook(activeEnv);
  }

  /**
   * Phase 4.5.2E: Zero-allocation uniform update during Day -> Sunset -> Twilight -> Night cycle.
   * Updates .color / .emissive / .emissiveIntensity without triggering shader recompilation.
   */
  function applyEnvironmentFrame(frame) {
    if (!frame || isDisposed) return;
    hasActiveCycleFrame = true;
    roadMat.color.setRGB(frame.roadRgb[0], frame.roadRgb[1], frame.roadRgb[2]);
    roadMat.emissive.setRGB(frame.roadEmissiveRgb[0], frame.roadEmissiveRgb[1], frame.roadEmissiveRgb[2]);
    roadMat.emissiveIntensity = frame.roadEmissiveIntensity;
    groundMat.color.setRGB(frame.groundRgb[0], frame.groundRgb[1], frame.groundRgb[2]);
    groundMat.emissive.setRGB(frame.groundEmissiveRgb[0], frame.groundEmissiveRgb[1], frame.groundEmissiveRgb[2]);
    groundMat.emissiveIntensity = frame.groundEmissiveIntensity;
  }

  if (!_sharedRoadTex || !_sharedGrassTex) {
    loadSharedWorldTextures().then((loaded) => {
      if (isDisposed) return;
      if (loaded.road && roadMat.map !== loaded.road) {
        roadMat.map = loaded.road;
        roadMat.needsUpdate = true;
      }
      if (loaded.grass && groundMat.map !== loaded.grass) {
        groundMat.map = loaded.grass;
        groundMat.needsUpdate = true;
      }
      if (!hasActiveCycleFrame) {
        applyRoadAndGroundLook(activeEnv);
      }
    });
  }

  const group = new THREE.Group();
  group.add(groundMesh, roadMesh, curbsMesh, startMesh, archMesh);
  if (rampsMesh) group.add(rampsMesh);
  if (boostPadsMesh) group.add(boostPadsMesh);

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
   * Stage 12: O(1) linear interpolation of precomputed sampleTanX/sampleTanZ (zero binary searches).
   */
  function getTangentAt(t, out) {
    const f = wrapT(t) * segCount;
    const i0 = Math.floor(f) % segCount;
    const i1 = (i0 + 1) % segCount;
    const frac = f - Math.floor(f);
    const tx = sampleTanX[i0] + (sampleTanX[i1] - sampleTanX[i0]) * frac;
    const tz = sampleTanZ[i0] + (sampleTanZ[i1] - sampleTanZ[i0]) * frac;
    const len = Math.hypot(tx, tz);
    if (len < 1e-6) {
      out.set(0, 0, -1);
    } else {
      out.set(tx / len, 0, tz / len);
    }
    return out;
  }

  /**
   * Write unit XZ lateral vector (-tangent.z, 0, tangent.x) at t into pre-allocated `out`.
   */
  function getLateralAt(t, out) {
    getTangentAt(t, _tmpTan);
    out.set(-_tmpTan.z, 0, _tmpTan.x);
    return out;
  }

  /**
   * Internal zero-allocation nearest-point projection over `count` segments starting at `startIdx`.
   */
  function projectPointRange(x, z, startIdx, count, out) {
    let bestIdx = ((startIdx % segCount) + segCount) % segCount;
    let bestSegFrac = 0;
    let bestDistSq = Infinity;
    let bestProjX = 0;
    let bestProjZ = 0;

    for (let step = 0; step < count; step += 1) {
      const i = (((startIdx + step) % segCount) + segCount) % segCount;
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

  /**
   * Windowed nearest-point projection onto the closed track centerline around `hintT`.
   * Writes { t, lateralDist, tanX, tanZ } into caller-supplied `out` with zero allocations.
   */
  function projectPointNear(x, z, hintT, out) {
    const wrappedHint = wrapT(hintT);
    const centerIdx = Math.floor(wrappedHint * segCount) % segCount;
    const halfWindow = 28;
    return projectPointRange(x, z, centerIdx - halfWindow, halfWindow * 2 + 1, out);
  }

  /**
   * Global nearest-point projection across the entire closed track loop (zero allocations).
   * Used when windowed projection reports off-road so driving across grass and rejoining
   * any section of the road always resolves true surface & track direction without stale `t`.
   */
  function projectPointGlobal(x, z, out) {
    return projectPointRange(x, z, 0, segCount, out);
  }

  /**
   * Stage 6: Zero-allocation runtime ramp surface query at spline (t, lateralDist).
   * Writes { onRamp, rampId, u, height, slope } into caller-supplied `out`.
   */
  function sampleRamp(t, lateralDist, out) {
    out.onRamp = false;
    out.rampId = -1;
    out.u = 0;
    out.height = 0;
    out.slope = 0;
    out.halfWidth = 0;
    out.latCenter = 0;

    const wt = wrapT(t);
    for (let i = 0; i < ramps.length; i += 1) {
      const ramp = ramps[i];
      const latCenter = ramp.lateralOffset || 0;
      if (Math.abs(lateralDist - latCenter) > ramp.halfWidth) continue;
      let dt = wt - ramp.tStart;
      if (dt < -0.5) dt += 1;
      else if (dt > 0.5) dt -= 1;
      if (dt >= 0 && dt <= ramp.spanT) {
        const u = dt / Math.max(1e-5, ramp.spanT);
        out.onRamp = true;
        out.rampId = ramp.id;
        out.u = u;
        out.height = evaluateRampHeight(u, ramp.height);
        out.slope = evaluateRampSlope(u, ramp.height, ramp.length);
        out.halfWidth = ramp.halfWidth;
        out.latCenter = latCenter;
        return out;
      }
    }
    return out;
  }

  /**
   * Stage 7: Zero-allocation runtime boost pad query at spline (t, lateralDist).
   * Writes { onBoost, padId, u } into caller-supplied `out`.
   */
  function sampleBoostPad(t, lateralDist, out) {
    out.onBoost = false;
    out.padId = -1;
    out.u = 0;

    const wt = wrapT(t);
    for (let i = 0; i < boostPads.length; i += 1) {
      const pad = boostPads[i];
      const latCenter = pad.lateralOffset || 0;
      if (Math.abs(lateralDist - latCenter) > pad.halfWidth) continue;
      let dt = wt - pad.tStart;
      if (dt < -0.5) dt += 1;
      else if (dt > 0.5) dt -= 1;
      if (dt >= 0 && dt <= pad.spanT) {
        out.onBoost = true;
        out.padId = pad.id;
        out.u = dt / Math.max(1e-5, pad.spanT);
        return out;
      }
    }
    return out;
  }

  function dispose() {
    isDisposed = true;
    roadGeo.dispose();
    roadMat.dispose();
    if (fallbackAsphaltTex) fallbackAsphaltTex.dispose();

    curbsGeo.dispose();
    curbsMat.dispose();
    curbTex.dispose();

    startMesh.geometry.dispose();
    startMesh.material.dispose();
    startLineTex.dispose();

    archMesh.geometry.dispose();
    archMesh.material.dispose();

    if (rampsMesh) {
      rampsMesh.geometry.dispose();
      rampsMesh.material.dispose();
    }

    if (boostPadsMesh) {
      boostPadsMesh.geometry.dispose();
      boostPadsMesh.material.dispose();
    }
    if (boostPadTex) {
      boostPadTex.dispose();
    }

    groundGeo.dispose();
    groundMat.dispose();
    if (fallbackGrassTex) fallbackGrassTex.dispose();
  }

  /**
   * Stage 8.1: Zero-allocation signed track curvature query at spline parameter t (rad / world unit).
   * Positive = right turn (+lateral inside), Negative = left turn (-lateral inside).
   */
  function getCurvatureAt(t) {
    const f = wrapT(t) * segCount;
    const i0 = Math.floor(f) % segCount;
    const i1 = (i0 + 1) % segCount;
    const frac = f - Math.floor(f);
    return sampleCurvature[i0] + (sampleCurvature[i1] - sampleCurvature[i0]) * frac;
  }

  const trackApi = {
    curve,
    length,
    roadHalfWidth,
    curbWidth,
    archPillars,
    ramps,
    boostPads,
    profile,
    environment: null,
    spacedPoints: spaced,
    group,
    applyEnvironment,
    applyEnvironmentFrame,
    getPointAt,
    getTangentAt,
    getLateralAt,
    getCurvatureAt,
    projectPointNear,
    projectPointGlobal,
    sampleRamp,
    sampleBoostPad,
    dispose,
  };
  return trackApi;
}
