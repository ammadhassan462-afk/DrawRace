// Stage 4.1 / 4.1.2 / 4.1.3B: Lightweight Web Audio 4-layer RPM engine + streaming music & SFX system.
// Zero external dependencies, zero per-frame allocations, strict autoplay & lifecycle hygiene.

const MENU_MUSIC_SRC = './assets/audio/menu-music-loop.mp3';
const RACE_MUSIC_SRC = './assets/audio/race-music.mp3';
const TIRE_SKID_SRC = './assets/audio/tire-skid.mp3';
const COUNTDOWN_SEQ_SRC = './assets/audio/countdown-sequence.mp3';

const SFX_SAMPLE_URLS = {
  engineIdle: './assets/audio/engine-idle.wav',
  engineLow: './assets/audio/engine-low.wav',
  engineMid: './assets/audio/engine-mid.wav',
  engineHigh: './assets/audio/engine-high.wav',
  gearShift: './assets/audio/gear-shift.wav',
  impactLight: './assets/audio/impact-light.ogg',
  impactMedium: './assets/audio/impact-medium.ogg',
  impactHeavy: './assets/audio/impact-heavy.ogg',
  landing: './assets/audio/landing.ogg',
  countdownTick: './assets/audio/countdown-tick.ogg',
  lap: './assets/audio/lap.ogg',
  finish: './assets/audio/finish.ogg',
  uiButton: './assets/audio/ui-button.mp3',
};

const MENU_MUSIC_VOLUME = 0.30;
const RACE_MUSIC_VOLUME = 0.22;
const DEFAULT_MUSIC_VOLUME = 0.65;
const DEFAULT_SFX_VOLUME = 1.0;
const ENGINE_BUS_MAX_GAIN = 0.46;
const SKID_MAX_VOLUME = 1.0;
const COUNTDOWN_VOLUME = 0.78;
const MASTER_SFX_GAIN = 1.20;

// Stage 4.1.4: Pooled distance-aware AI opponent engine voices (strictly subordinate to player engine)
export const MAX_AI_ENGINE_VOICES = 2;
const AI_ENGINE_MAX_GAIN = 0.14;        // Strictly < 1/3 of player ENGINE_BUS_MAX_GAIN (0.46)
const AI_ENGINE_NEAR_DIST = 14.0;       // Full AI mix gain within 14 world units
const AI_ENGINE_FAR_DIST = 54.0;        // Completely silent beyond 54 world units
const AI_ENGINE_FAR_DIST_SQ = AI_ENGINE_FAR_DIST * AI_ENGINE_FAR_DIST;

// Pre-allocated scratch arrays for zero-allocation nearest-bot selection
const _aiNearIdx = [-1, -1];
const _aiNearDistSq = [Infinity, Infinity];

/**
 * Pure, zero-allocation distance attenuation curve for AI opponent engine audio.
 * Returns 1.0 inside nearDist, smooth quadratic rolloff to 0.0 at farDist, and 0.0 beyond.
 * @param {number} dist
 * @returns {number}
 */
export function computeAiDistanceAttenuation(dist) {
  if (!Number.isFinite(dist) || dist >= AI_ENGINE_FAR_DIST) return 0;
  if (dist <= AI_ENGINE_NEAR_DIST) return 1;
  const t = (dist - AI_ENGINE_NEAR_DIST) / (AI_ENGINE_FAR_DIST - AI_ENGINE_NEAR_DIST);
  const inv = 1 - t;
  return inv * inv;
}

// Simulated 5-gear racing RPM thresholds (audio-only, zero physics impact)
// Stage 4.1.3C: Widened RPM bands so Idle/Low/Mid/High layers are all perceptibly active across a lap
const GEAR_UPSHIFT_SPEEDS = [0.24, 0.46, 0.67, 0.86, 9.99];
const GEAR_LOW_SPEEDS = [0.0, 0.18, 0.40, 0.61, 0.80];
const GEAR_RPM_FLOORS = [0.06, 0.24, 0.34, 0.44, 0.52];
const GEAR_SHIFT_HYSTERESIS = 0.035;
const GEAR_SHIFT_DIP_DURATION = 0.14;

// Cooldowns in seconds to prevent rapid overlapping SFX spam
const COOLDOWN_BOOST = 0.35;
const COOLDOWN_COLLISION = 0.18;
const COOLDOWN_JUMP = 0.30;
const COOLDOWN_LANDING = 0.20;
const COOLDOWN_SHIFT = 0.22;
const COOLDOWN_UI = 0.06;

// Stage 4.1.5: Cap concurrent non-critical one-shot SFX voices to prevent overlap mud on rapid events
const MAX_CONCURRENT_ONESHOTS = 8;

const HALF_PI = Math.PI * 0.5;

// Pre-allocated scratch object for per-frame 4-layer RPM crossfade evaluation (zero GC)
const _rpmBlendScratch = {
  idle: 1,
  low: 0,
  mid: 0,
  high: 0,
  idleRate: 1,
  lowRate: 1,
  midRate: 1,
  highRate: 1,
};

function clampUnit(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Pure, zero-allocation equal-power 4-band RPM crossfade & bounded pitch calculator.
 * Keeps every engine layer within natural playbackRate bounds (~0.84x - 1.15x) so no band
 * stretches unnaturally while crossfades preserve smooth, constant perceived loudness.
 *
 * @param {number} rpm - normalized engine RPM [0..1.08]
 * @param {typeof _rpmBlendScratch} out
 */
export function computeEngineLayerWeights(rpm, out) {
  const r = Math.max(0, Math.min(1.08, Number.isFinite(rpm) ? rpm : 0));

  // Equal-power cos/sin crossfade bands tuned so Low, Mid, and High are all clearly distinct:
  // Idle -> Low  : 0.12 .. 0.30
  // Low  -> Mid  : 0.36 .. 0.58
  // Mid  -> High : 0.62 .. 0.84
  let idle = 0;
  let low = 0;
  let mid = 0;
  let high = 0;

  if (r <= 0.12) {
    idle = 1;
  } else if (r < 0.30) {
    const t = (r - 0.12) / 0.18;
    idle = Math.cos(t * HALF_PI);
    low = Math.sin(t * HALF_PI);
  } else if (r <= 0.36) {
    low = 1;
  } else if (r < 0.58) {
    const t = (r - 0.36) / 0.22;
    low = Math.cos(t * HALF_PI);
    mid = Math.sin(t * HALF_PI);
  } else if (r <= 0.62) {
    mid = 1;
  } else if (r < 0.84) {
    const t = (r - 0.62) / 0.22;
    mid = Math.cos(t * HALF_PI);
    high = Math.sin(t * HALF_PI);
  } else {
    high = 1;
  }

  out.idle = idle;
  out.low = low;
  out.mid = mid;
  out.high = high;

  // Natural per-band pitch bend (~0.82x - 1.24x) for perceptible acceleration & load character
  out.idleRate = 0.92 + clamp01(r / 0.30) * 0.16;
  out.lowRate = 0.82 + clamp01((r - 0.12) / 0.46) * 0.38;
  out.midRate = 0.82 + clamp01((r - 0.36) / 0.48) * 0.40;
  out.highRate = 0.84 + clamp01((r - 0.62) / 0.46) * 0.40;
  return out;
}

function defaultNowSec() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now() * 0.001
    : Date.now() * 0.001;
}

function getNativeAudioContextCtor() {
  if (typeof window === 'undefined') return null;
  return window.AudioContext || window.webkitAudioContext || null;
}

function defaultCreateAudioElement(src, options = {}) {
  if (typeof Audio === 'undefined') return null;
  const el = new Audio(src);
  el.loop = options.loop !== false;
  el.preload = options.preload || 'metadata';
  el.volume = options.volume !== undefined ? options.volume : 0.25;
  if (options.disablePreservePitch) {
    if ('preservesPitch' in el) el.preservesPitch = false;
    if ('mozPreservesPitch' in el) el.mozPreservesPitch = false;
    if ('webkitPreservesPitch' in el) el.webkitPreservesPitch = false;
  }
  return el;
}

