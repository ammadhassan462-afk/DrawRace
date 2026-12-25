import * as THREE from 'three';
import { CONFIG } from './config.js';

const CAMERA_STORAGE_KEY = 'trackracer:camera';

// Pre-allocated scratch vectors — zero allocations inside update() / updateOrbit()
const _playerPos = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _desiredPos = new THREE.Vector3();
const _desiredLook = new THREE.Vector3();

// Dev-only: safely detect development mode without throwing in plain Node test runs.
const _isDev = typeof import.meta.env !== 'undefined' && Boolean(import.meta.env.DEV);

// Dev-only vehicle screen-space measurement scratch (allocated once, never per-frame in production).
const _devBox = new THREE.Box3();
const _devCorner = new THREE.Vector3();
const _devProj = new THREE.Vector4();

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// Safe viewport dimension reads. Node / headless test environments have no
// `window`; fall back to 0 so mobile framing is never applied there and the
// pure helper below stays fully deterministic for unit tests.
function _viewportWidth() {
  return typeof window !== 'undefined' ? window.innerWidth : 0;
}
function _viewportHeight() {
  return typeof window !== 'undefined' ? window.innerHeight : 0;
}

/**
 * Determine whether the given viewport is a small mobile landscape.
 * Landscape orientation, height at/below the mobile threshold, and a mobile-like
 * aspect ratio are all required so ultrawide desktop monitors and desktop windows
 * resized to short/wide proportions are not accidentally treated as mobile.
 * Pure, zero-allocation, deterministic for unit tests.
 * @param {number} width
 * @param {number} height
 * @returns {boolean}
 */
export function isMobileLandscapeViewport(width, height) {
  return width > height && height <= CONFIG.camera.chaseMobileMaxHeight && width / height > 1.5;
}

/**
 * Return the chase offset Z to use for the given viewport dimensions.
 * Mobile landscape viewports use a closer chase distance so the player car
 * occupies more of the narrow screen. Desktop and non-chase modes return
 * `offsetZ` unchanged.
 * Pure, zero-allocation, deterministic for unit tests.
 * @param {'chase' | 'hood'} activeMode
 * @param {number} offsetZ
 * @param {number} width
 * @param {number} height
 * @returns {number}
 */
export function chaseOffsetZForViewport(activeMode, offsetZ, width, height) {
  if (activeMode !== 'chase') return offsetZ;
  if (isMobileLandscapeViewport(width, height)) {
    return CONFIG.camera.chaseMobileOffsetZ;
  }
  return offsetZ;
}

/**
 * Return the target vertical FOV for the given speed/boost state on a given
 * viewport class. Desktop keeps the existing 59->73 degree speed curve plus an
 * 8 degree boost-pad bonus. Mobile uses a more conservative curve so the player
 * car does not shrink excessively during acceleration and boost, while still
 * retaining a sense of speed.
 * Pure, zero-allocation, deterministic for unit tests.
 * @param {number} speedRatio - Normalised speed [0..1]
 * @param {boolean} isBoost - Whether a boost pad is active
 * @param {boolean} isMobile - Whether the viewport is a small mobile landscape
 * @returns {number} Target vertical FOV in degrees
 */
export function chaseFovForViewport(speedRatio, isBoost, isMobile) {
  const baseFov = CONFIG.camera.baseFov;
  let fovRange = CONFIG.camera.maxFovBoost;      // desktop: 59 -> 73
  let boostFov = isBoost ? CONFIG.camera.boostFovBonus : 0;    // desktop: 8 when boost active, 0 otherwise
  if (isMobile) {
    fovRange = CONFIG.camera.chaseMobileFovMax - baseFov;   // mobile: 59 -> 66
    boostFov = isBoost ? CONFIG.camera.chaseMobileBoostFovBonus : 0;      // mobile: 4 when boost active, 0 otherwise
  }
  return baseFov + speedRatio * fovRange + boostFov;
}

/**
 * Create a mutable, zero-allocation Stage 7.5 dynamic camera offset state.
 */
