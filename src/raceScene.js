import * as THREE from 'three';
import { CONFIG } from './config.js';
import { buildTrack } from './trackBuilder.js';
import { CameraRig } from './cameraRig.js';

// Module-scope pre-allocated vectors — zero allocations inside requestAnimationFrame
const _carPos = new THREE.Vector3();
const _carTan = new THREE.Vector3();
const _carLat = new THREE.Vector3();

function createDevOverlay() {
  const el = document.createElement('div');
  el.id = 'dev-perf-overlay';
  el.style.cssText = [
    'position:fixed',
    'left:12px',
    'top:68px',
    'z-index:999',
    'padding:8px 10px',
    'border-radius:8px',
    'background:rgba(5,16,38,0.82)',
    'border:1px solid rgba(180,252,252,0.35)',
    'color:#B4FCFC',
    'font:600 12px/1.4 monospace',
    'pointer-events:none',
    'white-space:pre',
    'display:none',
  ].join(';');
  document.body.appendChild(el);
  return el;
}

/**
 * Build a low-poly placeholder arcade player car from Three.js primitives.
 * Oriented facing -Z in car-local space. Blue body with twin white racing stripes.
 */
function createPlaceholderPlayerCar() {
  const car = new THREE.Group();

  const blueMat = new THREE.MeshLambertMaterial({ color: 0x0868f8 });
  const stripeMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const cabinMat = new THREE.MeshLambertMaterial({ color: 0x162948 });
  const wheelMat = new THREE.MeshLambertMaterial({ color: 0x1c2028 });
  const tailMat = new THREE.MeshBasicMaterial({ color: 0xff2b3a });

  // Lower body chassis (width 2.0, height 0.55, length 4.2)
  const chassisGeo = new THREE.BoxGeometry(2.0, 0.55, 4.2);
  const chassis = new THREE.Mesh(chassisGeo, blueMat);
  chassis.position.set(0, 0.55, 0);
  car.add(chassis);

  // Cabin / greenhouse
  const cabinGeo = new THREE.BoxGeometry(1.56, 0.52, 1.9);
  const cabin = new THREE.Mesh(cabinGeo, cabinMat);
  cabin.position.set(0, 1.06, 0.2);
  car.add(cabin);

  // Cabin roof cap (blue)
  const roofGeo = new THREE.BoxGeometry(1.58, 0.08, 1.6);
  const roof = new THREE.Mesh(roofGeo, blueMat);
  roof.position.set(0, 1.33, 0.25);
  car.add(roof);

  // Twin white racing stripes (hood + roof)
  const hoodStripeGeo = new THREE.BoxGeometry(0.22, 0.03, 4.18);
  const stripeLeft = new THREE.Mesh(hoodStripeGeo, stripeMat);
  stripeLeft.position.set(-0.24, 0.84, 0);
  const stripeRight = new THREE.Mesh(hoodStripeGeo, stripeMat);
  stripeRight.position.set(0.24, 0.84, 0);
  car.add(stripeLeft, stripeRight);

  const roofStripeGeo = new THREE.BoxGeometry(0.22, 0.03, 1.62);
  const roofStripeL = new THREE.Mesh(roofStripeGeo, stripeMat);
  roofStripeL.position.set(-0.24, 1.38, 0.25);
  const roofStripeR = new THREE.Mesh(roofStripeGeo, stripeMat);
  roofStripeR.position.set(0.24, 1.38, 0.25);
  car.add(roofStripeL, roofStripeR);

  // Rear wing / spoiler (at +Z rear)
  const wingGeo = new THREE.BoxGeometry(1.9, 0.08, 0.36);
  const wing = new THREE.Mesh(wingGeo, blueMat);
  wing.position.set(0, 1.15, 1.85);
  car.add(wing);

  const strutGeo = new THREE.BoxGeometry(0.1, 0.36, 0.16);
  const strutL = new THREE.Mesh(strutGeo, cabinMat);
  strutL.position.set(-0.62, 0.96, 1.85);
  const strutR = new THREE.Mesh(strutGeo, cabinMat);
  strutR.position.set(0.62, 0.96, 1.85);
  car.add(strutL, strutR);

  // Red tail-lights (at +Z rear)
  const tailGeo = new THREE.BoxGeometry(0.46, 0.18, 0.06);
  const tailL = new THREE.Mesh(tailGeo, tailMat);
  tailL.position.set(-0.65, 0.62, 2.11);
  const tailR = new THREE.Mesh(tailGeo, tailMat);
  tailR.position.set(0.65, 0.62, 2.11);
  car.add(tailL, tailR);

  // 4 Wheels (shared geometry + material)
  const wheelGeo = new THREE.CylinderGeometry(0.38, 0.38, 0.32, 12);
  wheelGeo.rotateZ(Math.PI / 2);
  const wheelCoords = [
    [-1.02, 0.38, -1.28],
    [1.02, 0.38, -1.28],
    [-1.02, 0.38, 1.28],
    [1.02, 0.38, 1.28],
  ];
  for (let i = 0; i < wheelCoords.length; i += 1) {
    const w = new THREE.Mesh(wheelGeo, wheelMat);
    w.position.set(wheelCoords[i][0], wheelCoords[i][1], wheelCoords[i][2]);
    car.add(w);
  }

  function dispose() {
    chassisGeo.dispose();
    cabinGeo.dispose();
    roofGeo.dispose();
    hoodStripeGeo.dispose();
    roofStripeGeo.dispose();
    wingGeo.dispose();
    strutGeo.dispose();
    tailGeo.dispose();
    wheelGeo.dispose();

    blueMat.dispose();
    stripeMat.dispose();
    cabinMat.dispose();
    wheelMat.dispose();
    tailMat.dispose();
  }

  return { group: car, dispose };
}

