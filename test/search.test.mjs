import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateLegalMoves,
  getTerminalResult,
  makeMove,
  moveToUci,
  parseFen,
  startingPosition
} from '../src/chessRules.js';
import {
  DEFAULT_EVAL_CONFIG,
  MATE_SCORE,
  MATE_THRESHOLD,
  TranspositionTable,
  evaluatePosition,
  searchAlphaBeta,
  searchPosition,
  searchReference
} from '../src/chessSearch.js';
import { processWorkerMessage } from '../src/aiWorker.js';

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

function isLegalMove(pos, move) {
  return generateLegalMoves(pos).some((legal) => sameMove(legal, move));
}

function isRefBestMove(ref, move) {
  return ref.bestMoves.some((best) => sameMove(best, move));
}

function assertPvLegal(pos, pv, maxLength) {
  assert.ok(Array.isArray(pv), 'pv must be an array');
  assert.ok(pv.length <= maxLength, `pv length ${pv.length} exceeds ${maxLength}`);
  let current = pos;
  for (const pvMove of pv) {
    const legal = generateLegalMoves(current);
    const matched = legal.find((move) => sameMove(move, pvMove));
    assert.ok(matched, `PV move ${moveToUci(pvMove)} must be legal`);
    current = makeMove(current, matched);
  }
  return current;
}

function withoutTiming(result) {
  const { elapsedMs, ...rest } = result;
  return rest;
}

test('evaluatePosition is deterministic, side-to-move oriented, and configurable', () => {
  const start = startingPosition();
  assert.equal(evaluatePosition(start), 0);
  assert.equal(evaluatePosition(start), evaluatePosition(start));

  const whiteTurn = parseFen('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1');
  const blackTurn = parseFen('4k3/8/8/8/8/8/4P3/4K3 b - - 0 1');
  const whiteScore = evaluatePosition(whiteTurn);
  const blackScore = evaluatePosition(blackTurn);
  assert.ok(whiteScore > 0, 'extra white pawn should favour white to move');
  assert.ok(blackScore < 0, 'same board with black to move favours black');
  assert.equal(whiteScore, -blackScore);

  const centerKnight = parseFen('4k3/8/8/8/4N3/8/8/4K3 w - - 0 1');
  const cornerKnight = parseFen('4k3/8/8/8/8/8/8/N3K3 w - - 0 1');
  assert.ok(
    evaluatePosition(centerKnight) > evaluatePosition(cornerKnight),
    'centralized knight should score higher than cornered knight'
  );

  const advancedPawn = parseFen('4k3/8/8/4P3/8/8/8/4K3 w - - 0 1');
  const homePawn = parseFen('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1');
  assert.ok(
    evaluatePosition(advancedPawn) > evaluatePosition(homePawn),
    'advanced pawn should score higher than a home-rank pawn'
  );

  const queenPos = parseFen('4k3/8/8/8/8/8/8/3QK3 w - - 0 1');
  assert.equal(
    evaluatePosition(queenPos, {
      material: { queen: 500 },
      pieceSquare: 0,
      pawnAdvance: 0,
      mobility: 0
    }),
    500
  );
  assert.equal(
    evaluatePosition(queenPos, {
      material: { queen: 900 },
      pieceSquare: 0,
      pawnAdvance: 0,
      mobility: 0
    }),
    900
  );
  assert.ok(Object.isFrozen(DEFAULT_EVAL_CONFIG));
  assert.ok(DEFAULT_EVAL_CONFIG.material.pawn > 0);
});

