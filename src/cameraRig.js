import * as THREE from 'three';
import { CONFIG } from './config.js';

const CAMERA_STORAGE_KEY = 'trackracer:camera';

// Pre-allocated scratch vectors — zero allocations inside update() / updateOrbit()
const _playerPos = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _desiredPos = new THREE.Vector3();
const _desiredLook = new THREE.Vector3();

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

    // 1. Car world position and heading basis (car faces -Z at yaw = 0)
    _playerPos.set(player.x, 0, player.z);
    _forward.set(-Math.sin(player.yaw), 0, -Math.cos(player.yaw));
    _right.set(Math.cos(player.yaw), 0, -Math.sin(player.yaw));

    // 2. Desired camera position in car-local space (+Z is behind car = -forward)
    const ox = modeCfg.offset.x;
    const oy = modeCfg.offset.y;
    const oz = modeCfg.offset.z;

    _desiredPos.copy(_playerPos);
    _desiredPos.addScaledVector(_right, ox);
    _desiredPos.y += oy;
    _desiredPos.addScaledVector(_forward, -oz);

    // 3. Look target ahead along the car's heading (never flips in reverse)
    _desiredLook.copy(_playerPos);
    _desiredLook.addScaledVector(_forward, modeCfg.lookAhead);
    _desiredLook.y = activeMode === 'hood' ? 1.05 : 1.3;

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

    // 5. Smooth off-road rumble + collision impact shake
    this.camera.position.copy(this._currentPos);
    const absSpeed = Math.abs(player.speed);
    if (player.offRoadFactor > 0.05 && absSpeed > 1.5) {
      this._rumbleClock += dt * CONFIG.camera.offRoadRumbleFreq;
      const speedNorm = Math.min(1, absSpeed / (CONFIG.maxSpeed * CONFIG.player.offRoadSpeedFactor));
      const amp = CONFIG.camera.offRoadRumbleAmp * player.offRoadFactor * speedNorm;
      this.camera.position.y += Math.sin(this._rumbleClock) * amp;
      this.camera.position.addScaledVector(_right, Math.cos(this._rumbleClock * 1.37) * amp * 0.7);
    }

    if (this._shakeTimer > 0) {
      this._shakeTimer = Math.max(0, this._shakeTimer - dt);
      const decay = this._shakeTimer / this._shakeDuration;
      const phase = this._shakeTimer * 75;
      const amp = this._shakeAmp * decay;
      this.camera.position.y += Math.sin(phase) * amp;
      this.camera.position.addScaledVector(_right, Math.cos(phase * 1.23) * amp);
    }

    // 6. Aim camera and apply roll driven by actual yaw rate
    this.camera.lookAt(this._currentLook);

    const yawNorm = Math.max(-1, Math.min(1, player.yawRate / Math.max(0.1, CONFIG.player.yawRateMax)));
    const targetRoll = yawNorm * modeCfg.maxRoll;
    const rollAlpha = 1 - Math.exp(-CONFIG.camera.rollLerp * dt);
    this._currentRoll += (targetRoll - this._currentRoll) * rollAlpha;
    if (Math.abs(this._currentRoll) > 0.0001) {
      this.camera.rotateZ(this._currentRoll);
    }

    // 7. Dynamic FOV boost with speed (in both modes)
    const speedRatio = Math.min(1, Math.max(0, absSpeed / CONFIG.maxSpeed));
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
   * Gentle orbit camera around the player car's world (x, z) during FINISH state. Zero allocations.
   */
  updateOrbit(dt, player) {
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