export function createCameraDynamicState() {
  return {
    offsetX: 0,         // Smoothed lateral dynamic offset (car-local +X right)
    offsetZ: 0,         // Smoothed longitudinal dynamic offset (car-local +Z behind car)
    extraRoll: 0,       // Smoothed subtle cornering/drift lean addition (radians)
    reverseHoldTime: 0, // Sustained reverse duration (s) before engaging reverse orbit
    reverseActive: false, // Latched reverse-camera state with hysteresis
    reverseAngle: 0,    // Smooth chase orbit angle [0 (rear) .. PI (front-facing reverse)]
    reverseAngleVel: 0, // Angular velocity for critically-damped elastic orbit (rad/s)
  };
}

/**
 * Reset all Stage 7.5 / 7.6 dynamic camera & reverse orbit offsets cleanly to 0.
 * @param {ReturnType<typeof createCameraDynamicState>} dyn
 */
export function resetCameraDynamicState(dyn) {
  dyn.offsetX = 0;
  dyn.offsetZ = 0;
  dyn.extraRoll = 0;
  dyn.reverseHoldTime = 0;
  dyn.reverseActive = false;
  dyn.reverseAngle = 0;
  dyn.reverseAngleVel = 0;
}

/**
 * Stage 7.5: Compute bounded, frame-rate-independent dynamic camera offsets from actual vehicle motion:
 * - Acceleration pullback & braking push-in (from smoothed `player.weightLong`, zero accel/brake fight)
 * - Progressive high-speed chase distance (chase mode only, never touches FOV)
 * - Cornering lateral shift & genuine drift slip feel (from actual `weightLat` + `lateralSpeed` * `slideFactor`)
 * - Subtle bounded cornering/drift lean
 * Pure math, zero allocations.
 *
 * @param {ReturnType<typeof createCameraDynamicState>} dyn
 * @param {object} player
 * @param {'chase' | 'hood'} activeMode
 * @param {number} dt
 */