export class RaceScene {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {Array<{ x: number, y?: number, z?: number }>} trackPoints
   * @param {{
   *   onSpeedChange?: (kmh: number) => void,
   *   onSteerChange?: (dir: -1 | 0 | 1) => void,
   *   onCameraModeChange?: (mode: 'chase' | 'hood') => void,
   * }} [callbacks]
   */
  constructor(canvas, trackPoints, callbacks = {}) {
    this.canvas = canvas;
    this.callbacks = callbacks;

    this._disposed = false;
    this._contextLost = false;
    this._rafId = null;
    this._lastTime = 0;
    this._lastDisplayedKmh = -1;
    this._lastSteerDir = 0;

    // Input state
    this._keyLeft = false;
    this._keyRight = false;
    this._pointerSteer = 0;
    this._activePointerId = null;

    // Player driving state
    this.player = {
      t: 0,
      lateralOffset: 0,
      speed: 0,
      steerValue: 0,
      isOffRoad: false,
    };

    // 1. Renderer (DPR capped at 1.5, shadows disabled)
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.shadowMap.enabled = false;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, CONFIG.maxDpr));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);

    // 2. Scene, sky, fog, lighting
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(CONFIG.world.skyColor);
    this.scene.fog = new THREE.Fog(
      CONFIG.world.skyColor,
      CONFIG.world.fogNear,
      CONFIG.world.fogFar,
    );

    const hemiLight = new THREE.HemisphereLight(0xaad8ff, 0x4a9428, 1.15);
    const dirLight = new THREE.DirectionalLight(0xfff9ea, 1.35);
    dirLight.position.set(80, 140, 60);
    dirLight.castShadow = false;
    this.scene.add(hemiLight, dirLight);

    // 3. Camera & CameraRig
    this.camera = new THREE.PerspectiveCamera(
      CONFIG.camera.baseFov,
      window.innerWidth / Math.max(1, window.innerHeight),
      0.2,
      650,
    );
    this.cameraRig = new CameraRig(this.camera, {
      onModeChange: (mode) => {
        if (this.callbacks.onCameraModeChange) {
          this.callbacks.onCameraModeChange(mode);
        }
      },
    });

    // 4. Procedural 3D track
    this.track = buildTrack(trackPoints);
    this.scene.add(this.track.group);

    // 5. Low-poly placeholder player car
    this.playerCar = createPlaceholderPlayerCar();
    this.scene.add(this.playerCar.group);
    this.cameraRig.applyCarVisibility(this.playerCar.group);

    // Position car and camera cleanly on frame 0
    this._syncPlayerCarTransform();
    this.cameraRig.update(0, this.player, this.track);

    // Notify initial HUD state
    if (this.callbacks.onCameraModeChange) {
      this.callbacks.onCameraModeChange(this.cameraRig.getMode());
    }
    if (this.callbacks.onSpeedChange) {
      this._lastDisplayedKmh = 0;
      this.callbacks.onSpeedChange(0);
    }

    // 6. Dev-only F3 stats overlay (stripped completely in production builds)
    this._devOverlay = null;
    this._devVisible = false;
    this._devFrames = 0;
    this._devFpsAccum = 0;
    this._devFps = 60;
    if (import.meta.env.DEV) {
      this._devOverlay = createDevOverlay();
    }

    // 7. Bind listeners
    this._onResize = this._handleResize.bind(this);
    this._onKeyDown = this._handleKeyDown.bind(this);
    this._onKeyUp = this._handleKeyUp.bind(this);
    this._onPointerDown = this._handlePointerDown.bind(this);
    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerUp = this._handlePointerUp.bind(this);
    this._onContextLost = this._handleContextLost.bind(this);
    this._onContextRestored = this._handleContextRestored.bind(this);
    this._onTick = this._tick.bind(this);

    window.addEventListener('resize', this._onResize);
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    this.canvas.addEventListener('pointermove', this._onPointerMove);
    this.canvas.addEventListener('pointerup', this._onPointerUp);
    this.canvas.addEventListener('pointercancel', this._onPointerUp);
    this.canvas.addEventListener('webglcontextlost', this._onContextLost);
    this.canvas.addEventListener('webglcontextrestored', this._onContextRestored);

    // Start driving loop immediately (Phase 2: no countdown yet)
    this._lastTime = performance.now();
    this._rafId = requestAnimationFrame(this._onTick);
  }

  toggleCamera() {
    this.cameraRig.toggleMode(this.playerCar.group);
  }

  getCameraMode() {
    return this.cameraRig.getMode();
  }

  /**
   * Expose memory stats for leak verification (DevTools / automated checks).
   */
  getMemoryInfo() {
    return {
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
      calls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
    };
  }

  _handleResize() {
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, CONFIG.maxDpr));
    this.renderer.setSize(width, height, false);
  }

  _handleKeyDown(event) {
    if (event.code === 'KeyA' || event.code === 'ArrowLeft') {
      this._keyLeft = true;
    } else if (event.code === 'KeyD' || event.code === 'ArrowRight') {
      this._keyRight = true;
    } else if (event.code === 'KeyC' && !event.repeat) {
      this.toggleCamera();
    } else if (import.meta.env.DEV && event.code === 'F3' && !event.repeat) {
      event.preventDefault();
      if (this._devOverlay) {
        this._devVisible = !this._devVisible;
        this._devOverlay.style.display = this._devVisible ? 'block' : 'none';
      }
    }
  }

  _handleKeyUp(event) {
    if (event.code === 'KeyA' || event.code === 'ArrowLeft') {
      this._keyLeft = false;
    } else if (event.code === 'KeyD' || event.code === 'ArrowRight') {
      this._keyRight = false;
    }
  }

  _handlePointerDown(event) {
    event.preventDefault();
    this._activePointerId = event.pointerId;
    this._pointerSteer = event.clientX < window.innerWidth * 0.5 ? -1 : 1;
  }

  _handlePointerMove(event) {
    if (event.pointerId !== this._activePointerId) return;
    this._pointerSteer = event.clientX < window.innerWidth * 0.5 ? -1 : 1;
  }

  _handlePointerUp(event) {
    if (event.pointerId !== this._activePointerId) return;
    this._activePointerId = null;
    this._pointerSteer = 0;
  }

  _handleContextLost(event) {
    event.preventDefault();
    this._contextLost = true;
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  _handleContextRestored() {
    if (this._disposed) return;
    this._contextLost = false;
    this._lastTime = performance.now();
    this._rafId = requestAnimationFrame(this._onTick);
  }

  _getRawSteerInput() {
    const keyDir = (this._keyRight ? 1 : 0) - (this._keyLeft ? 1 : 0);
    if (keyDir !== 0) return keyDir;
    return this._pointerSteer;
  }

  _syncPlayerCarTransform() {
    this.track.getPointAt(this.player.t, _carPos);
    this.track.getTangentAt(this.player.t, _carTan);
    this.track.getLateralAt(this.player.t, _carLat);

    _carPos.addScaledVector(_carLat, this.player.lateralOffset);
    this.playerCar.group.position.copy(_carPos);

    // Car faces -Z in local space; align -Z with forward tangent + subtle steering yaw
    const baseYaw = Math.atan2(-_carTan.x, -_carTan.z);
    this.playerCar.group.rotation.set(0, baseYaw - this.player.steerValue * CONFIG.carMaxYaw, 0);
  }

  _tick(now) {
    if (this._disposed || this._contextLost) return;

    const rawDt = (now - this._lastTime) * 0.001;
    this._lastTime = now;
    const dt = Math.min(Math.max(rawDt, 0), 0.05);

    // 1. Steering input & indicator callback (only when direction changes)
    const rawSteer = this._getRawSteerInput();
    if (rawSteer !== this._lastSteerDir) {
      this._lastSteerDir = rawSteer;
      if (this.callbacks.onSteerChange) {
        this.callbacks.onSteerChange(rawSteer);
      }
    }

    const steerAlpha = 1 - Math.exp(-CONFIG.steerSmoothing * dt);
    this.player.steerValue += (rawSteer - this.player.steerValue) * steerAlpha;

    // 2. Off-road check & auto-acceleration
    this.player.isOffRoad = Math.abs(this.player.lateralOffset) > CONFIG.roadHalfWidth;
    const targetMaxSpeed = this.player.isOffRoad
      ? CONFIG.maxSpeed * CONFIG.offRoadSpeedFactor
      : CONFIG.maxSpeed;

    if (this.player.speed < targetMaxSpeed) {
      this.player.speed = Math.min(targetMaxSpeed, this.player.speed + CONFIG.acceleration * dt);
    } else if (this.player.speed > targetMaxSpeed) {
      this.player.speed = Math.max(targetMaxSpeed, this.player.speed - CONFIG.offRoadDecel * dt);
    }

    // 3. Advance spline parameter t and lateral offset
    this.player.t = (this.player.t + (this.player.speed * dt) / this.track.length) % 1;
    this.player.lateralOffset += this.player.steerValue * CONFIG.steerRate * dt;
    if (this.player.lateralOffset > CONFIG.maxOffRoadOffset) {
      this.player.lateralOffset = CONFIG.maxOffRoadOffset;
    } else if (this.player.lateralOffset < -CONFIG.maxOffRoadOffset) {
      this.player.lateralOffset = -CONFIG.maxOffRoadOffset;
    }

    // 4. Sync car mesh and camera rig (zero allocations)
    this._syncPlayerCarTransform();
    this.cameraRig.update(dt, this.player, this.track);

    // 5. Throttled integer KM/H HUD update
    const kmh = Math.round(this.player.speed * CONFIG.speedToKmh);
    if (kmh !== this._lastDisplayedKmh) {
      this._lastDisplayedKmh = kmh;
      if (this.callbacks.onSpeedChange) {
        this.callbacks.onSpeedChange(kmh);
      }
    }

    // 6. Render
    this.renderer.render(this.scene, this.camera);

    // 7. Dev-only perf overlay update (throttled ~4x/sec)
    if (import.meta.env.DEV && this._devOverlay) {
      this._devFrames += 1;
      this._devFpsAccum += rawDt;
      if (this._devFpsAccum >= 0.25) {
        this._devFps = Math.round(this._devFrames / this._devFpsAccum);
        this._devFrames = 0;
        this._devFpsAccum = 0;
        if (this._devVisible) {
          const info = this.renderer.info;
          this._devOverlay.textContent =
            `FPS: ${this._devFps}\n` +
            `Calls: ${info.render.calls}  Tris: ${info.render.triangles}\n` +
            `Geo: ${info.memory.geometries}  Tex: ${info.memory.textures}`;
        }
      }
    }

    this._rafId = requestAnimationFrame(this._onTick);
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;

    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }

    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    this.canvas.removeEventListener('pointermove', this._onPointerMove);
    this.canvas.removeEventListener('pointerup', this._onPointerUp);
    this.canvas.removeEventListener('pointercancel', this._onPointerUp);
    this.canvas.removeEventListener('webglcontextlost', this._onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this._onContextRestored);

    if (this._devOverlay && this._devOverlay.parentNode) {
      this._devOverlay.parentNode.removeChild(this._devOverlay);
      this._devOverlay = null;
    }

    this.scene.remove(this.track.group);
    this.track.dispose();

    this.scene.remove(this.playerCar.group);
    this.playerCar.dispose();

    this.renderer.dispose();
  }
}