export class AudioManager {
  /**
   * @param {{
   *   enabled?: boolean,
   *   musicVolume?: number,
   *   sfxVolume?: number,
   *   AudioContextCtor?: typeof AudioContext | null,
   *   createAudioElement?: (src: string, options?: object) => HTMLAudioElement | null,
   *   fetchImpl?: typeof fetch | null,
   *   nowFn?: () => number,
   * }} [options]
   */
  constructor(options = {}) {
    this._enabled = options.enabled !== false;
    this._musicVolume = clampUnit(options.musicVolume, DEFAULT_MUSIC_VOLUME);
    this._sfxVolume = clampUnit(options.sfxVolume, DEFAULT_SFX_VOLUME);
    this._AudioContextCtor =
      options.AudioContextCtor !== undefined ? options.AudioContextCtor : getNativeAudioContextCtor();
    this._createAudioElement =
      options.createAudioElement !== undefined ? options.createAudioElement : defaultCreateAudioElement;
    this._fetchImpl =
      options.fetchImpl !== undefined
        ? options.fetchImpl
        : typeof fetch === 'function'
          ? fetch.bind(globalThis)
          : null;
    this._nowFn = options.nowFn || defaultNowSec;

    this._disposed = false;
    this._unlocked = false;
    this._pageHidden = typeof document !== 'undefined' ? Boolean(document.hidden) : false;

    // Web Audio core nodes (created ONCE on first user gesture unlock)
    this._ctx = null;
    this._masterGain = null;
    this._noiseBuffer = null;

    // Stage 4.1.3B: Sample-accurate 4-layer Web Audio engine chain (routed into _masterGain -> SFX Vol)
    this._engineFilter = null;
    this._engineBusGain = null;
    this._engineGains = null; // { idle, low, mid, high } GainNodes (pre-allocated once on unlock)
    this._engineSources = null; // { idle, low, mid, high } active AudioBufferSourceNodes while racing
    this._engineDesired = false;
    this._engineLayersRunning = false;

    // Stage 4.1.4: Pooled distance-aware AI opponent engine voices (max MAX_AI_ENGINE_VOICES = 2)
    this._aiVoices = null; // Pre-allocated array of { filter, gain, source, botIndex, smoothedRate, smoothedGain, prevSpeed }
    this._aiVoicesRunning = false;

    // Reusable streaming audio elements (never decoded into PCM RAM, never duplicated)
    this._menuMusic = null;
    this._raceMusic = null;
    this._skidAudio = null;
    this._countdownAudio = null;

    this._desiredMusic = 'none'; // 'none' | 'menu' | 'race'
    this._menuMusicPlaying = false;
    this._raceMusicPlaying = false;

    // Recorded tire-skid state (triggered only during genuine drift/scrub on road)
    this._skidEnabled = true;
    this._skidActive = false;
    this._smoothedSkidVol = 0;
    this._lastSkidVol = -1;
    this._lastSkidRate = -1;

    // Decoded AudioBuffer cache (4 seamless WAV engine loops + gear shift + Kenney CC0 SFX)
    this._buffers = Object.create(null);
    this._samplesLoading = false;

    // Event deduplication & cooldown state (reset per race)
    this._lastCountdownStep = null;
    this._countdownSeqFailed = false;
    this._lastLapPlayed = 1;
    this._finishPlayed = false;
    this._resultStampPlayed = false;
    this._lastBoostTime = -10;
    this._lastCollisionTime = -10;
    this._lastJumpTime = -10;
    this._lastLandingTime = -10;
    this._lastShiftTime = -10;
    this._lastUiTime = -10;
    this._activeOneShots = 0;

    // Simulated 5-gear RPM & load telemetry state (zero per-frame allocations)
    this._smoothedSpeedRatio = 0;
    this._smoothedThrottle = 0;
    this._smoothedCornerLoad = 0;
    this._engineGear = 0; // 0..4
    this._engineRpm = 0; // [0..1.08]
    this._shiftDipTimer = 0;
    this._engineFade = 0;

    // Active app state ('MENU' | 'DRAW' | 'COUNTDOWN' | 'RACE' | 'FINISH')
    this._appState = 'MENU';

    // Note: visibilitychange/blur/focus lifecycle is owned by RaceScene via the
    // interruption system. AudioManager exposes pause()/resume() for RaceScene to call,
    // preventing two independent systems from fighting over audio state.
  }

  /**
   * Must be called inside a genuine user gesture (click/pointerdown/keydown).
   * Safe to call repeatedly — idempotent and never duplicates nodes or streaming elements.
   */
  unlock() {
    if (this._disposed) return false;
    this._unlocked = true;

    if (!this._ctx && this._AudioContextCtor) {
      try {
        const ctx = new this._AudioContextCtor();
        this._ctx = ctx;

        const master = ctx.createGain();
        master.gain.value = this._enabled && !this._pageHidden ? MASTER_SFX_GAIN * this._sfxVolume : 0;
        master.connect(ctx.destination);
        this._masterGain = master;

        this._noiseBuffer = this._createNoiseBuffer(ctx);
        this._initEngineBus(ctx, master);
        this._preloadSamples(ctx);
      } catch {
        this._ctx = null;
        this._masterGain = null;
      }
    }

    if (this._ctx && this._ctx.state === 'suspended' && this._enabled && !this._pageHidden) {
      try {
        const p = this._ctx.resume();
        if (p && typeof p.catch === 'function') p.catch(() => { });
      } catch {
        // Ignore resume rejection
      }
    }

    if (this._createAudioElement) {
      if (!this._menuMusic) {
        try {
          const vol = MENU_MUSIC_VOLUME * this._musicVolume;
          this._menuMusic = this._createAudioElement(MENU_MUSIC_SRC, {
            loop: true,
            preload: 'auto',
            volume: vol,
          });
          if (this._menuMusic) {
            this._menuMusic.loop = true;
            this._menuMusic.volume = vol;
            this._menuMusic.muted = !this._enabled || this._musicVolume <= 0;
          }
        } catch {
          this._menuMusic = null;
        }
      }

      if (!this._raceMusic) {
        try {
          const vol = RACE_MUSIC_VOLUME * this._musicVolume;
          this._raceMusic = this._createAudioElement(RACE_MUSIC_SRC, {
            loop: true,
            preload: 'metadata',
            volume: vol,
          });
          if (this._raceMusic) {
            this._raceMusic.loop = true;
            this._raceMusic.volume = vol;
            this._raceMusic.muted = !this._enabled || this._musicVolume <= 0;
          }
        } catch {
          this._raceMusic = null;
        }
      }

      if (!this._skidAudio) {
        try {
          this._skidAudio = this._createAudioElement(TIRE_SKID_SRC, {
            loop: true,
            preload: 'auto',
            volume: 0,
            disablePreservePitch: true,
          });
          if (this._skidAudio) {
            this._skidAudio.loop = true;
            this._skidAudio.volume = 0;
            this._skidAudio.muted = !this._enabled || this._sfxVolume <= 0;
          }
        } catch {
          this._skidAudio = null;
        }
      }

      if (!this._countdownAudio) {
        try {
          const vol = COUNTDOWN_VOLUME * this._sfxVolume;
          this._countdownAudio = this._createAudioElement(COUNTDOWN_SEQ_SRC, {
            loop: false,
            preload: 'auto',
            volume: vol,
          });
          if (this._countdownAudio) {
            this._countdownAudio.loop = false;
            this._countdownAudio.volume = vol;
            this._countdownAudio.muted = !this._enabled || this._sfxVolume <= 0;
          }
        } catch {
          this._countdownAudio = null;
        }
      }
    }

    // Start deferred music/engine cleanly now that user interaction has unlocked audio
    if (this._enabled && !this._pageHidden) {
      this._syncDesiredMusic();
      if (this._engineDesired) {
        this._startEngineLayers();
      }
    }

    return Boolean(this._ctx || this._menuMusic || this._raceMusic);
  }

  /**
   * Stage 4.1.5: Lightweight user-gesture recovery for OS/browser AudioContext suspension
   * (e.g. after returning from a background tab or mobile phone lock).
   * Safe to call on pointerdown/keydown — fast no-op when already running.
   */
  ensureRunning() {
    if (this._disposed || !this._enabled || this._pageHidden) return;
    if (!this._unlocked) {
      this.unlock();
      return;
    }
    if (this._ctx && this._ctx.state === 'suspended') {
      try {
        const p = this._ctx.resume();
        if (p && typeof p.catch === 'function') p.catch(() => { });
      } catch {
        // Ignore
      }
    }
    this._syncDesiredMusic();
    if (this._engineDesired && !this._engineLayersRunning) {
      this._startEngineLayers();
    }
  }

  isUnlocked() {
    return this._unlocked;
  }

  isEnabled() {
    return this._enabled;
  }

  getMusicVolume() {
    return this._musicVolume;
  }

  getSfxVolume() {
    return this._sfxVolume;
  }

  /**
   * Adjust shared Music volume (0..1) for both menu music and racing music immediately.
   * Never alters SFX volume and never recreates audio elements.
   * @param {number} level
   */
  setMusicVolume(level) {
    const next = clampUnit(level, this._musicVolume);
    this._musicVolume = next;

    const musicMuted = !this._enabled || this._pageHidden || next <= 0;
    if (this._menuMusic) {
      try {
        this._menuMusic.volume = MENU_MUSIC_VOLUME * next;
        this._menuMusic.muted = musicMuted;
      } catch {
        // Ignore
      }
    }
    if (this._raceMusic) {
      try {
        this._raceMusic.volume = RACE_MUSIC_VOLUME * next;
        this._raceMusic.muted = musicMuted;
      } catch {
        // Ignore
      }
    }
    // Stage 4.1.5: If raised above 0% while unlocked & active, ensure desired music is playing without restarting
    if (next > 0 && this._enabled && !this._pageHidden && this._unlocked) {
      this._syncDesiredMusic();
    }
  }

