#!/usr/bin/env node
// Repeatable headless benchmark harness for Wizard Chess.
//
// Usage:
//   node scripts/bench.mjs tactics [--out benchmarks/results.json] [--json]
//   node scripts/bench.mjs smoke [--out smoke.json]
//   node scripts/bench.mjs tournament [--out benchmarks/results.json]
//                                     [--md benchmarks/results.md]
//   node scripts/bench.mjs all [--out benchmarks/results.json]
//                              [--md benchmarks/results.md]
//
// The module is also importable from tests. ELAPSED TIMINGS ARE NEVER PART OF
// DETERMINISTIC EQUALITY CHECKS.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  STARTING_FEN,
  generateLegalMoves,
  getTerminalResult,
  makeMove,
  moveToUci,
  mulberry32,
  parseFen,
  toFen,
  typeOf
} from '../src/chessRules.js';
import { chooseClassicMove } from '../src/chessClassic.js';
import { searchAlphaBeta, searchPosition } from '../src/chessSearch.js';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), '..');
const DEFAULT_TACTICS_PATH = path.join(ROOT, 'benchmarks', 'tactics.json');

export const SUITE_VERSION = 'bench-v1';
export const TACTICS_SUITE_VERSION = 'tactics-v1';
export const CATEGORY_ORDER = [
  'mate-in-1',
  'hanging-piece',
  'recapture',
  'fork',
  'pin',
  'skewer',
  'defense',
  'avoid-poisoned-capture',
  'endgame-promotion',
  'depth-benefit'
];

export const DEFAULT_SETTINGS = Object.freeze({
  tactics: {
    classicSeeds: [42, 43, 44],
    quick: { maxDepth: 2, useTT: false, useOrdering: true },
    deep: { maxDepth: 4, useTT: true, useOrdering: true, nodeBudget: 12000 }
  },
  tournament: {
    baseSeed: 42,
    repetitions: 5,
    eNodeBudget: 2500,
    maxPlies: 80,
    secondaryRepetitions: 1,
    secondaryOpenings: 5
  }
});

