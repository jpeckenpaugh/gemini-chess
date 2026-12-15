// Headless, deterministic chess search for the stronger opponent AI.
//
// This module has no DOM, THREE, or Node-only dependencies. It only imports
// the immutable position helpers from chessRules.js, so it is safe to use in
// the browser main thread, a Web Worker, and Node tests.
//
// Scoring convention
// ------------------
// Every score returned by evaluatePosition() and by the search functions is
// from the perspective of the side to move at the root position.
// Mate scores are +/- (MATE_SCORE - distanceInPlies), so a faster mate scores
// higher for the winner, and a forced loss scores higher (less negative) when
// it can be delayed.
//
// Draws / history
// ---------------
// chessRules.js does not implement en passant, underpromotion, threefold
// repetition, the fifty-move rule, or insufficient-material draws. Those
// rules are intentionally not invented here. Consequently the game outcome
// and static evaluation depend only on placement, side to move, and castling
// rights, which is exactly what positionKey() hashes. That makes the
// transposition table safe without any move-history key component.
//
// Terminal positions (checkmate/stalemate) are always detected before static
// evaluation, including at the depth horizon, so mates one ply beyond the
// nominal search depth are still scored as mates.

import {
  colorOf,
  generateLegalMoves,
  isInCheck,
  makeMove,
  positionKey,
  typeOf
} from './chessRules.js';

export const MATE_SCORE = 1000000;
export const MATE_THRESHOLD = MATE_SCORE - 1000;
export const INF = 10000000;
export const DEFAULT_TT_SIZE = 50000;

const STANDARD_PIECE_VALUES = Object.freeze({
  pawn: 100,
  knight: 320,
  bishop: 330,
  rook: 500,
  queen: 900
});

export const DEFAULT_EVAL_CONFIG = Object.freeze({
  material: STANDARD_PIECE_VALUES,
  // Scale applied to the piece-square tables below.
  pieceSquare: 1,
  // Bonus per rank a pawn has advanced from its starting rank.
  pawnAdvance: 6,
  // Bonus per pseudo-legal move of mobility difference.
  mobility: 2
});

// Piece-square tables, indexed row * 8 + col with row 0 = rank 8. They are
// written from White's point of view; Black mirrors the row (7 - row).
const PAWN_PST = [
  0, 0, 0, 0, 0, 0, 0, 0,
  50, 50, 50, 50, 50, 50, 50, 50,
  10, 10, 20, 30, 30, 20, 10, 10,
  5, 5, 10, 25, 25, 10, 5, 5,
  0, 0, 0, 20, 20, 0, 0, 0,
  5, -5, -10, 0, 0, -10, -5, 5,
  5, 10, 10, -20, -20, 10, 10, 5,
  0, 0, 0, 0, 0, 0, 0, 0
];
const KNIGHT_PST = [
  -50, -40, -30, -30, -30, -30, -40, -50,
  -40, -20, 0, 0, 0, 0, -20, -40,
  -30, 0, 10, 15, 15, 10, 0, -30,
  -30, 5, 15, 20, 20, 15, 5, -30,
  -30, 0, 15, 20, 20, 15, 0, -30,
  -30, 5, 10, 15, 15, 10, 5, -30,
  -40, -20, 0, 5, 5, 0, -20, -40,
  -50, -40, -30, -30, -30, -30, -40, -50
];
const BISHOP_PST = [
  -20, -10, -10, -10, -10, -10, -10, -20,
  -10, 0, 0, 0, 0, 0, 0, -10,
  -10, 0, 5, 10, 10, 5, 0, -10,
  -10, 5, 5, 10, 10, 5, 5, -10,
  -10, 0, 10, 10, 10, 10, 0, -10,
  -10, 10, 10, 10, 10, 10, 10, -10,
  -10, 5, 0, 0, 0, 0, 5, -10,
  -20, -10, -10, -10, -10, -10, -10, -20
];
const ROOK_PST = [
  0, 0, 0, 0, 0, 0, 0, 0,
  5, 10, 10, 10, 10, 10, 10, 5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  0, 0, 0, 5, 5, 0, 0, 0
];
const QUEEN_PST = [
  -20, -10, -10, -5, -5, -10, -10, -20,
  -10, 0, 0, 0, 0, 0, 0, -10,
  -10, 0, 5, 5, 5, 5, 0, -10,
  -5, 0, 5, 5, 5, 5, 0, -5,
  0, 0, 5, 5, 5, 5, 0, -5,
  -10, 5, 5, 5, 5, 5, 0, -10,
  -10, 0, 5, 0, 0, 0, 0, -10,
  -20, -10, -10, -5, -5, -10, -10, -20
];
const KING_PST = [
  -30, -40, -40, -50, -50, -40, -40, -30,
  -30, -40, -40, -50, -50, -40, -40, -30,
  -30, -40, -40, -50, -50, -40, -40, -30,
  -30, -40, -40, -50, -50, -40, -40, -30,
  -20, -30, -30, -40, -40, -30, -30, -20,
  -10, -20, -20, -20, -20, -20, -20, -10,
  20, 20, 0, 0, 0, 0, 20, 20,
  20, 30, 10, 0, 0, 10, 30, 20
];

