import * as THREE from 'three';
import { CONFIG } from './config.js';
import { buildTrack } from './trackBuilder.js';
import { buildCarMesh } from './carMesh.js';
import { BotPool } from './bots.js';
import { CameraRig } from './cameraRig.js';
import { createPlayerState, stepPlayerPhysics } from './playerPhysics.js';
import { createDevTuningPanel } from './devTuningPanel.js';

// Module-scope pre-allocated scratch objects — zero allocations inside requestAnimationFrame
const _spawnPos = new THREE.Vector3();
const _spawnTan = new THREE.Vector3();
const _mapPos = new THREE.Vector3();
const _projScratch = { t: 0, lateralDist: 0, tanX: 0, tanZ: -1 };
const _frameInput = { accel: false, brake: false, steer: 0 };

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
    this.scene.add(this.playerCarMesh);

    this.botPool = new BotPool(this.scene, this.sharedCarMat);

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
    this.player.t = startT;
    this.player.lateralDist = 0;
    this.player.offRoadFactor = 0;
    this.player.isOffRoad = false;
    this.player.isReversing = false;
    this.player.isWrongWay = false;
    this.player.progress = startProgress;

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
   * World-space proximity check between the free-roam player car and spline-locked bots.
   */
  _checkPlayerBotCollisions(dt) {
    if (this._collisionCooldown > 0) {
      this._collisionCooldown -= dt;
      return;
    }

    const { radius, speedPenaltyFactor, pushImpulse, shakeAmp, shakeDuration, cooldown } =
      CONFIG.collision;
    const radSq = radius * radius;
    const bots = this.botPool.bots;

    for (let i = 0; i < bots.length; i += 1) {
      const bot = bots[i];
      const dx = this.player.x - bot.x;
      const dz = this.player.z - bot.z;
      const dSq = dx * dx + dz * dz;

      if (dSq < radSq) {
        const dist = Math.sqrt(dSq) || 0.001;
        const nx = dx / dist;
        const nz = dz / dist;

        // Slight 8% speed reduction + world-space radial nudge away from bot
        this.player.speed *= speedPenaltyFactor;
        this.player.vx = this.player.vx * speedPenaltyFactor + nx * pushImpulse * 4;
        this.player.vz = this.player.vz * speedPenaltyFactor + nz * pushImpulse * 4;
        this.player.x += nx * (radius - dist + 0.25);
        this.player.z += nz * (radius - dist + 0.25);

        this.cameraRig.triggerShake(shakeAmp, shakeDuration);
        this._collisionCooldown = cooldown;
        break;
      }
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
      this._keys.left = true;
    } else if (event.code === 'KeyD' || event.code === 'ArrowRight') {
      this._keys.right = true;
    } else if (event.code === 'KeyW' || event.code === 'ArrowUp') {
      this._keys.accel = true;
    } else if (event.code === 'KeyS' || event.code === 'ArrowDown') {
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
    this.playerCarMesh.position.set(this.player.x, 0, this.player.z);
    // Subtle render-only visual slip angle layered on top of physical yaw (camera follows physical yaw)
    this.playerCarMesh.rotation.set(0, this.player.yaw + this.player.visualSlipYaw, 0);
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

      // 2. Free-roam world-XZ player physics + windowed spline projection
      stepPlayerPhysics(this.player, _frameInput, dt, this.track, _projScratch, false);

      // 3. Advance spline-locked bots & check world-space player-bot contact
      this.botPool.update(dt, this.track, this.player, true);
      this._checkPlayerBotCollisions(dt);

      // 4. Sync car mesh and car-following camera rig
      this._syncPlayerCarTransform();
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

    this.botPool.dispose();
    this.sharedCarMat.dispose();

    this._minimapOffscreen = null;
    this.renderer.dispose();
  }
}