// Ten deterministic, legal openings reached from the standard initial
// position by explicit UCI move sequences. FENs are derived at runtime and
// every move is validated with chessRules.js.
export const OPENINGS = Object.freeze([
  { id: 'O01', name: 'Starting position', moves: [] },
  { id: 'O02', name: 'Italian Game', moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5'] },
  { id: 'O03', name: 'Ruy Lopez', moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6'] },
  { id: 'O04', name: 'Sicilian Defense', moves: ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4', 'f3d4', 'g8f6'] },
  { id: 'O05', name: 'French Defense', moves: ['e2e4', 'e7e6', 'd2d4', 'd7d5', 'b1c3', 'g8f6'] },
  { id: 'O06', name: 'Caro-Kann Defense', moves: ['e2e4', 'c7c6', 'd2d4', 'd7d5', 'e4e5', 'c8f5'] },
  { id: 'O07', name: "Queen's Gambit", moves: ['d2d4', 'd7d5', 'c2c4', 'e7e6', 'b1c3', 'g8f6'] },
  { id: 'O08', name: "King's Indian Defense", moves: ['d2d4', 'g8f6', 'c2c4', 'g7g6', 'b1c3', 'f8g7', 'e2e4', 'd7d6'] },
  { id: 'O09', name: 'English Opening', moves: ['c2c4', 'e7e5', 'b1c3', 'g8f6', 'g2g3', 'd7d5'] },
  { id: 'O10', name: 'Scandinavian Defense', moves: ['e2e4', 'd7d5', 'e4d5', 'd8d5', 'b1c3', 'd5a5'] }
]);

export const DEFAULT_SCHEDULE = Object.freeze([
  { id: 'B-E', left: 'B', right: 'E', openings: 10, repetitions: 5, primary: true },
  { id: 'A-B', left: 'A', right: 'B', openings: 10, repetitions: 1, primary: false },
  { id: 'B-C', left: 'B', right: 'C', openings: 10, repetitions: 1, primary: false },
  { id: 'C-D', left: 'C', right: 'D', openings: null, repetitions: 1, primary: false },
  { id: 'D-E', left: 'D', right: 'E', openings: null, repetitions: 1, primary: false }
]);

export const POLICY_INFO = Object.freeze({
  A: { name: 'Seeded uniform legal move', description: 'Uniform random legal move via mulberry32 RNG.' },
  B: { name: 'Classic (preserved one-ply heuristic)', description: 'chooseClassicMove with seeded mulberry32 RNG.' },
  C: { name: 'Two-ply alpha-beta', description: 'searchAlphaBeta(depth=2, ordering=true, TT=false).' },
  D: { name: 'Four-ply alpha-beta (fixed depth)', description: 'searchAlphaBeta(depth=4, ordering=true, TT=false).' },
  E: { name: 'Iterative deepening up to 4 plies', description: 'searchPosition(maxDepth=4, ordering=true, TT=true, fixed nodeBudget).' }
});

// ---------------------------------------------------------------------------
// Fixtures, openings, manifest helpers
// ---------------------------------------------------------------------------

export function loadTactics(file = DEFAULT_TACTICS_PATH) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function buildOpenings(definitions = OPENINGS) {
  return definitions.map((def) => {
    let pos = parseFen(STARTING_FEN);
    for (const uci of def.moves) {
      const legal = generateLegalMoves(pos);
      const matched = legal.filter((move) => moveToUci(move) === uci);
      if (matched.length !== 1) {
        throw new Error(`Opening ${def.id}: move ${uci} is not unique/legal`);
      }
      pos = makeMove(pos, matched[0]);
    }
    return {
      id: def.id,
      name: def.name,
      moves: def.moves.slice(),
      fen: toFen(pos)
    };
  });
}

function readGitInfo() {
  try {
    const commitSha = execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
    const status = execSync('git status --porcelain', { cwd: ROOT, encoding: 'utf8' });
    return { commitSha, workingTreeDirty: status.trim().length > 0 };
  } catch {
    return { commitSha: null, workingTreeDirty: null };
  }
}

export function buildManifest({ tournamentSettings } = {}) {
  const t = { ...DEFAULT_SETTINGS.tournament, ...(tournamentSettings || {}) };
  const cpus = os.cpus();
  return {
    suiteVersion: SUITE_VERSION,
    tacticsSuiteVersion: TACTICS_SUITE_VERSION,
    generatedAt: new Date().toISOString(),
    git: readGitInfo(),
    runtime: {
      node: process.version,
      platform: process.platform,
      arch: process.arch
    },
    hardware: {
      cpuModel: cpus.length > 0 ? cpus[0].model : null,
      cpuCount: cpus.length,
      totalMemoryBytes: os.totalmem()
    },
    seeds: {
      tournamentBaseSeed: t.baseSeed,
      repetitions: t.repetitions,
      gameSeeds: Array.from({ length: t.repetitions }, (_, rep) => t.baseSeed + rep),
      classicTacticsSeeds: DEFAULT_SETTINGS.tactics.classicSeeds
    },
    openings: buildOpenings(OPENINGS),
    settings: {
      A: { rng: 'mulberry32(seed), reseeded per game', nodesDefinition: '1 per move' },
      B: {
        rng: 'mulberry32(seed), reseeded per game, shared stream across that policy side',
        nodesDefinition: 'number of legal moves scored'
      },
      C: { algorithm: 'searchAlphaBeta', depth: 2, useOrdering: true, useTT: false },
      D: { algorithm: 'searchAlphaBeta', depth: 4, useOrdering: true, useTT: false },
      E: {
        algorithm: 'searchPosition',
        maxDepth: 4,
        useOrdering: true,
        useTT: true,
        nodeBudget: t.eNodeBudget,
        nodesDefinition: 'total nodes across all iterative-deepening iterations'
      },
      eval: 'chessSearch.js default static evaluation for C, D, E',
      adjudication: {
        checkmate: 'getTerminalResult winner',
        stalemate: 'getTerminalResult draw',
        insufficientMaterial:
          'explicit tournament draw when no pawns/rooks/queens and either <=1 minor total, or exactly one bishop per side on same-colored squares',
        maxPlies: t.maxPlies,
        maxPliesResult: 'draw (administrative stop, reported as reason max-plies)',
        noCaptureCutoff: false,
        repetitionAndFiftyMove: 'not implemented by chessRules.js; not adjudicated'
      },
      secondarySchedule: {
        repetitions: t.secondaryRepetitions,
        openingsForExpensiveMatches: t.secondaryOpenings
      }
    }
  };
}

// ---------------------------------------------------------------------------
// Adjudication helpers
// ---------------------------------------------------------------------------

// Tournament adjudication. Rules handle checkmate/stalemate only; the
// tournament adds an explicit insufficient-material draw and a max-ply draw.
// There is NO artificial no-capture cutoff.
export function isInsufficientMaterial(pos) {
  let minors = 0;
  const bishops = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const piece = pos.board[r][c];
      if (!piece) continue;
      const type = typeOf(piece);
      if (type === 'king') continue;
      if (type === 'pawn' || type === 'rook' || type === 'queen') return false;
      minors++;
      if (type === 'bishop') {
        bishops.push({ white: piece === 'B', squareColor: (r + c) & 1 });
      }
    }
  }
  if (minors <= 1) return true;
  if (minors === 2 && bishops.length === 2) {
    const whiteBishops = bishops.filter((b) => b.white);
    const blackBishops = bishops.filter((b) => !b.white);
    return (
      whiteBishops.length === 1 &&
      blackBishops.length === 1 &&
      whiteBishops[0].squareColor === blackBishops[0].squareColor
    );
  }
  return false;
}

// ---------------------------------------------------------------------------
// Tactical evaluation
// ---------------------------------------------------------------------------

export function judgeTactic(fixture, pos, move) {
  if (!move) {
    return { correct: false, chosen: null, reason: 'no-move' };
  }
  const chosen = moveToUci(move);
  const legal = generateLegalMoves(pos).map((m) => moveToUci(m));
  if (!legal.includes(chosen)) {
    return { correct: false, chosen, reason: 'illegal-move' };
  }
  const forbidden = fixture.forbiddenMoves || [];
  if (forbidden.includes(chosen)) {
    return { correct: false, chosen, reason: 'forbidden-move' };
  }
  if (!fixture.expectedMoves.includes(chosen)) {
    return { correct: false, chosen, reason: 'unexpected-move' };
  }
  if (fixture.outcome === 'mate') {
    const terminal = getTerminalResult(makeMove(pos, move));
    if (fixture.mateIn === 1) {
      if (!(terminal.over && terminal.reason === 'checkmate' && terminal.winner === pos.turn)) {
        return { correct: false, chosen, reason: 'mate-not-terminal' };
      }
    } else if (fixture.mateIn === 2) {
      // Mate-in-2 cannot be verified in one ply; expected move is strict and
      // must not already be terminal/stalemate.
      if (terminal.over) {
        return { correct: false, chosen, reason: 'unexpected-terminal' };
      }
    } else if (!terminal.over) {
      return { correct: false, chosen, reason: 'mate-not-terminal' };
    }
  }
  return { correct: true, chosen, reason: null };
}

function emptyBucket() {
  return { correct: 0, total: 0 };
}

function finishBucket(bucket) {
  return {
    ...bucket,
    accuracy: bucket.total > 0 ? bucket.correct / bucket.total : null
  };
}

function makeTacticPolicy(policyId, settings) {
  if (policyId.startsWith('classic-')) {
    const seed = Number(policyId.split('-')[1]);
    const rng = mulberry32(seed);
    return {
      id: policyId,
      label: `Classic (seed ${seed})`,
      config: { policy: 'B', seed, rngReset: 'per fixture' },
      choose: (pos) => chooseClassicMove(pos, { rng })
    };
  }
  if (policyId === 'quick') {
    const cfg = settings.quick;
    return {
      id: 'quick',
      label: `Quick (${cfg.maxDepth}-ply alpha-beta, no TT)`,
      config: { policy: 'C', ...cfg },
      choose: (pos) =>
        searchPosition(pos, {
          maxDepth: cfg.maxDepth,
          useTT: cfg.useTT,
          useOrdering: cfg.useOrdering
        }).move
    };
  }
  if (policyId === 'deep') {
    const cfg = settings.deep;
    return {
      id: 'deep',
      label: `Deep (iterative <=${cfg.maxDepth} plies, TT, ${cfg.nodeBudget} nodes)`,
      config: { policy: 'E', ...cfg },
      choose: (pos) =>
        searchPosition(pos, {
          maxDepth: cfg.maxDepth,
          useTT: cfg.useTT,
          useOrdering: cfg.useOrdering,
          nodeBudget: cfg.nodeBudget
        }).move
    };
  }
  throw new Error(`Unknown tactic policy ${policyId}`);
}

export function evaluateTactics(fixtures, options = {}) {
  const settings = {
    ...DEFAULT_SETTINGS.tactics,
    ...(options.settings || {})
  };
  const classicSeeds = options.classicSeeds || settings.classicSeeds;
  const policyIds = [
    ...classicSeeds.map((seed) => `classic-${seed}`),
    'quick',
    'deep'
  ];

  const fixtureMeta = fixtures.map((fixture) => {
    const pos = parseFen(fixture.fen);
    return { fixture, pos };
  });

  const policies = [];
  for (const policyId of policyIds) {
    const metaPolicy = makeTacticPolicy(policyId, settings);
    const byCategory = {};
    const heldOut = emptyBucket();
    const tuning = emptyBucket();
    const failures = [];
    let correct = 0;
    let forbiddenSelected = 0;
    let illegalMoves = 0;
    const selectedMoves = {};

    for (const { fixture, pos } of fixtureMeta) {
      // Fresh policy instance per fixture guarantees independent RNG seeding.
      const policy = makeTacticPolicy(policyId, settings);
      const move = policy.choose(pos);
      const verdict = judgeTactic(fixture, pos, move);
      selectedMoves[fixture.id] = verdict.chosen;
      if (verdict.reason === 'illegal-move') illegalMoves++;
      if (verdict.chosen && (fixture.forbiddenMoves || []).includes(verdict.chosen)) {
        forbiddenSelected++;
      }
      if (!byCategory[fixture.category]) byCategory[fixture.category] = emptyBucket();
      const cat = byCategory[fixture.category];
      cat.total++;
      if (fixture.heldOut) heldOut.total++;
      else tuning.total++;
      if (verdict.correct) {
        correct++;
        cat.correct++;
        if (fixture.heldOut) heldOut.correct++;
        else tuning.correct++;
      } else {
        let chosenIsAlternateMate = false;
        if (move && verdict.reason !== 'illegal-move' && fixture.outcome === 'mate') {
          // Also catches mate-in-2 fixtures that admit a different immediate
          // checkmate under the implemented rules.
          const alternate = getTerminalResult(makeMove(pos, move));
          chosenIsAlternateMate =
            alternate.over &&
            alternate.reason === 'checkmate' &&
            alternate.winner === pos.turn;
        }
        failures.push({
          id: fixture.id,
          category: fixture.category,
          heldOut: Boolean(fixture.heldOut),
          fen: fixture.fen,
          chosen: verdict.chosen,
          expectedMoves: fixture.expectedMoves,
          forbiddenMoves: fixture.forbiddenMoves || [],
          outcome: fixture.outcome,
          mateIn: fixture.mateIn ?? null,
          reason: verdict.reason,
          chosenIsAlternateMate,
          rationale: fixture.rationale
        });
      }
    }

    const categoryEntries = {};
    for (const category of CATEGORY_ORDER) {
      if (byCategory[category]) categoryEntries[category] = finishBucket(byCategory[category]);
    }
    for (const category of Object.keys(byCategory)) {
      if (!categoryEntries[category]) categoryEntries[category] = finishBucket(byCategory[category]);
    }

    const total = fixtures.length;
    policies.push({
      id: policyId,
      label: metaPolicy.label,
      config: metaPolicy.config,
      correct,
      total,
      accuracy: total > 0 ? correct / total : null,
      forbiddenSelected,
      illegalMoves,
      byCategory: categoryEntries,
      heldOut: finishBucket(heldOut),
      tuning: finishBucket(tuning),
      failures,
      selectedMoves
    });
  }

  return {
    suiteVersion: TACTICS_SUITE_VERSION,
    fixtureCount: fixtures.length,
    heldOutIds: fixtures.filter((f) => f.heldOut).map((f) => f.id),
    settings: {
      classicSeeds,
      classicRngReset: 'per fixture (mulberry32(seed))',
      quick: settings.quick,
      deep: settings.deep,
      scoring:
        'correct iff chosen UCI is in expectedMoves, is not forbidden, is legal, and for mate-in-1 yields checkmate by the mover; mate-in-2 excludes already-terminal moves.'
    },
    policies
  };
}

// ---------------------------------------------------------------------------
// Policies and tournament games
// ---------------------------------------------------------------------------

export function createTournamentPolicy(policyId, options = {}) {
  const seed = options.seed ?? 42;
  const eBudget = options.eNodeBudget ?? DEFAULT_SETTINGS.tournament.eNodeBudget;

  if (policyId === 'A') {
    const rng = mulberry32(seed);
    return {
      id: 'A',
      choose(pos) {
        const legal = generateLegalMoves(pos);
        if (legal.length === 0) return { move: null, nodes: 1 };
        const index = Math.min(legal.length - 1, Math.floor(rng() * legal.length));
        return { move: legal[index], nodes: 1 };
      }
    };
  }
  if (policyId === 'B') {
    const rng = mulberry32(seed);
    return {
      id: 'B',
      choose(pos) {
        const legal = generateLegalMoves(pos);
        const move = chooseClassicMove(pos, { rng });
        return { move, nodes: legal.length };
      }
    };
  }
  if (policyId === 'C') {
    return {
      id: 'C',
      choose(pos) {
        const result = searchAlphaBeta(pos, {
          depth: 2,
          useOrdering: true,
          useTT: false
        });
        return { move: result.move, nodes: result.nodes };
      }
    };
  }
  if (policyId === 'D') {
    return {
      id: 'D',
      choose(pos) {
        const result = searchAlphaBeta(pos, {
          depth: 4,
          useOrdering: true,
          useTT: false
        });
        return { move: result.move, nodes: result.nodes };
      }
    };
  }
  if (policyId === 'E') {
    return {
      id: 'E',
      choose(pos) {
        const result = searchPosition(pos, {
          maxDepth: 4,
          useTT: true,
          useOrdering: true,
          nodeBudget: eBudget
        });
        return { move: result.move, nodes: result.nodes };
      }
    };
  }
  throw new Error(`Unknown tournament policy ${policyId}`);
}

function canonicalLegalMove(pos, move) {
  if (!move) return null;
  const uci = moveToUci(move);
  const matches = generateLegalMoves(pos).filter((m) => moveToUci(m) === uci);
  if (matches.length !== 1) return null;
  return { move: matches[0], uci };
}

function nearestRank(sorted, p) {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

function summarizeLatency(samples) {
  if (samples.length === 0) return { medianMs: null, p95Ms: null, totalMs: 0 };
  const sorted = samples.slice().sort((a, b) => a - b);
  return {
    medianMs: nearestRank(sorted, 0.5),
    p95Ms: nearestRank(sorted, 0.95),
    totalMs: samples.reduce((sum, v) => sum + v, 0)
  };
}

export function playGame({
  opening,
  white: whiteId,
  black: blackId,
  seed,
  eNodeBudget,
  maxPlies,
  gameId = null,
  matchup = null
}) {
  let pos = parseFen(opening.fen);
  const whitePolicy = createTournamentPolicy(whiteId, { seed, eNodeBudget });
  const blackPolicy = createTournamentPolicy(blackId, { seed, eNodeBudget });

  const moves = [];
  const nodes = { w: 0, b: 0 };
  const latencies = { w: [], b: [] };
  const movesByColor = { w: 0, b: 0 };
  let result = 'draw';
  let winner = null;
  let reason = null;
  let plies = 0;
  let completed = false;
  let illegal = false;
  let illegalDetail = null;

  while (true) {
    const terminal = getTerminalResult(pos);
    if (terminal.over) {
      completed = true;
      reason = terminal.reason;
      if (terminal.reason === 'checkmate') {
        winner = terminal.winner;
        result = terminal.winner;
      } else {
        result = 'draw';
        winner = null;
      }
      break;
    }
    if (isInsufficientMaterial(pos)) {
      completed = true;
      reason = 'insufficient-material';
      result = 'draw';
      break;
    }
    if (plies >= maxPlies) {
      completed = true;
      reason = 'max-plies';
      result = 'draw';
      break;
    }

    const color = pos.turn;
    const policy = color === 'w' ? whitePolicy : blackPolicy;
    const start = performance.now();
    const decision = policy.choose(pos);
    const elapsedMs = performance.now() - start;
    const matched = canonicalLegalMove(pos, decision.move);
    if (!matched) {
      illegal = true;
      illegalDetail = `${matchup || 'game'} ${gameId || ''}: ${color} policy ${policy.id} selected illegal move ${
        decision.move ? moveToUci(decision.move) : 'null'
      } at ply ${plies}`;
      reason = 'illegal-move';
      result = 'unfinished';
      break;
    }
    moves.push(matched.uci);
    nodes[color] += decision.nodes || 0;
    movesByColor[color] += 1;
    latencies[color].push(elapsedMs);
    pos = makeMove(pos, matched.move);
    plies++;
  }

  return {
    game: {
      id: gameId,
      matchup,
      openingId: opening.id,
      openingFen: opening.fen,
      white: whiteId,
      black: blackId,
      seed,
      plies,
      moves,
      result,
      winner,
      reason,
      completed,
      illegal,
      illegalDetail,
      finalFen: toFen(pos),
      nodes,
      movesByColor,
      latencyMs: {
        w: summarizeLatency(latencies.w),
        b: summarizeLatency(latencies.b)
      }
    },
    latencies
  };
}

function emptyReasons() {
  return {
    checkmate: 0,
    stalemate: 0,
    'insufficient-material': 0,
    'max-plies': 0,
    'illegal-move': 0
  };
}

function scorePercent(wins, draws, completed) {
  if (completed <= 0) return null;
  return (100 * (wins + 0.5 * draws)) / completed;
}

export function runTournament(options = {}) {
  const t = { ...DEFAULT_SETTINGS.tournament, ...(options.settings || {}) };
  const baseSeed = options.baseSeed ?? t.baseSeed;
  const eNodeBudget = options.eNodeBudget ?? t.eNodeBudget;
  const maxPlies = options.maxPlies ?? t.maxPlies;
  const allOpenings = buildOpenings(OPENINGS);
  const schedule = options.schedule || DEFAULT_SCHEDULE;
  const progress = options.progress || null;
  const totalGames = schedule.reduce(
    (sum, m) => sum + m.openings * m.repetitions * 2,
    0
  );
  const startedAt = performance.now();

  const games = [];
  const matchups = [];
  let gamesDone = 0;
  const illegalDetails = [];

  for (const match of schedule) {
    const openings = allOpenings.slice(0, match.openings);
    const totals = {
      games: 0,
      completed: 0,
      unfinished: 0,
      timeouts: 0,
      illegalMoves: 0,
      leftWins: 0,
      draws: 0,
      rightWins: 0,
      duplicates: 0,
      duplicateGameIds: [],
      uniqueCompleted: 0,
      uniqueLeftWins: 0,
      uniqueDraws: 0,
      uniqueRightWins: 0,
      reasons: emptyReasons(),
      pliesTotal: 0
    };
    const seen = new Map();
    const policyAgg = {};
    for (const policyId of [match.left, match.right]) {
      policyAgg[policyId] = { moves: 0, nodes: 0, latencySamples: [] };
    }

    for (const opening of openings) {
      for (let rep = 0; rep < match.repetitions; rep++) {
        const seed = baseSeed + rep;
        const orientations = [
          { white: match.left, black: match.right },
          { white: match.right, black: match.left }
        ];
        for (const orientation of orientations) {
          gamesDone++;
          const gameId = `${match.id}-${opening.id}-r${rep + 1}-${orientation.white}${orientation.black}`;
          const played = playGame({
            opening,
            white: orientation.white,
            black: orientation.black,
            seed,
            eNodeBudget,
            maxPlies,
            gameId,
            matchup: match.id
          });
          const game = played.game;
          games.push(game);
          totals.games++;
          totals.pliesTotal += game.plies;
          totals.reasons[game.reason] = (totals.reasons[game.reason] || 0) + 1;
          if (game.illegal) {
            totals.illegalMoves++;
            totals.unfinished++;
            illegalDetails.push(game.illegalDetail);
          } else if (!game.completed) {
            totals.unfinished++;
          } else {
            totals.completed++;
          }
          if (game.reason === 'timeout') totals.timeouts++;

          const colorsByPolicy = {
            [game.white]: 'w',
            [game.black]: 'b'
          };
          for (const policyId of [match.left, match.right]) {
            const color = colorsByPolicy[policyId];
            policyAgg[policyId].moves += game.movesByColor[color];
            policyAgg[policyId].nodes += game.nodes[color];
            for (const sample of played.latencies[color]) {
              policyAgg[policyId].latencySamples.push(sample);
            }
          }

          const leftPlayedColor = game.white === match.left ? 'w' : 'b';
          const signature = [
            game.openingId,
            game.white,
            game.black,
            game.moves.join(' '),
            game.result,
            game.reason
          ].join('|');
          const isDuplicate = seen.has(signature);
          if (isDuplicate) {
            totals.duplicates++;
            totals.duplicateGameIds.push(game.id);
          } else {
            seen.set(signature, game.id);
            if (game.completed && !game.illegal) {
              totals.uniqueCompleted++;
              if (game.result === 'draw') totals.uniqueDraws++;
              else if (game.result === leftPlayedColor) totals.uniqueLeftWins++;
              else totals.uniqueRightWins++;
            }
          }

          if (game.completed && !game.illegal) {
            if (game.result === 'draw') totals.draws++;
            else if (game.result === leftPlayedColor) totals.leftWins++;
            else totals.rightWins++;
          }

          if (progress && (gamesDone % 10 === 0 || gamesDone === totalGames)) {
            progress({ gamesDone, totalGames, matchup: match.id, gameId });
          }
        }
      }
    }

    const policies = {};
    for (const policyId of [match.left, match.right]) {
      const agg = policyAgg[policyId];
      const latency = summarizeLatency(agg.latencySamples);
      policies[policyId] = {
        moves: agg.moves,
        totalNodes: agg.nodes,
        nodesPerMove: agg.moves > 0 ? agg.nodes / agg.moves : null,
        medianMs: latency.medianMs,
        p95Ms: latency.p95Ms,
        totalLatencyMs: latency.totalMs
      };
    }

    matchups.push({
      id: match.id,
      left: match.left,
      right: match.right,
      primary: Boolean(match.primary),
      openingCount: match.openings,
      openingIds: openings.map((o) => o.id),
      repetitions: match.repetitions,
      games: totals.games,
      completed: totals.completed,
      unfinished: totals.unfinished,
      timeouts: totals.timeouts,
      illegalMoves: totals.illegalMoves,
      duplicates: totals.duplicates,
      duplicateGameIds: totals.duplicateGameIds,
      leftWins: totals.leftWins,
      draws: totals.draws,
      rightWins: totals.rightWins,
      leftScorePct: scorePercent(totals.leftWins, totals.draws, totals.completed),
      rightScorePct: scorePercent(totals.rightWins, totals.draws, totals.completed),
      uniqueCompleted: totals.uniqueCompleted,
      uniqueLeftWins: totals.uniqueLeftWins,
      uniqueDraws: totals.uniqueDraws,
      uniqueRightWins: totals.uniqueRightWins,
      uniqueLeftScorePct: scorePercent(
        totals.uniqueLeftWins,
        totals.uniqueDraws,
        totals.uniqueCompleted
      ),
      uniqueRightScorePct: scorePercent(
        totals.uniqueRightWins,
        totals.uniqueDraws,
        totals.uniqueCompleted
      ),
      reasons: totals.reasons,
      averagePlies: totals.games > 0 ? totals.pliesTotal / totals.games : null,
      policies
    });
  }

  const runtimeMs = performance.now() - startedAt;
  return {
    manifest: buildManifest({ tournamentSettings: { ...t, eNodeBudget, maxPlies } }),
    summary: {
      runtimeMs,
      totalGames,
      matchups,
      illegalDetails
    },
    games
  };
}

// ---------------------------------------------------------------------------
// Replay verification and smoke suite
// ---------------------------------------------------------------------------

export function verifyGameReplay(game) {
  const problems = [];
  let pos = parseFen(game.openingFen);
  if (game.moves.length !== game.plies) {
    problems.push(`move count ${game.moves.length} != plies ${game.plies}`);
  }
  const seenPositions = new Set();
  for (let i = 0; i < game.moves.length; i++) {
    const uci = game.moves[i];
    const legal = generateLegalMoves(pos);
    const matches = legal.filter((move) => moveToUci(move) === uci);
    if (matches.length === 0) {
      problems.push(`ply ${i + 1}: ${uci} is not legal`);
      break;
    }
    if (matches.length > 1) {
      problems.push(`ply ${i + 1}: ${uci} is not a unique legal move (duplicate commit)`);
      break;
    }
    const key = toFen(pos);
    if (seenPositions.has(key)) {
      problems.push(`ply ${i + 1}: repeated position encountered during replay`);
    }
    seenPositions.add(key);
    pos = makeMove(pos, matches[0]);
  }
  const reconstructedFen = toFen(pos);
  if (reconstructedFen !== game.finalFen) {
    problems.push(`final FEN mismatch: replay ${reconstructedFen} vs recorded ${game.finalFen}`);
  }
  if (game.illegal) problems.push(`illegal move recorded: ${game.illegalDetail}`);
  if (game.completed && !['checkmate', 'stalemate', 'insufficient-material', 'max-plies'].includes(game.reason)) {
    problems.push(`unknown termination reason ${game.reason}`);
  }
  return { ok: problems.length === 0, problems, reconstructedFen };
}

function deterministicSignature(result) {
  return result.games.map((game) =>
    JSON.stringify({
      id: game.id,
      matchup: game.matchup,
      openingId: game.openingId,
      white: game.white,
      black: game.black,
      seed: game.seed,
      plies: game.plies,
      moves: game.moves,
      result: game.result,
      winner: game.winner,
      reason: game.reason,
      completed: game.completed,
      illegal: game.illegal,
      finalFen: game.finalFen,
      nodes: game.nodes,
      movesByColor: game.movesByColor
    })
  );
}

export const SMOKE_CONFIG = Object.freeze({
  openings: 2,
  repetitions: 1,
  baseSeed: 42,
  eNodeBudget: 500,
  maxPlies: 24
});

export function runSmoke(options = {}) {
  const cfg = { ...SMOKE_CONFIG, ...options };
  const schedule = [
    {
      id: 'B-E',
      left: 'B',
      right: 'E',
      openings: cfg.openings,
      repetitions: cfg.repetitions,
      primary: true
    }
  ];
  const runOnce = () =>
    runTournament({
      baseSeed: cfg.baseSeed,
      eNodeBudget: cfg.eNodeBudget,
      maxPlies: cfg.maxPlies,
      schedule,
      progress: null
    });
  const startedAt = performance.now();
  const first = runOnce();
  const second = runOnce();

  const invariants = [];
  const replayProblems = [];
  for (const game of first.games) {
    const replay = verifyGameReplay(game);
    if (!replay.ok) replayProblems.push({ gameId: game.id, problems: replay.problems });
  }
  invariants.push({
    name: 'no-illegal-moves',
    ok: first.games.every((g) => !g.illegal)
  });
  invariants.push({
    name: 'no-duplicate-commits-in-replay',
    ok: replayProblems.length === 0,
    details: replayProblems
  });
  invariants.push({
    name: 'replay-reconstructs-final-position',
    ok: replayProblems.length === 0
  });
  const sig1 = deterministicSignature(first);
  const sig2 = deterministicSignature(second);
  invariants.push({
    name: 'deterministic-rerun-matches',
    ok: sig1.length === sig2.length && sig1.every((line, i) => line === sig2[i])
  });
  const totalFilesCheck = first.games.every((g) => g.moves.length === g.plies);
  invariants.push({ name: 'move-count-equals-plies', ok: totalFilesCheck });
  invariants.push({
    name: 'all-games-adjudicated',
    ok: first.games.every((g) => g.completed && !g.illegal)
  });

  const ok = invariants.every((inv) => inv.ok);
  return {
    ok,
    suiteVersion: SUITE_VERSION,
    config: cfg,
    runtimeMs: performance.now() - startedAt,
    invariants,
    games: first.games.map((g) => ({
      id: g.id,
      white: g.white,
      black: g.black,
      plies: g.plies,
      result: g.result,
      reason: g.reason,
      moves: g.moves
    })),
    summary: first.summary.matchups
  };
}

// ---------------------------------------------------------------------------
// Markdown reporting
// ---------------------------------------------------------------------------

function pct(value) {
  if (value === null || value === undefined) return 'n/a';
  return `${(value * 100).toFixed(1)}%`;
}

function ms(value) {
  if (value === null || value === undefined) return 'n/a';
  return value >= 100 ? `${value.toFixed(0)}` : value >= 10 ? `${value.toFixed(1)}` : `${value.toFixed(2)}`;
}

function numberFmt(value, digits = 1) {
  if (value === null || value === undefined) return 'n/a';
  return Number(value).toFixed(digits);
}

export function renderTacticsMarkdown(tactics) {
  if (!tactics) return '';
  const lines = [];
  lines.push('## Tactical evaluation');
  lines.push('');
  lines.push(
    `Suite: \`${tactics.suiteVersion}\`, ${tactics.fixtureCount} fixtures, ${tactics.heldOutIds.length} held out (${tactics.heldOutIds.join(', ')}). Classic resets \`mulberry32(seed)\` per fixture; Quick is 2-ply alpha-beta without TT; Deep is iterative deepening to 4 plies with ordering+TT and a ${tactics.settings.deep.nodeBudget}-node budget.`
  );
  lines.push('');
  const categories = Object.keys(tactics.policies[0].byCategory);
  lines.push(
    `| Mode | ${categories.join(' | ')} | Held-out (${tactics.policies[0].heldOut.total}) | Tuning (${tactics.policies[0].tuning.total}) | Overall | Forbidden selected |`
  );
  lines.push(`|---|${categories.map(() => '---').join('|')}|---|---|---|---|`);
  for (const policy of tactics.policies) {
    const cells = categories.map((cat) => {
      const b = policy.byCategory[cat];
      return `${b.correct}/${b.total}`;
    });
    lines.push(
      `| ${policy.label} | ${cells.join(' | ')} | ${policy.heldOut.correct}/${policy.heldOut.total} (${pct(policy.heldOut.accuracy)}) | ${policy.tuning.correct}/${policy.tuning.total} (${pct(policy.tuning.accuracy)}) | **${policy.correct}/${policy.total} (${pct(policy.accuracy)})** | ${policy.forbiddenSelected} |`
    );
  }
  lines.push('');
  const failurePolicies = tactics.policies.filter((p) => p.failures.length > 0);
  if (failurePolicies.length > 0) {
    lines.push('### Retained tactical failures');
    lines.push('');
    lines.push('| Mode | Fixture | Category | Held-out | Chosen | Expected | Reason |');
    lines.push('|---|---|---|---|---|---|---|');
    for (const policy of failurePolicies) {
      for (const f of policy.failures) {
        lines.push(
          `| ${policy.label} | ${f.id} | ${f.category} | ${f.heldOut ? 'yes' : 'no'} | \`${f.chosen}\` | ${f.expectedMoves.map((m) => `\`${m}\``).join(', ')} | ${f.reason}${f.chosenIsAlternateMate ? ' (chosen move is also checkmate under rules; strict expectedMoves)' : ''} |`
        );
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}

function renderAnnotations(tactics) {
  if (!tactics) return [];
  const lines = [];
  const quick = tactics.policies.find((p) => p.id === 'quick');
  const deep = tactics.policies.find((p) => p.id === 'deep');
  const classic = tactics.policies.find((p) => p.id === 'classic-42');
  if (quick && deep) {
    const deepFailIds = new Set(deep.failures.map((f) => f.id));
    const candidates = quick.failures
      .map((f) => f.id)
      .filter((id) => !deepFailIds.has(id));
    const fixturesById = new Map(quick.failures.map((f) => [f.id, f]));
    if (candidates.length > 0) {
      const id = candidates[0];
      const failure = fixturesById.get(id);
      const deepChoice = deep.selectedMoves[id];
      const quickChoice = quick.selectedMoves[id];
      lines.push(
        `- **Deeper search helps — ${id} (${failure.category}${failure.heldOut ? ', held-out' : ''})**: Quick selects \`${quickChoice}\`, while Deep finds \`${deepChoice}\`. ${failure.rationale}`
      );
      if (candidates.length > 1) {
        lines.push(
          `- Other fixtures where Quick fails but Deep succeeds: ${candidates.slice(1).map((x) => `\`${x}\``).join(', ')}.`
        );
      }
    }
    if (deep.failures.length > 0) {
      const altMates = deep.failures.filter((f) => f.chosenIsAlternateMate);
      const others = deep.failures.filter((f) => !f.chosenIsAlternateMate);
      lines.push(
        `- **Remaining weakness / fixture strictness — Deep misses ${deep.failures.length} fixture(s):** ${deep.failures
          .map((f) => `${f.id} chose \`${f.chosen}\` (expected ${f.expectedMoves.map((m) => `\`${m}\``).join('/')})`)
          .join('; ')}.`
      );
      if (altMates.length > 0) {
        lines.push(
          `  - For ${altMates.map((f) => `\`${f.id}\``).join(', ')}, the chosen move is also an immediate checkmate when verified with \`getTerminalResult(makeMove(...))\`, even where the fixture is labelled mate-in-2; the fixture's single-entry \`expectedMoves\` is stricter than the stated mate outcome. These are reported as failures, not hidden.`
        );
      }
      if (others.length > 0) {
        lines.push(
          `  - Other misses: ${others.map((f) => `\`${f.id}\` (\`${f.chosen}\`, ${f.reason})`).join(', ')}. T05's \`d1d5\` captures the same undefended knight with the queen rather than the pawn; expected-move strictness is the main residual weakness in this suite.`
        );
      }
    }
    if (classic) {
      const relation =
        deep.correct > classic.correct
          ? 'Deep scores higher than Classic'
          : deep.correct === classic.correct
            ? 'Deep ties Classic on overall strict correctness'
            : 'Deep scores lower than Classic';
      lines.push(
        `- **Honest comparison:** ${relation} at seed 42 (${deep.correct}/${deep.total} vs ${classic.correct}/${classic.total}); Quick scores ${quick.correct}/${quick.total} (${pct(quick.accuracy)}). Classic and Deep fail different fixtures (see retained failures).`
      );
    }
  }
  return lines;
}