export function stepCameraDynamicMotion(dyn, player, activeMode, dt) {
  if (dt <= 0) return dyn;
  const d = CONFIG.camera.dynamic;
  const isHood = activeMode === 'hood';
  const modeScale = isHood ? d.hoodScale : 1.0;

  // 1. Longitudinal response: accel pullback (+Z) vs. brake push-in (-Z) from real weightLong
  const wLong = player.weightLong || 0;
  const accelPart = wLong < 0 ? -wLong * d.accelPullback : 0;
  const brakePart = wLong > 0 ? -wLong * d.brakePushIn : 0;

  // Progressive high-speed chase distance (chase only, smooth speed^1.5 curve, no threshold jump)
  const absSpeed = Math.abs(player.speed || 0);
  const speedNorm = clamp(absSpeed / Math.max(1, CONFIG.maxSpeed), 0, 1.2);
  const speedPull = isHood ? 0 : Math.pow(Math.min(1, speedNorm), 1.5) * d.highSpeedPullback;

  const rawZ = (accelPart + brakePart) * modeScale + speedPull;
  const maxFwd = d.maxLongForward * modeScale;
  const maxBack = isHood ? d.maxLongBack * modeScale : d.maxLongBack;
  const targetZ = clamp(rawZ, -maxFwd, maxBack);

  // 2. Lateral response: actual cornering force (weightLat) + genuine drift slip (lateralSpeed * slideFactor)
  //    Turning right gives weightLat > 0 (outward left -> shift camera slightly left = -X)
  //    Drifting right gives lateralSpeed < 0 (sliding outward left -> shift camera slightly left = -X)
  const wLat = player.weightLat || 0;
  const slide = player.slideFactor || 0;
  const slipNorm = clamp((player.lateralSpeed || 0) / 14.0, -1, 1);
  const cornerX = -wLat * d.lateralShift;
  const driftX = slide > 0.04 ? slipNorm * slide * d.driftShift : 0;
  const maxLat = d.maxLateral * modeScale;
  const targetX = clamp((cornerX + driftX) * modeScale, -maxLat, maxLat);

  // 3. Subtle cornering/drift lean (strictly bounded, zero oscillation)
  const rawLean = (-wLat * 0.65 + slipNorm * slide * 0.35) * d.cornerLean;
  const targetRoll = clamp(rawLean, -d.cornerLean, d.cornerLean);

  // Smooth frame-rate-independent interpolation (always settles cleanly to 0 at rest)
  const alpha = 1 - Math.exp(-d.responseLerp * dt);
  dyn.offsetZ += (targetZ - dyn.offsetZ) * alpha;
  dyn.offsetX += (targetX - dyn.offsetX) * alpha;
  dyn.extraRoll += (targetRoll - dyn.extraRoll) * alpha;

  if (Math.abs(targetZ) < 1e-4 && Math.abs(dyn.offsetZ) < 1e-4) dyn.offsetZ = 0;
  if (Math.abs(targetX) < 1e-4 && Math.abs(dyn.offsetX) < 1e-4) dyn.offsetX = 0;
  if (Math.abs(targetRoll) < 1e-5 && Math.abs(dyn.extraRoll) < 1e-5) dyn.extraRoll = 0;

  // 4. Stage 7.6 / 7.6.1: Critically-damped reverse-camera orbit with hysteresis (chase only; hood untouched)
  if (isHood) {
    dyn.reverseHoldTime = 0;
    dyn.reverseActive = false;
    dyn.reverseAngle = 0;
    dyn.reverseAngleVel = 0;
  } else {
    const chaseCfg = CONFIG.camera.chase;
    const spd = player.speed || 0;
    const isEstablishedReverse = Boolean(player.isReversing) && spd <= -chaseCfg.reverseEnterSpeed;

    if (isEstablishedReverse) {
      dyn.reverseHoldTime += dt;
      if (dyn.reverseHoldTime >= chaseCfg.reverseEnterDelay) {
        dyn.reverseActive = true;
      }
    } else {
      if (spd > -chaseCfg.reverseEnterSpeed * 0.65) {
        dyn.reverseHoldTime = 0;
      }
      if (spd >= chaseCfg.reverseExitSpeed) {
        dyn.reverseActive = false;
      }
    }

    const targetAngle = dyn.reverseActive ? Math.PI : 0;
    const omega = dyn.reverseActive
      ? chaseCfg.reverseOrbitEnterRate
      : chaseCfg.reverseOrbitExitRate;
    const diff = dyn.reverseAngle - targetAngle;
    const tmp = dyn.reverseAngleVel + omega * diff;
    const expTerm = Math.exp(-omega * dt);
    dyn.reverseAngle = clamp(targetAngle + (diff + tmp * dt) * expTerm, 0, Math.PI);
    dyn.reverseAngleVel = (dyn.reverseAngleVel - tmp * omega * dt) * expTerm;

    if (!dyn.reverseActive && dyn.reverseAngle < 1e-3 && Math.abs(dyn.reverseAngleVel) < 1e-3) {
      dyn.reverseAngle = 0;
      dyn.reverseAngleVel = 0;
    } else if (dyn.reverseActive && Math.PI - dyn.reverseAngle < 1e-3 && Math.abs(dyn.reverseAngleVel) < 1e-3) {
      dyn.reverseAngle = Math.PI;
      dyn.reverseAngleVel = 0;
    }
  }

  return dyn;
}

function readCameraPreference() {
  try {
    const saved = window.localStorage.getItem(CAMERA_STORAGE_KEY);
    if (saved === 'hood' || saved === 'chase') return saved;
  } catch {
    // Ignore storage errors (private browsing / restricted WebView)
  }
  return 'chase';
}

function writeCameraPreference(mode) {
  try {
    window.localStorage.setItem(CAMERA_STORAGE_KEY, mode);
  } catch {
    // Ignore storage errors
  }
}

export class CameraRig {
  /**
   * @param {THREE.PerspectiveCamera} camera
   * @param {{ onModeChange?: (mode: 'chase' | 'hood') => void }} [options]
   */
  constructor(camera, options = {}) {
    this.camera = camera;
    this.onModeChange = options.onModeChange || null;
    this.mode = readCameraPreference();

    this._currentPos = new THREE.Vector3();
    this._currentLook = new THREE.Vector3();
    this._currentRoll = 0;
    this._currentFov = CONFIG.camera.baseFov;
    this._rumbleClock = 0;
    this._shakeTimer = 0;
    this._shakeDuration = 0.001;
    this._shakeAmp = 0;
    this._shakeDirX = 0;
    this._shakeDirZ = 0;
    this._orbitAngle = 0;
    this._initialized = false;
    this._dyn = createCameraDynamicState();
    this._vehicleRig = null;
    this._devMeasureAccum = 0;
    this._devVehicleScreenSpace = null;
  }