  /**
   * Adjust shared SFX volume (0..1) for engine, tire skid, countdown, gameplay SFX, and UI sounds.
   * Engine layers route directly through _masterGain so they respond immediately without restarting.
   * @param {number} level
   */
  setSfxVolume(level) {
    const next = clampUnit(level, this._sfxVolume);
    this._sfxVolume = next;

    if (this._masterGain && this._ctx) {
      const now = this._ctx.currentTime;
      const target = this._enabled && !this._pageHidden ? MASTER_SFX_GAIN * next : 0;
      this._masterGain.gain.setTargetAtTime(target, now, 0.02);
    }

    const sfxMuted = !this._enabled || this._pageHidden || next <= 0;
    if (this._countdownAudio) {
      try {
        this._countdownAudio.volume = COUNTDOWN_VOLUME * next;
        this._countdownAudio.muted = sfxMuted;
      } catch {
        // Ignore
      }
    }
    if (this._skidAudio) {
      try {
        this._skidAudio.muted = sfxMuted;
        const skidVol = this._lastSkidVol >= 0 ? this._lastSkidVol : 0;
        this._skidAudio.volume = skidVol * next;
      } catch {
        // Ignore
      }
    }
    // Stage 4.1.5: If raised above 0% during active race, ensure engine layers are running
    if (next > 0 && this._enabled && !this._pageHidden && this._engineDesired && !this._engineLayersRunning) {
      this._startEngineLayers();
    }
  }

  /**
   * Honors the Settings Sound ON/OFF toggle immediately across music, engine, SFX, and UI.
   * Restores saved Music and SFX volume levels when re-enabled.
   * @param {boolean} enabled
   */
  setEnabled(enabled) {
    const next = Boolean(enabled);
    if (next === this._enabled) return;
    this._enabled = next;

    if (this._masterGain && this._ctx) {
      const now = this._ctx.currentTime;
      const target = this._enabled && !this._pageHidden ? MASTER_SFX_GAIN * this._sfxVolume : 0;
      this._masterGain.gain.setTargetAtTime(target, now, 0.02);
    }

    if (!this._enabled) {
      this._stopEngineLayers();
      this._pauseSkid(false);
      this._pauseCountdown(true);
      this._pauseMenuMusic(false);
      this._pauseRaceMusic(false);
    } else if (!this._pageHidden) {
      if (this._ctx && this._ctx.state === 'suspended') {
        try {
          const p = this._ctx.resume();
          if (p && typeof p.catch === 'function') p.catch(() => { });
        } catch {
          // Ignore
        }
      }
      this.setMusicVolume(this._musicVolume);
      this.setSfxVolume(this._sfxVolume);
      this._syncDesiredMusic();
      if (this._engineDesired) {
        this._startEngineLayers();
      }
    }
  }

  /**
   * Synchronize audio lifecycle with top-level app state:
   * MENU | DRAW -> stop race audio & race music; play/keep dedicated menu music (never restarts MENU<->DRAW)
   * COUNTDOWN   -> stop menu music; start/keep dedicated racing music (engine stays silent for clean countdown)
   * RACE        -> keep racing music seamlessly; start 4-layer sample-accurate Web Audio engine
   * FINISH      -> stop engine & racing music so finish fanfare breathes cleanly
   * @param {'MENU' | 'DRAW' | 'COUNTDOWN' | 'RACE' | 'FINISH'} nextState
   */
  setAppState(nextState) {
    if (this._disposed) return;
    const prevState = this._appState;
    this._appState = nextState;

    if (nextState === 'MENU' || nextState === 'DRAW') {
      const wasInRaceArea = prevState === 'COUNTDOWN' || prevState === 'RACE' || prevState === 'FINISH';
      this._engineDesired = false;
      this._desiredMusic = 'menu';
      if (wasInRaceArea || this._engineLayersRunning || this._raceMusicPlaying) {
        this._stopEngineLayers();
        this._pauseCountdown(true);
        this._pauseRaceMusic(true);
        this.resetRaceState();
      }
      if (this._enabled && !this._pageHidden && this._unlocked) {
        this._ensureMenuMusicPlaying();
      }
      return;
    }

    if (nextState === 'COUNTDOWN') {
      this._pauseMenuMusic(true);
      this._desiredMusic = 'race';
      this._engineDesired = false;
      this._skidActive = false;
      this._stopEngineLayers();
      if (this._enabled && !this._pageHidden && this._unlocked) {
        this._ensureRaceMusicPlaying();
      }
      return;
    }

    if (nextState === 'RACE') {
      this._pauseMenuMusic(true);
      this._desiredMusic = 'race';
      this._engineDesired = true;
      // Never restart race music if already playing from COUNTDOWN; start seamless 4-layer engine
      if (this._enabled && !this._pageHidden && this._unlocked) {
        this._ensureRaceMusicPlaying();
        this._startEngineLayers();
      }
      return;
    }

    if (nextState === 'FINISH') {
      this._desiredMusic = 'none';
      this._engineDesired = false;
      this._pauseSkid(true);
      this._stopEngineLayers();
      this._pauseCountdown(true);
      this._pauseRaceMusic(true);
    }
  }

  /**
   * Reset per-race event guards and simulated engine/skid state on Race Again / new race.
   * Never recreates streaming elements or Web Audio bus nodes.
   */
  resetRaceState() {
    this._lastCountdownStep = null;
    this._countdownSeqFailed = false;
    this._lastLapPlayed = 1;
    this._finishPlayed = false;
    this._resultStampPlayed = false;
    this._lastBoostTime = -10;
    this._lastCollisionTime = -10;
    this._lastJumpTime = -10;
    this._lastLandingTime = -10;
    this._lastShiftTime = -10;
    this._smoothedSpeedRatio = 0;
    this._smoothedThrottle = 0;
    this._smoothedCornerLoad = 0;
    this._engineGear = 0;
    this._engineRpm = 0;
    this._shiftDipTimer = 0;
    this._engineFade = 0;
    this._smoothedSkidVol = 0;
    this._lastSkidVol = -1;
    this._lastSkidRate = -1;
    this._pauseSkid(true);
    this._stopEngineLayers();
    this._pauseCountdown(true);
  }

  /**
   * Immediately stop continuous engine & skid audio.
   */
  stopContinuousRaceAudio() {
    this._engineDesired = false;
    this._pauseSkid(true);
    this._stopEngineLayers();
    this._pauseCountdown(true);
  }