test('reference and alpha-beta agree on score and best-move membership at depths 2-3', () => {
  const positions = [
    { name: 'starting position', pos: startingPosition(), depths: [2, 3] },
    {
      name: 'tactical queens',
      pos: parseFen('4k3/8/8/3q4/8/8/3Q4/4K3 w - - 0 1'),
      depths: [2, 3]
    },
    {
      name: 'in check',
      pos: parseFen('4k3/8/8/8/8/8/4r3/4K3 w - - 0 1'),
      depths: [2, 3]
    },
    {
      name: 'promotion',
      pos: parseFen('4k3/P7/8/8/8/8/8/4K3 w - - 0 1'),
      depths: [2, 3]
    },
    {
      name: 'castling rights',
      pos: parseFen('4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1'),
      depths: [2, 3]
    },
    {
      name: 'middlegame with castling',
      pos: parseFen(
        'r3k2r/pppq1ppp/2npbn2/4p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w kq - 0 1'
      ),
      depths: [2]
    }
  ];

  for (const { name, pos, depths } of positions) {
    for (const depth of depths) {
      const ref = searchReference(pos, { depth });
      const abOrdered = searchAlphaBeta(pos, { depth, useOrdering: true });
      const abUnordered = searchAlphaBeta(pos, { depth, ordering: false });

      for (const result of [abOrdered, abUnordered]) {
        assert.equal(result.score, ref.score, `${name} depth ${depth} score`);
        assert.equal(result.move === null, ref.move === null, `${name} move presence`);
        if (ref.move !== null) {
          assert.ok(
            isLegalMove(pos, result.move),
            `${name} depth ${depth} move must be legal`
          );
          assert.ok(
            isRefBestMove(ref, result.move),
            `${name} depth ${depth} move ${moveToUci(result.move)} must be in reference best set`
          );
        }
        assert.equal(result.depth, depth);
        assert.ok(result.nodes > 0);
        assert.ok(result.cutoffs >= 0);
        assert.equal(result.cacheHits, 0, 'TT is off by default');
      }
      assert.ok(
        abOrdered.nodes <= abUnordered.nodes,
        `${name} depth ${depth} move ordering should not increase nodes`
      );
    }
  }
});

test('terminal roots return no move and correct mate/stalemate scores', () => {
  const checkmate = parseFen('7k/6Q1/6K1/8/8/8/8/8 b - - 0 1');
  const stalemate = parseFen('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1');

  for (const [name, pos, score, reason, winner] of [
    ['checkmate', checkmate, -MATE_SCORE, 'checkmate', 'w'],
    ['stalemate', stalemate, 0, 'stalemate', null]
  ]) {
    const ref = searchReference(pos, { depth: 3 });
    assert.equal(ref.move, null);
    assert.equal(ref.score, score);
    assert.deepEqual(ref.bestMoves, []);
    assert.deepEqual(ref.terminal, { over: true, reason, winner });

    const ab = searchAlphaBeta(pos, { depth: 3 });
    assert.equal(ab.move, null);
    assert.equal(ab.score, score);
    assert.deepEqual(ab.terminal, { over: true, reason, winner });
    assert.equal(ab.nodes, 1);

    const iterative = searchPosition(pos, { maxDepth: 3 });
    assert.equal(iterative.move, null);
    assert.equal(iterative.score, score);
    assert.equal(iterative.depth, 0);
    assert.equal(iterative.completedDepth, 0);
    assert.equal(iterative.stopReason, 'terminal');
    assert.deepEqual(iterative.pv, []);
    assert.deepEqual(iterative.terminal, { over: true, reason, winner });
    assert.equal(iterative.scorePerspective, 'side-to-move');
    assert.ok(iterative.elapsedMs >= 0);
  }
});

test('transposition table is bounded, reusable, and preserves scores and best moves', () => {
  const table = new TranspositionTable(3);
  for (const key of ['a', 'b', 'c', 'd']) {
    table.set(key, { key, depth: 1, bound: 'exact', score: 0, bestMove: null });
  }
  assert.equal(table.size, 3);
  assert.equal(table.has('a'), false, 'oldest entry should be evicted');
  assert.equal(table.has('b'), true);
  assert.equal(table.has('d'), true);
  table.clear();
  assert.equal(table.size, 0);

  const start = startingPosition();
  const ref = searchReference(start, { depth: 3 });
  const noTT = searchAlphaBeta(start, { depth: 3, useTT: false });
  assert.equal(noTT.cacheHits, 0);
  assert.equal(noTT.score, ref.score);
  assert.ok(isRefBestMove(ref, noTT.move));

  const shared = new TranspositionTable(10000);
  const first = searchAlphaBeta(start, { depth: 3, useTT: true, tt: shared });
  assert.equal(first.score, ref.score);
  assert.ok(isRefBestMove(ref, first.move));

  const second = searchAlphaBeta(start, { depth: 3, useTT: true, tt: shared });
  assert.equal(second.score, ref.score);
  assert.ok(isRefBestMove(ref, second.move));
  assert.ok(second.cacheHits > 0, 'cached search should reuse entries');
  assert.ok(second.cacheHits > first.cacheHits);
  assert.ok(second.nodes < first.nodes, 'reused exact entries should prune work');
});

