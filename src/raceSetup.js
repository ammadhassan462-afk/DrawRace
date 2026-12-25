import { normalizeEnvironmentSelection, normalizeTimeOfDaySelection } from './environmentThemes.js';
import { normalizeDifficulty } from './bots.js';
import { normalizeLapCount } from './raceResults.js';
import { getVehicleById } from './vehicleCatalog.js';
import { loadProfile } from './progression.js';

const WORLD_IDS = Object.freeze(['alpine', 'desert', 'forest', 'coastal']);
const WORLD_LABELS = Object.freeze({
  alpine: 'Alpine Pass',
  desert: 'Canyon Desert',
  forest: 'Emerald Forest',
  coastal: 'Coastal Circuit',
});
const WORLD_SUBTITLES = Object.freeze({
  alpine: 'Snowy peaks · Ice & rock',
  desert: 'Red-rock canyon · Desert heat',
  forest: 'Deep emerald forest · Natural terrain',
  coastal: 'Ocean coast · Bright seaside',
});
const WORLD_COLORS = Object.freeze({
  alpine: '#0EA5E9',
  desert: '#DC2626',
  forest: '#16A34A',
  coastal: '#0891B2',
});
const WORLD_ICONS = Object.freeze({
  alpine: '<svg class="race-setup-world-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 19 9 6l4 7 3-4 6 10H2z"/></svg>',
  desert: '<svg class="race-setup-world-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="17" cy="7" r="3"/><path d="M2 19c3-5 7-5 10 0 2.5 4 6 4 10-1"/></svg>',
  forest: '<svg class="race-setup-world-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 6 12h3l-4 6h14l-4-6h3L12 3z"/><path d="M12 18v3"/></svg>',
  coastal: '<svg class="race-setup-world-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="17" cy="6" r="3"/><path d="M2 15c2.5-2 5-2 7.5 0s5 2 7.5 0 3.5-2 5 0"/><path d="M2 20c2.5-2 5-2 7.5 0s5 2 7.5 0 3.5-2 5 0"/></svg>',
});

const DIFFICULTY_IDS = Object.freeze(['easy', 'medium', 'hard', 'elite']);
const LAP_IDS = Object.freeze([1, 3, 5]);
const TIME_OF_DAY_IDS = Object.freeze(['auto', 'day', 'night', 'cycle']);
const TIME_OF_DAY_LABELS = Object.freeze({
  auto: 'Auto',
  day: 'Day',
  night: 'Night',
  cycle: 'Cycle',
});

let selectedWorld = 'auto';
let selectedDifficulty = normalizeDifficulty('medium');
let selectedLaps = 3;
let selectedTimeOfDay = 'cycle';

let root = null;
let backBtn = null;
let continueBtn = null;
let worldCards = null;
let difficultyButtons = null;
let lapButtons = null;
let timeButtons = null;

let vehicleClassEl = null;
let vehicleStatEls = null;
let vehicleAccentEl = null;
let vehicleNameEl = null;
let vehiclePreviewEl = null;

let timeOfDayGrid = null;

let onContinue = null;
let onUiSound = null;

function worldCard(worldId) {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'race-setup-world-card';
  card.setAttribute('role', 'radio');
  card.setAttribute('aria-checked', String(worldId === selectedWorld));
  card.dataset.world = worldId;

  const color = WORLD_COLORS[worldId];
  const iconHtml = WORLD_ICONS[worldId] || '';
  card.style.setProperty('--rs-accent', color);

  const preview = document.createElement('div');
  preview.className = 'race-setup-world-preview';
  preview.style.backgroundImage = `url("./assets/images/world-previews/${worldId}.webp")`;

  const body = document.createElement('div');
  body.className = 'race-setup-world-body';

  const nameRow = document.createElement('div');
  nameRow.className = 'race-setup-world-name-row';

  const iconWrap = document.createElement('span');
  iconWrap.className = 'race-setup-world-icon-wrap';
  iconWrap.innerHTML = iconHtml;
  const iconEl = iconWrap.querySelector('.race-setup-world-icon');
  if (iconEl) iconEl.style.color = color;

  const name = document.createElement('span');
  name.className = 'race-setup-world-name';
  name.textContent = WORLD_LABELS[worldId];

  const sub = document.createElement('span');
  sub.className = 'race-setup-world-sub';
  sub.textContent = WORLD_SUBTITLES[worldId] || '';

  nameRow.append(iconWrap, name);
  body.append(nameRow, sub);
  card.append(preview, body);
  return card;
}

function difficultyButton(diffId) {
  const cfg = getDifficultyConfig(diffId);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'diff-btn race-setup-diff-btn';
  btn.setAttribute('role', 'radio');
  btn.setAttribute('aria-checked', String(diffId === selectedDifficulty));
  btn.dataset.difficulty = diffId;
  btn.textContent = cfg.label;
  return btn;
}