  /**
   * Stage 4.1.3B / 4.1.3C: Sample-accurate 4-layer Web Audio RPM engine & recorded tire-skid update.
   * Responds perceptibly to speed, throttle/load, coasting, braking, cornering load, simulated
   * 5-gear shifts, and boost. Strictly zero per-frame allocations and zero Web Audio node creations.
   *
   * @param {number} dt - frame delta seconds
   * @param {number} speedRatio - normalized speed [0..1.35]
   * @param {boolean} isAccelerating
   * @param {boolean} isBoosting
   * @param {boolean} isAirborne
   * @param {boolean} skidActive
   * @param {number} skidIntensity
   * @param {number} [cornerLoad=0] - normalized centripetal cornering load [0..1] from playerPhysics
   * @param {boolean} [isBraking=false]
   */
  updateDrive(
    dt,
    speedRatio,
    isAccelerating,
    isBoosting,
    isAirborne,
    skidActive,
    skidIntensity,
    cornerLoad = 0,
    isBraking = false,
  ) {
    if (this._disposed || !this._enabled || this._pageHidden || !this._engineDesired) {
      if (this._skidActive) this._pauseSkid(false);
      return;
    }

    const clampedDt = dt > 0 ? Math.min(dt, 0.05) : 0.016;
    const clampedSpeed = Math.max(0, Math.min(1.35, Number.isFinite(speedRatio) ? speedRatio : 0));
    const clampedCorner = Math.max(0, Math.min(1, Number.isFinite(cornerLoad) ? cornerLoad : 0));
    const throttleTarget = isAccelerating || isBoosting ? 1 : 0;

    // Smooth race-start fade-in (~0.20s) so launch never pops abruptly
    if (this._engineFade < 1) {
      this._engineFade = Math.min(1, this._engineFade + clampedDt * 5.0);
    }

    // Asymmetric smoothing: responsive on acceleration, natural settle on coasting/deceleration
    const speedRate = clampedSpeed >= this._smoothedSpeedRatio ? 7.0 : 4.2;
    const throttleRate = throttleTarget > this._smoothedThrottle ? 9.0 : 4.5;
    this._smoothedSpeedRatio += (clampedSpeed - this._smoothedSpeedRatio) * (1 - Math.exp(-speedRate * clampedDt));
    this._smoothedThrottle += (throttleTarget - this._smoothedThrottle) * (1 - Math.exp(-throttleRate * clampedDt));
    this._smoothedCornerLoad +=
      (clampedCorner - this._smoothedCornerLoad) * (1 - Math.exp(-7.5 * clampedDt));

    // Lightweight simulated 5-gear state with hysteresis (audio-only, zero physics impact)
    const s = this._smoothedSpeedRatio;
    if (this._engineGear < 4 && s > GEAR_UPSHIFT_SPEEDS[this._engineGear]) {
      this._engineGear += 1;
      this._shiftDipTimer = GEAR_SHIFT_DIP_DURATION;
      this._playGearShiftTransient();
    } else if (this._engineGear > 0 && s < GEAR_UPSHIFT_SPEEDS[this._engineGear - 1] - GEAR_SHIFT_HYSTERESIS) {
      this._engineGear -= 1;
      this._shiftDipTimer = 0;
    }

    if (this._shiftDipTimer > 0) {
      this._shiftDipTimer = Math.max(0, this._shiftDipTimer - clampedDt);
    }

    // Normalized RPM within the current simulated gear [0..1.08]
    const gLow = GEAR_LOW_SPEEDS[this._engineGear];
    const gHigh = this._engineGear < 4 ? GEAR_UPSHIFT_SPEEDS[this._engineGear] : 1.24;
    const gearSpan = Math.max(0.12, gHigh - gLow);
    const gearProgress = Math.max(0, Math.min(1, (s - gLow) / gearSpan));
    const rpmFloor = GEAR_RPM_FLOORS[this._engineGear];
    const baseGearRpm = rpmFloor + gearProgress * (0.86 - rpmFloor);

    // Distinct throttle/load, coasting, cornering load, boost, and shift-dip contributions:
    // - Full throttle lifts RPM noticeably (+0.16) even at steady speed; coasting settles into lower band
    // - Cornering under load adds subtle mechanical strain (+0.05) + warmer resonant tone
    const throttleLift = this._smoothedThrottle * 0.16;
    const cornerRpmStrain = this._smoothedCornerLoad * this._smoothedThrottle * 0.05;
    const boostLift = isBoosting ? 0.10 : 0;
    const airLift = isAirborne && isAccelerating ? 0.045 : 0;
    const brakeDrop = isBraking && !isAccelerating ? 0.05 : 0;
    const shiftFrac = this._shiftDipTimer / GEAR_SHIFT_DIP_DURATION;
    const shiftRpmDip = shiftFrac * 0.24;

    const targetRpm = Math.max(
      0.02,
      Math.min(
        1.08,
        baseGearRpm + throttleLift + cornerRpmStrain + boostLift + airLift - brakeDrop - shiftRpmDip,
      ),
    );

    const rpmSmooth = targetRpm >= this._engineRpm ? 9.5 : 5.8;
    this._engineRpm += (targetRpm - this._engineRpm) * (1 - Math.exp(-rpmSmooth * clampedDt));

    // Stage 4.1.5: Self-heal if RACE entered before buffers/context were ready (never duplicates)
    if (!this._engineLayersRunning && this._hasAllEngineBuffers()) {
      this._startEngineLayers();
    }

    // Apply equal-power 4-layer crossfade & per-band pitch bends (zero allocations)
    if (this._engineLayersRunning && this._ctx && this._engineGains && this._engineSources) {
      computeEngineLayerWeights(this._engineRpm, _rpmBlendScratch);
      const now = this._ctx.currentTime;

      this._engineGains.idle.gain.setTargetAtTime(_rpmBlendScratch.idle, now, 0.03);
      this._engineGains.low.gain.setTargetAtTime(_rpmBlendScratch.low, now, 0.03);
      this._engineGains.mid.gain.setTargetAtTime(_rpmBlendScratch.mid, now, 0.03);
      this._engineGains.high.gain.setTargetAtTime(_rpmBlendScratch.high, now, 0.03);

      this._engineSources.idle.playbackRate.setTargetAtTime(_rpmBlendScratch.idleRate, now, 0.035);
      this._engineSources.low.playbackRate.setTargetAtTime(_rpmBlendScratch.lowRate, now, 0.035);
      this._engineSources.mid.playbackRate.setTargetAtTime(_rpmBlendScratch.midRate, now, 0.035);
      this._engineSources.high.playbackRate.setTargetAtTime(_rpmBlendScratch.highRate, now, 0.035);

      // Load lowpass filter + subtle cornering resonance:
      // - Coasting: warm ~950-1900 Hz; Full throttle: open ~5500-9200 Hz; Boost: ~10500 Hz
      // - Cornering under load: slightly throatier midrange resonance (Q 0.7 -> 1.55) & warmer cutoff
      const rawCutoff =
        950 +
        this._engineRpm * 1650 +
        this._smoothedThrottle * 4800 +
        (isBoosting ? 2000 : 0) -
        this._smoothedCornerLoad * 750 -
        (isBraking && !isAccelerating ? 250 : 0);
      this._engineFilter.frequency.setTargetAtTime(Math.max(700, Math.min(10500, rawCutoff)), now, 0.045);
      this._engineFilter.Q.setTargetAtTime(0.7 + this._smoothedCornerLoad * 0.85, now, 0.05);

      // Engine bus gain: clearly audible warm coasting (~0.52x), full presence under acceleration (~0.95x),
      // subtle extra weight under cornering load & boost, brief dip on gear upshift
      const shiftVolDip = 1 - shiftFrac * 0.16;
      const loadFactor =
        0.52 +
        this._smoothedThrottle * 0.38 +
        this._smoothedCornerLoad * 0.06 +
        (isBoosting ? 0.10 : 0);
      const targetBusGain = ENGINE_BUS_MAX_GAIN * Math.min(1.12, loadFactor) * shiftVolDip * this._engineFade;
      this._engineBusGain.gain.setTargetAtTime(targetBusGain, now, 0.04);
    }

    // Recorded tire-skid audio: activates ONLY during genuine drift/scrub on ground with smooth fade in/out
    if (this._skidEnabled && this._skidAudio) {
      const genuineSkid = Boolean(skidActive && skidIntensity > 0.02 && !isAirborne);
      if (genuineSkid) {
        const clampedInt = Math.max(0, Math.min(1, skidIntensity));
        const targetSkidVol = Math.min(SKID_MAX_VOLUME, 0.50 + clampedInt * 0.50);
        const fadeInAlpha = 1 - Math.exp(-14 * clampedDt);
        this._smoothedSkidVol += (targetSkidVol - this._smoothedSkidVol) * fadeInAlpha;

        const targetSkidRate = 0.94 + clampedInt * 0.14;
        if (!this._skidActive || this._skidAudio.paused) {
          this._ensureSkidPlaying();
        }
        this._applySkidParams(targetSkidRate, this._smoothedSkidVol);
      } else if (this._smoothedSkidVol > 0 || this._skidActive) {
        const fadeOutAlpha = 1 - Math.exp(-12 * clampedDt);
        this._smoothedSkidVol *= 1 - fadeOutAlpha;
        if (this._smoothedSkidVol < 0.008) {
          this._smoothedSkidVol = 0;
          this._applySkidParams(1.0, 0);
          this._pauseSkid(false);
        } else {
          this._applySkidParams(this._lastSkidRate > 0 ? this._lastSkidRate : 1.0, this._smoothedSkidVol);
        }
      }
    }
  }