const PST_BY_TYPE = {
  pawn: PAWN_PST,
  knight: KNIGHT_PST,
  bishop: BISHOP_PST,
  rook: ROOK_PST,
  queen: QUEEN_PST,
  king: KING_PST
};

const KNIGHT_OFFSETS = [
  [-2, -1], [-2, 1], [-1, -2], [-1, 2],
  [1, -2], [1, 2], [2, -1], [2, 1]
];
const ORTHO_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const DIAG_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

function numberOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function resolveEvalConfig(config) {
  const source = config && typeof config === 'object' ? config : {};
  const material =
    source.material && typeof source.material === 'object' ? source.material : {};
  const defaults = DEFAULT_EVAL_CONFIG;
  return {
    material: {
      pawn: numberOr(material.pawn, defaults.material.pawn),
      knight: numberOr(material.knight, defaults.material.knight),
      bishop: numberOr(material.bishop, defaults.material.bishop),
      rook: numberOr(material.rook, defaults.material.rook),
      queen: numberOr(material.queen, defaults.material.queen)
    },
    pieceSquare: numberOr(source.pieceSquare, defaults.pieceSquare),
    pawnAdvance: numberOr(source.pawnAdvance, defaults.pawnAdvance),
    mobility: numberOr(source.mobility, defaults.mobility)
  };
}

// Deterministic count of pseudo-legal moves for one color. Used only as a
// mobility term; castling is intentionally excluded (it is rare and stateful).
function countPseudoMobility(board, color) {
  const isWhite = color === 'w';
  const own = isWhite ? 'w' : 'b';
  let count = 0;
  for (let r = 0; r < 8; r++) {
    const row = board[r];
    for (let c = 0; c < 8; c++) {
      const piece = row[c];
      if (!piece || colorOf(piece) !== own) continue;
      const type = typeOf(piece);
      if (type === 'pawn') {
        const dir = isWhite ? -1 : 1;
        const r1 = r + dir;
        if (r1 >= 0 && r1 < 8) {
          if (!board[r1][c]) {
            count++;
            const startRow = isWhite ? 6 : 1;
            const r2 = r + dir * 2;
            if (r === startRow && !board[r2][c]) count++;
          }
          for (const dc of [-1, 1]) {
            const nc = c + dc;
            if (nc >= 0 && nc < 8) {
              const target = board[r1][nc];
              if (target && colorOf(target) !== own) count++;
            }
          }
        }
      } else if (type === 'knight') {
        for (const [dr, dc] of KNIGHT_OFFSETS) {
          const nr = r + dr;
          const nc = c + dc;
          if (nr < 0 || nr >= 8 || nc < 0 || nc >= 8) continue;
          const target = board[nr][nc];
          if (!target || colorOf(target) !== own) count++;
        }
      } else if (type === 'king') {
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            if (dr === 0 && dc === 0) continue;
            const nr = r + dr;
            const nc = c + dc;
            if (nr < 0 || nr >= 8 || nc < 0 || nc >= 8) continue;
            const target = board[nr][nc];
            if (!target || colorOf(target) !== own) count++;
          }
        }
      } else {
        const dirs = [];
        if (type === 'rook' || type === 'queen') {
          for (const d of ORTHO_DIRS) dirs.push(d);
        }
        if (type === 'bishop' || type === 'queen') {
          for (const d of DIAG_DIRS) dirs.push(d);
        }
        for (const [dr, dc] of dirs) {
          for (let step = 1; step < 8; step++) {
            const nr = r + dr * step;
            const nc = c + dc * step;
            if (nr < 0 || nr >= 8 || nc < 0 || nc >= 8) break;
            const target = board[nr][nc];
            if (!target) {
              count++;
            } else {
              if (colorOf(target) !== own) count++;
              break;
            }
          }
        }
      }
    }
  }
  return count;
}

