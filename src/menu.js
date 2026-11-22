const SOUND_STORAGE_KEY = 'trackracer:sound';

function readSoundPreference() {
  try {
    const saved = window.localStorage.getItem(SOUND_STORAGE_KEY);
    if (saved === 'off' || saved === 'false') return false;
    if (saved === 'on' || saved === 'true') return true;
  } catch {
    // Ignore storage errors (private mode / restricted WebView)
  }
  return true;
}

function writeSoundPreference(enabled) {
  try {
    window.localStorage.setItem(SOUND_STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // Ignore storage errors
  }
}

export class MenuScreen {
  /**
   * @param {{ onPlay: () => void }} options
   */
  constructor(options) {
    this.onPlay = options.onPlay;

    this.root = document.getElementById('menu-screen');
    this.btnPlay = document.getElementById('btn-menu-play');
    this.btnSettings = document.getElementById('btn-menu-settings');
    this.btnHelp = document.getElementById('btn-menu-help');

    this.settingsModal = document.getElementById('modal-settings');
    this.helpModal = document.getElementById('modal-help');
    this.btnSoundToggle = document.getElementById('btn-sound-toggle');
    this.soundStateLabel = document.getElementById('sound-state-label');
    this.soundIconOn = document.getElementById('icon-sound-on');
    this.soundIconOff = document.getElementById('icon-sound-off');

    this.soundEnabled = readSoundPreference();
    this._syncSoundUI();

    this.btnPlay.addEventListener('click', () => {
      this.closeModals();
      if (this.onPlay) this.onPlay();
    });

    this.btnSettings.addEventListener('click', () => {
      this._openModal(this.settingsModal);
    });

    this.btnHelp.addEventListener('click', () => {
      this._openModal(this.helpModal);
    });

    this.btnSoundToggle.addEventListener('click', () => {
      this.soundEnabled = !this.soundEnabled;
      writeSoundPreference(this.soundEnabled);
      this._syncSoundUI();
    });

    // Close buttons and backdrop clicks for both modals
    const closeButtons = this.root.querySelectorAll('[data-close-modal]');
    closeButtons.forEach((btn) => {
      btn.addEventListener('click', () => this.closeModals());
    });

    [this.settingsModal, this.helpModal].forEach((modal) => {
      modal.addEventListener('click', (event) => {
        if (event.target === modal) this.closeModals();
      });
    });

    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !this.root.hidden) {
        this.closeModals();
      }
    });
  }

  show() {
    this.root.hidden = false;
  }

  hide() {
    this.closeModals();
    this.root.hidden = true;
  }

  isSoundEnabled() {
    return this.soundEnabled;
  }

  closeModals() {
    this.settingsModal.hidden = true;
    this.helpModal.hidden = true;
  }

  _openModal(modal) {
    this.closeModals();
    modal.hidden = false;
  }

  _syncSoundUI() {
    this.btnSoundToggle.setAttribute('aria-pressed', String(this.soundEnabled));
    this.btnSoundToggle.classList.toggle('is-off', !this.soundEnabled);
    this.soundStateLabel.textContent = this.soundEnabled ? 'Sound: ON' : 'Sound: OFF';
    this.soundIconOn.hidden = !this.soundEnabled;
    this.soundIconOff.hidden = this.soundEnabled;
  }
}
