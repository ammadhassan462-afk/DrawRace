import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildCarMesh } from './carMesh.js';
import { getVehicleById } from './vehicleCatalog.js';

const COSMO_PALETTE_URL = './assets/models/cars/Textures/cosmo-palette.png';
const GLBZIP_COLOR_URL = './assets/models/cars/Textures/glbzip-color.png';

// Module-level caches — loaded/created ONCE and shared across player, AI fleet, and Garage preview
const _gltfLoader = new GLTFLoader();
const _templatePromises = new Map();
const _resolvedTemplates = new Map();
const _sharedMaterials = new Map();
const _sharedMaterialSet = new Set();
const _colorLambertCache = new Map();
const _tintedMatCache = new Map();
let _sharedCosmoTex = null;
let _sharedGlbzipTex = null;

// Pre-allocated scratch objects for zero-allocation normalization & wheel updates
const _box = new THREE.Box3();
const _size = new THREE.Vector3();
const _center = new THREE.Vector3();
const _mat4 = new THREE.Matrix4();

function getSharedTexture(pack) {
  if (typeof window === 'undefined' || typeof Image === 'undefined') return null;
  if (pack === 'glbzip') {
    if (!_sharedGlbzipTex) {
      _sharedGlbzipTex = new THREE.TextureLoader().load(GLBZIP_COLOR_URL);
      _sharedGlbzipTex.colorSpace = THREE.SRGBColorSpace;
      _sharedGlbzipTex.flipY = false;
      _sharedGlbzipTex.generateMipmaps = true;
      _sharedGlbzipTex.minFilter = THREE.LinearMipmapLinearFilter;
      _sharedGlbzipTex.magFilter = THREE.LinearFilter;
    }
    return _sharedGlbzipTex;
  }
  if (!_sharedCosmoTex) {
    _sharedCosmoTex = new THREE.TextureLoader().load(COSMO_PALETTE_URL);
    _sharedCosmoTex.colorSpace = THREE.SRGBColorSpace;
    _sharedCosmoTex.flipY = false;
    _sharedCosmoTex.generateMipmaps = true;
    _sharedCosmoTex.minFilter = THREE.LinearMipmapLinearFilter;
    _sharedCosmoTex.magFilter = THREE.LinearFilter;
  }
  return _sharedCosmoTex;
}

function registerSharedMaterial(key, mat) {
  _sharedMaterials.set(key, mat);
  _sharedMaterialSet.add(mat);
  return mat;
}

/**
 * Role-based shared automotive materials (zero extra textures, zero envMaps):
 * - paint: Glossy MeshPhongMaterial for clearcoat body highlights
 * - glass: Darker, tighter-specular MeshPhongMaterial for windows
 * - rim:   Crisp metallic-sheen MeshPhongMaterial for alloy wheel rims
 * - light: Controlled emissive MeshLambertMaterial using shared palette emissiveMap
 * - matte: Pure diffuse MeshLambertMaterial for rubber tires and dark trim
 */
function getSharedRoleMaterial(pack, role) {
  const key = `${pack}_${role}`;
  const existing = _sharedMaterials.get(key);
  if (existing) return existing;

  const tex = getSharedTexture(pack);
  let mat;
  if (role === 'paint') {
    mat = new THREE.MeshPhongMaterial({
      map: tex,
      specular: new THREE.Color(0x5a6878),
      shininess: 52,
      flatShading: false,
    });
  } else if (role === 'glass') {
    mat = new THREE.MeshPhongMaterial({
      map: tex,
      color: 0xd4e4f5,
      specular: new THREE.Color(0x9ab8d8),
      shininess: 95,
      flatShading: false,
    });
  } else if (role === 'rim') {
    mat = new THREE.MeshPhongMaterial({
      map: tex,
      specular: new THREE.Color(0x8a96a6),
      shininess: 78,
      flatShading: false,
    });
  } else if (role === 'light') {
    mat = new THREE.MeshLambertMaterial({
      map: tex,
      emissiveMap: tex,
      emissive: pack === 'glbzip' ? 0xffaa44 : 0xffffff,
      emissiveIntensity: pack === 'glbzip' ? 0.85 : 0.75,
      flatShading: false,
    });
  } else {
    // 'matte' — rubber tires, undercarriage, dark trim (zero specular shine)
    mat = new THREE.MeshLambertMaterial({
      map: tex,
      flatShading: false,
    });
  }
  return registerSharedMaterial(key, mat);
}

