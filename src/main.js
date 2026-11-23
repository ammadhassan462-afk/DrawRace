import { MenuScreen } from './menu.js';
import { DrawPad } from './drawPad.js';
import { RaceScene } from './raceScene.js';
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

// DRAW elements
const drawScreen = document.getElementById('draw-screen');
const drawCanvas = document.getElementById('draw-canvas');
const drawHint = document.getElementById('draw-hint');
const btnDrawBack = document.getElementById('btn-draw-back');
const btnClear = document.getElementById('btn-clear');
const btnRace = document.getElementById('btn-race');

// RACE / COUNTDOWN / FINISH elements
const raceScreen = document.getElementById('race-screen');
const raceCanvas = document.getElementById('race-canvas');
const minimapCanvas = document.getElementById('minimap-canvas');
const btnRaceExit = document.getElementById('btn-race-exit');
const btnCameraToggle = document.getElementById('btn-camera-toggle');
const cameraModeLabel = document.getElementById('camera-mode-label');
const hudLapNum = document.getElementById('hud-lap-num');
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

const finishOverlay = document.getElementById('finish-overlay');
const confettiCanvas = document.getElementById('confetti-canvas');
const finishTrophy = document.getElementById('finish-emblem-trophy');
const finishFlag = document.getElementById('finish-emblem-flag');
const finishRibbon = document.getElementById('finish-ribbon');
const finishPlaceText = document.getElementById('finish-place-text');
const finishTimeValue = document.getElementById('finish-time-value');
const btnRaceAgain = document.getElementById('btn-race-again');
const btnDrawNew = document.getElementById('btn-draw-new');

let lastHintText = '';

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
function formatTime(totalSeconds) {
  const mins = Math.floor(totalSeconds / 60);
  const secs = Math.floor(totalSeconds % 60);
  const hundredths = Math.floor((totalSeconds * 100) % 100);
  return (
    String(mins).padStart(2, '0') +
    ':' +
    String(secs).padStart(2, '0') +
    '.' +
    String(hundredths).padStart(2, '0')
  );
}

function updateCountdownUI(step) {
  if (step === null) {
    countdownOverlay.hidden = true;
    return;
  }
  countdownOverlay.hidden = false;
  const order = [3, 2, 1, 'GO'];
  const activeIdx = order.indexOf(step);
  for (let i = 0; i < order.length; i += 1) {
    const node = cdNodes[order[i]];
    node.classList.toggle('is-active', i === activeIdx);
    node.classList.toggle('is-past', i < activeIdx);
  }
}

function showFinishUI(result) {
  const isPodium = result.rank <= 3;
  finishTrophy.hidden = !isPodium;
  finishFlag.hidden = isPodium;
  finishRibbon.classList.toggle('is-non-podium', !isPodium);
  finishPlaceText.textContent = PLACE_LABELS[Math.min(result.rank - 1, PLACE_LABELS.length - 1)];
  finishTimeValue.textContent = formatTime(result.totalTime);
  finishOverlay.hidden = false;

  if (isPodium) {
    startConfetti();
  } else {
    stopConfetti();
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
  },
});

const menuScreen = new MenuScreen({
  onPlay() {
    setState(STATE.DRAW);
  },
});

function teardownRace() {
  stopConfetti();
  finishOverlay.hidden = true;
  countdownOverlay.hidden = true;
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
    raceScreen.hidden = true;
    drawScreen.hidden = true;
    menuScreen.show();
    return;
  }

  if (nextState === STATE.DRAW) {
    menuScreen.hide();
    raceScreen.hidden = true;
    drawScreen.hidden = false;
    drawPad.resize();
    return;
  }

  if (nextState === STATE.COUNTDOWN) {
    menuScreen.hide();
    drawScreen.hidden = true;
    raceScreen.hidden = false;
    finishOverlay.hidden = true;
    stopConfetti();
    raceScreen.classList.add('is-countdown');
    raceScreen.classList.remove('is-finish');

    if (payload && payload.points) {
      if (raceScene) raceScene.dispose();
      raceScene = new RaceScene(
        raceCanvas,
        minimapCanvas,
        { btnSteerLeft, btnSteerRight, btnPedalBrake, btnPedalGas },
        payload.points,
        {
          onPhaseChange(phase) {
            if (phase === 'COUNTDOWN') {
              currentState = STATE.COUNTDOWN;
              raceScreen.classList.add('is-countdown');
              raceScreen.classList.remove('is-finish');
              finishOverlay.hidden = true;
            } else if (phase === 'RACE') {
              currentState = STATE.RACE;
              raceScreen.classList.remove('is-countdown', 'is-finish');
            } else if (phase === 'FINISH') {
              currentState = STATE.FINISH;
              raceScreen.classList.remove('is-countdown');
              raceScreen.classList.add('is-finish');
            }
          },
          onCountdownStep(step) {
            updateCountdownUI(step);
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
          onLapChange(lap) {
            hudLapNum.textContent = String(lap);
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
          onFinish(result) {
            showFinishUI(result);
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
  setState(STATE.MENU);
});

btnClear.addEventListener('click', () => {
  if (currentState !== STATE.DRAW) return;
  drawPad.clear();
});

btnRace.addEventListener('click', () => {
  if (currentState !== STATE.DRAW) return;
  const status = drawPad.validate();
  if (!status.isValid) return;

  const normalizedPoints = drawPad.getNormalizedPoints(CONFIG.trackWorldSize);
  setState(STATE.COUNTDOWN, { points: normalizedPoints });
});

// RACE HUD buttons — stop pointer propagation so tapping HUD never triggers steering
function stopPointer(event) {
  event.stopPropagation();
}

btnRaceExit.addEventListener('pointerdown', stopPointer);
btnRaceExit.addEventListener('click', (event) => {
  event.stopPropagation();
  setState(STATE.DRAW);
});

btnCameraToggle.addEventListener('pointerdown', stopPointer);
btnCameraToggle.addEventListener('click', (event) => {
  event.stopPropagation();
  if (raceScene) raceScene.toggleCamera();
});

// FINISH buttons
btnRaceAgain.addEventListener('click', () => {
  if (currentState !== STATE.FINISH || !raceScene) return;
  setState(STATE.COUNTDOWN);
});

btnDrawNew.addEventListener('click', () => {
  if (currentState !== STATE.FINISH) return;
  setState(STATE.DRAW);
});

// App always boots into MENU
setState(STATE.MENU);
