// Headless "Classic" one-ply heuristic policy.
//
// This reproduces the live engine's chooseSmartAIMove scoring and selection
// exactly, including RNG call order (one jitter call per legal move in
// iteration order, then one candidate-pick call at the end). The simulated
// board intentionally mirrors the original engine's raw simulation:
//   - pieces are moved without performing promotion or castling rook movement
//   - opponent recapture threat uses raw pseudo moves on that simulated board
//   - the original inner-loop break semantics are preserved

import {
  colorOf,
  generateLegalMoves,
  generatePseudoMovesForSquare,
  isInCheck,
  typeOf
} from './chessRules.js';

export const CLASSIC_PIECE_VALUES = {
  pawn: 100,
  knight: 320,
  bishop: 330,
  rook: 500,
  queen: 900,
  king: 20000
};

function simulateRawMove(pos, move, piece) {
  const board = pos.board.slice();
  const fromRow = pos.board[move.fromR].slice();
  board[move.fromR] = fromRow;
  const toRow = move.toR === move.fromR ? fromRow : pos.board[move.toR].slice();
  board[move.toR] = toRow;
  fromRow[move.fromC] = null;
  toRow[move.toC] = piece;
  return {
    board,
    turn: pos.turn === 'w' ? 'b' : 'w',
    castling: '',
    ep: null,
    halfmove: 0,
    fullmove: pos.fullmove
  };
}

export function chooseClassicMove(pos, options = {}) {
  const rng = options.rng || Math.random;
  const legalMoves = generateLegalMoves(pos);
  if (legalMoves.length === 0) return null;

  const color = pos.turn;
  const oppColor = color === 'w' ? 'b' : 'w';
  let bestScore = -Infinity;
  let bestCandidates = [];

  for (const move of legalMoves) {
    const piece = pos.board[move.fromR][move.fromC];
    const pieceType = typeOf(piece);
    const target = pos.board[move.toR][move.toC];
    let score = 0;

    // Material gain on capture
    if (target) {
      score += CLASSIC_PIECE_VALUES[typeOf(target)] * 1.15 - CLASSIC_PIECE_VALUES[pieceType] * 0.08;
    }

    // Center control bonus
    const centerDist = Math.abs(3.5 - move.toR) + Math.abs(3.5 - move.toC);
    score += (7 - centerDist) * 8;

    // Pawn advancement bonus
    if (pieceType === 'pawn') {
      const advance = color === 'w' ? 6 - move.toR : move.toR - 1;
      score += advance * 12;
    }

    // Simulate move exactly as the legacy engine did
    const simPos = simulateRawMove(pos, move, piece);
    if (isInCheck(simPos, oppColor)) {
      score += 45;
    }
    // Check if opponent can recapture on destination square (raw pseudo attacks)
    for (let rr = 0; rr < 8; rr++) {
      for (let cc = 0; cc < 8; cc++) {
        const opp = simPos.board[rr][cc];
        if (opp && colorOf(opp) === oppColor) {
          const oppMoves = generatePseudoMovesForSquare(simPos, rr, cc);
          if (oppMoves.some((om) => om.toR === move.toR && om.toC === move.toC)) {
            score -= CLASSIC_PIECE_VALUES[pieceType] * 0.75;
            break;
          }
        }
      }
    }

    // Small jitter so AI varies openings
    score += (rng() - 0.5) * 14;

    if (score > bestScore + 1) {
      bestScore = score;
      bestCandidates = [move];
    } else if (Math.abs(score - bestScore) <= 1) {
      bestCandidates.push(move);
    }
  }

  return bestCandidates[Math.floor(rng() * bestCandidates.length)] || legalMoves[0];
}