function getSharedColorMaterial(srcMat) {
  const hex = srcMat && srcMat.color ? srcMat.color.getHex() : 0xd0d6e0;
  const emissiveHex = srcMat && srcMat.emissive ? srcMat.emissive.getHex() : 0x000000;
  const key = `${hex}_${emissiveHex}`;
  let cached = _colorLambertCache.get(key);
  if (!cached) {
    cached = new THREE.MeshLambertMaterial({
      color: hex,
      emissive: emissiveHex,
      emissiveIntensity: emissiveHex ? 0.35 : 0,
    });
    _colorLambertCache.set(key, cached);
    _sharedMaterialSet.add(cached);
  }
  return cached;
}

function classifyMaterialRole(srcMat, pack, isWheel) {
  const matName = srcMat && srcMat.name ? srcMat.name.toLowerCase() : '';
  if (pack === 'cosmo') {
    if (isWheel) {
      return matName === 'metallic' ? 'rim' : 'matte';
    }
    if (matName === 'glass') return 'glass';
    if (matName === 'light') return 'light';
    if (matName === 'metallic') return 'paint';
    return 'matte';
  }
  if (pack === 'glbzip') {
    if (isWheel) return 'matte';
    if (matName.includes('bloom')) return 'light';
    return 'paint';
  }
  return isWheel ? 'matte' : 'paint';
}

function resolveOptimizedMaterial(srcMat, pack, isWheel) {
  if (srcMat && (srcMat.map || srcMat.emissiveMap)) {
    const role = classifyMaterialRole(srcMat, pack, isWheel);
    return { mat: getSharedRoleMaterial(pack, role), role };
  }
  return { mat: getSharedColorMaterial(srcMat), role: 'matte' };
}

/**
 * Determine whether a mesh inside a normalized car GLB is a wheel (or wheel rim/tire).
 */
function isWheelMesh(mesh, localBox) {
  const name = mesh.name || '';
  if (/wheel|tire|tyre|rim/i.test(name)) return true;
  if (/^Cylinder/i.test(name)) {
    localBox.getSize(_size);
    // Wheels are narrow in X and roughly round in Y/Z
    if (_size.x < _size.y * 0.7 && Math.abs(_size.y - _size.z) < _size.y * 0.25) {
      return true;
    }
  }
  return false;
}

/**
 * Strip non-essential attributes and ensure non-indexed geometry for clean mergeGeometries.
 */
function normalizeGeoForMerge(geo) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  if (!g.attributes.normal) g.computeVertexNormals();
  // Keep only position, normal, uv so attributes match cleanly across merged parts
  for (const attrName of Object.keys(g.attributes)) {
    if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
      g.deleteAttribute(attrName);
    }
  }
  if (!g.attributes.uv) {
    const count = g.attributes.position.count;
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  return g;
}

/**
 * Build a normalized, low-draw-call cached template from a parsed GLTF scene:
 * - Faces -Z, uniformly scaled to targetLength, centered in XZ, minY = 0
 * - Merges static body meshes sharing the same lightweight MeshLambertMaterial
 * - Groups wheel sub-meshes into centered 4-wheel axle pivots (front steer + spin, rear spin)
 */
