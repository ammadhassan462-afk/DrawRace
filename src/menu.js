import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { COSMETIC_CATALOG, getCosmeticById, getLevelInfo } from './progression.js';
import { formatRaceTime } from './raceResults.js';
import { DEFAULT_VEHICLE_ID, VEHICLE_CATALOG, getVehicleById } from './vehicleCatalog.js';
import { applyVehiclePaintTint, createVehicleVisual, disposeVehicleVisual } from './vehicleLoader.js';
import { MenuWorld } from './menuWorld.js';
import { requestFullscreen, vibrate, hapticsEnabled, setHapticsEnabled } from './main.js';

const SOUND_STORAGE_KEY = 'trackracer:sound';
const MUSIC_VOL_STORAGE_KEY = 'trackracer:musicVolume';
const SFX_VOL_STORAGE_KEY = 'trackracer:sfxVolume';
const DEFAULT_MUSIC_VOL_PCT = 65;
const DEFAULT_SFX_VOL_PCT = 100;

// Module-level cached lightweight procedural textures for Garage overhead spotlights (generated once)
let _showroomBeamTex = null;
let _showroomFloorPoolTex = null;

function getShowroomBeamTexture() {
  if (_showroomBeamTex) return _showroomBeamTex;
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, 64);
  g.addColorStop(0.0, 'rgba(255, 242, 212, 0.92)');
  g.addColorStop(0.28, 'rgba(255, 234, 194, 0.42)');
  g.addColorStop(0.72, 'rgba(255, 224, 178, 0.10)');
  g.addColorStop(1.0, 'rgba(255, 218, 168, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  _showroomBeamTex = tex;
  return tex;
}

function getShowroomFloorPoolTexture() {
  if (_showroomFloorPoolTex) return _showroomFloorPoolTex;
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 128, 128);
  // 4 overlapping soft warm showroom floor pools beneath the overhead spotlights
  const pools = [
    [32, 62, 34, 0.44],
    [54, 66, 38, 0.56],
    [74, 66, 38, 0.56],
    [96, 62, 34, 0.44],
  ];
  for (let i = 0; i < pools.length; i += 1) {
    const [px, py, rad, alpha] = pools[i];
    const g = ctx.createRadialGradient(px, py, rad * 0.08, px, py, rad);
    g.addColorStop(0, `rgba(255, 238, 204, ${alpha})`);
    g.addColorStop(0.5, `rgba(255, 226, 180, ${(alpha * 0.42).toFixed(2)})`);
    g.addColorStop(1, 'rgba(255, 214, 160, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(px, py, rad, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  _showroomFloorPoolTex = tex;
  return tex;
}

function stripToPosNorm(geo) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (!g.attributes.normal) g.computeVertexNormals();
  if (g.attributes.uv) g.deleteAttribute('uv');
  return g;
}

/**
 * Minimal Indoor Showroom Architecture + 4 Warm Overhead Spotlights.
 * Strictly lightweight:
 * - Architecture: 2 merged static meshes (+2 draw calls) — dark enclosure + garage door/fixture cans.
 * - Lighting FX:  3 merged static meshes (+3 draw calls) — 4 lens bulbs, 4 soft beams, 1 floor glow pool.
 * - Zero real-time shadow maps, zero extra real-time lights, zero per-frame allocations.
 */
