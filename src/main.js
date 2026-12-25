import { MenuScreen } from './menu.js';
import { DrawPad } from './drawPad.js';
import { RaceScene } from './raceScene.js';
import { loadVehicleTemplate } from './vehicleLoader.js';
import { AudioManager } from './audio.js';
import { normalizeDifficulty } from './bots.js';
import { formatRaceTime, formatTimeGap, normalizeLapCount, selectResultCommentary } from './raceResults.js';
import { normalizeEnvironmentSelection, normalizeTimeOfDaySelection } from './environmentThemes.js';
import {
  applyRaceResultToProfile,
  getCosmeticById,
  loadProfile,
  selectCosmetic,
  selectVehicle,
} from './progression.js';
import { CONFIG } from './config.js';
import {
  init as raceSetupInit,
  show as raceSetupShow,
  hide as raceSetupHide,
  setContinueHandler as raceSetupSetContinue,
  setBackHandler as raceSetupSetBack,
} from './raceSetup.js';

const STATE = {
  MENU: 'MENU',
  RACE_SETUP: 'RACE_SETUP',
  DRAW: 'DRAW',
  COUNTDOWN: 'COUNTDOWN',
  RACE: 'RACE',
  FINISH: 'FINISH',
};

// --- Haptics (mobile touch feedback) ---------------------------------------
// Feature-detected: navigator.vibrate() is available on Android Chrome/Firefox
// but NOT on iOS Safari or desktop browsers. Disabled by default on unsupported
// devices. User-toggleable via Settings (trackracer:haptics).
const HAPTICS_STORAGE_KEY = 'trackracer:haptics';

function readHapticsPreference() {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
    return false;
  }
  try {
    const raw = localStorage.getItem(HAPTICS_STORAGE_KEY);
    if (raw === null) return true; // default ON on supported devices
    return raw !== 'false';
  } catch {
    return true;
  }
}

