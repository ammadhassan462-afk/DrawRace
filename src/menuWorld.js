import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loadSceneryAssets } from './sceneryBuilder.js';
import { loadSharedWorldTextures } from './trackBuilder.js';
import { DEFAULT_VEHICLE_ID, getVehicleById } from './vehicleCatalog.js';
import {
  applyVehiclePaintTint,
  createVehicleVisual,
  disposeVehicleVisual,
} from './vehicleLoader.js';

/**
 * Phase 4.7.1: Lightweight 3D Stylized Arcade Racing World for the Main Menu.
 *
 * Art direction: Arcade / Stylized + Modern / Cinematic.
 * - Smooth atmospheric sky dome + warm horizon sun + drifting low-poly clouds (1 instanced draw call)
 * - 3 layered faceted mountain/ridge silhouettes + sculpted rolling meadow terrain
 * - Sweeping S-curve perspective racing road + merged red/white curbs (reuses shared road texture)
 * - Composed trackside scenery (trees, barriers, chevrons, grandstand, tent, flags, light posts, boulders, contact shadows)
 *   reusing module-cached Kenney Racing Kit GLBs from sceneryBuilder.js (zero duplicate downloads!)
 * - Left/center focal vista with calm, readable right-side composition behind menu buttons
 * - Strictly capped DPR <= 1.5, zero real-time shadows, zero post-processing, zero per-frame allocations,
 *   auto-paused when Main Menu is hidden or Garage is open.
 */

const _dummy = new THREE.Object3D();
const _tmpColor = new THREE.Color();
const _pt = new THREE.Vector3();
const _tan = new THREE.Vector3();
const _lat = new THREE.Vector3();

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Smooth vertex-colored atmospheric sky dome (zero textures, zero post-processing).
 */
