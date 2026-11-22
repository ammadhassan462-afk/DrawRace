import { DrawPad } from './drawPad.js';

const STATE = {
  DRAW: 'DRAW',
};

let currentState = STATE.DRAW;

const drawCanvas = document.getElementById('draw-canvas');
const drawHint = document.getElementById('draw-hint');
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
