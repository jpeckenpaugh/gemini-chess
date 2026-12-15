import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STARTING_FEN,
  generateLegalMoves,
  generateLegalMovesForSquare,
  getTerminalResult,
  isInCheck,
  makeMove,
  moveToUci,
  mulberry32,
  parseFen,
  perft,
  positionKey,
  startingPosition,
  toFen,
  uciToMove
} from '../src/chessRules.js';
import { chooseClassicMove } from '../src/chessClassic.js';

function movesFrom(fen, r, c) {
  const pos = parseFen(fen);
  return generateLegalMovesForSquare(pos, r, c);
}

function hasMove(moves, toR, toC, extra = {}) {
  return moves.some(
    (m) =>
      m.toR === toR &&
      m.toC === toC &&
      (extra.castle === undefined || m.castle === extra.castle) &&
      (extra.promotion === undefined || m.promotion === extra.promotion) &&
      (extra.capture === undefined || m.capture === extra.capture)
  );
}

test('starting position perft depths 1, 2, 3 match known values', () => {
  const pos = startingPosition();
  assert.equal(perft(pos, 1), 20);
  assert.equal(perft(pos, 2), 400);
  assert.equal(perft(pos, 3), 8902);
});

test('FEN parsing and serialization round-trip for both sides to move', () => {
  const start = parseFen(STARTING_FEN);
  assert.equal(toFen(start), STARTING_FEN);
  assert.equal(start.turn, 'w');
  assert.equal(start.board[0][4], 'k');
  assert.equal(start.board[7][4], 'K');
  assert.equal(start.board[6][0], 'P');
  assert.equal(start.board[1][7], 'p');

  const whiteToMove = '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1';
  const blackToMove = '4k3/8/8/8/8/8/4P3/4K3 b - - 3 12';
  assert.equal(toFen(parseFen(whiteToMove)), whiteToMove);
  assert.equal(toFen(parseFen(blackToMove)), blackToMove);
  assert.equal(parseFen(blackToMove).turn, 'b');
  // Black is the side to move, so its king (on row 0) has legal moves.
  const blackMoves = generateLegalMoves(parseFen(blackToMove));
  assert.equal(blackMoves.length, 5);
  assert.ok(blackMoves.every((m) => m.fromR === 0 && m.fromC === 4));
});

test('FEN en passant field is parsed/stored but ignored for move generation', () => {
  const fen = '4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1';
  const pos = parseFen(fen);
  assert.equal(pos.ep, 'd6');
  assert.equal(toFen(pos), fen);
  const pawnMoves = generateLegalMovesForSquare(pos, 3, 4);
  assert.equal(pawnMoves.length, 1);
  assert.deepEqual(
    { toR: pawnMoves[0].toR, toC: pawnMoves[0].toC },
    { toR: 2, toC: 4 }
  );
  // After any move the en passant field is cleared.
  const next = makeMove(pos, pawnMoves[0]);
  assert.equal(toFen(next).split(' ')[3], '-');
});