  getMode() {
    return this.mode;
  }

  setMode(mode, carMesh) {
    const next = mode === 'hood' ? 'hood' : 'chase';
    this.mode = next;
    writeCameraPreference(next);
    if (carMesh) {
      carMesh.visible = next === 'chase';
    }
    this._initialized = false;
    resetCameraDynamicState(this._dyn);
    if (this.onModeChange) {
      this.onModeChange(next);
    }
  }

  toggleMode(carMesh) {
    this.setMode(this.mode === 'chase' ? 'hood' : 'chase', carMesh);
  }

  applyCarVisibility(carMesh) {
    if (carMesh) {
      carMesh.visible = this.mode === 'chase';
    }
  }

  reset() {
    this._initialized = false;
    this._currentRoll = 0;
    this._shakeTimer = 0;
    this._shakeDirX = 0;
    this._shakeDirZ = 0;
    this._orbitAngle = 0;
    resetCameraDynamicState(this._dyn);
  }

  /**
   * Bind the player vehicle rig so camera can project its bounding box for
   * development-only screen-space measurement (throttled to ~1 Hz).
   */
  setVehicleRig(rig) {
    this._vehicleRig = rig;
  }

  /**
   * Lightweight development-only measurement of the player vehicle's on-screen
   * bounding box. Eight corners of the vehicle's local bounding box are projected
   * through the inverse view and projection matrices, then throttled to ~1 Hz.
   * Returns an object with width/height percentages and centre coordinates in NDC,
   * or null if the vehicle rig is not bound.
   */
  _measureVehicleScreenSpace() {
    const rig = this._vehicleRig;
    if (!rig || !rig.modelGroup) return null;
    // Canvas rect: CameraRig is constructed with the camera only, so fall back to
    // querying the live canvas in development.
    const canvas = this.canvas || (typeof document !== 'undefined' ? document.querySelector('canvas') : null);
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const vw = rect.width || 1;
    const vh = rect.height || 1;
    // Keep camera matrix world inverse up to date for accurate projection.
    this.camera.updateMatrixWorld();
    _devBox.setFromObject(rig.modelGroup);
    const min = _devBox.min;
    const max = _devBox.max;
    // 8 corners via sign combos — no per-corner allocation.
    const corners = [
      min.x, min.y, min.z,
      max.x, min.y, min.z,
      min.x, max.y, min.z,
      max.x, max.y, min.z,
      min.x, min.y, max.z,
      max.x, min.y, max.z,
      min.x, max.y, max.z,
      max.x, max.y, max.z,
    ];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    let anyVisible = false;
    for (let i = 0; i < 8; i += 1) {
      _devCorner.set(corners[i * 3], corners[i * 3 + 1], corners[i * 3 + 2]);
      _devCorner.applyMatrix4(this.camera.matrixWorldInverse);
      _devProj.set(_devCorner.x, _devCorner.y, _devCorner.z, 1).applyMatrix4(this.camera.projectionMatrix);
      const pw = _devProj.w;
      let ndcX, ndcY;
      if (Math.abs(pw) > 1e-6) {
        ndcX = _devProj.x / pw;
        ndcY = _devProj.y / pw;
      } else {
        ndcX = _devProj.x > 0 ? 1 : -1;
        ndcY = _devProj.y > 0 ? 1 : -1;
      }
      if (ndcX < -1) ndcX = -1;
      if (ndcX > 1) ndcX = 1;
      if (ndcY < -1) ndcY = -1;
      if (ndcY > 1) ndcY = 1;
      anyVisible = true;
      if (ndcX < minX) minX = ndcX;
      if (ndcX > maxX) maxX = ndcX;
      if (ndcY < minY) minY = ndcY;
      if (ndcY > maxY) maxY = ndcY;
    }
    if (!anyVisible) return null;
    return {
      widthPct: ((maxX - minX) / 2) * 100,
      heightPct: ((maxY - minY) / 2) * 100,
      centerX: ((minX + maxX) / 2 + 1) / 2 * 100,
      centerY: ((1 - (minY + maxY) / 2) / 2) * 100,
      viewportW: vw,
      viewportH: vh,
    };
  }