function evaluateResolved(pos, config) {
  const board = pos.board;
  let whiteScore = 0;
  for (let r = 0; r < 8; r++) {
    const row = board[r];
    for (let c = 0; c < 8; c++) {
      const piece = row[c];
      if (!piece) continue;
      const color = colorOf(piece);
      const isWhite = color === 'w';
      const type = typeOf(piece);
      const sign = isWhite ? 1 : -1;
      let value = 0;
      if (type !== 'king') {
        value += config.material[type] || 0;
        const pst = PST_BY_TYPE[type];
        const pstIndex = (isWhite ? r : 7 - r) * 8 + c;
        value += config.pieceSquare * pst[pstIndex];
      }
      if (type === 'pawn') {
        const advance = isWhite ? 6 - r : r - 1;
        value += config.pawnAdvance * advance;
      }
      whiteScore += sign * value;
    }
  }
  if (config.mobility !== 0) {
    const whiteMobility = countPseudoMobility(board, 'w');
    const blackMobility = countPseudoMobility(board, 'b');
    whiteScore += config.mobility * (whiteMobility - blackMobility);
  }
  return pos.turn === 'w' ? whiteScore : -whiteScore;
}

// Static evaluation from the perspective of the side to move.
export function evaluatePosition(pos, config) {
  return evaluateResolved(pos, resolveEvalConfig(config));
}

function terminalScoreFromMoves(pos, moves, ply) {
  if (moves.length > 0) return null;
  if (isInCheck(pos, pos.turn)) {
    // Side to move is checkmated; prefer being mated later (ply larger ->
    // score less negative).
    return -(MATE_SCORE - ply);
  }
  return 0; // stalemate
}

function terminalInfoFromMoves(pos, moves) {
  if (moves.length > 0) return { over: false, reason: null, winner: null };
  if (isInCheck(pos, pos.turn)) {
    return {
      over: true,
      reason: 'checkmate',
      winner: pos.turn === 'w' ? 'b' : 'w'
    };
  }
  return { over: true, reason: 'stalemate', winner: null };
}

const EMPTY_TERMINAL = Object.freeze({ over: false, reason: null, winner: null });

function sameMove(a, b) {
  return (
    Boolean(a) &&
    Boolean(b) &&
    a.fromR === b.fromR &&
    a.fromC === b.fromC &&
    a.toR === b.toR &&
    a.toC === b.toC &&
    (a.promotion || null) === (b.promotion || null) &&
    (a.castle || null) === (b.castle || null)
  );
}

// Deterministic move ordering:
//   prior/TT best move -> captures by MVV-LVA -> promotions -> remaining moves.
// Ties keep the original legal-move generation order.
export function orderMoves(pos, moves, options = {}) {
  const useOrdering = options.useOrdering !== false;
  if (!useOrdering) return moves.slice();
  const priorMove = options.priorMove || null;
  const ttMove = options.ttMove || null;
  const decorated = moves.map((move, index) => {
    let priority = 0;
    if (sameMove(move, priorMove) || sameMove(move, ttMove)) {
      priority = 1000000000;
    } else {
      const attacker = pos.board[move.fromR]?.[move.fromC];
      const target = pos.board[move.toR]?.[move.toC];
      if (target) {
        const victimType = typeOf(target);
        const attackerType = typeOf(attacker);
        const victimValue = STANDARD_PIECE_VALUES[victimType] || 0;
        const attackerValue = STANDARD_PIECE_VALUES[attackerType] || 0;
        // MVV-LVA: prefer valuable victims captured by cheap attackers.
        priority = 100000 + victimValue * 10 - attackerValue;
        if (move.promotion) priority += 5000;
      } else if (move.promotion) {
        priority = 50000 + (STANDARD_PIECE_VALUES[typeOf(attacker)] || 0);
      }
    }
    return { move, priority, index };
  });
  decorated.sort((a, b) => b.priority - a.priority || a.index - b.index);
  return decorated.map((entry) => entry.move);
}