test('iterative deepening uses TT hits and agrees with uncached search', () => {
  const start = startingPosition();
  const cached = searchPosition(start, { maxDepth: 4, useTT: true });
  const uncached = searchPosition(start, { maxDepth: 4, useTT: false });

  assert.equal(cached.stopReason, 'completed');
  assert.equal(cached.completedDepth, 4);
  assert.equal(cached.depth, 4);
  assert.equal(cached.score, uncached.score);
  assert.equal(cached.scorePerspective, 'side-to-move');
  assert.ok(isLegalMove(start, cached.move));
  assert.ok(isLegalMove(start, uncached.move));
  assert.ok(cached.cacheHits > 0);
  assert.equal(uncached.cacheHits, 0);
  assert.equal(uncached.stopReason, 'completed');
  assertPvLegal(start, cached.pv, cached.depth);
  assertPvLegal(start, uncached.pv, uncached.depth);
  assert.ok(sameMove(cached.pv[0], cached.move));
  assert.ok(sameMove(uncached.pv[0], uncached.move));
});

test('iterative deepening node budgets are deterministic and fall back legally', () => {
  const start = startingPosition();

  const first = searchPosition(start, { maxDepth: 4, nodeBudget: 150 });
  const second = searchPosition(start, { maxDepth: 4, nodeBudget: 150 });
  assert.deepEqual(withoutTiming(first), withoutTiming(second));
  assert.equal(first.stopReason, 'node-budget');
  assert.ok(first.completedDepth >= 1 && first.completedDepth < 4);
  assert.ok(first.nodes <= 150);
  assert.ok(isLegalMove(start, first.move));
  assertPvLegal(start, first.pv, first.completedDepth);
  assert.ok(sameMove(first.pv[0], first.move));

  const fallbackA = searchPosition(start, { maxDepth: 3, nodeBudget: 5 });
  const fallbackB = searchPosition(start, { maxDepth: 3, nodeBudget: 5 });
  assert.deepEqual(withoutTiming(fallbackA), withoutTiming(fallbackB));
  assert.equal(fallbackA.stopReason, 'node-budget');
  assert.equal(fallbackA.completedDepth, 0);
  assert.equal(fallbackA.depth, 0);
  assert.ok(fallbackA.nodes <= 5);
  const firstLegal = generateLegalMoves(start)[0];
  assert.ok(sameMove(fallbackA.move, firstLegal));
  assert.ok(sameMove(fallbackA.pv[0], firstLegal));
  assert.ok(fallbackA.pv.length <= 1);

  const timeFallback = searchPosition(start, { maxDepth: 3, timeLimitMs: 0 });
  assert.equal(timeFallback.stopReason, 'time-limit');
  assert.equal(timeFallback.completedDepth, 0);
  assert.ok(sameMove(timeFallback.move, firstLegal));
  assert.equal(timeFallback.scorePerspective, 'side-to-move');
});

test('tactics: mate-in-1, mate-in-2, material win, faster mate, forced-loss delay', () => {
  const mate1 = parseFen('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1');
  const mate1Result = searchPosition(mate1, { maxDepth: 3 });
  assert.equal(moveToUci(mate1Result.move), 'a1a8');
  assert.equal(mate1Result.score, MATE_SCORE - 1);
  assert.ok(mate1Result.score > MATE_THRESHOLD);
  assert.equal(getTerminalResult(makeMove(mate1, mate1Result.move)).winner, 'w');

  const mate2 = parseFen('k7/8/2K5/8/8/8/8/7R w - - 0 1');
  const mate2Result = searchPosition(mate2, { maxDepth: 3 });
  assert.equal(mate2Result.score, MATE_SCORE - 3);
  assert.ok(mate2Result.score > MATE_THRESHOLD);
  assertPvLegal(mate2, mate2Result.pv, mate2Result.depth);
  const mate2Final = assertPvLegal(mate2, mate2Result.pv, 3);
  const mate2Terminal = getTerminalResult(mate2Final);
  assert.equal(mate2Terminal.reason, 'checkmate');
  assert.equal(mate2Terminal.winner, 'w');
  assert.ok(mate2Result.score < mate1Result.score, 'faster mate scores higher');

  const materialPos = parseFen('4k3/8/8/3q4/8/8/3Q4/4K3 w - - 0 1');
  const materialResult = searchPosition(materialPos, { maxDepth: 3 });
  assert.equal(moveToUci(materialResult.move), 'd2d5');
  assert.ok(materialResult.score > 800, 'should win the hanging queen');

  const promoPos = parseFen('4k3/P7/8/8/8/8/8/4K3 w - - 0 1');
  const promoResult = searchPosition(promoPos, { maxDepth: 3 });
  assert.equal(moveToUci(promoResult.move), 'a7a8q');

  // There are several immediate mates plus slower winning moves (e.g. g6g5).
  const fastMatePos = parseFen('7k/8/5KQ1/8/8/8/8/R7 w - - 0 1');
  const fastMate = searchPosition(fastMatePos, { maxDepth: 3 });
  assert.equal(fastMate.score, MATE_SCORE - 1);
  assert.notEqual(moveToUci(fastMate.move), 'g6g5');
  assert.equal(getTerminalResult(makeMove(fastMatePos, fastMate.move)).reason, 'checkmate');
  assert.ok(fastMate.pv.length <= fastMate.depth);

  // Black to move is getting mated. g8f8 loses immediately; g8h8/g8h7 delay it.
  const lostPos = parseFen('6k1/8/5K2/8/8/8/3Q4/8 b - - 0 1');
  const lost = searchPosition(lostPos, { maxDepth: 4 });
  assert.ok(['g8h8', 'g8h7'].includes(moveToUci(lost.move)));
  assert.equal(lost.score, -(MATE_SCORE - 4));
  assert.ok(lost.score > -(MATE_SCORE - 1), 'losing side should delay mate');
  assert.ok(isLegalMove(lostPos, lost.move));
});

