import { CONFIG } from './config.js';

const TUNING_FIELDS = [
  // Stage 1: Steering & Longitudinal
  { key: 'steerTurnRate', label: 'Steer Turn', min: 4, max: 24, step: 0.5 },
  { key: 'steerReturnRate', label: 'Steer Return', min: 6, max: 30, step: 0.5 },
  { key: 'yawAccelRate', label: 'Yaw Inertia', min: 5, max: 25, step: 0.5 },
  { key: 'yawSettleRate', label: 'Yaw Settle', min: 6, max: 28, step: 0.5 },
  { key: 'yawRateMax', label: 'Max YawRate', min: 1.0, max: 3.5, step: 0.05 },
  { key: 'brakeBaseDecel', label: 'Brake Base', min: 16, max: 64, step: 1 },
  { key: 'brakeRampRate', label: 'Brake Ramp', min: 0, max: 2.0, step: 0.05 },
  { key: 'coastAeroDrag', label: 'Aero Drag', min: 0.005, max: 0.08, step: 0.002 },
  { key: 'coastRollDrag', label: 'Roll Drag', min: 1.0, max: 12.0, step: 0.2 },
  { key: 'reverseRecoveryDecel', label: 'Rev Recov', min: 24, max: 100, step: 2 },
  // Stage 2: Lateral Grip, Slip & Drift
  { key: 'gripOnRoad', label: 'Lateral Grip', min: 4, max: 18, step: 0.5 },
  { key: 'lateralGripLimit', label: 'Grip Limit', min: 18, max: 65, step: 1 },
  { key: 'slideBuildRate', label: 'Slide Build', min: 1.0, max: 10.0, step: 0.25 },
  { key: 'slideRecoverRate', label: 'Slide Recov', min: 1.0, max: 10.0, step: 0.25 },
  { key: 'countersteerAssist', label: 'Countersteer', min: 0, max: 3.0, step: 0.1 },
  { key: 'visualSlipMax', label: 'Visual Slip', min: 0, max: 0.35, step: 0.01 },
];

/**
 * Create a compact, collapsible, development-only physics tuning panel (toggled with F4).
 * Module-level function called ONLY inside `if (import.meta.env.DEV)` so Vite/Rolldown
 * completely tree-shakes this entire file out of production builds.
 *
 * @param {() => ReturnType<import('./playerPhysics.js').createPlayerState>} getPlayer
 * @returns {{ update: (rawDt: number) => void, dispose: () => void }}
 */
