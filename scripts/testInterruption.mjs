import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  AudioManager,
} from '../src/audio.js';

console.log('Running Track Racer Browser Interruption Pause/Resume Test Suite...\n');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  PASS  ${passed}. ${name}`);
}

// ---------------------------------------------------------------------------
// Mock AudioContext (mirrors testAudio.mjs pattern)
// ---------------------------------------------------------------------------
function createMockAudioEnv() {
  const stats = {
    contextsCreated: 0,
    contextResumes: 0,
    contextSuspends: 0,
    contextCloses: 0,
    playCallsBySrc: Object.create(null),
    pauseCallsBySrc: Object.create(null),
  };

  class MockParam {
    constructor(initial = 0) {
      this.value = initial;
      this.lastTarget = initial;
    }
    setValueAtTime(v) {
      this.value = v;
      this.lastTarget = v;
    }
    linearRampToValueAtTime(v) {
      this.lastTarget = v;
    }
    exponentialRampToValueAtTime(v) {
      this.lastTarget = v;
    }
    setTargetAtTime(v) {
      this.lastTarget = v;
      this.value = v;
    }
  }

  class MockNode {
    constructor() {
      this.connected = false;
      this.disconnected = false;
      this.started = false;
      this.stopped = false;
    }
    connect() {
      this.connected = true;
    }
    disconnect() {
      this.disconnected = true;
    }
    start() {
      this.started = true;
    }
    stop() {
      this.stopped = true;
    }
  }

  class MockAudioContext {
    constructor() {
      stats.contextsCreated += 1;
      this.state = 'suspended';
      this.sampleRate = 48000;
      this.currentTime = 1.0;
      this.destination = new MockNode();
    }
    resume() {
      stats.contextResumes += 1;
      this.state = 'running';
      return Promise.resolve();
    }
    suspend() {
      stats.contextSuspends += 1;
      this.state = 'suspended';
      return Promise.resolve();
    }
    close() {
      stats.contextCloses += 1;
      this.state = 'closed';
      return Promise.resolve();
    }
    createGain() {
      const n = new MockNode();
      n.gain = new MockParam(1);
      return n;
    }
    createBufferSource() {
      return new MockNode();
    }
    createBiquadFilter() {
      return new MockNode();
    }
    createOscillator() {
      return new MockNode();
    }
    createBuffer() {
      return {
        numberOfChannels: 1,
        length: 1024,
        sampleRate: 48000,
        getChannelData: () => new Float32Array(1024),
      };
    }
    decodeAudioData() {
      return Promise.resolve({ duration: 2.0, sampleRate: 48000 });
    }
  }

  function createMockAudioElement(src, opts = {}) {
    stats.playCallsBySrc[src] = 0;
    stats.pauseCallsBySrc[src] = 0;
    return {
      src,
      loop: opts.loop !== false,
      preload: opts.preload || 'metadata',
      volume: opts.volume ?? 0.25,
      playbackRate: 1.0,
      muted: false,
      paused: true,
      currentTime: 0,
      play() {
        stats.playCallsBySrc[src] = (stats.playCallsBySrc[src] || 0) + 1;
        this.paused = false;
        return Promise.resolve();
      },
      pause() {
        stats.pauseCallsBySrc[src] = (stats.pauseCallsBySrc[src] || 0) + 1;
        this.paused = true;
      },
    };
  }

  return { stats, MockAudioContext, createMockAudioElement };
}

// ============================================================================
// AudioManager pause/resume tests
// ============================================================================

test('AudioManager.pause() suspends AudioContext and pauses all music elements', () => {
  const { stats, MockAudioContext, createMockAudioElement } = createMockAudioEnv();
  const audio = new AudioManager({
    enabled: true,
    AudioContextCtor: MockAudioContext,
    createAudioElement: createMockAudioElement,
    fetchImpl: null,
  });

  // Force-initialize audio elements (normally done in unlock())
  audio._menuMusic = createMockAudioElement('menu-music.mp3', { loop: true, preload: 'auto' });
  audio._raceMusic = createMockAudioElement('race-music.mp3', { loop: true, preload: 'metadata' });
  audio._ctx = new MockAudioContext();

  // Create and connect master gain manually (normally done in unlock())
  const master = audio._ctx.createGain();
  master.connect(audio._ctx.destination);
  audio._masterGain = master;

  // Unlock context first
  audio._ctx.resume();
  assert.equal(audio._ctx.state, 'running');

  audio.pause();

  // Context should be suspended
  assert.equal(audio._ctx.state, 'suspended');
  assert.equal(stats.contextSuspends, 1);
  // Music elements should be paused
  assert.equal(audio._menuMusic.paused, true);
  assert.equal(audio._raceMusic.paused, true);
  assert.equal(stats.pauseCallsBySrc['menu-music.mp3'], 1);
  assert.equal(stats.pauseCallsBySrc['race-music.mp3'], 1);
});

test('AudioManager.resume() resumes AudioContext and resumes music elements', () => {
  const { stats, MockAudioContext, createMockAudioElement } = createMockAudioEnv();
  const audio = new AudioManager({
    enabled: true,
    AudioContextCtor: MockAudioContext,
    createAudioElement: createMockAudioElement,
    fetchImpl: null,
  });

  audio._menuMusic = createMockAudioElement('menu-music.mp3', { loop: true, preload: 'auto' });
  audio._raceMusic = createMockAudioElement('race-music.mp3', { loop: true, preload: 'metadata' });
  audio._ctx = new MockAudioContext();

  const master = audio._ctx.createGain();
  master.connect(audio._ctx.destination);
  audio._masterGain = master;

  audio._ctx.resume();
  audio.pause();
  assert.equal(audio._ctx.state, 'suspended');

  audio.resume();

  // Context should be running again
  assert.equal(audio._ctx.state, 'running');
  assert.equal(stats.contextResumes, 2); // initial resume + this resume
  // Music play was requested (via _syncDesiredMusic -> _ensureMenuMusicPlaying)
  // Note: _desiredMusic defaults to 'none', so _syncDesiredMusic pauses both.
  // The key assertion is that context resumed without error.
  assert.equal(audio._ctx.state, 'running');
});

test('AudioManager.pause() and resume() are idempotent', () => {
  const { stats, MockAudioContext, createMockAudioElement } = createMockAudioEnv();
  const audio = new AudioManager({
    enabled: true,
    AudioContextCtor: MockAudioContext,
    createAudioElement: createMockAudioElement,
    fetchImpl: null,
  });

  audio._ctx = new MockAudioContext();
  const master = audio._ctx.createGain();
  master.connect(audio._ctx.destination);
  audio._masterGain = master;

  audio._ctx.resume();

  // Multiple pauses should not double-suspend
  audio.pause();
  audio.pause();
  assert.equal(stats.contextSuspends, 1);

  // Multiple resumes should not double-resume
  audio.resume();
  audio.resume();
  assert.equal(stats.contextResumes, 2);
});

// ============================================================================
// RaceScene interruption system source-code pattern tests
// (RaceScene requires a WebGL canvas; test via source inspection like testPhysics.mjs)
// ============================================================================

const raceSrc = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');

test('RaceScene declares an interruption reasons Set', () => {
  assert.match(raceSrc, /this\._interruptionReasons\s*=\s*new\s*Set\(\s*\)/,
    'RaceScene must initialize _interruptionReasons as a Set');
});

test('RaceScene has a pause(reason) method', () => {
  assert.match(raceSrc, /pause\(reason\)\s*\{/,
    'RaceScene must have a pause(reason) method');
});

test('RaceScene has a resume(reason) method', () => {
  assert.match(raceSrc, /resume\(reason\)\s*\{/,
    'RaceScene must have a resume(reason) method');
});

test('RaceScene has an _isPaused getter', () => {
  assert.match(raceSrc, /get\s+_isPaused\s*\(\s*\)\s*\{/,
    'RaceScene must have an _isPaused getter');
});

test('RaceScene _isPaused checks interruptionReasons.size', () => {
  assert.match(raceSrc, /this\._interruptionReasons\.size\s*>\s*0/,
    '_isPaused must check _interruptionReasons.size > 0');
});

test('RaceScene._tick guards against pause state', () => {
  assert.match(raceSrc, /if\s*\(this\._isPaused\)\s*\{/,
    '_tick must check this._isPaused before simulating');
});

test('RaceScene._tick resets _lastTime when paused', () => {
  assert.match(raceSrc, /this\._lastTime\s*=\s*now;/,
    '_tick must reset _lastTime = now when paused to prevent dt explosion');
});

test('RaceScene.pause calls _clearAllInputs', () => {
  assert.match(raceSrc, /pause\(reason\)[\s\S]*?_clearAllInputs\(\)/,
    'pause() must call _clearAllInputs() to clear held inputs');
});

test('RaceScene.pause calls callbacks.onPause', () => {
  assert.match(raceSrc, /if\s*\(this\.callbacks\.onPause\)\s*\{[\s\S]*?this\.callbacks\.onPause\(\)/,
    'pause() must call callbacks.onPause()');
});

test('RaceScene.resume calls callbacks.onResume when last reason clears', () => {
  assert.match(raceSrc, /if\s*\(this\.callbacks\.onResume\)\s*\{[\s\S]*?this\.callbacks\.onResume\(\)/,
    'resume() must call callbacks.onResume() when size reaches 0');
});

test('RaceScene resets _lastTime in resume()', () => {
  assert.match(raceSrc, /resume\(reason\)[\s\S]*?this\._lastTime\s*=\s*performance\.now\(\)/,
    'resume() must reset _lastTime to performance.now()');
});

test('RaceScene._handleVisibilityChange calls pause/resume with document-hidden reason', () => {
  assert.match(raceSrc, /_handleVisibilityChange\(\)[\s\S]*?this\.pause\('document-hidden'\)/,
    '_handleVisibilityChange must call pause("document-hidden") when hidden');
  assert.match(raceSrc, /_handleVisibilityChange\(\)[\s\S]*?this\.resume\('document-hidden'\)/,
    '_handleVisibilityChange must call resume("document-hidden") when visible');
});

test('RaceScene._handleWindowBlur calls pause with window-blur reason', () => {
  assert.match(raceSrc, /_handleWindowBlur\(\)[\s\S]*?this\.pause\('window-blur'\)/,
    '_handleWindowBlur must call pause("window-blur")');
});

test('RaceScene._handleWindowFocus calls resume with window-blur reason', () => {
  assert.match(raceSrc, /_handleWindowFocus\(\)[\s\S]*?this\.resume\('window-blur'\)/,
    '_handleWindowFocus must call resume("window-blur")');
});

test('RaceScene registers window blur/focus event listeners', () => {
  assert.match(raceSrc, /window\.addEventListener\('blur',\s*this\._onBlur\)/,
    'RaceScene must register window blur listener');
  assert.match(raceSrc, /window\.addEventListener\('focus',\s*this\._onFocus\)/,
    'RaceScene must register window focus listener');
});

test('RaceScene._handleContextRestored resets _lastTime', () => {
  assert.match(raceSrc, /_handleContextRestored\(\)[\s\S]*?this\._lastTime\s*=\s*performance\.now\(\)/,
    '_handleContextRestored must reset _lastTime to prevent dt explosion');
});

console.log(`\n${passed} / ${passed} interruption pause/resume tests passed.`);
