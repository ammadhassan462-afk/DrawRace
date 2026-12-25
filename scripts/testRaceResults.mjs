import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { CONFIG } from '../src/config.js';
import { createPlayerState } from '../src/playerPhysics.js';
import { BotPool, resolveBotToBotCollisions, scanBotTraffic } from '../src/bots.js';
import { updateVehicleWheels } from '../src/vehicleLoader.js';
import {
  LAP_COUNT_OPTIONS,
  RESULT_COMMENTARY,
  RaceTracker,
  formatRaceTime,
  formatTimeGap,
  normalizeLapCount,
  selectResultCommentary,
} from '../src/raceResults.js';
import { AudioManager } from '../src/audio.js';

let passed = 0;
function runTest(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}\n        ${err.message}`);
    process.exitCode = 1;
  }
}

function makeBot(id, overrides = {}) {
  return {
    id,
    progress: 0,
    t: 0,
    lateralOffset: 0,
    prevLateral: 0,
    speed: 32,
    maxSpeed: 40,
    y: 0,
    isAirborne: false,
    onRamp: false,
    boostTimer: 0,
    contactLatVel: 0,
    contactRoll: 0,
    contactCooldown: 0,
    personality: ['aggressive', 'balanced', 'defensive', 'reckless'][id % 4],
    colorCss: `#${CONFIG.bots.colors[id % CONFIG.bots.colors.length].toString(16).padStart(6, '0')}`,
    finished: false,
    ...overrides,
  };
}

function createStraightTrack(length = 1000) {
  return {
    length,
    roadHalfWidth: CONFIG.roadHalfWidth,
    curbWidth: CONFIG.curbWidth,
    ramps: [],
    boostPads: [],
    getPointAt(t, target) {
      return target.set(0, 0, -t * length);
    },
    getTangentAt(_t, target) {
      return target.set(0, 0, -1);
    },
    getLateralAt(_t, target) {
      return target.set(1, 0, 0);
    },
    getCurvatureAt() {
      return 0;
    },
  };
}

console.log('Running Track Racer Stage 9 Race Completion & Results Test Suite...\n');

// ---------------------------------------------------------
// 1. Valid 3-lap finish triggers strictly once & records lap stats
// ---------------------------------------------------------
runTest('1. Valid 3-lap player finish triggers strictly once and records accurate lap splits & stats', () => {
  const tracker = new RaceTracker(3, 4);
  const bots = [makeBot(0), makeBot(1), makeBot(2), makeBot(3)];
  tracker.reset('hard', bots);

  const p = createPlayerState();
  p.boostTriggerCount = 1;
  p.boostTimer = 1.0;

  // Lap 1 completes at t = 18.0s
  p.progress = 0.5;
  tracker.update(10.0, p, bots, true);
  p.boostTimer = 0;
  p.progress = 1.02;
  let step = tracker.update(8.0, p, bots, true);
  assert.equal(step.playerJustFinished, false);
  assert.equal(tracker.playerCompletedLaps, 1);

  // Lap 2 completes at t = 34.5s (16.5s lap — best lap)
  p.boostTriggerCount = 2;
  p.boostTimer = 1.0;
  p.recoveryCount = 1;
  tracker.recordPlayerCollision();
  tracker.recordPlayerCollision();
  p.progress = 2.04;
  step = tracker.update(16.5, p, bots, true);
  assert.equal(step.playerJustFinished, false);
  assert.equal(tracker.playerCompletedLaps, 2);

  // Lap 3 completes at t = 52.0s (17.5s lap)
  p.boostTimer = 0;
  p.progress = 3.01;
  step = tracker.update(17.5, p, bots, true);
  assert.equal(step.playerJustFinished, true, 'Player must finish on valid Lap 3 crossing');
  assert.equal(tracker.playerFinished, true);

  // Subsequent frames must NEVER re-trigger finish or mutate player stats
  p.progress = 3.5;
  p.boostTimer = 1.0;
  tracker.recordPlayerCollision();
  const stepAgain = tracker.update(2.0, p, bots, true);
  assert.equal(stepAgain.playerJustFinished, false, 'Finish must trigger strictly once');

  const res = tracker.buildResultsSnapshot();
  assert.equal(res.rank, 1);
  assert.equal(res.status, 'WIN');
  assert.equal(res.difficulty, 'hard');
  assert.equal(res.difficultyLabel, 'Hard');
  assert.ok(Math.abs(res.totalTime - 52.0) < 1e-6);
  assert.equal(res.stats.lapTimes.length, 3);
  assert.ok(Math.abs(res.stats.lapTimes[0] - 18.0) < 1e-6);
  assert.ok(Math.abs(res.stats.lapTimes[1] - 16.5) < 1e-6);
  assert.ok(Math.abs(res.stats.lapTimes[2] - 17.5) < 1e-6);
  assert.ok(Math.abs(res.stats.bestLap - 16.5) < 1e-6);
  assert.ok(Math.abs(res.stats.avgLap - (52.0 / 3)) < 1e-4);
  assert.equal(res.stats.boostActivations, 2);
  assert.ok(Math.abs(res.stats.boostTime - 26.5) < 1e-6);
  assert.equal(res.stats.recoveries, 1);
  assert.equal(res.stats.collisions, 2, 'Post-finish collisions must not mutate recorded race stats');
  assert.equal(formatRaceTime(68.42), '01:08.42');
  assert.equal(formatTimeGap(1.25), '+1.25s');
});