function buildNormalizedTemplate(gltfScene, vehicleDef) {
  const cfg = vehicleDef.modelConfig;
  const pack = vehicleDef.pack;

  // 1. Measure raw bounding box after yawOffset rotation
  const wrapper = new THREE.Group();
  wrapper.rotation.y = cfg.yawOffset || 0;
  wrapper.add(gltfScene);
  wrapper.updateMatrixWorld(true);

  _box.setFromObject(wrapper);
  _box.getSize(_size);
  _box.getCenter(_center);

  const rawLen = Math.max(0.01, _size.z);
  const scale = (cfg.targetLength || 4.25) / rawLen;
  const offsetX = -_center.x * scale;
  const offsetY = -_box.min.y * scale + (cfg.yOffset || 0);
  const offsetZ = -_center.z * scale;

  // Bake transform matrix: scale + center XZ + ground minY=0
  const bakeMat = new THREE.Matrix4()
    .makeTranslation(offsetX, offsetY, offsetZ)
    .multiply(new THREE.Matrix4().makeScale(scale, scale, scale));

  // Collect static body geometries grouped by shared material, and wheel clusters grouped by (x,z) quadrant
  const bodyByMat = new Map();
  const wheelClusters = new Map();

  wrapper.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry || !obj.geometry.attributes.position) return;
    const srcMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;

    // Bake world transform into cloned geometry
    _mat4.copy(bakeMat).multiply(obj.matrixWorld);
    const bakedGeo = normalizeGeoForMerge(obj.geometry);
    bakedGeo.applyMatrix4(_mat4);
    bakedGeo.computeBoundingBox();

    const isWheel = isWheelMesh(obj, bakedGeo.boundingBox);
    const { mat: optMat, role } = resolveOptimizedMaterial(srcMat, pack, isWheel);

    if (isWheel) {
      bakedGeo.boundingBox.getCenter(_center);
      // Group tire + rim sharing the same wheel quadrant (FL, FR, RL, RR)
      const qKey = `${_center.x < 0 ? 'L' : 'R'}_${_center.z < 0 ? 'F' : 'B'}`;
      let cluster = wheelClusters.get(qKey);
      if (!cluster) {
        cluster = { isFront: _center.z < 0, parts: [], box: new THREE.Box3() };
        wheelClusters.set(qKey, cluster);
      }
      cluster.parts.push({ geo: bakedGeo, mat: optMat });
      cluster.box.union(bakedGeo.boundingBox);
    } else {
      let list = bodyByMat.get(optMat);
      if (!list) {
        list = [];
        bodyByMat.set(optMat, list);
      }
      // Only tint actual body paint (preserves clear windows, glowing lights & matte trim)
      list.push({ geo: bakedGeo, isPaintable: role === 'paint' });
    }
  });

  // Dispose raw GLTF geometries & materials (we use our optimized shared materials & baked geometries)
  wrapper.traverse((obj) => {
    if (obj.isMesh) {
      if (obj.geometry) obj.geometry.dispose();
      const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
      for (const m of mats) {
        if (m && !_sharedMaterialSet.has(m)) {
          if (m.map && m.map !== _sharedCosmoTex && m.map !== _sharedGlbzipTex) {
            m.map.dispose();
          }
          if (
            m.emissiveMap &&
            m.emissiveMap !== m.map &&
            m.emissiveMap !== _sharedCosmoTex &&
            m.emissiveMap !== _sharedGlbzipTex
          ) {
            m.emissiveMap.dispose();
          }
          m.dispose();
        }
      }
    }
  });

  // Build final merged template meshes
  const bodyParts = [];
  for (const [mat, items] of bodyByMat.entries()) {
    const geos = items.map((it) => it.geo);
    const isPaintable = items.some((it) => it.isPaintable);
    const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
    if (geos.length > 1) {
      for (const g of geos) g.dispose();
    }
    if (merged) {
      merged.computeBoundingSphere();
      bodyParts.push({ geometry: merged, material: mat, isPaintable });
    }
  }

  // Build centered wheel clusters (merge same-material parts inside each wheel)
  const wheels = [];
  let rearLeft = null;
  let rearRight = null;
  for (const cluster of wheelClusters.values()) {
    cluster.box.getCenter(_center);
    cluster.box.getSize(_size);
    const tireWidth = _size.x;
    const wByMat = new Map();
    for (const part of cluster.parts) {
      part.geo.translate(-_center.x, -_center.y, -_center.z);
      let list = wByMat.get(part.mat);
      if (!list) {
        list = [];
        wByMat.set(part.mat, list);
      }
      list.push(part.geo);
    }
    const meshes = [];
    for (const [mat, geos] of wByMat.entries()) {
      const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
      if (geos.length > 1) {
        for (const g of geos) g.dispose();
      }
      if (merged) {
        merged.computeBoundingSphere();
        meshes.push({ geometry: merged, material: mat });
      }
    }
    const wEntry = {
      isFront: cluster.isFront,
      px: _center.x,
      py: _center.y,
      pz: _center.z,
      tireWidth,
      meshes,
    };
    wheels.push(wEntry);
    if (!cluster.isFront) {
      if (_center.x < 0) rearLeft = wEntry;
      else rearRight = wEntry;
    }
  }

  // Derive exact rear-tire ground contact offsets from live wheel pivots (fallback to audited catalog metadata)
  const fallbackRear = cfg.rearWheels || { leftX: -0.74, rightX: 0.74, rearZ: 1.28, tireWidth: 0.22 };
  const rearWheels =
    rearLeft && rearRight
      ? {
          leftX: rearLeft.px,
          rightX: rearRight.px,
          rearZ: (rearLeft.pz + rearRight.pz) * 0.5,
          tireWidth: (rearLeft.tireWidth + rearRight.tireWidth) * 0.5,
        }
      : { ...fallbackRear };

  return {
    vehicleId: vehicleDef.id,
    bodyParts,
    wheels,
    rearWheels,
    wheelRadius: cfg.wheelRadius || 0.38,
  };
}

