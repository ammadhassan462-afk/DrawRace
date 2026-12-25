import * as THREE from 'three';
import { CONFIG } from './config.js';
import { buildTrack } from './trackBuilder.js';
import {
  buildSceneryColliders,
  createSceneryGroup,
  disposeSceneryColliders,
  loadSceneryAssets,
  planTrackScenery,
  resetSceneryColliders,
  resolvePlayerSceneryCollisions,
} from './sceneryBuilder.js';
import { buildCarMesh } from './carMesh.js';
import { DEFAULT_VEHICLE_ID, getVehicleById } from './vehicleCatalog.js';
import { createVehicleVisual, disposeVehicleVisual, updateVehicleWheels } from './vehicleLoader.js';
import { BotPool, applyPlayerContactToBot, normalizeDifficulty } from './bots.js';
import { CameraRig } from './cameraRig.js';
import {
  classifyImpactTier,
  computeLandingShake,
  computeSpeedometerRatio,
  createPlayerState,
  resetAirborneState,
  resetBoostState,
  resetRecoveryState,
  resolveCircleCollision,
  resolveDriveAudioInputs,
  stepPlayerPhysics,
} from './playerPhysics.js';
import {
  SMOKE_SHEET,
  computeRearTireContactPoints,
  computeRearTireWorldPos,
  computeSkidAgeAlpha,
  computeSmokeAnimFrame,
  computeSmokeAnimParams,
  computeVehicleRearTireSmokeOrigin,
  computeVehicleSkidHalfWidth,
  evaluateBoostFxState,
  evaluateBotTireScrub,
  evaluateLandingBurst,
  evaluatePlayerSkidState,
  evaluatePlayerSmokeState,
  evaluateRubberCrumbRate,
  evaluateTakeoffBurst,
} from './raceEffectsLogic.js';
import { RaceTracker, normalizeLapCount } from './raceResults.js';
import {
  computeHeadlightIntensity,
  createEnvironmentCycleFrame,
  evaluateEnvironmentCycle,
  resolveTrackEnvironment,
} from './environmentThemes.js';
import { VehicleHeadlightSystem } from './vehicleHeadlights.js';
import { createDevTuningPanel } from './devTuningPanel.js';
import {
  applyKeyDown,
  applyKeyUp,
  clearKeyboardState,
  createKeyboardState,
  resolveDriveInput,
} from './inputState.js';

let _lastAutoEnvCombo = null;
const _envCycleFrame = createEnvironmentCycleFrame();

// Module-scope pre-allocated scratch objects — zero allocations inside requestAnimationFrame
const _spawnPos = new THREE.Vector3();
const _spawnTan = new THREE.Vector3();
const _mapPos = new THREE.Vector3();
const _projScratch = { t: 0, lateralDist: 0, tanX: 0, tanZ: -1 };
const _frameInput = { left: false, right: false, accel: false, brake: false, drift: false, steer: 0 };
const _audioDriveScratch = { isAccelerating: false, isBraking: false, isBoosting: false };

// Dev-only frustum diagnostics scratch — pre-allocated, zero allocations per capture.
const _devFrustum = new THREE.Frustum();
const _devViewProj = new THREE.Matrix4();
const _devBox = new THREE.Box3();
const _devBox2 = new THREE.Box3();

// Dev-only diagnostics: captured once on setup and once on first frame.
// Populated only in development mode; zero cost in production builds.
const _devDiag = {
  captures: 0,
  maxCaptures: 2,
  rendererSize: { w: 0, h: 0 },
  rendererDpr: 0,
  glVendor: '',
  glRenderer: '',
  glVersion: '',
  cameraPos: { x: 0, y: 0, z: 0 },
  cameraFov: 0,
  cameraAspect: 0,
  cameraNear: 0,
  cameraFar: 0,
  sceneChildren: 0,
  sceneBgColor: 0,
  fogNear: 0,
  fogFar: 0,
  playerPos: { x: 0, y: 0, z: 0 },
  playerSpeed: 0,
  isMobileViewport: false,
  frustumPlayerInside: false,
  frustumRoadInside: false,
};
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
const _skidEval = { active: false, intensity: 0, alpha: 0, halfWidth: 0.14 };
const _smokeEval = { mode: 'none', intensity: 0, rate: 0 };
const _botScrubEval = { active: false, intensity: 0, emitSmoke: false };
const _boostEval = { justActivated: false, active: false, trailLength: 0, trailAlpha: 0, glowAlpha: 0 };
const _takeoffEval = { triggered: false, count: 0, intensity: 0, spread: 0 };
const _landingEval = { triggered: false, isHard: false, count: 0, intensity: 0, ringRadius: 0, outwardSpeed: 0 };
const _smokeAnimScratch = { startFrame: 0, frameRate: 24 };
const _rearTireScratch = { x: 0, y: 0, z: 0, fx: 0, fz: -1, rx: 1, rz: 0 };
const _tireContacts = { wlX: 0, wlZ: 0, wrX: 0, wrZ: 0, rx: 1, rz: 0 };
const _headlightPlayerInfo = {
  mesh: null,
  vehicleId: DEFAULT_VEHICLE_ID,
  isHoodView: false,
  onRamp: false,
  isAirborne: false,
};

const MAX_SKID_QUADS = CONFIG.fx.maxSkidQuads; // Fixed ring buffer: 1 draw call, player + bot marks
const MAX_SPARKS = CONFIG.fx.maxSparks;        // Fixed spark/boost-burst pool: 0 draw calls when idle
const MAX_SMOKE = CONFIG.fx.maxSmoke;          // Fixed unified textured smoke/dust pool: 0 draw calls when idle
const MAX_BOOST_CARS = 5;                      // 1 player + 4 bots (3 quads per car = 15 quads, 0/1 draw call)
const BOOST_QUADS_PER_CAR = 3;                 // Left streak, right streak, rear thruster glow

// Stage 4.3.1G: Module-level cached 256x256 (2x2) multi-lobe puffy rounded smoke texture (generated ONCE, 256 KB VRAM)
let _sharedPuffySmokeTex = null;