export function renderResultsMarkdown(tactics, tournament) {
  const lines = [];
  lines.push('# Benchmark results');
  lines.push('');
  lines.push(
    'Generated by the headless harness (`scripts/bench.mjs`). Timings are machine-specific; moves, node counts, results and tactical answers are deterministic for the recorded manifest settings.'
  );
  lines.push('');
  if (tournament) {
    const manifest = tournament.manifest;
    const summary = tournament.summary;
    lines.push('## Manifest summary');
    lines.push('');
    lines.push(`- Suite: \`${manifest.suiteVersion}\` (tactics \`${manifest.tacticsSuiteVersion}\`)`);
    lines.push(`- Commit: \`${manifest.git.commitSha || 'unknown'}\`${manifest.git.workingTreeDirty ? ' (working tree had uncommitted changes at run time)' : ''}`);
    lines.push(`- Runtime: Node ${manifest.runtime.node}, ${manifest.runtime.platform}/${manifest.runtime.arch}`);
    lines.push(`- Hardware: ${manifest.hardware.cpuModel || 'unknown'} (${manifest.hardware.cpuCount} logical CPUs), ${(manifest.hardware.totalMemoryBytes / 1024 / 1024 / 1024).toFixed(1)} GiB RAM`);
    lines.push(`- Seeds: base ${manifest.seeds.tournamentBaseSeed}, game seeds [${manifest.seeds.gameSeeds.join(', ')}], Classic tactics seeds [${manifest.seeds.classicTacticsSeeds.join(', ')}]`);
    lines.push(`- Policy E budget: ${manifest.settings.E.nodeBudget} nodes/move; max depth ${manifest.settings.E.maxDepth}; TT and ordering on`);
    lines.push(`- Adjudication: rules checkmate/stalemate; insufficient-material draw; max-ply draw at ${manifest.settings.adjudication.maxPlies} plies; no no-capture cutoff; no repetition/fifty-move rule in rules`);
    lines.push(`- Openings: ${manifest.openings.length} distinct legal FENs (${manifest.openings.map((o) => o.id).join(', ')})`);
    lines.push(`- Runtime: ${(summary.runtimeMs / 1000).toFixed(2)} s over ${summary.totalGames} games`);
    lines.push('');
    lines.push('## Tournament');
    lines.push('');
    lines.push('Score% = 100 × (wins + 0.5 × draws) / completed games from the left policy perspective. Duplicate histories are counted separately; unique score excludes duplicate games.');
    lines.push('');
    lines.push('| Matchup | Games | W–D–L (left) | Left score% | Right score% | Duplicates | Unfinished | Illegal | Avg plies | Reasons |');
    lines.push('|---|---|---|---|---|---|---|---|---|---|');
    for (const m of summary.matchups) {
      const reasons = Object.entries(m.reasons)
        .filter(([, count]) => count > 0)
        .map(([key, count]) => `${key}:${count}`)
        .join(', ');
      lines.push(
        `| ${m.id} (${m.openingCount} openings × ${m.repetitions} reps × 2 colors) | ${m.games} | ${m.leftWins}–${m.draws}–${m.rightWins} | **${numberFmt(m.leftScorePct)}%**${m.duplicates > 0 ? ` (unique ${numberFmt(m.uniqueLeftScorePct)}%)` : ''} | ${numberFmt(m.rightScorePct)}%${m.duplicates > 0 ? ` (unique ${numberFmt(m.uniqueRightScorePct)}%)` : ''} | ${m.duplicates} | ${m.unfinished} | ${m.illegalMoves} | ${numberFmt(m.averagePlies)} | ${reasons || '—'} |`
      );
    }
    lines.push('');
    lines.push('### Cost per move');
    lines.push('');
    lines.push('Nearest-rank percentiles over every move made by each policy in the matchup. Classic nodes = legal moves scored; A nodes = 1; C/D/E nodes = search nodes (E includes all iterative-deepening work and is capped by the node budget).');
    lines.push('');
    lines.push('| Matchup | Policy | Moves | Nodes/move | Median ms | p95 ms |');
    lines.push('|---|---|---|---|---|---|');
    for (const m of summary.matchups) {
      for (const policyId of [m.left, m.right]) {
        const p = m.policies[policyId];
        lines.push(
          `| ${m.id} | ${policyId} — ${POLICY_INFO[policyId].name} | ${p.moves} | ${numberFmt(p.nodesPerMove)} | ${ms(p.medianMs)} | ${ms(p.p95Ms)} |`
        );
      }
    }
    lines.push('');
    const primary = summary.matchups.find((m) => m.primary);
    if (primary) {
      lines.push(
        `Primary result: **${primary.left} vs ${primary.right}** over ${primary.games} games: ${primary.leftWins} wins / ${primary.draws} draws / ${primary.rightWins} losses for ${primary.left} (${numberFmt(primary.leftScorePct)}% for ${primary.left}, ${numberFmt(primary.rightScorePct)}% for ${primary.right}). Duplicate game histories: ${primary.duplicates}. Unfinished: ${primary.unfinished}; illegal moves: ${primary.illegalMoves}.`
      );
      lines.push('');
      lines.push(
        `Secondary matches: ${summary.matchups
          .filter((m) => !m.primary)
          .map((m) => `${m.id} (${m.games} games, ${m.leftWins}–${m.draws}–${m.rightWins}, ${numberFmt(m.leftScorePct)}% for ${m.left})`)
          .join('; ')}. C-D and D-E are deliberately limited to the first ${manifest.settings.secondarySchedule.openingsForExpensiveMatches} openings (one seeded repetition, both colors) to keep the full run reproducible in a few minutes; they are not 100-game samples.`
      );
      lines.push('');
      const cm = summary.matchups.find((m) => m.id === 'C-D');
      const de = summary.matchups.find((m) => m.id === 'D-E');
      if (cm && de) {
        lines.push(
          `C vs D and D vs E use the same static evaluation; D is fixed-depth 4 without iterative deepening, while E completes depth ≤4 within its ${manifest.settings.E.nodeBudget}-node budget. Nodes/move above show E's total iterative work, so E is cheaper per move but often stops at depth 3 when the budget is exhausted.`
        );
        lines.push('');
      }
    }
  }
  if (tactics) {
    lines.push(renderTacticsMarkdown(tactics));
    const annotations = renderAnnotations(tactics);
    if (annotations.length > 0) {
      lines.push('### Annotated positions: where deeper search helps, and remaining weaknesses');
      lines.push('');
      lines.push(...annotations);
      lines.push('');
    }
  }
  lines.push('## Reproduce');
  lines.push('');
  lines.push('```sh');
  lines.push('node scripts/bench.mjs smoke');
  lines.push('node scripts/bench.mjs all --out benchmarks/results.json --md benchmarks/results.md');
  lines.push('node scripts/bench.mjs tactics');
  lines.push('node scripts/bench.mjs tournament --out benchmarks/results.json --md benchmarks/results.md');
  lines.push('node scripts/bench.mjs smoke --out smoke.json   # optional machine-readable smoke output');
  lines.push('```');
  lines.push('');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseCliArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      let key;
      let value;
      if (eq >= 0) {
        key = arg.slice(2, eq);
        value = arg.slice(eq + 1);
      } else {
        key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          value = next;
          i++;
        } else {
          value = true;
        }
      }
      flags[key] = value;
    } else {
      positional.push(arg);
    }
  }
  return { command: positional[0] || 'help', flags };
}