test('principal variation is a legal sequence on several positions', () => {
  const positions = [
    startingPosition(),
    parseFen('4k3/8/8/3q4/8/8/3Q4/4K3 w - - 0 1'),
    parseFen('4k3/P7/8/8/8/8/8/4K3 w - - 0 1'),
    parseFen('4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1'),
    parseFen('4k3/8/8/8/8/8/4r3/4K3 w - - 0 1')
  ];

  for (const pos of positions) {
    const result = searchPosition(pos, { maxDepth: 3 });
    assert.equal(result.stopReason, 'completed');
    assert.equal(result.completedDepth, 3);
    assert.ok(result.pv.length >= 1 && result.pv.length <= result.depth);
    assert.ok(sameMove(result.pv[0], result.move));
    assertPvLegal(pos, result.pv, result.depth);
    assert.ok(result.nodes > 0);
    assert.ok(result.cutoffs >= 0);
    assert.ok(result.elapsedMs >= 0);
  }
});

test('bounded quiescence search runs, returns legal moves, and adds nodes', () => {
  const start = startingPosition();
  const quiet = searchPosition(start, { maxDepth: 2, useQuiescence: false });
  const withQ = searchPosition(start, { maxDepth: 2, useQuiescence: true });

  assert.equal(quiet.stopReason, 'completed');
  assert.equal(withQ.stopReason, 'completed');
  assert.equal(withQ.completedDepth, 2);
  assert.equal(withQ.depth, 2);
  assert.ok(isLegalMove(start, withQ.move));
  assert.ok(sameMove(withQ.pv[0], withQ.move));
  assertPvLegal(start, withQ.pv, withQ.depth);
  assert.ok(withQ.nodes > quiet.nodes, 'quiescence should visit extra nodes');
  assert.equal(withQ.scorePerspective, 'side-to-move');

  const tactical = parseFen('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1');
  const tacticalQ = searchPosition(tactical, {
    maxDepth: 2,
    useQuiescence: true,
    quiescenceMaxDepth: 4
  });
  assert.equal(tacticalQ.stopReason, 'completed');
  assert.equal(tacticalQ.score, MATE_SCORE - 1);
  assert.ok(isLegalMove(tactical, tacticalQ.move));
  assertPvLegal(tactical, tacticalQ.pv, tacticalQ.depth);
});

test('worker message protocol handles fen, position, and errors', () => {
  const start = startingPosition();
  const fenResponse = processWorkerMessage({
    id: 'req-1',
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    options: { maxDepth: 1 }
  });
  assert.equal(fenResponse.id, 'req-1');
  assert.equal(fenResponse.type, 'result');
  assert.equal(fenResponse.result.stopReason, 'completed');
  assert.ok(isLegalMove(start, fenResponse.result.move));
  assert.equal(fenResponse.result.scorePerspective, 'side-to-move');

  const positionResponse = processWorkerMessage({
    id: 42,
    position: parseFen('6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1'),
    options: { maxDepth: 1 }
  });
  assert.equal(positionResponse.id, 42);
  assert.equal(positionResponse.type, 'result');
  assert.equal(moveToUci(positionResponse.result.move), 'a1a8');

  const missingResponse = processWorkerMessage({ id: 7 });
  assert.equal(missingResponse.id, 7);
  assert.equal(missingResponse.type, 'error');
  assert.match(missingResponse.error, /expected fen or position/i);

  const badFenResponse = processWorkerMessage({ id: 8, fen: 'not a fen' });
  assert.equal(badFenResponse.id, 8);
  assert.equal(badFenResponse.type, 'error');
  assert.match(badFenResponse.error, /Invalid FEN/i);
});