function buildSkyDomeMesh() {
  const geo = new THREE.SphereGeometry(260, 20, 14);
  const pos = geo.attributes.position;
  const count = pos.count;
  const colors = new Float32Array(count * 3);

  const zenith = new THREE.Color(0x0b52d2);
  const midSky = new THREE.Color(0x2e98f6);
  const horizon = new THREE.Color(0xd2efff);
  const below = new THREE.Color(0x66ad4a);
  const c = new THREE.Color();

  for (let i = 0; i < count; i += 1) {
    const y = pos.getY(i);
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const dirY = y / 260;
    // Warm sunlit horizon bloom toward the left-center valley
    const sunDot = Math.max(0, (-x * 0.22 + y * 0.16 - z * 0.96) / 260);
    const sunGlow = Math.pow(sunDot, 4.5) * 0.30;

    if (dirY < 0) {
      c.copy(horizon).lerp(below, clamp01(-dirY * 4.0));
    } else if (dirY < 0.26) {
      const t = clamp01(dirY / 0.26);
      c.copy(horizon).lerp(midSky, t * t * (3 - 2 * t));
    } else {
      const t = clamp01((dirY - 0.26) / 0.74);
      c.copy(midSky).lerp(zenith, Math.pow(t, 0.82));
    }
    c.r = Math.min(1, c.r + sunGlow * 0.98);
    c.g = Math.min(1, c.g + sunGlow * 0.78);
    c.b = Math.min(1, c.b + sunGlow * 0.32);

    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * Stylized low-poly cloud cluster geometry (merged once, instanced across sky).
 */
function buildCloudGeometry() {
  const parts = [];
  const specs = [
    [0, 0.2, 0, 2.3, 1.35, 1.7],
    [-1.8, -0.1, 0.2, 1.65, 1.05, 1.35],
    [1.9, -0.05, -0.15, 1.75, 1.1, 1.4],
    [0.5, 0.75, -0.2, 1.35, 0.95, 1.2],
  ];
  for (let i = 0; i < specs.length; i += 1) {
    const [x, y, z, sx, sy, sz] = specs[i];
    const g = new THREE.IcosahedronGeometry(1, 0);
    g.scale(sx, sy, sz);
    g.translate(x, y, z);
    const nonIdx = g.index ? g.toNonIndexed() : g;
    if (g.index) g.dispose();
    parts.push(nonIdx);
  }
  const merged = mergeGeometries(parts, false);
  for (let i = 0; i < parts.length; i += 1) parts[i].dispose();
  merged.computeVertexNormals();
  return merged;
}

/**
 * Build a faceted asymmetric mountain/ridge silhouette strip (zero repetitive triangles).
 * Left/center features taller scenic peaks; right side slopes gently lower to keep UI calm.
 */
function buildRidgeLayerGeometry({
  zBase,
  width,
  segmentsX,
  depth,
  baseHeight,
  peakScale,
  seedOffset,
  lowColorHex,
  highColorHex,
  crestColorHex,
  rightCalmFactor = 0.52,
}) {
  const geo = new THREE.PlaneGeometry(width, depth, segmentsX, 3);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const count = pos.count;
  const colors = new Float32Array(count * 3);
  const lowC = new THREE.Color(lowColorHex);
  const highC = new THREE.Color(highColorHex);
  const crestC = new THREE.Color(crestColorHex);
  const c = new THREE.Color();

  for (let i = 0; i < count; i += 1) {
    const x = pos.getX(i);
    const zLocal = pos.getZ(i);
    const nx = x / (width * 0.5); // -1 (left) .. +1 (right)
    const nz = (zLocal + depth * 0.5) / depth; // 0 (back) .. 1 (front)

    // Profile peaks along the ridge spine (nz ~ 0.35), tapering smoothly to ground at front & back
    const spine = Math.sin(clamp01(nz) * Math.PI);
    // Right-side composition taper keeps the menu button area open and clean
    const rightTaper = nx > 0.08 ? 1 - clamp01((nx - 0.08) / 0.92) * rightCalmFactor : 1.0;
    const edgeFade = 1 - Math.pow(clamp01(Math.abs(nx)), 3.2) * 0.45;

    // Multi-octave deterministic silhouette (asymmetric peaks, valleys, shoulders)
    const hWave =
      0.48 +
      0.34 * Math.sin(nx * 3.1 + seedOffset) +
      0.22 * Math.cos(nx * 6.7 + seedOffset * 1.9) +
      0.14 * Math.sin(nx * 11.4 - seedOffset * 0.7) +
      0.08 * Math.cos(nx * 17.0 + zLocal * 0.15);

    const h = Math.max(0, (baseHeight + Math.max(0, hWave) * peakScale) * spine * rightTaper * edgeFade);
    pos.setY(i, h - 1.2);
    pos.setZ(i, zBase + zLocal);

    const hNorm = clamp01(h / Math.max(1, baseHeight + peakScale * 0.95));
    if (hNorm < 0.72) {
      c.copy(lowC).lerp(highC, hNorm / 0.72);
    } else {
      c.copy(highC).lerp(crestC, (hNorm - 0.72) / 0.28);
    }
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const faceted = geo.index ? geo.toNonIndexed() : geo;
  if (geo.index) geo.dispose();
  faceted.computeVertexNormals();
  return faceted;
}

/**
 * Evaluate the menu road centerline curve (sweeping foreground-left -> center hero -> distant valley).
 */
function createMenuRoadCurve() {
  const controlPts = [
    new THREE.Vector3(-12.5, 0, 22),
    new THREE.Vector3(-4.2, 0, 12),
    new THREE.Vector3(-1.4, 0, 2),
    new THREE.Vector3(3.4, 0, -10),
    new THREE.Vector3(2.4, 0, -25),
    new THREE.Vector3(-8.5, 0, -45),
    new THREE.Vector3(-21, 0, -68),
    new THREE.Vector3(-19, 0, -96),
  ];
  return new THREE.CatmullRomCurve3(controlPts, false, 'catmullrom', 0.5);
}

/**
 * Sculpted rolling meadow terrain around the sweeping road (keeps road corridor strictly flat at y=0).
 */
function buildRollingTerrainMesh(roadSamples) {
  const geo = new THREE.PlaneGeometry(240, 190, 44, 34);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const count = pos.count;
  const colors = new Float32Array(count * 3);

  const valleyC = new THREE.Color(0x3a8c34);
  const meadowC = new THREE.Color(0x5ab83e);
  const sunlitC = new THREE.Color(0x8ed84c);
  const c = new THREE.Color();

  for (let i = 0; i < count; i += 1) {
    const x = pos.getX(i);
    const z = pos.getZ(i) - 36;
    pos.setZ(i, z);

    // Distance to nearest road centerline sample so the road corridor stays cleanly flat
    let minRoadDistSq = Infinity;
    for (let s = 0; s < roadSamples.length; s += 2) {
      const dx = x - roadSamples[s].x;
      const dz = z - roadSamples[s].z;
      const dSq = dx * dx + dz * dz;
      if (dSq < minRoadDistSq) minRoadDistSq = dSq;
    }
    const roadDist = Math.sqrt(minRoadDistSq);
    const roadClear = clamp01((roadDist - 8.5) / 13.0);
    const smoothClear = roadClear * roadClear * (3 - 2 * roadClear);

    // Gentle rolling hills: slightly higher on the left/back hillside, calmer on the right
    const hill =
      (Math.sin(x * 0.045 + 0.6) * Math.cos(z * 0.04 - 0.3) * 3.8 +
        Math.sin(x * 0.09 - z * 0.06) * 1.6 +
        Math.max(0, (-x - 14) * 0.09) +
        Math.max(0, (-z - 38) * 0.07)) *
      smoothClear;
    const y = Math.max(-0.4, hill) - 0.08;
    pos.setY(i, y);

    const elevT = clamp01((y + 0.4) / 7.5);
    if (elevT < 0.5) {
      c.copy(valleyC).lerp(meadowC, elevT * 2);
    } else {
      c.copy(meadowC).lerp(sunlitC, (elevT - 0.5) * 2);
    }
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const faceted = geo.index ? geo.toNonIndexed() : geo;
  if (geo.index) geo.dispose();
  faceted.computeVertexNormals();

  const mat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    flatShading: true,
    emissive: 0x162e14,
    emissiveIntensity: 0.24,
  });
  return new THREE.Mesh(faceted, mat);
}

/**
 * Build flat BufferGeometry ribbon along an open spline (zero ExtrudeGeometry).
 */
function buildOpenRibbonGeometry(points, laterals, distances, innerOffset, outerOffset, yHeight, tileLength) {
  const segCount = points.length - 1;
  const positions = new Float32Array((segCount + 1) * 2 * 3);
  const normals = new Float32Array((segCount + 1) * 2 * 3);
  const uvs = new Float32Array((segCount + 1) * 2 * 2);
  const indices = new Uint16Array(segCount * 6);

  for (let i = 0; i <= segCount; i += 1) {
    const p = points[i];
    const lat = laterals[i];
    const vCoord = distances[i] / tileLength;

    const ix = p.x + lat.x * innerOffset;
    const iz = p.z + lat.z * innerOffset;
    const ox = p.x + lat.x * outerOffset;
    const oz = p.z + lat.z * outerOffset;

    const v0 = i * 2;
    const v1 = v0 + 1;
    positions[v0 * 3] = ix;
    positions[v0 * 3 + 1] = yHeight;
    positions[v0 * 3 + 2] = iz;
    positions[v1 * 3] = ox;
    positions[v1 * 3 + 1] = yHeight;
    positions[v1 * 3 + 2] = oz;

    normals[v0 * 3 + 1] = 1;
    normals[v1 * 3 + 1] = 1;

    uvs[v0 * 2] = 0;
    uvs[v0 * 2 + 1] = vCoord;
    uvs[v1 * 2] = 1;
    uvs[v1 * 2 + 1] = vCoord;

    if (i < segCount) {
      const idx = i * 6;
      indices[idx] = v0;
      indices[idx + 1] = v0 + 2;
      indices[idx + 2] = v1;
      indices[idx + 3] = v1;
      indices[idx + 4] = v0 + 2;
      indices[idx + 5] = v1 + 2;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  return geo;
}

function createMenuRoadTexture() {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#363c4a';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = 'rgba(18, 22, 32, 0.20)';
  ctx.fillRect(size * 0.19, 0, size * 0.15, size);
  ctx.fillRect(size * 0.66, 0, size * 0.15, size);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
  ctx.fillRect(6, 0, 8, size);
  ctx.fillRect(size - 14, 0, 8, size);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
  ctx.fillRect((size - 9) * 0.5, 22, 9, 88);
  ctx.fillRect((size - 9) * 0.5, 150, 9, 88);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function createMenuCurbTexture() {
  if (typeof document === 'undefined') return null;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  for (let i = 0; i < 4; i += 1) {
    ctx.fillStyle = i % 2 === 0 ? '#E02424' : '#FFFFFF';
    ctx.fillRect(0, i * (size / 4), size, size / 4);
  }
  // Crisp dark border seams give the red-and-white curbs clean definition against grass & asphalt
  ctx.fillStyle = 'rgba(12, 16, 26, 0.32)';
  ctx.fillRect(0, 0, 6, size);
  ctx.fillRect(size - 6, 0, 6, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

export class MenuWorld {
  /**
   * @param {HTMLCanvasElement} canvas
   */
  constructor(canvas) {
    this.canvas = canvas;
    this._disposed = false;
    this._running = false;
    this._rafId = null;
    this._lastTime = 0;
    this._clock = 0;
    this._reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this._renderer = null;
    this._scene = null;
    this._camera = null;
    this._ownedGeos = [];
    this._ownedMats = [];
    this._ownedTexs = [];
    this._sceneryMeshes = [];
    this._cloudMesh = null;
    this._cloudData = [];
    this._roadMat = null;
    this._roadCurve = null;
    this._heroRig = null;
    this._heroRequestId = 0;
    this._heroShadowMesh = null;
    this._heroBasePos = new THREE.Vector3(-2.55, 0.035, 2.45);
    this._heroBaseYaw = -2.24;
    this._heroScale = 1.72;

    this._onTick = this._tick.bind(this);
    this._onResize = this.resize.bind(this);
    this._onVisibility = this._handleVisibility.bind(this);

    this._init();
  }

  _init() {
    if (!this.canvas || typeof window === 'undefined') return;
    try {
      const rect = this.canvas.getBoundingClientRect();
      const w = Math.max(320, Math.round(rect.width || window.innerWidth || 1280));
      const h = Math.max(200, Math.round(rect.height || window.innerHeight || 720));

      const renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: true,
        alpha: false,
        powerPreference: 'low-power',
      });
      renderer.shadowMap.enabled = false;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.12;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      renderer.setSize(w, h, false);

      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x2e98f6);
      scene.fog = new THREE.Fog(0xb2dcff, 95, 275);

      // 3-light vibrant arcade sunlit hierarchy (zero real-time shadows)
      // Key light placed front-3/4 so the hero car's hood, grille & camera-facing side pop brightly
      const fill = new THREE.HemisphereLight(0xc8ecff, 0x4b8a3e, 0.98);
      const key = new THREE.DirectionalLight(0xfff4d4, 2.55);
      key.position.set(24, 44, 34);
      key.castShadow = false;
      const rim = new THREE.DirectionalLight(0x7ccbff, 0.78);
      rim.position.set(-46, 26, -32);
      rim.castShadow = false;
      scene.add(fill, key, rim);

      // Track-level low-angle 3/4 racing-poster camera: sits over the right-center asphalt so the
      // sweeping road & red/white curbs fill the foreground, hero car commands left-center,
      // and grandstand + barriers + sunlit mountains rise behind
      const fov = w / h < 1.0 ? 54 : 44;
      const camera = new THREE.PerspectiveCamera(fov, w / h, 0.5, 340);
      camera.position.set(0.35, 2.15, 11.4);
      camera.lookAt(-2.1, 1.48, -18.0);

      this._renderer = renderer;
      this._scene = scene;
      this._camera = camera;

      this._buildWorldGeometry();
      this._loadComposedScenery();

      window.addEventListener('resize', this._onResize);
      document.addEventListener('visibilitychange', this._onVisibility);
    } catch {
      // Gracefully fall back to CSS sky gradient in headless / non-WebGL environments
      this._renderer = null;
    }
  }

  _buildWorldGeometry() {
    const scene = this._scene;

    // 1. Sky Dome + Warm Horizon Sun Disc (2 draw calls)
    const skyDome = buildSkyDomeMesh();
    scene.add(skyDome);
    this._ownedGeos.push(skyDome.geometry);
    this._ownedMats.push(skyDome.material);

    const sunGeo = new THREE.CircleGeometry(10.5, 20);
    const sunMat = new THREE.MeshBasicMaterial({ color: 0xfff3cc, fog: false, depthWrite: false });
    const sunMesh = new THREE.Mesh(sunGeo, sunMat);
    sunMesh.position.set(-44, 34, -185);
    sunMesh.lookAt(0.35, 2.15, 11.4);
    scene.add(sunMesh);
    this._ownedGeos.push(sunGeo);
    this._ownedMats.push(sunMat);

    // 2. Stylized Low-Poly Drifting Clouds (1 InstancedMesh draw call)
    const cloudGeo = buildCloudGeometry();
    const cloudMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      emissive: 0xfff0d8,
      emissiveIntensity: 0.42,
      flatShading: true,
      fog: false,
    });
    const cloudSpecs = [
      { x: -58, y: 31, z: -115, sx: 3.6, sy: 2.2, sz: 2.4, speed: 0.55 },
      { x: -16, y: 36, z: -135, sx: 4.5, sy: 2.5, sz: 2.8, speed: 0.42 },
      { x: 24, y: 33, z: -125, sx: 3.2, sy: 2.0, sz: 2.2, speed: 0.48 },
      { x: -42, y: 24, z: -85, sx: 2.6, sy: 1.6, sz: 1.8, speed: 0.65 },
      { x: 8, y: 27, z: -98, sx: 2.9, sy: 1.8, sz: 2.0, speed: 0.52 },
      { x: -86, y: 28, z: -130, sx: 3.8, sy: 2.2, sz: 2.5, speed: 0.46 },
    ];
    const cloudMesh = new THREE.InstancedMesh(cloudGeo, cloudMat, cloudSpecs.length);
    cloudMesh.castShadow = false;
    cloudMesh.receiveShadow = false;
    cloudMesh.frustumCulled = false;
    for (let i = 0; i < cloudSpecs.length; i += 1) {
      const cs = cloudSpecs[i];
      _dummy.position.set(cs.x, cs.y, cs.z);
      _dummy.rotation.set(0, i * 0.9, 0);
      _dummy.scale.set(cs.sx, cs.sy, cs.sz);
      _dummy.updateMatrix();
      cloudMesh.setMatrixAt(i, _dummy.matrix);
    }
    cloudMesh.instanceMatrix.needsUpdate = true;
    scene.add(cloudMesh);
    this._cloudMesh = cloudMesh;
    this._cloudData = cloudSpecs;
    this._ownedGeos.push(cloudGeo);
    this._ownedMats.push(cloudMat);

    // 3. Three Atmospheric Mountain / Ridge Layers (merged into 1 draw call via shared vertex-colored material)
    const farRidge = buildRidgeLayerGeometry({
      zBase: -158,
      width: 340,
      segmentsX: 34,
      depth: 52,
      baseHeight: 18,
      peakScale: 46,
      seedOffset: 0.7,
      lowColorHex: 0x4d84cc,
      highColorHex: 0x76b0ec,
      crestColorHex: 0xf2f8ff,
      rightCalmFactor: 0.42,
    });
    const midRidge = buildRidgeLayerGeometry({
      zBase: -116,
      width: 290,
      segmentsX: 32,
      depth: 42,
      baseHeight: 9,
      peakScale: 26,
      seedOffset: 2.35,
      lowColorHex: 0x2f6ca2,
      highColorHex: 0x4d92c8,
      crestColorHex: 0x90c6ec,
      rightCalmFactor: 0.40,
    });
    const nearRidge = buildRidgeLayerGeometry({
      zBase: -82,
      width: 240,
      segmentsX: 28,
      depth: 32,
      baseHeight: 4.0,
      peakScale: 15.0,
      seedOffset: 4.15,
      lowColorHex: 0x34823e,
      highColorHex: 0x50ad44,
      crestColorHex: 0x84d252,
      rightCalmFactor: 0.38,
    });
    const mergedRidges = mergeGeometries([farRidge, midRidge, nearRidge], false);
    farRidge.dispose();
    midRidge.dispose();
    nearRidge.dispose();
    const ridgeMat = new THREE.MeshLambertMaterial({
      vertexColors: true,
      flatShading: true,
      emissive: 0x1a2840,
      emissiveIntensity: 0.16,
    });
    const ridgeMesh = new THREE.Mesh(mergedRidges, ridgeMat);
    scene.add(ridgeMesh);
    this._ownedGeos.push(mergedRidges);
    this._ownedMats.push(ridgeMat);

    // 4. Sweeping Perspective Racing Road + Curbs + Rolling Meadow Terrain
    const roadCurve = createMenuRoadCurve();
    this._roadCurve = roadCurve;
    const sampleCount = 72;
    const roadPts = roadCurve.getSpacedPoints(sampleCount);
    const laterals = new Array(sampleCount + 1);
    const distances = new Float32Array(sampleCount + 1);
    distances[0] = 0;

    for (let i = 0; i <= sampleCount; i += 1) {
      const prev = roadPts[Math.max(0, i - 1)];
      const next = roadPts[Math.min(sampleCount, i + 1)];
      const tx = next.x - prev.x;
      const tz = next.z - prev.z;
      const len = Math.hypot(tx, tz) || 1;
      laterals[i] = new THREE.Vector3(-(tz / len), 0, tx / len);
      if (i > 0) {
        distances[i] = distances[i - 1] + Math.hypot(roadPts[i].x - roadPts[i - 1].x, roadPts[i].z - roadPts[i - 1].z);
      }
    }

    const terrainMesh = buildRollingTerrainMesh(roadPts);
    scene.add(terrainMesh);
    this._ownedGeos.push(terrainMesh.geometry);
    this._ownedMats.push(terrainMesh.material);

    const roadHalfW = 6.8;
    const curbW = 1.05;
    const roadGeo = buildOpenRibbonGeometry(roadPts, laterals, distances, roadHalfW, -roadHalfW, 0.03, 12.5);
    const fallbackRoadTex = createMenuRoadTexture();
    if (fallbackRoadTex) this._ownedTexs.push(fallbackRoadTex);
    const roadMat = new THREE.MeshLambertMaterial({
      map: fallbackRoadTex,
      emissive: 0x161c28,
      emissiveIntensity: 0.22,
    });
    const roadMesh = new THREE.Mesh(roadGeo, roadMat);
    scene.add(roadMesh);
    this._roadMat = roadMat;
    this._ownedGeos.push(roadGeo);
    this._ownedMats.push(roadMat);

    // Upgrade to shared cached road-asphalt.jpg if available (reused by RaceScene, zero duplicate VRAM)
    loadSharedWorldTextures().then((loaded) => {
      if (this._disposed || !this._roadMat || !loaded || !loaded.road) return;
      this._roadMat.map = loaded.road;
      this._roadMat.color.setRGB(1.14, 1.17, 1.22);
      this._roadMat.needsUpdate = true;
    });

    const rightCurbGeo = buildOpenRibbonGeometry(roadPts, laterals, distances, roadHalfW + curbW, roadHalfW, 0.04, 5.5);
    const leftCurbGeo = buildOpenRibbonGeometry(roadPts, laterals, distances, -roadHalfW, -(roadHalfW + curbW), 0.04, 5.5);
    const curbsGeo = mergeGeometries([rightCurbGeo, leftCurbGeo], false);
    rightCurbGeo.dispose();
    leftCurbGeo.dispose();
    const curbTex = createMenuCurbTexture();
    if (curbTex) this._ownedTexs.push(curbTex);
    const curbsMat = new THREE.MeshLambertMaterial({
      map: curbTex,
      emissive: 0x221212,
      emissiveIntensity: 0.14,
    });
    const curbsMesh = new THREE.Mesh(curbsGeo, curbsMat);
    scene.add(curbsMesh);
    this._ownedGeos.push(curbsGeo);
    this._ownedMats.push(curbsMat);

    // 5. Phase 4.7.2: Grounded hero car contact shadow oval (hidden until hero GLB is ready)
    const heroShadowGeo = new THREE.CircleGeometry(1, 24);
    heroShadowGeo.rotateX(-Math.PI / 2);
    const heroShadowMat = new THREE.MeshBasicMaterial({
      color: 0x0b1628,
      transparent: true,
      opacity: 0.40,
      depthWrite: false,
    });
    const heroShadowMesh = new THREE.Mesh(heroShadowGeo, heroShadowMat);
    heroShadowMesh.position.set(this._heroBasePos.x - 0.14, 0.044, this._heroBasePos.z - 0.10);
    heroShadowMesh.rotation.y = this._heroBaseYaw;
    heroShadowMesh.scale.set(2.52, 1, 4.02);
    heroShadowMesh.visible = false;
    scene.add(heroShadowMesh);
    this._heroShadowMesh = heroShadowMesh;
    this._ownedGeos.push(heroShadowGeo);
    this._ownedMats.push(heroShadowMat);
  }

  _clearHeroRig() {
    if (this._heroRig) {
      if (this._scene && this._heroRig.root.parent === this._scene) {
        this._scene.remove(this._heroRig.root);
      }
      disposeVehicleVisual(this._heroRig);
      this._heroRig = null;
    }
    if (this._heroShadowMesh) {
      this._heroShadowMesh.visible = false;
    }
  }

  /**
   * Phase 4.7.2: Showcase the player's currently selected vehicle (or catalog default) on the menu road.
   * Uses `usePlaceholder: false` + monotonic request token so zero boxy fallback flash or duplicates occur.
   */
  setHeroVehicle(vehicleId = DEFAULT_VEHICLE_ID, tintHex = null) {
    if (this._disposed || !this._scene) return;
    const def = getVehicleById(vehicleId || DEFAULT_VEHICLE_ID);
    if (
      this._heroRig &&
      !this._heroRig.disposed &&
      this._heroRig.vehicleId === def.id
    ) {
      applyVehiclePaintTint(this._heroRig, tintHex);
      if (this._heroRig.isReady && this._renderer && this._camera) {
        this._renderer.render(this._scene, this._camera);
      }
      return;
    }

    const reqId = (this._heroRequestId += 1);
    this._clearHeroRig();

    const mountHero = (readyRig) => {
      if (reqId !== this._heroRequestId || readyRig.disposed || this._disposed || !this._scene) {
        if (this._scene && readyRig.root.parent === this._scene) {
          this._scene.remove(readyRig.root);
        }
        disposeVehicleVisual(readyRig);
        return;
      }
      readyRig.root.position.copy(this._heroBasePos);
      readyRig.root.rotation.set(0, this._heroBaseYaw, 0);
      readyRig.root.scale.setScalar(this._heroScale);
      // Restrained parked-hero front-wheel angle toward the camera
      for (let i = 0; i < readyRig.frontSteerPivots.length; i += 1) {
        readyRig.frontSteerPivots[i].rotation.y = 0.24;
      }
      if (readyRig.root.parent !== this._scene) {
        this._scene.add(readyRig.root);
      }
      if (this._heroShadowMesh) {
        this._heroShadowMesh.visible = true;
      }
      if (this._renderer && this._camera) {
        this._renderer.render(this._scene, this._camera);
      }
    };

    this._heroRig = createVehicleVisual(def.id, null, null, null, tintHex, {
      usePlaceholder: false,
      onReady: mountHero,
    });
  }

  _loadComposedScenery() {
    loadSceneryAssets().then((assets) => {
      if (this._disposed || !this._scene || !this._roadCurve || !assets || !assets.geometries) return;
      const curve = this._roadCurve;
      const roadEdge = 7.85;
      const shadowSpecs = [];

      const sampleAt = (t) => {
        curve.getPointAt(t, _pt);
        curve.getTangentAt(t, _tan);
        _tan.y = 0;
        _tan.normalize();
        _lat.set(-_tan.z, 0, _tan.x);
      };

      const addInstanced = (key, specs, tintPalette = null) => {
        const geom = assets.geometries[key];
        if (!geom || !specs || specs.length === 0) return;
        const mesh = new THREE.InstancedMesh(geom, assets.material, specs.length);
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.matrixAutoUpdate = false;
        for (let i = 0; i < specs.length; i += 1) {
          const s = specs[i];
          _dummy.position.set(s.x, s.y || 0, s.z);
          _dummy.rotation.set(0, s.rotY || 0, 0);
          if (s.sx !== undefined) _dummy.scale.set(s.sx, s.sy, s.sz);
          else _dummy.scale.setScalar(s.scale || 1);
          _dummy.updateMatrix();
          mesh.setMatrixAt(i, _dummy.matrix);
          if (tintPalette) {
            _tmpColor.setHex(tintPalette[i % tintPalette.length]);
            mesh.setColorAt(i, _tmpColor);
          }
        }
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.computeBoundingSphere();
        this._scene.add(mesh);
        this._sceneryMeshes.push(mesh);
      };

      // 1. Connected outer-curve racing barriers along the mid-ground sweep
      const barrierSpecs = [];
      for (let i = 0; i < 6; i += 1) {
        const t = 0.36 + i * 0.048;
        sampleAt(t);
        const side = 1;
        const bx = _pt.x + _lat.x * side * (roadEdge + 1.15);
        const bz = _pt.z + _lat.z * side * (roadEdge + 1.15);
        const rotY = Math.atan2(-_tan.z, _tan.x);
        barrierSpecs.push({ x: bx, z: bz, rotY, sx: 5.2, sy: 8.8, sz: 6.4 });
        shadowSpecs.push({ x: bx - 0.3, z: bz - 0.2, rotY, sx: 2.6, sz: 0.8 });
      }
      addInstanced('barrier', barrierSpecs);

      // 2. Directional chevron boards guiding the eye into the sweeping left turn
      const chevSpecs = [];
      for (const t of [0.42, 0.50, 0.58]) {
        sampleAt(t);
        const cx = _pt.x + _lat.x * (roadEdge + 2.6);
        const cz = _pt.z + _lat.z * (roadEdge + 2.6);
        const rotY = Math.atan2(-_tan.x * 0.7 - _lat.x * 0.7, -_tan.z * 0.7 - _lat.z * 0.7);
        chevSpecs.push({ x: cx, z: cz, rotY, scale: 0.55 });
      }
      addInstanced('chevronLeft', chevSpecs);

      // 3. Trackside Grandstand + Paddock Tent (left-midground racing landmark; keeps right UI calm)
      sampleAt(0.28);
      const gsX = _pt.x - _lat.x * (roadEdge + 7.2);
      const gsZ = _pt.z - _lat.z * (roadEdge + 7.2);
      const gsRot = Math.atan2(_lat.x, _lat.z);
      addInstanced('grandstand', [{ x: gsX, z: gsZ, rotY: gsRot, scale: 6.2 }]);
      shadowSpecs.push({ x: gsX - 0.8, z: gsZ - 0.5, rotY: gsRot, sx: 4.0, sz: 3.6 });

      sampleAt(0.18);
      const tentX = _pt.x - _lat.x * (roadEdge + 6.4);
      const tentZ = _pt.z - _lat.z * (roadEdge + 6.4);
      const tentRot = Math.atan2(_lat.x, _lat.z) + 0.15;
      addInstanced('tent', [{ x: tentX, z: tentZ, rotY: tentRot, scale: 4.8 }]);
      shadowSpecs.push({ x: tentX - 0.6, z: tentZ - 0.4, rotY: tentRot, sx: 2.8, sz: 2.8 });

      // 4. Checkered Racing Flags + Modern Trackside Light Posts
      const flagSpecs = [];
      for (const [t, side] of [[0.22, -1], [0.34, -1], [0.46, 1], [0.64, -1]]) {
        sampleAt(t);
        const fx = _pt.x + _lat.x * side * (roadEdge + 2.4);
        const fz = _pt.z + _lat.z * side * (roadEdge + 2.4);
        flagSpecs.push({ x: fx, z: fz, rotY: Math.atan2(_tan.x, _tan.z) + side * 0.35, scale: 3.6 });
      }
      addInstanced('flag', flagSpecs);

      const lampSpecs = [];
      for (const [t, side] of [[0.30, -1], [0.54, 1], [0.74, -1]]) {
        sampleAt(t);
        const lx = _pt.x + _lat.x * side * (roadEdge + 2.2);
        const lz = _pt.z + _lat.z * side * (roadEdge + 2.2);
        lampSpecs.push({ x: lx, z: lz, rotY: Math.atan2(-_lat.x * side, -_lat.z * side), scale: 8.2 });
      }
      addInstanced('lightPost', lampSpecs);

      // 5. Organic varied pine tree clusters (denser left/valley, intentionally open on right behind UI)
      const treeSpecs = [
        // Left foreground & midground hillside
        { x: -24, z: 4, scale: 4.8, rotY: 0.4 },
        { x: -29, z: -2, scale: 5.8, rotY: 1.7 },
        { x: -21, z: -9, scale: 4.1, rotY: 2.5 },
        { x: -33, z: -15, scale: 6.2, rotY: 0.9 },
        { x: -26, z: -22, scale: 5.0, rotY: 3.1 },
        { x: -38, z: -28, scale: 6.5, rotY: 4.2 },
        { x: -16, z: -31, scale: 4.3, rotY: 1.2 },
        // Center-left distant valley framing the curve
        { x: -42, z: -46, scale: 6.0, rotY: 2.0 },
        { x: -32, z: -54, scale: 5.1, rotY: 5.1 },
        { x: -5, z: -56, scale: 5.4, rotY: 0.6 },
        { x: 4, z: -48, scale: 4.5, rotY: 2.9 },
        { x: -3, z: -70, scale: 5.8, rotY: 1.5 },
        { x: -36, z: -76, scale: 6.4, rotY: 3.8 },
        { x: -11, z: -84, scale: 5.2, rotY: 0.2 },
        // Sparse mid-right accents (kept far back / low visual noise behind buttons)
        { x: 18, z: -24, scale: 4.4, rotY: 1.9 },
        { x: 24, z: -34, scale: 5.1, rotY: 4.6 },
        { x: 16, z: -52, scale: 4.8, rotY: 0.8 },
        { x: 30, z: -58, scale: 5.5, rotY: 2.4 },
      ];
      addInstanced('tree', treeSpecs, [0x6cb858, 0x56a44e, 0x7cc860, 0x4d9646]);
      for (let i = 0; i < treeSpecs.length; i += 1) {
        const tr = treeSpecs[i];
        shadowSpecs.push({ x: tr.x - 0.7, z: tr.z - 0.4, rotY: 0, sx: tr.scale * 0.45, sz: tr.scale * 0.45 });
      }

      // 6. Low-poly roadside boulders for natural terrain grounding
      const boulderSpecs = [
        { x: -18, z: 8, scale: 0.52, rotY: 0.5 },
        { x: -24, z: -14, scale: 0.68, rotY: 1.9 },
        { x: 12, z: -16, scale: 0.46, rotY: 3.1 },
        { x: -12, z: -36, scale: 0.58, rotY: 2.2 },
        { x: 9, z: -40, scale: 0.62, rotY: 4.4 },
        { x: -28, z: -60, scale: 0.74, rotY: 0.9 },
      ];
      addInstanced('boulder', boulderSpecs, [0xc8d4df, 0xb8c6d4, 0xd4dce4]);

      // 7. Grounded contact shadows (1 draw call, zero real-time shadows)
      if (assets.shadowGeo && assets.shadowMat && shadowSpecs.length > 0) {
        assets.shadowMat.color.setHex(0x1b3420);
        assets.shadowMat.opacity = 0.22;
        const shMesh = new THREE.InstancedMesh(assets.shadowGeo, assets.shadowMat, shadowSpecs.length);
        shMesh.castShadow = false;
        shMesh.receiveShadow = false;
        shMesh.matrixAutoUpdate = false;
        for (let i = 0; i < shadowSpecs.length; i += 1) {
          const s = shadowSpecs[i];
          _dummy.position.set(s.x, 0.05, s.z);
          _dummy.rotation.set(0, s.rotY, 0);
          _dummy.scale.set(s.sx, 1, s.sz);
          _dummy.updateMatrix();
          shMesh.setMatrixAt(i, _dummy.matrix);
        }
        shMesh.instanceMatrix.needsUpdate = true;
        shMesh.computeBoundingSphere();
        this._scene.add(shMesh);
        this._sceneryMeshes.push(shMesh);
      }

      // Render immediately so scenery appears without waiting if paused/reduced-motion
      if (this._renderer && this._scene && this._camera) {
        this._renderer.render(this._scene, this._camera);
      }
    });
  }

  _handleVisibility() {
    if (document.hidden) {
      this._cancelRaf();
    } else if (this._running) {
      this._lastTime = performance.now();
      this._scheduleRaf();
    }
  }

  _scheduleRaf() {
    if (this._disposed || !this._renderer || this._rafId !== null) return;
    this._rafId = requestAnimationFrame(this._onTick);
  }

  _cancelRaf() {
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  _tick(now) {
    this._rafId = null;
    if (this._disposed || !this._running || !this._renderer || document.hidden) return;

    const dt = Math.min(0.05, Math.max(0, (now - this._lastTime) * 0.001));
    this._lastTime = now;

    if (!this._reducedMotion) {
      this._clock += dt;

      // Subtle cloud drift across upper sky (zero allocations)
      if (this._cloudMesh && this._cloudData.length > 0) {
        for (let i = 0; i < this._cloudData.length; i += 1) {
          const cs = this._cloudData[i];
          cs.x += cs.speed * dt;
          if (cs.x > 85) cs.x = -95;
          _dummy.position.set(cs.x, cs.y, cs.z);
          _dummy.rotation.set(0, i * 0.9, 0);
          _dummy.scale.set(cs.sx, cs.sy, cs.sz);
          _dummy.updateMatrix();
          this._cloudMesh.setMatrixAt(i, _dummy.matrix);
        }
        this._cloudMesh.instanceMatrix.needsUpdate = true;
      }

      // Gentle cinematic camera breathing around the track-level 3/4 hero stance (keeps menu UI rock-steady)
      this._camera.position.set(
        0.35 + Math.sin(this._clock * 0.24) * 0.34,
        2.15 + Math.cos(this._clock * 0.19) * 0.08,
        11.4 + Math.sin(this._clock * 0.16) * 0.22,
      );
      this._camera.lookAt(-2.1, 1.48, -18.0);

      // Subtle hero car engine-idle suspension breathing (zero physics, zero allocations)
      if (this._heroRig && this._heroRig.isReady && !this._heroRig.disposed) {
        this._heroRig.root.position.y = this._heroBasePos.y + Math.sin(this._clock * 1.65) * 0.015;
        this._heroRig.root.rotation.z = Math.sin(this._clock * 1.1) * 0.004;
      }
    }

    this._renderer.render(this._scene, this._camera);
    this._scheduleRaf();
  }

  resize() {
    if (this._disposed || !this._renderer || !this._camera || !this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(320, Math.round(rect.width || window.innerWidth || 1280));
    const h = Math.max(200, Math.round(rect.height || window.innerHeight || 720));
    this._renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this._renderer.setSize(w, h, false);
    const aspect = w / h;
    this._camera.fov = aspect < 1.0 ? 54 : 44;
    this._camera.aspect = aspect;
    this._camera.updateProjectionMatrix();
    this._renderer.render(this._scene, this._camera);
  }

  start() {
    if (this._disposed || !this._renderer) return;
    if (this._running) {
      if (!this._reducedMotion) this._scheduleRaf();
      return;
    }
    this._running = true;
    this.resize();
    this._lastTime = performance.now();
    this._renderer.render(this._scene, this._camera);
    if (!this._reducedMotion) {
      this._scheduleRaf();
    }
  }

  pause() {
    this._running = false;
    this._cancelRaf();
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._heroRequestId += 1;
    this.pause();
    this._clearHeroRig();
    window.removeEventListener('resize', this._onResize);
    document.removeEventListener('visibilitychange', this._onVisibility);

    for (let i = 0; i < this._sceneryMeshes.length; i += 1) {
      this._sceneryMeshes[i].dispose();
    }
    this._sceneryMeshes.length = 0;

    if (this._cloudMesh) {
      this._cloudMesh.dispose();
      this._cloudMesh = null;
    }

    for (let i = 0; i < this._ownedGeos.length; i += 1) {
      this._ownedGeos[i].dispose();
    }
    this._ownedGeos.length = 0;

    for (let i = 0; i < this._ownedMats.length; i += 1) {
      this._ownedMats[i].dispose();
    }
    this._ownedMats.length = 0;

    for (let i = 0; i < this._ownedTexs.length; i += 1) {
      this._ownedTexs[i].dispose();
    }
    this._ownedTexs.length = 0;

    if (this._scene) {
      this._scene.clear();
      this._scene = null;
    }
    if (this._renderer) {
      this._renderer.dispose();
      this._renderer = null;
    }
  }
}
