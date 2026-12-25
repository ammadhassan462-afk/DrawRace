import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  AudioManager,
  MAX_AI_ENGINE_VOICES,
  computeAiDistanceAttenuation,
  computeEngineLayerWeights,
} from '../src/audio.js';

function createMockAudioEnv() {
  const stats = {
    contextsCreated: 0,
    audioElementsCreated: 0,
    createdSources: [],
    oscillatorsCreated: 0,
    bufferSourcesCreated: 0,
    bufferSourcesStopped: 0,
    gainsCreated: 0,
    filtersCreated: 0,
    contextCloses: 0,
    contextResumes: 0,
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
    constructor(isBufferSource = false) {
      this.isBufferSource = isBufferSource;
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
      if (!this.stopped) {
        this.stopped = true;
        if (this.isBufferSource) stats.bufferSourcesStopped += 1;
      }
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
      this.state = 'suspended';
      return Promise.resolve();
    }
    close() {
      stats.contextCloses += 1;
      this.state = 'closed';
      return Promise.resolve();
    }
    createGain() {
      stats.gainsCreated += 1;
      const n = new MockNode();
      n.gain = new MockParam(1);
      return n;
    }
    createOscillator() {
      stats.oscillatorsCreated += 1;
      const n = new MockNode();
      n.type = 'sine';
      n.frequency = new MockParam(440);
      return n;
    }
    createBiquadFilter() {
      stats.filtersCreated += 1;
      const n = new MockNode();
      n.type = 'lowpass';
      n.frequency = new MockParam(1000);
      n.Q = new MockParam(1);
      return n;
    }
    createBuffer(channels, length, sampleRate) {
      const data = new Float32Array(length);
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        getChannelData: () => data,
      };
    }
    createBufferSource() {
      stats.bufferSourcesCreated += 1;
      const n = new MockNode(true);
      n.buffer = null;
      n.loop = false;
      n.playbackRate = new MockParam(1);
      return n;
    }
    decodeAudioData() {
      return Promise.resolve({ duration: 2.0, sampleRate: 48000 });
    }
  }

  function createMockAudioElement(src, opts = {}) {
    stats.audioElementsCreated += 1;
    stats.createdSources.push(src);
    stats.playCallsBySrc[src] = 0;
    stats.pauseCallsBySrc[src] = 0;
    return {
      src,
      loop: opts.loop !== false,
      preload: opts.preload || 'metadata',
      volume: opts.volume ?? 0.25,
      playbackRate: 1.0,
      preservesPitch: !opts.disablePreservePitch,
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

function seedMockEngineBuffers(audio) {
  const fakeBuf = { duration: 2.0, sampleRate: 48000 };
  audio._buffers.engineIdle = fakeBuf;
  audio._buffers.engineLow = fakeBuf;
  audio._buffers.engineMid = fakeBuf;
  audio._buffers.engineHigh = fakeBuf;
}

console.log('Running Track Racer Stage 4.1.3B Audio System Test Suite...\n');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  PASS  ${passed}. ${name}`);
}

test('Equal-power 4-layer RPM crossfade maintains constant energy & natural bounded playback rates', () => {
  const out = { idle: 0, low: 0, mid: 0, high: 0, idleRate: 1, lowRate: 1, midRate: 1, highRate: 1 };
  for (let i = 0; i <= 108; i += 2) {
    const rpm = i / 100;
    computeEngineLayerWeights(rpm, out);
    const power = out.idle * out.idle + out.low * out.low + out.mid * out.mid + out.high * out.high;
    assert.ok(Math.abs(power - 1.0) < 1e-6, `equal-power sum must be 1.0 at rpm=${rpm}, got ${power}`);
    assert.ok(out.idleRate >= 0.80 && out.idleRate <= 1.25);
    assert.ok(out.lowRate >= 0.80 && out.lowRate <= 1.25);
    assert.ok(out.midRate >= 0.80 && out.midRate <= 1.25);
    assert.ok(out.highRate >= 0.80 && out.highRate <= 1.25);
  }
  computeEngineLayerWeights(0.05, out);
  assert.equal(out.idle, 1);
  computeEngineLayerWeights(0.33, out);
  assert.equal(out.low, 1);
  computeEngineLayerWeights(0.60, out);
  assert.equal(out.mid, 1);
  computeEngineLayerWeights(0.90, out);
  assert.equal(out.high, 1);
});

test('Audio unlock respects autoplay, creates 4 streaming elements (no legacy engine <audio>) & pre-allocates Web Audio engine bus', () => {
  const { stats, MockAudioContext, createMockAudioElement } = createMockAudioEnv();
  const audio = new AudioManager({
    enabled: true,
    AudioContextCtor: MockAudioContext,
    createAudioElement: createMockAudioElement,
    fetchImpl: null,
  });

  assert.equal(audio.isUnlocked(), false);
  assert.equal(stats.contextsCreated, 0);
  assert.equal(stats.audioElementsCreated, 0);

  assert.equal(audio.unlock(), true);
  assert.equal(audio.unlock(), true);
  assert.equal(stats.contextsCreated, 1);
  assert.equal(stats.audioElementsCreated, 4);
  assert.deepEqual(stats.createdSources, [
    './assets/audio/menu-music-loop.mp3',
    './assets/audio/race-music.mp3',
    './assets/audio/tire-skid.mp3',
    './assets/audio/countdown-sequence.mp3',
  ]);
  assert.equal(audio._engineAudio, undefined, 'legacy HTMLAudioElement engine must be removed');
  assert.equal(audio._engineRaceAudio, undefined, 'legacy second engine element must be removed');
  assert.equal(stats.oscillatorsCreated, 0);
  assert.equal(stats.bufferSourcesCreated, 0, 'engine buffer sources only start when RACE begins');
  audio.dispose();

  // Headless / unavailable Audio APIs fail gracefully without throwing
  const safeAudio = new AudioManager({
    AudioContextCtor: null,
    createAudioElement: () => null,
    fetchImpl: null,
  });
  assert.equal(safeAudio.unlock(), false);
  safeAudio.setAppState('MENU');
  safeAudio.setAppState('COUNTDOWN');
  safeAudio.setAppState('RACE');
  safeAudio.updateDrive(0.016, 0.8, true, false, false, true, 0.7);
  safeAudio.playUi('click');
  safeAudio.playCountdown(3);
  safeAudio.playBoost();
  safeAudio.playCollision('heavy', 0.9);
  safeAudio.playJump();
  safeAudio.playLanding(0.8);
  safeAudio.playLap(2, 3);
  safeAudio.playFinish(1);
  safeAudio.dispose();
});

test('4-layer Web Audio engine stays silent on COUNTDOWN, blends Idle->Low->Mid->High with 0 per-frame allocations & cleans up', () => {
  const { stats, MockAudioContext, createMockAudioElement } = createMockAudioEnv();
  const audio = new AudioManager({
    AudioContextCtor: MockAudioContext,
    createAudioElement: createMockAudioElement,
    fetchImpl: null,
  });
  audio.unlock();
  seedMockEngineBuffers(audio);

  // MENU / DRAW / COUNTDOWN: engine layers must NOT run
  audio.setAppState('MENU');
  assert.equal(audio._engineLayersRunning, false);
  audio.setAppState('DRAW');
  assert.equal(audio._engineLayersRunning, false);
  audio.setAppState('COUNTDOWN');
  assert.equal(audio._engineLayersRunning, false);
  assert.equal(stats.bufferSourcesCreated, 0);

  // RACE launch: starts exactly 4 player layers + 2 pooled AI voices = 6 looping AudioBufferSourceNodes
  audio.setAppState('RACE');
  assert.equal(audio._engineLayersRunning, true);
  assert.equal(audio._aiVoicesRunning, true);
  assert.equal(stats.bufferSourcesCreated, 4 + MAX_AI_ENGINE_VOICES);
  audio.setAppState('RACE');
  assert.equal(stats.bufferSourcesCreated, 4 + MAX_AI_ENGINE_VOICES, 'must never duplicate engine layers');

  const oscBefore = stats.oscillatorsCreated;
  const bufBefore = stats.bufferSourcesCreated;
  const gainBefore = stats.gainsCreated;
  const filterBefore = stats.filtersCreated;

  // Accelerate smoothly from 0 -> 0.96: verify upshifts, layer crossfades & zero per-frame node allocations
  let maxGearReached = 0;
  let sawHighLayer = false;
  for (let i = 0; i < 120; i += 1) {
    const speedRatio = (i / 119) * 0.96;
    audio.updateDrive(1 / 60, speedRatio, true, false, false, false, 0);
    if (audio._engineGear > maxGearReached) maxGearReached = audio._engineGear;
    if (audio._engineGains.high.gain.lastTarget > 0.5) sawHighLayer = true;
  }
  assert.ok(maxGearReached >= 3, 'simulated gears should upshift during acceleration');
  assert.equal(sawHighLayer, true, 'high-RPM layer should become active at high speed');
  assert.equal(audio._skidAudio.paused, true, 'ordinary driving must not trigger tire skid');

  // Settle in top gear then boost: filter opens and RPM lifts
  for (let i = 0; i < 30; i += 1) {
    audio.updateDrive(1 / 60, 0.95, true, false, false, false, 0);
  }
  const cutoffBeforeBoost = audio._engineFilter.frequency.lastTarget;
  const rpmBeforeBoost = audio._engineRpm;
  for (let i = 0; i < 25; i += 1) {
    audio.updateDrive(1 / 60, 1.12, true, true, false, false, 0);
  }
  assert.ok(audio._engineRpm > rpmBeforeBoost, 'boost raises engine RPM naturally');
  assert.ok(audio._engineFilter.frequency.lastTarget > cutoffBeforeBoost, 'boost opens load filter');

  // Coasting / deceleration: downshifts cleanly & remains naturally audible
  for (let i = 0; i < 80; i += 1) {
    const speedRatio = Math.max(0.15, 0.95 - (i / 80) * 0.8);
    audio.updateDrive(1 / 60, speedRatio, false, false, false, false, 0);
  }
  assert.ok(audio._engineGear < maxGearReached, 'deceleration downshifts cleanly');
  assert.ok(audio._engineBusGain.gain.lastTarget > 0.20, 'coasting engine remains audible');

  // Genuine drift: tire-skid fades in smoothly, then fades out cleanly
  for (let i = 0; i < 20; i += 1) {
    audio.updateDrive(1 / 60, 0.85, true, false, false, true, 0.8);
  }
  assert.equal(audio._skidAudio.paused, false);
  for (let i = 0; i < 40; i += 1) {
    audio.updateDrive(1 / 60, 0.85, true, false, false, false, 0);
  }
  assert.equal(audio._skidAudio.paused, true);

  // Strict zero Web Audio node allocations inside updateDrive loop (when gearShift sample not seeded)
  assert.equal(stats.oscillatorsCreated, oscBefore);
  assert.equal(stats.bufferSourcesCreated, bufBefore);
  assert.equal(stats.gainsCreated, gainBefore);
  assert.equal(stats.filtersCreated, filterBefore);

  // FINISH stops and releases all 4 player + 2 AI buffer sources cleanly (zero leaks)
  audio.setAppState('FINISH');
  assert.equal(audio._engineLayersRunning, false);
  assert.equal(audio._aiVoicesRunning, false);
  assert.equal(audio._engineSources, null);
  assert.equal(stats.bufferSourcesStopped, 4 + MAX_AI_ENGINE_VOICES);

  // Race Again resets simulated gear/RPM state & starts cleanly without leaking
  audio.resetRaceState();
  assert.equal(audio._engineGear, 0);
  assert.equal(audio._engineRpm, 0);
  audio.setAppState('COUNTDOWN');
  assert.equal(audio._engineLayersRunning, false);
  audio.setAppState('RACE');
  assert.equal(audio._engineLayersRunning, true);
  assert.equal(stats.bufferSourcesCreated, (4 + MAX_AI_ENGINE_VOICES) * 2);

  // Menu return stops all active player + AI engine sources cleanly
  audio.setAppState('MENU');
  assert.equal(audio._engineLayersRunning, false);
  assert.equal(audio._aiVoicesRunning, false);
  assert.equal(stats.bufferSourcesStopped, (4 + MAX_AI_ENGINE_VOICES) * 2);
  audio.dispose();
});

test('Separate Menu and Race music never overlap, avoid unnecessary restarts, and restore properly', () => {
  const { stats, MockAudioContext, createMockAudioElement } = createMockAudioEnv();
  const audio = new AudioManager({
    AudioContextCtor: MockAudioContext,
    createAudioElement: createMockAudioElement,
    fetchImpl: null,
  });

  audio.setAppState('MENU');
  assert.equal(stats.audioElementsCreated, 0);

  audio.unlock();
  assert.equal(audio._menuMusic.paused, false);
  assert.equal(audio._raceMusic.paused, true);
  assert.equal(stats.playCallsBySrc['./assets/audio/menu-music-loop.mp3'], 1);

  audio.setAppState('DRAW');
  assert.equal(audio._menuMusic.paused, false);
  assert.equal(stats.playCallsBySrc['./assets/audio/menu-music-loop.mp3'], 1);
  audio.setAppState('MENU');
  assert.equal(stats.playCallsBySrc['./assets/audio/menu-music-loop.mp3'], 1);

  audio.setAppState('COUNTDOWN');
  assert.equal(audio._menuMusic.paused, true);
  assert.equal(audio._raceMusic.paused, false);
  assert.equal(stats.playCallsBySrc['./assets/audio/race-music.mp3'], 1);

  audio.setAppState('RACE');
  assert.equal(audio._menuMusic.paused, true);
  assert.equal(audio._raceMusic.paused, false);
  assert.equal(stats.playCallsBySrc['./assets/audio/race-music.mp3'], 1);

  audio.setAppState('FINISH');
  assert.equal(audio._raceMusic.paused, true);
  assert.equal(audio._menuMusic.paused, true);

  audio.setAppState('MENU');
  assert.equal(audio._raceMusic.paused, true);
  assert.equal(audio._menuMusic.paused, false);
  assert.equal(stats.audioElementsCreated, 4);

  audio.dispose();
});

test('Countdown cues trigger strictly once per step and reset cleanly on restart', () => {
  const { MockAudioContext, createMockAudioElement } = createMockAudioEnv();
  const audio = new AudioManager({
    AudioContextCtor: MockAudioContext,
    createAudioElement: createMockAudioElement,
    fetchImpl: null,
  });
  audio.unlock();

  assert.equal(audio.playCountdown(3), true);
  assert.equal(audio.playCountdown(3), false);
  assert.equal(audio.playCountdown(2), true);
  assert.equal(audio.playCountdown(1), true);
  assert.equal(audio.playCountdown('GO'), true);
  assert.equal(audio.playCountdown('GO'), false);
  assert.equal(audio.playCountdown(null), false);

  audio.resetRaceState();
  assert.equal(audio.playCountdown(3), true);
  audio.dispose();
});

test('Boost, jump, landing, collision & UI interaction sounds enforce cooldowns and honor mute', () => {
  let fakeNow = 10.0;
  const { stats, MockAudioContext, createMockAudioElement } = createMockAudioEnv();
  const audio = new AudioManager({
    AudioContextCtor: MockAudioContext,
    createAudioElement: createMockAudioElement,
    fetchImpl: null,
    nowFn: () => fakeNow,
  });
  audio.unlock();
  seedMockEngineBuffers(audio);
  audio.setAppState('RACE');

  assert.equal(audio.playBoost(), true);
  assert.equal(audio.playBoost(), false);
  fakeNow += 0.40;
  assert.equal(audio.playBoost(), true);

  assert.equal(audio.playCollision('none', 0), false);
  assert.equal(audio.playCollision('light', 0.25), true);
  fakeNow += 0.05;
  assert.equal(audio.playCollision('heavy', 0.95), false);
  fakeNow += 0.20;
  assert.equal(audio.playCollision('heavy', 0.95), true);

  assert.equal(audio.playJump(), true);
  assert.equal(audio.playJump(), false);
  fakeNow += 0.35;
  assert.equal(audio.playJump(), true);

  assert.equal(audio.playLanding(0.75), true);
  assert.equal(audio.playLanding(0.75), false);
  fakeNow += 0.25;
  assert.equal(audio.playLanding(0.9), true);

  const elemsBefore = stats.audioElementsCreated;
  assert.equal(audio.playUi('confirm'), true);
  assert.equal(audio.playUi('click'), false);
  fakeNow += 0.08;
  assert.equal(audio.playUi('back'), true);
  assert.equal(stats.audioElementsCreated, elemsBefore);

  // Master Sound OFF mutes music, engine layers, SFX, and UI consistently
  audio.setEnabled(false);
  assert.equal(audio._raceMusic.paused, true);
  assert.equal(audio._engineLayersRunning, false);
  fakeNow += 1.0;
  assert.equal(audio.playBoost(), false);
  assert.equal(audio.playCollision('heavy', 1), false);
  assert.equal(audio.playLanding(1), false);
  assert.equal(audio.playUi('click'), false);

  // Master Sound ON restores music and engine layers cleanly
  audio.setEnabled(true);
  assert.equal(audio._raceMusic.paused, false);
  assert.equal(audio._engineLayersRunning, true);
  fakeNow += 1.0;
  assert.equal(audio.playUi('toggle'), true);

  audio.dispose();
});

test('Lap and finish cues stay distinct, never duplicate, and disposal cleans everything up', () => {
  const { stats, MockAudioContext, createMockAudioElement } = createMockAudioEnv();
  const audio = new AudioManager({
    AudioContextCtor: MockAudioContext,
    createAudioElement: createMockAudioElement,
    fetchImpl: null,
  });
  audio.unlock();
  seedMockEngineBuffers(audio);
  audio.setAppState('RACE');

  assert.equal(audio.playLap(1, 3), false);
  assert.equal(audio.playLap(2, 3), true);
  assert.equal(audio.playLap(2, 3), false);
  assert.equal(audio.playLap(3, 3), true);

  assert.equal(audio.playFinish(1), true);
  assert.equal(audio.playFinish(1), false);

  audio.resetRaceState();
  assert.equal(audio.playLap(2, 3), true);
  assert.equal(audio.playFinish(3), true);

  audio.dispose();
  audio.dispose();
  assert.equal(stats.contextCloses, 1);
  assert.equal(audio._ctx, null);
  assert.equal(audio._menuMusic, null);
  assert.equal(audio._raceMusic, null);
  assert.equal(audio._skidAudio, null);
  assert.equal(audio._countdownAudio, null);
  assert.equal(audio._engineSources, null);
  assert.equal(audio._engineGains, null);
});

test('Stage 4.1.2/4.1.3B: Separate Music & SFX volume controls stay independent & never restart engine layers', () => {
  const { stats, MockAudioContext, createMockAudioElement } = createMockAudioEnv();
  const audio = new AudioManager({
    enabled: true,
    musicVolume: 0.65,
    sfxVolume: 1.0,
    AudioContextCtor: MockAudioContext,
    createAudioElement: createMockAudioElement,
    fetchImpl: null,
  });
  audio.unlock();
  seedMockEngineBuffers(audio);
  audio.setAppState('RACE');

  const elemsBefore = stats.audioElementsCreated;
  const bufSrcBefore = stats.bufferSourcesCreated;
  const gainsBefore = stats.gainsCreated;

  // Music volume affects menu & race music without altering SFX or restarting engine
  audio.setMusicVolume(0.25);
  assert.equal(audio.getMusicVolume(), 0.25);
  assert.equal(audio.getSfxVolume(), 1.0);
  assert.ok(Math.abs(audio._menuMusic.volume - 0.30 * 0.25) < 1e-6);
  assert.ok(Math.abs(audio._raceMusic.volume - 0.22 * 0.25) < 1e-6);
  assert.equal(stats.bufferSourcesCreated, bufSrcBefore, 'Music slider must not restart engine');

  // SFX volume scales _masterGain (which routes all 4 engine layers + SFX) without restarting engine
  audio.setSfxVolume(0.4);
  assert.equal(audio.getMusicVolume(), 0.25);
  assert.equal(audio.getSfxVolume(), 0.4);
  assert.ok(Math.abs(audio._masterGain.gain.lastTarget - 1.2 * 0.4) < 1e-6);
  assert.equal(stats.bufferSourcesCreated, bufSrcBefore, 'SFX slider must not restart engine');

  // SFX 0% produces exact silence on _masterGain while Music stays active
  audio.setSfxVolume(0);
  assert.equal(audio._masterGain.gain.lastTarget, 0);
  assert.equal(audio.playBoost(), false);
  assert.equal(audio._raceMusic.muted, false);

  // Master mute mutes everything; unmute restores saved Music (0.25) & SFX (0.7)
  audio.setSfxVolume(0.7);
  audio.setEnabled(false);
  assert.equal(audio._masterGain.gain.lastTarget, 0);
  assert.equal(audio._raceMusic.paused, true);
  assert.equal(audio._engineLayersRunning, false);
  audio.setEnabled(true);
  assert.ok(Math.abs(audio._masterGain.gain.lastTarget - 1.2 * 0.7) < 1e-6);
  assert.ok(Math.abs(audio._raceMusic.volume - 0.22 * 0.25) < 1e-6);
  assert.equal(audio._engineLayersRunning, true);

  // Zero recreated elements or gain nodes from slider adjustments
  assert.equal(stats.audioElementsCreated, elemsBefore);
  assert.equal(stats.gainsCreated, gainsBefore);

  audio.dispose();
});

test('Stage 4.1.3C: Engine responds perceptibly to throttle vs coasting & cornering load at constant speed', () => {
  const { stats, MockAudioContext, createMockAudioElement } = createMockAudioEnv();
  const audio = new AudioManager({
    AudioContextCtor: MockAudioContext,
    createAudioElement: createMockAudioElement,
    fetchImpl: null,
  });
  audio.unlock();
  seedMockEngineBuffers(audio);
  audio.setAppState('RACE');

  const bufBefore = stats.bufferSourcesCreated;
  const gainsBefore = stats.gainsCreated;

  // 1. Constant speed (0.72) under full throttle vs coasting
  for (let i = 0; i < 50; i += 1) {
    audio.updateDrive(1 / 60, 0.72, true, false, false, false, 0, 0, false);
  }
  const accelRpm = audio._engineRpm;
  const accelCutoff = audio._engineFilter.frequency.lastTarget;
  const accelGain = audio._engineBusGain.gain.lastTarget;

  for (let i = 0; i < 60; i += 1) {
    audio.updateDrive(1 / 60, 0.72, false, false, false, false, 0, 0, false);
  }
  const coastRpm = audio._engineRpm;
  const coastCutoff = audio._engineFilter.frequency.lastTarget;
  const coastGain = audio._engineBusGain.gain.lastTarget;

  assert.ok(accelRpm - coastRpm > 0.10, `Throttle must lift RPM noticeably over coasting (${accelRpm.toFixed(3)} vs ${coastRpm.toFixed(3)})`);
  assert.ok(accelCutoff - coastCutoff > 3000, `Throttle filter cutoff must be clearly brighter (${accelCutoff.toFixed(0)} vs ${coastCutoff.toFixed(0)})`);
  assert.ok(accelGain > coastGain * 1.35 && coastGain > 0.20, 'Coasting must be noticeably softer than accel yet still audible');

  // 2. Cornering under load vs straight cruising at identical speed & throttle
  for (let i = 0; i < 40; i += 1) {
    audio.updateDrive(1 / 60, 0.78, true, false, false, false, 0, 0, false);
  }
  const straightQ = audio._engineFilter.Q.lastTarget;
  const straightCutoff = audio._engineFilter.frequency.lastTarget;

  for (let i = 0; i < 40; i += 1) {
    audio.updateDrive(1 / 60, 0.78, true, false, false, false, 0, 0.9, false);
  }
  const cornerQ = audio._engineFilter.Q.lastTarget;
  const cornerCutoff = audio._engineFilter.frequency.lastTarget;

  assert.ok(cornerQ > straightQ + 0.5, 'Cornering load should add richer midrange filter resonance');
  assert.ok(cornerCutoff < straightCutoff - 400, 'Cornering load should warm engine tone vs straight');

  // Zero allocations / node creations during driving telemetry updates
  assert.equal(stats.bufferSourcesCreated, bufBefore);
  assert.equal(stats.gainsCreated, gainsBefore);

  audio.dispose();
});

test('Stage 4.1.4: Pooled distance-aware AI engine audio respects voice cap, distance rolloff, boost/speed & 0 allocations', () => {
  assert.equal(MAX_AI_ENGINE_VOICES, 2);
  assert.equal(computeAiDistanceAttenuation(5), 1);
  assert.equal(computeAiDistanceAttenuation(14), 1);
  assert.ok(computeAiDistanceAttenuation(34) > 0.15 && computeAiDistanceAttenuation(34) < 0.35);
  assert.equal(computeAiDistanceAttenuation(54), 0);
  assert.equal(computeAiDistanceAttenuation(120), 0);

  const { stats, MockAudioContext, createMockAudioElement } = createMockAudioEnv();
  const audio = new AudioManager({
    AudioContextCtor: MockAudioContext,
    createAudioElement: createMockAudioElement,
    fetchImpl: null,
  });
  audio.unlock();
  seedMockEngineBuffers(audio);
  audio.setAppState('RACE');

  const bufBefore = stats.bufferSourcesCreated;
  const gainsBefore = stats.gainsCreated;
  const filtersBefore = stats.filtersCreated;

  // 4 bots at varying distances: only 2 closest (indices 0 & 2) should be assigned to the 2 pooled voices
  const bots = [
    { x: 0, z: -10, speed: 36, boostTimer: 0, lastCornerCurvature: 0, finished: false },
    { x: 0, z: -90, speed: 38, boostTimer: 0, lastCornerCurvature: 0, finished: false },
    { x: 0, z: -26, speed: 30, boostTimer: 0, lastCornerCurvature: 0, finished: false },
    { x: 0, z: -45, speed: 34, boostTimer: 0, lastCornerCurvature: 0, finished: false },
  ];

  for (let i = 0; i < 40; i += 1) {
    audio.updateDrive(1 / 60, 0.85, true, false, false, false, 0, 0, false);
    audio.updateAiEngines(1 / 60, 0, 0, bots, 44);
  }

  const assigned = [audio._aiVoices[0].botIndex, audio._aiVoices[1].botIndex].sort();
  assert.deepEqual(assigned, [0, 2], 'Must prioritize 2 nearest bots within range');
  assert.ok(audio._aiVoices[0].smoothedGain > audio._aiVoices[1].smoothedGain, 'Closer bot must be louder than mid-distance bot');
  assert.ok(
    audio._aiVoices[0].smoothedGain < audio._engineBusGain.gain.lastTarget * 0.5,
    'Player engine must remain strictly dominant over AI voices',
  );

  // Boost on nearby bot raises pitch & filter cutoff
  const rateBeforeBoost = audio._aiVoices[0].smoothedRate;
  const cutBeforeBoost = audio._aiVoices[0].filter.frequency.lastTarget;
  bots[0].speed = 48;
  bots[0].boostTimer = 1.0;
  for (let i = 0; i < 25; i += 1) {
    audio.updateAiEngines(1 / 60, 0, 0, bots, 44);
  }
  assert.ok(audio._aiVoices[0].smoothedRate > rateBeforeBoost, 'AI boost must raise engine pitch');
  assert.ok(audio._aiVoices[0].filter.frequency.lastTarget > cutBeforeBoost, 'AI boost must brighten filter');

  // Move all bots far away -> pooled voices fade smoothly to silence
  for (const b of bots) b.z = -150;
  for (let i = 0; i < 60; i += 1) {
    audio.updateAiEngines(1 / 60, 0, 0, bots, 44);
  }
  assert.equal(audio._aiVoices[0].botIndex, -1);
  assert.equal(audio._aiVoices[1].botIndex, -1);
  assert.ok(audio._aiVoices[0].smoothedGain < 0.01 && audio._aiVoices[1].smoothedGain < 0.01, 'Far bots must fade to silence');

  // Strict zero allocations / node creations in updateAiEngines
  assert.equal(stats.bufferSourcesCreated, bufBefore);
  assert.equal(stats.gainsCreated, gainsBefore);
  assert.equal(stats.filtersCreated, filtersBefore);

  // Menu exit cleans up all AI voices
  audio.setAppState('MENU');
  assert.equal(audio._aiVoicesRunning, false);
  assert.equal(audio._aiVoices[0].source, null);
  assert.equal(audio._aiVoices[1].source, null);
  audio.dispose();
  assert.equal(audio._aiVoices, null);
});

test('Stage 4.1.5: AudioContext recovery, repeated lifecycle cycles, one-shot cap & post-disposal safety', () => {
  const { stats, MockAudioContext, createMockAudioElement } = createMockAudioEnv();
  const audio = new AudioManager({
    AudioContextCtor: MockAudioContext,
    createAudioElement: createMockAudioElement,
    fetchImpl: null,
  });
  audio.unlock();
  seedMockEngineBuffers(audio);

  // 1. Repeated lifecycle stress test (5 full race + restart + menu cycles) -> 0 leaked sources, 4 total elements
  for (let cycle = 0; cycle < 5; cycle += 1) {
    audio.setAppState('MENU');
    audio.setAppState('DRAW');
    audio.setAppState('COUNTDOWN');
    audio.playCountdown(3);
    audio.setAppState('RACE');
    audio.updateDrive(1 / 60, 0.7, true, false, false, false, 0, 0, false);
    audio.setAppState('FINISH');
    audio.playFinish(1);
    audio.resetRaceState();
    audio.setAppState('COUNTDOWN');
    audio.setAppState('RACE');
    audio.setAppState('MENU');
  }
  assert.equal(stats.audioElementsCreated, 4, 'Must never recreate streaming audio elements across cycles');
  assert.equal(
    stats.bufferSourcesStopped,
    stats.bufferSourcesCreated,
    'Every continuous engine/AI source must be cleanly stopped after exiting races',
  );

  // 2. AudioContext suspension & ensureRunning() recovery during RACE
  audio.setAppState('RACE');
  audio._ctx.state = 'suspended';
  audio._stopEngineLayers();
  const resumesBefore = stats.contextResumes;
  audio.ensureRunning();
  assert.equal(stats.contextResumes, resumesBefore + 1, 'ensureRunning must resume suspended AudioContext');
  assert.equal(audio._engineLayersRunning, true, 'ensureRunning must recover engine layers during RACE');

  // 3. One-shot cap blocks non-critical spam while critical cues (lap/finish) always play
  audio._activeOneShots = 8;
  assert.equal(audio._playSample('uiButton', 0.5, 1.0, false), false, 'Non-critical one-shot capped at 8');
  audio._buffers.lap = { duration: 0.2, sampleRate: 48000 };
  assert.equal(audio.playLap(2, 3), true, 'Critical lap cue bypasses one-shot cap');
  audio._activeOneShots = 0;

  // 4. Post-disposal safety: all calls become silent no-ops without throwing or creating nodes
  audio.dispose();
  const createdAtDispose = stats.bufferSourcesCreated + stats.oscillatorsCreated + stats.audioElementsCreated;
  audio.ensureRunning();
  audio.setAppState('RACE');
  audio.updateDrive(1 / 60, 0.8, true, true, false, true, 0.8, 0.5, false);
  audio.updateAiEngines(1 / 60, 0, 0, [{ x: 0, z: -5, speed: 30 }], 44);
  audio.playBoost();
  audio.playUi('click');
  assert.equal(
    stats.bufferSourcesCreated + stats.oscillatorsCreated + stats.audioElementsCreated,
    createdAtDispose,
    'Disposed AudioManager must never allocate or start audio',
  );
});

test('All bundled Stage 4.1.3B public/assets/audio files exist and obsolete engine MP3s are removed', () => {
  const dir = path.resolve('public/assets/audio');
  const expected = [
    'menu-music-loop.mp3',
    'race-music.mp3',
    'tire-skid.mp3',
    'countdown-sequence.mp3',
    'engine-idle.wav',
    'engine-low.wav',
    'engine-mid.wav',
    'engine-high.wav',
    'gear-shift.wav',
    'impact-light.ogg',
    'impact-medium.ogg',
    'impact-heavy.ogg',
    'landing.ogg',
    'countdown-tick.ogg',
    'lap.ogg',
    'finish.ogg',
    'ui-button.mp3',
  ];
  for (const file of expected) {
    const full = path.join(dir, file);
    assert.ok(fs.existsSync(full), `Missing audio asset: ${file}`);
    const sz = fs.statSync(full).size;
    assert.ok(sz > 1000, `Audio asset unexpectedly tiny: ${file} (${sz} B)`);
  }
  assert.equal(fs.existsSync(path.join(dir, 'engine-loop.mp3')), false, 'obsolete engine-loop.mp3 must be deleted');
  assert.equal(fs.existsSync(path.join(dir, 'engine-race.mp3')), false, 'obsolete engine-race.mp3 must be deleted');
});

console.log(`\n${passed} / ${passed} Stage 4.1.3B audio system tests passed.\n`);