test('castling is generated for both sides and mapped to final king destinations', () => {
  const white = parseFen('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  const whiteKingMoves = generateLegalMovesForSquare(white, 7, 4);
  assert.ok(hasMove(whiteKingMoves, 7, 6, { castle: 'k' }));
  assert.ok(hasMove(whiteKingMoves, 7, 2, { castle: 'q' }));

  const black = parseFen('r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1');
  const blackKingMoves = generateLegalMovesForSquare(black, 0, 4);
  assert.ok(hasMove(blackKingMoves, 0, 6, { castle: 'k' }));
  assert.ok(hasMove(blackKingMoves, 0, 2, { castle: 'q' }));
});

test('castling illegal through check, in check, missing rights, occupied path, or missing rook', () => {
  // f1 attacked (but king not in check) blocks kingside only.
  const throughCheck = movesFrom('4kr2/8/8/8/8/8/8/R3K2R w KQ - 0 1', 7, 4);
  assert.ok(!hasMove(throughCheck, 7, 6, { castle: 'k' }));
  assert.ok(hasMove(throughCheck, 7, 2, { castle: 'q' }));

  // King is currently in check -> neither side legal.
  const inCheck = movesFrom('k3r3/8/8/8/8/8/8/R3K2R w KQ - 0 1', 7, 4);
  assert.ok(!hasMove(inCheck, 7, 6));
  assert.ok(!hasMove(inCheck, 7, 2));

  // Only queenside right available.
  const noKingRight = movesFrom('r3k2r/8/8/8/8/8/8/R3K2R w Q - 0 1', 7, 4);
  assert.ok(!hasMove(noKingRight, 7, 6, { castle: 'k' }));
  assert.ok(hasMove(noKingRight, 7, 2, { castle: 'q' }));

  // Bishop on f1 blocks kingside, queenside still legal.
  const bishopBlocksKingside = movesFrom('r3k2r/8/8/8/8/8/8/R3KB1R w KQ - 0 1', 7, 4);
  assert.ok(!hasMove(bishopBlocksKingside, 7, 6, { castle: 'k' }));
  assert.ok(hasMove(bishopBlocksKingside, 7, 2, { castle: 'q' }));

  // Knight on b1 blocks queenside, kingside still legal.
  const knightBlocksQueenside = movesFrom('r3k2r/8/8/8/8/8/8/RN2K2R w KQ - 0 1', 7, 4);
  assert.ok(hasMove(knightBlocksQueenside, 7, 6, { castle: 'k' }));
  assert.ok(!hasMove(knightBlocksQueenside, 7, 2, { castle: 'q' }));

  // Castling right present but a1 rook missing -> queenside handled gracefully as unavailable.
  const missingRook = movesFrom('r3k2r/8/8/8/8/8/8/4K2R w KQkq - 0 1', 7, 4);
  assert.ok(hasMove(missingRook, 7, 6, { castle: 'k' }));
  assert.ok(!hasMove(missingRook, 7, 2, { castle: 'q' }));
});

test('makeMove castling moves the rook, updates castling rights, and leaves input untouched', () => {
  const base = parseFen('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  const baseFen = toFen(base);
  const castleK = generateLegalMovesForSquare(base, 7, 4).find((m) => m.castle === 'k');
  const after = makeMove(base, castleK);

  assert.equal(toFen(base), baseFen);
  assert.equal(base.board[7][4], 'K');
  assert.equal(base.board[7][7], 'R');
  assert.equal(after.board[7][4], null);
  assert.equal(after.board[7][6], 'K');
  assert.equal(after.board[7][7], null);
  assert.equal(after.board[7][5], 'R');
  assert.equal(after.turn, 'b');
  assert.equal(after.castling, 'kq');

  const castleQ = generateLegalMovesForSquare(base, 7, 4).find((m) => m.castle === 'q');
  const afterQ = makeMove(base, castleQ);
  assert.equal(afterQ.board[7][2], 'K');
  assert.equal(afterQ.board[7][3], 'R');
  assert.equal(afterQ.board[7][0], null);
  assert.equal(afterQ.castling, 'kq');
});

test('moving or capturing a rook updates castling rights', () => {
  const base = parseFen('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  const a1a2 = uciToMove(base, 'a1a2');
  assert.ok(a1a2);
  const afterRookMove = makeMove(base, a1a2);
  assert.equal(afterRookMove.castling, 'Kkq');

  const rookCaptureBase = parseFen('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  const h1h8 = uciToMove(rookCaptureBase, 'h1h8');
  assert.ok(h1h8);
  assert.equal(h1h8.capture, true);
  const afterCapture = makeMove(rookCaptureBase, h1h8);
  assert.equal(afterCapture.castling, 'Qq');
});

test('pinned pieces cannot expose their own king', () => {
  const rookPinFen = 'k3r3/8/8/8/8/8/4R3/4K3 w - - 0 1';
  const rookMoves = movesFrom(rookPinFen, 6, 4);
  assert.equal(rookMoves.length, 6);
  for (const m of rookMoves) {
    assert.equal(m.fromC, 4);
    assert.equal(m.toC, 4);
  }
  assert.ok(hasMove(rookMoves, 0, 4, { capture: true }));

  const knightPinFen = 'k3r3/8/8/8/8/8/4N3/4K3 w - - 0 1';
  const knightMoves = movesFrom(knightPinFen, 6, 4);
  assert.equal(knightMoves.length, 0);
});

test('side in check must resolve check and cannot capture a defended piece with the king', () => {
  const evadeFen = '1k2r3/8/8/8/8/8/R7/4K3 w - - 0 1';
  const pos = parseFen(evadeFen);
  assert.equal(isInCheck(pos, 'w'), true);
  const legal = generateLegalMoves(pos);
  const ucis = legal.map(moveToUci).sort();
  assert.deepEqual(ucis, ['a2e2', 'e1d1', 'e1d2', 'e1f1', 'e1f2']);

  const defendedRookFen = 'k3r3/8/8/8/8/8/4r3/4K3 w - - 0 1';
  const pos2 = parseFen(defendedRookFen);
  assert.equal(isInCheck(pos2, 'w'), true);
  const legal2 = generateLegalMoves(pos2);
  assert.deepEqual(legal2.map(moveToUci).sort(), ['e1d1', 'e1f1']);
  assert.ok(!legal2.some((m) => m.toR === 6 && m.toC === 4));
});

test('pawn attacks are diagonal only and work for both colors', () => {
  const whiteFen = '4k3/8/8/3p1p2/4P3/8/8/4K3 w - - 0 1';
  const whiteMoves = movesFrom(whiteFen, 4, 4);
  assert.equal(whiteMoves.length, 3);
  assert.ok(hasMove(whiteMoves, 3, 4, { capture: false }));
  assert.ok(hasMove(whiteMoves, 3, 3, { capture: true }));
  assert.ok(hasMove(whiteMoves, 3, 5, { capture: true }));

  const blackFen = '4k3/8/8/4p3/3P1P2/8/8/4K3 b - - 0 1';
  const blackMoves = movesFrom(blackFen, 3, 4);
  assert.equal(blackMoves.length, 3);
  assert.ok(hasMove(blackMoves, 4, 4, { capture: false }));
  assert.ok(hasMove(blackMoves, 4, 3, { capture: true }));
  assert.ok(hasMove(blackMoves, 4, 5, { capture: true }));

  // Black pawn on d2 checks the white king on e1.
  const pawnCheck = parseFen('4k3/8/8/8/8/8/3p4/4K3 w - - 0 1');
  assert.equal(isInCheck(pawnCheck, 'w'), true);
  assert.equal(isInCheck(pawnCheck, 'b'), false);
});

test('check detection handles sliding, blocked, knight, and pawn checks', () => {
  const openRookCheck = parseFen('k3r3/8/8/8/8/8/8/4K3 w - - 0 1');
  assert.equal(isInCheck(openRookCheck, 'w'), true);

  const blockedRook = parseFen('k3r3/8/8/8/8/8/4P3/4K3 w - - 0 1');
  assert.equal(isInCheck(blockedRook, 'w'), false);

  const knightCheck = parseFen('4k3/8/8/8/8/5n2/8/4K3 w - - 0 1');
  // Knight on f3 (row5, col5) attacks e1 (row7, col4).
  assert.equal(isInCheck(knightCheck, 'w'), true);

  const bishopCheck = parseFen('4k3/8/8/8/8/8/3b4/4K3 w - - 0 1');
  // Bishop on d2 (row6, col3) attacks e1 (row7, col4).
  assert.equal(isInCheck(bishopCheck, 'w'), true);
});

test('checkmate detection: back-rank mate and smothered mate', () => {
  const backRank = parseFen('R5k1/5ppp/8/8/8/8/8/4K3 b - - 0 1');
  assert.equal(generateLegalMoves(backRank).length, 0);
  assert.deepEqual(getTerminalResult(backRank), {
    over: true,
    reason: 'checkmate',
    winner: 'w'
  });

  const smothered = parseFen('6rk/5Npp/8/8/8/8/8/4K3 b - - 0 1');
  assert.equal(isInCheck(smothered, 'b'), true);
  assert.equal(generateLegalMoves(smothered).length, 0);
  assert.deepEqual(getTerminalResult(smothered), {
    over: true,
    reason: 'checkmate',
    winner: 'w'
  });

  // White getting mated by black: mirrored back-rank style on h1.
  const blackWins = parseFen('4k3/8/8/8/8/8/5PPP/r6K w - - 0 1');
  assert.equal(isInCheck(blackWins, 'w'), true);
  assert.equal(generateLegalMoves(blackWins).length, 0);
  assert.deepEqual(getTerminalResult(blackWins), {
    over: true,
    reason: 'checkmate',
    winner: 'b'
  });
});

test('stalemate detection returns draw result with no winner', () => {
  const stalemate = parseFen('7k/5K2/6Q1/8/8/8/8/8 b - - 0 1');
  assert.equal(isInCheck(stalemate, 'b'), false);
  assert.equal(generateLegalMoves(stalemate).length, 0);
  assert.deepEqual(getTerminalResult(stalemate), {
    over: true,
    reason: 'stalemate',
    winner: null
  });

  const ongoing = startingPosition();
  assert.deepEqual(getTerminalResult(ongoing), {
    over: false,
    reason: null,
    winner: null
  });
});

test('pawn promotion is always to queen for both colors, including captures', () => {
  const whiteFen = '4k3/P7/8/8/8/8/8/4K3 w - - 0 1';
  const whitePos = parseFen(whiteFen);
  const forward = movesFrom(whiteFen, 1, 0);
  assert.equal(forward.length, 1);
  assert.equal(forward[0].promotion, 'q');
  assert.ok(hasMove(forward, 0, 0, { promotion: 'q', capture: false }));
  const promoted = makeMove(whitePos, forward[0]);
  assert.equal(promoted.board[0][0], 'Q');

  const captureFen = '1r2k3/P7/8/8/8/8/8/4K3 w - - 0 1';
  const capturePos = parseFen(captureFen);
  const captureMoves = movesFrom(captureFen, 1, 0);
  assert.equal(captureMoves.length, 2);
  assert.ok(hasMove(captureMoves, 0, 1, { capture: true, promotion: 'q' }));
  const captureMove = captureMoves.find((m) => m.toC === 1);
  assert.equal(moveToUci(captureMove), 'a7b8q');
  const afterCapture = makeMove(capturePos, captureMove);
  assert.equal(afterCapture.board[0][1], 'Q');
  assert.equal(afterCapture.board[0][0], null);

  const blackFen = '4k3/8/8/8/8/8/7p/4K3 b - - 0 1';
  const blackPos = parseFen(blackFen);
  const blackPromo = movesFrom(blackFen, 6, 7);
  assert.equal(blackPromo.length, 1);
  assert.ok(hasMove(blackPromo, 7, 7, { promotion: 'q', capture: false }));
  const blackAfter = makeMove(blackPos, blackPromo[0]);
  assert.equal(blackAfter.board[7][7], 'q');
});

test('makeMove is immutable and preserves the input position exactly', () => {
  const pos = startingPosition();
  const beforeFen = toFen(pos);
  const beforeBoard = JSON.stringify(pos.board);
  const beforeKey = positionKey(pos);

  const e2e4 = uciToMove(pos, 'e2e4');
  assert.ok(e2e4);
  const after1 = makeMove(pos, e2e4);
  assert.equal(toFen(pos), beforeFen);
  assert.equal(JSON.stringify(pos.board), beforeBoard);
  assert.equal(positionKey(pos), beforeKey);
  assert.notEqual(positionKey(after1), beforeKey);
  assert.equal(after1.board[4][4], 'P');
  assert.equal(after1.board[6][4], null);

  // Re-applying the same move to the untouched position gives identical state.
  const after1Again = makeMove(pos, e2e4);
  assert.equal(toFen(after1Again), toFen(after1));

  // Applying a follow-up move does not mutate earlier states.
  const d7d5 = uciToMove(after1, 'd7d5');
  assert.ok(d7d5);
  const after2 = makeMove(after1, d7d5);
  assert.equal(toFen(after1), toFen(after1Again));
  assert.equal(toFen(pos), beforeFen);
  assert.equal(after2.board[3][3], 'p');
  assert.equal(after2.turn, 'w');

  // Undo-style check via FEN round-trip reconstruction.
  const reconstructed = parseFen(beforeFen);
  assert.equal(toFen(reconstructed), beforeFen);
  assert.equal(positionKey(reconstructed), beforeKey);
});

test('positionKey is sensitive to side to move, castling rights, and placement', () => {
  const start = startingPosition();
  const startKey = positionKey(start);

  const blackToMove = parseFen(STARTING_FEN.replace(' w ', ' b '));
  assert.notEqual(positionKey(blackToMove), startKey);

  const fewerCastles = parseFen(STARTING_FEN.replace('KQkq', 'KQk'));
  assert.notEqual(positionKey(fewerCastles), startKey);

  const noCastles = parseFen(STARTING_FEN.replace('KQkq', '-'));
  assert.notEqual(positionKey(noCastles), startKey);
  assert.notEqual(positionKey(noCastles), positionKey(fewerCastles));

  const movedPawn = makeMove(start, uciToMove(start, 'e2e4'));
  assert.notEqual(positionKey(movedPawn), startKey);

  // Castling rights are canonicalized, and counters do not affect the key.
  const reorderedRights = parseFen(STARTING_FEN.replace('KQkq', 'qkQK'));
  assert.equal(positionKey(reorderedRights), startKey);
  const differentClock = parseFen(STARTING_FEN.replace(/ 0 1$/, ' 7 42'));
  assert.equal(positionKey(differentClock), startKey);
});

test('UCI helpers round-trip moves for both colors', () => {
  const pos = startingPosition();
  const e2e4 = uciToMove(pos, 'e2e4');
  assert.ok(e2e4);
  assert.equal(moveToUci(e2e4), 'e2e4');
  assert.equal(uciToMove(pos, 'e2e5'), null);

  const next = makeMove(pos, e2e4);
  const e7e5 = uciToMove(next, 'e7e5');
  assert.ok(e7e5);
  assert.equal(moveToUci(e7e5), 'e7e5');
});

test('Classic policy is deterministic with injected RNG and consumes RNG in the legacy order', () => {
  const pos = startingPosition();
  const legalCount = generateLegalMoves(pos).length;
  let calls = 0;
  const base = mulberry32(12345);
  const counting = () => {
    calls++;
    return base();
  };
  const first = chooseClassicMove(pos, { rng: counting });
  assert.ok(first);
  assert.equal(calls, legalCount + 1);

  const second = chooseClassicMove(pos, { rng: mulberry32(12345) });
  assert.ok(second);
  assert.deepEqual(
    { fromR: second.fromR, fromC: second.fromC, toR: second.toR, toC: second.toC },
    { fromR: first.fromR, fromC: first.fromC, toR: first.toR, toC: first.toC }
  );

  // Obvious queen capture is selected when jitter is neutral.
  const capturePos = parseFen('q3k3/8/8/8/8/8/8/R3K3 w - - 0 1');
  const chosen = chooseClassicMove(capturePos, { rng: () => 0.5 });
  assert.ok(chosen);
  assert.equal(moveToUci(chosen), 'a1a8');
  assert.equal(chosen.capture, true);
});