/**
 * Load & cache a vehicle's normalized 3D template ONCE.
 * Resolves to null in headless Node environments (falling back gracefully to buildCarMesh).
 * @param {string} vehicleId
 */
export function loadVehicleTemplate(vehicleId) {
  const def = getVehicleById(vehicleId);
  if (typeof window === 'undefined' || typeof Image === 'undefined') {
    return Promise.resolve(null);
  }
  if (_templatePromises.has(def.id)) {
    return _templatePromises.get(def.id);
  }

  const p = new Promise((resolve) => {
    _gltfLoader.load(
      def.modelUrl,
      (gltf) => {
        try {
          const tpl = buildNormalizedTemplate(gltf.scene, def);
          if (tpl) _resolvedTemplates.set(def.id, tpl);
          resolve(tpl);
        } catch {
          resolve(null);
        }
      },
      undefined,
      () => resolve(null),
    );
  });
  _templatePromises.set(def.id, p);
  return p;
}

function getTintedBodyMaterial(baseMat, tintHex) {
  if (tintHex === null || tintHex === undefined) return baseMat;
  const key = `${baseMat.uuid}_${tintHex}`;
  let cached = _tintedMatCache.get(key);
  if (!cached) {
    cached = baseMat.clone();
    cached.color.setHex(tintHex);
    _tintedMatCache.set(key, cached);
  }
  return cached;
}

/**
 * Instantiate a lightweight clone of a cached template (shares geometries, materials & textures!).
 */
