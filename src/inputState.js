/**
 * Phase 4.6.3: Pure, zero-allocation keyboard input state controller for DrawRace.
 *
 * Tracks every physical driving key independently (WASD, Arrow keys, Spacebar drift)
 * so same-action keys can be held and released interchangeably without cancelling
 * one another. Pure JS (zero DOM/Three.js imports) for direct headless unit testing.
 */

const CODE_TO_SLOT = Object.freeze({
  KeyA: 'a',
  ArrowLeft: 'left',
  KeyD: 'd',
  ArrowRight: 'right',
  KeyW: 'w',
  ArrowUp: 'up',
  KeyS: 's',
  ArrowDown: 'down',
  Space: 'drift',
});

const PREVENT_DEFAULT_CODES = Object.freeze({
  ArrowLeft: true,
  ArrowRight: true,
  ArrowUp: true,
  ArrowDown: true,
  Space: true,
});

export function createKeyboardState() {
  return {
    a: false,
    d: false,
    w: false,
    s: false,
    left: false,
    right: false,
    up: false,
    down: false,
    drift: false,
  };
}

export function clearKeyboardState(keys) {
  keys.a = false;
  keys.d = false;
  keys.w = false;
  keys.s = false;
  keys.left = false;
  keys.right = false;
  keys.up = false;
  keys.down = false;
  keys.drift = false;
}

export function isEditableEventTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    Boolean(target.isContentEditable)
  );
}

/**
 * Apply a keydown event to the independent key state.
 * Returns { handled, preventDefault, toggleCamera }.
 */
export function applyKeyDown(keys, event, phase = 'RACE') {
  if (!event || isEditableEventTarget(event.target)) {
    return { handled: false, preventDefault: false, toggleCamera: false };
  }
  // Ignore OS/browser shortcuts (Ctrl+W, Alt+Tab, Meta+D, etc.) so driving keys never stick
  if (event.ctrlKey || event.altKey || event.metaKey) {
    return { handled: false, preventDefault: false, toggleCamera: false };
  }

  const code = event.code;
  const isDrivingPhase = phase === 'RACE' || phase === 'COUNTDOWN';
  const preventDefault = Boolean(PREVENT_DEFAULT_CODES[code]);

  const slot = CODE_TO_SLOT[code];
  if (slot) {
    if (isDrivingPhase) {
      keys[slot] = true;
    }
    return { handled: true, preventDefault, toggleCamera: false };
  }

  if (code === 'KeyC' && !event.repeat && isDrivingPhase) {
    return { handled: true, preventDefault: false, toggleCamera: true };
  }

  return { handled: false, preventDefault: false, toggleCamera: false };
}

/**
 * Apply a keyup event to the independent key state.
 * Always clears the released physical key regardless of phase so keys never stick.
 * Returns { handled, preventDefault }.
 */
export function applyKeyUp(keys, event) {
  if (!event) return { handled: false, preventDefault: false };
  const code = event.code;
  const slot = CODE_TO_SLOT[code];
  if (!slot) return { handled: false, preventDefault: false };
  keys[slot] = false;
  // Prevent Space keyup from activating any focused HUD button
  return { handled: true, preventDefault: code === 'Space' };
}

/**
 * Combine independent keyboard slots + multi-touch pointers into pre-allocated `out`
 * (zero per-frame allocations). Opposing Left+Right deterministically cancels to 0.
 */
export function resolveDriveInput(keys, touch, out) {
  const left = Boolean(keys.a || keys.left || (touch && touch.left !== null));
  const right = Boolean(keys.d || keys.right || (touch && touch.right !== null));
  const accel = Boolean(keys.w || keys.up || (touch && touch.accel !== null));
  const brake = Boolean(keys.s || keys.down || (touch && touch.brake !== null));
  const drift = Boolean(keys.drift);

  out.left = left;
  out.right = right;
  out.accel = accel;
  out.brake = brake;
  out.drift = drift;
  out.steer = (right ? 1 : 0) - (left ? 1 : 0);
  return out;
}