  /**
   * Stage 4.1.4: Update pooled distance-aware AI opponent engine audio (zero per-frame allocations).
   * Selects up to MAX_AI_ENGINE_VOICES (2) closest active opponents within AI_ENGINE_FAR_DIST,
   * modulates their pitch/filter by speed, acceleration/deceleration, cornering, and boost,
   * and smoothly fades out distant opponents without popping.
   *
   * @param {number} dt
   * @param {number} playerX
   * @param {number} playerZ
   * @param {Array<object>} bots
   * @param {number} [maxSpeed=44]
   */
  updateAiEngines(dt, playerX, playerZ, bots, maxSpeed = 44) {
    if (
      this._disposed ||
      !this._enabled ||
      this._pageHidden ||
      !this._engineDesired ||
      !this._aiVoicesRunning ||
      !this._aiVoices ||
      !this._ctx ||
      !bots
    ) {
      return;
    }

    const clampedDt = dt > 0 ? Math.min(dt, 0.05) : 0.016;
    const invMaxSpeed = 1 / Math.max(1, maxSpeed);
    const now = this._ctx.currentTime;

    // 1. Find up to 2 nearest audible bots within AI_ENGINE_FAR_DIST (zero allocations)
    _aiNearIdx[0] = -1;
    _aiNearIdx[1] = -1;
    _aiNearDistSq[0] = AI_ENGINE_FAR_DIST_SQ;
    _aiNearDistSq[1] = AI_ENGINE_FAR_DIST_SQ;

    for (let i = 0; i < bots.length; i += 1) {
      const b = bots[i];
      if (!b || (b.finished && Math.abs(b.speed || 0) < 1.5)) continue;
      const dx = (b.x || 0) - playerX;
      const dz = (b.z || 0) - playerZ;
      const dSq = dx * dx + dz * dz;
      if (dSq >= AI_ENGINE_FAR_DIST_SQ) continue;

      if (dSq < _aiNearDistSq[0]) {
        _aiNearIdx[1] = _aiNearIdx[0];
        _aiNearDistSq[1] = _aiNearDistSq[0];
        _aiNearIdx[0] = i;
        _aiNearDistSq[0] = dSq;
      } else if (dSq < _aiNearDistSq[1]) {
        _aiNearIdx[1] = i;
        _aiNearDistSq[1] = dSq;
      }
    }

    // 2. Sticky slot assignment: preserve existing bot->voice mapping if bot is still in top 2
    //    so voice swaps never cause abrupt pops.
    const v0 = this._aiVoices[0];
    const v1 = this._aiVoices[1];
    let assign0 = _aiNearIdx[0];
    let assign1 = _aiNearIdx[1];
    let distSq0 = _aiNearDistSq[0];
    let distSq1 = _aiNearDistSq[1];

    if (v0.botIndex !== -1 && v0.botIndex === assign1 && v1.botIndex !== assign1) {
      const tmpI = assign0;
      const tmpD = distSq0;
      assign0 = assign1;
      distSq0 = distSq1;
      assign1 = tmpI;
      distSq1 = tmpD;
    } else if (v1.botIndex !== -1 && v1.botIndex === assign0 && v0.botIndex !== assign0) {
      const tmpI = assign0;
      const tmpD = distSq0;
      assign0 = assign1;
      distSq0 = distSq1;
      assign1 = tmpI;
      distSq1 = tmpD;
    }

    // 3. Update each pooled voice smoothly via AudioParam.setTargetAtTime
    for (let slot = 0; slot < MAX_AI_ENGINE_VOICES; slot += 1) {
      const voice = this._aiVoices[slot];
      const botIdx = slot === 0 ? assign0 : assign1;
      const dSq = slot === 0 ? distSq0 : distSq1;

      if (botIdx < 0 || !bots[botIdx]) {
        voice.botIndex = -1;
        voice.smoothedGain *= 1 - (1 - Math.exp(-9 * clampedDt));
        if (voice.smoothedGain < 0.001) voice.smoothedGain = 0;
        voice.gain.gain.setTargetAtTime(voice.smoothedGain, now, 0.06);
        continue;
      }

      const bot = bots[botIdx];
      const speed = Math.max(0, bot.speed || 0);
      const speedRatio = Math.min(1.3, speed * invMaxSpeed);
      const isBoosting = (bot.boostTimer || 0) > 0;
      const accelDelta = voice.botIndex === botIdx ? (speed - voice.prevSpeed) / clampedDt : 0;
      const isAccel = accelDelta > 1.0 || isBoosting;
      const isDecel = accelDelta < -2.0;

      voice.botIndex = botIdx;
      voice.prevSpeed = speed;

      // Subtle simulated gear cadence + speed/boost pitch (distinct, natural range 0.68..1.28)
      const gearMod = (speedRatio * 3.2) % 1;
      const rawRate =
        0.68 +
        speedRatio * 0.36 +
        gearMod * 0.09 +
        (isAccel ? 0.05 : isDecel ? -0.04 : 0) +
        (isBoosting ? 0.09 : 0) +
        (slot === 1 ? 0.035 : -0.02); // Slight per-voice detune avoids phase beating between 2 nearby bots
      const targetRate = Math.max(0.66, Math.min(1.30, rawRate));

      const dist = Math.sqrt(dSq);
      const atten = computeAiDistanceAttenuation(dist);
      const loadGain = 0.72 + speedRatio * 0.22 + (isAccel ? 0.08 : 0) + (isBoosting ? 0.12 : 0);
      const targetGain = AI_ENGINE_MAX_GAIN * atten * Math.min(1.15, loadGain);

      const smoothAlpha = 1 - Math.exp(-8 * clampedDt);
      voice.smoothedRate += (targetRate - voice.smoothedRate) * smoothAlpha;
      voice.smoothedGain += (targetGain - voice.smoothedGain) * smoothAlpha;

      // Slightly warmer lowpass than player engine so player stays crisp & dominant in the mix
      const cornerCurv = Math.abs(bot.lastCornerCurvature || 0);
      const filterCutoff = Math.max(
        750,
        Math.min(
          4600,
          1050 +
          speedRatio * 1450 +
          (isAccel ? 900 : isDecel ? -250 : 0) +
          (isBoosting ? 900 : 0) -
          Math.min(1, cornerCurv * 30) * 300,
        ),
      );

      if (voice.source) {
        voice.source.playbackRate.setTargetAtTime(voice.smoothedRate, now, 0.045);
      }
      voice.filter.frequency.setTargetAtTime(filterCutoff, now, 0.055);
      voice.gain.gain.setTargetAtTime(voice.smoothedGain, now, 0.055);
    }
  }

  /**
   * Subtle, responsive UI interaction sound ('click' | 'confirm' | 'back' | 'toggle').
   * Respects global sound toggle and enforces a short cooldown to prevent click-spam piles.
   * @param {'click' | 'confirm' | 'back' | 'toggle'} [kind='click']
   */
  playUi(kind = 'click') {
    const nowSec = this._nowFn();
    if (nowSec - this._lastUiTime < COOLDOWN_UI) return false;
    this._lastUiTime = nowSec;

    if (!this._canPlaySfx()) return false;

    const gain = kind === 'confirm' ? 0.74 : kind === 'back' ? 0.58 : 0.66;
    const rate =
      kind === 'confirm' ? 1.06 : kind === 'back' ? 0.94 : kind === 'toggle' ? 1.03 : 1.0;

    if (this._playSample('uiButton', gain, rate)) {
      return true;
    }

    const now = this._ctx.currentTime;
    const freq = kind === 'confirm' ? 740 : kind === 'back' ? 420 : 580;
    this._playTone(freq, 0.045, 'triangle', 0.14, now);
    return true;
  }

  /**
   * Countdown cue (3, 2, 1, 'GO'). Strictly deduplicated so each step triggers once per countdown.
   * Uses the full recorded 3-2-1-GO sequence (`countdown-sequence.mp3`) launched cleanly on step 3.
   * @param {3 | 2 | 1 | 'GO' | null} step
   */
  playCountdown(step) {
    if (step === null || step === undefined) {
      this._lastCountdownStep = null;
      return false;
    }
    if (step === this._lastCountdownStep) return false;
    this._lastCountdownStep = step;

    if (this._disposed || !this._enabled || this._pageHidden) return false;

    if (this._countdownAudio && !this._countdownSeqFailed) {
      if (step === 3) {
        try {
          this._countdownAudio.muted = !this._enabled || this._sfxVolume <= 0;
          this._countdownAudio.volume = COUNTDOWN_VOLUME * this._sfxVolume;
          this._countdownAudio.currentTime = 0;
          const p = this._countdownAudio.play();
          if (p && typeof p.catch === 'function') {
            p.catch(() => {
              // Fallback to crisp Web Audio countdown cue if streaming playback is rejected
              this._countdownSeqFailed = true;
              this._playCountdownFallback(3);
            });
          }
        } catch {
          this._countdownSeqFailed = true;
          this._playCountdownFallback(3);
        }
      }
      return true;
    }

    return this._playCountdownFallback(step);
  }

  _playCountdownFallback(step) {
    if (!this._canPlaySfx()) return false;
    const ctx = this._ctx;
    const now = ctx.currentTime;

    if (step === 'GO') {
      this._playSample('countdownTick', 0.60, 1.35, true);
      this._playFilteredPulse(880, 0.20, 'sawtooth', 0.30, 2600, now, true);
      this._playFilteredPulse(1318.5, 0.22, 'triangle', 0.28, 3200, now + 0.015, true);
    } else {
      this._playSample('countdownTick', 0.56, 1.0, true);
      this._playFilteredPulse(640, 0.085, 'square', 0.24, 1700, now, true);
    }
    return true;
  }

