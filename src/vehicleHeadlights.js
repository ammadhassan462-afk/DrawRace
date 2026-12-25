import * as THREE from 'three';
import { getVehicleById } from './vehicleCatalog.js';

const DEFAULT_HEADLIGHT_LAYOUT = Object.freeze({ x: 0.64, y: 0.64, z: -2.06 });

// Warm automotive halogen/LED white-gold palette
const HEADLIGHT_LENS_COLOR = 0xfff5d4;
const HEADLIGHT_BEAM_COLOR = 0xffefc0;
const HEADLIGHT_POOL_COLOR = 0xfff2d2;

const MAX_VEHICLES_DEFAULT = 5; // 1 player + 4 AI bots
const LIGHTS_PER_VEHICLE = 2;

// Module-level shared assets (created ONCE, reused across races; ~336 KB total VRAM)
let _sharedLensTex = null;
let _sharedBeamTex = null;
let _sharedPoolTex = null;
let _sharedLensGeo = null;
let _sharedBeamGeo = null;
let _sharedPoolGeo = null;

// Pre-allocated scratch math objects — strictly zero allocations inside requestAnimationFrame
const _carPos = new THREE.Vector3();
const _carEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _carQuat = new THREE.Quaternion();
const _unitScale = new THREE.Vector3(1, 1, 1);
const _carMatrix = new THREE.Matrix4();
const _localPos = new THREE.Vector3();
const _localEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _localQuat = new THREE.Quaternion();
const _localScale = new THREE.Vector3();
const _localMatrix = new THREE.Matrix4();
const _finalMatrix = new THREE.Matrix4();
const _fwdVec = new THREE.Vector3();
const _spotPos = new THREE.Vector3();
const _spotTarget = new THREE.Vector3();
const _zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
const _tmpColor = new THREE.Color();

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Resolve audited local headlight coordinates (x, y, z) for a vehicle ID.
 * All vehicles are normalized to face -Z, centered in XZ, minY = 0.
 * @param {string | null | undefined} vehicleId
 */
export function getVehicleHeadlightLayout(vehicleId) {
  const def = getVehicleById(vehicleId);
  if (def && def.modelConfig && def.modelConfig.headlights) {
    return def.modelConfig.headlights;
  }
  return DEFAULT_HEADLIGHT_LAYOUT;
}

/**
 * 64x64 (~16 KB VRAM) soft warm yellow-white headlight source texture.
 * Individually recognizable illuminated lamp core with controlled halo (never oversized).
 */