// Bounded transposition table. Evicts the oldest inserted entry once full.
export class TranspositionTable {
  constructor(maxEntries = DEFAULT_TT_SIZE) {
    const size = Math.floor(Number(maxEntries));
    this.maxEntries = Number.isFinite(size) && size > 0 ? size : DEFAULT_TT_SIZE;
    this.table = new Map();
  }

  get(key) {
    return this.table.get(key);
  }

  set(key, entry) {
    if (this.table.has(key)) {
      this.table.delete(key);
    } else if (this.table.size >= this.maxEntries) {
      const oldest = this.table.keys().next().value;
      if (oldest !== undefined) this.table.delete(oldest);
    }
    this.table.set(key, entry);
  }

  has(key) {
    return this.table.has(key);
  }

  clear() {
    this.table.clear();
  }

  get size() {
    return this.table.size;
  }
}

export function createTranspositionTable(size = DEFAULT_TT_SIZE) {
  return new TranspositionTable(size);
}

// Mate scores are stored relative to the node rather than the root, so the
// same transposed position reached at a different ply keeps the right
// distance-to-mate.
function scoreToTT(score, ply) {
  if (score >= MATE_THRESHOLD) return score + ply;
  if (score <= -MATE_THRESHOLD) return score - ply;
  return score;
}

function scoreFromTT(score, ply) {
  if (score >= MATE_THRESHOLD) return score - ply;
  if (score <= -MATE_THRESHOLD) return score + ply;
  return score;
}

// ---------------------------------------------------------------------------
// Reference negamax (no pruning)
// ---------------------------------------------------------------------------

function negamaxReference(pos, depth, ply, config, stats) {
  stats.nodes++;
  const moves = generateLegalMoves(pos);
  if (moves.length === 0) return terminalScoreFromMoves(pos, moves, ply);
  if (depth <= 0) return evaluateResolved(pos, config);

  let best = -INF;
  for (let i = 0; i < moves.length; i++) {
    const child = makeMove(pos, moves[i]);
    const score = -negamaxReference(child, depth - 1, ply + 1, config, stats);
    if (score > best) best = score;
  }
  return best;
}

export function searchReference(pos, options = {}) {
  const depth = Math.max(1, Math.floor(numberOr(options.depth, 2)));
  const config = resolveEvalConfig(options.evalConfig);
  const stats = { nodes: 1 };
  const moves = generateLegalMoves(pos);
  if (moves.length === 0) {
    const terminal = terminalInfoFromMoves(pos, moves);
    const score = terminalScoreFromMoves(pos, moves, 0);
    return {
      move: null,
      score,
      depth,
      nodes: stats.nodes,
      bestMoves: [],
      terminal
    };
  }

  let bestScore = -INF;
  let bestMoves = [];
  for (let i = 0; i < moves.length; i++) {
    const move = moves[i];
    const child = makeMove(pos, move);
    const score = -negamaxReference(child, depth - 1, 1, config, stats);
    if (score > bestScore) {
      bestScore = score;
      bestMoves = [move];
    } else if (score === bestScore) {
      bestMoves.push(move);
    }
  }
  return {
    move: bestMoves[0] || null,
    score: bestScore,
    depth,
    nodes: stats.nodes,
    bestMoves,
    terminal: EMPTY_TERMINAL
  };
}

// ---------------------------------------------------------------------------
// Alpha-beta / quiescence / transposition table
// ---------------------------------------------------------------------------

function nowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

const ABORT_NODE_BUDGET = Symbol('search-abort-node-budget');
const ABORT_TIME_LIMIT = Symbol('search-abort-time-limit');

function countNode(ctx) {
  // Budget counts completed node visits; abort before starting another node so
  // the reported node count never exceeds the requested budget.
  if (ctx.nodeBudget !== null && ctx.stats.nodes >= ctx.nodeBudget) {
    throw ABORT_NODE_BUDGET;
  }
  ctx.stats.nodes++;
  if (
    ctx.timeLimitMs !== null &&
    (ctx.stats.nodes === 1 || (ctx.stats.nodes & 63) === 0) &&
    nowMs() - ctx.startTime >= ctx.timeLimitMs
  ) {
    throw ABORT_TIME_LIMIT;
  }
}

