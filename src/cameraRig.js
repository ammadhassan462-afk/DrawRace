import * as THREE from 'three';
import { CONFIG } from './config.js';

const CAMERA_STORAGE_KEY = 'trackracer:camera';

// Pre-allocated scratch vectors — zero allocations inside update() / updateOrbit()
const _playerPos = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _lateral = new THREE.Vector3();
const _desiredPos = new THREE.Vector3();
const _desiredLook = new THREE.Vector3();
const _lookPoint = new THREE.Vector3();
const _lookLat = new THREE.Vector3();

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
    this._orbitAngle = 0;
    this._initialized = false;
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
    this._orbitAngle = 0;
  }

  /**
   * Trigger a short impact camera shake (e.g. on player vs bot bump).
   */
  triggerShake(amp, duration) {
    this._shakeAmp = amp;
    this._shakeDuration = Math.max(0.01, duration);
    this._shakeTimer = this._shakeDuration;
  }

  /**
   * Update camera position, lookAt, roll, and FOV. Zero heap allocations.
   * @param {number} dt
   * @param {{ t: number, lateralOffset: number, speed: number, steerValue: number, isOffRoad: boolean }} player
   * @param {ReturnType<import('./trackBuilder.js').buildTrack>} track
   * @param {'chase' | 'hood' | null} [forceMode=null]
   */
  update(dt, player, track, forceMode = null) {
    const activeMode = forceMode || this.mode;
    const modeCfg = CONFIG.camera[activeMode];

    // 1. Player world position and basis vectors
    track.getPointAt(player.t, _playerPos);
    track.getTangentAt(player.t, _forward);
    track.getLateralAt(player.t, _lateral);

    _playerPos.addScaledVector(_lateral, player.lateralOffset);

    // 2. Desired camera position in car-local space (car faces -Z, so +Z is behind car = -forward)
    const ox = modeCfg.offset.x;
    const oy = modeCfg.offset.y;
    const oz = modeCfg.offset.z;

    _desiredPos.copy(_playerPos);
    _desiredPos.addScaledVector(_lateral, ox);
    _desiredPos.y += oy;
    _desiredPos.addScaledVector(_forward, -oz);

    // 3. Look target ahead along the spline
    const lookT = player.t + modeCfg.lookAhead / track.length;
    track.getPointAt(lookT, _lookPoint);
    track.getLateralAt(lookT, _lookLat);
    _desiredLook.copy(_lookPoint);
    _desiredLook.addScaledVector(_lookLat, player.lateralOffset * 0.85);
    _desiredLook.y = activeMode === 'hood' ? 1.05 : 1.25;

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

    // 5. Off-road rumble + collision impact shake
    this.camera.position.copy(this._currentPos);
    if (player.isOffRoad && player.speed > 2) {
      this._rumbleClock += dt * CONFIG.camera.offRoadRumbleFreq;
      const intensity = Math.min(1, player.speed / (CONFIG.maxSpeed * CONFIG.offRoadSpeedFactor));
      const amp = CONFIG.camera.offRoadRumbleAmp * intensity;
      this.camera.position.y += Math.sin(this._rumbleClock) * amp;
      this.camera.position.addScaledVector(_lateral, Math.cos(this._rumbleClock * 1.37) * amp * 0.7);
    }

    if (this._shakeTimer > 0) {
      this._shakeTimer = Math.max(0, this._shakeTimer - dt);
      const decay = this._shakeTimer / this._shakeDuration;
      const phase = this._shakeTimer * 75;
      const amp = this._shakeAmp * decay;
      this.camera.position.y += Math.sin(phase) * amp;
      this.camera.position.addScaledVector(_lateral, Math.cos(phase * 1.23) * amp);
    }

    // 6. Aim camera and apply turn roll (subtler in chase, stronger in hood)
    this.camera.lookAt(this._currentLook);

    const targetRoll = -player.steerValue * modeCfg.maxRoll;
    const rollAlpha = 1 - Math.exp(-CONFIG.camera.rollLerp * dt);
    this._currentRoll += (targetRoll - this._currentRoll) * rollAlpha;
    if (Math.abs(this._currentRoll) > 0.0001) {
      this.camera.rotateZ(this._currentRoll);
    }

    // 7. Dynamic FOV boost with speed (in both modes)
    const speedRatio = Math.min(1, Math.max(0, player.speed / CONFIG.maxSpeed));
    const targetFov = CONFIG.camera.baseFov + speedRatio * CONFIG.camera.maxFovBoost;
    const fovAlpha = 1 - Math.exp(-CONFIG.camera.fovLerp * dt);
    const nextFov = this._currentFov + (targetFov - this._currentFov) * fovAlpha;
    if (Math.abs(nextFov - this._currentFov) > 0.02) {
      this._currentFov = nextFov;
      this.camera.fov = nextFov;
      this.camera.updateProjectionMatrix();
    }
  }

  /**
   * Gentle orbit camera around the player car during FINISH state. Zero heap allocations.
   */
  updateOrbit(dt, player, track) {
    track.getPointAt(player.t, _playerPos);
    track.getLateralAt(player.t, _lateral);
    _playerPos.addScaledVector(_lateral, player.lateralOffset);

    this._orbitAngle += dt * CONFIG.camera.finishOrbitSpeed;
    const radius = CONFIG.camera.finishOrbitRadius;
    _desiredPos.set(
      _playerPos.x + Math.cos(this._orbitAngle) * radius,
      CONFIG.camera.finishOrbitHeight,
      _playerPos.z + Math.sin(this._orbitAngle) * radius,
    );
    _desiredLook.set(_playerPos.x, 1.1, _playerPos.z);

    const alpha = 1 - Math.exp(-3.5 * dt);
    this._currentPos.lerp(_desiredPos, alpha);
    this._currentLook.lerp(_desiredLook, alpha);

    this.camera.position.copy(this._currentPos);
    this.camera.lookAt(this._currentLook);

    // Ease FOV smoothly back to base
    const fovAlpha = 1 - Math.exp(-CONFIG.camera.fovLerp * dt);
    const nextFov = this._currentFov + (CONFIG.camera.baseFov - this._currentFov) * fovAlpha;
    if (Math.abs(nextFov - this._currentFov) > 0.02) {
      this._currentFov = nextFov;
      this.camera.fov = nextFov;
      this.camera.updateProjectionMatrix();
    }
  }
}