function writeHapticsPreference(enabled) {
  try {
    localStorage.setItem(HAPTICS_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // localStorage unavailable — silently ignore
  }
}

/**
 * Trigger a short, subtle haptic pulse. No-op on unsupported devices or when
 * haptics are disabled by the user. Never called inside the game loop — only
 * on discrete user actions (button taps, garage swipes, race events).
 * @param {number|number[]} ms - Milliseconds or pattern array for navigator.vibrate()
 */
function vibrate(ms) {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  if (!hapticsEnabled) return;
  try {
    navigator.vibrate(ms);
  } catch {
    // Vibration API failure — silently ignore
  }
}

let hapticsEnabled = readHapticsPreference();

function setHapticsEnabled(enabled) {
  hapticsEnabled = enabled;
  writeHapticsPreference(enabled);
}

export { vibrate, hapticsEnabled, setHapticsEnabled };

const SPEEDO_ARC_LEN = 273.3;
const PLACE_LABELS = ['1st PLACE!', '2nd PLACE!', '3rd PLACE!', '4th PLACE', '5th PLACE'];

let currentState = STATE.MENU;
let raceScene = null;
let raceSceneSeq = 0;
let lastRewardedRaceKey = null;
let raceConfig = null;
let cameFromRaceSetup = false;
const playerProfile = loadProfile();

// Fullscreen state — tracks whether a fullscreen request is pending/active.
// Prevents repeated requests and allows re-requesting after the user exits.
let _fullscreenRequested = false;

// Request fullscreen on the document element so the entire game (canvas + HUD)
// expands to fill the screen. Must be called from a user gesture.
function requestFullscreen() {
  if (_fullscreenRequested) return;
  if (!document.documentElement.requestFullscreen) return;
  _fullscreenRequested = true;
  document.documentElement.requestFullscreen().catch(() => {
    _fullscreenRequested = false;
    // Fullscreen rejected — continue in windowed mode
  });
}

export { requestFullscreen };

// Exit fullscreen if active.
function exitFullscreen() {
  if (!document.exitFullscreen) return;
  document.exitFullscreen().catch(() => {
    // Ignore errors on exit
  });
}

function handleFullscreenChange() {
  _fullscreenRequested = !!document.fullscreenElement;
  // Resize renderer/camera to match new viewport dimensions
  if (raceScene) {
    raceScene._handleResize();
  }
}

function handleFullscreenError() {
  _fullscreenRequested = false;
  // Continue in windowed mode
}

document.addEventListener('fullscreenchange', handleFullscreenChange);
document.addEventListener('fullscreenerror', handleFullscreenError);

// Mobile portrait orientation guidance overlay.
// Uses matchMedia with 'change' events (not the deprecated orientationchange
// event) for robust cross-browser orientation detection.
// Shows only on touch devices in portrait orientation; desktop (pointer: fine)
// never matches regardless of viewport size.
const _rotateOverlay = document.getElementById('rotate-overlay');
const _portraitMedia = window.matchMedia('(orientation: portrait) and (pointer: coarse)');

function _updateRotateOverlay() {
  if (!_rotateOverlay) return;
  if (_portraitMedia.matches) {
    _rotateOverlay.classList.add('visible');
  } else {
    _rotateOverlay.classList.remove('visible');
  }
}

_portraitMedia.addEventListener('change', _updateRotateOverlay);
_updateRotateOverlay();

// DRAW elements
const drawScreen = document.getElementById('draw-screen');
const drawCanvas = document.getElementById('draw-canvas');
const drawHint = document.getElementById('draw-hint');
const trackPreviewBar = document.getElementById('track-preview-bar');
const trackPreviewIdentity = document.getElementById('track-preview-identity');
const trackPreviewMeta = document.getElementById('track-preview-meta');
const trackPreviewDesc = document.getElementById('track-preview-desc');
const btnDrawBack = document.getElementById('btn-draw-back');
const btnClear = document.getElementById('btn-clear');
const btnRace = document.getElementById('btn-race');

// RACE SETUP elements
const raceSetupScreen = document.getElementById('race-setup-screen');

// RACE / COUNTDOWN / FINISH elements
const raceScreen = document.getElementById('race-screen');
const raceCanvas = document.getElementById('race-canvas');
const minimapCanvas = document.getElementById('minimap-canvas');
const btnRaceExit = document.getElementById('btn-race-exit');
const btnCameraToggle = document.getElementById('btn-camera-toggle');
const cameraModeLabel = document.getElementById('camera-mode-label');
const hudLapNum = document.getElementById('hud-lap-num');
const hudLapTotal = document.getElementById('hud-lap-total');
const hudPosNum = document.getElementById('hud-pos-num');
const wrongWayBanner = document.getElementById('wrong-way-banner');
const recoveryBanner = document.getElementById('recovery-banner');
const btnSteerLeft = document.getElementById('btn-steer-left');
const btnSteerRight = document.getElementById('btn-steer-right');
const btnPedalBrake = document.getElementById('btn-pedal-brake');
const btnPedalGas = document.getElementById('btn-pedal-gas');
const speedoValue = document.getElementById('speedo-value');
const speedoRev = document.getElementById('speedo-rev');
const speedoFill = document.getElementById('speedo-fill');
const speedoNeedle = document.getElementById('speedo-needle');

const countdownOverlay = document.getElementById('countdown-overlay');
const cdNodes = {
  3: document.getElementById('cd-3'),
  2: document.getElementById('cd-2'),
  1: document.getElementById('cd-1'),
  GO: document.getElementById('cd-go'),
};

const finishBanner = document.getElementById('finish-banner');
const finishOverlay = document.getElementById('finish-overlay');
const confettiCanvas = document.getElementById('confetti-canvas');
const finishTrophy = document.getElementById('finish-emblem-trophy');
const finishFlag = document.getElementById('finish-emblem-flag');
const finishStatusBadge = document.getElementById('finish-status-badge');
const finishDiffBadge = document.getElementById('finish-diff-badge');
const finishRibbon = document.getElementById('finish-ribbon');
const finishPlaceText = document.getElementById('finish-place-text');
const finishStamp = document.getElementById('finish-stamp');
const finishStandingsList = document.getElementById('finish-standings-list');
const finishTimeValue = document.getElementById('finish-time-value');
const finishBestLap = document.getElementById('finish-best-lap');
const finishAvgLap = document.getElementById('finish-avg-lap');
const finishBoostStat = document.getElementById('finish-boost-stat');
const finishCollisionStat = document.getElementById('finish-collision-stat');
const finishRecoveryStat = document.getElementById('finish-recovery-stat');
const finishLapSplits = document.getElementById('finish-lap-splits');
const finishXpEarned = document.getElementById('finish-xp-earned');
const finishLevelUp = document.getElementById('finish-level-up');
const finishRewardBreakdown = document.getElementById('finish-reward-breakdown');
const finishLevelLabel = document.getElementById('finish-level-label');
const finishXpFill = document.getElementById('finish-xp-fill');
const finishXpTotal = document.getElementById('finish-xp-total');
const finishNextMilestone = document.getElementById('finish-next-milestone');
const finishUnlockCallout = document.getElementById('finish-unlock-callout');
const btnRaceAgain = document.getElementById('btn-race-again');
const btnDrawNew = document.getElementById('btn-draw-new');
const btnFinishMenu = document.getElementById('btn-finish-menu');

let lastHintText = '';
let finishActionLocked = false;
let lastFinishCommentary = '';

// =========================================================
// Capped 2D Canvas Confetti (top 3 finishes only, zero per-frame allocations)
// =========================================================
const confettiCtx = confettiCanvas.getContext('2d');
const confettiParticles = Array.from({ length: CONFIG.confetti.maxParticles }, () => ({
  x: 0,
  y: 0,
  vx: 0,
  vy: 0,
  w: 8,
  h: 5,
  angle: 0,
  vAngle: 0,
  color: '#FFFFFF',
}));
let confettiRafId = null;
let confettiElapsed = 0;
let confettiLastTime = 0;
let confettiW = 0;
let confettiH = 0;

function stopConfetti() {
  if (confettiRafId !== null) {
    cancelAnimationFrame(confettiRafId);
    confettiRafId = null;
  }
  if (confettiCtx) {
    confettiCtx.clearRect(0, 0, confettiW || confettiCanvas.width, confettiH || confettiCanvas.height);
  }
}

function startConfetti() {
  stopConfetti();
  const dpr = Math.min(window.devicePixelRatio || 1, CONFIG.maxDpr);
  confettiW = window.innerWidth;
  confettiH = window.innerHeight;
  confettiCanvas.width = Math.round(confettiW * dpr);
  confettiCanvas.height = Math.round(confettiH * dpr);
  confettiCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const colors = CONFIG.confetti.colors;
  for (let i = 0; i < confettiParticles.length; i += 1) {
    const p = confettiParticles[i];
    p.x = Math.random() * confettiW;
    p.y = -20 - Math.random() * confettiH * 0.45;
    p.vx = (Math.random() - 0.5) * 140;
    p.vy = 130 + Math.random() * 190;
    p.w = 7 + Math.random() * 6;
    p.h = 4 + Math.random() * 4;
    p.angle = Math.random() * Math.PI * 2;
    p.vAngle = (Math.random() - 0.5) * 8;
    p.color = colors[i % colors.length];
  }

  confettiElapsed = 0;
  confettiLastTime = performance.now();
  confettiRafId = requestAnimationFrame(tickConfetti);
}

function tickConfetti(now) {
  const dt = Math.min(Math.max((now - confettiLastTime) * 0.001, 0), 0.05);
  confettiLastTime = now;
  confettiElapsed += dt;

  if (confettiElapsed >= CONFIG.confetti.duration) {
    stopConfetti();
    return;
  }

  const fade = confettiElapsed > CONFIG.confetti.duration - 0.8
    ? Math.max(0, (CONFIG.confetti.duration - confettiElapsed) / 0.8)
    : 1;

  confettiCtx.clearRect(0, 0, confettiW, confettiH);
  confettiCtx.globalAlpha = fade;

  for (let i = 0; i < confettiParticles.length; i += 1) {
    const p = confettiParticles[i];
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vy += 120 * dt;
    p.angle += p.vAngle * dt;

    if (p.y > confettiH + 20) {
      p.y = -12;
      p.x = Math.random() * confettiW;
      p.vy = 120 + Math.random() * 140;
    }

    confettiCtx.save();
    confettiCtx.translate(p.x, p.y);
    confettiCtx.rotate(p.angle);
    confettiCtx.fillStyle = p.color;
    confettiCtx.fillRect(-p.w * 0.5, -p.h * 0.5, p.w, p.h);
    confettiCtx.restore();
  }

  confettiCtx.globalAlpha = 1;
  confettiRafId = requestAnimationFrame(tickConfetti);
}

// =========================================================
// Helpers
// =========================================================
function updateCountdownUI(step) {
  if (step === null) {
    countdownOverlay.hidden = true;
    delete countdownOverlay.dataset.step;
    const order = [3, 2, 1, 'GO'];
    for (let i = 0; i < order.length; i += 1) {
      cdNodes[order[i]].classList.remove('is-active', 'is-past');
    }
    return;
  }
  countdownOverlay.hidden = false;
  countdownOverlay.dataset.step = String(step);
  const order = [3, 2, 1, 'GO'];
  const activeIdx = order.indexOf(step);
  for (let i = 0; i < order.length; i += 1) {
    const node = cdNodes[order[i]];
    const isNow = i === activeIdx;
    node.classList.remove('is-active');
    node.classList.toggle('is-past', i < activeIdx);
    if (isNow) {
      // Trigger clean CSS keyframe entry on each step & on Race Again
      void node.offsetWidth;
      node.classList.add('is-active');
    }
  }
}

function renderStandingsList(standings) {
  if (!finishStandingsList || !standings) return;
  finishStandingsList.textContent = '';
  for (let i = 0; i < standings.length; i += 1) {
    const row = standings[i];
    const li = document.createElement('li');
    li.className = row.isPlayer ? 'standing-row is-player' : 'standing-row';

    const rankSpan = document.createElement('span');
    rankSpan.className = 'standing-rank';
    rankSpan.textContent = `#${row.rank}`;

    const swatch = document.createElement('span');
    swatch.className = 'standing-swatch';
    swatch.style.backgroundColor = row.colorCss;

    const nameWrap = document.createElement('span');
    nameWrap.className = 'standing-name';
    const nameText = document.createElement('span');
    nameText.textContent = row.name;
    nameWrap.appendChild(nameText);
    if (row.personalityLabel) {
      const tag = document.createElement('span');
      tag.className = 'standing-tag';
      tag.textContent = `· ${row.personalityLabel}`;
      nameWrap.appendChild(tag);
    }

    const lapsSpan = document.createElement('span');
    lapsSpan.className = 'standing-laps';
    lapsSpan.textContent = `${row.completedLaps}/${row.totalLaps}`;

    const timeSpan = document.createElement('span');
    if (row.finished && row.finishTime !== null) {
      timeSpan.className = 'standing-time';
      timeSpan.textContent = i === 0 ? formatRaceTime(row.finishTime) : formatTimeGap(row.gapToLeader);
    } else {
      timeSpan.className = 'standing-time is-racing';
      timeSpan.textContent = 'Racing';
    }

    li.append(rankSpan, swatch, nameWrap, lapsSpan, timeSpan);
    finishStandingsList.appendChild(li);
  }
}

function renderFinishProgression(progSummary) {
  if (!progSummary) return;
  const { reward, after, leveledUp, newlyUnlocked, newlyUnlockedVehicles, nextMilestone } = progSummary;

  if (finishXpEarned) {
    finishXpEarned.textContent = `+${reward.totalXp} XP`;
  }
  if (finishLevelUp) {
    finishLevelUp.hidden = !leveledUp;
  }
  if (finishRewardBreakdown) {
    const parts = [];
    for (let i = 0; i < reward.breakdown.length; i += 1) {
      const b = reward.breakdown[i];
      parts.push(`${b.label} +${b.xp}`);
    }
    if (reward.difficultyMult > 1.0) {
      parts.push(`${reward.difficultyLabel} ×${reward.difficultyMult.toFixed(2)}`);
    }
    finishRewardBreakdown.textContent = parts.join('  ·  ');
  }
  if (finishLevelLabel) {
    finishLevelLabel.textContent = after.isMaxLevel ? `Lv. ${after.level} MAX` : `Lv. ${after.level}`;
  }
  if (finishXpFill) {
    finishXpFill.style.width = `${Math.round(after.progressRatio * 100)}%`;
  }
  if (finishXpTotal) {
    finishXpTotal.textContent = after.isMaxLevel
      ? `${after.xp} XP`
      : `${after.xpIntoLevel} / ${after.xpForNextLevel} XP`;
  }
  if (finishNextMilestone) {
    if (nextMilestone) {
      const nextName =
        nextMilestone.name ||
        (nextMilestone.vehicle && nextMilestone.vehicle.name) ||
        (nextMilestone.cosmetic && nextMilestone.cosmetic.name) ||
        '';
      finishNextMilestone.textContent = `Next: ${nextName} (Lv. ${nextMilestone.requiredLevel})`;
    } else {
      finishNextMilestone.textContent = 'All vehicles & liveries unlocked';
    }
  }
  if (finishUnlockCallout) {
    const unlockedNames = [];
    if (newlyUnlockedVehicles && newlyUnlockedVehicles.length > 0) {
      for (let i = 0; i < newlyUnlockedVehicles.length; i += 1) {
        unlockedNames.push(newlyUnlockedVehicles[i].name);
      }
    }
    if (newlyUnlocked && newlyUnlocked.length > 0) {
      for (let i = 0; i < newlyUnlocked.length; i += 1) {
        unlockedNames.push(newlyUnlocked[i].name);
      }
    }
    if (unlockedNames.length > 0) {
      finishUnlockCallout.textContent = `NEW UNLOCK: ${unlockedNames.join(', ')} — Equip in Garage`;
      finishUnlockCallout.hidden = false;
    } else {
      finishUnlockCallout.hidden = true;
    }
  }
}

function showFinishUI(result, isLiveUpdate = false, progSummary = null, commentary = null) {
  const isPodium = result.rank <= 3;
  finishTrophy.hidden = !isPodium;
  finishFlag.hidden = isPodium;
  finishRibbon.classList.toggle('is-non-podium', !isPodium);
  finishPlaceText.textContent = result.placeLabel || PLACE_LABELS[Math.min(result.rank - 1, PLACE_LABELS.length - 1)];

  if (finishStatusBadge) {
    const status = result.status || (result.rank === 1 ? 'WIN' : isPodium ? 'PODIUM' : 'FINISHED');
    finishStatusBadge.textContent = status;
    finishStatusBadge.className = `finish-badge finish-badge--${status.toLowerCase()}`;
  }
  if (finishDiffBadge) {
    finishDiffBadge.textContent = result.difficultyLabel || 'Medium';
    finishDiffBadge.classList.toggle('is-elite', result.difficulty === 'elite');
  }

  finishTimeValue.textContent = formatRaceTime(result.totalTime);
  renderStandingsList(result.standings);

  const stats = result.stats;
  if (stats) {
    if (finishBestLap) {
      finishBestLap.textContent = stats.bestLap !== null ? formatRaceTime(stats.bestLap) : '--:--.--';
    }
    if (finishAvgLap) {
      finishAvgLap.textContent = stats.avgLap !== null ? formatRaceTime(stats.avgLap) : '--:--.--';
    }
    if (finishBoostStat) {
      finishBoostStat.textContent = `${stats.boostActivations} (${stats.boostTime.toFixed(1)}s)`;
    }
    if (finishCollisionStat) {
      finishCollisionStat.textContent = String(stats.collisions);
    }
    if (finishRecoveryStat) {
      finishRecoveryStat.textContent = String(stats.recoveries);
    }
    if (finishLapSplits) {
      finishLapSplits.textContent = '';
      const laps = stats.lapTimes || [];
      for (let i = 0; i < laps.length; i += 1) {
        if (i > 0) {
          const sep = document.createElement('span');
          sep.className = 'lap-split-sep';
          sep.textContent = '·';
          finishLapSplits.appendChild(sep);
        }
        const item = document.createElement('span');
        const isBest = stats.bestLap !== null && Math.abs(laps[i] - stats.bestLap) < 1e-4;
        item.className = isBest ? 'lap-split-item is-best' : 'lap-split-item';
        item.textContent = `L${i + 1} ${formatRaceTime(laps[i])}`;
        finishLapSplits.appendChild(item);
      }
    }
  }

  finishOverlay.hidden = false;
  if (!isLiveUpdate) {
    if (finishStamp && commentary) {
      finishStamp.textContent = commentary.text;
      finishStamp.className = `finish-stamp finish-stamp--${commentary.category}`;
      void finishStamp.offsetWidth;
      finishStamp.classList.add('is-stamping');
    }
    if (progSummary) renderFinishProgression(progSummary);
    finishActionLocked = false;
    if (isPodium) {
      startConfetti();
    } else {
      stopConfetti();
    }
  }
}

// =========================================================
// Modules & State Machine (MENU -> DRAW -> COUNTDOWN -> RACE -> FINISH)
// =========================================================
const drawPad = new DrawPad(drawCanvas, {
  onChange(status) {
    btnRace.disabled = !status.isValid;
    if (status.reason !== lastHintText) {
      drawHint.textContent = status.reason;
      lastHintText = status.reason;
    }
    if (trackPreviewBar) {
      if (status.isValid && status.profile) {
        const prof = status.profile;
        if (trackPreviewIdentity) trackPreviewIdentity.textContent = prof.archetype;
        if (trackPreviewMeta) {
          const lenM = Math.round(prof.length);
          const cornerWord = prof.cornerCount === 1 ? 'Corner' : 'Corners';
          trackPreviewMeta.textContent = `${lenM.toLocaleString()}m · ${prof.cornerCount} ${cornerWord}`;
        }
        if (trackPreviewDesc) trackPreviewDesc.textContent = prof.description || '';
        trackPreviewBar.hidden = false;
      } else {
        trackPreviewBar.hidden = true;
      }
    }
  },
});

  const menuScreen = new MenuScreen({
    onPlay() {
      audio.unlock();
      requestFullscreen();
      setState(STATE.RACE_SETUP);
    },
  getProfile() {
    return playerProfile;
  },
  onSelectCosmetic(cosmeticId) {
    const result = selectCosmetic(playerProfile, cosmeticId);
    if (result.selected) {
      menuScreen.refreshProfile(playerProfile);
      if (!result.saved) {
        _showSaveNotice("Progress couldn't be saved. Your progress is available for this session only.");
      } else {
        _hideSaveNotice();
      }
    }
  },
  onSelectVehicle(vehicleId) {
    const result = selectVehicle(playerProfile, vehicleId);
    if (result.selected) {
      menuScreen.refreshProfile(playerProfile);
      if (!result.saved) {
        _showSaveNotice("Progress couldn't be saved. Your progress is available for this session only.");
      } else {
        _hideSaveNotice();
      }
    }
  },
  onSoundChange(enabled) {
    audio.unlock();
    audio.setEnabled(enabled);
  },
  onMusicVolumeChange(level) {
    audio.unlock();
    audio.setMusicVolume(level);
  },
  onSfxVolumeChange(level) {
    audio.unlock();
    audio.setSfxVolume(level);
  },
  onUiSound(kind) {
    audio.unlock();
    audio.playUi(kind);
  },
});

const audio = new AudioManager({
  enabled: menuScreen.isSoundEnabled(),
  musicVolume: menuScreen.getMusicVolume(),
  sfxVolume: menuScreen.getSfxVolume(),
});

// Race Setup module initialization
raceSetupInit({
  onUiSound(kind) {
    audio.unlock();
    audio.playUi(kind);
  },
});
raceSetupSetContinue((config) => {
  raceConfig = config;
  cameFromRaceSetup = true;
  setState(STATE.DRAW, { raceConfig });
});
raceSetupSetBack(() => {
  audio.unlock();
  audio.playUi('back');
  setState(STATE.MENU);
});

// Unlock Web Audio on first gesture AND recover cleanly if OS/browser suspends AudioContext later
function onUserAudioGesture() {
  audio.ensureRunning();
}
window.addEventListener('pointerdown', onUserAudioGesture, { passive: true });
window.addEventListener('keydown', onUserAudioGesture, { passive: true });
window.addEventListener('pagehide', () => {
  window.removeEventListener('pointerdown', onUserAudioGesture);
  window.removeEventListener('keydown', onUserAudioGesture);
  audio.dispose();
});

function teardownRace() {
  stopConfetti();
  audio.stopContinuousRaceAudio();
  finishActionLocked = false;
  finishOverlay.hidden = true;
  if (finishBanner) finishBanner.hidden = true;
  updateCountdownUI(null);
  raceScreen.classList.remove('is-countdown', 'is-finish');

  if (raceScene) {
    raceScene.dispose();
    raceScene = null;
  }
  btnSteerLeft.classList.remove('is-active');
  btnSteerRight.classList.remove('is-active');
  btnPedalBrake.classList.remove('is-active');
  btnPedalGas.classList.remove('is-active');
  wrongWayBanner.hidden = true;
  if (recoveryBanner) recoveryBanner.hidden = true;
  speedoValue.textContent = '0';
  speedoRev.hidden = true;
  speedoFill.style.strokeDashoffset = String(SPEEDO_ARC_LEN);
  speedoNeedle.style.transform = 'rotate(-135deg)';
}

function setState(nextState, payload) {
  const leavingRaceArea =
    (currentState === STATE.COUNTDOWN || currentState === STATE.RACE || currentState === STATE.FINISH) &&
    (nextState === STATE.MENU || nextState === STATE.DRAW);

  if (leavingRaceArea) {
    teardownRace();
  }

  currentState = nextState;

  if (nextState === STATE.MENU) {
    audio.setAppState('MENU');
    raceScreen.hidden = true;
    drawScreen.hidden = true;
    raceSetupScreen.hidden = true;
    menuScreen.show();
    return;
  }

  if (nextState === STATE.RACE_SETUP) {
    audio.setAppState('MENU');
    menuScreen.hide();
    raceScreen.hidden = true;
    drawScreen.hidden = true;
    raceSetupScreen.hidden = false;
    raceSetupShow();
    return;
  }

  if (nextState === STATE.DRAW) {
    audio.setAppState('DRAW');
    menuScreen.hide();
    raceScreen.hidden = true;
    raceSetupScreen.hidden = true;
    drawScreen.hidden = false;
    drawPad.resize();

    // Warm-load ONLY the single selected player vehicle while drawing so Race frame 0 mounts synchronously
    loadVehicleTemplate(playerProfile.selectedVehicle);
    return;
  }

  if (nextState === STATE.COUNTDOWN) {
    audio.resetRaceState();
    audio.setAppState('COUNTDOWN');
    menuScreen.hide();
    drawScreen.hidden = true;
    raceScreen.hidden = false;
    finishOverlay.hidden = true;
    if (finishBanner) finishBanner.hidden = true;
    finishActionLocked = false;
    stopConfetti();
    raceScreen.classList.add('is-countdown');
    raceScreen.classList.remove('is-finish');

    if (payload && payload.points) {
      if (raceScene) raceScene.dispose();
      raceSceneSeq += 1;
      const activeSceneSeq = raceSceneSeq;
      raceScene = new RaceScene(
        raceCanvas,
        minimapCanvas,
        { btnSteerLeft, btnSteerRight, btnPedalBrake, btnPedalGas },
        payload.points,
        {
          difficulty: normalizeDifficulty(
            (payload && payload.difficulty) || (raceConfig && raceConfig.difficulty) || CONFIG.bots.defaultDifficulty
          ),
          totalLaps: normalizeLapCount(
            (payload && payload.totalLaps) || (raceConfig && raceConfig.totalLaps) || CONFIG.totalLaps
          ),
          environment: normalizeEnvironmentSelection(
            (payload && payload.environment) || (raceConfig && raceConfig.environment) || 'auto'
          ),
          timeOfDay: normalizeTimeOfDaySelection(
            (payload && payload.timeOfDay) || (raceConfig && raceConfig.timeOfDay) || 'cycle'
          ),
          cosmetic: getCosmeticById(playerProfile.selectedCosmetic),
          vehicleId: playerProfile.selectedVehicle,
          onPhaseChange(phase) {
            if (phase === 'COUNTDOWN') {
              currentState = STATE.COUNTDOWN;
              raceScreen.classList.add('is-countdown');
              raceScreen.classList.remove('is-finish');
              finishOverlay.hidden = true;
              audio.setAppState('COUNTDOWN');
            } else if (phase === 'RACE') {
              currentState = STATE.RACE;
              raceScreen.classList.remove('is-countdown', 'is-finish');
              audio.setAppState('RACE');
            } else if (phase === 'FINISH') {
              currentState = STATE.FINISH;
              raceScreen.classList.remove('is-countdown');
              raceScreen.classList.add('is-finish');
              audio.setAppState('FINISH');
            }
          },
          onCountdownStep(step) {
            updateCountdownUI(step);
            audio.playCountdown(step);
            if (step === 'GO') vibrate(35);
          },
          onDriveAudio(dt, speedRatio, accel, boosting, airborne, skidActive, skidIntensity, cornerLoad, brake) {
            audio.updateDrive(
              dt,
              speedRatio,
              accel,
              boosting,
              airborne,
              skidActive,
              skidIntensity,
              cornerLoad,
              brake,
            );
          },
          onAiAudio(dt, playerX, playerZ, bots, maxSpeed) {
            audio.updateAiEngines(dt, playerX, playerZ, bots, maxSpeed);
          },
          onBoost() {
            audio.playBoost();
          },
          onJump() {
            audio.playJump();
          },
          onLanding(impact) {
            audio.playLanding(impact);
          },
          onCollision(tier, severity) {
            audio.playCollision(tier, severity);
            // Haptic feedback scaled to impact severity (light/medium/heavy)
            if (tier === 'heavy') vibrate(80);
            else if (tier === 'medium') vibrate(45);
            else if (tier === 'light') vibrate(20);
          },
          onLapComplete(lap, totalLaps) {
            audio.playLap(lap, totalLaps);
          },
          onRaceFinishMoment(rank) {
            audio.playFinish(rank);
          },
          onSpeedChange(kmh, isReversing) {
            speedoValue.textContent = String(kmh);
            speedoRev.hidden = !isReversing;
          },
          onSpeedNeedle(ratio) {
            const clamped = Math.min(1, Math.max(0, ratio));
            speedoFill.style.strokeDashoffset = String((SPEEDO_ARC_LEN * (1 - clamped)).toFixed(1));
            speedoNeedle.style.transform = `rotate(${(-135 + clamped * 270).toFixed(1)}deg)`;
          },
          onLapChange(lap, totalLaps) {
            hudLapNum.textContent = String(lap);
            if (hudLapTotal) {
              hudLapTotal.textContent = String(
                totalLaps || (raceConfig && raceConfig.totalLaps) || CONFIG.totalLaps
              );
            }
          },
          onRankChange(rank) {
            hudPosNum.textContent = String(rank);
          },
          onControlsVisual(left, right, accel, brake) {
            btnSteerLeft.classList.toggle('is-active', left);
            btnSteerRight.classList.toggle('is-active', right);
            btnPedalGas.classList.toggle('is-active', accel);
            btnPedalBrake.classList.toggle('is-active', brake);
          },
          onWrongWayChange(isWrongWay) {
            wrongWayBanner.hidden = !isWrongWay;
          },
          onRecoveryChange(visible) {
            if (recoveryBanner) recoveryBanner.hidden = !visible;
          },
          onCameraModeChange(mode) {
            cameraModeLabel.textContent = mode === 'hood' ? 'HOOD' : 'CHASE';
          },
          onFinishBanner(text) {
            if (!finishBanner) return;
            if (!text) {
              finishBanner.hidden = true;
            } else {
              finishBanner.textContent = text;
              finishBanner.hidden = false;
            }
          },
          onFinish(result) {
            const raceKey = `${activeSceneSeq}:${result.raceRunId || 0}`;
            let progSummary = null;
            if (raceKey !== lastRewardedRaceKey) {
              lastRewardedRaceKey = raceKey;
              progSummary = applyRaceResultToProfile(playerProfile, result);
              menuScreen.refreshProfile(playerProfile);
              if (progSummary && !progSummary.saved) {
        _showSaveNotice("Progress couldn't be saved. Your progress is available for this session only.");
              } else {
                _hideSaveNotice();
              }
            }
            const commentary = selectResultCommentary(result, { lastMessage: lastFinishCommentary });
            lastFinishCommentary = commentary.text;
            audio.playResultStamp(result.rank);
            showFinishUI(result, false, progSummary, commentary);
          },
          onResultsUpdate(result) {
            if (!finishOverlay.hidden && currentState === STATE.FINISH) {
              // Live trailing-bot standings update ONLY — never re-apply progression rewards
              showFinishUI(result, true, null);
            }
          },
          onPause() {
            audio.pause();
          },
          onResume() {
            audio.resume();
          },
        },
      );
    } else if (raceScene) {
      // Race Again on same track (rebuilds racer state only, no track rebuild)
      raceScene.restartRace();
    }
  }
}

// DRAW controls
btnDrawBack.addEventListener('click', () => {
  if (currentState !== STATE.DRAW) return;
  audio.unlock();
  audio.playUi('back');
  if (cameFromRaceSetup) {
    cameFromRaceSetup = false;
    setState(STATE.RACE_SETUP);
  } else {
    setState(STATE.MENU);
  }
});

btnClear.addEventListener('click', () => {
  if (currentState !== STATE.DRAW) return;
  audio.unlock();
  audio.playUi('click');
  drawPad.clear();
});

btnRace.addEventListener('click', () => {
  if (currentState !== STATE.DRAW) return;
  const status = drawPad.validate();
  if (!status.isValid) return;

  audio.unlock();
  audio.playUi('confirm');
  vibrate(15);
  const normalizedPoints = drawPad.getNormalizedPoints(CONFIG.trackWorldSize);
  const cfg = raceConfig || {
    difficulty: normalizeDifficulty(CONFIG.bots.defaultDifficulty),
    totalLaps: CONFIG.totalLaps,
    environment: 'auto',
    timeOfDay: 'cycle',
  };
  setState(STATE.COUNTDOWN, {
    points: normalizedPoints,
    difficulty: cfg.difficulty,
    totalLaps: cfg.totalLaps,
    environment: cfg.environment,
    timeOfDay: cfg.timeOfDay,
  });
  requestFullscreen();
});

// RACE HUD buttons — stop pointer propagation so tapping HUD never triggers steering
function stopPointer(event) {
  event.stopPropagation();
}

btnRaceExit.addEventListener('pointerdown', stopPointer);
btnRaceExit.addEventListener('click', (event) => {
  event.stopPropagation();
  audio.unlock();
  audio.playUi('back');
  vibrate(12);
  requestFullscreen();
  setState(STATE.DRAW);
});

btnCameraToggle.addEventListener('pointerdown', stopPointer);
btnCameraToggle.addEventListener('click', (event) => {
  event.stopPropagation();
  audio.unlock();
  audio.playUi('click');
  if (raceScene) raceScene.toggleCamera();
});

// FINISH buttons (guarded against accidental duplicate activations)
btnRaceAgain.addEventListener('click', () => {
  if (finishActionLocked || currentState !== STATE.FINISH || !raceScene) return;
  finishActionLocked = true;
  audio.unlock();
  audio.playUi('confirm');
  vibrate(15);
  if (finishBanner) finishBanner.hidden = true;
  setState(STATE.COUNTDOWN);
  requestFullscreen();
});

btnDrawNew.addEventListener('click', () => {
  if (finishActionLocked || currentState !== STATE.FINISH) return;
  finishActionLocked = true;
  audio.unlock();
  audio.playUi('back');
  vibrate(12);
  requestFullscreen();
  setState(STATE.DRAW);
  drawPad.clear();
});

if (btnFinishMenu) {
  btnFinishMenu.addEventListener('click', () => {
    if (finishActionLocked || currentState !== STATE.FINISH) return;
    finishActionLocked = true;
    audio.unlock();
    audio.playUi('back');
    vibrate(12);
    requestFullscreen();
    setState(STATE.MENU);
  });
}

// App always boots into MENU
setState(STATE.MENU);

// Startup loading overlay: hide once essential initialization is complete.
// Essential startup = module imports, MenuScreen + MenuWorld construction,
// WebGL renderer (or fallback), procedural menu-world build, menu visibility.
// Optional background assets (scenery GLBs, improved textures) continue loading
// asynchronously and do not gate the menu.
const _loadingScreen = document.getElementById('loading-screen');

function _setLoadingStatus(message) {
  const el = document.getElementById('loading-status');
  if (el) el.textContent = message;
}

function _hideLoadingScreen() {
  if (_loadingScreen) {
    _loadingScreen.hidden = true;
  }
}

// Safety timeout: never leave the player stuck on the loading screen.
setTimeout(_hideLoadingScreen, 5000);

_setLoadingStatus('Getting things ready…');
_hideLoadingScreen();

// Save failure notification: non-blocking, deduplicated, does not interrupt gameplay.
const _saveNotice = document.getElementById('save-notice');
let _lastSaveNotice = '';

function _showSaveNotice(message) {
  if (!_saveNotice) return;
  if (message === _lastSaveNotice) return;
  _lastSaveNotice = message;
  _saveNotice.textContent = message;
  _saveNotice.hidden = false;
}

function _hideSaveNotice() {
  if (!_saveNotice) return;
  _saveNotice.hidden = true;
  _lastSaveNotice = '';
}
