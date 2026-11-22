import * as THREE from 'three';
import { CONFIG } from './config.js';
import { buildTrack } from './trackBuilder.js';
import { buildCarMesh } from './carMesh.js';
import { BotPool } from './bots.js';
import { CameraRig } from './cameraRig.js';

// Module-scope pre-allocated vectors — zero allocations inside requestAnimationFrame
const _carPos = new THREE.Vector3();
const _carTan = new THREE.Vector3();
const _carLat = new THREE.Vector3();
const _mapPos = new THREE.Vector3();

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
   * @param {Array<{ x: number, y?: number, z?: number }>} trackPoints
   * @param {{
   *   onPhaseChange?: (phase: 'COUNTDOWN' | 'RACE' | 'FINISH') => void,
   *   onCountdownStep?: (step: 3 | 2 | 1 | 'GO' | null) => void,
   *   onSpeedChange?: (kmh: number) => void,
   *   onLapChange?: (lap: number, totalLaps: number) => void,
   *   onRankChange?: (rank: number, totalRacers: number) => void,
   *   onSteerChange?: (dir: -1 | 0 | 1) => void,
   *   onCameraModeChange?: (mode: 'chase' | 'hood') => void,
   *   onFinish?: (result: { rank: number, totalRacers: number, totalTime: number }) => void,
   * }} [callbacks]
   */
  constructor(canvas, minimapCanvas, trackPoints, callbacks = {}) {
    this.canvas = canvas;
    this.minimapCanvas = minimapCanvas;
    this.minimapCtx = minimapCanvas ? minimapCanvas.getContext('2d') : null;
    this.callbacks = callbacks;

    this._disposed = false;
    this._contextLost = false;
    this._rafId = null;
    this._lastTime = 0;

    // Throttled HUD caches (update DOM only when integer/step changes)
    this._lastDisplayedKmh = -1;
    this._lastDisplayedLap = -1;
    this._lastDisplayedRank = -1;
    this._lastCountdownStep = null;
    this._lastSteerDir = 0;

    // Input state
    this._keyLeft = false;
    this._keyRight = false;
    this._pointerSteer = 0;
    this._activePointerId = null;

    // Race lifecycle state
    this.phase = 'COUNTDOWN';
    this._countdownTimer = 0;
    this._goBannerTimer = 0;
    this._raceElapsed = 0;
    this._collisionCooldown = 0;

    // Player driving state (monotonic progress = laps + t; negative behind start line)
    this.player = {
      progress: 0,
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

    // 7. Dev-only F3 stats overlay (tree-shaken out of production builds)
    this._devOverlay = null;
    this._devVisible = false;
    this._devFrames = 0;
    this._devFpsAccum = 0;
    this._devFps = 60;
    if (import.meta.env.DEV) {
      this._devOverlay = createDevOverlay();
      window.__trackRacerDebug = this;
    }

    // 8. Bind listeners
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

    // Initialize starting grid and enter COUNTDOWN
    this.restartRace();

    this._lastTime = performance.now();
    this._rafId = requestAnimationFrame(this._onTick);
  }

  /**
   * Reset player + bots onto the staggered starting grid on the same track and start COUNTDOWN.
   * Used both on initial race start and on "Race Again" (no track rebuild).
   */
  restartRace() {
    const { startBackOffset, rowSpacing } = CONFIG.grid;
    // Player starts in row 2 center behind the 4 bots so all opponents & start arch are visible
    const playerDistBack = startBackOffset + 2 * rowSpacing + rowSpacing * 0.25;

    this.player.progress = -(playerDistBack / this.track.length);
    this.player.t = wrapT(this.player.progress);
    this.player.lateralOffset = 0;
    this.player.speed = 0;
    this.player.steerValue = 0;
    this.player.isOffRoad = false;

    this._keyLeft = false;
    this._keyRight = false;
    this._pointerSteer = 0;
    this._activePointerId = null;
    if (this._lastSteerDir !== 0) {
      this._lastSteerDir = 0;
      if (this.callbacks.onSteerChange) this.callbacks.onSteerChange(0);
    }

    this.botPool.reset(this.track, Date.now());
    this.cameraRig.reset();

    // Always show player car during COUNTDOWN (chase view on the grid)
    this.playerCarMesh.visible = true;

    this.phase = 'COUNTDOWN';
    this._countdownTimer = 0;
    this._goBannerTimer = 0;
    this._raceElapsed = 0;
    this._collisionCooldown = 0;

    this._syncPlayerCarTransform();
    this.cameraRig.update(0, this.player, this.track, 'chase');

    // Sync initial HUD readouts
    this._lastDisplayedKmh = 0;
    if (this.callbacks.onSpeedChange) this.callbacks.onSpeedChange(0);

    this._lastDisplayedLap = 1;
    if (this.callbacks.onLapChange) this.callbacks.onLapChange(1, CONFIG.totalLaps);

    this._lastDisplayedRank = this._computePlayerRank();
    if (this.callbacks.onRankChange) {
      this.callbacks.onRankChange(this._lastDisplayedRank, this._rankEntries.length);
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

    // Compute track XZ bounds once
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

    // Pre-render track loop outline ONCE
    octx.clearRect(0, 0, w, h);
    octx.beginPath();
    for (let i = 0; i < pts.length; i += 1) {
      const mx = pts[i].x * scale + this._mapOffsetX;
      const my = pts[i].z * scale + this._mapOffsetY;
      if (i === 0) octx.moveTo(mx, my);
      else octx.lineTo(mx, my);
    }
    octx.closePath();

    // Dark road backing + crisp white outline (matches flow-4-screens.png Panel 3)
    octx.lineJoin = 'round';
    octx.lineCap = 'round';
    octx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    octx.lineWidth = 4.5;
    octx.stroke();

    // Small start-line tick at t = 0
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

    // Draw player dot larger in bright arcade blue with crisp white ring
    this.track.getPointAt(this.player.t, _mapPos);
    const px = _mapPos.x * scale + ox;
    const py = _mapPos.z * scale + oy;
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

  _checkPlayerBotCollisions(dt) {
    if (this._collisionCooldown > 0) {
      this._collisionCooldown -= dt;
      return;
    }

    const {
      longitudinalDist,
      lateralDist,
      speedPenaltyFactor,
      lateralNudge,
      shakeAmp,
      shakeDuration,
      cooldown,
    } = CONFIG.collision;

    const bots = this.botPool.bots;
    for (let i = 0; i < bots.length; i += 1) {
      const bot = bots[i];
      const deltaT = ((bot.t - this.player.t + 1.5) % 1) - 0.5;
      const longDist = Math.abs(deltaT * this.track.length);
      const latDiff = this.player.lateralOffset - bot.lateralOffset;

      if (longDist < longitudinalDist && Math.abs(latDiff) < lateralDist) {
        this.player.speed *= speedPenaltyFactor;
        const pushDir = latDiff >= 0 ? 1 : -1;
        this.player.lateralOffset = Math.max(
          -CONFIG.maxOffRoadOffset,
          Math.min(CONFIG.maxOffRoadOffset, this.player.lateralOffset + pushDir * lateralNudge),
        );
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
    if (this.phase !== 'RACE') return;
    event.preventDefault();
    this._activePointerId = event.pointerId;
    this._pointerSteer = event.clientX < window.innerWidth * 0.5 ? -1 : 1;
  }

  _handlePointerMove(event) {
    if (this.phase !== 'RACE' || event.pointerId !== this._activePointerId) return;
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
    if (this.phase !== 'RACE') return 0;
    const keyDir = (this._keyRight ? 1 : 0) - (this._keyLeft ? 1 : 0);
    if (keyDir !== 0) return keyDir;
    return this._pointerSteer;
  }

  _syncPlayerCarTransform() {
    this.track.getPointAt(this.player.t, _carPos);
    this.track.getTangentAt(this.player.t, _carTan);
    this.track.getLateralAt(this.player.t, _carLat);

    _carPos.addScaledVector(_carLat, this.player.lateralOffset);
    this.playerCarMesh.position.copy(_carPos);

    const baseYaw = Math.atan2(-_carTan.x, -_carTan.z);
    this.playerCarMesh.rotation.set(0, baseYaw - this.player.steerValue * CONFIG.carMaxYaw, 0);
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
        const step = Math.ceil(remaining); // 3, 2, 1
        if (step !== this._lastCountdownStep) {
          this._lastCountdownStep = step;
          if (this.callbacks.onCountdownStep) this.callbacks.onCountdownStep(step);
        }
        this.cameraRig.update(dt, this.player, this.track, 'chase');
      } else {
        // Launch! Transition to RACE
        this.phase = 'RACE';
        this._goBannerTimer = CONFIG.goBannerDuration;
        this._lastCountdownStep = 'GO';
        this.cameraRig.applyCarVisibility(this.playerCarMesh);
        if (this.callbacks.onCountdownStep) this.callbacks.onCountdownStep('GO');
        if (this.callbacks.onPhaseChange) this.callbacks.onPhaseChange('RACE');
      }
    } else if (this.phase === 'RACE') {
      this._raceElapsed += dt;

      // Clear "GO!" banner after brief launch flash
      if (this._goBannerTimer > 0) {
        this._goBannerTimer -= dt;
        if (this._goBannerTimer <= 0 && this._lastCountdownStep !== null) {
          this._lastCountdownStep = null;
          if (this.callbacks.onCountdownStep) this.callbacks.onCountdownStep(null);
        }
      }

      // 1. Steering input & bottom-left indicator callback
      const rawSteer = this._getRawSteerInput();
      if (rawSteer !== this._lastSteerDir) {
        this._lastSteerDir = rawSteer;
        if (this.callbacks.onSteerChange) this.callbacks.onSteerChange(rawSteer);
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

      // 3. Advance monotonic progress, wrapped t, and lateral offset
      this.player.progress += (this.player.speed * dt) / this.track.length;
      this.player.t = wrapT(this.player.progress);
      this.player.lateralOffset += this.player.steerValue * CONFIG.steerRate * dt;
      if (this.player.lateralOffset > CONFIG.maxOffRoadOffset) {
        this.player.lateralOffset = CONFIG.maxOffRoadOffset;
      } else if (this.player.lateralOffset < -CONFIG.maxOffRoadOffset) {
        this.player.lateralOffset = -CONFIG.maxOffRoadOffset;
      }

      // 4. Advance bots & check player vs bot contact
      this.botPool.update(dt, this.track, this.player, true);
      this._checkPlayerBotCollisions(dt);

      // 5. Sync car mesh and camera rig
      this._syncPlayerCarTransform();
      this.cameraRig.update(dt, this.player, this.track);

      // 6. Throttled HUD updates (integer changes only)
      const kmh = Math.round(this.player.speed * CONFIG.speedToKmh);
      if (kmh !== this._lastDisplayedKmh) {
        this._lastDisplayedKmh = kmh;
        if (this.callbacks.onSpeedChange) this.callbacks.onSpeedChange(kmh);
      }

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

      // 7. Mini-map dots
      this._drawMinimap();

      // 8. Check race completion (progress >= 3)
      if (this.player.progress >= CONFIG.totalLaps) {
        this.phase = 'FINISH';
        this.playerCarMesh.visible = true;
        if (this._lastSteerDir !== 0) {
          this._lastSteerDir = 0;
          if (this.callbacks.onSteerChange) this.callbacks.onSteerChange(0);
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
      // Player coasts down to a gentle stop; bots keep driving as ambience; camera slowly orbits
      this.player.speed = Math.max(0, this.player.speed - CONFIG.offRoadDecel * 0.8 * dt);
      this.player.steerValue *= Math.exp(-6 * dt);
      this.player.progress += (this.player.speed * dt) / this.track.length;
      this.player.t = wrapT(this.player.progress);

      this.botPool.update(dt, this.track, this.player, true);
      this._syncPlayerCarTransform();
      this.cameraRig.updateOrbit(dt, this.player, this.track);
    }

    // Render frame
    this.renderer.render(this.scene, this.camera);

    // Dev-only perf overlay update (throttled ~4x/sec)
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
            `FPS: ${this._devFps}  Mode: ${this.cameraRig.getMode()}\n` +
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