// ---------------------------------------------------------
// 2. Invalid finish attempts are rejected (wrong-way & lap-skip exploits)
// ---------------------------------------------------------
runTest('2. Invalid finish attempts (wrong-way crossing or skipped laps) are rejected', () => {
  const tracker = new RaceTracker(3, 4);
  const bots = [makeBot(0), makeBot(1), makeBot(2), makeBot(3)];
  tracker.reset('medium', bots);

  const p = createPlayerState();

  // Attempt 1: Jump straight from lap 0 to progress 3.1 (invalid shortcut/skip)
  p.progress = 3.1;
  let step = tracker.update(5.0, p, bots, true);
  assert.equal(step.playerJustFinished, false, 'Skipping laps 1 & 2 must never trigger finish');
  assert.equal(tracker.playerFinished, false);

  // Legitimately reach lap 2
  p.progress = 1.05;
  tracker.update(10.0, p, bots, true);
  p.progress = 2.05;
  tracker.update(10.0, p, bots, true);
  assert.equal(tracker.playerCompletedLaps, 2);

  // Attempt 2: Cross progress >= 3.0 while driving WRONG WAY -> rejected
  p.isWrongWay = true;
  p.progress = 3.02;
  step = tracker.update(10.0, p, bots, true);
  assert.equal(step.playerJustFinished, false, 'Wrong-way crossing must not trigger race finish');
  assert.equal(tracker.playerFinished, false);

  // Turn around cleanly -> now valid finish triggers
  p.isWrongWay = false;
  step = tracker.update(1.0, p, bots, true);
  assert.equal(step.playerJustFinished, true);
});

// ---------------------------------------------------------
// 3. AI finishing before & after player + locked positions & time gaps
// ---------------------------------------------------------
runTest('3. AI finishing before and after player locks placement, records exact finish times & never invents unfinished times', () => {
  const tracker = new RaceTracker(3, 4);
  const bots = [makeBot(0), makeBot(1), makeBot(2), makeBot(3)];
  tracker.reset('elite', bots);

  const p = createPlayerState();
  // Advance player through laps 1 and 2
  p.progress = 1.05;
  bots[0].progress = 1.5;
  tracker.update(15.0, p, bots, true);

  p.progress = 2.1;
  bots[0].progress = 2.8;
  tracker.update(15.0, p, bots, true);

  // Bot 0 finishes BEFORE player at t = 35.0s
  bots[0].progress = 3.02;
  p.progress = 2.75;
  bots[1].progress = 2.6;
  let step = tracker.update(5.0, p, bots, true);
  assert.equal(step.anyBotJustFinished, true);
  assert.equal(bots[0].finished, true);
  assert.equal(tracker.getPlayerRank(), 2, 'Player must rank 2nd behind finished Bot 0');

  // Even if Bot 0 stops coasting (progress stays 3.02) and player coasts to 3.4, Bot 0 MUST stay 1st!
  p.progress = 3.05;
  step = tracker.update(2.5, p, bots, true);
  assert.equal(step.playerJustFinished, true);
  assert.equal(tracker.getPlayerRank(), 2);

  const snap1 = tracker.buildResultsSnapshot();
  assert.equal(snap1.rank, 2);
  assert.equal(snap1.status, 'PODIUM');
  assert.equal(snap1.standings[0].id, 'bot-0');
  assert.equal(snap1.standings[0].finished, true);
  assert.ok(Math.abs(snap1.standings[0].finishTime - 35.0) < 1e-6);
  assert.equal(snap1.standings[1].isPlayer, true);
  assert.ok(Math.abs(snap1.standings[1].gapToLeader - 2.5) < 1e-6);
  // Trailing unfinished bots must have finished=false and finishTime=null (never invented!)
  assert.equal(snap1.standings[2].finished, false);
  assert.equal(snap1.standings[2].finishTime, null);

  // Trailing Bot 1 finishes AFTER player at t = 39.0s (post-finish update)
  bots[1].progress = 3.01;
  const postStep = tracker.update(1.5, p, bots, false);
  assert.equal(postStep.anyBotJustFinished, true);
  assert.equal(bots[1].finished, true);

  const snap2 = tracker.buildResultsSnapshot();
  assert.equal(snap2.standings[2].id, 'bot-1');
  assert.equal(snap2.standings[2].finished, true);
  assert.ok(Math.abs(snap2.standings[2].finishTime - 39.0) < 1e-6);
  assert.ok(Math.abs(snap2.standings[2].gapToLeader - 4.0) < 1e-6);
  assert.equal(snap2.allFinished, false);

  // Remaining bots 2 & 3 finish -> allFinished becomes true
  bots[2].progress = 3.01;
  bots[3].progress = 3.01;
  tracker.update(2.0, p, bots, false);
  assert.equal(tracker.allFinished, true);
});

