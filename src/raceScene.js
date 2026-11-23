import * as THREE from 'three';
import { CONFIG } from './config.js';
import { buildTrack } from './trackBuilder.js';
import { buildCarMesh } from './carMesh.js';
import { BotPool } from './bots.js';
import { CameraRig } from './cameraRig.js';
import {
  classifyImpactTier,
  computeLandingShake,
  createPlayerState,
  resetAirborneState,
  resetBoostState,
  resetRecoveryState,
  resolveCircleCollision,
  stepPlayerPhysics,
} from './playerPhysics.js';
import { createDevTuningPanel } from './devTuningPanel.js';

// Module-scope pre-allocated scratch objects — zero allocations inside requestAnimationFrame
const _spawnPos = new THREE.Vector3();
const _spawnTan = new THREE.Vector3();
const _mapPos = new THREE.Vector3();
const _projScratch = { t: 0, lateralDist: 0, tanX: 0, tanZ: -1 };
const _frameInput = { accel: false, brake: false, steer: 0 };
const _colInfo = {
  severity: 0,
  closingSpeed: 0,
  tier: 'none',
  contactX: 0,
  contactZ: 0,
  nx: 0,
  nz: 0,
};
const _landShake = { amp: 0, duration: 0 };

const MAX_SKID_QUADS = 140; // Fixed-size ring buffer: 1 draw call, zero per-frame allocations
const MAX_SPARKS = 48;      // Fixed-size spark pool: 0 draw calls when idle, 1 when active

function wrapT(progress) {
  const m = progress % 1;
  return m < 0 ? m + 1 : m;
}