export function createDevTuningPanel(getPlayer) {
  // Capture initial defaults so Reset restores exact config.js values
  const defaults = {};
  for (let i = 0; i < TUNING_FIELDS.length; i += 1) {
    const k = TUNING_FIELDS[i].key;
    defaults[k] = CONFIG.player[k];
  }

  const root = document.createElement('aside');
  root.id = 'dev-tuning-panel';
  root.style.cssText = [
    'position:fixed',
    'left:12px',
    'top:68px',
    'z-index:1000',
    'width:236px',
    'max-height:calc(100vh - 160px)',
    'overflow-y:auto',
    'padding:8px 10px',
    'border-radius:10px',
    'background:rgba(6,18,40,0.88)',
    'border:1px solid rgba(180,252,252,0.35)',
    'color:#E8F6FF',
    'font:600 11px/1.35 system-ui,sans-serif',
    'box-shadow:0 8px 24px rgba(0,0,0,0.5)',
    'display:none',
  ].join(';');

  // Stop pointer/keyboard events from reaching the game while dragging sliders
  const stopEvt = (e) => e.stopPropagation();
  root.addEventListener('pointerdown', stopEvt);
  root.addEventListener('pointermove', stopEvt);
  root.addEventListener('pointerup', stopEvt);
  root.addEventListener('keydown', stopEvt);

  const header = document.createElement('div');
  header.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;';
  const title = document.createElement('strong');
  title.textContent = 'Physics Tuning (F4)';
  title.style.color = '#F8C808';

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.textContent = 'Reset';
  resetBtn.style.cssText =
    'padding:2px 8px;border-radius:6px;border:1px solid rgba(255,255,255,0.3);background:#2D405E;color:#fff;font:700 11px sans-serif;cursor:pointer;';
  header.append(title, resetBtn);
  root.appendChild(header);

  const telemetry = document.createElement('div');
  telemetry.style.cssText =
    'margin-bottom:8px;padding:5px 6px;border-radius:6px;background:rgba(0,0,0,0.35);font:600 11px/1.4 monospace;color:#B4FCFC;white-space:pre;';
  root.appendChild(telemetry);

  const inputs = [];
  for (let i = 0; i < TUNING_FIELDS.length; i += 1) {
    const f = TUNING_FIELDS[i];
    const row = document.createElement('label');
    row.style.cssText = 'display:block;margin-bottom:5px;';

    const top = document.createElement('div');
    top.style.cssText = 'display:flex;justify-content:space-between;';
    const nameSpan = document.createElement('span');
    nameSpan.textContent = f.label;
    const valSpan = document.createElement('span');
    valSpan.style.fontFamily = 'monospace';
    valSpan.textContent = String(CONFIG.player[f.key]);
    top.append(nameSpan, valSpan);

    const range = document.createElement('input');
    range.type = 'range';
    range.min = String(f.min);
    range.max = String(f.max);
    range.step = String(f.step);
    range.value = String(CONFIG.player[f.key]);
    range.style.cssText = 'width:100%;margin:2px 0 0;accent-color:#0888F8;cursor:pointer;';

    range.addEventListener('input', () => {
      const next = Number(range.value);
      CONFIG.player[f.key] = next;
      valSpan.textContent = String(next);
    });

    row.append(top, range);
    root.appendChild(row);
    inputs.push({ key: f.key, range, valSpan });
  }

  resetBtn.addEventListener('click', () => {
    for (let i = 0; i < inputs.length; i += 1) {
      const item = inputs[i];
      const def = defaults[item.key];
      CONFIG.player[item.key] = def;
      item.range.value = String(def);
      item.valSpan.textContent = String(def);
    }
  });

  document.body.appendChild(root);

  let visible = false;
  let accum = 0;

  const onKeyDown = (event) => {
    if (event.code === 'F4' && !event.repeat) {
      event.preventDefault();
      visible = !visible;
      root.style.display = visible ? 'block' : 'none';
    }
  };
  window.addEventListener('keydown', onKeyDown);

  function update(rawDt) {
    if (!visible) return;
    accum += rawDt;
    if (accum < 0.15) return;
    accum = 0;

    const p = getPlayer();
    if (!p) return;
    const surface = p.offRoadFactor >= 0.95 ? 'Grass' : p.offRoadFactor > 0.05 ? 'Curb' : 'Asphalt';
    const kmh = Math.round(Math.abs(p.speed) * CONFIG.speedToKmh);
    telemetry.textContent =
      `Spd: ${kmh} km/h (${p.speed.toFixed(1)})\n` +
      `YawR: ${p.yawRate.toFixed(2)}  Str: ${p.steerValue.toFixed(2)}\n` +
      `Slide: ${p.slideFactor.toFixed(2)}  vLat: ${p.lateralSpeed.toFixed(1)}\n` +
      `Surf: ${surface} (${p.offRoadFactor.toFixed(2)})`;
  }

  function dispose() {
    window.removeEventListener('keydown', onKeyDown);
    root.removeEventListener('pointerdown', stopEvt);
    root.removeEventListener('pointermove', stopEvt);
    root.removeEventListener('pointerup', stopEvt);
    root.removeEventListener('keydown', stopEvt);
    if (root.parentNode) {
      root.parentNode.removeChild(root);
    }
  }

  return { update, dispose };
}