function getSharedLensTexture() {
  if (_sharedLensTex) return _sharedLensTex;
  if (typeof document === 'undefined') return null;

  const size = 64;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  const cx = size * 0.5;
  const cy = size * 0.5;
  const grad = ctx.createRadialGradient(cx, cy, 1, cx, cy, size * 0.45);
  grad.addColorStop(0.0, 'rgba(255, 253, 240, 1.0)');
  grad.addColorStop(0.24, 'rgba(255, 242, 196, 0.90)');
  grad.addColorStop(0.52, 'rgba(255, 226, 152, 0.36)');
  grad.addColorStop(0.78, 'rgba(255, 214, 126, 0.08)');
  grad.addColorStop(1.0, 'rgba(255, 206, 114, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  _sharedLensTex = tex;
  return tex;
}

/**
 * 128x128 (~64 KB VRAM) ultra-soft warm forward atmospheric glow texture.
 * Used for subtle 3D forward headlight haze and upward projection against the night sky when airborne.
 */
function getSharedBeamTexture() {
  if (_sharedBeamTex) return _sharedBeamTex;
  if (typeof document === 'undefined') return null;

  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  const cx = size * 0.5;
  const cy = size * 0.5;
  const rad = size * 0.46;
  const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, rad);
  g.addColorStop(0.0, 'rgba(255, 244, 206, 0.48)');
  g.addColorStop(0.28, 'rgba(255, 232, 172, 0.30)');
  g.addColorStop(0.56, 'rgba(255, 220, 146, 0.12)');
  g.addColorStop(0.80, 'rgba(255, 210, 126, 0.03)');
  g.addColorStop(1.0, 'rgba(255, 202, 114, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  _sharedBeamTex = tex;
  return tex;
}

/**
 * 256x256 (~256 KB VRAM) unified twin-lobe automotive racing headlight road-beam texture.
 * - Combines left & right headlight lobes via soft screen union: 1 - (1 - L) * (1 - R),
 *   completely eliminating concentrated circular center hotspots.
 * - Opens broadly across the horizontal road width early (like Forza / GT / NFS Carbon),
 *   with two subtle brighter twin-lobe streams originating right at the front bumper.
 * - Smooth feathered outer edges reaching strict 0 alpha well inside quad bounds.
 */
function getSharedPoolTexture() {
  if (_sharedPoolTex) return _sharedPoolTex;
  if (typeof document === 'undefined') return null;

  const w = 256;
  const h = 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');

  if (ctx && typeof ctx.createImageData === 'function') {
    const img = ctx.createImageData(w, h);
    const data = img.data;
    for (let py = 0; py < h; py += 1) {
      // zNorm = 0 at front bumper (top row, uv.y = 1), zNorm = 1 at far tip (bottom row, uv.y = 0)
      const zNorm = (py + 0.5) / h;

      // Twin headlight lobe axes: start near vehicle width at bumper, fan progressively wider forward
      const axisX = 0.036 + 0.17 * Math.pow(zNorm, 0.85);
      // Progressive directional width: ~vehicle width right at bumper -> wider mid -> broad across corners
      const lobeHalfW = 0.072 + 0.545 * Math.pow(zNorm, 0.82);

      // Continuous elongated longitudinal profile: immediate onset under front overhang -> zero bumper gap -> smooth fade
      const nearOnset = smoothstep(0.0, 0.022, zNorm);
      const farFade = Math.pow(1 - smoothstep(0.12, 0.96, zNorm), 1.35);
      const longIntensity = nearOnset * farFade;

      for (let px = 0; px < w; px += 1) {
        const xNorm = ((px + 0.5) / w) * 2 - 1; // [-1 .. +1]
        const absX = Math.abs(xNorm);

        let alpha = 0;
        if (absX < 0.97) {
          const rL = Math.abs(xNorm + axisX) / lobeHalfW;
          const rR = Math.abs(xNorm - axisX) / lobeHalfW;
          const wL = rL < 1.0 ? Math.exp(-2.15 * rL * rL) * smoothstep(1.0, 0.58, rL) : 0;
          const wR = rR < 1.0 ? Math.exp(-2.15 * rR * rR) * smoothstep(1.0, 0.58, rR) : 0;

          // Soft screen union prevents additive doubling in the center while preserving twin-lobe character
          const twinField = 1 - (1 - wL * 0.86) * (1 - wR * 0.86);
          const edgeFeather = smoothstep(0.97, 0.78, absX);
          alpha = clamp(longIntensity * twinField * edgeFeather * 0.94, 0, 1);
        }

        // Clean warm automotive white-gold core tapering to gentle warm ivory edges
        const coreMix = clamp(alpha * 1.15, 0, 1);
        const idx = (py * w + px) * 4;
        data[idx] = 255;
        data[idx + 1] = Math.round(236 + 14 * coreMix);
        data[idx + 2] = Math.round(186 + 38 * coreMix);
        data[idx + 3] = Math.round(alpha * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
  } else if (ctx) {
    // Headless test fallback when createImageData is unavailable
    ctx.clearRect(0, 0, w, h);
    const g = ctx.createRadialGradient(w * 0.5, h * 0.35, 2, w * 0.5, h * 0.5, w * 0.45);
    g.addColorStop(0, 'rgba(255, 248, 224, 0.85)');
    g.addColorStop(1, 'rgba(255, 228, 170, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  _sharedPoolTex = tex;
  return tex;
}

/**
 * Unit forward-facing headlight lens quad (faces -Z).
 */
function getSharedLensGeometry() {
  if (_sharedLensGeo) return _sharedLensGeo;
  const geo = new THREE.PlaneGeometry(0.38, 0.22);
  geo.rotateY(Math.PI);
  _sharedLensGeo = geo;
  return geo;
}

/**
 * Shared unit horizontal plane (lying on XZ, centered at origin) for soft airborne/sky glow.
 */
function getSharedBeamGeometry() {
  if (_sharedBeamGeo) return _sharedBeamGeo;
  const geo = new THREE.PlaneGeometry(1, 1);
  geo.rotateX(-Math.PI * 0.5);
  _sharedBeamGeo = geo;
  return geo;
}

/**
 * Shared unit forward-anchored directional road-beam plane (lying on XZ, z = 0 at front bumper
 * extending forward to z = -1, width = 1 centered on X, +Y upward normal, 2 triangles).
 */
function getSharedPoolGeometry() {
  if (_sharedPoolGeo) return _sharedPoolGeo;
  const geo = new THREE.BufferGeometry();
  const positions = new Float32Array([
    -0.5, 0,  0.0,
     0.5, 0,  0.0,
    -0.5, 0, -1.0,
     0.5, 0, -1.0,
  ]);
  const uvs = new Float32Array([
    0.0, 1.0,
    1.0, 1.0,
    0.0, 0.0,
    1.0, 0.0,
  ]);
  const indices = new Uint16Array([0, 1, 2, 1, 3, 2]);
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  _sharedPoolGeo = geo;
  return geo;
}

/**
 * Lightweight, shared InstancedMesh night headlight & wide twin-lobe road-illumination system
 * covering the player car and all AI bots in at most 3 draw calls total at Night
 * and 0 draw calls during Day.
 *
 * - Two warm yellow-white illuminated headlight sources per vehicle (10 instances).
 * - One unified, wide, horizontally spread twin-lobe automotive road beam per vehicle (5 instances),
 *   eliminating circular center hotspots and halving road-projection overdraw.
 * - Dominant player road illumination with noticeably more subtle, restrained AI headlights.
 * - Full 3D pitch/yaw/roll orientation on flat road, ramp climbing, airborne launch,
 *   night-sky upward projection, and smooth descent/landing reconnection.
 * - Zero real-time lights, zero shadow maps, zero post-processing, zero per-frame allocations.
 */
export class VehicleHeadlightSystem {
  /**
   * @param {THREE.Scene} scene
   * @param {number} [maxVehicles=5]
   * @param {{ prewarmSpotLight?: boolean }} [options]
   */
  constructor(scene, maxVehicles = MAX_VEHICLES_DEFAULT, options = null) {
    this.scene = scene;
    this.maxVehicles = Math.max(1, maxVehicles | 0);
    this.instanceCount = this.maxVehicles * LIGHTS_PER_VEHICLE;
    this.poolInstanceCount = this.maxVehicles; // 1 unified twin-lobe road beam per car
    this.intensity = 0;
    this._disposed = false;
    this._prewarmSpotLight = !!(options && options.prewarmSpotLight);

    const lensGeo = getSharedLensGeometry();
    const beamGeo = getSharedBeamGeometry();
    const poolGeo = getSharedPoolGeometry();

    this._lensMat = new THREE.MeshBasicMaterial({
      color: HEADLIGHT_LENS_COLOR,
      map: getSharedLensTexture(),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: true,
    });

    this._beamMat = new THREE.MeshBasicMaterial({
      color: HEADLIGHT_BEAM_COLOR,
      map: getSharedBeamTexture(),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: true,
    });

    this._poolMat = new THREE.MeshBasicMaterial({
      color: HEADLIGHT_POOL_COLOR,
      map: getSharedPoolTexture(),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    this._lensMesh = new THREE.InstancedMesh(lensGeo, this._lensMat, this.instanceCount);
    this._beamMesh = new THREE.InstancedMesh(beamGeo, this._beamMat, this.instanceCount);
    this._poolMesh = new THREE.InstancedMesh(poolGeo, this._poolMat, this.poolInstanceCount);

    const meshes = [this._lensMesh, this._beamMesh, this._poolMesh];
    const counts = [this.instanceCount, this.instanceCount, this.poolInstanceCount];
    for (let m = 0; m < meshes.length; m += 1) {
      const im = meshes[m];
      const cnt = counts[m];
      im.castShadow = false;
      im.receiveShadow = false;
      im.frustumCulled = false;
      im.visible = false;
      for (let i = 0; i < cnt; i += 1) {
        im.setMatrixAt(i, _zeroMatrix);
        im.setColorAt(i, _tmpColor.setRGB(1, 1, 1));
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      if (this.scene) this.scene.add(im);
    }

    // Single player-only real-time SpotLight (castShadow = false) to illuminate 3D barriers, cones & scenery.
    // Broad 61-deg half-angle with smooth 0.62 penumbra reaches roadside barriers/cones naturally; 0 real-time lights for AI.
    this._spotLight = new THREE.SpotLight(0xfff3d4, 0, 88, Math.PI * 0.34, 0.62, 0.82);
    this._spotLight.castShadow = false;
    this._spotLight.visible = this._prewarmSpotLight;
    this._spotLightTarget = new THREE.Object3D();
    this._spotLight.target = this._spotLightTarget;
    if (this.scene) {
      this.scene.add(this._spotLight);
      this.scene.add(this._spotLightTarget);
    }

    // Per-vehicle smoothed road-beam visibility to guarantee zero snapping on ramp launch & landing
    this._slotPoolAlpha = new Float32Array(this.maxVehicles);
    this._slotPoolAlpha.fill(1);
    this._active = false;
  }

  /**
   * Set global environment-driven headlight intensity [0..1].
   * At <= 0.004 (Day / bright Sunset), all 3 InstancedMeshes are hidden (0 draw calls).
   * @param {number} intensity
   */
  setIntensity(intensity) {
    if (this._disposed) return;
    const clamped = Number.isFinite(intensity) ? clamp(intensity, 0, 1) : 0;
    const active = clamped > 0.004;
    this.intensity = active ? clamped : 0;
    this._active = active;

    this._lensMesh.visible = active;
    this._beamMesh.visible = active;
    this._poolMesh.visible = active;

    if (active) {
      this._lensMat.opacity = 0.90 * this.intensity;
      this._beamMat.opacity = 0.22 * this.intensity;
      this._poolMat.opacity = 0.52 * this.intensity;
      if (this._spotLight) {
        this._spotLight.visible = true;
        this._spotLight.intensity = 18.0 * this.intensity;
      }
    } else {
      this._lensMat.opacity = 0;
      this._beamMat.opacity = 0;
      this._poolMat.opacity = 0;
      if (this._spotLight) {
        this._spotLight.intensity = 0;
        this._spotLight.visible = this._prewarmSpotLight;
      }
    }
  }

  /**
   * Zero-allocation per-frame transform update for player car (slot 0) and AI bots (slots 1..N).
   * Skips all matrix work when headlights are disabled during Day.
   *
   * @param {{
   *   mesh: THREE.Object3D | null,
   *   vehicleId: string,
   *   isHoodView?: boolean,
   *   onRamp?: boolean,
   *   isAirborne?: boolean,
   * }} playerInfo
   * @param {Array<{
   *   mesh: THREE.Object3D | null,
   *   vehicleId: string,
   *   onRamp?: boolean,
   *   isAirborne?: boolean,
   * }>} bots
   */
  update(playerInfo, bots) {
    if (this._disposed || !this._active) return;

    // Slot 0: Player vehicle (dominant wide horizontal road beam & clear visibility)
    const pMesh = playerInfo && playerInfo.mesh;
    if (pMesh && (pMesh.visible || playerInfo.isHoodView)) {
      this._writeVehicleSlot(
        0,
        pMesh.position.x,
        pMesh.position.y,
        pMesh.position.z,
        pMesh.rotation.x,
        pMesh.rotation.y,
        pMesh.rotation.z,
        playerInfo.vehicleId,
        true,
        !playerInfo.isHoodView && pMesh.visible,
        !!playerInfo.isHoodView,
        !!playerInfo.onRamp,
        !!playerInfo.isAirborne,
      );
    } else {
      this._hideVehicleSlot(0);
    }

    // Slots 1..maxVehicles-1: AI vehicles (visibly restrained so player headlights stay dominant)
    const botCount = bots ? bots.length : 0;
    for (let slot = 1; slot < this.maxVehicles; slot += 1) {
      const bot = slot - 1 < botCount ? bots[slot - 1] : null;
      if (bot && bot.mesh && bot.mesh.visible) {
        this._writeVehicleSlot(
          slot,
          bot.mesh.position.x,
          bot.mesh.position.y,
          bot.mesh.position.z,
          bot.mesh.rotation.x,
          bot.mesh.rotation.y,
          bot.mesh.rotation.z,
          bot.vehicleId,
          false,
          true,
          false,
          !!bot.onRamp,
          !!bot.isAirborne,
        );
      } else {
        this._hideVehicleSlot(slot);
      }
    }

    this._lensMesh.instanceMatrix.needsUpdate = true;
    this._beamMesh.instanceMatrix.needsUpdate = true;
    this._poolMesh.instanceMatrix.needsUpdate = true;
    if (this._lensMesh.instanceColor) this._lensMesh.instanceColor.needsUpdate = true;
    if (this._beamMesh.instanceColor) this._beamMesh.instanceColor.needsUpdate = true;
    if (this._poolMesh.instanceColor) this._poolMesh.instanceColor.needsUpdate = true;
  }

  _hideVehicleSlot(slot) {
    const base = slot * LIGHTS_PER_VEHICLE;
    for (let s = 0; s < LIGHTS_PER_VEHICLE; s += 1) {
      const idx = base + s;
      this._lensMesh.setMatrixAt(idx, _zeroMatrix);
      this._beamMesh.setMatrixAt(idx, _zeroMatrix);
    }
    this._poolMesh.setMatrixAt(slot, _zeroMatrix);
    if (slot === 0 && this._spotLight) {
      this._spotLight.intensity = 0;
    }
  }

  _writeVehicleSlot(slot, x, y, z, pitch, yaw, roll, vehicleId, isPlayer, showLens, isHoodView, onRamp, isAirborne) {
    const layout = getVehicleHeadlightLayout(vehicleId);
    const base = slot * LIGHTS_PER_VEHICLE;

    // Compose full 3D car world matrix (YXZ order matching vehicleLoader & raceScene)
    _carPos.set(x, y, z);
    _carEuler.set(pitch, yaw, roll, 'YXZ');
    _carQuat.setFromEuler(_carEuler);
    _carMatrix.compose(_carPos, _carQuat, _unitScale);

    // True 3D car forward vector for ramp/airborne projection checks
    _fwdVec.set(0, 0, -1).applyQuaternion(_carQuat);

    // XZ horizontal basis vectors for flat-road surface projection
    const sinY = Math.sin(yaw);
    const cosY = Math.cos(yaw);
    const fx = -sinY;
    const fz = -cosY;

    // Proportional sizing from each vehicle's audited headlight width
    const widthScale = clamp(layout.x / 0.64, 0.84, 1.18);

    // Restored directional twin-lobe road beam footprint:
    // - Player: ~27u wide x 42u long (crisp directional throw, zero diffused oval skirt)
    // - AI: noticeably more subtle (~11.0u wide x 16.0u long at 0.18x intensity) so player dominates
    const lensBright = isPlayer ? 1.0 : 0.44;
    const roadBeamWidth = (isPlayer ? 27.0 : 11.0) * (0.94 + 0.06 * widthScale);
    const roadBeamLengthBase = isPlayer ? (onRamp ? 24.0 : 42.0) : (onRamp ? 12.0 : 16.0);
    // Tuck road-beam anchor cleanly under the front overhang so onset is already lit at the front bumper lip (zero dark gap)
    const bumperForward = Math.max(0.95, -layout.z - 0.95);

    // Update single player-only SpotLight centrally between the two headlights, following full 3D vehicle orientation
    if (isPlayer && this._spotLight && this._spotLightTarget) {
      _spotPos.set(0, layout.y + 0.22, layout.z - 0.12).applyMatrix4(_carMatrix);
      _spotTarget.set(0, layout.y - 0.15, layout.z - 30.0).applyMatrix4(_carMatrix);
      this._spotLight.position.copy(_spotPos);
      this._spotLightTarget.position.copy(_spotTarget);
      this._spotLight.updateMatrixWorld();
      this._spotLightTarget.updateMatrixWorld();
      this._spotLight.intensity = 18.0 * this.intensity;
    }

    // Airborne / Ramp / Flat ground projection logic:
    const heightAboveRoad = Math.max(0, y);
    const airborne = isAirborne || (!onRamp && heightAboveRoad > 0.35);
    const beamSlopeY = _fwdVec.y - 0.10 * Math.cos(pitch);

    let useCarSpaceBeam = onRamp;
    let targetRoadVis = 1.0;
    let lengthScale = 1.0;
    let startForward = bumperForward;

    if (airborne) {
      if (beamSlopeY >= -0.04) {
        // Pointing upward or level in mid-air: fade out road beam smoothly along car space (no detached ground patch)
        useCarSpaceBeam = true;
        targetRoadVis = 0.0;
      } else {
        // Descending & pitching downward toward asphalt: reconnect smoothly where beam meets road
        const hitDist = (heightAboveRoad + layout.y - 0.06) / -beamSlopeY;
        const proxFade = smoothstep(3.8, 0.35, heightAboveRoad);
        const distFade = smoothstep(28.0, 10.0, hitDist);
        targetRoadVis = proxFade * distFade;
        startForward = clamp(hitDist * 0.30, bumperForward, 9.0);
        lengthScale = clamp(hitDist / 14.0, 0.65, 1.15);
        useCarSpaceBeam = false;
      }
    } else if (!onRamp) {
      // Flat road: keep beam length & bumper anchor strictly locked to the car (no accel/boost drift ahead of bumper)
      lengthScale = 1.0;
    }

    // Smooth per-slot road-beam visibility transition (zero snap on ramp lip launch or touchdown)
    const prevRoadAlpha = this._slotPoolAlpha[slot];
    const nextRoadAlpha = prevRoadAlpha + (targetRoadVis - prevRoadAlpha) * 0.24;
    this._slotPoolAlpha[slot] = nextRoadAlpha < 0.004 ? 0 : nextRoadAlpha;
    const roadBright = (isPlayer ? (isHoodView ? 0.88 : 1.0) : 0.18) * this._slotPoolAlpha[slot];
    const roadBeamLength = roadBeamLengthBase * lengthScale;

    // Soft 3D forward atmospheric glow: very restrained on flat road, gently clearer against night sky when airborne
    const skyGlowFactor = airborne ? 0.64 + 0.36 * smoothstep(-0.02, 0.24, pitch) : onRamp ? 0.38 : 0.18;
    const skyGlowBright = (isPlayer ? 1.0 : 0.20) * skyGlowFactor;
    const skyGlowWidth = (isPlayer ? 3.8 : 2.1) * widthScale;
    const skyGlowLength = isPlayer ? (airborne ? 11.5 : 7.0) : (airborne ? 6.5 : 4.2);

    for (let s = 0; s < LIGHTS_PER_VEHICLE; s += 1) {
      const side = s === 0 ? -1 : 1;
      const idx = base + s;
      const lx = side * layout.x;
      const ly = layout.y;
      const lz = layout.z;

      // 1. Warm-yellow illuminated headlight source (attached to front-left/right lamp housing)
      if (showLens) {
        _localPos.set(lx, ly, lz - 0.03);
        _localEuler.set(0, 0, 0, 'YXZ');
        _localQuat.setFromEuler(_localEuler);
        _localScale.set(widthScale, widthScale, 1);
        _localMatrix.compose(_localPos, _localQuat, _localScale);
        _finalMatrix.multiplyMatrices(_carMatrix, _localMatrix);
        this._lensMesh.setMatrixAt(idx, _finalMatrix);
      } else {
        this._lensMesh.setMatrixAt(idx, _zeroMatrix);
      }
      this._lensMesh.setColorAt(idx, _tmpColor.setRGB(lensBright, lensBright * 0.96, lensBright * 0.85));

      // 2. Soft 3D forward atmospheric glow (strictly attached to _carMatrix; tilts upward against night sky on jumps)
      _localPos.set(lx * 1.12, ly - 0.02, lz - skyGlowLength * 0.46);
      _localEuler.set(0, -side * 0.045, 0, 'YXZ');
      _localQuat.setFromEuler(_localEuler);
      _localScale.set(skyGlowWidth, 1, skyGlowLength);
      _localMatrix.compose(_localPos, _localQuat, _localScale);
      _finalMatrix.multiplyMatrices(_carMatrix, _localMatrix);
      this._beamMesh.setMatrixAt(idx, _finalMatrix);
      this._beamMesh.setColorAt(idx, _tmpColor.setRGB(skyGlowBright, skyGlowBright * 0.95, skyGlowBright * 0.82));
    }

    // 3. Unified wide twin-lobe automotive road beam (1 instance per vehicle, zero center hotspot)
    if (roadBright <= 0.004) {
      this._poolMesh.setMatrixAt(slot, _zeroMatrix);
    } else if (useCarSpaceBeam) {
      // Climbing ramp (or smoothly fading right off lip): follows car's 3D pitch & roll up the ramp
      _localPos.set(0, 0.08, layout.z + 0.95);
      _localEuler.set(0, 0, 0, 'YXZ');
      _localQuat.setFromEuler(_localEuler);
      _localScale.set(roadBeamWidth, 1, roadBeamLength);
      _localMatrix.compose(_localPos, _localQuat, _localScale);
      _finalMatrix.multiplyMatrices(_carMatrix, _localMatrix);
      this._poolMesh.setMatrixAt(slot, _finalMatrix);
    } else {
      // Flat road or descending landing reconnection: anchored at front bumper, flush on asphalt (y = 0.06)
      const px = x + fx * startForward;
      const pz = z + fz * startForward;
      _localPos.set(px, 0.06, pz);
      _localEuler.set(0, yaw, 0, 'YXZ');
      _localQuat.setFromEuler(_localEuler);
      _localScale.set(roadBeamWidth, 1, roadBeamLength);
      _finalMatrix.compose(_localPos, _localQuat, _localScale);
      this._poolMesh.setMatrixAt(slot, _finalMatrix);
    }
    this._poolMesh.setColorAt(slot, _tmpColor.setRGB(roadBright, roadBright * 0.96, roadBright * 0.84));
  }

  /**
   * Return live draw-call & resource diagnostics for validation/tests.
   */
  getStats() {
    const activeDrawCalls = this._active && !this._disposed ? 3 : 0;
    const activeRealLights = this._spotLight && !this._disposed && this._spotLight.visible && this._spotLight.intensity > 0 ? 1 : 0;
    return {
      active: this._active && !this._disposed,
      intensity: this.intensity,
      drawCalls: activeDrawCalls,
      instancedMeshes: this._disposed ? 0 : 3,
      materials: this._disposed ? 0 : 3,
      instancesPerMesh: this.instanceCount,
      poolInstances: this.poolInstanceCount,
      realTimeLights: activeRealLights,
      spotLightShadows: this._spotLight ? this._spotLight.castShadow : false,
    };
  }

  /**
   * Cleanly remove all 3 InstancedMeshes from the scene and dispose per-instance materials/buffers.
   * Preserves module-level cached geometries & CanvasTextures across races.
   */
  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._active = false;
    this.intensity = 0;

    if (this._lensMesh) {
      if (this.scene) this.scene.remove(this._lensMesh);
      this._lensMesh.dispose();
      this._lensMesh = null;
    }
    if (this._beamMesh) {
      if (this.scene) this.scene.remove(this._beamMesh);
      this._beamMesh.dispose();
      this._beamMesh = null;
    }
    if (this._poolMesh) {
      if (this.scene) this.scene.remove(this._poolMesh);
      this._poolMesh.dispose();
      this._poolMesh = null;
    }

    if (this._lensMat) {
      this._lensMat.dispose();
      this._lensMat = null;
    }
    if (this._beamMat) {
      this._beamMat.dispose();
      this._beamMat = null;
    }
    if (this._poolMat) {
      this._poolMat.dispose();
      this._poolMat = null;
    }
    if (this._spotLight) {
      if (this.scene) this.scene.remove(this._spotLight);
      this._spotLight.dispose();
      this._spotLight = null;
    }
    if (this._spotLightTarget) {
      if (this.scene) this.scene.remove(this._spotLightTarget);
      this._spotLightTarget = null;
    }
    this._slotPoolAlpha = null;
    this.scene = null;
  }
}

/**
 * Diagnostic helper reporting shared module-cached asset counts.
 */
export function getHeadlightSharedAssetStats() {
  return {
    cachedGeometries: (_sharedLensGeo ? 1 : 0) + (_sharedBeamGeo ? 1 : 0) + (_sharedPoolGeo ? 1 : 0),
    cachedTextures: (_sharedLensTex ? 1 : 0) + (_sharedBeamTex ? 1 : 0) + (_sharedPoolTex ? 1 : 0),
  };
}
