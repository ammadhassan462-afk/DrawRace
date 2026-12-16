import { CONFIG } from './config.js';

export const LAP_COUNT_OPTIONS = Object.freeze([1, 3, 5]);

/**
 * Normalize a race lap count selection to one of the supported options (1, 3, or 5).
 * Defaults safely to CONFIG.totalLaps (3) for invalid or omitted values.
 * @param {number | string | null | undefined} value
 * @returns {1 | 3 | 5}
 */
export function normalizeLapCount(value) {
  const n = Number(value);
  return n === 1 || n === 3 || n === 5 ? n : CONFIG.totalLaps;
}

const BOT_NAMES = ['Red Rival', 'Gold Rival', 'Green Rival', 'White Rival'];
const PLACE_LABELS = ['1st PLACE!', '2nd PLACE!', '3rd PLACE!', '4th PLACE', '5th PLACE'];

function formatDifficultyLabel(diffKey) {
  const cfg = CONFIG.bots.difficulties && CONFIG.bots.difficulties[diffKey];
  if (cfg && cfg.label) return cfg.label;
  return 'Medium';
}

function formatPersonalityLabel(persKey) {
  const cfg = CONFIG.bots.personalities && CONFIG.bots.personalities[persKey];
  if (cfg && cfg.label) return cfg.label;
  return '';
}

/**
 * Format elapsed seconds as mm:ss.xx (deterministic, zero locale dependency).
 * @param {number} totalSeconds
 * @returns {string}
 */