function createDevOverlay() {
  const el = document.createElement('div');
  el.id = 'dev-perf-overlay';
  el.style.cssText = [
    'position:fixed',
    'left:12px',
    'top:116px',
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

export class RaceScene {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {HTMLCanvasElement} minimapCanvas
   * @param {{ btnSteerLeft: HTMLElement, btnSteerRight: HTMLElement, btnPedalBrake: HTMLElement, btnPedalGas: HTMLElement }} controlButtons
   * @param {Array<{ x: number, y?: number, z?: number }>} trackPoints
   * @param {{
   *   onPhaseChange?: (phase: 'COUNTDOWN' | 'RACE' | 'FINISH') => void,
   *   onCountdownStep?: (step: 3 | 2 | 1 | 'GO' | null) => void,
   *   onSpeedChange?: (kmh: number, isReversing: boolean) => void,
   *   onSpeedNeedle?: (ratio: number) => void,
   *   onLapChange?: (lap: number, totalLaps: number) => void,
   *   onRankChange?: (rank: number, totalRacers: number) => void,
   *   onControlsVisual?: (left: boolean, right: boolean, accel: boolean, brake: boolean) => void,
   *   onWrongWayChange?: (isWrongWay: boolean) => void,
   *   onCameraModeChange?: (mode: 'chase' | 'hood') => void,
   *   onFinish?: (result: { rank: number, totalRacers: number, totalTime: number }) => void,
   * }} [callbacks]
   */
  constructor(canvas, minimapCanvas, controlButtons, trackPoints, callbacks = {}) {
    this.canvas = canvas;
    this.minimapCanvas = minimapCanvas;
    this.minimapCtx = minimapCanvas ? minimapCanvas.getContext('2d') : null;
    this.controlButtons = controlButtons;
    this.callbacks = callbacks;

    this._disposed = false;
    this._contextLost = false;
    this._rafId = null;
    this._lastTime = 0;

    // Throttled HUD caches (update DOM only when integer/boolean changes)
    this._lastDisplayedKmh = -1;
    this._lastReversing = false;
    this._lastDisplayedLap = -1;
    this._lastDisplayedRank = -1;
    this._lastCountdownStep = null;
    this._lastWrongWay = false;
    this._recoveryBannerTimer = 0;
    this._lastRecoveryVisible = false;
    this._lastVisLeft = false;
    this._lastVisRight = false;
    this._lastVisAccel = false;
    this._lastVisBrake = false;
    this._smoothedNeedleRatio = 0;

    // Unified shared input state: keyboard + per-button multi-touch pointerIds (OR combined)
    this._keys = { left: false, right: false, accel: false, brake: false };
    this._touch = { left: null, right: null, accel: null, brake: null };
    this._buttonCleanups = [];

    // Race lifecycle state
    this.phase = 'COUNTDOWN';
    this._countdownTimer = 0;
    this._goBannerTimer = 0;
    this._raceElapsed = 0;
    this._collisionCooldown = 0;
    this._boostLinesEl = document.getElementById('boost-speed-lines');
    this._boostVisualAlpha = 0;
    this._boostVisualClock = 0;

    // Free-roam player state
    this.player = createPlayerState();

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
    dirLight.position.set(110, 180, 80);
    dirLight.castShadow = false;
    this.scene.add(hemiLight, dirLight);

    // 3. Camera & CameraRig
    this.camera = new THREE.PerspectiveCamera(
      CONFIG.camera.baseFov,
      window.innerWidth / Math.max(1, window.innerHeight),
      0.2,
      850,
    );
    this.cameraRig = new CameraRig(this.camera, {
      onModeChange: (mode) => {
        if (this.callbacks.onCameraModeChange) {
          this.callbacks.onCameraModeChange(mode);
        }
      },
    });

    // 4. Procedural 3D track + Start Arch Gate
    this.track = buildTrack(trackPoints);
    this.scene.add(this.track.group);

    // 5. Shared vertex-colored car material + merged 1-draw-call player & 4 bot cars
    this.sharedCarMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.playerCarMesh = buildCarMesh(CONFIG.world.playerCarColor, this.sharedCarMat);
    this.playerCarMesh.rotation.order = 'YXZ';
    this.scene.add(this.playerCarMesh);

    this.botPool = new BotPool(this.scene, this.sharedCarMat);

    // 5b. Stage 4: Physics-driven 1-draw-call tire skid/turf mark ring buffer (zero runtime allocations)
    this._skidMesh = null;
    this._skidPositions = null;
    this._skidColors = null;
    this._skidHead = 0;
    this._skidActive = false;
    this._prevWheelLX = 0;
    this._prevWheelLZ = 0;
    this._prevWheelRX = 0;
    this._prevWheelRZ = 0;
    this._initSkidMarks();

    // 5c. Stage 4: Pre-allocated 1-draw-call collision spark pool (0 draw calls when idle)
    this._sparkPoints = null;
    this._sparkPos = null;
    this._sparkCol = null;
    this._sparkVel = null;
    this._sparkLife = null;
    this._sparkMaxLife = null;
    this._sparkCursor = 0;
    this._sparkSeed = 9187;
    this._initImpactSparks();

    // Pre-allocated ranking array (5 racers; sorted in-place each frame, zero allocations)
    this._rankEntries = [{ isPlayer: true, ref: this.player }];
    for (let i = 0; i < this.botPool.bots.length; i += 1) {
      this._rankEntries.push({ isPlayer: false, ref: this.botPool.bots[i] });
    }

    // 6. Pre-render 2D mini-map track outline ONCE onto offscreen canvas
    this._minimapOffscreen = null;
    this._mapScale = 1;
    this._mapOffsetX = 0;
    this._mapOffsetY = 0;
    this._mapWidth = 168;
    this._mapHeight = 76;
    this._initMinimap();

    // 7. Dev-only F3 stats overlay + F4 physics tuning panel (tree-shaken out of production builds)
    this._devOverlay = null;
    this._devTuningPanel = null;
    this._devVisible = false;
    this._devFrames = 0;
    this._devFpsAccum = 0;
    this._devFps = 60;
    if (import.meta.env.DEV) {
      this._devOverlay = createDevOverlay();
      this._devTuningPanel = createDevTuningPanel(() => this.player);
      window.__trackRacerDebug = this;
    }

    // 8. Bind keyboard, multi-touch buttons, blur/visibility, resize, and WebGL context listeners
    this._onResize = this._handleResize.bind(this);
    this._onKeyDown = this._handleKeyDown.bind(this);
    this._onKeyUp = this._handleKeyUp.bind(this);
    this._onClearInputs = this._clearAllInputs.bind(this);
    this._onVisibilityChange = this._handleVisibilityChange.bind(this);
    this._onContextLost = this._handleContextLost.bind(this);
    this._onContextRestored = this._handleContextRestored.bind(this);
    this._onTick = this._tick.bind(this);

    window.addEventListener('resize', this._onResize);
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('blur', this._onClearInputs);
    document.addEventListener('visibilitychange', this._onVisibilityChange);
    this.canvas.addEventListener('webglcontextlost', this._onContextLost);
    this.canvas.addEventListener('webglcontextrestored', this._onContextRestored);

    this._bindTouchButton(controlButtons.btnSteerLeft, 'left');
    this._bindTouchButton(controlButtons.btnSteerRight, 'right');
    this._bindTouchButton(controlButtons.btnPedalBrake, 'brake');
    this._bindTouchButton(controlButtons.btnPedalGas, 'accel');

    // Initialize starting grid and enter COUNTDOWN
    this.restartRace();

    this._lastTime = performance.now();
    this._rafId = requestAnimationFrame(this._onTick);
  }

  _bindTouchButton(el, key) {
    if (!el) return;

    const onDown = (event) => {
      event.preventDefault();
      event.stopPropagation();
      this._touch[key] = event.pointerId;
      if (el.setPointerCapture) {
        try {
          el.setPointerCapture(event.pointerId);
        } catch {
          // Synthetic events may not support capture
        }
      }
    };

    const onRelease = (event) => {
      if (this._touch[key] === event.pointerId) {
        this._touch[key] = null;
      }
    };

    const onContextMenu = (event) => {
      event.preventDefault();
    };

    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onRelease);
    el.addEventListener('pointercancel', onRelease);
    el.addEventListener('lostpointercapture', onRelease);
    el.addEventListener('contextmenu', onContextMenu);

    this._buttonCleanups.push(() => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointerup', onRelease);
      el.removeEventListener('pointercancel', onRelease);
      el.removeEventListener('lostpointercapture', onRelease);
      el.removeEventListener('contextmenu', onContextMenu);
    });
  }

  _clearAllInputs() {
    this._keys.left = false;
    this._keys.right = false;
    this._keys.accel = false;
    this._keys.brake = false;
    this._touch.left = null;
    this._touch.right = null;
    this._touch.accel = null;
    this._touch.brake = null;
    this._emitControlsVisual(false, false, false, false);
  }

  _handleVisibilityChange() {
    if (document.hidden) {
      this._clearAllInputs();
    }
  }

  _emitControlsVisual(left, right, accel, brake) {
    if (
      left !== this._lastVisLeft ||
      right !== this._lastVisRight ||
      accel !== this._lastVisAccel ||
      brake !== this._lastVisBrake
    ) {
      this._lastVisLeft = left;
      this._lastVisRight = right;
      this._lastVisAccel = accel;
      this._lastVisBrake = brake;
      if (this.callbacks.onControlsVisual) {
        this.callbacks.onControlsVisual(left, right, accel, brake);
      }
    }
  }

  /**
   * Reset player + bots onto the staggered starting grid on the same track and start COUNTDOWN.
   * Used both on initial race start and on "Race Again" (no track rebuild).
   */
  restartRace() {
    const { startBackOffset, rowSpacing } = CONFIG.grid;
    const playerDistBack = startBackOffset + 2 * rowSpacing + rowSpacing * 0.25;
    const startProgress = -(playerDistBack / this.track.length);
    const startT = wrapT(startProgress);

    this.track.getPointAt(startT, _spawnPos);
    this.track.getTangentAt(startT, _spawnTan);

    this.player.x = _spawnPos.x;
    this.player.z = _spawnPos.z;
    this.player.vx = 0;
    this.player.vz = 0;
    this.player.yaw = Math.atan2(-_spawnTan.x, -_spawnTan.z);
    this.player.speed = 0;
    this.player.lateralSpeed = 0;
    this.player.yawRate = 0;
    this.player.steerValue = 0;
    this.player.brakeHoldTime = 0;
    this.player.slideFactor = 0;
    this.player.visualSlipYaw = 0;
    this.player.weightLong = 0;
    this.player.weightLat = 0;
    this.player.bodyPitch = 0;
    this.player.bodyPitchVel = 0;
    this.player.bodyRoll = 0;
    this.player.bodyRollVel = 0;
    this.player.bodyHeave = 0;
    resetAirborneState(this.player);
    resetBoostState(this.player);
    resetRecoveryState(this.player);
    this.player.t = startT;
    this.player.lateralDist = 0;
    this.player.offRoadFactor = 0;
    this.player.surfaceBlend = 0;
    this.player.surfaceType = 'asphalt';
    this.player.isOffRoad = false;
    this.player.isReversing = false;
    this.player.isWrongWay = false;
    this.player.progress = startProgress;

    this._clearSkidMarks();
    this._clearImpactSparks();
    this._resetBoostVisual();
    this._clearAllInputs();

    this.botPool.reset(this.track, Date.now());
    this.cameraRig.reset();

    // Always show player car during COUNTDOWN (chase view on the grid)
    this.playerCarMesh.visible = true;

    this.phase = 'COUNTDOWN';
    this._countdownTimer = 0;
    this._goBannerTimer = 0;
    this._raceElapsed = 0;
    this._collisionCooldown = 0;
    this._smoothedNeedleRatio = 0;

    this._syncPlayerCarTransform();
    this.cameraRig.update(0, this.player, 'chase');

    // Sync initial HUD readouts
    this._lastDisplayedKmh = 0;
    this._lastReversing = false;
    if (this.callbacks.onSpeedChange) this.callbacks.onSpeedChange(0, false);
    if (this.callbacks.onSpeedNeedle) this.callbacks.onSpeedNeedle(0);

    this._lastDisplayedLap = 1;
    if (this.callbacks.onLapChange) this.callbacks.onLapChange(1, CONFIG.totalLaps);

    this._lastDisplayedRank = this._computePlayerRank();
    if (this.callbacks.onRankChange) {
      this.callbacks.onRankChange(this._lastDisplayedRank, this._rankEntries.length);
    }

    if (this._lastWrongWay) {
      this._lastWrongWay = false;
      if (this.callbacks.onWrongWayChange) this.callbacks.onWrongWayChange(false);
    }
    this._recoveryBannerTimer = 0;
    if (this._lastRecoveryVisible) {
      this._lastRecoveryVisible = false;
      if (this.callbacks.onRecoveryChange) this.callbacks.onRecoveryChange(false);
    }

    if (this.callbacks.onCameraModeChange) {
      this.callbacks.onCameraModeChange(this.cameraRig.getMode());
    }

    this._lastCountdownStep = 3;
    if (this.callbacks.onCountdownStep) this.callbacks.onCountdownStep(3);
    if (this.callbacks.onPhaseChange) this.callbacks.onPhaseChange('COUNTDOWN');

    this._drawMinimap();
  }

  toggleCamera() {
    if (this.phase === 'FINISH') return;
    this.cameraRig.toggleMode(this.phase === 'RACE' ? this.playerCarMesh : null);
  }

  getCameraMode() {
    return this.cameraRig.getMode();
  }

  getStats() {
    return {
      fps: this._devFps,
      calls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
      mode: this.cameraRig.getMode(),
      phase: this.phase,
      trackLength: this.track.length,
    };
  }

  _initMinimap() {
    if (!this.minimapCanvas || !this.minimapCtx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, CONFIG.maxDpr);
    const w = this._mapWidth;
    const h = this._mapHeight;

    this.minimapCanvas.width = Math.round(w * dpr);
    this.minimapCanvas.height = Math.round(h * dpr);
    this.minimapCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const off = document.createElement('canvas');
    off.width = Math.round(w * dpr);
    off.height = Math.round(h * dpr);
    const octx = off.getContext('2d');
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const pts = this.track.spacedPoints;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < pts.length; i += 1) {
      const p = pts[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }

    const pad = 12;
    const spanX = Math.max(maxX - minX, 1);
    const spanZ = Math.max(maxZ - minZ, 1);
    const scale = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanZ);
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;

    this._mapScale = scale;
    this._mapOffsetX = w * 0.5 - cx * scale;
    this._mapOffsetY = h * 0.5 - cz * scale;

    octx.clearRect(0, 0, w, h);
    octx.beginPath();
    for (let i = 0; i < pts.length; i += 1) {
      const mx = pts[i].x * scale + this._mapOffsetX;
      const my = pts[i].z * scale + this._mapOffsetY;
      if (i === 0) octx.moveTo(mx, my);
      else octx.lineTo(mx, my);
    }
    octx.closePath();

    octx.lineJoin = 'round';
    octx.lineCap = 'round';
    octx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    octx.lineWidth = 4.5;
    octx.stroke();

    const sx = pts[0].x * scale + this._mapOffsetX;
    const sy = pts[0].z * scale + this._mapOffsetY;
    octx.fillStyle = '#F8C808';
    octx.beginPath();
    octx.arc(sx, sy, 2.5, 0, Math.PI * 2);
    octx.fill();

    this._minimapOffscreen = off;
  }

  _drawMinimap() {
    if (!this.minimapCtx || !this._minimapOffscreen) return;
    const ctx = this.minimapCtx;
    const w = this._mapWidth;
    const h = this._mapHeight;

    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(this._minimapOffscreen, 0, 0, w, h);

    const scale = this._mapScale;
    const ox = this._mapOffsetX;
    const oy = this._mapOffsetY;

    // Draw 4 bot dots in their car colors
    const bots = this.botPool.bots;
    for (let i = 0; i < bots.length; i += 1) {
      const bot = bots[i];
      this.track.getPointAt(bot.t, _mapPos);
      const bx = _mapPos.x * scale + ox;
      const by = _mapPos.z * scale + oy;

      ctx.beginPath();
      ctx.arc(bx, by, 3.8, 0, Math.PI * 2);
      ctx.fillStyle = bot.colorCss;
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = '#082858';
      ctx.stroke();
    }

    // Draw player dot at REAL world (x, z) clamped to minimap bounds so off-road excursions show
    const px = Math.max(5, Math.min(w - 5, this.player.x * scale + ox));
    const py = Math.max(5, Math.min(h - 5, this.player.z * scale + oy));
    ctx.beginPath();
    ctx.arc(px, py, 5.2, 0, Math.PI * 2);
    ctx.fillStyle = '#0888F8';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
  }

  /**
   * In-place insertion sort on pre-allocated 5-element `_rankEntries` array.
   * Zero per-frame allocations. Returns player's 1-based rank (1..5).
   */
  _computePlayerRank() {
    const arr = this._rankEntries;
    const n = arr.length;
    for (let i = 1; i < n; i += 1) {
      const current = arr[i];
      const prog = current.ref.progress;
      let j = i - 1;
      while (j >= 0 && arr[j].ref.progress < prog) {
        arr[j + 1] = arr[j];
        j -= 1;
      }
      arr[j + 1] = current;
    }

    for (let i = 0; i < n; i += 1) {
      if (arr[i].isPlayer) return i + 1;
    }
    return 1;
  }

  /**
   * Stage 4: Pre-allocate fixed-size 1-draw-call tire skid/turf mark ring buffer.
   * Zero per-frame heap allocations; only renders when genuine tire slip occurs.
   */
  _initSkidMarks() {
    const vertCount = MAX_SKID_QUADS * 4;
    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);
    const indices = new Uint16Array(MAX_SKID_QUADS * 6);

    for (let i = 0; i < MAX_SKID_QUADS; i += 1) {
      const v = i * 4;
      const idx = i * 6;
      indices[idx] = v;
      indices[idx + 1] = v + 2;
      indices[idx + 2] = v + 1;
      indices[idx + 3] = v + 1;
      indices[idx + 4] = v + 2;
      indices[idx + 5] = v + 3;
    }

    const geo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(positions, 3);
    const colAttr = new THREE.BufferAttribute(colors, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', posAttr);
    geo.setAttribute('color', colAttr);
    geo.setIndex(new THREE.BufferAttribute(indices, 1));

    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    this.scene.add(mesh);

    this._skidMesh = mesh;
    this._skidPositions = positions;
    this._skidColors = colors;
    this._skidHead = 0;
    this._skidActive = false;
  }

  _clearSkidMarks() {
    if (!this._skidMesh || !this._skidPositions) return;
    this._skidPositions.fill(0);
    this._skidMesh.geometry.attributes.position.needsUpdate = true;
    this._skidHead = 0;
    this._skidActive = false;
  }

  _emitSkidQuad(x0, z0, x1, z1, rx, rz, halfWidth, r, g, b) {
    const base = this._skidHead * 12;
    const pos = this._skidPositions;
    const col = this._skidColors;
    const y = 0.048;

    const hx = rx * halfWidth;
    const hz = rz * halfWidth;

    pos[base] = x0 - hx;
    pos[base + 1] = y;
    pos[base + 2] = z0 - hz;
    pos[base + 3] = x0 + hx;
    pos[base + 4] = y;
    pos[base + 5] = z0 + hz;
    pos[base + 6] = x1 - hx;
    pos[base + 7] = y;
    pos[base + 8] = z1 - hz;
    pos[base + 9] = x1 + hx;
    pos[base + 10] = y;
    pos[base + 11] = z1 + hz;

    for (let k = 0; k < 12; k += 3) {
      col[base + k] = r;
      col[base + k + 1] = g;
      col[base + k + 2] = b;
    }

    this._skidHead = (this._skidHead + 1) % MAX_SKID_QUADS;
  }

  /**
   * Emit physics-accurate rear tire skid/turf marks ONLY during genuine traction loss.
   */
  _updateSkidMarks() {
    if (!this._skidMesh) return;
    const p = this.player;
    const absSpeed = Math.abs(p.speed);
    const isGenuineSlide = !p.isAirborne && !p.onRamp && p.slideFactor > 0.22 && absSpeed > 8;

    if (!isGenuineSlide) {
      this._skidActive = false;
      return;
    }

    const visYaw = p.yaw + p.visualSlipYaw;
    const fx = -Math.sin(visYaw);
    const fz = -Math.cos(visYaw);
    const rx = Math.cos(visYaw);
    const rz = -Math.sin(visYaw);

    // Rear wheel contact points (matches carMesh.js rear wheels at z=+1.28, x=+-1.02)
    const rearX = p.x - fx * 1.28;
    const rearZ = p.z - fz * 1.28;
    const wlX = rearX - rx * 0.96;
    const wlZ = rearZ - rz * 0.96;
    const wrX = rearX + rx * 0.96;
    const wrZ = rearZ + rz * 0.96;

    if (!this._skidActive) {
      this._prevWheelLX = wlX;
      this._prevWheelLZ = wlZ;
      this._prevWheelRX = wrX;
      this._prevWheelRZ = wrZ;
      this._skidActive = true;
      return;
    }

    const dSq = (wlX - this._prevWheelLX) ** 2 + (wlZ - this._prevWheelLZ) ** 2;
    if (dSq < 0.72) return; // Distance-gated so trail density is frame-rate independent

    // Guard against huge teleport jumps
    if (dSq > 36) {
      this._prevWheelLX = wlX;
      this._prevWheelLZ = wlZ;
      this._prevWheelRX = wrX;
      this._prevWheelRZ = wrZ;
      return;
    }

    // Surface-accurate mark color & slip-scaled width
    const isGrass = p.surfaceType === 'grass';
    const r = isGrass ? 0.26 : 0.08;
    const g = isGrass ? 0.22 : 0.09;
    const b = isGrass ? 0.12 : 0.11;
    const halfW = 0.14 + 0.08 * Math.min(1, (p.slideFactor - 0.22) / 0.78);

    this._emitSkidQuad(this._prevWheelLX, this._prevWheelLZ, wlX, wlZ, rx, rz, halfW, r, g, b);
    this._emitSkidQuad(this._prevWheelRX, this._prevWheelRZ, wrX, wrZ, rx, rz, halfW, r, g, b);

    this._prevWheelLX = wlX;
    this._prevWheelLZ = wlZ;
    this._prevWheelRX = wrX;
    this._prevWheelRZ = wrZ;

    this._skidMesh.geometry.attributes.position.needsUpdate = true;
    this._skidMesh.geometry.attributes.color.needsUpdate = true;
  }

  /**
   * Stage 4: Pre-allocated fixed-size impact spark pool (0 draw calls when idle, 1 when active).
   * Zero per-frame heap allocations; brief bright arcade sparks scaled by collision tier.
   */
  _initImpactSparks() {
    const positions = new Float32Array(MAX_SPARKS * 3);
    const colors = new Float32Array(MAX_SPARKS * 3);
    const velocities = new Float32Array(MAX_SPARKS * 3);
    const life = new Float32Array(MAX_SPARKS);
    const maxLife = new Float32Array(MAX_SPARKS);

    // Park inactive particles far below ground
    for (let i = 0; i < MAX_SPARKS; i += 1) {
      positions[i * 3 + 1] = -999;
    }

    const geo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(positions, 3);
    const colAttr = new THREE.BufferAttribute(colors, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', posAttr);
    geo.setAttribute('color', colAttr);

    const mat = new THREE.PointsMaterial({
      size: 0.42,
      sizeAttenuation: true,
      vertexColors: true,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    points.visible = false;
    this.scene.add(points);

    this._sparkPoints = points;
    this._sparkPos = positions;
    this._sparkCol = colors;
    this._sparkVel = velocities;
    this._sparkLife = life;
    this._sparkMaxLife = maxLife;
    this._sparkCursor = 0;
  }

  _clearImpactSparks() {
    if (!this._sparkPoints) return;
    this._sparkLife.fill(0);
    for (let i = 0; i < MAX_SPARKS; i += 1) {
      this._sparkPos[i * 3 + 1] = -999;
    }
    this._sparkPoints.geometry.attributes.position.needsUpdate = true;
    this._sparkPoints.visible = false;
  }

  _nextSparkRand() {
    this._sparkSeed = (this._sparkSeed * 16807) % 2147483647;
    return (this._sparkSeed - 1) / 2147483646;
  }

  /**
   * Emit a controlled burst of arcade collision sparks scaled to impact tier.
   * @param {number} cx
   * @param {number} cz
   * @param {number} nx
   * @param {number} nz
   * @param {'light' | 'medium' | 'heavy'} tier
   */
  _spawnImpactSparks(cx, cz, nx, nz, tier) {
    if (!this._sparkPoints) return;
    const count = tier === 'heavy' ? 22 : tier === 'medium' ? 10 : 3;
    const baseSpeed = tier === 'heavy' ? 15.0 : tier === 'medium' ? 10.5 : 6.0;
    const baseLife = tier === 'heavy' ? 0.36 : tier === 'medium' ? 0.25 : 0.16;

    // Tangent perpendicular to contact normal
    const tx = -nz;
    const tz = nx;

    for (let k = 0; k < count; k += 1) {
      const idx = this._sparkCursor;
      this._sparkCursor = (this._sparkCursor + 1) % MAX_SPARKS;

      const r1 = this._nextSparkRand();
      const r2 = this._nextSparkRand();
      const r3 = this._nextSparkRand();

      const p3 = idx * 3;
      this._sparkPos[p3] = cx + (r1 - 0.5) * 0.4;
      this._sparkPos[p3 + 1] = 0.55 + r2 * 0.45;
      this._sparkPos[p3 + 2] = cz + (r3 - 0.5) * 0.4;

      const tanSpread = (r1 - 0.5) * 2.2;
      const normBoost = 0.45 + r2 * 0.9;
      const spd = baseSpeed * (0.65 + r3 * 0.7);
      this._sparkVel[p3] = (nx * normBoost + tx * tanSpread) * spd;
      this._sparkVel[p3 + 1] = (3.2 + r2 * 5.8) * (tier === 'heavy' ? 1.25 : 0.9);
      this._sparkVel[p3 + 2] = (nz * normBoost + tz * tanSpread) * spd;

      // White-hot core on heavy hits, bright gold/orange on medium & light
      const isCore = tier === 'heavy' && k < 7;
      this._sparkCol[p3] = 1.0;
      this._sparkCol[p3 + 1] = isCore ? 0.98 : 0.58 + r2 * 0.35;
      this._sparkCol[p3 + 2] = isCore ? 0.85 : 0.12 + r3 * 0.18;

      const lifetime = baseLife * (0.7 + r3 * 0.6);
      this._sparkLife[idx] = lifetime;
      this._sparkMaxLife[idx] = lifetime;
    }

    this._sparkPoints.visible = true;
    this._sparkPoints.geometry.attributes.position.needsUpdate = true;
    this._sparkPoints.geometry.attributes.color.needsUpdate = true;
  }

  /**
   * Stage 7: Restrained cyan-lime activation glint behind the rear bumper when a boost pad fires.
   * Reuses the pre-allocated spark pool (0 extra draw calls, 0 allocations).
   */
  _spawnBoostBurst() {
    if (!this._sparkPoints) return;
    const p = this.player;
    const fx = -Math.sin(p.yaw);
    const fz = -Math.cos(p.yaw);
    const rx = Math.cos(p.yaw);
    const rz = -Math.sin(p.yaw);
    const rearX = p.x - fx * 2.1;
    const rearZ = p.z - fz * 2.1;

    for (let k = 0; k < 8; k += 1) {
      const idx = this._sparkCursor;
      this._sparkCursor = (this._sparkCursor + 1) % MAX_SPARKS;
      const r1 = this._nextSparkRand();
      const r2 = this._nextSparkRand();
      const p3 = idx * 3;
      const side = (r1 - 0.5) * 1.4;
      this._sparkPos[p3] = rearX + rx * side;
      this._sparkPos[p3 + 1] = 0.35 + r2 * 0.35;
      this._sparkPos[p3 + 2] = rearZ + rz * side;

      const backSpd = 6 + r2 * 6;
      this._sparkVel[p3] = -fx * backSpd + rx * side * 2.0;
      this._sparkVel[p3 + 1] = 1.4 + r1 * 2.2;
      this._sparkVel[p3 + 2] = -fz * backSpd + rz * side * 2.0;

      // Electric cyan / lime-yellow arcade boost tint
      const isCyan = k % 2 === 0;
      this._sparkCol[p3] = isCyan ? 0.05 : 0.72;
      this._sparkCol[p3 + 1] = isCyan ? 0.92 : 1.0;
      this._sparkCol[p3 + 2] = isCyan ? 1.0 : 0.22;

      const life = 0.22 + r2 * 0.14;
      this._sparkLife[idx] = life;
      this._sparkMaxLife[idx] = life;
    }

    this._sparkPoints.visible = true;
    this._sparkPoints.geometry.attributes.position.needsUpdate = true;
    this._sparkPoints.geometry.attributes.color.needsUpdate = true;
  }

  _resetBoostVisual() {
    this._boostVisualAlpha = 0;
    this._boostVisualClock = 0;
    if (this._boostLinesEl) {
      this._boostLinesEl.style.opacity = '0';
      this._boostLinesEl.style.transform = 'scale(1.04)';
    }
  }

  /**
   * Stage 7: Smooth, frame-rate-independent fade-in/fade-out of peripheral speed streaks
   * strictly while boost is active (0 DOM writes when idle).
   */
  _updateBoostVisual(dt) {
    if (!this._boostLinesEl) return;
    const isBoostActive = this.phase === 'RACE' && this.player.boostTimer > 0 && !this.player.isReversing;
    const speedNorm = Math.min(1, Math.max(0, this.player.speed / (CONFIG.maxSpeed + CONFIG.player.boostSpeedBonus)));
    const targetAlpha = isBoostActive ? 0.16 + 0.30 * speedNorm : 0;

    if (targetAlpha === 0 && this._boostVisualAlpha <= 0.002) {
      if (this._boostVisualAlpha !== 0) {
        this._boostVisualAlpha = 0;
        this._boostLinesEl.style.opacity = '0';
      }
      return;
    }

    const rate = targetAlpha > this._boostVisualAlpha ? 9.5 : 5.0;
    this._boostVisualAlpha += (targetAlpha - this._boostVisualAlpha) * (1 - Math.exp(-rate * dt));
    if (targetAlpha === 0 && this._boostVisualAlpha < 0.004) {
      this._boostVisualAlpha = 0;
    }

    this._boostVisualClock += dt * 7.5;
    const pulse = 1.0 + 0.025 * Math.sin(this._boostVisualClock);
    const scale = 1.05 - 0.04 * (this._boostVisualAlpha / 0.46) * pulse;
    this._boostLinesEl.style.opacity = this._boostVisualAlpha.toFixed(3);
    this._boostLinesEl.style.transform = `scale(${scale.toFixed(4)})`;
  }

  _updateImpactSparks(dt) {
    if (!this._sparkPoints || !this._sparkPoints.visible) return;
    let aliveCount = 0;
    const gravity = 24.0;

    for (let i = 0; i < MAX_SPARKS; i += 1) {
      let rem = this._sparkLife[i];
      if (rem <= 0) continue;

      rem -= dt;
      const p3 = i * 3;
      if (rem <= 0) {
        this._sparkLife[i] = 0;
        this._sparkPos[p3 + 1] = -999;
        continue;
      }

      aliveCount += 1;
      this._sparkLife[i] = rem;
      this._sparkVel[p3 + 1] -= gravity * dt;
      this._sparkPos[p3] += this._sparkVel[p3] * dt;
      this._sparkPos[p3 + 1] = Math.max(0.06, this._sparkPos[p3 + 1] + this._sparkVel[p3 + 1] * dt);
      this._sparkPos[p3 + 2] += this._sparkVel[p3 + 2] * dt;

      // Smoothly dim color as particle ages
      const fade = rem / Math.max(0.01, this._sparkMaxLife[i]);
      this._sparkCol[p3] = fade;
      this._sparkCol[p3 + 1] *= 0.96;
      this._sparkCol[p3 + 2] *= 0.90;
    }

    if (aliveCount === 0) {
      this._sparkPoints.visible = false;
    } else {
      this._sparkPoints.geometry.attributes.position.needsUpdate = true;
      this._sparkPoints.geometry.attributes.color.needsUpdate = true;
    }
  }

  /**
   * Stage 4: Momentum-aware world-space collision resolution between player, bots, and arch pillars,
   * with intensity-scaled tiered feedback (light / medium / heavy) and anti-spam cooldown.
   */
  _checkPlayerCollisions(dt) {
    if (this._collisionCooldown > 0) {
      this._collisionCooldown = Math.max(0, this._collisionCooldown - dt);
    }

    const c = CONFIG.collision;
    let maxSeverity = 0;
    let bestX = this.player.x;
    let bestZ = this.player.z;
    let bestNx = 0;
    let bestNz = 1;

    // 1. Player vs. AI bots (skip when vertically separated by > 1.35u during jumps)
    const bots = this.botPool.bots;
    for (let i = 0; i < bots.length; i += 1) {
      const bot = bots[i];
      if (Math.abs(this.player.y - (bot.y || 0)) > 1.35) continue;
      if (resolveCircleCollision(this.player, bot.x, bot.z, bot.vx, bot.vz, c.radius, _colInfo)) {
        if (_colInfo.severity > maxSeverity) {
          maxSeverity = _colInfo.severity;
          bestX = _colInfo.contactX;
          bestZ = _colInfo.contactZ;
          bestNx = _colInfo.nx;
          bestNz = _colInfo.nz;
        }
      }
    }

    // 2. Player vs. Start/Finish arch pillars (strictly outside curb edges; skip if airborne above)
    const pillars = this.track.archPillars;
    if (pillars && this.player.y <= 1.35) {
      for (let i = 0; i < pillars.length; i += 1) {
        const pillar = pillars[i];
        if (resolveCircleCollision(this.player, pillar.x, pillar.z, 0, 0, c.pillarRadius, _colInfo)) {
          if (_colInfo.severity > maxSeverity) {
            maxSeverity = _colInfo.severity;
            bestX = _colInfo.contactX;
            bestZ = _colInfo.contactZ;
            bestNx = _colInfo.nx;
            bestNz = _colInfo.nz;
          }
        }
      }
    }

    // 3. Stage 6 ramp side/back wall impact feedback (reuses existing Stage 4 tiered shake & sparks)
    if (this.player.lastRampImpactSeverity > maxSeverity) {
      maxSeverity = this.player.lastRampImpactSeverity;
      bestX = this.player.x;
      bestZ = this.player.z;
      bestNx = -Math.sin(this.player.yaw);
      bestNz = -Math.cos(this.player.yaw);
    }

    const tier = classifyImpactTier(maxSeverity);
    if (tier !== 'none' && this._collisionCooldown <= 0) {
      if (tier === 'heavy') {
        const t = Math.min(1, (maxSeverity - c.heavyThreshold) / Math.max(0.01, 1 - c.heavyThreshold));
        const amp = c.mediumShakeAmp + (c.heavyShakeAmp - c.mediumShakeAmp) * (0.55 + 0.45 * t);
        this.cameraRig.triggerShake(amp, c.heavyShakeDuration);
        this._spawnImpactSparks(bestX, bestZ, bestNx, bestNz, 'heavy');
      } else if (tier === 'medium') {
        const t = Math.min(
          1,
          (maxSeverity - c.mediumThreshold) / Math.max(0.01, c.heavyThreshold - c.mediumThreshold),
        );
        const amp = c.mediumShakeAmp * (0.75 + 0.55 * t);
        this.cameraRig.triggerShake(amp, c.mediumShakeDuration);
        this._spawnImpactSparks(bestX, bestZ, bestNx, bestNz, 'medium');
      } else {
        // Light contact: subtle visual spark flecks only, zero camera shake
        this._spawnImpactSparks(bestX, bestZ, bestNx, bestNz, 'light');
      }
      this._collisionCooldown = c.feedbackCooldown;
    }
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
      if (event.code === 'ArrowLeft') event.preventDefault();
      this._keys.left = true;
    } else if (event.code === 'KeyD' || event.code === 'ArrowRight') {
      if (event.code === 'ArrowRight') event.preventDefault();
      this._keys.right = true;
    } else if (event.code === 'KeyW' || event.code === 'ArrowUp') {
      if (event.code === 'ArrowUp') event.preventDefault();
      this._keys.accel = true;
    } else if (event.code === 'KeyS' || event.code === 'ArrowDown') {
      if (event.code === 'ArrowDown') event.preventDefault();
      this._keys.brake = true;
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
      this._keys.left = false;
    } else if (event.code === 'KeyD' || event.code === 'ArrowRight') {
      this._keys.right = false;
    } else if (event.code === 'KeyW' || event.code === 'ArrowUp') {
      this._keys.accel = false;
    } else if (event.code === 'KeyS' || event.code === 'ArrowDown') {
      this._keys.brake = false;
    }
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

  _syncPlayerCarTransform() {
    const visualY = Math.max(0, this.player.y + this.player.bodyHeave);
    this.playerCarMesh.position.set(this.player.x, visualY, this.player.z);
    // Subtle render-only body pitch, yaw + slip angle, and roll (YXZ order; camera follows physical yaw)
    this.playerCarMesh.rotation.set(
      this.player.bodyPitch,
      this.player.yaw + this.player.visualSlipYaw,
      this.player.bodyRoll,
    );
  }

  _tick(now) {
    if (this._disposed || this._contextLost) return;

    const rawDt = (now - this._lastTime) * 0.001;
    this._lastTime = now;
    const dt = Math.min(Math.max(rawDt, 0), 0.05);

    if (this.phase === 'COUNTDOWN') {
      this._countdownTimer += dt;
      const remaining = CONFIG.countdownDuration - this._countdownTimer;

      if (remaining > 0) {
        const step = Math.ceil(remaining);
        if (step !== this._lastCountdownStep) {
          this._lastCountdownStep = step;
          if (this.callbacks.onCountdownStep) this.callbacks.onCountdownStep(step);
        }
        this.cameraRig.update(dt, this.player, 'chase');
      } else {
        this.phase = 'RACE';
        this._goBannerTimer = CONFIG.goBannerDuration;
        this._lastCountdownStep = 'GO';
        this.cameraRig.applyCarVisibility(this.playerCarMesh);
        if (this.callbacks.onCountdownStep) this.callbacks.onCountdownStep('GO');
        if (this.callbacks.onPhaseChange) this.callbacks.onPhaseChange('RACE');
      }
    } else if (this.phase === 'RACE') {
      this._raceElapsed += dt;

      if (this._goBannerTimer > 0) {
        this._goBannerTimer -= dt;
        if (this._goBannerTimer <= 0 && this._lastCountdownStep !== null) {
          this._lastCountdownStep = null;
          if (this.callbacks.onCountdownStep) this.callbacks.onCountdownStep(null);
        }
      }

      // 1. Unified shared input (keyboard OR multi-touch; left+right cancel)
      const left = this._keys.left || this._touch.left !== null;
      const right = this._keys.right || this._touch.right !== null;
      const accel = this._keys.accel || this._touch.accel !== null;
      const brake = this._keys.brake || this._touch.brake !== null;

      _frameInput.accel = accel;
      _frameInput.brake = brake;
      _frameInput.steer = (right ? 1 : 0) - (left ? 1 : 0);
      this._emitControlsVisual(left, right, accel, brake);

      // 2. Free-roam world-XZ + Stage 6 vertical/airborne + Stage 7 boost pad + off-road recovery
      const wasAirborne = this.player.isAirborne;
      const prevBoostCount = this.player.boostTriggerCount;
      const prevRecoveryCount = this.player.recoveryCount;
      stepPlayerPhysics(this.player, _frameInput, dt, this.track, _projScratch, false);

      // Controlled off-road recovery feedback (clean camera re-center + brief banner)
      if (this.player.recoveryCount > prevRecoveryCount) {
        this.cameraRig.reset();
        this.cameraRig.triggerShake(0.10, 0.16);
        this._recoveryBannerTimer = 1.15;
        if (!this._lastRecoveryVisible) {
          this._lastRecoveryVisible = true;
          if (this.callbacks.onRecoveryChange) this.callbacks.onRecoveryChange(true);
        }
      } else if (this._recoveryBannerTimer > 0) {
        this._recoveryBannerTimer = Math.max(0, this._recoveryBannerTimer - dt);
        if (this._recoveryBannerTimer === 0 && this._lastRecoveryVisible) {
          this._lastRecoveryVisible = false;
          if (this.callbacks.onRecoveryChange) this.callbacks.onRecoveryChange(false);
        }
      }

      // Restrained Stage 7 visual activation burst strictly once on boost pad trigger
      if (this.player.boostTriggerCount > prevBoostCount) {
        this._spawnBoostBurst();
      }

      // Subtle, controlled camera shake strictly on airborne-to-grounded landing transition
      if (wasAirborne && !this.player.isAirborne) {
        computeLandingShake(this.player.lastLandingImpact, _landShake);
        if (_landShake.amp > 0) {
          this.cameraRig.triggerShake(_landShake.amp, _landShake.duration);
        }
      }

      // 3. Advance spline-locked bots & check momentum-aware player collisions
      this.botPool.update(dt, this.track, this.player, true);
      this._checkPlayerCollisions(dt);

      // 4. Sync car mesh, physics-driven skid marks, impact sparks, boost streaks, and camera rig
      this._syncPlayerCarTransform();
      this._updateSkidMarks();
      this._updateImpactSparks(dt);
      this._updateBoostVisual(dt);
      this.cameraRig.update(dt, this.player);

      // 5. Speedometer (smooth needle + throttled integer KM/H & R badge)
      const absSpeed = Math.abs(this.player.speed);
      const targetRatio = Math.min(1, absSpeed / CONFIG.maxSpeed);
      const needleAlpha = 1 - Math.exp(-12 * dt);
      this._smoothedNeedleRatio += (targetRatio - this._smoothedNeedleRatio) * needleAlpha;
      if (this.callbacks.onSpeedNeedle) {
        this.callbacks.onSpeedNeedle(this._smoothedNeedleRatio);
      }

      const kmh = Math.round(absSpeed * CONFIG.speedToKmh);
      const isRev = this.player.isReversing;
      if (kmh !== this._lastDisplayedKmh || isRev !== this._lastReversing) {
        this._lastDisplayedKmh = kmh;
        this._lastReversing = isRev;
        if (this.callbacks.onSpeedChange) this.callbacks.onSpeedChange(kmh, isRev);
      }

      // 6. Lap & rank (throttled integer updates)
      const lap = Math.max(1, Math.min(CONFIG.totalLaps, Math.floor(this.player.progress) + 1));
      if (lap !== this._lastDisplayedLap) {
        this._lastDisplayedLap = lap;
        if (this.callbacks.onLapChange) this.callbacks.onLapChange(lap, CONFIG.totalLaps);
      }

      const rank = this._computePlayerRank();
      if (rank !== this._lastDisplayedRank) {
        this._lastDisplayedRank = rank;
        if (this.callbacks.onRankChange) {
          this.callbacks.onRankChange(rank, this._rankEntries.length);
        }
      }

      if (this.player.isWrongWay !== this._lastWrongWay) {
        this._lastWrongWay = this.player.isWrongWay;
        if (this.callbacks.onWrongWayChange) {
          this.callbacks.onWrongWayChange(this.player.isWrongWay);
        }
      }

      // 7. Mini-map
      this._drawMinimap();

      // 8. Check race completion (progress >= 3 on forward crossing)
      if (this.player.progress >= CONFIG.totalLaps) {
        this.phase = 'FINISH';
        this.playerCarMesh.visible = true;
        this._clearAllInputs();
        if (this._lastWrongWay) {
          this._lastWrongWay = false;
          if (this.callbacks.onWrongWayChange) this.callbacks.onWrongWayChange(false);
        }
        this._recoveryBannerTimer = 0;
        if (this._lastRecoveryVisible) {
          this._lastRecoveryVisible = false;
          if (this.callbacks.onRecoveryChange) this.callbacks.onRecoveryChange(false);
        }
        if (this._lastCountdownStep !== null) {
          this._lastCountdownStep = null;
          if (this.callbacks.onCountdownStep) this.callbacks.onCountdownStep(null);
        }
        if (this.callbacks.onPhaseChange) this.callbacks.onPhaseChange('FINISH');
        if (this.callbacks.onFinish) {
          this.callbacks.onFinish({
            rank,
            totalRacers: this._rankEntries.length,
            totalTime: this._raceElapsed,
          });
        }
      }
    } else if (this.phase === 'FINISH') {
      // Disable input & brake smoothly to a stop while orbit camera plays; bots keep driving
      _frameInput.accel = false;
      _frameInput.brake = false;
      _frameInput.steer = 0;
      stepPlayerPhysics(this.player, _frameInput, dt, this.track, _projScratch, true);

      this.botPool.update(dt, this.track, this.player, true);
      this._syncPlayerCarTransform();
      this._updateImpactSparks(dt);
      this._updateBoostVisual(dt);
      this.cameraRig.updateOrbit(dt, this.player);
    }

    // Render frame
    this.renderer.render(this.scene, this.camera);

    // Dev-only perf overlay & tuning panel telemetry update
    if (import.meta.env.DEV) {
      if (this._devTuningPanel) {
        this._devTuningPanel.update(rawDt);
      }
      if (this._devOverlay) {
        this._devFrames += 1;
        this._devFpsAccum += rawDt;
        if (this._devFpsAccum >= 0.25) {
          this._devFps = Math.round(this._devFrames / this._devFpsAccum);
          this._devFrames = 0;
          this._devFpsAccum = 0;
          if (this._devVisible) {
            const info = this.renderer.info;
            this._devOverlay.textContent =
              `FPS: ${this._devFps}  Mode: ${this.cameraRig.getMode()}\n` +
              `Calls: ${info.render.calls}  Tris: ${info.render.triangles}\n` +
              `Geo: ${info.memory.geometries}  Tex: ${info.memory.textures}`;
          }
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
    window.removeEventListener('blur', this._onClearInputs);
    document.removeEventListener('visibilitychange', this._onVisibilityChange);
    this.canvas.removeEventListener('webglcontextlost', this._onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this._onContextRestored);

    for (let i = 0; i < this._buttonCleanups.length; i += 1) {
      this._buttonCleanups[i]();
    }
    this._buttonCleanups.length = 0;

    if (this._devOverlay && this._devOverlay.parentNode) {
      this._devOverlay.parentNode.removeChild(this._devOverlay);
      this._devOverlay = null;
    }
    if (this._devTuningPanel) {
      this._devTuningPanel.dispose();
      this._devTuningPanel = null;
    }
    if (import.meta.env.DEV && window.__trackRacerDebug === this) {
      window.__trackRacerDebug = null;
    }

    this.scene.remove(this.track.group);
    this.track.dispose();

    this.scene.remove(this.playerCarMesh);
    this.playerCarMesh.geometry.dispose();

    if (this._skidMesh) {
      this.scene.remove(this._skidMesh);
      this._skidMesh.geometry.dispose();
      this._skidMesh.material.dispose();
      this._skidMesh = null;
      this._skidPositions = null;
      this._skidColors = null;
    }

    if (this._sparkPoints) {
      this.scene.remove(this._sparkPoints);
      this._sparkPoints.geometry.dispose();
      this._sparkPoints.material.dispose();
      this._sparkPoints = null;
      this._sparkPos = null;
      this._sparkCol = null;
      this._sparkVel = null;
      this._sparkLife = null;
      this._sparkMaxLife = null;
    }

    this.botPool.dispose();
    this.sharedCarMat.dispose();

    this._minimapOffscreen = null;
    this._resetBoostVisual();
    this._boostLinesEl = null;
    this.renderer.dispose();
  }
}