function quiesce(pos, alpha, beta, ply, remaining, config, ctx) {
  countNode(ctx);
  const moves = generateLegalMoves(pos);
  if (moves.length === 0) return terminalScoreFromMoves(pos, moves, ply);

  const inCheck = isInCheck(pos, pos.turn);
  if (remaining <= 0) return evaluateResolved(pos, config);

  if (!inCheck) {
    const standPat = evaluateResolved(pos, config);
    if (standPat >= beta) return standPat;
    let best = standPat;
    if (standPat > alpha) alpha = standPat;

    const tactical = moves.filter((move) => move.capture || move.promotion);
    if (tactical.length === 0) return standPat;
    const ordered = orderMoves(pos, tactical, { useOrdering: ctx.useOrdering });
    for (let i = 0; i < ordered.length; i++) {
      const child = makeMove(pos, ordered[i]);
      const score = -quiesce(
        child,
        -beta,
        -alpha,
        ply + 1,
        remaining - 1,
        config,
        ctx
      );
      if (score > best) best = score;
      if (score > alpha) alpha = score;
      if (alpha >= beta) {
        ctx.stats.cutoffs++;
        break;
      }
    }
    return best;
  }

  // In check: search all legal evasions (not just captures) to avoid missing
  // forced mates or losing a king at the horizon.
  const ordered = orderMoves(pos, moves, { useOrdering: ctx.useOrdering });
  let best = -INF;
  for (let i = 0; i < ordered.length; i++) {
    const child = makeMove(pos, ordered[i]);
    const score = -quiesce(
      child,
      -beta,
      -alpha,
      ply + 1,
      remaining - 1,
      config,
      ctx
    );
    if (score > best) best = score;
    if (score > alpha) alpha = score;
    if (alpha >= beta) {
      ctx.stats.cutoffs++;
      break;
    }
  }
  return best;
}

function negamaxAlphaBeta(pos, depth, ply, alpha, beta, config, ctx) {
  countNode(ctx);

  if (depth <= 0) {
    if (ctx.useQuiescence) {
      return quiesce(pos, alpha, beta, ply, ctx.quiescenceMaxDepth, config, ctx);
    }
    const leafMoves = generateLegalMoves(pos);
    if (leafMoves.length === 0) {
      return terminalScoreFromMoves(pos, leafMoves, ply);
    }
    return evaluateResolved(pos, config);
  }

  const moves = generateLegalMoves(pos);
  if (moves.length === 0) {
    return terminalScoreFromMoves(pos, moves, ply);
  }

  let entry = null;
  let ttMove = null;
  if (ctx.tt) {
    const key = positionKey(pos);
    entry = ctx.tt.get(key);
    if (entry) {
      ctx.stats.cacheHits++;
      if (entry.bestMove) ttMove = entry.bestMove;
      if (entry.depth >= depth) {
        const ttScore = scoreFromTT(entry.score, ply);
        if (entry.bound === 'exact') return ttScore;
        if (entry.bound === 'lower') {
          if (ttScore > alpha) alpha = ttScore;
        } else if (entry.bound === 'upper') {
          if (ttScore < beta) beta = ttScore;
        }
        if (alpha >= beta) return ttScore;
      }
    }
  }

  // Bounds are classified against the window after TT narrowing. This is
  // conservative: when a TT bound narrowed the window, a fail-low/high result
  // is stored as an upper/lower bound rather than risking a false exact score.
  const alphaOrig = alpha;
  const betaOrig = beta;
  const ordered = orderMoves(pos, moves, {
    useOrdering: ctx.useOrdering,
    ttMove
  });

  let bestScore = -INF;
  let bestMove = ordered[0] || null;
  for (let i = 0; i < ordered.length; i++) {
    const move = ordered[i];
    const child = makeMove(pos, move);
    const score = -negamaxAlphaBeta(child, depth - 1, ply + 1, -beta, -alpha, config, ctx);
    if (score > bestScore) {
      bestScore = score;
      bestMove = move;
    }
    if (score > alpha) alpha = score;
    if (alpha >= beta) {
      ctx.stats.cutoffs++;
      break;
    }
  }

  if (ctx.tt) {
    let bound;
    if (bestScore <= alphaOrig) bound = 'upper';
    else if (bestScore >= betaOrig) bound = 'lower';
    else bound = 'exact';
    if (!entry || entry.depth <= depth) {
      const key = positionKey(pos);
      ctx.tt.set(key, {
        key,
        depth,
        bound,
        score: scoreToTT(bestScore, ply),
        bestMove
      });
    }
  }

  return bestScore;
}