  /**
   * Trigger a short impact camera shake with optional world-space directional kick.
   * Only upgrades if stronger than any remaining active shake so sustained minor
   * contact never causes stuttering or annoying continuous shake.
   */
  triggerShake(amp, duration, dirX = 0, dirZ = 0) {
    const remainingAmp = this._shakeTimer > 0
      ? this._shakeAmp * (this._shakeTimer / this._shakeDuration)
      : 0;
    if (amp <= remainingAmp) return;
    this._shakeAmp = amp;
    this._shakeDuration = Math.max(0.01, duration);
    this._shakeTimer = this._shakeDuration;
    const len = Math.hypot(dirX, dirZ);
    if (len > 0.001) {
      this._shakeDirX = dirX / len;
      this._shakeDirZ = dirZ / len;
    } else {
      this._shakeDirX = 0;
      this._shakeDirZ = 0;
    }
  }

  /**
   * Follow the CAR's real world (x, z) position and yaw heading (smoothed).
   * Never follows spline tangent; reversing never flips or snaps the camera.
   * Zero heap allocations.
   *
   * @param {number} dt
   * @param {ReturnType<import('./playerPhysics.js').createPlayerState>} player
   * @param {'chase' | 'hood' | null} [forceMode=null]
   */
  update(dt, player, forceMode = null) {
    const activeMode = forceMode || this.mode;
    const modeCfg = CONFIG.camera[activeMode];
    const width = _viewportWidth();
    const height = _viewportHeight();
    const isMobile = isMobileLandscapeViewport(width, height);

    // 1. Car world position and heading basis (car faces -Z at yaw = 0)
    const carY = player.y || 0;
    _playerPos.set(player.x, 0, player.z);
    _forward.set(-Math.sin(player.yaw), 0, -Math.cos(player.yaw));
    _right.set(Math.cos(player.yaw), 0, -Math.sin(player.yaw));

    // 2. Desired camera position in car-local space (+Z is behind car = -forward)
    //    Stage 7.5/7.6: Bounded dynamic motion offsets + smooth chase reverse orbit around car
    stepCameraDynamicMotion(this._dyn, player, activeMode, dt);
    const ox = modeCfg.offset.x + this._dyn.offsetX;
    const oy = isMobile ? CONFIG.camera.chaseMobileOffsetY : modeCfg.offset.y;
    const ozBase = chaseOffsetZForViewport(
      activeMode,
      modeCfg.offset.z,
      width,
      height,
    );
    const oz = ozBase + this._dyn.offsetZ;
    const revAngle = activeMode === 'chase' ? this._dyn.reverseAngle : 0;
    // Mobile look-ahead brings the look target closer on small landscape screens,
    // raising the car in the frame without changing its apparent size (that is FOV's job).
    const lookAhead = isMobile ? CONFIG.camera.chaseMobileLookAhead : modeCfg.lookAhead;

    _desiredPos.copy(_playerPos);
    _desiredPos.y += oy + (activeMode === 'hood' ? carY : carY * 0.85);
    if (revAngle > 0.0005) {
      // Orbit smoothly around the vehicle along an arc of radius oz (never clips through car)
      const cosA = Math.cos(revAngle);
      const sinA = Math.sin(revAngle);
      _desiredPos.addScaledVector(_forward, -oz * cosA);
      _desiredPos.addScaledVector(_right, oz * sinA + ox * cosA);
    } else {
      _desiredPos.addScaledVector(_right, ox);
      _desiredPos.addScaledVector(_forward, -oz);
    }

    // 3. Look target ahead along car heading (or centered -> reverse-view during chase reverse orbit)
    _desiredLook.copy(_playerPos);
    if (revAngle > 0.0005) {
      const revBlend = revAngle / Math.PI; // 0 = forward chase, 0.5 = centered on car, 1 = front-facing reverse
      const fwdDist = modeCfg.lookAhead * Math.max(0, 1 - revBlend * 2);
      const revDist = (modeCfg.reverseLookAhead || 8.0) * Math.max(0, revBlend * 2 - 1);
      _desiredLook.addScaledVector(_forward, fwdDist - revDist);
    } else {
      const turnLead =
        activeMode === 'chase' && player.speed > 4 && modeCfg.turnLookLead
          ? Math.max(-0.24, Math.min(0.24, player.yawRate * modeCfg.turnLookLead))
          : 0;
      if (turnLead !== 0) {
        const lookYaw = player.yaw + turnLead;
        _desiredLook.x += -Math.sin(lookYaw) * lookAhead;
        _desiredLook.z += -Math.cos(lookYaw) * lookAhead;
      } else {
        _desiredLook.addScaledVector(_forward, lookAhead);
      }
    }
    _desiredLook.y = activeMode === 'hood' ? 1.05 + carY * 0.9 : 1.3 + carY * 0.72;

    // 4. Smooth follow (or snap on first frame / mode switch)
    if (!this._initialized) {
      this._currentPos.copy(_desiredPos);
      this._currentLook.copy(_desiredLook);
      this._initialized = true;
    } else {
      const posAlpha = 1 - Math.exp(-modeCfg.posLerp * dt);
      const lookAlpha = 1 - Math.exp(-modeCfg.lookLerp * dt);
      this._currentPos.lerp(_desiredPos, posAlpha);
      this._currentLook.lerp(_desiredLook, lookAlpha);
    }

    // 5. Smooth surface rumble (curb vs. grass), genuine tire-slip micro-feedback & collision shake
    this.camera.position.copy(this._currentPos);
    const absSpeed = Math.abs(player.speed);
    if (!player.isAirborne && player.offRoadFactor > 0.02 && absSpeed > 1.5) {
      const isCurb = player.offRoadFactor < 0.95;
      const freq = isCurb ? CONFIG.camera.curbRumbleFreq : CONFIG.camera.offRoadRumbleFreq;
      this._rumbleClock += dt * freq;
      const speedNorm = Math.min(1, absSpeed / (CONFIG.maxSpeed * CONFIG.player.offRoadSpeedFactor));
      const baseAmp = isCurb
        ? CONFIG.camera.curbRumbleAmp * Math.sin(player.offRoadFactor * Math.PI)
        : CONFIG.camera.offRoadRumbleAmp * player.offRoadFactor;
      const amp = baseAmp * speedNorm;
      this.camera.position.y += Math.sin(this._rumbleClock) * amp;
      this.camera.position.addScaledVector(_right, Math.cos(this._rumbleClock * 1.37) * amp * 0.7);
    } else if (!player.isAirborne && player.slideFactor > 0.18 && absSpeed > 10) {
      // Genuine tire traction loss micro-feedback on asphalt (zero when gripping)
      this._rumbleClock += dt * CONFIG.camera.slipRumbleFreq;
      const slipIntensity = Math.min(1, (player.slideFactor - 0.18) / 0.82);
      const speedNorm = Math.min(1, absSpeed / CONFIG.maxSpeed);
      const amp = CONFIG.camera.slipRumbleAmp * slipIntensity * speedNorm;
      this.camera.position.addScaledVector(_right, Math.sin(this._rumbleClock) * amp);
      this.camera.position.y += Math.cos(this._rumbleClock * 1.41) * amp * 0.45;
    } else if (!player.isAirborne && CONFIG.fx && CONFIG.fx.highSpeedRumbleAmp > 0) {
      // Stage 8.6: Ultra-subtle road-feel micro-vibration at very high speed or active boost
      const highThresh = CONFIG.maxSpeed * 0.90;
      const isBoost = (player.boostTimer || 0) > 0;
      if (absSpeed > highThresh || isBoost) {
        this._rumbleClock += dt * (CONFIG.fx.highSpeedRumbleFreq || 54);
        const speedFrac = clamp((absSpeed - highThresh) / Math.max(1, CONFIG.maxSpeed * 0.35), 0, 1);
        const boostBonus = isBoost ? 0.65 : 0;
        const modeScale = activeMode === 'hood' ? 0.35 : 1.0;
        const amp = CONFIG.fx.highSpeedRumbleAmp * Math.min(1.25, speedFrac + boostBonus) * modeScale;
        this.camera.position.y += Math.sin(this._rumbleClock) * amp;
        this.camera.position.addScaledVector(_right, Math.cos(this._rumbleClock * 1.31) * amp * 0.55);
      }
    }

    if (this._shakeTimer > 0) {
      this._shakeTimer = Math.max(0, this._shakeTimer - dt);
      const decay = this._shakeTimer / this._shakeDuration;
      const phase = this._shakeTimer * 75;
      const amp = this._shakeAmp * decay;
      this.camera.position.y += Math.sin(phase) * amp;
      this.camera.position.addScaledVector(_right, Math.cos(phase * 1.23) * amp);
      // Brief directional punch along contact normal on initial impact frames
      if (this._shakeDirX !== 0 || this._shakeDirZ !== 0) {
        const punch = this._shakeAmp * decay * decay * 0.55;
        this.camera.position.x += this._shakeDirX * punch;
        this.camera.position.z += this._shakeDirZ * punch;
      }
    }

    // 6. Aim camera and apply roll driven by actual yaw rate
    this.camera.lookAt(this._currentLook);

    const yawNorm = Math.max(-1, Math.min(1, player.yawRate / Math.max(0.1, CONFIG.player.yawRateMax)));
    const maxTotalRoll = modeCfg.maxRoll + CONFIG.camera.dynamic.cornerLean;
    const targetRoll = clamp(yawNorm * modeCfg.maxRoll + this._dyn.extraRoll, -maxTotalRoll, maxTotalRoll);
    const rollAlpha = 1 - Math.exp(-CONFIG.camera.rollLerp * dt);
    this._currentRoll += (targetRoll - this._currentRoll) * rollAlpha;
    if (Math.abs(this._currentRoll) > 0.0001) {
      this.camera.rotateZ(this._currentRoll);
    }

    // 7. Dynamic FOV boost with speed + subtle Stage 7 boost-pad FOV surge.
    // Desktop keeps the existing 59->73 degree curve plus an 8 degree boost bonus.
    // Mobile uses a more conservative curve so the car does not shrink excessively
    // during acceleration and boost, while still retaining a sense of speed.
    const speedRatio = Math.min(1, Math.max(0, absSpeed / CONFIG.maxSpeed));
    const targetFov = chaseFovForViewport(speedRatio, player.boostTimer > 0, isMobile);
    const fovAlpha = 1 - Math.exp(-CONFIG.camera.fovLerp * dt);
    const nextFov = this._currentFov + (targetFov - this._currentFov) * fovAlpha;
    if (Math.abs(nextFov - this._currentFov) > 0.02) {
      this._currentFov = nextFov;
      this.camera.fov = nextFov;
      this.camera.updateProjectionMatrix();
    }
    // 8. Dev-only vehicle screen-space measurement (throttled to 1 Hz).
    if (_isDev && this._vehicleRig) {
      this._devMeasureAccum += dt;
      if (this._devMeasureAccum >= 1.0) {
        this._devMeasureAccum = 0;
        this._devVehicleScreenSpace = this._measureVehicleScreenSpace();
      }
    }
  }