// ---------------------------------------------------------
// 4. Finished bots stop active racing, coast to a stop & are ignored by collisions/traffic
// ---------------------------------------------------------
runTest('4. Finished bots coast to a stop and are excluded from active bot traffic & collisions', () => {
  const track = createStraightTrack(1000);
  const scene = new THREE.Scene();
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const pool = new BotPool(scene, mat);
  pool.reset(track, 9001, 'elite');

  const bot0 = pool.bots[0];
  const bot1 = pool.bots[1];
  bot0.finished = true;
  bot0.speed = 36;
  bot0.boostTimer = 1.2;
  bot0.t = 0.05;
  bot0.lateralOffset = 0;

  bot1.finished = false;
  bot1.speed = 36;
  bot1.t = 0.05;
  bot1.lateralOffset = 0.5; // overlapping bot0 laterally

  // Finished bot0 must NOT collide with active bot1
  const hits = resolveBotToBotCollisions([bot0, bot1], track, 1 / 60);
  assert.equal(hits, 0, 'Finished bots must not collide with active opponents');

  // Active bot1 traffic scan must ignore finished bot0
  const player = createPlayerState();
  player.t = 0.6;
  bot0.t = 0.06; // 10u ahead of bot1
  const traf = scanBotTraffic(bot1, 1, [bot0, bot1], player, track);
  assert.equal(traf.hasBlocker, false, 'Active bots must ignore finished bots in traffic scan');

  // Updating BotPool smoothly decelerates finished bot0 to 0 speed & clears boostTimer
  for (let i = 0; i < 180; i += 1) {
    pool.update(1 / 60, track, player, true);
  }
  assert.equal(bot0.speed, 0, 'Finished bot must coast cleanly to a full stop');
  assert.equal(bot0.boostTimer, 0, 'Finished bot boost timer must clear');

  // Restarting BotPool resets finished flag & preserves Elite difficulty
  pool.reset(track, 9002);
  assert.equal(pool.difficulty, 'elite', 'Restart must preserve selected difficulty');
  assert.equal(pool.bots[0].finished, false, 'Restart must clear finished flag on all bots');

  pool.dispose();
  mat.dispose();
});