// Shared root driver for both searchAlphaBeta() and searchPosition().
// The root always searches all moves with a full window (no beta cutoff), so
// the returned score is exact for the requested depth.
function searchRoot(pos, depth, config, ctx, priorMove, rootMoves) {
  countNode(ctx);

  let entry = null;
  let ttMove = null;
  if (ctx.tt) {
    const key = positionKey(pos);
    entry = ctx.tt.get(key);
    if (entry) {
      ctx.stats.cacheHits++;
      if (entry.bestMove) ttMove = entry.bestMove;
    }
  }

  const ordered = orderMoves(pos, rootMoves, {
    useOrdering: ctx.useOrdering,
    priorMove,
    ttMove
  });

  let alpha = -INF;
  const beta = INF;
  let bestScore = -INF;
  let bestMove = ordered[0] || null;

  for (let i = 0; i < ordered.length; i++) {
    const move = ordered[i];
    const child = makeMove(pos, move);
    const score = -negamaxAlphaBeta(child, depth - 1, 1, -beta, -alpha, config, ctx);
    if (score > bestScore) {
      bestScore = score;
      bestMove = move;
    }
    if (score > alpha) alpha = score;
  }

  if (ctx.tt && (!entry || entry.depth <= depth)) {
    const key = positionKey(pos);
    ctx.tt.set(key, {
      key,
      depth,
      bound: 'exact',
      score: scoreToTT(bestScore, 0),
      bestMove
    });
  }

  return { move: bestMove, score: bestScore };
}

export function searchAlphaBeta(pos, options = {}) {
  const depth = Math.max(1, Math.floor(numberOr(options.depth, 2)));
  const config = resolveEvalConfig(options.evalConfig);
  let useOrdering = true;
  if (options.useOrdering !== undefined) useOrdering = Boolean(options.useOrdering);
  else if (options.ordering !== undefined) useOrdering = Boolean(options.ordering);
  const useTT =
    options.useTT !== undefined ? Boolean(options.useTT) : Boolean(options.tt);
  const tt = useTT
    ? options.tt || new TranspositionTable(numberOr(options.ttSize, DEFAULT_TT_SIZE))
    : null;

  const stats = { nodes: 0, cutoffs: 0, cacheHits: 0 };
  const ctx = {
    stats,
    tt,
    useOrdering,
    useQuiescence: false,
    quiescenceMaxDepth: 0,
    evalConfig: config,
    nodeBudget: null,
    timeLimitMs: null,
    startTime: 0
  };

  const moves = generateLegalMoves(pos);
  if (moves.length === 0) {
    stats.nodes = 1;
    return {
      move: null,
      score: terminalScoreFromMoves(pos, moves, 0),
      depth,
      nodes: stats.nodes,
      cutoffs: 0,
      cacheHits: 0,
      terminal: terminalInfoFromMoves(pos, moves)
    };
  }

  const root = searchRoot(pos, depth, config, ctx, options.priorMove || null, moves);
  return {
    move: root.move,
    score: root.score,
    depth,
    nodes: stats.nodes,
    cutoffs: stats.cutoffs,
    cacheHits: stats.cacheHits,
    terminal: EMPTY_TERMINAL
  };
}

// Follow TT best moves from the root to form a legal principal variation.
// Stops at the first missing/illegal TT move, so the PV always contains at
// least the root move (for non-terminal positions) and at most `depth` moves.
function extractPv(pos, rootMove, depth, tt) {
  const pv = [rootMove];
  if (!tt || depth <= 1) return pv;
  let current = makeMove(pos, rootMove);
  for (let ply = 1; ply < depth; ply++) {
    const entry = tt.get(positionKey(current));
    const candidate = entry && entry.bestMove;
    if (!candidate) break;
    const legal = generateLegalMoves(current);
    let matched = null;
    for (let i = 0; i < legal.length; i++) {
      if (sameMove(legal[i], candidate)) {
        matched = legal[i];
        break;
      }
    }
    if (!matched) break;
    pv.push(matched);
    current = makeMove(current, matched);
  }
  return pv;
}