function getSharedPuffySmokeTexture() {
  if (_sharedPuffySmokeTex) return _sharedPuffySmokeTex;
  if (typeof document === 'undefined') return null;

  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  // 4 distinct asymmetric multi-lobe rounded cumulus puffs (each strictly within 58px of 64px half-tile)
  const recipes = [
    [
      [0, 2, 34, 0.78],
      [-20, 6, 28, 0.66],
      [21, 5, 27, 0.64],
      [-11, -15, 26, 0.68],
      [13, -14, 27, 0.66],
      [0, -4, 24, 0.55],
    ],
    [
      [2, 0, 33, 0.76],
      [-22, -4, 26, 0.65],
      [19, -12, 27, 0.68],
      [-12, 16, 26, 0.62],
      [16, 13, 25, 0.62],
      [-4, -18, 24, 0.60],
      [4, 4, 22, 0.52],
    ],
    [
      [-2, 3, 35, 0.80],
      [-19, -11, 26, 0.66],
      [20, -6, 26, 0.65],
      [8, -19, 24, 0.62],
      [-17, 14, 24, 0.60],
      [14, 15, 25, 0.62],
    ],
    [
      [0, -2, 33, 0.76],
      [-21, 2, 27, 0.66],
      [21, -2, 27, 0.66],
      [-13, -16, 25, 0.66],
      [12, -16, 25, 0.64],
      [0, 17, 26, 0.60],
      [-3, -5, 22, 0.50],
    ],
  ];

  for (let q = 0; q < 4; q += 1) {
    const cx = (q % 2) * 128 + 64;
    const cy = Math.floor(q / 2) * 128 + 64;
    const lobes = recipes[q];
    for (let k = 0; k < lobes.length; k += 1) {
      const [dx, dy, rad, alpha] = lobes[k];
      const lx = cx + dx;
      const ly = cy + dy;
      const g = ctx.createRadialGradient(lx, ly - rad * 0.12, rad * 0.08, lx, ly, rad);
      g.addColorStop(0, `rgba(255,255,255,${alpha.toFixed(2)})`);
      g.addColorStop(0.42, `rgba(240,244,248,${(alpha * 0.78).toFixed(2)})`);
      g.addColorStop(0.74, `rgba(222,228,236,${(alpha * 0.34).toFixed(2)})`);
      g.addColorStop(1, 'rgba(210,216,226,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(lx, ly, rad, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  _sharedPuffySmokeTex = tex;
  return tex;
}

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
    this._lastWidth = 0;
    this._lastHeight = 0;
    this._lastDpr = 0;
    this._orientationRafId = null;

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
    this._lastNeedleRatio = -1;

    // Unified shared input state: keyboard (WASD + Arrows tracked separately + Space drift) + multi-touch pointerIds
    this._keys = createKeyboardState();
    this._touch = { left: null, right: null, accel: null, brake: null };
    this._buttonCleanups = [];

    // Race lifecycle state
    this.difficulty = normalizeDifficulty(callbacks.difficulty);
    this.phase = 'COUNTDOWN';
    this._countdownTimer = 0;
    this._goBannerTimer = 0;
    this._raceElapsed = 0;
    this._collisionCooldown = 0;
    this._boostLinesEl = document.getElementById('boost-speed-lines');
    this._boostVisualAlpha = 0;
    this._boostVisualClock = 0;
    this._boostKickTimer = 0;

    // Interruption reason tracking (Set). Gameplay is paused while any reason
    // is active. Reasons: 'document-hidden', 'window-blur'. Set is zero-allocation
    // per-frame (only mutated on visibility/blur/focus events, not in _tick).
    this._interruptionReasons = new Set();

    // Free-roam player state with selected vehicle performance profile
    this._playerVehicle = getVehicleById(callbacks.vehicleId || DEFAULT_VEHICLE_ID);
    this.player = createPlayerState(this._playerVehicle.id);

    // 1. Renderer (DPR capped at 1.5, shadows disabled, Stage 4.2.6 ACES Filmic tone mapping)
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.shadowMap.enabled = false;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure =
      (CONFIG.world.lighting && CONFIG.world.lighting.toneMappingExposure) || 1.06;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, CONFIG.maxDpr));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);

    // 2. Scene, sky, atmospheric fog & Stage 4.2.6 3-light hierarchy (Key Sun + Cool Fill + Cool Rim)
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(CONFIG.world.skyColor);
    this.scene.fog = new THREE.Fog(
      CONFIG.world.skyColor,
      CONFIG.world.fogNear,
      CONFIG.world.fogFar,
    );

    const lt = CONFIG.world.lighting || {};
    const fillLight = new THREE.HemisphereLight(
      lt.fillSkyColor ?? 0x8ec5ff,
      lt.fillGroundColor ?? 0x2d4a26,
      lt.fillIntensity ?? 0.58,
    );
    const keyLight = new THREE.DirectionalLight(lt.keyColor ?? 0xfff1d6, lt.keyIntensity ?? 1.95);
    const kp = lt.keyPosition || [185, 118, 105];
    keyLight.position.set(kp[0], kp[1], kp[2]);
    keyLight.castShadow = false;

    const rimLight = new THREE.DirectionalLight(lt.rimColor ?? 0x9ad0ff, lt.rimIntensity ?? 0.34);
    const rp = lt.rimPosition || [-165, 72, -130];
    rimLight.position.set(rp[0], rp[1], rp[2]);
    rimLight.castShadow = false;

    this._lights = [fillLight, keyLight, rimLight];
    this.scene.add(fillLight, keyLight, rimLight);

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

    // 4. Procedural 3D track + Start Arch Gate + Phase 4.5.2E Dynamic Day->Sunset->Twilight->Night Cycle
    this.track = buildTrack(trackPoints);
    this.environment = resolveTrackEnvironment({
      track: this.track,
      seed: callbacks.environmentSeed ?? null,
      environment: callbacks.environment ?? 'auto',
      timeOfDay: callbacks.timeOfDay ?? 'cycle',
      previousCombo: _lastAutoEnvCombo,
    });
    if (this.environment.selection.environment === 'auto') {
      _lastAutoEnvCombo = this.environment.comboKey;
    }
    this._envCycleProgress = 0;
    this._lastAppliedCycleProgress = -1;
    this._applyEnvironment(this.environment);
    this.scene.add(this.track.group);

    // 5. Shared vertex-colored car material + merged 1-draw-call player & 4 bot cars
    const playerCosmetic = callbacks.cosmetic || null;
    this._playerColorCss = (playerCosmetic && playerCosmetic.colorCss) || '#0888F8';
    const playerBodyHex = playerCosmetic && playerCosmetic.bodyHex !== undefined
      ? playerCosmetic.bodyHex
      : CONFIG.world.playerCarColor;
    const playerStripeHex = playerCosmetic && playerCosmetic.stripeHex !== undefined
      ? playerCosmetic.stripeHex
      : null;
    const playerTintHex = playerCosmetic && playerCosmetic.tintHex !== undefined ? playerCosmetic.tintHex : null;
    this.sharedCarMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this._playerVehicleRig = createVehicleVisual(
      this._playerVehicle.id,
      null,
      playerBodyHex,
      playerStripeHex,
      playerTintHex,
      { usePlaceholder: false },
    );
    this.playerCarMesh = this._playerVehicleRig.root;
    this.cameraRig.setVehicleRig(this._playerVehicleRig);
    this.scene.add(this.playerCarMesh);

    this.botPool = new BotPool(this.scene, this.sharedCarMat);

    // 5a-0. Night Racing Headlights & Environmental Illumination (shared InstancedMesh + 1 player SpotLight, 0 shadows)
    this._headlights = new VehicleHeadlightSystem(this.scene, 1 + this.botPool.bots.length, {
      prewarmSpotLight: !!(this.environment && this.environment.isCycle),
    });
    this._headlights.setIntensity(computeHeadlightIntensity(this.environment, this._envCycleProgress));

    // 5a. Stage 4.2 / 4.2.2 / 4.2.4: Lightweight deterministic roadside scenery + roadblocks + spatial colliders
    this._scenery = null;
    this._sceneryPlan = planTrackScenery(this.track);
    this.track.roadblocks = this._sceneryPlan.roadblocks || [];
    this._sceneryColliders = buildSceneryColliders(this._sceneryPlan);
    loadSceneryAssets().then((assets) => {
      if (this._disposed || !this.scene || !this._sceneryPlan) return;
      this._scenery = createSceneryGroup(this._sceneryPlan, assets, this.environment);
      if (this.environment && this.environment.isCycle && this._scenery.setCycleState) {
        evaluateEnvironmentCycle(this.environment, this._envCycleProgress, _envCycleFrame);
        this._scenery.setCycleState(
          _envCycleFrame.lightPoolAlpha,
          _envCycleFrame.shadowOpacity,
          _envCycleFrame.bulbRgb[0],
          _envCycleFrame.bulbRgb[1],
          _envCycleFrame.bulbRgb[2],
        );
      }
      this.scene.add(this._scenery.group);
    });

    // 5b. Stage 4 / 8.3.1 / 8.6: Physics-driven 1-draw-call tire skid mark ring buffer with smooth RGBA fade
    this._skidMesh = null;
    this._skidPositions = null;
    this._skidColors = null;
    this._skidAges = null;
    this._skidBaseAlpha = null;
    this._skidHead = 0;
    this._skidActive = false;
    this._collisionScrubTimer = 0;
    this._prevWheelLX = 0;
    this._prevWheelLZ = 0;
    this._prevWheelRX = 0;
    this._prevWheelRZ = 0;
    this._prevSkidRxL = 1;
    this._prevSkidRzL = 0;
    this._prevSkidRxR = 1;
    this._prevSkidRzR = 0;
    const botCount = this.botPool.bots.length;
    this._botSkidActive = new Uint8Array(botCount);
    this._botPrevWLX = new Float32Array(botCount);
    this._botPrevWLZ = new Float32Array(botCount);
    this._botPrevWRX = new Float32Array(botCount);
    this._botPrevWRZ = new Float32Array(botCount);
    this._botPrevSkidRx = new Float32Array(botCount);
    this._botPrevSkidRz = new Float32Array(botCount);
    this._botSmokeAccum = new Float32Array(botCount);
    this._botPrevBoostCount = new Int32Array(botCount);
    this._botWasAirborne = new Uint8Array(botCount);
    this._initSkidMarks();

    // 5c. Stage 4 / 8.3.1 / 8.6: Pre-allocated 1-draw-call spark & boost-burst pool (0 draw calls when idle)
    this._sparkPoints = null;
    this._sparkTex = null;
    this._sparkPos = null;
    this._sparkCol = null;
    this._sparkVel = null;
    this._sparkLife = null;
    this._sparkMaxLife = null;
    this._sparkCursor = 0;
    this._sparkSeed = 9187;
    this._initImpactSparks();

    // 5d. Stage 8.3.1 / 8.6: Unified 1-draw-call tire-smoke, drift-smoke & surface-dust pool (0 when idle)
    this._smokePoints = null;
    this._smokeTex = null;
    this._smokePos = null;
    this._smokeCol = null;
    this._smokeSize = null;
    this._smokeAlpha = null;
    this._smokeRot = null;
    this._smokeSpin = null;
    this._smokeTile = null;
    this._smokeVel = null;
    this._smokeLife = null;
    this._smokeMaxLife = null;
    this._smokeStartSize = null;
    this._smokeEndSize = null;
    this._smokePeakAlpha = null;
    this._smokeCursor = 0;
    this._driftSmokeAccum = 0;
    this._initCollisionSmoke();

    // 5e. Stage 8.6: Pooled 1-draw-call 3D boost trail & rear energy glow (0 draw calls when idle)
    this._boostFxMesh = null;
    this._boostFxPos = null;
    this._boostFxCol = null;
    this._initBoostTrails();

    // Stage 9: Deterministic race completion, lap splits, standings & statistics tracker
    this.totalLaps = normalizeLapCount(callbacks.totalLaps);
    this.raceTracker = new RaceTracker(this.totalLaps, this.botPool.bots.length);
    this._finishBannerTimer = 0;
    this._resultsShown = false;

    // Pre-allocated ranking array (5 racers; kept for totalRacers length reference)
    this._rankEntries = [{ isPlayer: true, ref: this.player }];
    for (let i = 0; i < this.botPool.bots.length; i += 1) {
      this._rankEntries.push({ isPlayer: false, ref: this.botPool.bots[i] });
    }

    // 6. Pre-render 2D mini-map track outline ONCE onto offscreen canvas
    this._minimapOffscreen = null;
    this._mapScale = 1;
    this._mapOffsetX = 0;
    this._mapOffsetY = 0;
    this._mapWidth = 220;
    this._mapHeight = 84;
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
    this._onOrientationChange = this._handleOrientationChange.bind(this);
    this._onKeyDown = this._handleKeyDown.bind(this);
    this._onKeyUp = this._handleKeyUp.bind(this);
    this._onBlur = this._handleWindowBlur.bind(this);
    this._onFocus = this._handleWindowFocus.bind(this);
    this._onClearInputs = this._clearAllInputs.bind(this);
    this._onVisibilityChange = this._handleVisibilityChange.bind(this);
    this._onPageHide = this._handlePageHide.bind(this);
    this._onPageShow = this._handlePageShow.bind(this);
    this._onContextLost = this._handleContextLost.bind(this);
    this._onContextRestored = this._handleContextRestored.bind(this);
    this._onTick = this._tick.bind(this);

    window.addEventListener('resize', this._onResize);
    window.addEventListener('orientationchange', this._onOrientationChange);
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('blur', this._onBlur);
    window.addEventListener('focus', this._onFocus);
    document.addEventListener('visibilitychange', this._onVisibilityChange);
    window.addEventListener('pagehide', this._onPageHide);
    window.addEventListener('pageshow', this._onPageShow);
    this.canvas.addEventListener('webglcontextlost', this._onContextLost);
    this.canvas.addEventListener('webglcontextrestored', this._onContextRestored);

    this._bindTouchButton(controlButtons.btnSteerLeft, 'left');
    this._bindTouchButton(controlButtons.btnSteerRight, 'right');
    this._bindTouchButton(controlButtons.btnPedalBrake, 'brake');
    this._bindTouchButton(controlButtons.btnPedalGas, 'accel');

    // Initialize starting grid and enter COUNTDOWN
    this.restartRace();

    // Dev-only: capture renderer/camera/scene/frustum snapshot once on setup.
    this._captureDevDiagnostics();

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

  /**
   * Phase 4.5.2: One-time application of resolved environment palette & static Day/Night preset
   * onto existing scene sky, fog, 3-light rig, renderer exposure, and track road/ground materials.
   * Zero new lights, zero new textures, zero per-frame overhead.
   */
  _applyEnvironment(env) {
    if (!env || !this.scene) return;
    if (this.scene.background) {
      this.scene.background.setHex(env.skyColor);
    }
    if (this.scene.fog) {
      this.scene.fog.color.setHex(env.fogColor);
      this.scene.fog.near = env.fogNear;
      this.scene.fog.far = env.fogFar;
    }
    if (this.renderer && Number.isFinite(env.exposure)) {
      this.renderer.toneMappingExposure = env.exposure;
    }
    if (this._lights && this._lights.length >= 3 && env.lighting) {
      const [fillLight, keyLight, rimLight] = this._lights;
      const lt = env.lighting;
      fillLight.color.setHex(lt.fillSkyColor);
      fillLight.groundColor.setHex(lt.fillGroundColor);
      fillLight.intensity = lt.fillIntensity;

      keyLight.color.setHex(lt.keyColor);
      keyLight.intensity = lt.keyIntensity;
      keyLight.position.set(lt.keyPosition[0], lt.keyPosition[1], lt.keyPosition[2]);

      rimLight.color.setHex(lt.rimColor);
      rimLight.intensity = lt.rimIntensity;
      rimLight.position.set(lt.rimPosition[0], lt.rimPosition[1], lt.rimPosition[2]);
    }
    if (this.track && typeof this.track.applyEnvironment === 'function') {
      this.track.applyEnvironment(env);
    }
    if (this._headlights) {
      this._headlights.setIntensity(computeHeadlightIntensity(env, this._envCycleProgress));
    }
  }

  /**
   * Phase 4.5.2E: Zero-allocation centralized environment cycle update (Day -> Sunset -> Twilight -> Night).
   * Throttled by progress delta (0.0015) so stationary / countdown / finish frames incur 0 updates.
   */
  _updateEnvironmentCycle(progress, force = false) {
    if (!this.environment || !this.environment.isCycle || !this.scene) return;
    const p = progress < 0 ? 0 : progress > 1 ? 1 : progress;
    if (!force && Math.abs(p - this._lastAppliedCycleProgress) < 0.0015) return;
    this._lastAppliedCycleProgress = p;

    evaluateEnvironmentCycle(this.environment, p, _envCycleFrame);

    if (this.scene.background) {
      this.scene.background.setRGB(_envCycleFrame.skyRgb[0], _envCycleFrame.skyRgb[1], _envCycleFrame.skyRgb[2]);
    }
    if (this.scene.fog) {
      this.scene.fog.color.setRGB(_envCycleFrame.fogRgb[0], _envCycleFrame.fogRgb[1], _envCycleFrame.fogRgb[2]);
      this.scene.fog.near = _envCycleFrame.fogNear;
      this.scene.fog.far = _envCycleFrame.fogFar;
    }
    if (this.renderer) {
      this.renderer.toneMappingExposure = _envCycleFrame.exposure;
    }
    if (this._lights && this._lights.length >= 3) {
      const [fillLight, keyLight, rimLight] = this._lights;
      fillLight.color.setRGB(_envCycleFrame.fillSkyRgb[0], _envCycleFrame.fillSkyRgb[1], _envCycleFrame.fillSkyRgb[2]);
      fillLight.groundColor.setRGB(
        _envCycleFrame.fillGroundRgb[0],
        _envCycleFrame.fillGroundRgb[1],
        _envCycleFrame.fillGroundRgb[2],
      );
      fillLight.intensity = _envCycleFrame.fillIntensity;

      keyLight.color.setRGB(_envCycleFrame.keyRgb[0], _envCycleFrame.keyRgb[1], _envCycleFrame.keyRgb[2]);
      keyLight.intensity = _envCycleFrame.keyIntensity;
      keyLight.position.set(_envCycleFrame.keyPos[0], _envCycleFrame.keyPos[1], _envCycleFrame.keyPos[2]);

      rimLight.color.setRGB(_envCycleFrame.rimRgb[0], _envCycleFrame.rimRgb[1], _envCycleFrame.rimRgb[2]);
      rimLight.intensity = _envCycleFrame.rimIntensity;
    }
    if (this.track && typeof this.track.applyEnvironmentFrame === 'function') {
      this.track.applyEnvironmentFrame(_envCycleFrame);
    }
    if (this._scenery && typeof this._scenery.setCycleState === 'function') {
      this._scenery.setCycleState(
        _envCycleFrame.lightPoolAlpha,
        _envCycleFrame.shadowOpacity,
        _envCycleFrame.bulbRgb[0],
        _envCycleFrame.bulbRgb[1],
        _envCycleFrame.bulbRgb[2],
      );
    }
    if (this._headlights) {
      this._headlights.setIntensity(_envCycleFrame.headlightIntensity);
    }
  }

  _clearAllInputs() {
    clearKeyboardState(this._keys);
    this._touch.left = null;
    this._touch.right = null;
    this._touch.accel = null;
    this._touch.brake = null;
    this._emitControlsVisual(false, false, false, false);
  }

  /**
   * Register an interruption reason and pause gameplay. Idempotent per reason
   * (a Set). While any reason is active, _tick() skips all simulation.
   * @param {string} reason - e.g. 'document-hidden' or 'window-blur'
   */
  pause(reason) {
    if (this._disposed) return;
    this._interruptionReasons.add(reason);
    this._clearAllInputs();
    if (this.callbacks.onPause) {
      this.callbacks.onPause();
    }
  }

  /**
   * Clear an interruption reason. When the last reason clears, gameplay resumes
   * on the next _tick() frame (frame timestamp is reset to prevent dt explosion).
   * @param {string} reason - e.g. 'document-hidden' or 'window-blur'
   */
  resume(reason) {
    if (this._disposed) return;
    this._interruptionReasons.delete(reason);
    if (this._interruptionReasons.size === 0) {
      // Reset the frame timestamp so accumulated hidden-tab time never enters
      // the next physics update. Prevents vehicle teleport / timer jumps.
      this._lastTime = performance.now();
      if (this.callbacks.onResume) {
        this.callbacks.onResume();
      }
    }
  }

  /**
   * True while any interruption reason is active. Gameplay is frozen but the
   * RAF loop and renderer continue (last frame held).
   * @type {boolean}
   */
  get _isPaused() {
    return this._interruptionReasons.size > 0;
  }

  _handleVisibilityChange() {
    if (document.hidden) {
      this.pause('document-hidden');
    } else {
      this.resume('document-hidden');
    }
  }

  _handleWindowBlur() {
    this.pause('window-blur');
  }

  _handleWindowFocus() {
    this.resume('window-blur');
  }

  /**
   * PageHide fires when the browser unloads or backgrounds the page (e.g. user
   * switches apps on Android). Pause gameplay and release held inputs so nothing
   * continues invisibly while backgrounded.
   */
  _handlePageHide() {
    this.pause('pagehide');
  }

  /**
   * PageShow fires when the page becomes visible again after a pagehide.
   * Resume only if no other interruption reasons are active.
   */
  _handlePageShow() {
    this.resume('pagehide');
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
    this.player.cornerLoad = 0;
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
    this.player.finished = false;

    this._clearSkidMarks();
    this._clearImpactSparks();
    this._clearCollisionSmoke();
    this._clearBoostTrails();
    resetSceneryColliders(this._sceneryColliders, this._scenery, this._sceneryPlan);
    this._collisionScrubTimer = 0;
    this._driftSmokeAccum = 0;
    this._driftSmokeSmooth = 0;
    this._smokeActiveCount = 0;
    this._botSmokeAccum.fill(0);
    this._botPrevBoostCount.fill(0);
    if (this._botWasAirborne) this._botWasAirborne.fill(0);
    this._resetBoostVisual();
    this._clearAllInputs();
    // Release focus from any previously clicked HUD/menu button so Spacebar drift never triggers button clicks
    if (typeof document !== 'undefined' && document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    this._envCycleProgress = 0;
    this._lastAppliedCycleProgress = -1;
    if (this.environment && this.environment.isCycle) {
      this._updateEnvironmentCycle(0, true);
    }

    this.botPool.reset(this.track, Date.now(), this.difficulty, this._playerVehicle.id);
    this.raceTracker.reset(this.difficulty, this.botPool.bots);
    this.raceTracker.racers[0].progress = startProgress;
    this.raceTracker.racers[0].colorCss = this._playerColorCss;
    this._raceRunId = (this._raceRunId || 0) + 1;
    this.cameraRig.reset();

    // Always show player car during COUNTDOWN (chase view on the grid)
    this.playerCarMesh.visible = true;

    this.phase = 'COUNTDOWN';
    this._countdownTimer = 0;
    this._goBannerTimer = 0;
    this._finishBannerTimer = 0;
    this._resultsShown = false;
    this._raceElapsed = 0;
    this._collisionCooldown = 0;
    this._smoothedNeedleRatio = 0;
    this._lastNeedleRatio = -1;
    if (this.callbacks.onFinishBanner) this.callbacks.onFinishBanner(null);

    this._syncPlayerCarTransform();
    this._updateVehicleHeadlights();
    this.cameraRig.update(0, this.player, 'chase');

    // Sync initial HUD readouts
    this._lastDisplayedKmh = 0;
    this._lastReversing = false;
    if (this.callbacks.onSpeedChange) this.callbacks.onSpeedChange(0, false);
    if (this.callbacks.onSpeedNeedle) this.callbacks.onSpeedNeedle(0);

    this._lastDisplayedLap = 1;
    if (this.callbacks.onLapChange) this.callbacks.onLapChange(1, this.totalLaps);

    this._lastDisplayedRank = this.raceTracker.getPlayerRank();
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
    this._updateVehicleHeadlights();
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
    octx.strokeStyle = 'rgba(6, 12, 28, 0.88)';
    octx.lineWidth = 8.5;
    octx.stroke();

    octx.strokeStyle = 'rgba(244, 248, 255, 0.94)';
    octx.lineWidth = 4.5;
    octx.stroke();

    const sx = pts[0].x * scale + this._mapOffsetX;
    const sy = pts[0].z * scale + this._mapOffsetY;
    octx.fillStyle = '#F8C808';
    octx.strokeStyle = '#081226';
    octx.lineWidth = 1.5;
    octx.beginPath();
    octx.arc(sx, sy, 3.6, 0, Math.PI * 2);
    octx.fill();
    octx.stroke();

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

    // Draw 4 bot dots in their car colors using already-computed world (x, z) (zero spline queries)
    const bots = this.botPool.bots;
    for (let i = 0; i < bots.length; i += 1) {
      const bot = bots[i];
      const bx = Math.max(6, Math.min(w - 6, bot.x * scale + ox));
      const by = Math.max(6, Math.min(h - 6, bot.z * scale + oy));

      ctx.beginPath();
      ctx.arc(bx, by, 4.1, 0, Math.PI * 2);
      ctx.fillStyle = bot.colorCss;
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = '#081226';
      ctx.stroke();
    }

    // Draw player dot at REAL world (x, z) clamped to minimap bounds so off-road excursions show
    const px = Math.max(6, Math.min(w - 6, this.player.x * scale + ox));
    const py = Math.max(6, Math.min(h - 6, this.player.z * scale + oy));
    ctx.beginPath();
    ctx.arc(px, py, 5.8, 0, Math.PI * 2);
    ctx.fillStyle = this._playerColorCss || '#0888F8';
    ctx.fill();
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
  }

  /**
   * Stage 4 / 8.6 / 12: Pre-allocate fixed-size 0/1-draw-call tire skid mark ring buffer
   * with 4-component RGBA vertex colors for smooth per-quad opacity scaling and gentle fade-out.
   * Hidden (0 draw calls) when no skid quads are active; zero per-frame heap allocations.
   */
  _initSkidMarks() {
    const vertCount = MAX_SKID_QUADS * 4;
    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 4);
    const indices = new Uint16Array(MAX_SKID_QUADS * 6);

    for (let i = 0; i < MAX_SKID_QUADS; i += 1) {
      const v = i * 4;
      const idx = i * 6;
      // Stage 4.3.1B: Upward (+Y) CCW winding for forward motion so marks are never backface-culled
      indices[idx] = v;
      indices[idx + 1] = v + 1;
      indices[idx + 2] = v + 2;
      indices[idx + 3] = v + 1;
      indices[idx + 4] = v + 3;
      indices[idx + 5] = v + 2;
    }

    const geo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(positions, 3);
    const colAttr = new THREE.BufferAttribute(colors, 4);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', posAttr);
    geo.setAttribute('color', colAttr);
    geo.setIndex(new THREE.BufferAttribute(indices, 1));

    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 1.0,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.visible = false;
    this.scene.add(mesh);

    this._skidMesh = mesh;
    this._skidPositions = positions;
    this._skidColors = colors;
    this._skidAges = new Float32Array(MAX_SKID_QUADS);
    this._skidBaseAlpha = new Float32Array(MAX_SKID_QUADS);
    this._skidHead = 0;
    this._skidActive = false;
  }

  _clearSkidMarks() {
    if (!this._skidMesh || !this._skidPositions) return;
    this._skidPositions.fill(0);
    if (this._skidColors) this._skidColors.fill(0);
    if (this._skidAges) this._skidAges.fill(0);
    if (this._skidBaseAlpha) this._skidBaseAlpha.fill(0);
    this._skidMesh.geometry.attributes.position.needsUpdate = true;
    this._skidMesh.geometry.attributes.color.needsUpdate = true;
    this._skidMesh.visible = false;
    this._skidHead = 0;
    this._skidActive = false;
    if (this._botSkidActive) this._botSkidActive.fill(0);
  }

  _emitSkidQuad(x0, z0, x1, z1, rx0, rz0, rx1, rz1, halfWidth, r, g, b, alpha, startAlpha = alpha) {
    const idx = this._skidHead;
    const pBase = idx * 12;
    const cBase = idx * 16;
    const pos = this._skidPositions;
    const col = this._skidColors;
    const y = 0.045;

    const hx0 = rx0 * halfWidth;
    const hz0 = rz0 * halfWidth;
    const hx1 = rx1 * halfWidth;
    const hz1 = rz1 * halfWidth;

    pos[pBase] = x0 - hx0;
    pos[pBase + 1] = y;
    pos[pBase + 2] = z0 - hz0;
    pos[pBase + 3] = x0 + hx0;
    pos[pBase + 4] = y;
    pos[pBase + 5] = z0 + hz0;
    pos[pBase + 6] = x1 - hx1;
    pos[pBase + 7] = y;
    pos[pBase + 8] = z1 - hz1;
    pos[pBase + 9] = x1 + hx1;
    pos[pBase + 10] = y;
    pos[pBase + 11] = z1 + hz1;

    // Taper leading edge smoothly from startAlpha -> alpha to eliminate hard rectangular start caps
    col[cBase] = r; col[cBase + 1] = g; col[cBase + 2] = b; col[cBase + 3] = startAlpha;
    col[cBase + 4] = r; col[cBase + 5] = g; col[cBase + 6] = b; col[cBase + 7] = startAlpha;
    col[cBase + 8] = r; col[cBase + 9] = g; col[cBase + 10] = b; col[cBase + 11] = alpha;
    col[cBase + 12] = r; col[cBase + 13] = g; col[cBase + 14] = b; col[cBase + 15] = alpha;

    if (this._skidAges) {
      this._skidAges[idx] = CONFIG.fx.skidMaxAge || CONFIG.collision.skidMaxAge || 11.5;
    }
    if (this._skidBaseAlpha) {
      this._skidBaseAlpha[idx] = alpha;
    }
    this._skidHead = (idx + 1) % MAX_SKID_QUADS;
  }

  /**
   * Stage 8.6: Emit physics-accurate rear tire skid marks for player (drifting, heavy braking,
   * collision scrub) and bots (genuine high-G cornering or lateral bump scrub), with smooth
   * per-quad opacity fading over time. Zero allocations.
   */
  _updateSkidMarks(dt = 1 / 60) {
    if (!this._skidMesh) return;

    let posDirty = false;
    let colDirty = false;
    let aliveQuads = 0;

    // 1. Age & smoothly fade expired skid quads in the ring buffer (skip entirely when hidden/empty)
    if (this._skidMesh.visible && this._skidAges && dt > 0) {
      const pos = this._skidPositions;
      const col = this._skidColors;
      const baseAlphas = this._skidBaseAlpha;
      const fadeWin = CONFIG.fx.skidFadeWindow || 2.8;
      for (let i = 0; i < MAX_SKID_QUADS; i += 1) {
        const rem = this._skidAges[i];
        if (rem <= 0) continue;
        const nextRem = rem - dt;
        if (nextRem <= 0) {
          this._skidAges[i] = 0;
          baseAlphas[i] = 0;
          const pBase = i * 12;
          for (let k = 0; k < 12; k += 1) pos[pBase + k] = 0;
          const cBase = i * 16;
          col[cBase + 3] = 0;
          col[cBase + 7] = 0;
          col[cBase + 11] = 0;
          col[cBase + 15] = 0;
          posDirty = true;
          colDirty = true;
        } else {
          aliveQuads += 1;
          this._skidAges[i] = nextRem;
          if (nextRem < fadeWin) {
            const fadedA = computeSkidAgeAlpha(baseAlphas[i], nextRem, fadeWin);
            const cBase = i * 16;
            col[cBase + 3] = fadedA;
            col[cBase + 7] = fadedA;
            col[cBase + 11] = fadedA;
            col[cBase + 15] = fadedA;
            colDirty = true;
          }
        }
      }
    }

    if (this._collisionScrubTimer > 0) {
      this._collisionScrubTimer = Math.max(0, this._collisionScrubTimer - dt);
    }

    // 2. Player rear tire skid marks (pure evaluator handles airborne/ramp/grass/normal exclusion)
    const p = this.player;
    evaluatePlayerSkidState(p, this._collisionScrubTimer, _skidEval);

    if (!_skidEval.active) {
      this._skidActive = false;
    } else {
      const visYaw = p.yaw + p.visualSlipYaw;
      const rearWheels = this._playerVehicleRig ? this._playerVehicleRig.rearWheels : null;
      computeRearTireContactPoints(p.x, p.z, visYaw, rearWheels, _tireContacts);
      const { wlX, wlZ, wrX, wrZ, rx, rz } = _tireContacts;

      if (!this._skidActive) {
        this._prevWheelLX = wlX;
        this._prevWheelLZ = wlZ;
        this._prevWheelRX = wrX;
        this._prevWheelRZ = wrZ;
        this._prevSkidRxL = rx;
        this._prevSkidRzL = rz;
        this._prevSkidRxR = rx;
        this._prevSkidRzR = rz;
        this._prevSkidAlpha = 0;
        this._skidActive = true;
      } else {
        const segDxL = wlX - this._prevWheelLX;
        const segDzL = wlZ - this._prevWheelLZ;
        const segDxR = wrX - this._prevWheelRX;
        const segDzR = wrZ - this._prevWheelRZ;
        const dSqL = segDxL * segDxL + segDzL * segDzL;
        const dSqR = segDxR * segDxR + segDzR * segDzR;
        const maxDSq = dSqL > dSqR ? dSqL : dSqR;
        if (maxDSq > 36) {
          // Guard against recovery/restart teleport jumps
          this._prevWheelLX = wlX;
          this._prevWheelLZ = wlZ;
          this._prevWheelRX = wrX;
          this._prevWheelRZ = wrZ;
          this._prevSkidRxL = rx;
          this._prevSkidRzL = rz;
          this._prevSkidRxR = rx;
          this._prevSkidRzR = rz;
          this._prevSkidAlpha = 0;
        } else if (maxDSq >= 0.42) {
          // Independent left & right path-perpendicular dark rubber ribbons matched to actual rear tires
          let pxL = rx;
          let pzL = rz;
          if (dSqL > 1e-4) {
            const invL = 1 / Math.sqrt(dSqL);
            pxL = -segDzL * invL;
            pzL = segDxL * invL;
            if (pxL * rx + pzL * rz < 0) {
              pxL = -pxL;
              pzL = -pzL;
            }
          }
          let pxR = rx;
          let pzR = rz;
          if (dSqR > 1e-4) {
            const invR = 1 / Math.sqrt(dSqR);
            pxR = -segDzR * invR;
            pzR = segDxR * invR;
            if (pxR * rx + pzR * rz < 0) {
              pxR = -pxR;
              pzR = -pzR;
            }
          }
          const halfW = computeVehicleSkidHalfWidth(rearWheels, _skidEval.intensity);
          const isCurb = p.surfaceType === 'curb';
          const r = isCurb ? 0.068 : 0.028;
          const g = isCurb ? 0.068 : 0.028;
          const b = isCurb ? 0.078 : 0.034;
          const startA = this._prevSkidAlpha ?? 0;

          if (dSqL >= 0.06) {
            this._emitSkidQuad(
              this._prevWheelLX,
              this._prevWheelLZ,
              wlX,
              wlZ,
              this._prevSkidRxL,
              this._prevSkidRzL,
              pxL,
              pzL,
              halfW,
              r,
              g,
              b,
              _skidEval.alpha,
              startA,
            );
          }
          if (dSqR >= 0.06) {
            this._emitSkidQuad(
              this._prevWheelRX,
              this._prevWheelRZ,
              wrX,
              wrZ,
              this._prevSkidRxR,
              this._prevSkidRzR,
              pxR,
              pzR,
              halfW,
              r,
              g,
              b,
              _skidEval.alpha,
              startA,
            );
          }

          this._prevWheelLX = wlX;
          this._prevWheelLZ = wlZ;
          this._prevWheelRX = wrX;
          this._prevWheelRZ = wrZ;
          this._prevSkidRxL = pxL;
          this._prevSkidRzL = pzL;
          this._prevSkidRxR = pxR;
          this._prevSkidRzR = pzR;
          this._prevSkidAlpha = _skidEval.alpha;
          posDirty = true;
          colDirty = true;
        }
      }
    }

    // 3. Nearby AI bots: subtle rear tire marks ONLY during genuine cornering scrub or lateral bump
    const bots = this.botPool.bots;
    const maxBotDistSq = 115 * 115;
    for (let i = 0; i < bots.length; i += 1) {
      const bot = bots[i];
      const dx = bot.x - p.x;
      const dz = bot.z - p.z;
      if (dx * dx + dz * dz > maxBotDistSq) {
        this._botSkidActive[i] = 0;
        continue;
      }
      const absCurv = Math.abs(this.track.getCurvatureAt(bot.t));
      evaluateBotTireScrub(bot, absCurv, _botScrubEval);
      if (!_botScrubEval.active) {
        this._botSkidActive[i] = 0;
        continue;
      }

      const bYaw = bot.mesh.rotation.y;
      const botRearWheels = bot.vehicleRig ? bot.vehicleRig.rearWheels : null;
      computeRearTireContactPoints(bot.x, bot.z, bYaw, botRearWheels, _tireContacts);
      const { wlX, wlZ, wrX, wrZ, rx, rz } = _tireContacts;

      if (!this._botSkidActive[i]) {
        this._botPrevWLX[i] = wlX;
        this._botPrevWLZ[i] = wlZ;
        this._botPrevWRX[i] = wrX;
        this._botPrevWRZ[i] = wrZ;
        this._botPrevSkidRx[i] = rx;
        this._botPrevSkidRz[i] = rz;
        this._botSkidActive[i] = 1;
        continue;
      }

      const dSq = (wlX - this._botPrevWLX[i]) ** 2 + (wlZ - this._botPrevWLZ[i]) ** 2;
      if (dSq > 36) {
        this._botPrevWLX[i] = wlX;
        this._botPrevWLZ[i] = wlZ;
        this._botPrevWRX[i] = wrX;
        this._botPrevWRZ[i] = wrZ;
        this._botPrevSkidRx[i] = rx;
        this._botPrevSkidRz[i] = rz;
        continue;
      }
      if (dSq < 0.78) continue;

      const alpha = Math.min(0.54, (0.24 + 0.30 * _botScrubEval.intensity) * (CONFIG.fx.skidIntensity ?? 1.0));
      const halfW = computeVehicleSkidHalfWidth(botRearWheels, _botScrubEval.intensity);
      this._emitSkidQuad(
        this._botPrevWLX[i],
        this._botPrevWLZ[i],
        wlX,
        wlZ,
        this._botPrevSkidRx[i],
        this._botPrevSkidRz[i],
        rx,
        rz,
        halfW,
        0.055,
        0.055,
        0.065,
        alpha,
      );
      this._emitSkidQuad(
        this._botPrevWRX[i],
        this._botPrevWRZ[i],
        wrX,
        wrZ,
        this._botPrevSkidRx[i],
        this._botPrevSkidRz[i],
        rx,
        rz,
        halfW,
        0.055,
        0.055,
        0.065,
        alpha,
      );
      this._botPrevWLX[i] = wlX;
      this._botPrevWLZ[i] = wlZ;
      this._botPrevWRX[i] = wrX;
      this._botPrevWRZ[i] = wrZ;
      this._botPrevSkidRx[i] = rx;
      this._botPrevSkidRz[i] = rz;
      posDirty = true;
      colDirty = true;
    }

    this._skidMesh.visible = aliveQuads > 0 || posDirty;
    if (posDirty) this._skidMesh.geometry.attributes.position.needsUpdate = true;
    if (colDirty) this._skidMesh.geometry.attributes.color.needsUpdate = true;
  }

  /**
   * Stage 4 / 8.6: Pre-allocated fixed-size impact spark & boost-burst pool (0 draw calls when idle).
   * Soft glowing radial spark texture eliminates harsh square GL points; zero per-frame allocations.
   */
  _initImpactSparks() {
    const texSize = 32;
    const c = document.createElement('canvas');
    c.width = texSize;
    c.height = texSize;
    const ctx = c.getContext('2d');
    const grad = ctx.createRadialGradient(texSize * 0.5, texSize * 0.5, 1, texSize * 0.5, texSize * 0.5, texSize * 0.48);
    grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
    grad.addColorStop(0.38, 'rgba(255, 245, 220, 0.85)');
    grad.addColorStop(1, 'rgba(255, 220, 160, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, texSize, texSize);
    const sparkTex = new THREE.CanvasTexture(c);
    sparkTex.colorSpace = THREE.SRGBColorSpace;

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
      size: 0.54,
      sizeAttenuation: true,
      map: sparkTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    points.visible = false;
    this.scene.add(points);

    this._sparkPoints = points;
    this._sparkTex = sparkTex;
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
    const fxScale = Math.max(0, CONFIG.collision.feedbackIntensity ?? 1.0);
    if (fxScale <= 0.05) return;
    const baseCount = tier === 'heavy' ? 24 : tier === 'medium' ? 12 : 4;
    const count = Math.min(28, Math.max(2, Math.round(baseCount * fxScale)));
    const baseSpeed = tier === 'heavy' ? 15.5 : tier === 'medium' ? 11.0 : 6.2;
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
   * Stage 7 / 8.6: Directional cyan-lime activation burst behind the rear bumper when a boost pad fires.
   * Edge-triggered once per activation for both player and nearby bots; reuses spark pool (0 extra draw calls).
   */
  _spawnBoostBurst(x = this.player.x, y = this.player.y || 0, z = this.player.z, yaw = this.player.yaw, isBot = false) {
    if (!this._sparkPoints) return;
    const fxScale = Math.max(0, CONFIG.fx.boostTrailIntensity ?? 1.0);
    if (fxScale <= 0.05) return;

    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const rearX = x - fx * 2.15;
    const rearZ = z - fz * 2.15;
    const count = isBot ? 10 : Math.min(20, Math.max(8, Math.round(16 * fxScale)));

    for (let k = 0; k < count; k += 1) {
      const idx = this._sparkCursor;
      this._sparkCursor = (this._sparkCursor + 1) % MAX_SPARKS;
      const r1 = this._nextSparkRand();
      const r2 = this._nextSparkRand();
      const r3 = this._nextSparkRand();
      const p3 = idx * 3;
      const exhaustSide = (k % 2 === 0 ? -0.58 : 0.58) + (r1 - 0.5) * 0.45;
      this._sparkPos[p3] = rearX + rx * exhaustSide;
      this._sparkPos[p3 + 1] = y + 0.34 + r2 * 0.36;
      this._sparkPos[p3 + 2] = rearZ + rz * exhaustSide;

      const backSpd = (10 + r2 * 11) * (isBot ? 0.85 : 1.0);
      this._sparkVel[p3] = -fx * backSpd + rx * exhaustSide * 2.4;
      this._sparkVel[p3 + 1] = 1.6 + r1 * 2.6;
      this._sparkVel[p3 + 2] = -fz * backSpd + rz * exhaustSide * 2.4;

      // Electric cyan / bright white-cyan core / lime-yellow arcade boost tint
      const isCore = !isBot && k < 4;
      const isCyan = k % 2 === 0;
      this._sparkCol[p3] = isCore ? 0.85 : isCyan ? 0.06 : 0.72;
      this._sparkCol[p3 + 1] = isCore ? 1.0 : isCyan ? 0.94 : 1.0;
      this._sparkCol[p3 + 2] = isCore ? 1.0 : isCyan ? 1.0 : 0.24;

      const life = (isBot ? 0.20 : 0.26) + r3 * 0.14;
      this._sparkLife[idx] = life;
      this._sparkMaxLife[idx] = life;
    }

    if (!isBot) {
      this._boostKickTimer = 0.24;
    }

    this._sparkPoints.visible = true;
    this._sparkPoints.geometry.attributes.position.needsUpdate = true;
    this._sparkPoints.geometry.attributes.color.needsUpdate = true;
  }

  _resetBoostVisual() {
    this._boostVisualAlpha = 0;
    this._boostVisualClock = 0;
    this._boostKickTimer = 0;
    if (this._boostLinesEl) {
      this._boostLinesEl.style.opacity = '0';
      this._boostLinesEl.style.transform = 'scale(1.04)';
    }
  }

  /**
   * Stage 7 / 8.6: Smooth, frame-rate-independent peripheral speed lines:
   * - Clear cyan/lime surge while boost is active (plus brief initial activation kick)
   * - Ultra-subtle peripheral cue near top speed (>88% maxSpeed) without obscuring the road
   * Zero DOM writes when idle.
   */
  _updateBoostVisual(dt) {
    if (!this._boostLinesEl) return;
    if (this._boostKickTimer > 0) {
      this._boostKickTimer = Math.max(0, this._boostKickTimer - dt);
    }

    const isRace = this.phase === 'RACE' && !this.player.isReversing;
    const isBoostActive = isRace && this.player.boostTimer > 0;
    const speedNorm = Math.min(1, Math.max(0, this.player.speed / (CONFIG.maxSpeed + CONFIG.player.boostSpeedBonus)));
    let targetAlpha = 0;
    if (isBoostActive) {
      const kick = this._boostKickTimer > 0 ? (this._boostKickTimer / 0.24) * 0.12 : 0;
      targetAlpha = Math.min(0.46, (0.20 + 0.24 * speedNorm + kick) * Math.min(1.2, CONFIG.fx.boostTrailIntensity ?? 1.0));
    } else if (isRace && this.player.speed > CONFIG.maxSpeed * 0.88) {
      const hiNorm = Math.min(1, (this.player.speed - CONFIG.maxSpeed * 0.88) / (CONFIG.maxSpeed * 0.14));
      targetAlpha = hiNorm * (CONFIG.fx.highSpeedLinesMax ?? 0.08);
    }

    if (targetAlpha === 0 && this._boostVisualAlpha <= 0.002) {
      if (this._boostVisualAlpha !== 0) {
        this._boostVisualAlpha = 0;
        this._boostLinesEl.style.opacity = '0';
      }
      return;
    }

    const rate = targetAlpha > this._boostVisualAlpha ? 10.5 : 5.5;
    this._boostVisualAlpha += (targetAlpha - this._boostVisualAlpha) * (1 - Math.exp(-rate * dt));
    if (targetAlpha === 0 && this._boostVisualAlpha < 0.004) {
      this._boostVisualAlpha = 0;
    }

    this._boostVisualClock += dt * (isBoostActive ? 8.5 : 5.0);
    const pulse = 1.0 + 0.025 * Math.sin(this._boostVisualClock);
    const scale = 1.05 - 0.045 * (this._boostVisualAlpha / 0.46) * pulse;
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
   * Stage 8.3.1 / 8.6 / 4.3.1 / 4.3.1B: Unified pre-allocated 1-draw-call textured smoke & dust pool
   * (0 draw calls when idle). Uses a cached 256x256 2x2 Kenney CC0 smoke sprite atlas (4 organic
   * cloud variations) with procedural fallback, per-particle tile UV selection (aTile), rotation (aRot),
   * expanding size (aSize), and non-double-attenuated alpha dissipation (aAlpha).
   */
  _initCollisionSmoke() {
    // Stage 4.3.1G: Shared module-cached 256x256 (2x2) multi-lobe puffy rounded smoke texture (256 KB VRAM)
    const activeTex = getSharedPuffySmokeTexture();

    const positions = new Float32Array(MAX_SMOKE * 3);
    const colors = new Float32Array(MAX_SMOKE * 3);
    const sizes = new Float32Array(MAX_SMOKE);
    const alphas = new Float32Array(MAX_SMOKE);
    const rotations = new Float32Array(MAX_SMOKE);
    const spins = new Float32Array(MAX_SMOKE);
    const tiles = new Float32Array(MAX_SMOKE);
    const velocities = new Float32Array(MAX_SMOKE * 3);
    const life = new Float32Array(MAX_SMOKE);
    const maxLife = new Float32Array(MAX_SMOKE);
    const startSize = new Float32Array(MAX_SMOKE);
    const endSize = new Float32Array(MAX_SMOKE);
    const peakAlpha = new Float32Array(MAX_SMOKE);

    for (let i = 0; i < MAX_SMOKE; i += 1) {
      positions[i * 3 + 1] = -999;
    }

    const geo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(positions, 3);
    const colAttr = new THREE.BufferAttribute(colors, 3);
    const sizeAttr = new THREE.BufferAttribute(sizes, 1);
    const alphaAttr = new THREE.BufferAttribute(alphas, 1);
    const rotAttr = new THREE.BufferAttribute(rotations, 1);
    const tileAttr = new THREE.BufferAttribute(tiles, 1);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    sizeAttr.setUsage(THREE.DynamicDrawUsage);
    alphaAttr.setUsage(THREE.DynamicDrawUsage);
    rotAttr.setUsage(THREE.DynamicDrawUsage);
    tileAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', posAttr);
    geo.setAttribute('color', colAttr);
    geo.setAttribute('aSize', sizeAttr);
    geo.setAttribute('aAlpha', alphaAttr);
    geo.setAttribute('aRot', rotAttr);
    geo.setAttribute('aTile', tileAttr);

    const pixelScale = Math.min(window.devicePixelRatio || 1, CONFIG.maxDpr) * Math.max(300, window.innerHeight) * 0.58;
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: activeTex },
        uScale: { value: pixelScale },
      },
      vertexShader: [
        'attribute float aSize;',
        'attribute float aAlpha;',
        'attribute float aRot;',
        'attribute float aTile;',
        'varying vec3 vColor;',
        'varying float vAlpha;',
        'varying float vRot;',
        'varying float vTile;',
        'uniform float uScale;',
        'void main() {',
        '  vColor = color;',
        '  vAlpha = aAlpha;',
        '  vRot = aRot;',
        '  vTile = aTile;',
        '  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);',
        '  gl_PointSize = clamp(aSize * (uScale / max(1.0, -mvPos.z)), 1.0, 148.0);',
        '  gl_Position = projectionMatrix * mvPos;',
        '}',
      ].join('\n'),
      fragmentShader: [
        'uniform sampler2D uMap;',
        'varying vec3 vColor;',
        'varying float vAlpha;',
        'varying float vRot;',
        'varying float vTile;',
        'void main() {',
        '  vec2 uv = gl_PointCoord - 0.5;',
        '  float cs = cos(vRot);',
        '  float sn = sin(vRot);',
        '  vec2 ruv = vec2(uv.x * cs - uv.y * sn, uv.x * sn + uv.y * cs);',
        '  if (vTile < -0.5) {',
        '    // Stage 4.3.1F: Tiny dark flicked rubber crumb (reuses smoke pool, +0 draw calls)',
        '    float cd = length(vec2(ruv.x * 1.15, ruv.y * 1.48));',
        '    if (cd > 0.44) discard;',
        '    float ca = smoothstep(0.44, 0.22, cd) * vAlpha;',
        '    if (ca < 0.01) discard;',
        '    gl_FragColor = vec4(vColor, ca);',
        '    return;',
        '  }',
        '  // Stage 4.3.1G: Rounded multi-lobe puffy smoke cloud from shared 2x2 procedural atlas',
        '  vec2 cellUv = ruv + 0.5;',
        '  if (cellUv.x < 0.02 || cellUv.x > 0.98 || cellUv.y < 0.02 || cellUv.y > 0.98) discard;',
        '  float tile = floor(mod(max(0.0, vTile), 4.0));',
        '  vec2 tileOffset = vec2(mod(tile, 2.0), floor(tile * 0.5)) * 0.5;',
        '  vec2 atlasUv = tileOffset + cellUv * 0.5;',
        '  vec4 texel = texture2D(uMap, atlasUv);',
        '  float puffA = clamp(pow(texel.a, 0.85) * 1.18, 0.0, 1.0);',
        '  float a = clamp(puffA * vAlpha, 0.0, 0.86);',
        '  if (a < 0.01) discard;',
        '  // Subtle top-lit 3D cloud volume gradient (brighter rounded crown, softer shaded underside)',
        '  float shade = mix(0.86, 1.07, 1.0 - gl_PointCoord.y);',
        '  gl_FragColor = vec4(texel.rgb * vColor * shade, a);',
        '}',
      ].join('\n'),
      vertexColors: true,
      transparent: true,
      depthWrite: false,
    });

    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    points.visible = false;
    this.scene.add(points);

    this._smokePoints = points;
    this._smokeTex = null; // Module-cached _sharedPuffySmokeTex is reused across tracks (never disposed per track)
    this._smokePos = positions;
    this._smokeCol = colors;
    this._smokeSize = sizes;
    this._smokeAlpha = alphas;
    this._smokeRot = rotations;
    this._smokeSpin = spins;
    this._smokeTile = tiles;
    this._smokeFrameStart = new Float32Array(MAX_SMOKE);
    this._smokeFrameRate = new Float32Array(MAX_SMOKE);
    this._smokeFlip = new Uint8Array(MAX_SMOKE);
    this._smokeVel = velocities;
    this._smokeLife = life;
    this._smokeMaxLife = maxLife;
    this._smokeStartSize = startSize;
    this._smokeEndSize = endSize;
    this._smokePeakAlpha = peakAlpha;
    this._smokeCursor = 0;
  }

  _clearCollisionSmoke() {
    if (!this._smokePoints) return;
    this._smokeLife.fill(0);
    this._smokeMaxLife.fill(0);
    this._smokeAlpha.fill(0);
    this._smokeTile.fill(0);
    if (this._smokeFrameStart) this._smokeFrameStart.fill(0);
    if (this._smokeFrameRate) this._smokeFrameRate.fill(0);
    if (this._smokeFlip) this._smokeFlip.fill(0);
    this._smokeActiveCount = 0;
    this._crumbAccum = 0;
    this._smokeBankStep = 0;
    for (let i = 0; i < MAX_SMOKE; i += 1) {
      this._smokePos[i * 3 + 1] = -999;
    }
    this._smokePoints.geometry.attributes.position.needsUpdate = true;
    this._smokePoints.geometry.attributes.aAlpha.needsUpdate = true;
    this._smokePoints.geometry.attributes.aTile.needsUpdate = true;
    this._smokePoints.visible = false;
  }

  _spawnSmokePuff(x, y, z, vx, vy, vz, r, g, b, startSz, endSz, alpha, lifetime, flip = false, animIntensity = 0.5, isDrift = false) {
    if (!this._smokePoints) return;
    const idx = this._smokeCursor;
    this._smokeCursor = (this._smokeCursor + 1) % MAX_SMOKE;
    const p3 = idx * 3;
    this._smokePos[p3] = x;
    this._smokePos[p3 + 1] = y;
    this._smokePos[p3 + 2] = z;
    this._smokeVel[p3] = vx;
    this._smokeVel[p3 + 1] = vy;
    this._smokeVel[p3 + 2] = vz;
    this._smokeCol[p3] = r;
    this._smokeCol[p3 + 1] = g;
    this._smokeCol[p3 + 2] = b;
    this._smokeStartSize[idx] = startSz;
    this._smokeEndSize[idx] = endSz;
    this._smokeSize[idx] = startSz;
    this._smokePeakAlpha[idx] = alpha;
    this._smokeAlpha[idx] = alpha * 0.55;

    const rTile = this._nextSparkRand();
    this._smokeFrameStart[idx] = 0;
    this._smokeFrameRate[idx] = 0;
    this._smokeFlip[idx] = flip ? 1 : 0;
    // Select one of 4 asymmetric multi-lobe puffy cloud shapes with full organic rotation & gentle roll
    this._smokeTile[idx] = Math.floor(rTile * 4);
    this._smokeRot[idx] = this._nextSparkRand() * Math.PI * 2;
    this._smokeSpin[idx] = (this._nextSparkRand() - 0.5) * (isDrift ? 1.4 : 1.1);

    this._smokeLife[idx] = lifetime;
    this._smokeMaxLife[idx] = lifetime;
    this._smokePoints.visible = true;
  }

  /**
   * Stage 4.3.1F: Spawn a tiny dark flicked rubber crumb into the shared smoke pool (aTile = -1, +0 draw calls).
   */
  _spawnRubberCrumb(x, y, z, vx, vy, vz, size, lifetime) {
    if (!this._smokePoints) return;
    const idx = this._smokeCursor;
    this._smokeCursor = (this._smokeCursor + 1) % MAX_SMOKE;
    const p3 = idx * 3;
    this._smokePos[p3] = x;
    this._smokePos[p3 + 1] = y;
    this._smokePos[p3 + 2] = z;
    this._smokeVel[p3] = vx;
    this._smokeVel[p3 + 1] = vy;
    this._smokeVel[p3 + 2] = vz;
    const shade = 0.075 + this._nextSparkRand() * 0.055;
    this._smokeCol[p3] = shade;
    this._smokeCol[p3 + 1] = shade;
    this._smokeCol[p3 + 2] = shade * 1.08;
    this._smokeStartSize[idx] = size;
    this._smokeEndSize[idx] = size * 0.78;
    this._smokeSize[idx] = size;
    this._smokePeakAlpha[idx] = 0.88;
    this._smokeAlpha[idx] = 0.88;
    this._smokeFrameStart[idx] = 0;
    this._smokeFrameRate[idx] = 0;
    this._smokeFlip[idx] = 0;
    this._smokeTile[idx] = -1;
    this._smokeRot[idx] = this._nextSparkRand() * Math.PI * 2;
    this._smokeSpin[idx] = (this._nextSparkRand() - 0.5) * 9.0;
    this._smokeLife[idx] = lifetime;
    this._smokeMaxLife[idx] = lifetime;
    this._smokePoints.visible = true;
  }

  _spawnCollisionSmoke(cx, cz, nx, nz, severity) {
    if (!this._smokePoints) return;
    const intensity = Math.max(0, CONFIG.collision.feedbackIntensity ?? 1.0);
    if (intensity <= 0.05) return;

    const count = Math.min(10, Math.max(3, Math.round((3 + severity * 6) * intensity)));
    const tx = -nz;
    const tz = nx;

    for (let k = 0; k < count; k += 1) {
      const r1 = this._nextSparkRand();
      const r2 = this._nextSparkRand();
      const r3 = this._nextSparkRand();
      const spread = (r1 - 0.5) * 4.2;
      const push = 1.2 + r2 * 2.4;
      const shade = 0.84 + r3 * 0.14;
      const life = 0.36 + r3 * 0.22;
      this._spawnSmokePuff(
        cx + (r1 - 0.5) * 1.0,
        0.24 + r2 * 0.26,
        cz + (r3 - 0.5) * 1.0,
        nx * push + tx * spread,
        1.3 + r2 * 1.8,
        nz * push + tz * spread,
        shade,
        shade,
        shade * 1.02,
        0.9 + r1 * 0.35,
        2.4 + r2 * 0.9,
        0.42 + severity * 0.18,
        life,
      );
    }

    this._smokePoints.geometry.attributes.position.needsUpdate = true;
    this._smokePoints.geometry.attributes.color.needsUpdate = true;
    this._smokePoints.geometry.attributes.aSize.needsUpdate = true;
    this._smokePoints.geometry.attributes.aAlpha.needsUpdate = true;
  }

  /**
   * Stage 4.3.1: Restrained edge-triggered rear-tire dust burst on ramp takeoff (player & nearby bots).
   */
  _spawnTakeoffDust(x, y, z, yaw, evalState, isBot = false) {
    if (!this._smokePoints || !evalState || !evalState.triggered) return;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const rearX = x - fx * 1.25;
    const rearZ = z - fz * 1.25;
    const count = evalState.count;
    const intensity = evalState.intensity;
    const spread = evalState.spread;

    for (let k = 0; k < count; k += 1) {
      const side = k % 2 === 0 ? -1 : 1;
      const r1 = this._nextSparkRand();
      const r2 = this._nextSparkRand();
      const wx = rearX + rx * (side * 0.96) + (r1 - 0.5) * 0.32;
      const wz = rearZ + rz * (side * 0.96) + (r2 - 0.5) * 0.32;
      const outSpd = (0.9 + r1 * spread) * side;
      const shade = 0.84 + r2 * 0.10;
      this._spawnSmokePuff(
        wx,
        Math.max(0.16, y * 0.85) + r2 * 0.14,
        wz,
        rx * outSpd - fx * (2.0 + r1 * 1.6),
        0.55 + r2 * 0.85,
        rz * outSpd - fz * (2.0 + r1 * 1.6),
        shade,
        shade * 0.97,
        shade * 0.92,
        0.55 + r1 * 0.22,
        1.55 + intensity * 0.65,
        (isBot ? 0.18 : 0.24) + intensity * 0.12,
        0.28 + r2 * 0.16,
      );
    }
  }

  /**
   * Stage 8.6 / 4.3.1: Edge-triggered landing dust burst (compact puff on normal landings,
   * radial outward ground-level dust ring on hard landings; shared by player & nearby bots).
   */
  _spawnLandingDust(x, z, yaw, isGrass, evalState, isBot = false) {
    if (!this._smokePoints || !evalState || !evalState.triggered) return;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const count = evalState.count;
    const intensity = evalState.intensity;
    const ringR = evalState.ringRadius;
    const outSpd = evalState.outwardSpeed;

    for (let k = 0; k < count; k += 1) {
      const r1 = this._nextSparkRand();
      const r2 = this._nextSparkRand();
      let wx;
      let wz;
      let vx;
      let vz;
      if (evalState.isHard && !isBot) {
        // Hard landing: clean 360-deg radial ground-level dust ring expanding outward
        const angle = (k / count) * Math.PI * 2 + (r1 - 0.5) * 0.35;
        const dirX = Math.cos(angle);
        const dirZ = Math.sin(angle);
        wx = x + dirX * ringR;
        wz = z + dirZ * ringR;
        const spd = outSpd * (0.72 + r2 * 0.45);
        vx = dirX * spd - fx * 0.8;
        vz = dirZ * spd - fz * 0.8;
      } else {
        // Normal landing / bot landing: compact under-tire outward dust puffs
        const side = k % 2 === 0 ? -1 : 1;
        const rearX = x - fx * 0.85;
        const rearZ = z - fz * 0.85;
        wx = rearX + rx * (side * 0.98) + (r1 - 0.5) * 0.38;
        wz = rearZ + rz * (side * 0.98) + (r2 - 0.5) * 0.38;
        const latOut = (1.4 + r1 * outSpd * 0.65) * side;
        vx = rx * latOut - fx * 1.1;
        vz = rz * latOut - fz * 1.1;
      }

      const isGreenSpeck = isGrass && k % 3 === 0;
      const cr = isGrass ? (isGreenSpeck ? 0.48 : 0.72 + r1 * 0.08) : 0.83 + r1 * 0.08;
      const cg = isGrass ? (isGreenSpeck ? 0.59 : 0.64 + r1 * 0.06) : 0.82 + r1 * 0.07;
      const cb = isGrass ? (isGreenSpeck ? 0.36 : 0.45 + r1 * 0.06) : 0.80 + r1 * 0.07;

      this._spawnSmokePuff(
        wx,
        0.16 + r2 * 0.12,
        wz,
        vx,
        (evalState.isHard ? 0.55 : 0.45) + r2 * 0.75 * intensity,
        vz,
        cr,
        cg,
        cb,
        0.65 + r1 * 0.28,
        (evalState.isHard ? 2.15 : 1.55) + r2 * 0.65 * intensity,
        (isBot ? 0.20 : 0.26) + intensity * (evalState.isHard ? 0.18 : 0.12),
        (evalState.isHard ? 0.40 : 0.30) + r2 * 0.16,
      );
    }
  }

  /**
   * Stage 8.6: Physics-driven player drift/brake tire smoke, grass dust, and genuine bot tire scrub smoke.
   * Zero allocations; strictly disabled while airborne or during normal asphalt cruising.
   */
  _updateDriveSmoke(dt) {
    if (!this._smokePoints || dt <= 0) return;
    const p = this.player;
    const baseLife = Math.max(0.25, CONFIG.fx.smokeLifetime || 0.62);

    // 1. Player drift smoke / heavy brake smoke / grass dust from rear tire contact points
    // Stage 4.3.1G: Strictly stops new emission when grip returns (no false post-grip carry); existing puffs disperse naturally
    evaluatePlayerSmokeState(p, this._collisionScrubTimer, _smokeEval);
    if (_smokeEval.mode === 'none') {
      this._driftSmokeSmooth = 0;
      this._driftSmokeAccum = 0;
      this._crumbAccum = 0;
    } else {
      const effectiveMode = _smokeEval.mode;
      if (effectiveMode === 'drift') {
        const smoothRate = _smokeEval.intensity > (this._driftSmokeSmooth || 0) ? 12.0 : 10.0;
        this._driftSmokeSmooth =
          (this._driftSmokeSmooth || 0) + (_smokeEval.intensity - (this._driftSmokeSmooth || 0)) * (1 - Math.exp(-smoothRate * dt));
      } else {
        this._driftSmokeSmooth = 0;
      }
      const intensity = effectiveMode === 'drift' ? Math.max(_smokeEval.intensity * 0.85, this._driftSmokeSmooth) : _smokeEval.intensity;
      const emitRate = _smokeEval.rate;

      const visYaw = p.yaw + p.visualSlipYaw;
      const rearWheels = this._playerVehicleRig ? this._playerVehicleRig.rearWheels : null;
      const isGrass = effectiveMode === 'grass';
      const isBrake = effectiveMode === 'brake';
      // Car world-space velocity along drift path (inherited partially by rolling smoke bank)
      const sinYaw = Math.sin(p.yaw);
      const cosYaw = Math.cos(p.yaw);
      const carVx = -sinYaw * (p.speed || 0) + cosYaw * (p.lateralSpeed || 0);
      const carVz = -cosYaw * (p.speed || 0) - sinYaw * (p.lateralSpeed || 0);

      // Phase 4.4.8: Modest +14% cadence for smooth puff overlap & continuous rolling trail inside MAX_SMOKE=180
      this._driftSmokeAccum = Math.min(4, this._driftSmokeAccum + emitRate * 1.14 * dt);
      if (this._driftSmokeAccum >= 1) {
        let emitted = 0;
        while (this._driftSmokeAccum >= 1 && emitted < 3) {
          this._driftSmokeAccum -= 1;
          emitted += 1;
          this._smokeBankStep = ((this._smokeBankStep || 0) + 1) & 1023;
          const stepIdx = this._smokeBankStep;
          // Spread multi-step frames slightly along the tire path to avoid clumped balls
          const stepLag = (emitted - 1) * 0.18;

          for (let side = -1; side <= 1; side += 2) {
            const r1 = this._nextSparkRand();
            const r2 = this._nextSparkRand();
            const r3 = this._nextSparkRand();
            // Phase 4.4.6: Exact vehicle-specific rear tire contact origin (shared with skid marks)
            computeVehicleRearTireSmokeOrigin(
              p.x,
              p.y || 0,
              p.z,
              visYaw,
              side,
              rearWheels,
              _rearTireScratch,
              (isGrass ? 0.14 : 0.16) + stepLag,
              isGrass ? 0.14 + r3 * 0.08 : 0.15 + r3 * 0.08,
            );
            const fx = _rearTireScratch.fx;
            const fz = _rearTireScratch.fz;
            const rx = _rearTireScratch.rx;
            const rz = _rearTireScratch.rz;
            const wx = _rearTireScratch.x + (r1 - 0.5) * 0.14 - fx * (r3 * 0.18);
            const wy = _rearTireScratch.y;
            const wz = _rearTireScratch.z + (r2 - 0.5) * 0.14 - fz * (r3 * 0.18);

            if (isGrass) {
              const driftOut = side * (0.85 + r1 * 0.95);
              const backCarry = 1.4 + r2 * 1.2;
              const vx = -fx * backCarry + rx * driftOut;
              const vy = 0.34 + r2 * 0.28;
              const vz = -fz * backCarry + rz * driftOut;
              const greenSpeck = r3 < 0.30;
              const cr = greenSpeck ? 0.46 + r1 * 0.08 : 0.74 + r1 * 0.10;
              const cg = greenSpeck ? 0.58 + r1 * 0.08 : 0.65 + r1 * 0.08;
              const cb = greenSpeck ? 0.33 + r1 * 0.06 : 0.44 + r1 * 0.07;
              this._spawnSmokePuff(
                wx, wy, wz, vx, vy, vz, cr, cg, cb,
                0.56 + r1 * 0.20, 1.55 + r2 * 0.45, 0.32 + intensity * 0.18, 0.44 + r3 * 0.16,
                side > 0, intensity, false,
              );
            } else {
              // Phase 4.4.8: Continuous rolling tire plume aligned to rear tires (no gaps, no 3-5u walls)
              // Layer B (primary): Smoothly overlapping rolling plume
              const tonePick = r3;
              const baseShade = isBrake ? 0.82 + r1 * 0.08 : 0.88 + r1 * 0.08;
              const cr = tonePick > 0.62 ? baseShade * 1.01 : baseShade;
              const cg = baseShade;
              const cb = tonePick < 0.32 ? baseShade * 1.02 : tonePick > 0.62 ? baseShade * 0.97 : baseShade;
              const driftOut = side * (0.26 + r1 * 0.34) + (r2 - 0.5) * 0.54;
              const backKick = isBrake ? 1.6 + r2 * 1.0 : 1.3 + r2 * 1.1;
              const vx = carVx * 0.24 - fx * backKick + rx * driftOut;
              const vy = (isBrake ? 0.58 : 0.72 + intensity * 0.48) + r2 * 0.24;
              const vz = carVz * 0.24 - fz * backKick + rz * driftOut;
              const startSz = 0.68 + intensity * 0.28 + r1 * 0.16;
              const endSz = 1.82 + intensity * 0.72 + r2 * 0.32;
              const alpha = isBrake ? 0.34 + intensity * 0.18 : 0.38 + intensity * 0.24;
              const life = baseLife * (isBrake ? 0.62 : 0.76 + intensity * 0.26) * (0.90 + r3 * 0.20);
              this._spawnSmokePuff(
                wx, wy, wz, vx, vy, vz, cr, cg, cb,
                startSz, endSz, alpha, life, side > 0, intensity, true,
              );

              // Layer A (alternating per step on medium/heavy drift): Dense contact-patch core puff
              if (!isBrake && intensity >= 0.24 && ((stepIdx + (side > 0 ? 1 : 0)) & 1) === 0) {
                computeVehicleRearTireSmokeOrigin(
                  p.x,
                  p.y || 0,
                  p.z,
                  visYaw,
                  side,
                  rearWheels,
                  _rearTireScratch,
                  0.08,
                  0.12 + r1 * 0.06,
                );
                const burstShade = 0.92 + r2 * 0.06;
                this._spawnSmokePuff(
                  _rearTireScratch.x,
                  _rearTireScratch.y,
                  _rearTireScratch.z,
                  carVx * 0.28 - fx * (1.1 + r1 * 0.9) + rx * (side * (0.36 + r2 * 0.32)),
                  0.50 + intensity * 0.36 + r1 * 0.18,
                  carVz * 0.28 - fz * (1.1 + r1 * 0.9) + rz * (side * (0.36 + r2 * 0.32)),
                  burstShade, burstShade, burstShade,
                  0.46 + intensity * 0.20,
                  1.18 + intensity * 0.48,
                  0.46 + intensity * 0.22,
                  0.32 + intensity * 0.14,
                  side > 0,
                  intensity,
                  true,
                );
              }
            }
          }

          // Layer C (every 2nd step on sustained drift): Softer trailing wake bridging gaps behind Layer B
          if (!isGrass && !isBrake && intensity >= 0.28 && (stepIdx & 1) === 0) {
            const r1 = this._nextSparkRand();
            const r2 = this._nextSparkRand();
            computeVehicleRearTireSmokeOrigin(
              p.x,
              p.y || 0,
              p.z,
              visYaw,
              (r1 - 0.5) * 1.4,
              rearWheels,
              _rearTireScratch,
              0.36,
              0.22 + r2 * 0.10,
            );
            const trailShade = 0.85 + r1 * 0.08;
            this._spawnSmokePuff(
              _rearTireScratch.x,
              _rearTireScratch.y,
              _rearTireScratch.z,
              carVx * 0.12 - _rearTireScratch.fx * (0.95 + r1 * 0.85) + _rearTireScratch.rx * ((r2 - 0.5) * 0.90),
              0.48 + intensity * 0.32 + r2 * 0.18,
              carVz * 0.12 - _rearTireScratch.fz * (0.95 + r1 * 0.85) + _rearTireScratch.rz * ((r2 - 0.5) * 0.90),
              trailShade, trailShade, trailShade * 1.01,
              0.90 + intensity * 0.30,
              2.08 + intensity * 0.65,
              0.20 + intensity * 0.14,
              baseLife * (0.90 + r2 * 0.22),
              r1 > 0.5,
              intensity * 0.7,
              true,
            );
          }
        }
      }

      // Stage 4.3.1F: Flicked dark rubber crumbs from actual rear tire contact points (+0 draw calls)
      const crumbRate = evaluateRubberCrumbRate(
        effectiveMode === 'drift' ? intensity : 0,
        isGrass,
        p.isAirborne,
        p.onRamp,
      );
      if (crumbRate > 0) {
        this._crumbAccum = Math.min(3, (this._crumbAccum || 0) + crumbRate * dt);
        let crumbEmitted = 0;
        while (this._crumbAccum >= 1 && crumbEmitted < 2) {
          this._crumbAccum -= 1;
          crumbEmitted += 1;
          const r1 = this._nextSparkRand();
          const r2 = this._nextSparkRand();
          const r3 = this._nextSparkRand();
          const side = r1 < 0.5 ? -1 : 1;
          computeVehicleRearTireSmokeOrigin(
            p.x,
            p.y || 0,
            p.z,
            visYaw,
            side,
            rearWheels,
            _rearTireScratch,
            0.10,
            0.10 + r3 * 0.06,
          );
          const outKick = side * (2.2 + r1 * 2.8) + (r2 - 0.5) * 1.1;
          const backKick = 2.6 + r2 * 3.4;
          this._spawnRubberCrumb(
            _rearTireScratch.x,
            _rearTireScratch.y,
            _rearTireScratch.z,
            carVx * 0.25 - _rearTireScratch.fx * backKick + _rearTireScratch.rx * outKick,
            2.4 + intensity * 1.6 + r3 * 1.2,
            carVz * 0.25 - _rearTireScratch.fz * backKick + _rearTireScratch.rz * outKick,
            0.12 + r3 * 0.07,
            0.24 + r2 * 0.14,
          );
        }
      } else {
        this._crumbAccum = 0;
      }
    }

    // 2. Nearby AI bots: restrained secondary smoke from each bot's actual rear tires
    const bots = this.botPool.bots;
    const maxDist = Math.min(CONFIG.fx.botSmokeDistMax || 95, 65);
    const maxDistSq = maxDist * maxDist;
    const rateScale = Math.max(0, CONFIG.fx.driftSmokeRate ?? 1.0);
    if (rateScale > 0.05) {
      for (let i = 0; i < bots.length; i += 1) {
        const bot = bots[i];
        const dx = bot.x - p.x;
        const dz = bot.z - p.z;
        const isNear = dx * dx + dz * dz <= maxDistSq;

        // Edge-triggered AI ramp takeoff & landing dust bursts (nearby bots only)
        const wasBotAir = this._botWasAirborne ? this._botWasAirborne[i] === 1 : false;
        const isBotAir = !!bot.isAirborne;
        if (this._botWasAirborne) this._botWasAirborne[i] = isBotAir ? 1 : 0;
        if (isNear && wasBotAir !== isBotAir) {
          const bYaw = bot.mesh.rotation.y;
          if (!wasBotAir && isBotAir) {
            evaluateTakeoffBurst(false, true, bot.speed, bot.vy, true, _takeoffEval);
            this._spawnTakeoffDust(bot.x, bot.y || 0, bot.z, bYaw, _takeoffEval, true);
          } else {
            evaluateLandingBurst(true, false, bot.lastLandingImpact || 0.35, true, _landingEval);
            this._spawnLandingDust(bot.x, bot.z, bYaw, false, _landingEval, true);
          }
        }

        if (!isNear || (this._smokeActiveCount || 0) >= 120) {
          this._botSmokeAccum[i] = 0;
          continue;
        }
        const absCurv = Math.abs(this.track.getCurvatureAt(bot.t));
        evaluateBotTireScrub(bot, absCurv, _botScrubEval);
        if (!_botScrubEval.emitSmoke) {
          this._botSmokeAccum[i] = 0;
          continue;
        }

        // Restrained AI emission: 4.0..8.5 puffs/s alternating rear wheels (~25-35% of player output)
        const rate = (4.0 + 4.5 * _botScrubEval.intensity) * rateScale;
        this._botSmokeAccum[i] = Math.min(1.5, this._botSmokeAccum[i] + rate * dt);
        if (this._botSmokeAccum[i] >= 1) {
          this._botSmokeAccum[i] -= 1;
          const bYaw = bot.mesh.rotation.y;
          const botRearWheels = bot.vehicleRig ? bot.vehicleRig.rearWheels : null;
          const r1 = this._nextSparkRand();
          const r2 = this._nextSparkRand();
          const side = r1 < 0.5 ? -1 : 1;
          computeVehicleRearTireSmokeOrigin(
            bot.x,
            bot.y || 0,
            bot.z,
            bYaw,
            side,
            botRearWheels,
            _rearTireScratch,
            0.16,
            0.15 + r2 * 0.07,
          );
          const fx = _rearTireScratch.fx;
          const fz = _rearTireScratch.fz;
          const rx = _rearTireScratch.rx;
          const rz = _rearTireScratch.rz;
          const shade = 0.84 + r1 * 0.08;
          this._spawnSmokePuff(
            _rearTireScratch.x,
            _rearTireScratch.y,
            _rearTireScratch.z,
            -fx * (1.2 + r1 * 1.1) + rx * (side * 0.28 + (r2 - 0.5) * 0.45),
            0.55 + _botScrubEval.intensity * 0.35 + r2 * 0.20,
            -fz * (1.2 + r1 * 1.1) + rz * (side * 0.28 + (r2 - 0.5) * 0.45),
            shade,
            shade,
            shade * 0.99,
            0.44 + r1 * 0.16,
            1.25 + _botScrubEval.intensity * 0.52,
            0.18 + _botScrubEval.intensity * 0.12,
            baseLife * (0.48 + r2 * 0.16),
            side > 0,
            _botScrubEval.intensity,
            true,
          );
        }
      }
    }
  }

  _updateCollisionSmoke(dt) {
    if (!this._smokePoints || !this._smokePoints.visible) return;
    let aliveCount = 0;
    // Separate horizontal air drag (leaves smoke behind in world space) from vertical rise & buoyancy
    const hDrag = Math.exp(-2.8 * dt);
    const vDrag = Math.exp(-1.15 * dt);

    for (let i = 0; i < MAX_SMOKE; i += 1) {
      let rem = this._smokeLife[i];
      if (rem <= 0) continue;

      rem -= dt;
      const p3 = i * 3;
      if (rem <= 0) {
        this._smokeLife[i] = 0;
        this._smokeAlpha[i] = 0;
        this._smokePos[p3 + 1] = -999;
        continue;
      }

      aliveCount += 1;
      this._smokeLife[i] = rem;
      const maxL = Math.max(0.01, this._smokeMaxLife[i]);
      const ageSec = maxL - rem;
      const ageFrac = ageSec / maxL; // 0 at spawn -> 1 at death

      if (this._smokeTile[i] < -0.5) {
        // Stage 4.3.1F: Flicked dark rubber crumb falls quickly toward road under gravity
        this._smokeVel[p3] *= hDrag;
        this._smokeVel[p3 + 1] -= 20.0 * dt;
        this._smokeVel[p3 + 2] *= hDrag;
        this._smokePos[p3] += this._smokeVel[p3] * dt;
        this._smokePos[p3 + 1] = Math.max(0.05, this._smokePos[p3 + 1] + this._smokeVel[p3 + 1] * dt);
        this._smokePos[p3 + 2] += this._smokeVel[p3 + 2] * dt;
        this._smokeRot[i] += this._smokeSpin[i] * dt;
        this._smokeSize[i] = this._smokeStartSize[i] + (this._smokeEndSize[i] - this._smokeStartSize[i]) * ageFrac;
        const crumbFade = ageFrac < 0.65 ? 1 : (1 - (ageFrac - 0.65) / 0.35);
        this._smokeAlpha[i] = this._smokePeakAlpha[i] * crumbFade;
        continue;
      }

      this._smokeVel[p3] *= hDrag;
      this._smokeVel[p3 + 1] = this._smokeVel[p3 + 1] * vDrag + 0.92 * dt;
      this._smokeVel[p3 + 2] *= hDrag;
      this._smokePos[p3] += this._smokeVel[p3] * dt;
      this._smokePos[p3 + 1] += this._smokeVel[p3 + 1] * dt;
      this._smokePos[p3 + 2] += this._smokeVel[p3 + 2] * dt;
      this._smokeRot[i] += this._smokeSpin[i] * dt;

      // Stage 4.3.1G: Natural non-linear puff expansion (compact at tire -> full rounded midlife -> soft late dispersion)
      const grow = ageFrac * (1.75 - 0.75 * ageFrac);
      this._smokeSize[i] = this._smokeStartSize[i] + (this._smokeEndSize[i] - this._smokeStartSize[i]) * grow;
      // Fast fade-in (first 12%), hold visibility through mid-life, smooth ease-out dissipation
      const fadeIn = ageFrac < 0.12 ? ageFrac / 0.12 : 1;
      const tail = ageFrac < 0.30 ? 1 : (1 - (ageFrac - 0.30) / 0.70);
      const fadeOut = tail * tail;
      this._smokeAlpha[i] = this._smokePeakAlpha[i] * fadeIn * fadeOut;
    }

    this._smokeActiveCount = aliveCount;
    if (aliveCount === 0) {
      this._smokePoints.visible = false;
    } else {
      this._smokePoints.geometry.attributes.position.needsUpdate = true;
      this._smokePoints.geometry.attributes.color.needsUpdate = true;
      this._smokePoints.geometry.attributes.aSize.needsUpdate = true;
      this._smokePoints.geometry.attributes.aAlpha.needsUpdate = true;
      this._smokePoints.geometry.attributes.aRot.needsUpdate = true;
      this._smokePoints.geometry.attributes.aTile.needsUpdate = true;
    }
  }

  /**
   * Stage 8.6: Pre-allocated 1-draw-call 3D Boost Trail & Rear Thruster Glow pool
   * shared by the player and all 4 bots (0 draw calls when no car is boosting).
   */
  _initBoostTrails() {
    const totalQuads = MAX_BOOST_CARS * BOOST_QUADS_PER_CAR;
    const positions = new Float32Array(totalQuads * 4 * 3);
    const colors = new Float32Array(totalQuads * 4 * 4);
    const indices = new Uint16Array(totalQuads * 6);

    for (let i = 0; i < totalQuads; i += 1) {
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
    const colAttr = new THREE.BufferAttribute(colors, 4);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', posAttr);
    geo.setAttribute('color', colAttr);
    geo.setIndex(new THREE.BufferAttribute(indices, 1));

    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 1.0,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    this.scene.add(mesh);

    this._boostFxMesh = mesh;
    this._boostFxPos = positions;
    this._boostFxCol = colors;
  }

  _clearBoostTrails() {
    if (!this._boostFxMesh) return;
    this._boostFxPos.fill(0);
    this._boostFxCol.fill(0);
    this._boostFxMesh.geometry.attributes.position.needsUpdate = true;
    this._boostFxMesh.geometry.attributes.color.needsUpdate = true;
    this._boostFxMesh.visible = false;
  }

  _writeBoostQuad(quadIdx, x0, y0, z0, x1, y1, z1, rx, rz, w0, w1, r0, g0, b0, a0, r1, g1, b1, a1) {
    const pos = this._boostFxPos;
    const col = this._boostFxCol;
    const pBase = quadIdx * 12;
    const cBase = quadIdx * 16;

    pos[pBase] = x0 - rx * w0;
    pos[pBase + 1] = y0;
    pos[pBase + 2] = z0 - rz * w0;
    pos[pBase + 3] = x0 + rx * w0;
    pos[pBase + 4] = y0;
    pos[pBase + 5] = z0 + rz * w0;
    pos[pBase + 6] = x1 - rx * w1;
    pos[pBase + 7] = y1;
    pos[pBase + 8] = z1 - rz * w1;
    pos[pBase + 9] = x1 + rx * w1;
    pos[pBase + 10] = y1;
    pos[pBase + 11] = z1 + rz * w1;

    // Front pair (near exhaust)
    col[cBase] = r0;
    col[cBase + 1] = g0;
    col[cBase + 2] = b0;
    col[cBase + 3] = a0;
    col[cBase + 4] = r0;
    col[cBase + 5] = g0;
    col[cBase + 6] = b0;
    col[cBase + 7] = a0;
    // Tail pair (tapers to transparent)
    col[cBase + 8] = r1;
    col[cBase + 9] = g1;
    col[cBase + 10] = b1;
    col[cBase + 11] = a1;
    col[cBase + 12] = r1;
    col[cBase + 13] = g1;
    col[cBase + 14] = b1;
    col[cBase + 15] = a1;
  }

  _zeroBoostCarQuads(carSlot) {
    const pos = this._boostFxPos;
    const col = this._boostFxCol;
    for (let q = 0; q < BOOST_QUADS_PER_CAR; q += 1) {
      const qi = carSlot * BOOST_QUADS_PER_CAR + q;
      const pBase = qi * 12;
      const cBase = qi * 16;
      for (let k = 0; k < 12; k += 1) pos[pBase + k] = 0;
      for (let k = 0; k < 16; k += 1) col[cBase + k] = 0;
    }
  }

  _writeBoostCarQuads(carSlot, x, y, z, yaw, trailLen, trailAlpha, glowAlpha) {
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const baseQ = carSlot * BOOST_QUADS_PER_CAR;
    const rearX = x - fx * 2.02;
    const rearZ = z - fz * 2.02;
    const tailX = rearX - fx * trailLen;
    const tailZ = rearZ - fz * trailLen;
    const baseY = y + 0.34;

    // Left & right directional cyan-to-lime exhaust speed streaks
    for (let s = 0; s < 2; s += 1) {
      const side = s === 0 ? -0.56 : 0.56;
      this._writeBoostQuad(
        baseQ + s,
        rearX + rx * side,
        baseY,
        rearZ + rz * side,
        tailX + rx * (side * 0.85),
        baseY + 0.04,
        tailZ + rz * (side * 0.85),
        rx,
        rz,
        0.16,
        0.04,
        0.25,
        0.96,
        1.0,
        trailAlpha,
        0.65,
        1.0,
        0.25,
        0.0,
      );
    }

    // Subtle compact rear thruster energy glow behind bumper
    this._writeBoostQuad(
      baseQ + 2,
      rearX + fx * 0.08,
      baseY + 0.02,
      rearZ + fz * 0.08,
      rearX - fx * 1.15,
      baseY + 0.03,
      rearZ - fz * 1.15,
      rx,
      rz,
      0.86,
      0.34,
      0.20,
      0.95,
      1.0,
      glowAlpha * 0.55,
      0.55,
      1.0,
      0.30,
      0.0,
    );
  }

  /**
   * Stage 8.6: Update pooled 3D boost trails & bot boost activation bursts for player + all 4 bots.
   * Disappears cleanly when boost ends; 0 draw calls when no car is boosting.
   */
  _updateBoostTrails() {
    if (!this._boostFxMesh) return;
    const wasVisible = this._boostFxMesh.visible;
    let anyActive = false;

    // Slot 0: Player car (skip 3D rear trail when in hood view to keep forward view unobstructed)
    const p = this.player;
    const hidePlayerRear = this.cameraRig.getMode() === 'hood';
    evaluateBoostFxState(
      this.phase === 'RACE' && !hidePlayerRear ? p.boostTimer : 0,
      p.boostTriggerCount,
      p.boostTriggerCount,
      p.speed,
      CONFIG.maxSpeed,
      CONFIG.player.boostSpeedBonus,
      _boostEval,
    );
    if (_boostEval.active) {
      anyActive = true;
      this._writeBoostCarQuads(
        0,
        p.x,
        p.y || 0,
        p.z,
        p.yaw + p.visualSlipYaw,
        _boostEval.trailLength,
        _boostEval.trailAlpha,
        _boostEval.glowAlpha,
      );
    } else if (wasVisible) {
      this._zeroBoostCarQuads(0);
    }

    // Slots 1..4: AI bots (both edge-triggered activation burst & active 3D boost streaks)
    const bots = this.botPool.bots;
    for (let i = 0; i < bots.length && i < MAX_BOOST_CARS - 1; i += 1) {
      const bot = bots[i];
      const triggerCount = bot.boostTriggerCount || 0;
      evaluateBoostFxState(
        bot.boostTimer || 0,
        triggerCount,
        this._botPrevBoostCount[i],
        bot.speed,
        bot.maxSpeed || CONFIG.maxSpeed,
        CONFIG.player.boostSpeedBonus,
        _boostEval,
      );
      if (_boostEval.justActivated) {
        this._botPrevBoostCount[i] = triggerCount;
        const dx = bot.x - p.x;
        const dz = bot.z - p.z;
        if (dx * dx + dz * dz < 140 * 140) {
          this._spawnBoostBurst(bot.x, bot.y || 0, bot.z, bot.mesh.rotation.y, true);
        }
      }
      if (_boostEval.active) {
        anyActive = true;
        this._writeBoostCarQuads(
          i + 1,
          bot.x,
          bot.y || 0,
          bot.z,
          bot.mesh.rotation.y,
          _boostEval.trailLength,
          _boostEval.trailAlpha * 0.9,
          _boostEval.glowAlpha * 0.85,
        );
      } else if (wasVisible) {
        this._zeroBoostCarQuads(i + 1);
      }
    }

    this._boostFxMesh.visible = anyActive;
    if (anyActive) {
      this._boostFxMesh.geometry.attributes.position.needsUpdate = true;
      this._boostFxMesh.geometry.attributes.color.needsUpdate = true;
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

    // 1. Player vs. active (unfinished) AI bots (skip finished bots & vertical jump separation > 1.35u)
    const bots = this.botPool.bots;
    for (let i = 0; i < bots.length; i += 1) {
      const bot = bots[i];
      if (bot.finished) continue;
      if (Math.abs(this.player.y - (bot.y || 0)) > 1.35) continue;
      if (resolveCircleCollision(this.player, bot.x, bot.z, bot.vx, bot.vz, c.radius, _colInfo)) {
        // Stage 8.3: Two-way contact reaction so bots physically respond to player bumps
        applyPlayerContactToBot(bot, this.player, _colInfo, this.track);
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

    // 2b. Stage 4.2.2: Player vs. nearby scenery props (spatial-grid filtered OBB/circle/cone)
    if (
      this._sceneryColliders &&
      resolvePlayerSceneryCollisions(this.player, this._sceneryColliders, _colInfo, this._scenery)
    ) {
      if (_colInfo.severity > maxSeverity) {
        maxSeverity = _colInfo.severity;
        bestX = _colInfo.contactX;
        bestZ = _colInfo.contactZ;
        bestNx = _colInfo.nx;
        bestNz = _colInfo.nz;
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
    const fxScale = Math.max(0, c.feedbackIntensity ?? 1.0);
    if (tier !== 'none' && this._collisionCooldown <= 0) {
      this.raceTracker.recordPlayerCollision();
      if (this.callbacks.onCollision) this.callbacks.onCollision(tier, maxSeverity);
      if (fxScale > 0.01) {
        if (tier === 'heavy') {
          const t = Math.min(1, (maxSeverity - c.heavyThreshold) / Math.max(0.01, 1 - c.heavyThreshold));
          const amp = (c.mediumShakeAmp + (c.heavyShakeAmp - c.mediumShakeAmp) * (0.55 + 0.45 * t)) * fxScale;
          this.cameraRig.triggerShake(amp, c.heavyShakeDuration, bestNx, bestNz);
          this._spawnImpactSparks(bestX, bestZ, bestNx, bestNz, 'heavy');
          this._spawnCollisionSmoke(bestX, bestZ, bestNx, bestNz, maxSeverity);
          this._collisionScrubTimer = 0.30;
        } else if (tier === 'medium') {
          const t = Math.min(
            1,
            (maxSeverity - c.mediumThreshold) / Math.max(0.01, c.heavyThreshold - c.mediumThreshold),
          );
          const amp = c.mediumShakeAmp * (0.75 + 0.55 * t) * fxScale;
          this.cameraRig.triggerShake(amp, c.mediumShakeDuration, bestNx, bestNz);
          this._spawnImpactSparks(bestX, bestZ, bestNx, bestNz, 'medium');
          if (maxSeverity >= (c.smokeThreshold || 0.22)) {
            this._spawnCollisionSmoke(bestX, bestZ, bestNx, bestNz, maxSeverity);
          }
          if (Math.abs(this.player.lateralSpeed) > 3.0) {
            this._collisionScrubTimer = 0.22;
          }
        } else {
          // Light contact: subtle tactile camera bump + light spark flecks (no smoke)
          if (c.lightShakeAmp > 0) {
            this.cameraRig.triggerShake(c.lightShakeAmp * fxScale, c.lightShakeDuration || 0.11, bestNx, bestNz);
          }
          this._spawnImpactSparks(bestX, bestZ, bestNx, bestNz, 'light');
        }
      }
      this._collisionCooldown = c.feedbackCooldown;
    }

    // 4. Stage 8.3.1: Visual sparks & light tire smoke for nearby visible bot-to-bot collisions
    const botEvents = this.botPool.lastContactEvents;
    if (botEvents && botEvents.count > 0 && fxScale > 0.01) {
      const maxVisDistSq = 110 * 110;
      for (let i = 0; i < botEvents.count; i += 1) {
        const evt = botEvents[i];
        const dx = evt.x - this.player.x;
        const dz = evt.z - this.player.z;
        if (dx * dx + dz * dz > maxVisDistSq) continue;
        const bTier = classifyImpactTier(evt.severity);
        if (bTier === 'heavy' || bTier === 'medium') {
          this._spawnImpactSparks(evt.x, evt.z, evt.nx, evt.nz, bTier);
          if (evt.isSide && evt.severity >= (c.smokeThreshold || 0.22)) {
            this._spawnCollisionSmoke(evt.x, evt.z, evt.nx, evt.nz, evt.severity * 0.8);
          }
        } else if (bTier === 'light' && evt.severity >= 0.16) {
          this._spawnImpactSparks(evt.x, evt.z, evt.nx, evt.nz, 'light');
        }
      }
      botEvents.count = 0;
    }
  }

  _handleResize() {
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, CONFIG.maxDpr);
    if (width === this._lastWidth && height === this._lastHeight && dpr === this._lastDpr) return;
    this._lastWidth = width;
    this._lastHeight = height;
    this._lastDpr = dpr;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    if (this._smokePoints && this._smokePoints.material && this._smokePoints.material.uniforms) {
      this._smokePoints.material.uniforms.uScale.value = dpr * Math.max(300, height) * 0.55;
    }
  }

  /**
   * Orientation-change resize path.
   * `orientationchange` fires before the browser has finalised the new viewport
   * dimensions, so reading `window.innerWidth`/`innerHeight` synchronously can
   * yield stale values. A single `requestAnimationFrame` callback runs after the
   * browser's layout step, at which point the dimensions are settled. It is
   * one-shot (not polling): any earlier pending reschedule is cancelled so at
   * most one resize is ever queued, and the existing `_handleResize` dimension
   * guard suppresses it entirely when nothing actually changed.
   */
  _handleOrientationChange() {
    if (this._orientationRafId !== null) {
      cancelAnimationFrame(this._orientationRafId);
    }
    this._orientationRafId = requestAnimationFrame(() => {
      this._orientationRafId = null;
      this._handleResize();
    });
  }

  _handleKeyDown(event) {
    const res = applyKeyDown(this._keys, event, this.phase);
    if (res.preventDefault) event.preventDefault();
    if (res.toggleCamera) {
      this.toggleCamera();
      return;
    }
    if (!res.handled && import.meta.env.DEV && event.code === 'F3' && !event.repeat) {
      event.preventDefault();
      if (this._devOverlay) {
        this._devVisible = !this._devVisible;
        this._devOverlay.style.display = this._devVisible ? 'block' : 'none';
      }
    }
  }

  _handleKeyUp(event) {
    const res = applyKeyUp(this._keys, event);
    if (res.preventDefault) event.preventDefault();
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

  _updateVehicleHeadlights() {
    if (!this._headlights || this._headlights.intensity <= 0) return;
    _headlightPlayerInfo.mesh = this.playerCarMesh;
    _headlightPlayerInfo.vehicleId = this._playerVehicle ? this._playerVehicle.id : DEFAULT_VEHICLE_ID;
    _headlightPlayerInfo.isHoodView = this.phase === 'RACE' && this.cameraRig.getMode() === 'hood';
    _headlightPlayerInfo.onRamp = !!(this.player && this.player.onRamp);
    _headlightPlayerInfo.isAirborne = !!(this.player && this.player.isAirborne);
    this._headlights.update(_headlightPlayerInfo, this.botPool ? this.botPool.bots : null);
  }

  /**
   * Dev-only: capture a snapshot of renderer, camera, scene, and frustum state.
   * Called once on construction and once on the first render frame.
   * Zero allocations in the production path (guarded by import.meta.env.DEV).
   */
  _captureDevDiagnostics() {
    if (!import.meta.env.DEV || _devDiag.captures >= _devDiag.maxCaptures) return;
    _devDiag.captures += 1;

    const cam = this.camera;
    const rect = this.canvas.getBoundingClientRect();

    _devDiag.rendererSize.w = rect.width;
    _devDiag.rendererSize.h = rect.height;
    _devDiag.rendererDpr = this.renderer.getPixelRatio();

    const gl = this.renderer.getContext();
    if (gl) {
      _devDiag.glVendor = gl.getParameter(gl.VENDOR) || '';
      _devDiag.glRenderer = gl.getParameter(gl.RENDERER) || '';
      _devDiag.glVersion = gl.getParameter(gl.VERSION) || '';
    }
    _devDiag.cameraPos.x = cam.position.x;
    _devDiag.cameraPos.y = cam.position.y;
    _devDiag.cameraPos.z = cam.position.z;
    _devDiag.cameraFov = cam.fov;
    _devDiag.cameraAspect = cam.aspect;
    _devDiag.cameraNear = cam.near;
    _devDiag.cameraFar = cam.far;
    _devDiag.sceneChildren = this.scene.children.length;
    _devDiag.sceneBgColor = this.scene.background ? this.scene.background.getHex() : 0;
    _devDiag.fogNear = this.scene.fog ? this.scene.fog.near : 0;
    _devDiag.fogFar = this.scene.fog ? this.scene.fog.far : 0;
    _devDiag.playerPos.x = this.player.x;
    _devDiag.playerPos.y = this.player.y || 0;
    _devDiag.playerPos.z = this.player.z;
    _devDiag.playerSpeed = this.player.speed;
    _devDiag.isMobileViewport = rect.width > rect.height && rect.height <= 540 && rect.width / rect.height > 1.5;

    // Frustum check: bounding-volume intersection (not just origin point).
    // A vehicle origin can lie outside the frustum while part of the vehicle
    // remains visible, so test the full bounding box. Same for the road.
    try {
      cam.updateMatrixWorld();
      _devViewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      _devFrustum.setFromProjectionMatrix(_devViewProj);

      // Player vehicle bounding-box check
      _devBox.setFromObject(this.playerCarMesh);
      _devDiag.frustumPlayerInside = _devFrustum.intersectsBox(_devBox);

      // Road geometry bounding-box check
      if (this.track && this.track.group) {
        _devBox2.setFromObject(this.track.group);
        _devDiag.frustumRoadInside = _devFrustum.intersectsBox(_devBox2);
      } else {
        _devDiag.frustumRoadInside = false;
      }
    } catch (err) {
      console.warn('[TrackRacer DevDiag] frustum capture failed:', err);
    }

    // Log once — not continuous.
    console.log('[TrackRacer DevDiag]', JSON.stringify(_devDiag, null, 2));
  } catch (err) {
    // Diagnostic capture must never prevent game initialization.
    console.warn('[TrackRacer DevDiag] capture failed:', err);
  }

  _tick(now) {
    if (this._disposed || this._contextLost) return;

    // Dev-only: capture renderer/camera/scene/frustum snapshot on first frame.
    this._captureDevDiagnostics();

    // Pause guard: freeze all gameplay simulation while any interruption reason
    // is active. Keep the RAF loop alive and reset the timestamp so accumulated
    // hidden-tab time never enters the next physics update.
    if (this._isPaused) {
      this._lastTime = now;
      this._rafId = requestAnimationFrame(this._onTick);
      return;
    }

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

      // 1. Unified shared input (WASD OR Arrows OR multi-touch; left+right cancel; Space hold = drift)
      resolveDriveInput(this._keys, this._touch, _frameInput);
      const { left, right, accel, brake } = _frameInput;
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
        if (this.callbacks.onBoost) this.callbacks.onBoost();
      }

      // Edge-triggered ramp launch cue & Stage 4.3.1 takeoff dust burst
      if (!wasAirborne && this.player.isAirborne) {
        evaluateTakeoffBurst(false, true, this.player.speed, this.player.vy, false, _takeoffEval);
        this._spawnTakeoffDust(this.player.x, this.player.y || 0, this.player.z, this.player.yaw, _takeoffEval, false);
        if (this.callbacks.onJump) this.callbacks.onJump();
      }

      // Subtle, controlled camera shake & Stage 4.3.1 radial landing dust strictly on airborne-to-grounded transition
      if (wasAirborne && !this.player.isAirborne) {
        computeLandingShake(this.player.lastLandingImpact, _landShake);
        if (_landShake.amp > 0) {
          this.cameraRig.triggerShake(_landShake.amp, _landShake.duration);
        }
        evaluateLandingBurst(true, false, this.player.lastLandingImpact, false, _landingEval);
        this._spawnLandingDust(
          this.player.x,
          this.player.z,
          this.player.yaw,
          this.player.surfaceType === 'grass',
          _landingEval,
          false,
        );
        if (this.callbacks.onLanding) this.callbacks.onLanding(this.player.lastLandingImpact);
      }

      // 3. Advance spline-locked bots & check momentum-aware player collisions
      this.botPool.update(dt, this.track, this.player, true);
      this._checkPlayerCollisions(dt);

      // 4. Sync car mesh, wheels, physics-driven skid marks, sparks, drift/surface smoke, boost trails, and camera rig
      this._syncPlayerCarTransform();
      updateVehicleWheels(this._playerVehicleRig, this.player.speed, this.player.steerValue, dt);
      this._updateSkidMarks(dt);
      if (this.callbacks.onDriveAudio) {
        resolveDriveAudioInputs(this.player, _frameInput, _audioDriveScratch);
        this.callbacks.onDriveAudio(
          dt,
          Math.abs(this.player.speed) / CONFIG.maxSpeed,
          _audioDriveScratch.isAccelerating,
          _audioDriveScratch.isBoosting,
          this.player.isAirborne,
          _skidEval.active,
          _skidEval.intensity,
          this.player.cornerLoad || 0,
          _audioDriveScratch.isBraking,
        );
      }
      if (this.callbacks.onAiAudio) {
        this.callbacks.onAiAudio(dt, this.player.x, this.player.z, this.botPool.bots, CONFIG.maxSpeed);
      }
      this._updateDriveSmoke(dt);
      this._updateImpactSparks(dt);
      this._updateCollisionSmoke(dt);
      this._updateBoostTrails();
      this._updateBoostVisual(dt);
      if (this.environment && this.environment.isCycle) {
        const rawProgress = Math.max(0, Math.min(1, (this.player.progress || 0) / Math.max(1, this.totalLaps)));
        if (rawProgress > this._envCycleProgress) {
          this._envCycleProgress = rawProgress;
        }
        this._updateEnvironmentCycle(this._envCycleProgress);
      }
      this._updateVehicleHeadlights();
      this.cameraRig.update(dt, this.player);

    // 5. Speedometer (smooth needle with DOM-write throttling + integer KM/H & R badge)
      const absSpeed = Math.abs(this.player.speed);
      const targetRatio = computeSpeedometerRatio(absSpeed, this.player.vehicleStats);
      const needleAlpha = 1 - Math.exp(-12 * dt);
      this._smoothedNeedleRatio += (targetRatio - this._smoothedNeedleRatio) * needleAlpha;
      if (this.callbacks.onSpeedNeedle && Math.abs(this._smoothedNeedleRatio - this._lastNeedleRatio) > 0.0008) {
        this._lastNeedleRatio = this._smoothedNeedleRatio;
        this.callbacks.onSpeedNeedle(this._smoothedNeedleRatio);
      }

      const kmh = Math.round(absSpeed * CONFIG.speedToKmh);
      const isRev = this.player.isReversing;
      if (kmh !== this._lastDisplayedKmh || isRev !== this._lastReversing) {
        this._lastDisplayedKmh = kmh;
        this._lastReversing = isRev;
        if (this.callbacks.onSpeedChange) this.callbacks.onSpeedChange(kmh, isRev);
      }

      // 6. Stage 9: Race tracker (lap splits, boost time, valid finish detection & locked AI standings)
      const trackStep = this.raceTracker.update(dt, this.player, this.botPool.bots, true);

      const lap = Math.max(1, Math.min(this.totalLaps, this.raceTracker.playerCompletedLaps + 1));
      if (lap !== this._lastDisplayedLap) {
        this._lastDisplayedLap = lap;
        if (this.callbacks.onLapChange) this.callbacks.onLapChange(lap, this.totalLaps);
        if (!trackStep.playerJustFinished && lap > 1 && this.callbacks.onLapComplete) {
          this.callbacks.onLapComplete(lap, this.totalLaps);
        }
      }

      const rank = this.raceTracker.getPlayerRank();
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

      // 8. Reliable race completion (edge-triggered strictly once via RaceTracker)
      if (trackStep.playerJustFinished) {
        this.phase = 'FINISH';
        this.player.finished = true;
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
        // Satisfying finish-line moment using existing sparks + subtle camera punch + brief banner
        this.cameraRig.triggerShake(0.14, 0.18);
        this._spawnBoostBurst(this.player.x, this.player.y || 0, this.player.z, this.player.yaw, false);
        this._finishBannerTimer = 0.90;
        this._resultsShown = false;

        if (this.callbacks.onPhaseChange) this.callbacks.onPhaseChange('FINISH');
        if (this.callbacks.onRaceFinishMoment) {
          this.callbacks.onRaceFinishMoment(this.raceTracker.getPlayerRank());
        }
        if (this.callbacks.onFinishBanner) {
          const snap = this.raceTracker.buildResultsSnapshot();
          this.callbacks.onFinishBanner(snap.status === 'WIN' ? 'FINISH! 1st PLACE!' : `FINISH! ${snap.placeLabel}`);
        }
      }
    } else if (this.phase === 'FINISH') {
      // Disable input & brake smoothly to a stop while orbit camera plays; unfinished bots finish cleanly
      _frameInput.accel = false;
      _frameInput.brake = false;
      _frameInput.drift = false;
      _frameInput.steer = 0;
      stepPlayerPhysics(this.player, _frameInput, dt, this.track, _projScratch, true);

      this.botPool.update(dt, this.track, this.player, true);
      const postStep = this.raceTracker.update(dt, this.player, this.botPool.bots, false);

      this._syncPlayerCarTransform();
      this._updateVehicleHeadlights();
      updateVehicleWheels(this._playerVehicleRig, this.player.speed, this.player.steerValue, dt);
      this._updateImpactSparks(dt);
      this._updateCollisionSmoke(dt);
      this._updateBoostTrails();
      this._updateBoostVisual(dt);
      this.cameraRig.updateOrbit(dt, this.player);

      if (!this._resultsShown) {
        this._finishBannerTimer -= dt;
        if (this._finishBannerTimer <= 0) {
          this._resultsShown = true;
          if (this.callbacks.onFinishBanner) this.callbacks.onFinishBanner(null);
          if (this.callbacks.onFinish) {
            const snap = this.raceTracker.buildResultsSnapshot();
            snap.raceRunId = this._raceRunId;
            this.callbacks.onFinish(snap);
          }
        }
      } else if (postStep.anyBotJustFinished && this.callbacks.onResultsUpdate) {
        const snap = this.raceTracker.buildResultsSnapshot();
        snap.raceRunId = this._raceRunId;
        this.callbacks.onResultsUpdate(snap);
      }
    }

    // Render frame
    this.renderer.render(this.scene, this.camera);

    // Dev-only: check for WebGL errors once after first render (mobile GPU compatibility).
    // `gl.getError()` forces a GPU sync, so it must not run every frame.
    if (import.meta.env.DEV && !this._webGLDiagDone) {
      this._webGLDiagDone = true;
      const gl = this.renderer.getContext();
      if (gl) {
        const err = gl.getError();
        if (err !== gl.NO_ERROR) {
          console.warn('[TrackRacer DevDiag] WebGL error after render: 0x' + err.toString(16));
        }
      }
    }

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
    window.removeEventListener('orientationchange', this._onOrientationChange);
    if (this._orientationRafId !== null) {
      cancelAnimationFrame(this._orientationRafId);
      this._orientationRafId = null;
    }
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('blur', this._onClearInputs);
    document.removeEventListener('visibilitychange', this._onVisibilityChange);
    window.removeEventListener('pagehide', this._onPageHide);
    window.removeEventListener('pageshow', this._onPageShow);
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

    if (this._scenery) {
      this.scene.remove(this._scenery.group);
      this._scenery.dispose();
      this._scenery = null;
    }
    disposeSceneryColliders(this._sceneryColliders);
    this._sceneryColliders = null;
    if (this.track) {
      this.track.roadblocks = null;
      this.track.environment = null;
    }
    this._sceneryPlan = null;
    this.environment = null;

    this.scene.remove(this.playerCarMesh);
    disposeVehicleVisual(this._playerVehicleRig);
    this._playerVehicleRig = null;

    if (this._skidMesh) {
      this.scene.remove(this._skidMesh);
      this._skidMesh.geometry.dispose();
      this._skidMesh.material.dispose();
      this._skidMesh = null;
      this._skidPositions = null;
      this._skidColors = null;
      this._skidAges = null;
      this._skidBaseAlpha = null;
    }
    this._botSkidActive = null;
    this._botPrevWLX = null;
    this._botPrevWLZ = null;
    this._botPrevWRX = null;
    this._botPrevWRZ = null;
    this._botPrevSkidRx = null;
    this._botPrevSkidRz = null;
    this._botSmokeAccum = null;
    this._botPrevBoostCount = null;
    this._botWasAirborne = null;
    this.raceTracker = null;
    this._rankEntries = null;

    if (this._sparkPoints) {
      this.scene.remove(this._sparkPoints);
      this._sparkPoints.geometry.dispose();
      this._sparkPoints.material.dispose();
      if (this._sparkTex) {
        this._sparkTex.dispose();
        this._sparkTex = null;
      }
      this._sparkPoints = null;
      this._sparkPos = null;
      this._sparkCol = null;
      this._sparkVel = null;
      this._sparkLife = null;
      this._sparkMaxLife = null;
    }

    if (this._smokePoints) {
      this.scene.remove(this._smokePoints);
      this._smokePoints.geometry.dispose();
      this._smokePoints.material.dispose();
      if (this._smokeTex) {
        this._smokeTex.dispose();
        this._smokeTex = null;
      }
      this._smokePoints = null;
      this._smokePos = null;
      this._smokeCol = null;
      this._smokeSize = null;
      this._smokeAlpha = null;
      this._smokeRot = null;
      this._smokeSpin = null;
      this._smokeTile = null;
      this._smokeFrameStart = null;
      this._smokeFrameRate = null;
      this._smokeFlip = null;
      this._smokeVel = null;
      this._smokeLife = null;
      this._smokeMaxLife = null;
      this._smokeStartSize = null;
      this._smokeEndSize = null;
      this._smokePeakAlpha = null;
    }

    if (this._boostFxMesh) {
      this.scene.remove(this._boostFxMesh);
      this._boostFxMesh.geometry.dispose();
      this._boostFxMesh.material.dispose();
      this._boostFxMesh = null;
      this._boostFxPos = null;
      this._boostFxCol = null;
    }

    if (this._headlights) {
      this._headlights.dispose();
      this._headlights = null;
    }

    this.botPool.dispose();
    this.sharedCarMat.dispose();
    this._lights = null;

    this._minimapOffscreen = null;
    this._resetBoostVisual();
    this._boostLinesEl = null;
    this.renderer.dispose();
  }
}