  /**
   * Gentle orbit camera around the player car's world (x, z) during FINISH state. Zero allocations.
   */
  updateOrbit(dt, player) {
    resetCameraDynamicState(this._dyn);
    this._orbitAngle += dt * CONFIG.camera.finishOrbitSpeed;
    const radius = CONFIG.camera.finishOrbitRadius;
    _desiredPos.set(
      player.x + Math.cos(this._orbitAngle) * radius,
      CONFIG.camera.finishOrbitHeight,
      player.z + Math.sin(this._orbitAngle) * radius,
    );
    _desiredLook.set(player.x, 1.15, player.z);

    const alpha = 1 - Math.exp(-3.5 * dt);
    this._currentPos.lerp(_desiredPos, alpha);
    this._currentLook.lerp(_desiredLook, alpha);

    this.camera.position.copy(this._currentPos);
    this.camera.lookAt(this._currentLook);

    const fovAlpha = 1 - Math.exp(-CONFIG.camera.fovLerp * dt);
    const nextFov = this._currentFov + (CONFIG.camera.baseFov - this._currentFov) * fovAlpha;
    if (Math.abs(nextFov - this._currentFov) > 0.02) {
      this._currentFov = nextFov;
      this.camera.fov = nextFov;
      this.camera.updateProjectionMatrix();
    }
  }
}