  /**
   * Preserved boost pad activation cue (edge-triggered + cooldown-protected).
   */
  playBoost() {
    const nowSec = this._nowFn();
    if (nowSec - this._lastBoostTime < COOLDOWN_BOOST) return false;
    this._lastBoostTime = nowSec;

    if (!this._canPlaySfx()) return false;
    const ctx = this._ctx;
    const now = ctx.currentTime;

    this._playSweep(240, 760, 0.30, 'sawtooth', 0.28, 1400, now);
    this._playNoiseBurst(0.28, 900, 2600, 2.0, 0.26, now);
    return true;
  }

  /**
   * Physical tiered collision impact ('light' | 'medium' | 'heavy') with overlap guard.
   * @param {'light' | 'medium' | 'heavy'} tier
   * @param {number} [severity=0.5]
   */
  playCollision(tier, severity = 0.5) {
    if (!tier || tier === 'none') return false;
    const nowSec = this._nowFn();
    if (nowSec - this._lastCollisionTime < COOLDOWN_COLLISION) return false;
    this._lastCollisionTime = nowSec;

    if (!this._canPlaySfx()) return false;
    const clampedSev = Math.max(0.15, Math.min(1, Number.isFinite(severity) ? severity : 0.5));
    const sampleKey =
      tier === 'heavy' ? 'impactHeavy' : tier === 'medium' ? 'impactMedium' : 'impactLight';
    const gain = tier === 'heavy' ? 1.15 : tier === 'medium' ? 0.94 : 0.70;
    const rate = tier === 'heavy' ? 0.84 + clampedSev * 0.10 : 0.92 + clampedSev * 0.12;
    const now = this._ctx.currentTime;

    if (this._playSample(sampleKey, gain, rate)) {
      if (tier === 'heavy') {
        this._playSweep(105, 34, 0.16, 'sine', 0.50, 240, now);
        this._playNoiseBurst(0.11, 220, 750, 1.1, 0.28, now);
      } else if (tier === 'medium') {
        this._playSweep(115, 44, 0.11, 'sine', 0.34, 260, now);
      }
      return true;
    }

    const thumpStart = tier === 'heavy' ? 110 : tier === 'medium' ? 130 : 165;
    const dur = tier === 'heavy' ? 0.18 : tier === 'medium' ? 0.13 : 0.08;
    this._playSweep(thumpStart, 36, dur, 'sine', gain * 0.55, 260, now);
    this._playNoiseBurst(dur * 0.8, 250, 950, 1.2, gain * 0.30, now);
    return true;
  }

  /**
   * Preserved ramp launch whoosh (edge-triggered + cooldown-protected).
   */
  playJump() {
    const nowSec = this._nowFn();
    if (nowSec - this._lastJumpTime < COOLDOWN_JUMP) return false;
    this._lastJumpTime = nowSec;

    if (!this._canPlaySfx()) return false;
    const now = this._ctx.currentTime;
    this._playSweep(180, 420, 0.18, 'sine', 0.28, 900, now);
    this._playNoiseBurst(0.14, 700, 1800, 1.8, 0.16, now);
    return true;
  }

  /**
   * Audible, weighty touchdown thud scaled by landing impact.
   * @param {number} [impactStrength=0.5]
   */
  playLanding(impactStrength = 0.5) {
    const nowSec = this._nowFn();
    if (nowSec - this._lastLandingTime < COOLDOWN_LANDING) return false;
    this._lastLandingTime = nowSec;

    if (!this._canPlaySfx()) return false;
    const s = Math.max(0.2, Math.min(1, Number.isFinite(impactStrength) ? impactStrength : 0.5));
    const gain = 0.85 + s * 0.30;
    const rate = 0.82 + (1 - s) * 0.12;
    const now = this._ctx.currentTime;

    if (this._playSample('landing', gain, rate)) {
      this._playSweep(95, 38, 0.11, 'sine', 0.30 + s * 0.20, 220, now);
      return true;
    }

    this._playSweep(105, 38, 0.14, 'sine', gain * 0.55, 240, now);
    this._playNoiseBurst(0.08, 180, 620, 1.1, gain * 0.20, now);
    return true;
  }

  /**
   * Preserved ordinary lap completion cue (e.g. entering Lap 2 or Lap 3).
   * Strictly ignores lap <= 1 and duplicate lap numbers; distinct from playFinish().
   * @param {number} lapNumber
   * @param {number} [totalLaps=3]
   */
  playLap(lapNumber, totalLaps = 3) {
    if (!Number.isFinite(lapNumber) || lapNumber <= 1) return false;
    if (lapNumber <= this._lastLapPlayed) return false;
    this._lastLapPlayed = lapNumber;

    if (!this._canPlaySfx()) return false;
    const isFinalLap = lapNumber >= totalLaps;
    const rate = isFinalLap ? 1.12 : 1.0;

    if (this._playSample('lap', 0.64, rate, true)) {
      return true;
    }

    const now = this._ctx.currentTime;
    const f1 = isFinalLap ? 660 : 587;
    const f2 = isFinalLap ? 990 : 880;
    this._playTone(f1, 0.11, 'triangle', 0.28, now, true);
    this._playTone(f2, 0.18, 'triangle', 0.30, now + 0.09, true);
    return true;
  }

  /**
   * Preserved final race completion cue. Strictly triggers once per race.
   * @param {number} [rank=1]
   */
  playFinish(rank = 1) {
    if (this._finishPlayed) return false;
    this._finishPlayed = true;

    if (!this._canPlaySfx()) return false;
    const now = this._ctx.currentTime;
    const isPodium = rank <= 3;

    this._playSample('finish', 0.68, isPodium ? 1.05 : 0.94, true);

    if (isPodium) {
      this._playTone(523.25, 0.14, 'triangle', 0.24, now, true);
      this._playTone(659.25, 0.14, 'triangle', 0.24, now + 0.10, true);
      this._playTone(783.99, 0.18, 'triangle', 0.25, now + 0.20, true);
      this._playTone(1046.5, 0.38, 'triangle', 0.28, now + 0.30, true);
    } else {
      this._playTone(440, 0.15, 'triangle', 0.22, now, true);
      this._playTone(523.25, 0.26, 'triangle', 0.24, now + 0.13, true);
    }
    return true;
  }

  /**
   * Short non-looping Results screen sting synced with the animated commentary stamp.
   * Plays strictly once per completed race; respects SFX volume & mute.
   * @param {number} [rank=1]
   */
  playResultStamp(rank = 1) {
    if (this._resultStampPlayed) return false;
    this._resultStampPlayed = true;

    if (!this._canPlaySfx()) return false;
    const now = this._ctx.currentTime + 0.08;

    if (rank === 1) {
      this._playTone(587.33, 0.10, 'triangle', 0.22, now, true);
      this._playTone(880.0, 0.12, 'triangle', 0.24, now + 0.07, true);
      this._playTone(1174.66, 0.28, 'triangle', 0.26, now + 0.14, true);
    } else if (rank <= 3) {
      this._playTone(523.25, 0.10, 'triangle', 0.20, now, true);
      this._playTone(783.99, 0.22, 'triangle', 0.22, now + 0.08, true);
    } else {
      this._playTone(125, 0.10, 'sine', 0.22, now, true);
      this._playTone(311.13, 0.14, 'triangle', 0.18, now + 0.03, true);
      this._playTone(261.63, 0.26, 'triangle', 0.20, now + 0.16, true);
    }
    return true;
  }

