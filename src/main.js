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

const STATE = {
  MENU: 'MENU',
  DRAW: 'DRAW',
  COUNTDOWN: 'COUNTDOWN',
  RACE: 'RACE',
  FINISH: 'FINISH',
};

const SPEEDO_ARC_LEN = 273.3;
const PLACE_LABELS = ['1st PLACE!', '2nd PLACE!', '3rd PLACE!', '4th PLACE', '5th PLACE'];

let currentState = STATE.MENU;
let raceScene = null;
let raceSceneSeq = 0;
let lastRewardedRaceKey = null;
let selectedDifficulty = normalizeDifficulty(CONFIG.bots.defaultDifficulty);
const playerProfile = loadProfile();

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
const difficultySelector = document.getElementById('difficulty-selector');
const difficultyButtons = difficultySelector
  ? Array.from(difficultySelector.querySelectorAll('.diff-btn'))
  : [];
const lapSelector = document.getElementById('lap-selector');
const lapButtons = lapSelector ? Array.from(lapSelector.querySelectorAll('.lap-btn')) : [];
const environmentSelector = document.getElementById('environment-selector');
const environmentButtons = environmentSelector
  ? Array.from(environmentSelector.querySelectorAll('.env-btn'))
  : [];
const timeSelector = document.getElementById('time-selector');
const timeButtons = timeSelector ? Array.from(timeSelector.querySelectorAll('.time-btn')) : [];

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
    setState(STATE.DRAW);
  },
  getProfile() {
    return playerProfile;
  },
  onSelectCosmetic(cosmeticId) {
    if (selectCosmetic(playerProfile, cosmeticId)) {
      menuScreen.refreshProfile(playerProfile);
    }
  },
  onSelectVehicle(vehicleId) {
    if (selectVehicle(playerProfile, vehicleId)) {
      menuScreen.refreshProfile(playerProfile);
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
    menuScreen.show();
    return;
  }

  if (nextState === STATE.DRAW) {
    audio.setAppState('DRAW');
    menuScreen.hide();
    raceScreen.hidden = true;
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
          difficulty: normalizeDifficulty(payload.difficulty || selectedDifficulty),
          totalLaps: normalizeLapCount(payload.totalLaps ?? selectedLaps),
          environment: normalizeEnvironmentSelection(payload.environment ?? selectedEnvironment),
          timeOfDay: normalizeTimeOfDaySelection(payload.timeOfDay ?? selectedTimeOfDay),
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
            if (hudLapTotal) hudLapTotal.textContent = String(totalLaps || selectedLaps);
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
  setState(STATE.MENU);
});

btnClear.addEventListener('click', () => {
  if (currentState !== STATE.DRAW) return;
  audio.unlock();
  audio.playUi('click');
  drawPad.clear();
});

function setSelectedDifficulty(nextDifficulty) {
  selectedDifficulty = normalizeDifficulty(nextDifficulty);
  for (let i = 0; i < difficultyButtons.length; i += 1) {
    const btn = difficultyButtons[i];
    const isSelected = btn.dataset.difficulty === selectedDifficulty;
    btn.classList.toggle('is-selected', isSelected);
    btn.setAttribute('aria-checked', String(isSelected));
  }
}

setSelectedDifficulty(selectedDifficulty);

for (let i = 0; i < difficultyButtons.length; i += 1) {
  const btn = difficultyButtons[i];
  btn.addEventListener('pointerdown', (event) => {
    event.stopPropagation();
  });
  btn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (currentState !== STATE.DRAW) return;
    audio.unlock();
    audio.playUi('click');
    setSelectedDifficulty(btn.dataset.difficulty);
  });
}

let selectedLaps = CONFIG.totalLaps;

function setSelectedLaps(nextLaps) {
  selectedLaps = normalizeLapCount(nextLaps);
  for (let i = 0; i < lapButtons.length; i += 1) {
    const btn = lapButtons[i];
    const isSelected = Number(btn.dataset.laps) === selectedLaps;
    btn.classList.toggle('is-selected', isSelected);
    btn.setAttribute('aria-checked', String(isSelected));
  }
}

setSelectedLaps(selectedLaps);

for (let i = 0; i < lapButtons.length; i += 1) {
  const btn = lapButtons[i];
  btn.addEventListener('pointerdown', (event) => {
    event.stopPropagation();
  });
  btn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (currentState !== STATE.DRAW) return;
    audio.unlock();
    audio.playUi('click');
    setSelectedLaps(btn.dataset.laps);
  });
}

let selectedEnvironment = 'auto';

function setSelectedEnvironment(nextEnv) {
  selectedEnvironment = normalizeEnvironmentSelection(nextEnv);
  for (let i = 0; i < environmentButtons.length; i += 1) {
    const btn = environmentButtons[i];
    const isSelected = btn.dataset.env === selectedEnvironment;
    btn.classList.toggle('is-selected', isSelected);
    btn.setAttribute('aria-checked', String(isSelected));
  }
}

setSelectedEnvironment(selectedEnvironment);

for (let i = 0; i < environmentButtons.length; i += 1) {
  const btn = environmentButtons[i];
  btn.addEventListener('pointerdown', (event) => {
    event.stopPropagation();
  });
  btn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (currentState !== STATE.DRAW) return;
    audio.unlock();
    audio.playUi('click');
    setSelectedEnvironment(btn.dataset.env);
  });
}

let selectedTimeOfDay = 'cycle';

function setSelectedTimeOfDay(nextTime) {
  selectedTimeOfDay = normalizeTimeOfDaySelection(nextTime);
  for (let i = 0; i < timeButtons.length; i += 1) {
    const btn = timeButtons[i];
    const isSelected = btn.dataset.time === selectedTimeOfDay;
    btn.classList.toggle('is-selected', isSelected);
    btn.setAttribute('aria-checked', String(isSelected));
  }
}

setSelectedTimeOfDay(selectedTimeOfDay);

for (let i = 0; i < timeButtons.length; i += 1) {
  const btn = timeButtons[i];
  btn.addEventListener('pointerdown', (event) => {
    event.stopPropagation();
  });
  btn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (currentState !== STATE.DRAW) return;
    audio.unlock();
    audio.playUi('click');
    setSelectedTimeOfDay(btn.dataset.time);
  });
}

btnRace.addEventListener('click', () => {
  if (currentState !== STATE.DRAW) return;
  const status = drawPad.validate();
  if (!status.isValid) return;

  audio.unlock();
  audio.playUi('confirm');
  const normalizedPoints = drawPad.getNormalizedPoints(CONFIG.trackWorldSize);
  setState(STATE.COUNTDOWN, {
    points: normalizedPoints,
    difficulty: selectedDifficulty,
    totalLaps: selectedLaps,
    environment: selectedEnvironment,
    timeOfDay: selectedTimeOfDay,
  });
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
  if (finishBanner) finishBanner.hidden = true;
  setState(STATE.COUNTDOWN);
});

btnDrawNew.addEventListener('click', () => {
  if (finishActionLocked || currentState !== STATE.FINISH) return;
  finishActionLocked = true;
  audio.unlock();
  audio.playUi('back');
  setState(STATE.DRAW);
  drawPad.clear();
});

if (btnFinishMenu) {
  btnFinishMenu.addEventListener('click', () => {
    if (finishActionLocked || currentState !== STATE.FINISH) return;
    finishActionLocked = true;
    audio.unlock();
    audio.playUi('back');
    setState(STATE.MENU);
  });
}

// App always boots into MENU
setState(STATE.MENU);