function lapButton(laps) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'diff-btn lap-btn race-setup-lap-btn';
  btn.setAttribute('role', 'radio');
  btn.setAttribute('aria-checked', String(laps === selectedLaps));
  btn.dataset.laps = String(laps);
  btn.textContent = laps === 1 ? '1 Lap' : `${laps} Laps`;
  return btn;
}

function timeOfDayButton(timeId) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'diff-btn time-btn race-setup-time-btn';
  btn.setAttribute('role', 'radio');
  btn.setAttribute('aria-checked', String(timeId === selectedTimeOfDay));
  btn.dataset.time = timeId;
  btn.textContent = TIME_OF_DAY_LABELS[timeId] || timeId;
  return btn;
}

function getDifficultyConfig(diffKey) {
  const cfg = (typeof window !== 'undefined' && window.CONFIG && window.CONFIG.bots
    && window.CONFIG.bots.difficulties && window.CONFIG.bots.difficulties[diffKey]);
  if (cfg && cfg.label) return { label: cfg.label };
  const labels = { easy: 'Easy', medium: 'Medium', hard: 'Hard', elite: 'Elite' };
  return { label: labels[diffKey] || 'Medium' };
}

function updateWorldUI() {
  if (!worldCards) return;
  for (let i = 0; i < worldCards.length; i += 1) {
    const card = worldCards[i];
    const isSelected = card.dataset.world === selectedWorld;
    card.setAttribute('aria-checked', String(isSelected));
    card.classList.toggle('is-selected', isSelected);
  }
}

function updateDifficultyUI() {
  if (!difficultyButtons) return;
  for (let i = 0; i < difficultyButtons.length; i += 1) {
    const btn = difficultyButtons[i];
    const isSelected = btn.dataset.difficulty === selectedDifficulty;
    btn.classList.toggle('is-selected', isSelected);
    btn.setAttribute('aria-checked', String(isSelected));
  }
}

function updateLapUI() {
  if (!lapButtons) return;
  for (let i = 0; i < lapButtons.length; i += 1) {
    const btn = lapButtons[i];
    const isSelected = Number(btn.dataset.laps) === selectedLaps;
    btn.classList.toggle('is-selected', isSelected);
    btn.setAttribute('aria-checked', String(isSelected));
  }
}

function updateTimeOfDayUI() {
  if (!timeButtons) return;
  for (let i = 0; i < timeButtons.length; i += 1) {
    const btn = timeButtons[i];
    const isSelected = btn.dataset.time === selectedTimeOfDay;
    btn.classList.toggle('is-selected', isSelected);
    btn.setAttribute('aria-checked', String(isSelected));
  }
}

function updateContinueState() {
  if (!continueBtn) return;
  continueBtn.disabled = false;
}

export function setContinueHandler(handler) {
  onContinue = handler;
}

export function getConfig() {
  return {
    world: normalizeEnvironmentSelection(selectedWorld),
    difficulty: normalizeDifficulty(selectedDifficulty),
    totalLaps: normalizeLapCount(selectedLaps),
    timeOfDay: normalizeTimeOfDaySelection(selectedTimeOfDay),
  };
}

export function getVehicleId() {
  const profile = loadProfile();
  return profile && profile.selectedVehicle ? profile.selectedVehicle : undefined;
}

export function updateVehiclePreview() {
  const profile = loadProfile();
  const vehicleId = profile && profile.selectedVehicle ? profile.selectedVehicle : undefined;
  const veh = vehicleId ? getVehicleById(vehicleId) : null;

  if (!veh) return;

  const color = veh.accentCss || '#3B82F6';

  if (vehicleNameEl) vehicleNameEl.textContent = veh.name;
  if (vehicleClassEl) vehicleClassEl.textContent = veh.vehicleClass;
  if (vehicleAccentEl) vehicleAccentEl.style.backgroundColor = color;

  if (vehiclePreviewEl) {
    vehiclePreviewEl.src = `./assets/images/vehicle-previews/${veh.id}.webp`;
    vehiclePreviewEl.alt = `${veh.name} vehicle preview`;
  }

  const ds = veh.displayStats;
  if (vehicleStatEls && ds) {
    const keys = ['speed', 'accel', 'handling', 'grip', 'boost'];
    for (let i = 0; i < keys.length; i += 1) {
      const el = vehicleStatEls[keys[i]];
      if (el) el.style.width = `${ds[keys[i]]}%`;
    }
  }
}