function instantiateTemplate(template, tintHex = null) {
  const group = new THREE.Group();
  const frontSteerPivots = [];
  const wheelSpinGroups = [];
  const bodyMeshes = [];

  for (let i = 0; i < template.bodyParts.length; i += 1) {
    const part = template.bodyParts[i];
    const mat = part.isPaintable ? getTintedBodyMaterial(part.material, tintHex) : part.material;
    const m = new THREE.Mesh(part.geometry, mat);
    m.userData.baseMaterial = part.material;
    m.userData.isPaintable = !!part.isPaintable;
    m.castShadow = false;
    m.receiveShadow = false;
    group.add(m);
    bodyMeshes.push(m);
  }

  for (let i = 0; i < template.wheels.length; i += 1) {
    const w = template.wheels[i];
    const steerPivot = new THREE.Group();
    steerPivot.position.set(w.px, w.py, w.pz);
    const spinGroup = new THREE.Group();
    for (let j = 0; j < w.meshes.length; j += 1) {
      const wm = new THREE.Mesh(w.meshes[j].geometry, w.meshes[j].material);
      wm.castShadow = false;
      wm.receiveShadow = false;
      spinGroup.add(wm);
    }
    steerPivot.add(spinGroup);
    group.add(steerPivot);
    wheelSpinGroups.push(spinGroup);
    if (w.isFront) {
      frontSteerPivots.push(steerPivot);
    }
  }

  return { group, frontSteerPivots, wheelSpinGroups, bodyMeshes };
}

/**
 * Apply a paint tint cleanly to an existing vehicle rig without reloading or duplicating textures.
 * Pass null to restore native factory paint.
 */
export function applyVehiclePaintTint(rig, tintHex = null) {
  if (!rig || rig.disposed) return;
  rig.tintHex = tintHex;
  if (!rig.bodyMeshes) return;
  for (let i = 0; i < rig.bodyMeshes.length; i += 1) {
    const m = rig.bodyMeshes[i];
    const baseMat = m.userData.baseMaterial;
    if (baseMat && m.userData.isPaintable) {
      m.material = getTintedBodyMaterial(baseMat, tintHex);
    }
  }
}

/**
 * Create a live vehicle visual rig.
 * - By default (race player & AI): shows instant low-poly placeholder that upgrades seamlessly to the cached GLB.
 * - With `options.usePlaceholder === false` (Garage showroom): never attaches a fallback car mesh; mounts the
 *   exact GLB model synchronously if already cached, or via `options.onReady(rig)` once loaded.
 *
 * @param {string} vehicleId
 * @param {THREE.MeshLambertMaterial} sharedFallbackMat
 * @param {number | null} [overrideHex=null]
 * @param {number | null} [stripeHex=null]
 * @param {number | null} [tintHex=null]
 * @param {{ usePlaceholder?: boolean, onReady?: (rig: any) => void } | null} [options=null]
 */
export function createVehicleVisual(
  vehicleId,
  sharedFallbackMat,
  overrideHex = null,
  stripeHex = null,
  tintHex = null,
  options = null,
) {
  const def = getVehicleById(vehicleId);
  const usePlaceholder = !(options && options.usePlaceholder === false);
  const fallbackOnError = !!(options && options.fallbackOnError === true);
  const onReady = options && typeof options.onReady === 'function' ? options.onReady : null;
  const root = new THREE.Group();
  root.rotation.order = 'YXZ';

  const rig = {
    vehicleId: def.id,
    root,
    placeholder: null,
    modelGroup: null,
    bodyMeshes: [],
    frontSteerPivots: [],
    wheelSpinGroups: [],
    rearWheels: def.modelConfig.rearWheels || { leftX: -0.74, rightX: 0.74, rearZ: 1.28, tireWidth: 0.22 },
    wheelRadius: def.modelConfig.wheelRadius || 0.38,
    tintHex,
    spinAngle: 0,
    isReady: false,
    disposed: false,
  };

  const attachTemplate = (template) => {
    if (rig.disposed || !template) return false;
    const inst = instantiateTemplate(template, rig.tintHex);
    if (rig.placeholder) {
      root.remove(rig.placeholder);
      if (rig.placeholder.geometry) rig.placeholder.geometry.dispose();
      rig.placeholder = null;
    }
    rig.modelGroup = inst.group;
    rig.bodyMeshes = inst.bodyMeshes;
    rig.frontSteerPivots = inst.frontSteerPivots;
    rig.wheelSpinGroups = inst.wheelSpinGroups;
    rig.rearWheels = template.rearWheels || rig.rearWheels;
    rig.wheelRadius = template.wheelRadius;
    rig.isReady = true;
    root.add(inst.group);
    return true;
  };

  // Fast path: if this vehicle's normalized GLB template is already cached, mount synchronously (zero flicker!)
  const cachedTemplate = _resolvedTemplates.get(def.id);
  if (cachedTemplate) {
    attachTemplate(cachedTemplate);
    if (onReady) onReady(rig);
    return rig;
  }

  if (usePlaceholder && sharedFallbackMat) {
    const placeholder = buildCarMesh(
      overrideHex !== null && overrideHex !== undefined ? overrideHex : def.bodyHex,
      sharedFallbackMat,
      stripeHex,
    );
    root.add(placeholder);
    rig.placeholder = placeholder;
  }

  loadVehicleTemplate(def.id).then((template) => {
    if (rig.disposed) return;
    if (attachTemplate(template)) {
      if (onReady) onReady(rig);
      return;
    }
    // Deferred error-only fallback: prevents startup placeholder flash while ensuring AI cars are never permanently invisible if a GLB fails to load
    if (fallbackOnError && !rig.placeholder && !rig.modelGroup && sharedFallbackMat) {
      const fallbackMesh = buildCarMesh(
        overrideHex !== null && overrideHex !== undefined ? overrideHex : def.bodyHex,
        sharedFallbackMat,
        stripeHex,
      );
      root.add(fallbackMesh);
      rig.placeholder = fallbackMesh;
    }
  });

  return rig;
}