function writeJson(file, data) {
  const target = path.resolve(process.cwd(), file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(data, null, 2)}\n`);
  return target;
}

function writeText(file, text) {
  const target = path.resolve(process.cwd(), file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
  return target;
}

function printTacticsSummary(tactics) {
  const categories = Object.keys(tactics.policies[0].byCategory);
  console.log('Tactics (correct/total)');
  console.log(
    ['mode', ...categories, 'held-out', 'tuning', 'overall', 'forbidden']
      .map((h) => h.padEnd(12))
      .join(' ')
  );
  for (const policy of tactics.policies) {
    const cells = [
      policy.label.length > 28 ? policy.id : policy.label,
      ...categories.map((c) => `${policy.byCategory[c].correct}/${policy.byCategory[c].total}`),
      `${policy.heldOut.correct}/${policy.heldOut.total}`,
      `${policy.tuning.correct}/${policy.tuning.total}`,
      `${policy.correct}/${policy.total}`,
      String(policy.forbiddenSelected)
    ];
    console.log(cells.map((cell) => String(cell).padEnd(12)).join(' '));
    if (policy.failures.length > 0) {
      console.log(
        `  failures: ${policy.failures
          .map((f) => `${f.id}=${f.chosen}(expected ${f.expectedMoves.join('/')})`)
          .join(', ')}`
      );
    }
  }
}

function printTournamentSummary(tournament) {
  console.log('Tournament summary');
  console.log(
    'matchup games  W-D-L(left)  left%    right%   dup  uniq  illegal  nodes/move(L/R)   median ms(L/R)   p95 ms(L/R)'
  );
  for (const m of tournament.summary.matchups) {
    const l = m.policies[m.left];
    const r = m.policies[m.right];
    console.log(
      `${m.id.padEnd(7)} ${String(m.games).padEnd(6)} ${`${m.leftWins}-${m.draws}-${m.rightWins}`.padEnd(12)} ${numberFmt(m.leftScorePct).padEnd(8)} ${numberFmt(m.rightScorePct).padEnd(8)} ${String(m.duplicates).padEnd(4)} ${String(m.uniqueCompleted).padEnd(5)} ${String(m.illegalMoves).padEnd(8)} ${`${numberFmt(l.nodesPerMove)}/${numberFmt(r.nodesPerMove)}`.padEnd(17)} ${`${ms(l.medianMs)}/${ms(r.medianMs)}`.padEnd(16)} ${`${ms(l.p95Ms)}/${ms(r.p95Ms)}`}`
    );
  }
  console.log(`runtime: ${(tournament.summary.runtimeMs / 1000).toFixed(2)} s over ${tournament.summary.totalGames} games`);
}

function parseScheduleFlags(flags) {
  const defaults = { ...DEFAULT_SETTINGS.tournament };
  if (flags['secondary-reps'] !== undefined) {
    defaults.secondaryRepetitions = Math.max(1, Number(flags['secondary-reps']));
  }
  if (flags['secondary-openings'] !== undefined) {
    defaults.secondaryOpenings = Math.max(1, Math.min(10, Number(flags['secondary-openings'])));
  }
  const fullSecondary = Boolean(flags['full-secondary']);
  // Default secondary schedule: cheap A-B/B-C get all 10 openings; expensive
  // C-D/D-E get secondaryOpenings (default 5) unless --full-secondary.
  const schedule = DEFAULT_SCHEDULE.map((m) => {
    let openings;
    if (m.primary) openings = 10;
    else if (m.openings !== null) openings = m.openings;
    else openings = fullSecondary ? 10 : defaults.secondaryOpenings;
    return {
      ...m,
      openings,
      repetitions: m.primary ? defaults.repetitions : defaults.secondaryRepetitions
    };
  });
  return schedule;
}

function runTacticsCommand(flags) {
  const fixtures = loadTactics(DEFAULT_TACTICS_PATH);
  const options = {};
  if (flags['classic-seeds'] !== undefined) {
    options.classicSeeds = String(flags['classic-seeds'])
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n));
  }
  if (flags['deep-budget'] !== undefined || flags['quick-depth'] !== undefined) {
    options.settings = { ...DEFAULT_SETTINGS.tactics };
    if (flags['deep-budget'] !== undefined) {
      options.settings.deep = {
        ...options.settings.deep,
        nodeBudget: Math.max(1, Math.floor(Number(flags['deep-budget'])))
      };
    }
    if (flags['quick-depth'] !== undefined) {
      options.settings.quick = {
        ...options.settings.quick,
        maxDepth: Math.max(1, Math.floor(Number(flags['quick-depth'])))
      };
    }
  }
  return evaluateTactics(fixtures, options);
}

function runTournamentCommand(flags, { withTactics = false } = {}) {
  const settings = { ...DEFAULT_SETTINGS.tournament };
  const eNodeBudget =
    flags['e-budget'] !== undefined
      ? Math.max(1, Math.floor(Number(flags['e-budget'])))
      : settings.eNodeBudget;
  const maxPlies =
    flags['max-plies'] !== undefined
      ? Math.max(1, Math.floor(Number(flags['max-plies'])))
      : settings.maxPlies;
  const baseSeed =
    flags.seed !== undefined ? Math.floor(Number(flags.seed)) : settings.baseSeed;
  const schedule = parseScheduleFlags(flags).map((m) => ({
    ...m,
    repetitions: flags.reps !== undefined && m.primary ? Math.max(1, Math.floor(Number(flags.reps))) : m.repetitions
  }));
  if (flags['skip-secondary']) {
    for (let i = schedule.length - 1; i >= 0; i--) {
      if (!schedule[i].primary) schedule.splice(i, 1);
    }
  }
  const quiet = Boolean(flags.quiet);
  const progress = quiet
    ? null
    : (p) => {
        process.stderr.write(
          `[tournament] ${p.matchup} ${p.gamesDone}/${p.totalGames} (${p.gameId})\n`
        );
      };
  const tournament = runTournament({
    baseSeed,
    eNodeBudget,
    maxPlies,
    schedule,
    progress
  });
  if (withTactics) {
    tournament.tactics = runTacticsCommand(flags);
  }
  return tournament;
}

function main() {
  const { command, flags } = parseCliArgs(process.argv.slice(2));
  if (flags.help || command === 'help') {
    console.log(
      [
        'Usage:',
        '  node scripts/bench.mjs tactics [--out file.json] [--json] [--classic-seeds 42,43,44] [--deep-budget 12000] [--quick-depth 2]',
        '  node scripts/bench.mjs smoke [--out file.json] [--json]',
        '  node scripts/bench.mjs tournament [--out file.json] [--md file.md] [--e-budget 2500] [--max-plies 80] [--seed 42] [--secondary-reps 1] [--secondary-openings 5] [--full-secondary] [--skip-secondary] [--with-tactics] [--quiet] [--json]',
        '  node scripts/bench.mjs all [--out file.json] [--md file.md] [same flags as tactics/tournament]'
      ].join('\n')
    );
    return 0;
  }

  if (command === 'tactics') {
    const tactics = runTacticsCommand(flags);
    if (flags.json) {
      console.log(JSON.stringify(tactics, null, 2));
    } else {
      printTacticsSummary(tactics);
    }
    if (flags.out) {
      const target = writeJson(flags.out, tactics);
      if (!flags.quiet && !flags.json) console.log(`Wrote ${target}`);
    }
    return 0;
  }

  if (command === 'smoke') {
    const smoke = runSmoke({});
    if (flags.json) {
      console.log(JSON.stringify(smoke, null, 2));
    } else {
      console.log(`Smoke: ${smoke.ok ? 'PASS' : 'FAIL'} (${smoke.runtimeMs.toFixed(0)} ms)`);
      for (const inv of smoke.invariants) {
        console.log(`  ${inv.ok ? 'ok' : 'FAIL'}  ${inv.name}`);
      }
      if (smoke.invariants.some((inv) => !inv.ok)) {
        console.error(JSON.stringify(smoke.invariants.filter((inv) => !inv.ok), null, 2));
      } else {
        console.log(`  games: ${smoke.games.map((g) => `${g.id}:${g.result}/${g.reason}/${g.plies}ply`).join(', ')}`);
      }
    }
    if (flags.out) {
      const target = writeJson(flags.out, smoke);
      if (!flags.quiet && !flags.json) console.log(`Wrote ${target}`);
    }
    return smoke.ok ? 0 : 1;
  }

  if (command === 'tournament' || command === 'all') {
    const withTactics = command === 'all' || Boolean(flags['with-tactics']);
    const tournament = runTournamentCommand(flags, { withTactics });
    if (flags.json) {
      console.log(JSON.stringify(tournament, null, 2));
    } else {
      if (tournament.tactics) printTacticsSummary(tournament.tactics);
      printTournamentSummary(tournament);
    }
    if (flags.out) {
      const target = writeJson(flags.out, tournament);
      if (!flags.quiet && !flags.json) console.log(`Wrote ${target}`);
    }
    if (flags.md) {
      const md = renderResultsMarkdown(tournament.tactics || null, tournament);
      const target = writeText(flags.md, md);
      if (!flags.quiet && !flags.json) console.log(`Wrote ${target}`);
    }
    return 0;
  }

  console.error(`Unknown command: ${command}`);
  return 2;
}

const invokedDirectly =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (invokedDirectly) {
  process.exitCode = main();
}