export function formatRaceTime(totalSeconds) {
  const safe = Math.max(0, Number.isFinite(totalSeconds) ? totalSeconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const hundredths = Math.floor((safe * 100) % 100);
  return (
    String(mins).padStart(2, '0') +
    ':' +
    String(secs).padStart(2, '0') +
    '.' +
    String(hundredths).padStart(2, '0')
  );
}

/**
 * Format time gap to leader (+0.84s or +1:02.15).
 * @param {number} gapSeconds
 * @returns {string}
 */
export function formatTimeGap(gapSeconds) {
  const safe = Math.max(0, Number.isFinite(gapSeconds) ? gapSeconds : 0);
  if (safe < 60) {
    return `+${safe.toFixed(2)}s`;
  }
  return `+${formatRaceTime(safe)}`;
}

/**
 * Stage 9: Pure, deterministic race completion, lap timing, standings, and stats tracker.
 * Pre-allocates racer slots once so per-frame updates perform zero heap allocations.
 */
export class RaceTracker {
  /**
   * @param {number} [totalLaps=CONFIG.totalLaps]
   * @param {number} [botCount=CONFIG.bots.count]
   */
  constructor(totalLaps = CONFIG.totalLaps, botCount = CONFIG.bots.count) {
    this.totalLaps = totalLaps;
    this.botCount = botCount;
    this.difficulty = CONFIG.bots.defaultDifficulty || 'medium';
    this.raceElapsed = 0;
    this.nextFinishOrder = 1;
    this.playerFinished = false;
    this.allFinished = false;

    // Player performance counters (strictly measured, zero invented values)
    this.playerLapTimes = [];
    this.playerLastLapMark = 0;
    this.playerCompletedLaps = 0;
    this.playerBoostTime = 0;
    this.playerBoostActivations = 0;
    this.playerRecoveries = 0;
    this.playerCollisions = 0;

    // Pre-allocated racer entries (index 0 = player, 1..botCount = bots)
    this.racers = [];
    this.racers.push({
      id: 'player',
      name: 'You',
      personalityLabel: '',
      colorCss: `#${CONFIG.world.playerCarColor.toString(16).padStart(6, '0')}`,
      isPlayer: true,
      botIndex: -1,
      progress: 0,
      completedLaps: 0,
      finished: false,
      finishOrder: 0,
      finishTime: null,
    });
    for (let i = 0; i < botCount; i += 1) {
      const hex = CONFIG.bots.colors[i % CONFIG.bots.colors.length];
      this.racers.push({
        id: `bot-${i}`,
        name: BOT_NAMES[i % BOT_NAMES.length],
        personalityLabel: '',
        colorCss: `#${hex.toString(16).padStart(6, '0')}`,
        isPlayer: false,
        botIndex: i,
        progress: 0,
        completedLaps: 0,
        finished: false,
        finishOrder: 0,
        finishTime: null,
      });
    }

    // Pre-allocated sorted standings view & step result (zero per-frame allocations)
    this._sorted = this.racers.slice();
    this._stepResult = { playerJustFinished: false, anyBotJustFinished: false };
    this._needsSort = true;
  }

  /**
   * Reset all race completion state, lap timings, and statistics for a fresh race.
   * @param {string} difficulty
   * @param {Array<{ personality?: string, colorCss?: string, progress?: number }>} [bots]
   */
  reset(difficulty, bots = []) {
    this.difficulty = difficulty || CONFIG.bots.defaultDifficulty || 'medium';
    this.raceElapsed = 0;
    this.nextFinishOrder = 1;
    this.playerFinished = false;
    this.allFinished = false;

    this.playerLapTimes.length = 0;
    this.playerLastLapMark = 0;
    this.playerCompletedLaps = 0;
    this.playerBoostTime = 0;
    this.playerBoostActivations = 0;
    this.playerRecoveries = 0;
    this.playerCollisions = 0;

    for (let i = 0; i < this.racers.length; i += 1) {
      const r = this.racers[i];
      r.progress = 0;
      r.completedLaps = 0;
      r.finished = false;
      r.finishOrder = 0;
      r.finishTime = null;
      if (!r.isPlayer && bots[r.botIndex]) {
        const b = bots[r.botIndex];
        r.personalityLabel = formatPersonalityLabel(b.personality);
        if (b.colorCss) r.colorCss = b.colorCss;
        r.progress = b.progress || 0;
      }
      this._sorted[i] = r;
    }
    this._needsSort = true;
  }

  /**
   * Record a verified player collision event (called once per cooldown-gated contact).
   */
  recordPlayerCollision() {
    if (this.playerFinished) return;
    this.playerCollisions += 1;
  }

  /**
   * Advance race clock, lap splits, boost time, and check valid finish transitions for player & bots.
   * Zero per-frame heap allocations (except recording up to `totalLaps` numeric lap splits once per lap).
   *
   * @param {number} dt
   * @param {object} player
   * @param {Array<object>} bots
   * @param {boolean} [isActiveRace=true]
   * @returns {{ playerJustFinished: boolean, anyBotJustFinished: boolean }}
   */
  update(dt, player, bots, isActiveRace = true) {
    let playerJustFinished = false;
    let anyBotJustFinished = false;

    if (dt > 0) {
      this.raceElapsed += dt;
    }

    // 1. Update player tracking (frozen once player finishes)
    const pSlot = this.racers[0];
    if (!this.playerFinished && isActiveRace) {
      pSlot.progress = player.progress;

      if (dt > 0 && (player.boostTimer || 0) > 0) {
        this.playerBoostTime += dt;
      }
      this.playerBoostActivations = player.boostTriggerCount || 0;
      this.playerRecoveries = player.recoveryCount || 0;

      // Lap completion validation: strictly monotonic +1 lap at a time, never wrong-way
      const flooredLap = Math.floor(player.progress);
      if (
        !player.isWrongWay &&
        flooredLap === this.playerCompletedLaps + 1 &&
        flooredLap <= this.totalLaps
      ) {
        const lapDur = Math.max(0.01, this.raceElapsed - this.playerLastLapMark);
        this.playerLapTimes.push(lapDur);
        this.playerLastLapMark = this.raceElapsed;
        this.playerCompletedLaps = flooredLap;
        pSlot.completedLaps = flooredLap;

        // Valid race completion: reached totalLaps legitimately, triggers strictly once
        if (this.playerCompletedLaps >= this.totalLaps) {
          this.playerFinished = true;
          pSlot.finished = true;
          pSlot.finishOrder = this.nextFinishOrder;
          this.nextFinishOrder += 1;
          pSlot.finishTime = this.raceElapsed;
          pSlot.progress = this.totalLaps;
          playerJustFinished = true;
        }
      }
    }

    // 2. Update AI bots (bots can finish before OR after the player; once finished, lock rank & time)
    for (let i = 0; i < bots.length && i < this.botCount; i += 1) {
      const bot = bots[i];
      const bSlot = this.racers[i + 1];
      if (bSlot.finished) {
        bot.finished = true;
        continue;
      }

      bSlot.progress = bot.progress;
      const botLaps = Math.max(0, Math.min(this.totalLaps, Math.floor(bot.progress)));
      bSlot.completedLaps = botLaps;

      if (bot.progress >= this.totalLaps) {
        bSlot.finished = true;
        bSlot.completedLaps = this.totalLaps;
        bSlot.finishOrder = this.nextFinishOrder;
        this.nextFinishOrder += 1;
        bSlot.finishTime = this.raceElapsed;
        bSlot.progress = this.totalLaps;
        bot.finished = true;
        anyBotJustFinished = true;
      }
    }

    // Check if all racers have finished
    let finishedCount = 0;
    for (let i = 0; i < this.racers.length; i += 1) {
      if (this.racers[i].finished) finishedCount += 1;
    }
    this.allFinished = finishedCount === this.racers.length;

    this._sortStandingsInPlace();
    this._needsSort = false;

    this._stepResult.playerJustFinished = playerJustFinished;
    this._stepResult.anyBotJustFinished = anyBotJustFinished;
    return this._stepResult;
  }

  /**
   * In-place insertion sort on `_sorted`:
   * 1. Finished racers ALWAYS rank ahead of unfinished racers, ordered by finishOrder ascending.
   * 2. Unfinished racers rank by progress descending.
   */
  _sortStandingsInPlace() {
    const arr = this._sorted;
    const n = arr.length;
    for (let i = 1; i < n; i += 1) {
      const cur = arr[i];
      let j = i - 1;
      while (j >= 0 && this._ranksAhead(cur, arr[j])) {
        arr[j + 1] = arr[j];
        j -= 1;
      }
      arr[j + 1] = cur;
    }
  }

  _ranksAhead(a, b) {
    if (a.finished && b.finished) return a.finishOrder < b.finishOrder;
    if (a.finished !== b.finished) return a.finished;
    return a.progress > b.progress;
  }

  /**
   * Return player's current 1-based rank (1..5), respecting locked finish positions.
   */
  getPlayerRank() {
    if (this._needsSort) {
      this._sortStandingsInPlace();
      this._needsSort = false;
    }
    for (let i = 0; i < this._sorted.length; i += 1) {
      if (this._sorted[i].isPlayer) return i + 1;
    }
    return this._sorted.length;
  }

  /**
   * Build a clean snapshot of final race results & measured performance stats for the Results UI.
   * Called ONLY on finish / bot-finish updates (not per-frame).
   */
  buildResultsSnapshot() {
    this._sortStandingsInPlace();
    const pSlot = this.racers[0];
    const rank = this.getPlayerRank();
    const leader = this._sorted[0];
    const leaderTime = leader && leader.finished ? leader.finishTime : null;

    const standings = this._sorted.map((r, idx) => ({
      rank: idx + 1,
      id: r.id,
      name: r.name,
      personalityLabel: r.personalityLabel,
      colorCss: r.colorCss,
      isPlayer: r.isPlayer,
      finished: r.finished,
      completedLaps: r.completedLaps,
      totalLaps: this.totalLaps,
      finishTime: r.finishTime,
      gapToLeader:
        r.finished && leaderTime !== null && idx > 0
          ? Math.max(0, r.finishTime - leaderTime)
          : 0,
    }));

    const lapTimes = this.playerLapTimes.slice();
    let bestLap = null;
    let avgLap = null;
    if (lapTimes.length > 0) {
      let sum = 0;
      let best = Infinity;
      for (let i = 0; i < lapTimes.length; i += 1) {
        sum += lapTimes[i];
        if (lapTimes[i] < best) best = lapTimes[i];
      }
      bestLap = best;
      avgLap = sum / lapTimes.length;
    }

    const status = rank === 1 ? 'WIN' : rank <= 3 ? 'PODIUM' : 'FINISHED';
    const placeLabel = PLACE_LABELS[Math.min(rank - 1, PLACE_LABELS.length - 1)];

    return {
      rank,
      totalRacers: this.racers.length,
      status,
      placeLabel,
      difficulty: this.difficulty,
      difficultyLabel: formatDifficultyLabel(this.difficulty),
      totalTime: pSlot.finishTime !== null ? pSlot.finishTime : this.raceElapsed,
      allFinished: this.allFinished,
      standings,
      stats: {
        lapTimes,
        bestLap,
        avgLap,
        boostActivations: this.playerBoostActivations,
        boostTime: this.playerBoostTime,
        recoveries: this.playerRecoveries,
        collisions: this.playerCollisions,
      },
    };
  }
}

export const RESULT_COMMENTARY = Object.freeze({
  champion: Object.freeze([
    'LEGENDARY!',
    'You own this track. Nobody came close.',
    'Absolutely demolished them!',
    'Champion. Go enjoy your glory.',
    'The track belongs to you!',
  ]),
  almost: Object.freeze([
    'SO CLOSE!',
    'Almost had it. Almost.',
    'Silver looks good on you. Shame about the gold.',
    'One more push next time!',
    'The winner got lucky. Maybe.',
  ]),
  cheeky: Object.freeze([
    'BARELY SURVIVED!',
    "A podium is a podium. Don't get comfortable.",
    'You made it. Somehow.',
    "At least you weren't last.",
    'Not bad. Not impressive either.',
  ]),
  roast: Object.freeze([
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
  ]),
});

const ROAST_MILD_CLOSE = Object.freeze([
  'Congratulations! You lost with confidence.',
  'Did you forget which pedal is GAS?',
  "The finish line was waiting. You weren't.",
  'Were you racing or sightseeing?',
]);

const ROAST_CLEAN_LAST = Object.freeze([
  'You just invented a new position: absolutely last.',
  'Congratulations! You lost with confidence.',
  'Even the AI feels sorry for you.',
  'Were you racing or sightseeing?',
  "The competition wasn't even trying.",
]);

const ROAST_MEDIUM = Object.freeze([
  'Even the AI feels sorry for you.',
  'Your car deserves a better driver.',
  'Congratulations! You lost with confidence.',
  "The competition wasn't even trying.",
  'Were you racing or sightseeing?',
  "The finish line was waiting. You weren't.",
  'Did you stop for lunch halfway through?',
  'Your car deserves compensation for this performance.',
  'Did you forget which pedal is GAS?',
]);

const ROAST_HARSH = Object.freeze([
  'LEARN TO DRIVE, MAN!',
  "Maybe racing isn't your calling.",
  "That wasn't a race. That was a public apology.",
  'My grandmother drives faster than that.',
  'My son could play better than you, kid.',
  'Your car deserves compensation for this performance.',
  'Did you stop for lunch halfway through?',
]);

const ROAST_HARSH_LAST = Object.freeze([
  ...ROAST_HARSH,
  'You just invented a new position: absolutely last.',
]);

const ALMOST_CLOSE = Object.freeze([
  'SO CLOSE!',
  'Almost had it. Almost.',
  'One more push next time!',
  'The winner got lucky. Maybe.',
]);

const ALMOST_WIDE_GAP = Object.freeze([
  'Silver looks good on you. Shame about the gold.',
  'One more push next time!',
  'The winner got lucky. Maybe.',
]);

const CHAMPION_DOMINANT = Object.freeze([
  'LEGENDARY!',
  'You own this track. Nobody came close.',
  'Absolutely demolished them!',
]);

function pickNonRepeating(pool, lastMessage, rng) {
  if (!pool || pool.length === 0) return '';
  if (pool.length === 1) return pool[0];
  let candidates = pool;
  if (lastMessage) {
    const filtered = pool.filter((msg) => msg !== lastMessage);
    if (filtered.length > 0) candidates = filtered;
  }
  const idx = Math.min(candidates.length - 1, Math.floor(rng() * candidates.length));
  return candidates[idx];
}

function getFiniteGap(playerRow, targetRow) {
  if (!playerRow || !targetRow) return null;
  if (Number.isFinite(playerRow.finishTime) && Number.isFinite(targetRow.finishTime)) {
    return Math.max(0, playerRow.finishTime - targetRow.finishTime);
  }
  if (Number.isFinite(playerRow.gapToLeader) && Number.isFinite(targetRow.gapToLeader)) {
    return Math.max(0, playerRow.gapToLeader - targetRow.gapToLeader);
  }
  return null;
}

/**
 * Select a position-aware, telemetry-sensitive, non-repeating arcade commentary stamp.
 * Pure & decoupled from DOM rendering so it can be called strictly once per completed race
 * and unit-tested deterministically via `options.rng`.
 *
 * @param {object | null | undefined} result
 * @param {{ lastMessage?: string | null, rng?: () => number }} [options]
 * @returns {{ category: 'champion' | 'almost' | 'cheeky' | 'roast', text: string, isSpecial: boolean }}
 */
export function selectResultCommentary(result, options = {}) {
  const rawRank = Number(result && result.rank);
  const rank = Number.isFinite(rawRank) && rawRank >= 1 ? Math.round(rawRank) : 5;
  const totalRacersRaw = Number(result && result.totalRacers);
  const totalRacers = Number.isFinite(totalRacersRaw) && totalRacersRaw >= 2 ? Math.round(totalRacersRaw) : 5;
  const lastMessage = options.lastMessage || '';
  const rng = typeof options.rng === 'function' ? options.rng : Math.random;

  const category =
    rank === 1 ? 'champion' : rank === 2 ? 'almost' : rank === 3 ? 'cheeky' : 'roast';

  const standings = Array.isArray(result && result.standings) ? result.standings : [];
  const playerIdx = standings.findIndex((r) => r && r.isPlayer);
  const playerRow = playerIdx >= 0 ? standings[playerIdx] : null;
  const leaderRow = standings.length > 0 ? standings[0] : null;
  const prevRow = playerIdx > 0 ? standings[playerIdx - 1] : null;
  const secondRow = standings.length > 1 ? standings[1] : null;

  const playerGap =
    playerRow && Number.isFinite(playerRow.gapToLeader)
      ? Math.max(0, playerRow.gapToLeader)
      : getFiniteGap(playerRow, leaderRow);
  const gapToPrev = getFiniteGap(playerRow, prevRow);
  const secondGap =
    secondRow && (secondRow.finished || Number.isFinite(secondRow.gapToLeader)) && Number.isFinite(secondRow.gapToLeader)
      ? Math.max(0, secondRow.gapToLeader)
      : null;

  const hasStats = Boolean(result && result.stats && typeof result.stats === 'object');
  const stats = hasStats ? result.stats : {};
  const collisions = Number.isFinite(stats.collisions) ? stats.collisions : 0;
  const recoveries = Number.isFinite(stats.recoveries) ? stats.recoveries : 0;
  const boostActivations = Number.isFinite(stats.boostActivations) ? stats.boostActivations : 0;

  const isLast = rank >= totalRacers;
  const isSloppy = hasStats && (recoveries >= 2 || collisions >= 5);
  const isClean = hasStats && collisions <= 1 && recoveries === 0;
  const isNoBoostSlow = hasStats && boostActivations === 0 && playerGap !== null && playerGap >= 4.0;

  // 1. Occasional performance-based special callouts derived strictly from real race telemetry
  let specialText = null;
  if (rank === 2 && playerGap !== null && playerGap > 0 && playerGap <= 1.2) {
    specialText = 'One more second and that trophy was yours.';
  } else if (rank >= 4 && playerGap !== null && playerGap >= 6.0) {
    specialText = 'Did you stop for lunch halfway through?';
  } else if (rank >= 4 && !(rank === 4 && gapToPrev !== null && gapToPrev <= 1.2) && (isSloppy || isNoBoostSlow)) {
    specialText = 'Were you racing or sightseeing?';
  } else if (rank === 1 && ((secondGap !== null && secondGap >= 4.0) || isClean)) {
    specialText = 'You own this track. Nobody came close.';
  }

  if (specialText && specialText !== lastMessage && rng() < 0.35) {
    return { category, text: specialText, isSpecial: true };
  }

  // 2. Severity-appropriate pool selection
  let pool = RESULT_COMMENTARY[category];

  if (rank === 1) {
    if ((secondGap !== null && secondGap >= 4.0) || isClean) {
      pool = CHAMPION_DOMINANT;
    }
  } else if (rank === 2) {
    if (playerGap !== null && playerGap <= 1.2) {
      pool = ALMOST_CLOSE;
    } else if (playerGap !== null && playerGap >= 4.0) {
      pool = ALMOST_WIDE_GAP;
    }
  } else if (rank >= 4) {
    if (rank === 4 && gapToPrev !== null && gapToPrev <= 1.2 && !isSloppy) {
      // Narrowly missed podium (e.g. 0.30s behind 3rd): playful teasing, never harsh insults
      pool = ROAST_MILD_CLOSE;
    } else if (isLast && isClean && (playerGap === null || playerGap < 5.0)) {
      // Last place despite a clean race: funny, not insulting
      pool = ROAST_CLEAN_LAST;
    } else if (isSloppy || (playerGap !== null && playerGap >= 5.0) || isNoBoostSlow) {
      // Heavy collisions/recoveries or significantly behind: allow harshest roasts
      pool = isLast ? ROAST_HARSH_LAST : ROAST_HARSH;
    } else {
      // Noticeable gap without extreme sloppiness: normal cheeky roasts
      pool = ROAST_MEDIUM;
    }
  }

  return {
    category,
    text: pickNonRepeating(pool, lastMessage, rng),
    isSpecial: false,
  };
}