  /**
   * Full disposal of listeners, streaming elements, 4-layer engine nodes, and AudioContext.
   * Idempotent and safe to call multiple times.
   */
  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._desiredMusic = 'none';
    this._engineDesired = false;
    this._skidActive = false;

    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this._onVisibilityChange);
    }

    this._stopEngineLayers();

    const releaseElement = (el) => {
      if (!el) return;
      try {
        el.pause();
        el.currentTime = 0;
        el.src = '';
      } catch {
        // Ignore
      }
    };

    releaseElement(this._menuMusic);
    releaseElement(this._raceMusic);
    releaseElement(this._skidAudio);
    releaseElement(this._countdownAudio);

    this._menuMusic = null;
    this._raceMusic = null;
    this._skidAudio = null;
    this._countdownAudio = null;
    this._menuMusicPlaying = false;
    this._raceMusicPlaying = false;
    this._skidActive = false;

    const disconnectNode = (node) => {
      if (!node) return;
      try {
        node.disconnect();
      } catch {
        // Ignore
      }
    };

    if (this._engineGains) {
      disconnectNode(this._engineGains.idle);
      disconnectNode(this._engineGains.low);
      disconnectNode(this._engineGains.mid);
      disconnectNode(this._engineGains.high);
      this._engineGains = null;
    }
    if (this._aiVoices) {
      for (let i = 0; i < this._aiVoices.length; i += 1) {
        disconnectNode(this._aiVoices[i].filter);
        disconnectNode(this._aiVoices[i].gain);
      }
      this._aiVoices = null;
    }
    disconnectNode(this._engineFilter);
    disconnectNode(this._engineBusGain);
    disconnectNode(this._masterGain);

    this._engineFilter = null;
    this._engineBusGain = null;
    this._masterGain = null;
    this._noiseBuffer = null;
    this._buffers = Object.create(null);

    if (this._ctx) {
      try {
        const p = this._ctx.close();
        if (p && typeof p.catch === 'function') p.catch(() => { });
      } catch {
        // Ignore
      }
      this._ctx = null;
    }
  }

  // =========================================================
  // Internal helpers
  // =========================================================

  _canPlaySfx() {
    return (
      !this._disposed &&
      this._enabled &&
      !this._pageHidden &&
      this._sfxVolume > 0 &&
      Boolean(this._ctx && this._masterGain)
    );
  }

  _initEngineBus(ctx, master) {
    const busGain = ctx.createGain();
    busGain.gain.value = 0;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 2600;
    filter.Q.value = 0.7;

    filter.connect(busGain);
    busGain.connect(master);

    const idle = ctx.createGain();
    const low = ctx.createGain();
    const mid = ctx.createGain();
    const high = ctx.createGain();

    idle.gain.value = 1;
    low.gain.value = 0;
    mid.gain.value = 0;
    high.gain.value = 0;

    idle.connect(filter);
    low.connect(filter);
    mid.connect(filter);
    high.connect(filter);

    this._engineBusGain = busGain;
    this._engineFilter = filter;
    this._engineGains = { idle, low, mid, high };

    // Stage 4.1.4: Pre-allocate MAX_AI_ENGINE_VOICES (2) pooled AI opponent voice buses into _masterGain
    this._aiVoices = [];
    for (let i = 0; i < MAX_AI_ENGINE_VOICES; i += 1) {
      const aiGain = ctx.createGain();
      aiGain.gain.value = 0;

      const aiFilter = ctx.createBiquadFilter();
      aiFilter.type = 'lowpass';
      aiFilter.frequency.value = 1400;
      aiFilter.Q.value = 0.7;

      aiFilter.connect(aiGain);
      aiGain.connect(master);

      this._aiVoices.push({
        filter: aiFilter,
        gain: aiGain,
        source: null,
        botIndex: -1,
        smoothedRate: 0.85,
        smoothedGain: 0,
        prevSpeed: 0,
      });
    }
  }

  _hasAllEngineBuffers() {
    return Boolean(
      this._buffers.engineIdle &&
      this._buffers.engineLow &&
      this._buffers.engineMid &&
      this._buffers.engineHigh,
    );
  }

  _startEngineLayers() {
    if (
      this._disposed ||
      !this._enabled ||
      this._pageHidden ||
      !this._ctx ||
      !this._engineGains ||
      !this._engineBusGain ||
      this._engineLayersRunning ||
      !this._hasAllEngineBuffers()
    ) {
      return false;
    }

    try {
      const ctx = this._ctx;
      const makeLoop = (buf, gainNode) => {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        src.connect(gainNode);
        src.start();
        return src;
      };

      const now = ctx.currentTime;
      this._engineBusGain.gain.setValueAtTime(0, now);
      this._engineGains.idle.gain.setValueAtTime(1, now);
      this._engineGains.low.gain.setValueAtTime(0, now);
      this._engineGains.mid.gain.setValueAtTime(0, now);
      this._engineGains.high.gain.setValueAtTime(0, now);

      this._engineSources = {
        idle: makeLoop(this._buffers.engineIdle, this._engineGains.idle),
        low: makeLoop(this._buffers.engineLow, this._engineGains.low),
        mid: makeLoop(this._buffers.engineMid, this._engineGains.mid),
        high: makeLoop(this._buffers.engineHigh, this._engineGains.high),
      };
      this._engineLayersRunning = true;

      // Stage 4.1.4: Start the 2 pooled AI opponent engine voices reusing decoded engineMid buffer
      if (this._aiVoices && !this._aiVoicesRunning) {
        for (let i = 0; i < this._aiVoices.length; i += 1) {
          const v = this._aiVoices[i];
          v.gain.gain.setValueAtTime(0, now);
          v.botIndex = -1;
          v.smoothedGain = 0;
          v.smoothedRate = 0.85;
          v.prevSpeed = 0;
          v.source = makeLoop(this._buffers.engineMid, v.filter);
        }
        this._aiVoicesRunning = true;
      }
      return true;
    } catch {
      this._stopEngineLayers();
      return false;
    }
  }

  _stopEngineLayers() {
    if (this._engineBusGain && this._ctx) {
      try {
        const now = this._ctx.currentTime;
        if (typeof this._engineBusGain.gain.cancelScheduledValues === 'function') {
          this._engineBusGain.gain.cancelScheduledValues(now);
        }
        this._engineBusGain.gain.setValueAtTime(0, now);
      } catch {
        // Ignore
      }
    }

    if (this._engineSources) {
      const keys = ['idle', 'low', 'mid', 'high'];
      for (let i = 0; i < keys.length; i += 1) {
        const src = this._engineSources[keys[i]];
        if (!src) continue;
        try {
          src.stop();
        } catch {
          // Ignore already-stopped source
        }
        try {
          src.disconnect();
        } catch {
          // Ignore
        }
      }
      this._engineSources = null;
    }

    if (this._aiVoices) {
      for (let i = 0; i < this._aiVoices.length; i += 1) {
        const v = this._aiVoices[i];
        if (this._ctx) {
          try {
            const now = this._ctx.currentTime;
            if (typeof v.gain.gain.cancelScheduledValues === 'function') {
              v.gain.gain.cancelScheduledValues(now);
            }
            v.gain.gain.setValueAtTime(0, now);
          } catch {
            // Ignore
          }
        }
        if (v.source) {
          try {
            v.source.stop();
          } catch {
            // Ignore
          }
          try {
            v.source.disconnect();
          } catch {
            // Ignore
          }
          v.source = null;
        }
        v.botIndex = -1;
        v.smoothedGain = 0;
        v.prevSpeed = 0;
      }
    }

    this._engineLayersRunning = false;
    this._aiVoicesRunning = false;
    this._engineFade = 0;
  }

  _playGearShiftTransient() {
    const nowSec = this._nowFn();
    if (nowSec - this._lastShiftTime < COOLDOWN_SHIFT) return;
    this._lastShiftTime = nowSec;
    if (!this._canPlaySfx()) return;
    // Subtle tactile sequential shift accent (only if decoded gear-shift.wav is ready)
    this._playSample('gearShift', 0.16, 1.0);
  }

  /**
   * Pause all audio for an interruption reason. Called by RaceScene when the
   * page becomes hidden or the window loses focus. Idempotent.
   */
  pause() {
    this._stopEngineLayers();
    this._pauseSkid(false);
    this._pauseCountdown(true);
    this._pauseMenuMusic(false);
    this._pauseRaceMusic(false);
    if (this._ctx && this._ctx.state === 'running') {
      try {
        const p = this._ctx.suspend();
        if (p && typeof p.catch === 'function') p.catch(() => { });
      } catch {
        // Ignore
      }
    }
  }

  /**
   * Resume all audio once every interruption reason has cleared. Called by
   * RaceScene when the page becomes visible and the window regains focus.
   * Safe to call when already running.
   */
  resume() {
    if (!this._enabled) return;
    if (this._masterGain && this._ctx) {
      this._masterGain.gain.setTargetAtTime(MASTER_SFX_GAIN * this._sfxVolume, this._ctx.currentTime, 0.02);
    }
    if (this._ctx && this._ctx.state === 'suspended') {
      try {
        const p = this._ctx.resume();
        if (p && typeof p.catch === 'function') p.catch(() => { });
      } catch {
        // Ignore
      }
    }
    this._syncDesiredMusic();
    if (this._engineDesired) {
      this._startEngineLayers();
    }
  }

  _syncDesiredMusic() {
    if (this._desiredMusic === 'menu') {
      this._pauseRaceMusic(true);
      this._ensureMenuMusicPlaying();
    } else if (this._desiredMusic === 'race') {
      this._pauseMenuMusic(true);
      this._ensureRaceMusicPlaying();
    } else {
      this._pauseMenuMusic(false);
      this._pauseRaceMusic(false);
    }
  }

  _ensureMenuMusicPlaying() {
    if (!this._menuMusic || !this._enabled || this._pageHidden || this._disposed) return;
    if (this._raceMusicPlaying || (this._raceMusic && !this._raceMusic.paused)) {
      this._pauseRaceMusic(true);
    }
    this._menuMusic.muted = this._musicVolume <= 0;
    this._menuMusic.volume = MENU_MUSIC_VOLUME * this._musicVolume;
    if (this._menuMusicPlaying && !this._menuMusic.paused) return;

    try {
      const p = this._menuMusic.play();
      this._menuMusicPlaying = true;
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          this._menuMusicPlaying = false;
        });
      }
    } catch {
      this._menuMusicPlaying = false;
    }
  }

  _pauseMenuMusic(resetToStart) {
    if (!this._menuMusic) {
      this._menuMusicPlaying = false;
      return;
    }
    try {
      this._menuMusic.pause();
      if (resetToStart) {
        this._menuMusic.currentTime = 0;
      }
    } catch {
      // Ignore
    }
    this._menuMusicPlaying = false;
  }

  _ensureRaceMusicPlaying() {
    if (!this._raceMusic || !this._enabled || this._pageHidden || this._disposed) return;
    if (this._menuMusicPlaying || (this._menuMusic && !this._menuMusic.paused)) {
      this._pauseMenuMusic(true);
    }
    this._raceMusic.muted = this._musicVolume <= 0;
    this._raceMusic.volume = RACE_MUSIC_VOLUME * this._musicVolume;
    if (this._raceMusicPlaying && !this._raceMusic.paused) return;

    try {
      const p = this._raceMusic.play();
      this._raceMusicPlaying = true;
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          this._raceMusicPlaying = false;
        });
      }
    } catch {
      this._raceMusicPlaying = false;
    }
  }

  _pauseRaceMusic(resetToStart) {
    if (!this._raceMusic) {
      this._raceMusicPlaying = false;
      return;
    }
    try {
      this._raceMusic.pause();
      if (resetToStart) {
        this._raceMusic.currentTime = 0;
      }
    } catch {
      // Ignore
    }
    this._raceMusicPlaying = false;
  }

  _pauseCountdown(resetToStart) {
    if (!this._countdownAudio) return;
    try {
      this._countdownAudio.pause();
      if (resetToStart) {
        this._countdownAudio.currentTime = 0;
      }
    } catch {
      // Ignore
    }
  }

  _ensureSkidPlaying() {
    if (!this._skidAudio || !this._enabled || this._pageHidden || this._disposed) return;
    this._skidAudio.muted = this._sfxVolume <= 0;
    if (this._skidActive && !this._skidAudio.paused) return;

    try {
      const p = this._skidAudio.play();
      this._skidActive = true;
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          this._skidActive = false;
        });
      }
    } catch {
      this._skidActive = false;
    }
  }

  _pauseSkid(resetToStart) {
    if (!this._skidAudio) {
      this._skidActive = false;
      this._smoothedSkidVol = 0;
      return;
    }
    try {
      this._skidAudio.pause();
      this._skidAudio.volume = 0;
      if (resetToStart) {
        this._skidAudio.currentTime = 0;
      }
    } catch {
      // Ignore
    }
    this._skidActive = false;
    this._smoothedSkidVol = 0;
    this._lastSkidVol = 0;
  }

  _applySkidParams(rate, volume) {
    if (!this._skidAudio) return;
    if (Math.abs(rate - this._lastSkidRate) > 0.005) {
      this._lastSkidRate = rate;
      try {
        this._skidAudio.playbackRate = rate;
      } catch {
        // Ignore
      }
    }
    if (Math.abs(volume - this._lastSkidVol) > 0.004) {
      this._lastSkidVol = volume;
      try {
        this._skidAudio.volume = volume * this._sfxVolume;
        this._skidAudio.muted = !this._enabled || this._sfxVolume <= 0;
      } catch {
        // Ignore
      }
    }
  }

  _createNoiseBuffer(ctx) {
    const sampleRate = ctx.sampleRate || 44100;
    const length = Math.max(1024, Math.floor(sampleRate * 0.5));
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    let seed = 0x12345678;
    for (let i = 0; i < length; i += 1) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = (seed / 0xffffffff) * 2 - 1;
    }
    return buffer;
  }

  _preloadSamples(ctx) {
    if (this._samplesLoading || !this._fetchImpl) return;
    this._samplesLoading = true;

    const entries = Object.entries(SFX_SAMPLE_URLS);
    for (let i = 0; i < entries.length; i += 1) {
      const [key, url] = entries[i];
      this._fetchImpl(url)
        .then((res) => {
          if (!res || !res.ok) return null;
          return res.arrayBuffer();
        })
        .then((arr) => {
          if (!arr || this._disposed || !this._ctx) return null;
          return ctx.decodeAudioData(arr);
        })
        .then((decoded) => {
          if (decoded && !this._disposed) {
            this._buffers[key] = decoded;
            // If player entered RACE before buffers finished decoding, start seamlessly now
            if (
              (key === 'engineIdle' || key === 'engineLow' || key === 'engineMid' || key === 'engineHigh') &&
              this._engineDesired &&
              !this._engineLayersRunning &&
              this._enabled &&
              !this._pageHidden
            ) {
              this._startEngineLayers();
            }
          }
        })
        .catch(() => {
          // Graceful fallback if fetch or decode fails
        });
    }
  }

  _playSample(key, gainValue, playbackRate = 1.0, isCritical = false) {
    const buffer = this._buffers[key];
    if (!buffer || !this._ctx || !this._masterGain) return false;
    if (!isCritical && this._activeOneShots >= MAX_CONCURRENT_ONESHOTS) return false;
    try {
      const src = this._ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = playbackRate;

      const gain = this._ctx.createGain();
      gain.gain.value = gainValue;

      src.connect(gain);
      gain.connect(this._masterGain);
      this._activeOneShots += 1;
      src.onended = () => {
        this._activeOneShots = Math.max(0, this._activeOneShots - 1);
        try {
          src.disconnect();
          gain.disconnect();
        } catch {
          // Ignore
        }
      };
      src.start();
      return true;
    } catch {
      return false;
    }
  }

  _playTone(freq, duration, type, peakGain, startTime, isCritical = false) {
    const ctx = this._ctx;
    if (!ctx || !this._masterGain) return;
    if (!isCritical && this._activeOneShots >= MAX_CONCURRENT_ONESHOTS) return;
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, startTime);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

      osc.connect(gain);
      gain.connect(this._masterGain);
      this._activeOneShots += 1;
      osc.onended = () => {
        this._activeOneShots = Math.max(0, this._activeOneShots - 1);
        try {
          osc.disconnect();
          gain.disconnect();
        } catch {
          // Ignore
        }
      };
      osc.start(startTime);
      osc.stop(startTime + duration + 0.02);
    } catch {
      // Ignore
    }
  }

  _playFilteredPulse(freq, duration, type, peakGain, cutoff, startTime, isCritical = false) {
    const ctx = this._ctx;
    if (!ctx || !this._masterGain) return;
    if (!isCritical && this._activeOneShots >= MAX_CONCURRENT_ONESHOTS) return;
    try {
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freq, startTime);

      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(cutoff, startTime);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this._masterGain);
      this._activeOneShots += 1;
      osc.onended = () => {
        this._activeOneShots = Math.max(0, this._activeOneShots - 1);
        try {
          osc.disconnect();
          filter.disconnect();
          gain.disconnect();
        } catch {
          // Ignore
        }
      };
      osc.start(startTime);
      osc.stop(startTime + duration + 0.015);
    } catch {
      // Ignore
    }
  }

  _playSweep(startFreq, endFreq, duration, type, peakGain, filterCutoff, startTime, isCritical = false) {
    const ctx = this._ctx;
    if (!ctx || !this._masterGain) return;
    if (!isCritical && this._activeOneShots >= MAX_CONCURRENT_ONESHOTS) return;
    try {
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(startFreq, startTime);
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), startTime + duration);

      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(filterCutoff, startTime);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this._masterGain);
      this._activeOneShots += 1;
      osc.onended = () => {
        this._activeOneShots = Math.max(0, this._activeOneShots - 1);
        try {
          osc.disconnect();
          filter.disconnect();
          gain.disconnect();
        } catch {
          // Ignore
        }
      };
      osc.start(startTime);
      osc.stop(startTime + duration + 0.02);
    } catch {
      // Ignore
    }
  }

  _playNoiseBurst(duration, startFreq, endFreq, q, peakGain, startTime, isCritical = false) {
    const ctx = this._ctx;
    if (!ctx || !this._masterGain || !this._noiseBuffer) return;
    if (!isCritical && this._activeOneShots >= MAX_CONCURRENT_ONESHOTS) return;
    try {
      const src = ctx.createBufferSource();
      src.buffer = this._noiseBuffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.value = q;
      filter.frequency.setValueAtTime(startFreq, startTime);
      filter.frequency.exponentialRampToValueAtTime(Math.max(80, endFreq), startTime + duration);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(this._masterGain);
      this._activeOneShots += 1;
      src.onended = () => {
        this._activeOneShots = Math.max(0, this._activeOneShots - 1);
        try {
          src.disconnect();
          filter.disconnect();
          gain.disconnect();
        } catch {
          // Ignore
        }
      };
      src.start(startTime);
      src.stop(startTime + duration + 0.02);
    } catch {
      // Ignore
    }
  }
}