/**
 * Zero-allocation per-frame wheel rotation & front-wheel visual steering update.
 * @param {ReturnType<typeof createVehicleVisual>} rig
 * @param {number} forwardSpeed
 * @param {number} steerValue - [-1..+1], positive = right turn
 * @param {number} dt
 */
export function updateVehicleWheels(rig, forwardSpeed, steerValue, dt) {
  if (!rig || rig.disposed || rig.wheelSpinGroups.length === 0) return;
  const r = Math.max(0.2, rig.wheelRadius || 0.38);
  // Forward is -Z, so rolling forward rotates wheels negatively around +X
  rig.spinAngle = (rig.spinAngle - (forwardSpeed / r) * dt) % (Math.PI * 2);
  const spin = rig.spinAngle;
  for (let i = 0; i < rig.wheelSpinGroups.length; i += 1) {
    rig.wheelSpinGroups[i].rotation.x = spin;
  }
  const steerAngle = Math.max(-0.42, Math.min(0.42, -(steerValue || 0) * 0.40));
  for (let i = 0; i < rig.frontSteerPivots.length; i += 1) {
    rig.frontSteerPivots[i].rotation.y = steerAngle;
  }
}

/**
 * Safely dispose a vehicle visual rig without disposing module-cached shared geometries/materials/textures.
 * @param {ReturnType<typeof createVehicleVisual>} rig
 */
export function disposeVehicleVisual(rig) {
  if (!rig) return;
  rig.disposed = true;
  if (rig.placeholder) {
    rig.root.remove(rig.placeholder);
    if (rig.placeholder.geometry) rig.placeholder.geometry.dispose();
    rig.placeholder = null;
  }
  if (rig.modelGroup) {
    rig.root.remove(rig.modelGroup);
    rig.modelGroup = null;
  }
  rig.frontSteerPivots.length = 0;
  rig.wheelSpinGroups.length = 0;
}

/**
 * Diagnostic helper for tests: returns count of cached model promises.
 */
export function getVehicleCacheStats() {
  return {
    cachedModels: _templatePromises.size,
    hasSharedCosmoMat: _sharedMaterials.has('cosmo_paint') || _sharedMaterials.has('cosmo_matte'),
    hasSharedGlbzipMat: _sharedMaterials.has('glbzip_paint') || _sharedMaterials.has('glbzip_matte'),
    cachedSharedMaterials: _sharedMaterials.size,
  };
}