// ---------------------------------------------------------
// 5. Reset after completion & Results UI / flow integrity
// ---------------------------------------------------------
runTest('5. RaceTracker resets cleanly after completion and Results UI / flow controls are wired properly', () => {
  const tracker = new RaceTracker(3, 4);
  const bots = [makeBot(0), makeBot(1), makeBot(2), makeBot(3)];
  tracker.reset('elite', bots);

  const p = createPlayerState();
  p.progress = 1.05;
  tracker.update(10, p, bots, true);
  p.progress = 2.05;
  tracker.update(10, p, bots, true);
  p.progress = 3.05;
  tracker.update(10, p, bots, true);
  assert.equal(tracker.playerFinished, true);

  // Reset for Race Again preserving difficulty
  tracker.reset('elite', bots);
  assert.equal(tracker.playerFinished, false);
  assert.equal(tracker.allFinished, false);
  assert.equal(tracker.raceElapsed, 0);
  assert.equal(tracker.playerLapTimes.length, 0);
  assert.equal(tracker.playerCollisions, 0);
  assert.equal(tracker.difficulty, 'elite');
  for (const r of tracker.racers) {
    assert.equal(r.finished, false);
    assert.equal(r.finishOrder, 0);
    assert.equal(r.finishTime, null);
  }

  // Verify index.html & main.js post-race controls & guards
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="finish-banner"/, 'Finish banner must exist in index.html');
  assert.match(html, /id="finish-standings-list"/, 'Standings list must exist in Results overlay');
  assert.match(html, /id="finish-status-badge"/, 'WIN/PODIUM/FINISHED status badge must exist');
  assert.match(html, /id="finish-diff-badge"/, 'Difficulty badge must exist on Results screen');
  assert.match(html, /id="btn-race-again"/, 'Race Again button must exist');
  assert.match(html, /id="btn-draw-new"/, 'Draw New Track button must exist');
  assert.match(html, /id="btn-finish-menu"/, 'Main Menu button must exist on Results screen');

  const mainSrc = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(mainSrc, /finishActionLocked/, 'Results buttons must be guarded against duplicate clicks');
  assert.match(mainSrc, /btnFinishMenu[\s\S]*setState\(STATE\.MENU\)/, 'Main Menu button must return to MENU');
});

// ---------------------------------------------------------
// 6. Stage 4.5.3: Configurable 1 / 3 / 5 Lap Selection, AI Parity & Environment Cycle Scaling
// ---------------------------------------------------------
runTest('6. Stage 4.5.3: 1/3/5 lap selection, exact finish triggers for player & AI, Race Again retention & UI wiring', () => {
  assert.deepEqual(LAP_COUNT_OPTIONS, [1, 3, 5]);
  assert.equal(normalizeLapCount(1), 1);
  assert.equal(normalizeLapCount(3), 3);
  assert.equal(normalizeLapCount(5), 5);
  assert.equal(normalizeLapCount('5'), 5);
  assert.equal(normalizeLapCount(null), 3, 'Default lap count must be 3');
  assert.equal(normalizeLapCount(2), 3, 'Unsupported lap count must fall back to default 3');
  assert.equal(normalizeLapCount(99), 3);

  // 1-Lap race: finishes after exactly 1 lap (no extra lap required) for both player and AI
  const t1 = new RaceTracker(1, 4);
  const b1 = [makeBot(0), makeBot(1), makeBot(2), makeBot(3)];
  t1.reset('medium', b1);
  const p1 = createPlayerState();
  p1.progress = 0.85;
  b1[0].progress = 0.90;
  let step = t1.update(15, p1, b1, true);
  assert.equal(step.playerJustFinished, false);
  assert.equal(b1[0].finished, false);

  p1.progress = 1.02;
  b1[0].progress = 1.04;
  step = t1.update(4, p1, b1, true);
  assert.equal(step.playerJustFinished, true, '1-lap race must finish cleanly at 1 lap');
  assert.equal(t1.playerCompletedLaps, 1);
  assert.equal(b1[0].finished, true, 'AI must also finish at 1 lap');
  // Duplicate finish protection
  p1.progress = 1.5;
  step = t1.update(4, p1, b1, true);
  assert.equal(step.playerJustFinished, false, 'Finish must trigger strictly once');

  // 5-Lap race: must NOT finish at 3 laps; finishes strictly at 5 laps for both player and AI
  const t5 = new RaceTracker(5, 4);
  const b5 = [makeBot(0), makeBot(1), makeBot(2), makeBot(3)];
  t5.reset('hard', b5);
  const p5 = createPlayerState();
  for (let lap = 1; lap <= 4; lap += 1) {
    p5.progress = lap + 0.03;
    b5[0].progress = lap + 0.05;
    step = t5.update(16, p5, b5, true);
    assert.equal(step.playerJustFinished, false, `5-lap race must not finish prematurely on lap ${lap}`);
    assert.equal(b5[0].finished, false, `AI must not finish prematurely on lap ${lap} of 5`);
  }
  p5.progress = 5.02;
  b5[0].progress = 5.04;
  step = t5.update(16, p5, b5, true);
  assert.equal(step.playerJustFinished, true, '5-lap race must finish cleanly on lap 5');
  assert.equal(t5.playerCompletedLaps, 5);
  assert.equal(b5[0].finished, true);
  assert.equal(t5.buildResultsSnapshot().standings[0].totalLaps, 5);

  // Reset for Race Again preserves totalLaps = 5 cleanly
  t5.reset('hard', b5);
  assert.equal(t5.totalLaps, 5);
  assert.equal(t5.playerFinished, false);
  assert.equal(t5.playerCompletedLaps, 0);

  // Verify UI lap selector, dynamic HUD total & RaceScene wiring (zero hardcoded CONFIG.totalLaps left in RaceScene)
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const setupSrc = fs.readFileSync(new URL('../src/raceSetup.js', import.meta.url), 'utf8');
  assert.match(html, /id="race-setup-lap-grid"/, 'Pre-race lap selector must exist on Race Setup screen');
  assert.match(setupSrc, /LAP_IDS = Object.freeze\(\[1, 3, 5\]\)/, 'Lap selector must offer 1, 3, and 5 Laps');
  assert.match(setupSrc, /let selectedLaps = 3;/, 'Default lap count must be 3');
  assert.match(html, /id="hud-lap-total"/, 'HUD lap display must update total laps dynamically');

  const raceSrc = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  assert.match(raceSrc, /this\.totalLaps = normalizeLapCount\(callbacks\.totalLaps\)/);
  assert.doesNotMatch(raceSrc, /CONFIG\.totalLaps/, 'RaceScene must use this.totalLaps everywhere instead of hardcoded CONFIG.totalLaps');
});

