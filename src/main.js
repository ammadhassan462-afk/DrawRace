import { MenuScreen } from './menu.js';
import { DrawPad } from './drawPad.js';
import { RaceScene } from './raceScene.js';
import { CONFIG } from './config.js';

const STATE = {
  MENU: 'MENU',
  DRAW: 'DRAW',
  RACE: 'RACE',
};

const SPEEDO_ARC_LEN = 235.6;
const MAX_DISPLAY_KMH = Math.round(CONFIG.maxSpeed * CONFIG.speedToKmh);

let currentState = STATE.MENU;
let raceScene = null;

// DRAW elements
const drawScreen = document.getElementById('draw-screen');
const drawCanvas = document.getElementById('draw-canvas');
const drawHint = document.getElementById('draw-hint');
const btnDrawBack = document.getElementById('btn-draw-back');
const btnClear = document.getElementById('btn-clear');
const btnRace = document.getElementById('btn-race');

// RACE elements
const raceScreen = document.getElementById('race-screen');
const raceCanvas = document.getElementById('race-canvas');
const btnRaceBack = document.getElementById('btn-race-back');
const btnCameraToggle = document.getElementById('btn-camera-toggle');
const cameraModeLabel = document.getElementById('camera-mode-label');
const steerIndLeft = document.getElementById('steer-ind-left');
const steerIndRight = document.getElementById('steer-ind-right');
const speedoValue = document.getElementById('speedo-value');
const speedoFill = document.getElementById('speedo-fill');

let lastHintText = '';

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
  if (raceScene) {
    raceScene.dispose();
    raceScene = null;
  }
  steerIndLeft.classList.remove('is-active');
  steerIndRight.classList.remove('is-active');
  speedoValue.textContent = '0';
  speedoFill.style.strokeDashoffset = String(SPEEDO_ARC_LEN);
}

function setState(nextState, payload) {
  if (currentState === STATE.RACE && nextState !== STATE.RACE) {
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

  if (nextState === STATE.RACE) {
    menuScreen.hide();
    drawScreen.hidden = true;
    raceScreen.hidden = false;

    raceScene = new RaceScene(raceCanvas, payload.points, {
      onSpeedChange(kmh) {
        speedoValue.textContent = String(kmh);
        const ratio = Math.min(1, kmh / MAX_DISPLAY_KMH);
        speedoFill.style.strokeDashoffset = String((SPEEDO_ARC_LEN * (1 - ratio)).toFixed(1));
      },
      onSteerChange(dir) {
        steerIndLeft.classList.toggle('is-active', dir < 0);
        steerIndRight.classList.toggle('is-active', dir > 0);
      },
      onCameraModeChange(mode) {
        cameraModeLabel.textContent = mode === 'hood' ? 'HOOD' : 'CHASE';
      },
    });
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
  setState(STATE.RACE, { points: normalizedPoints });
});

// RACE HUD buttons — stop pointer propagation so tapping HUD never triggers steering
function stopPointer(event) {
  event.stopPropagation();
}

btnRaceBack.addEventListener('pointerdown', stopPointer);
btnRaceBack.addEventListener('click', (event) => {
  event.stopPropagation();
  if (currentState !== STATE.RACE) return;
  setState(STATE.DRAW);
});

btnCameraToggle.addEventListener('pointerdown', stopPointer);
btnCameraToggle.addEventListener('click', (event) => {
  event.stopPropagation();
  if (currentState !== STATE.RACE || !raceScene) return;
  raceScene.toggleCamera();
});

// App always boots into MENU
setState(STATE.MENU);