export function init(options = {}) {
  root = document.getElementById('race-setup-screen');
  if (!root) return;

  backBtn = document.getElementById('btn-race-setup-back');
  continueBtn = document.getElementById('btn-race-setup-continue');

  const worldGrid = document.getElementById('race-setup-world-grid');
  const difficultyGrid = document.getElementById('race-setup-difficulty-grid');
  const lapGrid = document.getElementById('race-setup-lap-grid');
  timeOfDayGrid = document.getElementById('race-setup-time-grid');

  onUiSound = options.onUiSound || null;

  vehicleNameEl = document.getElementById('race-setup-vehicle-name');
  vehicleClassEl = document.getElementById('race-setup-vehicle-class');
  vehicleAccentEl = document.getElementById('race-setup-vehicle-accent');
  vehiclePreviewEl = document.getElementById('race-setup-vehicle-silhouette');
  vehicleStatEls = {
    speed: document.getElementById('race-setup-stat-speed'),
    accel: document.getElementById('race-setup-stat-accel'),
    handling: document.getElementById('race-setup-stat-handling'),
    grip: document.getElementById('race-setup-stat-grip'),
    boost: document.getElementById('race-setup-stat-boost'),
  };

  worldCards = [];
  for (let i = 0; i < WORLD_IDS.length; i += 1) {
    worldCards.push(worldCard(WORLD_IDS[i]));
  }
  if (worldGrid) {
    worldGrid.textContent = '';
    for (let i = 0; i < worldCards.length; i += 1) {
      worldGrid.appendChild(worldCards[i]);
    }
  }

  difficultyButtons = [];
  for (let i = 0; i < DIFFICULTY_IDS.length; i += 1) {
    difficultyButtons.push(difficultyButton(DIFFICULTY_IDS[i]));
  }
  if (difficultyGrid) {
    difficultyGrid.textContent = '';
    for (let i = 0; i < difficultyButtons.length; i += 1) {
      difficultyGrid.appendChild(difficultyButtons[i]);
    }
  }

  lapButtons = [];
  for (let i = 0; i < LAP_IDS.length; i += 1) {
    lapButtons.push(lapButton(LAP_IDS[i]));
  }
  if (lapGrid) {
    lapGrid.textContent = '';
    for (let i = 0; i < lapButtons.length; i += 1) {
      lapGrid.appendChild(lapButtons[i]);
    }
  }

  timeButtons = [];
  for (let i = 0; i < TIME_OF_DAY_IDS.length; i += 1) {
    timeButtons.push(timeOfDayButton(TIME_OF_DAY_IDS[i]));
  }
  if (timeOfDayGrid) {
    timeOfDayGrid.textContent = '';
    for (let i = 0; i < timeButtons.length; i += 1) {
      timeOfDayGrid.appendChild(timeButtons[i]);
    }
  }

  updateWorldUI();
  updateDifficultyUI();
  updateLapUI();
  updateTimeOfDayUI();
  updateContinueState();
  updateVehiclePreview();

  for (let i = 0; i < worldCards.length; i += 1) {
    const card = worldCards[i];
    card.addEventListener('click', () => {
      const next = card.dataset.world;
      if (next !== selectedWorld) {
        selectedWorld = next;
        updateWorldUI();
        if (typeof onUiSound === 'function') onUiSound('click');
      }
    });
  }

  for (let i = 0; i < difficultyButtons.length; i += 1) {
    const btn = difficultyButtons[i];
    btn.addEventListener('click', () => {
      const next = normalizeDifficulty(btn.dataset.difficulty);
      if (next !== selectedDifficulty) {
        selectedDifficulty = next;
        updateDifficultyUI();
        if (typeof onUiSound === 'function') onUiSound('click');
      }
    });
  }

  for (let i = 0; i < lapButtons.length; i += 1) {
    const btn = lapButtons[i];
    btn.addEventListener('click', () => {
      const next = normalizeLapCount(Number(btn.dataset.laps));
      if (next !== selectedLaps) {
        selectedLaps = next;
        updateLapUI();
        if (typeof onUiSound === 'function') onUiSound('click');
      }
    });
  }

  for (let i = 0; i < timeButtons.length; i += 1) {
    const btn = timeButtons[i];
    btn.addEventListener('click', () => {
      const next = normalizeTimeOfDaySelection(btn.dataset.time);
      if (next !== selectedTimeOfDay) {
        selectedTimeOfDay = next;
        updateTimeOfDayUI();
        if (typeof onUiSound === 'function') onUiSound('click');
      }
    });
  }

  if (continueBtn) {
    continueBtn.addEventListener('click', () => {
      if (typeof onUiSound === 'function') onUiSound('confirm');
      if (typeof onContinue === 'function') {
        onContinue(getConfig());
      }
    });
  }
}

export function show() {
  if (!root) return;
  root.hidden = false;
  updateVehiclePreview();
  updateContinueState();
}

export function hide() {
  if (!root) return;
  root.hidden = true;
}

export function getWorld() {
  return selectedWorld;
}

export function getDifficulty() {
  return selectedDifficulty;
}

export function getLaps() {
  return selectedLaps;
}

export function getTimeOfDay() {
  return selectedTimeOfDay;
}

export function setBackHandler(handler) {
  if (backBtn) {
    backBtn.addEventListener('click', handler);
  }
}