function addGarageShowroomLightingAndEnclosure(scene) {
  const disposeLater = [];
  const prepArch = (rawGeo, x, y, z, rx = 0, ry = 0, rz = 0) => {
    const g = stripToPosNorm(rawGeo);
    if (rx) g.rotateX(rx);
    if (ry) g.rotateY(ry);
    if (rz) g.rotateZ(rz);
    g.translate(x, y, z);
    disposeLater.push(g);
    return g;
  };

  // --- ARCHITECTURE MESH 1: Deep slate showroom enclosure, ceiling beams & architectural wall pilasters (1 draw call) ---
  const shellParts = [
    prepArch(new THREE.PlaneGeometry(18, 5.2), 0.4, 2.35, -6.2, 0, 0, 0),            // Back wall
    prepArch(new THREE.PlaneGeometry(14, 5.2), -7.4, 2.35, -0.2, 0, Math.PI / 2, 0), // Left wall
    prepArch(new THREE.PlaneGeometry(14, 5.2), 8.2, 2.35, -0.2, 0, -Math.PI / 2, 0), // Right wall
    prepArch(new THREE.PlaneGeometry(18, 14), 0.4, 2.78, -0.2, Math.PI / 2, 0, 0),   // Showroom ceiling
    prepArch(new THREE.PlaneGeometry(18, 14), 0.4, -0.14, -0.2, -Math.PI / 2, 0, 0), // Surround floor below stepped plinth
    // 3 ceiling structural cross-beams
    prepArch(new THREE.BoxGeometry(16, 0.16, 0.26), 0.4, 2.66, -1.35),
    prepArch(new THREE.BoxGeometry(16, 0.16, 0.26), 0.4, 2.66, -3.25),
    prepArch(new THREE.BoxGeometry(16, 0.16, 0.26), 0.4, 2.66, -5.15),
    // Architectural rear-wall columns flanking the showroom bay
    prepArch(new THREE.BoxGeometry(0.46, 5.0, 0.36), -4.1, 2.35, -6.02),
    prepArch(new THREE.BoxGeometry(0.46, 5.0, 0.36), 4.5, 2.35, -6.02),
  ];
  const shellGeo = mergeGeometries(shellParts, false);
  const shellMat = new THREE.MeshLambertMaterial({ color: 0x1e2e4a });
  const shellMesh = new THREE.Mesh(shellGeo, shellMat);
  shellMesh.matrixAutoUpdate = false;
  shellMesh.updateMatrix();
  scene.add(shellMesh);

  // --- ARCHITECTURE MESH 2: Rear showroom bay slats, stepped turntable plinth & 4 spotlight cans (1 draw call) ---
  const spots = [
    { x: -1.95, y: 2.46, z: -1.75, tx: -1.15, tz: -0.15 },
    { x: -0.62, y: 2.48, z: -1.35, tx: -0.30, tz: 0.05 },
    { x: 0.78, y: 2.48, z: -1.35, tx: 0.45, tz: 0.05 },
    { x: 2.10, y: 2.46, z: -1.75, tx: 1.30, tz: -0.15 },
  ];

  const steelParts = [
    // Stepped circular showroom turntable plinth bevel (layers the display platform at 0 extra draw calls)
    prepArch(new THREE.CylinderGeometry(3.34, 3.62, 0.13, 36), 0, -0.075, 0),
    // Rear architectural showroom bay header & recessed horizontal panels
    prepArch(new THREE.BoxGeometry(7.6, 0.14, 0.12), 0.2, 2.44, -6.08),
    prepArch(new THREE.BoxGeometry(7.2, 0.36, 0.06), 0.2, 2.04, -6.12),
    prepArch(new THREE.BoxGeometry(7.2, 0.36, 0.06), 0.2, 1.62, -6.12),
    prepArch(new THREE.BoxGeometry(7.2, 0.36, 0.06), 0.2, 1.20, -6.12),
    prepArch(new THREE.BoxGeometry(7.2, 0.36, 0.06), 0.2, 0.78, -6.12),
    prepArch(new THREE.BoxGeometry(7.2, 0.36, 0.06), 0.2, 0.36, -6.12),
  ];

  const bulbParts = [
    // Sleek overhead ceiling LED light strips (merged into existing bulbMesh — 0 extra draw calls)
    prepArch(new THREE.BoxGeometry(5.6, 0.04, 0.12), 0.15, 2.56, -2.30),
    prepArch(new THREE.BoxGeometry(6.8, 0.04, 0.12), 0.20, 2.56, -4.20),
    // Subtle vertical showroom bay accent light strips flanking the rear bay
    prepArch(new THREE.BoxGeometry(0.07, 2.35, 0.06), -3.72, 1.28, -5.98),
    prepArch(new THREE.BoxGeometry(0.07, 2.35, 0.06), 4.12, 1.28, -5.98),
  ];
  const beamParts = [];
  const upVec = new THREE.Vector3(0, 1, 0);
  const dirVec = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const mat4 = new THREE.Matrix4();

  for (let i = 0; i < spots.length; i += 1) {
    const s = spots[i];
    // Aim fixture and downward cone from ceiling mount toward target point on turntable
    dirVec.set(s.tx - s.x, -s.y, s.tz - s.z);
    const beamLen = dirVec.length();
    dirVec.normalize();
    quat.setFromUnitVectors(upVec, dirVec.clone().negate());

    // Fixture housing can
    const canGeo = stripToPosNorm(new THREE.CylinderGeometry(0.10, 0.145, 0.24, 10));
    mat4.compose(new THREE.Vector3(s.x, s.y, s.z), quat, new THREE.Vector3(1, 1, 1));
    canGeo.applyMatrix4(mat4);
    steelParts.push(canGeo);
    disposeLater.push(canGeo);

    // Warm glowing lens disc at mouth of spotlight can
    const lensGeo = stripToPosNorm(new THREE.CircleGeometry(0.115, 10));
    lensGeo.rotateX(Math.PI / 2);
    const mouthOffset = dirVec.clone().multiplyScalar(0.125);
    mat4.compose(
      new THREE.Vector3(s.x + mouthOffset.x, s.y + mouthOffset.y, s.z + mouthOffset.z),
      quat,
      new THREE.Vector3(1, 1, 1),
    );
    lensGeo.applyMatrix4(mat4);
    bulbParts.push(lensGeo);
    disposeLater.push(lensGeo);

    // Subtle downward transparent light cone (keeps UVs for vertical gradient texture)
    const coneLen = Math.min(2.65, beamLen * 0.96);
    const coneGeo = new THREE.CylinderGeometry(0.12, 1.48, coneLen, 14, 1, true);
    const midOffset = dirVec.clone().multiplyScalar(0.12 + coneLen * 0.5);
    mat4.compose(
      new THREE.Vector3(s.x + midOffset.x, s.y + midOffset.y, s.z + midOffset.z),
      quat,
      new THREE.Vector3(1, 1, 1),
    );
    coneGeo.applyMatrix4(mat4);
    beamParts.push(coneGeo);
    disposeLater.push(coneGeo);
  }

  const steelGeo = mergeGeometries(steelParts, false);
  const steelMat = new THREE.MeshPhongMaterial({
    color: 0x2b3c58,
    specular: new THREE.Color(0x6c86ad),
    shininess: 38,
  });
  const steelMesh = new THREE.Mesh(steelGeo, steelMat);
  steelMesh.matrixAutoUpdate = false;
  steelMesh.updateMatrix();
  scene.add(steelMesh);

  // --- LIGHTING MESH 1: Spotlight Lens Bulbs + Ceiling/Bay Accent LED Strips (1 draw call) ---
  const bulbGeo = mergeGeometries(bulbParts, false);
  const bulbMat = new THREE.MeshBasicMaterial({ color: 0xeaf4ff });
  const bulbMesh = new THREE.Mesh(bulbGeo, bulbMat);
  bulbMesh.matrixAutoUpdate = false;
  bulbMesh.updateMatrix();
  scene.add(bulbMesh);

  // --- LIGHTING MESH 2: 4 Subtle Downward Warm Light Beams (1 draw call) ---
  const beamGeo = mergeGeometries(beamParts, false);
  const beamMat = new THREE.MeshBasicMaterial({
    map: getShowroomBeamTexture(),
    color: 0xffe8c6,
    transparent: true,
    opacity: 0.09,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
  });
  const beamMesh = new THREE.Mesh(beamGeo, beamMat);
  beamMesh.matrixAutoUpdate = false;
  beamMesh.updateMatrix();
  scene.add(beamMesh);

  // --- LIGHTING MESH 3: Soft Floor Illumination Pool beneath Platform (1 draw call) ---
  const poolGeo = new THREE.PlaneGeometry(7.2, 5.0);
  poolGeo.rotateX(-Math.PI / 2);
  const poolMat = new THREE.MeshBasicMaterial({
    map: getShowroomFloorPoolTexture(),
    color: 0xdcecff,
    transparent: true,
    opacity: 0.26,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const poolMesh = new THREE.Mesh(poolGeo, poolMat);
  poolMesh.position.set(0.15, -0.004, -0.15);
  poolMesh.matrixAutoUpdate = false;
  poolMesh.updateMatrix();
  scene.add(poolMesh);

  for (let i = 0; i < disposeLater.length; i += 1) {
    disposeLater[i].dispose();
  }
}

function readSoundPreference() {
  try {
    const saved = window.localStorage.getItem(SOUND_STORAGE_KEY);
    if (saved === 'off' || saved === 'false') return false;
    if (saved === 'on' || saved === 'true') return true;
  } catch {
    // Ignore storage errors (private mode / restricted WebView)
  }
  return true;
}

function writeSoundPreference(enabled) {
  try {
    window.localStorage.setItem(SOUND_STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // Ignore storage errors
  }
}

function readVolumePreference(key, fallbackPct) {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw !== null && raw !== '') {
      const n = Number(raw);
      if (Number.isFinite(n)) {
        return Math.round(Math.max(0, Math.min(100, n)));
      }
    }
  } catch {
    // Ignore storage errors
  }
  return fallbackPct;
}

function writeVolumePreference(key, pct) {
  try {
    const clamped = Math.round(Math.max(0, Math.min(100, pct)));
    window.localStorage.setItem(key, String(clamped));
  } catch {
    // Ignore storage errors
  }
}

export class MenuScreen {
  /**
   * @param {{
   *   onPlay: () => void,
   *   getProfile?: () => ReturnType<import('./progression.js').createDefaultProfile>,
   *   onSelectCosmetic?: (id: string) => void,
   * }} options
   */
  constructor(options) {
    this.onPlay = options.onPlay;
    this.getProfile = options.getProfile || null;
    this.onSelectCosmetic = options.onSelectCosmetic || null;
    this.onSelectVehicle = options.onSelectVehicle || null;
    this.onSoundChange = options.onSoundChange || null;
    this.onMusicVolumeChange = options.onMusicVolumeChange || null;
    this.onSfxVolumeChange = options.onSfxVolumeChange || null;
    this.onUiSound = options.onUiSound || null;

    this._previewVehicleId = DEFAULT_VEHICLE_ID;
    this._previewRenderer = null;
    this._previewScene = null;
    this._previewCamera = null;
    this._previewFallbackMat = null;
    this._previewShadowMesh = null;
    this._previewRig = null;
    this._previewBox = new THREE.Box3();
    this._previewSize = new THREE.Vector3();
    this._previewCenter = new THREE.Vector3();
    this._previewCarRadius = 2.35;
    this._previewCarCenterY = 0.56;
    this._previewRequestId = 0;
    this._previewRafId = null;
    this._previewYaw = 0.62;
    this._previewLastTime = 0;
    this._previewDragging = false;
    this._previewDragX = 0;
    this._lastWheelStepTime = 0;

    this.root = document.getElementById('menu-screen');
    this.menuWorldCanvas = document.getElementById('menu-world-canvas');
    this._menuWorld = this.menuWorldCanvas ? new MenuWorld(this.menuWorldCanvas) : null;
    this.btnPlay = document.getElementById('btn-menu-play');
    this.btnProfile = document.getElementById('btn-menu-profile');
    this.menuLevelPill = document.getElementById('menu-level-pill');
    this.btnSettings = document.getElementById('btn-menu-settings');
    this.btnHelp = document.getElementById('btn-menu-help');

    this.profileModal = document.getElementById('modal-profile');
    this.profileLevelBadge = document.getElementById('profile-level-badge');
    this.profileXpText = document.getElementById('profile-xp-text');
    this.profileXpFill = document.getElementById('profile-xp-fill');
    this.profileRaces = document.getElementById('profile-races');
    this.profileWins = document.getElementById('profile-wins');
    this.profilePodiums = document.getElementById('profile-podiums');
    this.profileBestLap = document.getElementById('profile-best-lap');
    this.garageUnlockCount = document.getElementById('garage-unlock-count');
    this.garageLiveryGrid = document.getElementById('garage-livery-grid');
    this.garageVehicleCount = document.getElementById('garage-vehicle-count');
    this.garageCarouselDots = document.getElementById('garage-carousel-dots');
    this.btnPrevCar = document.getElementById('garage-prev-car');
    this.btnNextCar = document.getElementById('garage-next-car');
    this.garagePreviewCanvas = document.getElementById('garage-preview-canvas');
    this.showroomSpecPanel = document.getElementById('showroom-spec-panel');
    this.showroomBottomBar = document.getElementById('showroom-bottom-bar');
    this.garageCarClass = document.getElementById('garage-car-class');
    this.garageCarName = document.getElementById('garage-car-name');
    this.garageCarStatus = document.getElementById('garage-car-status');
    this.garageCarTagline = document.getElementById('garage-car-tagline');
    this.garageCarSelectBtn = document.getElementById('garage-car-select-btn');
    this.statBars = {
      speed: document.getElementById('stat-bar-speed'),
      accel: document.getElementById('stat-bar-accel'),
      handling: document.getElementById('stat-bar-handling'),
      grip: document.getElementById('stat-bar-grip'),
      boost: document.getElementById('stat-bar-boost'),
    };

    this.settingsModal = document.getElementById('modal-settings');
    this.helpModal = document.getElementById('modal-help');
    this.btnSoundToggle = document.getElementById('btn-sound-toggle');
    this.btnHapticsToggle = document.getElementById('btn-haptics-toggle');
    this.soundStateLabel = document.getElementById('sound-state-label');
    this.soundIconOn = document.getElementById('icon-sound-on');
    this.soundIconOff = document.getElementById('icon-sound-off');
    this.settingsVolumeGroup = document.getElementById('settings-volume-group');
    this.sliderMusicVolume = document.getElementById('slider-music-volume');
    this.musicVolumeValue = document.getElementById('music-volume-value');
    this.sliderSfxVolume = document.getElementById('slider-sfx-volume');
    this.sfxVolumeValue = document.getElementById('sfx-volume-value');

    this.soundEnabled = readSoundPreference();
    this.musicVolumePct = readVolumePreference(MUSIC_VOL_STORAGE_KEY, DEFAULT_MUSIC_VOL_PCT);
    this.sfxVolumePct = readVolumePreference(SFX_VOL_STORAGE_KEY, DEFAULT_SFX_VOL_PCT);
    this._syncSoundUI();
    this._syncVolumeUI();

    this.btnPlay.addEventListener('click', () => {
      if (this.onUiSound) this.onUiSound('confirm');
      this.closeModals();
      if (this.onPlay) this.onPlay();
    });

    if (this.btnProfile && this.profileModal) {
      this.btnProfile.addEventListener('click', () => {
        if (this.onUiSound) this.onUiSound('click');
        requestFullscreen();
        const prof = this.getProfile ? this.getProfile() : null;
        if (prof) {
          this._previewVehicleId = prof.selectedVehicle || DEFAULT_VEHICLE_ID;
          this.refreshProfile(prof);
        }
        this._openModal(this.profileModal);
        this._startPreviewLoop();
      });
    }

    if (this.btnPrevCar) {
      this.btnPrevCar.addEventListener('click', () => this._stepPreviewVehicle(-1));
    }
    if (this.btnNextCar) {
      this.btnNextCar.addEventListener('click', () => this._stepPreviewVehicle(1));
    }

    if (this.garageCarSelectBtn) {
      this.garageCarSelectBtn.addEventListener('click', () => {
        const prof = this.getProfile ? this.getProfile() : null;
        if (!prof || !this.onSelectVehicle) return;
        const owned = new Set(prof.unlockedVehicles || []);
        if (owned.has(this._previewVehicleId) && prof.selectedVehicle !== this._previewVehicleId) {
          if (this.onUiSound) this.onUiSound('confirm');
          this.onSelectVehicle(this._previewVehicleId);
        }
      });
    }

    this.btnSettings.addEventListener('click', () => {
      if (this.onUiSound) this.onUiSound('click');
      vibrate(12);
      requestFullscreen();
      this._openModal(this.settingsModal);
    });

    this.btnHelp.addEventListener('click', () => {
      if (this.onUiSound) this.onUiSound('click');
      vibrate(12);
      requestFullscreen();
      this._openModal(this.helpModal);
    });

this.btnSoundToggle.addEventListener('click', () => {
      this.soundEnabled = !this.soundEnabled;
      writeSoundPreference(this.soundEnabled);
      this._syncSoundUI();
      vibrate(10);
      if (this.soundEnabled && this.onUiSound) this.onUiSound('toggle');
    });

    // Haptics toggle — hidden on unsupported devices (iOS, desktop)
    if (this.btnHapticsToggle) {
      const hapticsLabel = document.getElementById('haptics-state-label');
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        this.btnHapticsToggle.hidden = false;
        this.btnHapticsToggle.setAttribute('aria-pressed', String(hapticsEnabled));
        this.btnHapticsToggle.classList.toggle('is-off', !hapticsEnabled);
        if (hapticsLabel) hapticsLabel.textContent = hapticsEnabled ? 'Haptics: ON' : 'Haptics: OFF';
      } else {
        this.btnHapticsToggle.hidden = true;
      }
      this.btnHapticsToggle.addEventListener('click', () => {
        const next = !hapticsEnabled;
        setHapticsEnabled(next);
        this.btnHapticsToggle.setAttribute('aria-pressed', String(next));
        this.btnHapticsToggle.classList.toggle('is-off', !next);
        if (hapticsLabel) hapticsLabel.textContent = next ? 'Haptics: ON' : 'Haptics: OFF';
        vibrate(next ? 15 : 0);
      });
    }

    if (this.sliderMusicVolume) {
      this.sliderMusicVolume.addEventListener('input', () => {
        const pct = Math.round(Math.max(0, Math.min(100, Number(this.sliderMusicVolume.value) || 0)));
        this.musicVolumePct = pct;
        writeVolumePreference(MUSIC_VOL_STORAGE_KEY, pct);
        this._syncVolumeUI();
        if (this.onMusicVolumeChange) this.onMusicVolumeChange(pct / 100);
      });
    }

    if (this.sliderSfxVolume) {
      this.sliderSfxVolume.addEventListener('input', () => {
        const pct = Math.round(Math.max(0, Math.min(100, Number(this.sliderSfxVolume.value) || 0)));
        this.sfxVolumePct = pct;
        writeVolumePreference(SFX_VOL_STORAGE_KEY, pct);
        this._syncVolumeUI();
        if (this.onSfxVolumeChange) this.onSfxVolumeChange(pct / 100);
      });
    }

    // Close buttons and backdrop clicks for all modals
    const closeButtons = this.root.querySelectorAll('[data-close-modal]');
    closeButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.onUiSound) this.onUiSound('back');
        vibrate(10);
        this.closeModals();
      });
    });

    // Backdrop click closes small modals only (Garage is a full-screen showroom closed via Back or Esc)
    [this.settingsModal, this.helpModal].forEach((modal) => {
      if (!modal) return;
      modal.addEventListener('click', (event) => {
        if (event.target === modal) this.closeModals();
      });
    });

    // Safe pointer drag-to-orbit on the 3D showroom canvas (uses the existing single RAF loop)
    if (this.garagePreviewCanvas) {
      this.garagePreviewCanvas.addEventListener('pointerdown', (event) => {
        if (!this.profileModal || this.profileModal.hidden) return;
        this._previewDragging = true;
        this._previewDragX = event.clientX;
        if (this.garagePreviewCanvas.setPointerCapture) {
          try {
            this.garagePreviewCanvas.setPointerCapture(event.pointerId);
          } catch {
            // Ignore capture errors on synthetic events
          }
        }
      });
      this.garagePreviewCanvas.addEventListener('pointermove', (event) => {
        if (!this._previewDragging) return;
        const dx = event.clientX - this._previewDragX;
        this._previewDragX = event.clientX;
        this._previewYaw = (this._previewYaw + dx * 0.0085) % (Math.PI * 2);
      });
      const stopDrag = () => {
        this._previewDragging = false;
      };
      this.garagePreviewCanvas.addEventListener('pointerup', stopDrag);
      this.garagePreviewCanvas.addEventListener('pointercancel', stopDrag);
    }

    // Mouse-wheel browsing on the bottom vehicle selector strip
    if (this.showroomBottomBar) {
      this.showroomBottomBar.addEventListener(
        'wheel',
        (event) => {
          if (!this.profileModal || this.profileModal.hidden) return;
          const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
          if (Math.abs(delta) < 4) return;
          event.preventDefault();
          const now = performance.now();
          if (now - this._lastWheelStepTime < 140) return;
          this._lastWheelStepTime = now;
          this._stepPreviewVehicle(delta > 0 ? 1 : -1);
        },
        { passive: false },
      );
    }

    // Horizontal swipe navigation on the garage spec panel (mobile touch only)
    // Cycles through vehicles without interfering with 3D canvas orbit drag.
    // Uses pointer events (works for touch and pen) with threshold-based detection.
    if (this.showroomSpecPanel) {
      let _swipeStartX = 0;
      let _swipeStartY = 0;
      let _swipeStartTime = 0;

      const onSwipeDown = (event) => {
        if (!this.profileModal || this.profileModal.hidden) return;
        _swipeStartX = event.clientX;
        _swipeStartY = event.clientY;
        _swipeStartTime = performance.now();
      };

      const onSwipeEnd = (event) => {
        if (!this.profileModal || this.profileModal.hidden) return;
        const now = performance.now();
        const elapsed = now - _swipeStartTime;
        const dx = event.clientX - _swipeStartX;
        const dy = event.clientY - _swipeStartY;
        // Swipe: horizontal movement > 40px, vertical < 1.5x horizontal, under 500ms
        if (
          elapsed < 500 &&
          Math.abs(dx) > 40 &&
          Math.abs(dy) < Math.abs(dx) * 1.5
        ) {
          event.preventDefault();
          this._stepPreviewVehicle(dx > 0 ? 1 : -1);
        }
      };

      const onSwipeCancel = () => {
        _swipeStartX = 0;
        _swipeStartY = 0;
        _swipeStartTime = 0;
      };

      this.showroomSpecPanel.addEventListener('pointerdown', onSwipeDown, { passive: true });
      this.showroomSpecPanel.addEventListener('pointerup', onSwipeEnd, { passive: false });
      this.showroomSpecPanel.addEventListener('pointercancel', onSwipeCancel);
    }

    // Keep full-screen showroom crisp on viewport resize
    window.addEventListener('resize', () => {
      if (this.profileModal && !this.profileModal.hidden) {
        this._resizePreviewCanvas();
      }
    });

    window.addEventListener('keydown', (event) => {
      if (this.root.hidden) return;
      if (event.key === 'Escape') {
        this.closeModals();
      } else if (this.profileModal && !this.profileModal.hidden) {
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          this._stepPreviewVehicle(-1);
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          this._stepPreviewVehicle(1);
        }
      }
    });
  }

  refreshProfile(profile) {
    if (!profile) return;
    const info = getLevelInfo(profile.xp);
    if (this.menuLevelPill) {
      this.menuLevelPill.textContent = `Lv. ${info.level}`;
    }
    if (this.profileLevelBadge) {
      this.profileLevelBadge.textContent = info.isMaxLevel ? `Level ${info.level} (MAX)` : `Level ${info.level}`;
    }
    if (this.profileXpText) {
      this.profileXpText.textContent = info.isMaxLevel
        ? `${info.xp} XP`
        : `${info.xpIntoLevel} / ${info.xpForNextLevel} XP`;
    }
    if (this.profileXpFill) {
      this.profileXpFill.style.width = `${Math.round(info.progressRatio * 100)}%`;
    }
    if (this.profileRaces) this.profileRaces.textContent = String(profile.racesCompleted);
    if (this.profileWins) this.profileWins.textContent = String(profile.wins);
    if (this.profilePodiums) this.profilePodiums.textContent = String(profile.podiums);
    if (this.profileBestLap) {
      this.profileBestLap.textContent = profile.bestLapTime !== null ? formatRaceTime(profile.bestLapTime) : '--:--.--';
    }

    const ownedVehicles = new Set(profile.unlockedVehicles || [DEFAULT_VEHICLE_ID]);
    const selectedVehId = profile.selectedVehicle || DEFAULT_VEHICLE_ID;
    if (this._menuWorld) {
      const activeCos = getCosmeticById(profile.selectedCosmetic);
      this._menuWorld.setHeroVehicle(
        selectedVehId,
        activeCos && activeCos.tintHex !== undefined ? activeCos.tintHex : null,
      );
    }
    if (!this._previewVehicleId) this._previewVehicleId = selectedVehId;
    const activeIdx = Math.max(0, VEHICLE_CATALOG.findIndex((v) => v.id === this._previewVehicleId));
    if (this.garageVehicleCount) {
      this.garageVehicleCount.textContent = `${activeIdx + 1} / ${VEHICLE_CATALOG.length}`;
    }
    this._renderVehicleShowcase(profile, ownedVehicles);

    if (this.garageCarouselDots) {
      this.garageCarouselDots.textContent = '';
      // Compact 5-card sliding window centered on the currently previewed car (never a 11-card sheet)
      const total = VEHICLE_CATALOG.length;
      const visibleCount = Math.min(5, total);
      const half = Math.floor(visibleCount / 2);
      for (let offset = -half; offset <= half; offset += 1) {
        const idx = (activeIdx + offset + total) % total;
        const veh = VEHICLE_CATALOG[idx];
        const isUnlocked = ownedVehicles.has(veh.id);
        const isSelected = selectedVehId === veh.id;
        const isPreviewed = idx === activeIdx;

        const card = document.createElement('button');
        card.type = 'button';
        card.className =
          'showroom-car-card' +
          (isPreviewed ? ' is-active' : '') +
          (isSelected ? ' is-equipped' : '') +
          (!isUnlocked ? ' is-locked' : '');
        card.setAttribute('role', 'tab');
        card.setAttribute('aria-selected', String(isPreviewed));

        const accent = document.createElement('span');
        accent.className = 'showroom-card-bar';
        accent.style.backgroundColor = veh.accentCss;

        const nm = document.createElement('span');
        nm.className = 'showroom-card-name';
        nm.textContent = veh.name;

        const sub = document.createElement('span');
        sub.className = 'showroom-card-sub';
        sub.textContent = isSelected ? 'Equipped' : isUnlocked ? veh.vehicleClass : `Lv. ${veh.unlockLevel}`;

        card.append(accent, nm, sub);
        card.addEventListener('click', () => {
          if (this.onUiSound) this.onUiSound('click');
          vibrate(10);
          this._previewVehicleId = veh.id;
          this.refreshProfile(profile);
        });
        this.garageCarouselDots.appendChild(card);
      }
    }

    const owned = new Set(profile.unlockedCosmetics || []);
    if (this.garageUnlockCount) {
      this.garageUnlockCount.textContent = `${owned.size} / ${COSMETIC_CATALOG.length}`;
    }
    if (this.garageLiveryGrid) {
      this.garageLiveryGrid.textContent = '';
      for (let i = 0; i < COSMETIC_CATALOG.length; i += 1) {
        const item = COSMETIC_CATALOG[i];
        const isUnlocked = owned.has(item.id);
        const isSelected = profile.selectedCosmetic === item.id;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'paint-swatch-btn' + (isSelected ? ' is-selected' : '') + (!isUnlocked ? ' is-locked' : '');
        btn.setAttribute('role', 'radio');
        btn.setAttribute('aria-checked', String(isSelected));
        btn.title = isUnlocked ? item.name : `${item.name} (Lv. ${item.unlockLevel})`;
        btn.disabled = !isUnlocked;

        const dot = document.createElement('span');
        dot.className = 'paint-swatch-dot';
        dot.style.backgroundColor = item.colorCss;
        const lbl = document.createElement('span');
        lbl.className = 'paint-swatch-label';
        lbl.textContent = isUnlocked ? item.name : `Lv.${item.unlockLevel}`;
        btn.append(dot, lbl);

        if (isUnlocked && this.onSelectCosmetic) {
          btn.addEventListener('click', () => {
            if (this.onUiSound) this.onUiSound('click');
            this.onSelectCosmetic(item.id);
          });
        }
        this.garageLiveryGrid.appendChild(btn);
      }
    }
  }

  show() {
    if (this.getProfile) {
      this.refreshProfile(this.getProfile());
    }
    this.root.hidden = false;
    if (this._menuWorld && (!this.profileModal || this.profileModal.hidden)) {
      this._menuWorld.start();
    }
  }

  hide() {
    this.root.hidden = true;
    this.closeModals();
    if (this._menuWorld) {
      this._menuWorld.pause();
    }
  }

  isSoundEnabled() {
    return this.soundEnabled;
  }

  getMusicVolume() {
    return this.musicVolumePct / 100;
  }

  getSfxVolume() {
    return this.sfxVolumePct / 100;
  }

  closeModals() {
    this._stopPreviewLoop();
    if (this.profileModal) this.profileModal.hidden = true;
    this.settingsModal.hidden = true;
    this.helpModal.hidden = true;
    if (this._menuWorld && this.root && !this.root.hidden) {
      this._menuWorld.start();
    }
  }

  _stepPreviewVehicle(delta) {
    const idx = Math.max(0, VEHICLE_CATALOG.findIndex((v) => v.id === this._previewVehicleId));
    const nextIdx = (idx + delta + VEHICLE_CATALOG.length) % VEHICLE_CATALOG.length;
    this._previewVehicleId = VEHICLE_CATALOG[nextIdx].id;
    vibrate(10);
    if (this.onUiSound) this.onUiSound('click');
    if (this.getProfile) {
      this.refreshProfile(this.getProfile());
    }
  }

  _renderVehicleShowcase(profile, ownedVehicles) {
    const veh = getVehicleById(this._previewVehicleId || profile.selectedVehicle);
    const cos = getCosmeticById(profile.selectedCosmetic);
    const tintHex = cos && cos.tintHex !== undefined ? cos.tintHex : null;
    const isUnlocked = ownedVehicles.has(veh.id);
    const isSelected = (profile.selectedVehicle || DEFAULT_VEHICLE_ID) === veh.id;

    if (this.garageCarClass) this.garageCarClass.textContent = veh.vehicleClass;
    if (this.garageCarName) this.garageCarName.textContent = veh.name;
    if (this.garageCarTagline) this.garageCarTagline.textContent = veh.tagline;
    if (this.garageCarStatus) {
      this.garageCarStatus.textContent = isSelected
        ? 'Equipped'
        : isUnlocked
          ? 'Unlocked'
          : `Unlocks at Lv. ${veh.unlockLevel}`;
      this.garageCarStatus.className =
        'garage-car-status' + (isSelected ? ' is-selected' : !isUnlocked ? ' is-locked' : '');
    }
    const ds = veh.displayStats;
    if (this.statBars.speed) this.statBars.speed.style.width = `${ds.speed}%`;
    if (this.statBars.accel) this.statBars.accel.style.width = `${ds.accel}%`;
    if (this.statBars.handling) this.statBars.handling.style.width = `${ds.handling}%`;
    if (this.statBars.grip) this.statBars.grip.style.width = `${ds.grip}%`;
    if (this.statBars.boost) this.statBars.boost.style.width = `${ds.boost}%`;

    if (this.garageCarSelectBtn) {
      this.garageCarSelectBtn.disabled = !isUnlocked || isSelected;
      this.garageCarSelectBtn.textContent = isSelected
        ? 'Selected'
        : isUnlocked
          ? 'Select Car'
          : `Locked · Reach Lv. ${veh.unlockLevel}`;
    }

    if (this.profileModal && !this.profileModal.hidden) {
      this._showPreviewVehicle(veh.id, tintHex);
    }
  }

  _ensurePreviewRenderer() {
    if (this._previewRenderer || !this.garagePreviewCanvas) return;
    try {
      const rect = this.garagePreviewCanvas.getBoundingClientRect();
      const w = Math.max(320, Math.round(rect.width || this.garagePreviewCanvas.width || 960));
      const h = Math.max(200, Math.round(rect.height || this.garagePreviewCanvas.height || 540));
      const renderer = new THREE.WebGLRenderer({
        canvas: this.garagePreviewCanvas,
        antialias: true,
        alpha: true,
        powerPreference: 'low-power',
      });
      renderer.shadowMap.enabled = false;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      // Balanced studio exposure (1.02): reveals dark-body contours while preventing white/yellow wash-out
      renderer.toneMappingExposure = 1.02;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      renderer.setSize(w, h, false);

      const scene = new THREE.Scene();
      // Studio lighting (0 shadows): base 3-point rig + showroom floor bounce + soft front-left fill
      // so dark vehicles retain readable panels, arches & wheels throughout 360° rotation
      const fill = new THREE.HemisphereLight(0x9ec8f8, 0x101826, 0.78);
      fill.groundColor.setHex(0x3a4f70);
      fill.intensity = 0.95;
      const key = new THREE.DirectionalLight(0xfff4e0, 2.25);
      key.intensity = 1.82;
      key.position.set(3.8, 5.8, 5.6);
      const rim = new THREE.DirectionalLight(0x8ac4ff, 1.05);
      rim.intensity = 1.18;
      rim.position.set(-5.2, 3.2, -4.0);
      const sideFill = new THREE.DirectionalLight(0xbad6f6, 0.60);
      sideFill.position.set(-4.8, 2.2, 4.6);
      scene.add(fill, key, rim, sideFill);

      // Showroom enclosure, stepped plinth, ceiling LED strips & 4 spotlights (same 5 static draw calls)
      addGarageShowroomLightingAndEnclosure(scene);

      // Sleek showroom turntable disc + illuminated outer rim + grounded contact shadow (same 3 draw calls)
      const floorGeo = new THREE.CircleGeometry(3.25, 36);
      floorGeo.rotateX(-Math.PI / 2);
      const floorMat = new THREE.MeshPhongMaterial({
        color: 0x1f304d,
        specular: new THREE.Color(0x466694),
        shininess: 36,
      });
      const floorMesh = new THREE.Mesh(floorGeo, floorMat);
      floorMesh.position.y = -0.01;
      floorMesh.castShadow = false;
      floorMesh.receiveShadow = false;

      const shadowGeo = new THREE.CircleGeometry(1.98, 28);
      shadowGeo.rotateX(-Math.PI / 2);
      const shadowMat = new THREE.MeshBasicMaterial({
        color: 0x030710,
        transparent: true,
        opacity: 0.48,
        depthWrite: false,
      });
      const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
      shadowMesh.position.y = 0.004;
      shadowMesh.visible = false;
      this._previewShadowMesh = shadowMesh;

      const ringGeo = new THREE.RingGeometry(3.16, 3.27, 36);
      ringGeo.rotateX(-Math.PI / 2);
      const ringMat = new THREE.MeshBasicMaterial({ color: 0x56ccff, transparent: true, opacity: 0.78 });
      const ringMesh = new THREE.Mesh(ringGeo, ringMat);
      ringMesh.position.y = 0.003;
      scene.add(floorMesh, shadowMesh, ringMesh);

      const fov = w / h < 1.0 ? 40 : 33;
      const camera = new THREE.PerspectiveCamera(fov, w / h, 0.2, 40);

      this._previewRenderer = renderer;
      this._previewScene = scene;
      this._previewCamera = camera;
      this._previewFallbackMat = new THREE.MeshLambertMaterial({ vertexColors: true });
      this._framePreviewCamera(w / h);
    } catch {
      // Ignore WebGL unavailability in headless environments
    }
  }

  _framePreviewCamera(aspect = 16 / 9) {
    if (!this._previewCamera) return;
    const isPortrait = aspect < 1.0;
    const fov = isPortrait ? 40 : 33;
    // Scale camera distance proportionally to the mounted vehicle's bounding radius so full bumpers stay uncropped
    const r = Math.max(2.05, Math.min(2.75, this._previewCarRadius || 2.35));
    const dist = (isPortrait ? 2.95 : 2.66) * r;
    const camX = isPortrait ? 0.0 : dist * 0.155;
    const camY = Math.max(1.58, this._previewCarCenterY + dist * 0.195);
    const lookX = isPortrait ? 0.0 : dist * 0.082;
    const lookY = isPortrait ? this._previewCarCenterY * 0.62 : this._previewCarCenterY * 0.88;

    this._previewCamera.fov = fov;
    this._previewCamera.aspect = aspect;
    this._previewCamera.position.set(camX, camY, dist);
    this._previewCamera.lookAt(lookX, lookY, 0);
    this._previewCamera.updateProjectionMatrix();
  }

  _resizePreviewCanvas() {
    if (!this._previewRenderer || !this._previewCamera || !this.garagePreviewCanvas) return;
    const rect = this.garagePreviewCanvas.getBoundingClientRect();
    if (rect.width > 60 && rect.height > 60) {
      this._previewRenderer.setSize(Math.round(rect.width), Math.round(rect.height), false);
      this._framePreviewCamera(rect.width / rect.height);
    }
  }

  _clearPreviewRig() {
    if (this._previewRig) {
      if (this._previewScene && this._previewRig.root.parent === this._previewScene) {
        this._previewScene.remove(this._previewRig.root);
      }
      disposeVehicleVisual(this._previewRig);
      this._previewRig = null;
    }
    if (this._previewShadowMesh) {
      this._previewShadowMesh.visible = false;
    }
  }

  _showPreviewVehicle(vehicleId, tintHex = null) {
    this._ensurePreviewRenderer();
    if (!this._previewScene) return;
    if (
      this._previewRig &&
      !this._previewRig.disposed &&
      this._previewRig.isReady &&
      this._previewRig.root.parent === this._previewScene &&
      this._previewRig.vehicleId === vehicleId
    ) {
      applyVehiclePaintTint(this._previewRig, tintHex);
      return;
    }

    const reqId = (this._previewRequestId += 1);
    this._clearPreviewRig();

    let rig = null;
    const mountReadyRig = (readyRig) => {
      if (
        reqId !== this._previewRequestId ||
        readyRig.disposed ||
        !this._previewScene ||
        (this.profileModal && this.profileModal.hidden)
      ) {
        if (readyRig.root.parent === this._previewScene) {
          this._previewScene.remove(readyRig.root);
        }
        disposeVehicleVisual(readyRig);
        return;
      }
      readyRig.root.rotation.y = 0;
      readyRig.root.updateMatrixWorld(true);
      this._previewBox.setFromObject(readyRig.root);
      if (!this._previewBox.isEmpty()) {
        this._previewBox.getSize(this._previewSize);
        this._previewBox.getCenter(this._previewCenter);
        this._previewCarRadius = Math.hypot(this._previewSize.x * 0.5, this._previewSize.z * 0.5);
        this._previewCarCenterY = Math.max(0.45, this._previewCenter.y);
      }
      readyRig.root.rotation.y = this._previewYaw;
      if (readyRig.root.parent !== this._previewScene) {
        this._previewScene.add(readyRig.root);
      }
      if (this._previewShadowMesh) {
        const sx = Math.max(0.85, Math.min(1.22, (this._previewSize.x || 2.0) * 0.52));
        const sz = Math.max(0.95, Math.min(1.30, (this._previewSize.z || 4.3) * 0.28));
        this._previewShadowMesh.scale.set(sx, 1, sz);
        this._previewShadowMesh.rotation.y = this._previewYaw;
        this._previewShadowMesh.visible = true;
      }
      if (this._previewCamera) {
        this._framePreviewCamera(this._previewCamera.aspect || 16 / 9);
      }
    };

    rig = createVehicleVisual(vehicleId, null, null, null, tintHex, {
      usePlaceholder: false,
      onReady: mountReadyRig,
    });
    this._previewRig = rig;
    // Immediately clear any previous car from the canvas if the selected GLB is still loading
    if (!rig.isReady && this._previewRenderer && this._previewScene && this._previewCamera) {
      this._previewRenderer.render(this._previewScene, this._previewCamera);
    }
  }

  _startPreviewLoop() {
    if (!this.garagePreviewCanvas) return;
    if (this._menuWorld) this._menuWorld.pause();
    const prof = this.getProfile ? this.getProfile() : null;
    const cos = prof ? getCosmeticById(prof.selectedCosmetic) : null;
    this._showPreviewVehicle(this._previewVehicleId, cos ? cos.tintHex : null);
    this._resizePreviewCanvas();
    if (!this._previewRenderer || this._previewRafId !== null) return;
    this._previewLastTime = performance.now();
    const tick = (now) => {
      if (!this.profileModal || this.profileModal.hidden || !this._previewRenderer) {
        this._previewRafId = null;
        return;
      }
      const dt = Math.min(0.05, Math.max(0, (now - this._previewLastTime) / 1000));
      this._previewLastTime = now;
      if (!this._previewDragging) {
        this._previewYaw = (this._previewYaw + dt * 0.32) % (Math.PI * 2);
      }
      if (this._previewRig && this._previewRig.isReady) {
        this._previewRig.root.rotation.y = this._previewYaw;
        if (this._previewShadowMesh) {
          this._previewShadowMesh.rotation.y = this._previewYaw;
        }
      }
      this._previewRenderer.render(this._previewScene, this._previewCamera);
      this._previewRafId = requestAnimationFrame(tick);
    };
    this._previewRafId = requestAnimationFrame(tick);
  }

  _stopPreviewLoop() {
    this._previewDragging = false;
    this._previewRequestId += 1;
    if (this._previewRafId !== null) {
      cancelAnimationFrame(this._previewRafId);
      this._previewRafId = null;
    }
    this._clearPreviewRig();
  }

  _openModal(modal) {
    if (modal === this.profileModal && this._menuWorld) {
      this._menuWorld.pause();
    }
    this._stopPreviewLoop();
    if (this.profileModal) this.profileModal.hidden = true;
    this.settingsModal.hidden = true;
    this.helpModal.hidden = true;
    modal.hidden = false;
  }

  _syncSoundUI() {
    this.btnSoundToggle.setAttribute('aria-pressed', String(this.soundEnabled));
    this.btnSoundToggle.classList.toggle('is-off', !this.soundEnabled);
    this.soundStateLabel.textContent = this.soundEnabled ? 'Sound: ON' : 'Sound: OFF';
    this.soundIconOn.hidden = !this.soundEnabled;
    this.soundIconOff.hidden = this.soundEnabled;
    if (this.settingsVolumeGroup) {
      this.settingsVolumeGroup.classList.toggle('is-muted', !this.soundEnabled);
    }
  }

  _syncVolumeUI() {
    if (this.sliderMusicVolume) {
      this.sliderMusicVolume.value = String(this.musicVolumePct);
    }
    if (this.musicVolumeValue) {
      this.musicVolumeValue.textContent = `${this.musicVolumePct}%`;
    }
    if (this.sliderSfxVolume) {
      this.sliderSfxVolume.value = String(this.sfxVolumePct);
    }
    if (this.sfxVolumeValue) {
      this.sfxVolumeValue.textContent = `${this.sfxVolumePct}%`;
    }
  }
}