// ---------------------------------------------------------
// 7. Phase 4.8.5: Draw New Track reset & FINISH coast-down wheel animation
// ---------------------------------------------------------
runTest('7. Phase 4.8.5: Draw New Track clears DrawPad (mid-race exit preserves it) & FINISH animates wheels until stop', () => {
  // 1. Draw New Track clears DrawPad; mid-race exit does not
  const mainSrc = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(
    mainSrc,
    /btnDrawNew\.addEventListener\('click',[\s\S]*?setState\(STATE\.DRAW\);\s*drawPad\.clear\(\);/,
    'btnDrawNew must clear DrawPad after transitioning to DRAW',
  );
  const exitMatch = mainSrc.match(/btnRaceExit\.addEventListener\('click',[\s\S]*?\}\);/);
  assert.ok(exitMatch && !/drawPad\.clear\(\)/.test(exitMatch[0]), 'Mid-race exit must preserve existing track drawing');

  // 2. RaceScene updates player wheels exactly once in RACE and once in FINISH (no duplicates)
  const raceSrc = fs.readFileSync(new URL('../src/raceScene.js', import.meta.url), 'utf8');
  const raceBlock = raceSrc.match(/else if \(this\.phase === 'RACE'\) \{[\s\S]*?else if \(this\.phase === 'FINISH'\) \{/);
  const finishBlock = raceSrc.match(/else if \(this\.phase === 'FINISH'\) \{[\s\S]*?\/\/ Render frame/);
  assert.ok(raceBlock && finishBlock, 'Must locate RACE and FINISH tick blocks');
  const raceWheelCalls = (raceBlock[0].match(/updateVehicleWheels\(/g) || []).length;
  const finishWheelCalls = (finishBlock[0].match(/updateVehicleWheels\(/g) || []).length;
  assert.equal(raceWheelCalls, 1, `Expected exactly 1 updateVehicleWheels call in RACE, got ${raceWheelCalls}`);
  assert.equal(finishWheelCalls, 1, `Expected exactly 1 updateVehicleWheels call in FINISH, got ${finishWheelCalls}`);

  // 3. updateVehicleWheels spins wheels while coasting and stops cleanly at speed 0
  const rig = {
    disposed: false,
    wheelRadius: 0.36,
    spinAngle: 0,
    wheelSpinGroups: [{ rotation: { x: 0 } }, { rotation: { x: 0 } }],
    frontSteerPivots: [{ rotation: { y: 0 } }],
  };
  updateVehicleWheels(rig, 18.0, 0.25, 1 / 60);
  const spunAngle = rig.spinAngle;
  assert.ok(spunAngle < -0.5, `Wheels must rotate while coasting forward, got ${spunAngle}`);
  updateVehicleWheels(rig, 0, 0, 1 / 60);
  assert.equal(rig.spinAngle, spunAngle, 'Wheel spin must stop naturally when speed reaches 0');
  assert.ok(Math.abs(rig.frontSteerPivots[0].rotation.y) < 1e-6, 'Front steer pivot must settle to 0 when steerValue is 0');
});

// ---------------------------------------------------------
// 8. Results Screen Personality: position commentary, roasts, special triggers, stamp & audio cue
// ---------------------------------------------------------
runTest('8. Results commentary covers all ranks, 15 brutal roasts, non-repetition, special overrides, stamp & audio', () => {
  // 1. All 4 categories & all 15 approved 4th+ brutal roasts are present
  assert.equal(RESULT_COMMENTARY.champion.length, 5);
  assert.equal(RESULT_COMMENTARY.almost.length, 5);
  assert.equal(RESULT_COMMENTARY.cheeky.length, 5);
  assert.equal(RESULT_COMMENTARY.roast.length, 15);
  for (const required of [
    'LEARN TO DRIVE, MAN!',
    'Did you forget which pedal is GAS?',
    'Even the AI feels sorry for you.',
    'Your car deserves a better driver.',
    'Congratulations! You lost with confidence.',
    "The competition wasn't even trying.",
    "Maybe racing isn't your calling.",
    "That wasn't a race. That was a public apology.",
    'My grandmother drives faster than that.',
    'Were you racing or sightseeing?',
    'My son could play better than you, kid.',
    'You just invented a new position: absolutely last.',
    "The finish line was waiting. You weren't.",
    'Did you stop for lunch halfway through?',
    'Your car deserves compensation for this performance.',
  ]) {
    assert.ok(RESULT_COMMENTARY.roast.includes(required), `Missing required roast: ${required}`);
  }

  // 2. Every finishing rank maps to its exact category
  assert.equal(selectResultCommentary({ rank: 1 }, { rng: () => 0.9 }).category, 'champion');
  assert.equal(selectResultCommentary({ rank: 2 }, { rng: () => 0.9 }).category, 'almost');
  assert.equal(selectResultCommentary({ rank: 3 }, { rng: () => 0.9 }).category, 'cheeky');
  assert.equal(selectResultCommentary({ rank: 4 }, { rng: () => 0.9 }).category, 'roast');
  assert.equal(selectResultCommentary({ rank: 5 }, { rng: () => 0.9 }).category, 'roast');

  // 3. Consecutive-race repetition avoidance
  const first = selectResultCommentary({ rank: 4 }, { rng: () => 0.0 });
  const second = selectResultCommentary({ rank: 4 }, { lastMessage: first.text, rng: () => 0.0 });
  assert.notEqual(second.text, first.text, 'Consecutive races must avoid repeating the exact same message');

  // 4. Performance-based special roasts use actual race stats & gapToLeader
  const closeSecond = selectResultCommentary(
    { rank: 2, standings: [{ isPlayer: false, gapToLeader: 0 }, { isPlayer: true, gapToLeader: 0.75 }], stats: { collisions: 1, recoveries: 0, boostActivations: 2 } },
    { rng: () => 0.1 },
  );
  assert.equal(closeSecond.isSpecial, true);
  assert.equal(closeSecond.text, 'One more second and that trophy was yours.');

  const lunchGap = selectResultCommentary(
    { rank: 5, standings: [{ isPlayer: false, gapToLeader: 0 }, { isPlayer: true, gapToLeader: 7.4 }], stats: { collisions: 0, recoveries: 0, boostActivations: 1 } },
    { rng: () => 0.1 },
  );
  assert.equal(lunchGap.isSpecial, true);
  assert.equal(lunchGap.text, 'Did you stop for lunch halfway through?');

  const sightseeing = selectResultCommentary(
    { rank: 4, standings: [{ isPlayer: false, gapToLeader: 0 }, { isPlayer: true, gapToLeader: 2.5 }], stats: { collisions: 2, recoveries: 3, boostActivations: 1 } },
    { rng: () => 0.1 },
  );
  assert.equal(sightseeing.isSpecial, true);
  assert.equal(sightseeing.text, 'Were you racing or sightseeing?');

  // 5. Stamp DOM, CSS slam animation + reduced-motion, and single-trigger main.js/audio wiring
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="finish-stamp"/, 'Results overlay must include #finish-stamp element');

  const css = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  assert.match(css, /@keyframes finishStampSlam/, 'Must define CSS finishStampSlam animation');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.finish-stamp\.is-stamping/, 'Must honor prefers-reduced-motion for stamp');

  const mainSrc = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(mainSrc, /selectResultCommentary\(result/, 'onFinish must select commentary once per completed race');
  assert.match(mainSrc, /audio\.playResultStamp\(result\.rank\)/, 'onFinish must trigger non-looping result audio once');

  // 6. AudioManager.playResultStamp plays strictly once per race & resets on resetRaceState()
  const am = new AudioManager();
  assert.equal(am.playResultStamp(1), false, 'Headless/uninitialized audio returns false safely while arming guard');
  assert.equal(am._resultStampPlayed, true);
  assert.equal(am.playResultStamp(1), false, 'Duplicate call in same race must be blocked');
  am.resetRaceState();
  assert.equal(am._resultStampPlayed, false, 'resetRaceState() must re-arm result stamp cue for next race');
  am.dispose();
});

// ---------------------------------------------------------
// 9. Commentary Intelligence Polish: 10 deterministic gap/telemetry/fallback cases
// ---------------------------------------------------------
runTest('9. Commentary severity matches actual finishing gaps, telemetry, and incomplete-data fallbacks', () => {
  const harshInsults = new Set([
    'LEARN TO DRIVE, MAN!',
    "Maybe racing isn't your calling.",
    "That wasn't a race. That was a public apology.",
    'My grandmother drives faster than that.',
    'My son could play better than you, kid.',
    'You just invented a new position: absolutely last.',
  ]);
  const sweepRngSamples = (res, lastMessage = '') => {
    const out = [];
    for (let i = 0; i <= 9; i += 1) {
      let call = 0;
      out.push(selectResultCommentary(res, { lastMessage, rng: () => (call++ === 0 ? 0.9 : i / 10) }));
    }
    return out;
  };

  // 1. 4th place narrowly missing 3rd (0.30s behind 3rd) -> mild teasing, NEVER harshest insults
  const closeFourth = {
    rank: 4,
    totalRacers: 5,
    standings: [
      { rank: 1, isPlayer: false, finished: true, finishTime: 60.0, gapToLeader: 0 },
      { rank: 2, isPlayer: false, finished: true, finishTime: 60.8, gapToLeader: 0.8 },
      { rank: 3, isPlayer: false, finished: true, finishTime: 61.5, gapToLeader: 1.5 },
      { rank: 4, isPlayer: true, finished: true, finishTime: 61.8, gapToLeader: 1.8 },
    ],
    stats: { collisions: 1, recoveries: 0, boostActivations: 3 },
  };
  for (const c of sweepRngSamples(closeFourth)) {
    assert.equal(c.category, 'roast');
    assert.ok(!harshInsults.has(c.text), `Close 4th place must not receive harsh insult: "${c.text}"`);
  }

  // 2. 4th place with a large gap (>= 6.0s) -> allows harsh roasts & special lunch roast
  const wideFourth = {
    rank: 4,
    totalRacers: 5,
    standings: [
      { rank: 1, isPlayer: false, finished: true, finishTime: 60.0, gapToLeader: 0 },
      { rank: 2, isPlayer: false, finished: true, finishTime: 61.2, gapToLeader: 1.2 },
      { rank: 3, isPlayer: false, finished: true, finishTime: 62.5, gapToLeader: 2.5 },
      { rank: 4, isPlayer: true, finished: true, finishTime: 66.8, gapToLeader: 6.8 },
    ],
    stats: { collisions: 2, recoveries: 0, boostActivations: 2 },
  };
  assert.equal(selectResultCommentary(wideFourth, { rng: () => 0.1 }).text, 'Did you stop for lunch halfway through?');
  const wideFourthNormal = selectResultCommentary(wideFourth, { rng: () => 0.4 });
  assert.equal(wideFourthNormal.isSpecial, false);
  assert.ok(harshInsults.has(wideFourthNormal.text) || RESULT_COMMENTARY.roast.includes(wideFourthNormal.text));

  // 3. Last place (5th) with poor performance -> allows harshest roasts including "absolutely last"
  const sloppyLast = {
    rank: 5,
    totalRacers: 5,
    standings: [
      { rank: 1, isPlayer: false, finished: true, finishTime: 60.0, gapToLeader: 0 },
      { rank: 5, isPlayer: true, finished: true, finishTime: 65.5, gapToLeader: 5.5 },
    ],
    stats: { collisions: 6, recoveries: 2, boostActivations: 1 },
  };
  const sloppyTexts = sweepRngSamples(sloppyLast).map((c) => c.text);
  assert.ok(sloppyTexts.includes('LEARN TO DRIVE, MAN!'));
  assert.ok(sloppyTexts.includes('You just invented a new position: absolutely last.'));

  // 4. Last place (5th) with a clean race & moderate gap -> funny, NOT harshest personal insults
  const cleanLast = {
    rank: 5,
    totalRacers: 5,
    standings: [
      { rank: 1, isPlayer: false, finished: true, finishTime: 60.0, gapToLeader: 0 },
      { rank: 5, isPlayer: true, finished: true, finishTime: 62.8, gapToLeader: 2.8 },
    ],
    stats: { collisions: 0, recoveries: 0, boostActivations: 3 },
  };
  for (const c of sweepRngSamples(cleanLast)) {
    assert.equal(c.category, 'roast');
    assert.notEqual(c.text, 'LEARN TO DRIVE, MAN!');
    assert.notEqual(c.text, 'My son could play better than you, kid.');
    assert.notEqual(c.text, "That wasn't a race. That was a public apology.");
  }

  // 5. 2nd place narrowly missing 1st (0.40s) -> near-victory lines & special trophy override
  const closeSecond = {
    rank: 2,
    totalRacers: 5,
    standings: [
      { rank: 1, isPlayer: false, finished: true, finishTime: 60.0, gapToLeader: 0 },
      { rank: 2, isPlayer: true, finished: true, finishTime: 60.4, gapToLeader: 0.4 },
    ],
    stats: { collisions: 0, recoveries: 0, boostActivations: 3 },
  };
  assert.equal(selectResultCommentary(closeSecond, { rng: () => 0.1 }).text, 'One more second and that trophy was yours.');
  const closeSecondNormal = selectResultCommentary(closeSecond, { rng: () => 0.4 });
  assert.equal(closeSecondNormal.category, 'almost');
  assert.notEqual(closeSecondNormal.text, 'Silver looks good on you. Shame about the gold.');

  // 6. 2nd place with a large gap (5.2s) -> avoids "SO CLOSE!" / "Almost had it. Almost."
  const wideSecond = {
    rank: 2,
    totalRacers: 5,
    standings: [
      { rank: 1, isPlayer: false, finished: true, finishTime: 60.0, gapToLeader: 0 },
      { rank: 2, isPlayer: true, finished: true, finishTime: 65.2, gapToLeader: 5.2 },
    ],
    stats: { collisions: 1, recoveries: 0, boostActivations: 2 },
  };
  for (const c of sweepRngSamples(wideSecond)) {
    assert.equal(c.category, 'almost');
    assert.notEqual(c.text, 'SO CLOSE!');
    assert.notEqual(c.text, 'Almost had it. Almost.');
  }

  // 7. 1st place dominant victory (4.5s lead, clean) -> dominant praise & special override
  const dominantFirst = {
    rank: 1,
    totalRacers: 5,
    standings: [
      { rank: 1, isPlayer: true, finished: true, finishTime: 55.0, gapToLeader: 0 },
      { rank: 2, isPlayer: false, finished: true, finishTime: 59.5, gapToLeader: 4.5 },
    ],
    stats: { collisions: 0, recoveries: 0, boostActivations: 3 },
  };
  assert.equal(selectResultCommentary(dominantFirst, { rng: () => 0.1 }).text, 'You own this track. Nobody came close.');
  let domCall = 0;
  assert.equal(
    selectResultCommentary(dominantFirst, { rng: () => (domCall++ === 0 ? 0.9 : 0.0) }).text,
    'LEGENDARY!',
  );

  // 8. Consecutive-race message avoidance across special & normal selections
  const firstPick = selectResultCommentary(closeFourth, { rng: () => 0.5 });
  const secondPick = selectResultCommentary(closeFourth, { lastMessage: firstPick.text, rng: () => 0.5 });
  assert.notEqual(secondPick.text, firstPick.text, 'Consecutive selection must skip lastMessage');

  // 9 & 10. Missing / incomplete telemetry & valid fallback behavior
  for (const broken of [null, undefined, {}, { rank: NaN }, { rank: 4, standings: null, stats: null }, { rank: 2, standings: [{ isPlayer: true }] }]) {
    const res = selectResultCommentary(broken, { rng: () => 0.5 });
    assert.ok(res && typeof res.text === 'string' && res.text.length > 0, 'Incomplete telemetry must still return valid commentary');
    assert.ok(RESULT_COMMENTARY[res.category].includes(res.text), `Fallback text "${res.text}" must come from category ${res.category}`);
  }
});

console.log(`\n${passed} / ${passed} Stage 9 / 4.5.3 / 4.8.5 / Results Personality tests passed.`);

