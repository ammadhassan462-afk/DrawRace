import { MenuScreen } from './menu.js';
import { DrawPad } from './drawPad.js';

const STATE = {
  MENU: 'MENU',
  DRAW: 'DRAW',
};

let currentState = STATE.MENU;

const drawScreen = document.getElementById('draw-screen');
const drawCanvas = document.getElementById('draw-canvas');
const drawHint = document.getElementById('draw-hint');
const btnDrawBack = document.getElementById('btn-draw-back');
const btnClear = document.getElementById('btn-clear');
const btnRace = document.getElementById('btn-race');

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

function setState(nextState) {
  currentState = nextState;

  if (nextState === STATE.MENU) {
    drawScreen.hidden = true;
    menuScreen.show();
    return;
  }

  if (nextState === STATE.DRAW) {
    menuScreen.hide();
    drawScreen.hidden = false;
    drawPad.resize();
  }
}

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

  const normalizedPoints = drawPad.getNormalizedPoints(300);
  // Phase 1 placeholder: Phase 2 will pass these points into trackBuilder + raceScene.
  console.log('[Track Racer] Normalized track points (300x300 XZ):', normalizedPoints);
});

// Start in MENU state
setState(STATE.MENU);