export function searchPosition(pos, options = {}) {
  const startTime = nowMs();
  const maxDepth = Math.max(1, Math.floor(numberOr(options.maxDepth, 4)));
  const config = resolveEvalConfig(options.evalConfig);
  const useOrdering = options.useOrdering !== false;
  const useTT = options.useTT !== false;
  const useQuiescence = options.useQuiescence === true;
  const quiescenceMaxDepth = Math.max(
    0,
    Math.floor(numberOr(options.quiescenceMaxDepth, 4))
  );
  const nodeBudget =
    typeof options.nodeBudget === 'number' && Number.isFinite(options.nodeBudget)
      ? Math.max(0, Math.floor(options.nodeBudget))
      : null;
  const timeLimitMs =
    typeof options.timeLimitMs === 'number' && Number.isFinite(options.timeLimitMs)
      ? Math.max(0, options.timeLimitMs)
      : null;
  const tt = useTT
    ? options.tt || new TranspositionTable(numberOr(options.ttSize, DEFAULT_TT_SIZE))
    : null;

  const rootMoves = generateLegalMoves(pos);
  if (rootMoves.length === 0) {
    const terminal = terminalInfoFromMoves(pos, rootMoves);
    return {
      move: null,
      score: terminalScoreFromMoves(pos, rootMoves, 0),
      scorePerspective: 'side-to-move',
      depth: 0,
      completedDepth: 0,
      nodes: 1,
      cutoffs: 0,
      cacheHits: 0,
      pv: [],
      elapsedMs: nowMs() - startTime,
      stopReason: 'terminal',
      terminal
    };
  }

  const stats = { nodes: 0, cutoffs: 0, cacheHits: 0 };
  const ctx = {
    stats,
    tt,
    useOrdering,
    useQuiescence,
    quiescenceMaxDepth,
    evalConfig: config,
    nodeBudget,
    timeLimitMs,
    startTime
  };

  let lastCompleted = null;
  let priorBestMove = null;
  let abortReason = null;

  for (let depth = 1; depth <= maxDepth; depth++) {
    if (timeLimitMs !== null && nowMs() - startTime >= timeLimitMs) {
      abortReason = 'time-limit';
      break;
    }
    try {
      const root = searchRoot(pos, depth, config, ctx, priorBestMove, rootMoves);
      const pv = extractPv(pos, root.move, depth, tt);
      lastCompleted = {
        move: root.move,
        score: root.score,
        depth,
        pv
      };
      priorBestMove = root.move;
      // Once a depth completes, a subsequent time overrun is reported below
      // before the next iteration begins.
    } catch (error) {
      if (error === ABORT_NODE_BUDGET) {
        abortReason = 'node-budget';
        break;
      }
      if (error === ABORT_TIME_LIMIT) {
        abortReason = 'time-limit';
        break;
      }
      throw error;
    }
  }

  const elapsedMs = nowMs() - startTime;

  if (!lastCompleted) {
    // Interrupted before depth 1 completed: deterministic legal fallback.
    return {
      move: rootMoves[0],
      score: evaluateResolved(pos, config),
      scorePerspective: 'side-to-move',
      depth: 0,
      completedDepth: 0,
      nodes: stats.nodes,
      cutoffs: stats.cutoffs,
      cacheHits: stats.cacheHits,
      pv: [rootMoves[0]],
      elapsedMs,
      stopReason: abortReason || 'node-budget',
      terminal: EMPTY_TERMINAL
    };
  }

  const stopReason = abortReason || 'completed';
  return {
    move: lastCompleted.move,
    score: lastCompleted.score,
    scorePerspective: 'side-to-move',
    depth: lastCompleted.depth,
    completedDepth: lastCompleted.depth,
    nodes: stats.nodes,
    cutoffs: stats.cutoffs,
    cacheHits: stats.cacheHits,
    pv: lastCompleted.pv,
    elapsedMs,
    stopReason,
    terminal: EMPTY_TERMINAL
  };
}
