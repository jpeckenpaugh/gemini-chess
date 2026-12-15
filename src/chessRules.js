// Headless chess rules for Wizard Chess.
//
// This module has no THREE/DOM dependencies and works in the browser, a Web
// Worker, and Node tests.
//
// Position representation (plain, JSON-serializable object):
//   {
//     board: Array(8).fill().map(() => Array(8).fill(null)),
//     turn: 'w' | 'b',
//     castling: string containing a subset of 'KQkq' (canonical order),
//     ep: string | null,     // FEN en-passant square, parsed/stored only
//     halfmove: number,      // FEN halfmove clock
//     fullmove: number       // FEN fullmove number
//   }
//
// Coordinates match the 3D engine:
//   row 0 = rank 8 (black home rank), row 7 = rank 1 (white home rank)
//   col 0 = file a, col 7 = file h
//   White pawns move toward row 0 (dir -1); black toward row 7 (dir +1).
//
// Pieces are single characters, or null for an empty square:
//   White: 'P' pawn, 'N' knight, 'B' bishop, 'R' rook, 'Q' queen, 'K' king
//   Black: 'p' pawn, 'n' knight, 'b' bishop, 'r' rook, 'q' queen, 'k' king
//
// Castling moves use `{ castle: 'k' | 'q' }` and the final king destination
// (g1/c1 for White, g8/c8 for Black), matching the live engine.
//
// Explicitly unsupported (documented limitations):
//   - En passant: the FEN en-passant field is parsed and stored but ignored by
//     move generation, adjudication, and positionKey().
//   - Underpromotion: every promotion is always to a queen.
//   - Threefold repetition, fifty-move rule, and insufficient-material draws.
//
// A missing king is treated as "in check" (matching the live engine's legacy
// isKingInCheck behavior). Missing kings/rooks simply make castling rights
// unusable.

export const STARTING_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const PIECE_TYPES_BY_CHAR = {
  p: 'pawn',
  n: 'knight',
  b: 'bishop',
  r: 'rook',
  q: 'queen',
  k: 'king'
};

export const PIECE_CHARS_BY_TYPE = {
  pawn: 'p',
  knight: 'n',
  bishop: 'b',
  rook: 'r',
  queen: 'q',
  king: 'k'
};

export function colorOf(piece) {
  if (!piece) return null;
  return piece >= 'A' && piece <= 'Z' ? 'w' : 'b';
}

export function typeOf(piece) {
  if (!piece) return null;
  return PIECE_TYPES_BY_CHAR[piece.toLowerCase()] || null;
}

export function charForPiece(type, color) {
  const base = PIECE_CHARS_BY_TYPE[type];
  if (!base) return null;
  return color === 'w' ? base.toUpperCase() : base;
}

const KNIGHT_OFFSETS = [
  [-2, -1], [-2, 1], [-1, -2], [-1, 2],
  [1, -2], [1, 2], [2, -1], [2, 1]
];

const ORTHO_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const DIAG_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

function parseCastlingRights(str) {
  const source = str && str !== '-' ? str : '';
  let out = '';
  for (const ch of 'KQkq') {
    if (source.includes(ch)) out += ch;
  }
  return out;
}

function removeRights(rights, chars) {
  let out = '';
  for (const ch of rights) {
    if (!chars.includes(ch)) out += ch;
  }
  return out;
}

export function parseFen(fen) {
  const parts = String(fen || '').trim().split(/\s+/);
  if (parts.length < 4) {
    throw new Error(`Invalid FEN: ${fen}`);
  }
  const [placement, turn, castlingStr, epStr] = parts;
  const rankStrings = placement.split('/');
  if (rankStrings.length !== 8) {
    throw new Error(`Invalid FEN rank count: ${fen}`);
  }

  const board = [];
  for (const rankStr of rankStrings) {
    const row = [];
    for (const ch of rankStr) {
      if (ch >= '1' && ch <= '8') {
        const count = ch.charCodeAt(0) - 48;
        for (let i = 0; i < count; i++) row.push(null);
      } else if (ch.toLowerCase() in PIECE_TYPES_BY_CHAR) {
        row.push(ch);
      } else {
        throw new Error(`Invalid FEN piece '${ch}': ${fen}`);
      }
    }
    if (row.length !== 8) {
      throw new Error(`Invalid FEN rank width: ${fen}`);
    }
    board.push(row);
  }

  if (turn !== 'w' && turn !== 'b') {
    throw new Error(`Invalid FEN side to move: ${fen}`);
  }

  const ep = epStr && epStr !== '-' ? epStr.toLowerCase() : null;
  const halfmove = parts[4] !== undefined && parts[4] !== '' ? parseInt(parts[4], 10) : 0;
  const fullmove = parts[5] !== undefined && parts[5] !== '' ? parseInt(parts[5], 10) : 1;

  return {
    board,
    turn,
    castling: parseCastlingRights(castlingStr),
    ep,
    halfmove: Number.isFinite(halfmove) ? halfmove : 0,
    fullmove: Number.isFinite(fullmove) ? fullmove : 1
  };
}

export function toFen(pos) {
  let placement = '';
  for (let r = 0; r < 8; r++) {
    let empty = 0;
    for (let c = 0; c < 8; c++) {
      const piece = pos.board[r][c];
      if (!piece) {
        empty++;
      } else {
        if (empty > 0) {
          placement += String(empty);
          empty = 0;
        }
        placement += piece;
      }
    }
    if (empty > 0) placement += String(empty);
    if (r < 7) placement += '/';
  }
  return [
    placement,
    pos.turn,
    pos.castling || '-',
    pos.ep || '-',
    pos.halfmove !== undefined ? pos.halfmove : 0,
    pos.fullmove !== undefined ? pos.fullmove : 1
  ].join(' ');
}

export function startingPosition() {
  return parseFen(STARTING_FEN);
}

export function clonePosition(pos) {
  return {
    board: pos.board.map((row) => row.slice()),
    turn: pos.turn,
    castling: pos.castling || '',
    ep: pos.ep || null,
    halfmove: pos.halfmove !== undefined ? pos.halfmove : 0,
    fullmove: pos.fullmove !== undefined ? pos.fullmove : 1
  };
}

export function positionKey(pos) {
  // En passant is not implemented, so the key covers placement, side to move,
  // and castling rights only.
  return toFen(pos).split(' ').slice(0, 3).join(' ');
}

export function isSquareAttacked(board, r, c, byColor) {
  const isWhite = byColor === 'w';
  const pawnChar = isWhite ? 'P' : 'p';
  const pawnRow = isWhite ? r + 1 : r - 1;
  if (pawnRow >= 0 && pawnRow < 8) {
    if (c - 1 >= 0 && board[pawnRow][c - 1] === pawnChar) return true;
    if (c + 1 < 8 && board[pawnRow][c + 1] === pawnChar) return true;
  }

  const knightChar = isWhite ? 'N' : 'n';
  for (const [dr, dc] of KNIGHT_OFFSETS) {
    const nr = r + dr;
    const nc = c + dc;
    if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && board[nr][nc] === knightChar) {
      return true;
    }
  }

  const kingChar = isWhite ? 'K' : 'k';
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const nr = r + dr;
      const nc = c + dc;
      if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && board[nr][nc] === kingChar) {
        return true;
      }
    }
  }

  const rookChar = isWhite ? 'R' : 'r';
  const bishopChar = isWhite ? 'B' : 'b';
  const queenChar = isWhite ? 'Q' : 'q';

  for (const [dr, dc] of ORTHO_DIRS) {
    for (let step = 1; step < 8; step++) {
      const nr = r + dr * step;
      const nc = c + dc * step;
      if (nr < 0 || nr >= 8 || nc < 0 || nc >= 8) break;
      const piece = board[nr][nc];
      if (piece) {
        if (piece === rookChar || piece === queenChar) return true;
        break;
      }
    }
  }

  for (const [dr, dc] of DIAG_DIRS) {
    for (let step = 1; step < 8; step++) {
      const nr = r + dr * step;
      const nc = c + dc * step;
      if (nr < 0 || nr >= 8 || nc < 0 || nc >= 8) break;
      const piece = board[nr][nc];
      if (piece) {
        if (piece === bishopChar || piece === queenChar) return true;
        break;
      }
    }
  }

  return false;
}

export function isInCheckBoard(board, color) {
  const kingChar = color === 'w' ? 'K' : 'k';
  let kingR = -1;
  let kingC = -1;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if (board[r][c] === kingChar) {
        kingR = r;
        kingC = c;
        break;
      }
    }
  }
  // Match legacy live-engine semantics: no king means "in check".
  if (kingR === -1) return true;
  return isSquareAttacked(board, kingR, kingC, color === 'w' ? 'b' : 'w');
}

export function isInCheck(pos, color = pos.turn) {
  return isInCheckBoard(pos.board, color);
}

// Generates pseudo-legal moves for the piece on (r, c). The move order matches
// the legacy engine's getPseudoMovesForPiece so AI RNG consumption is stable.
// Castling is not included here; it is added during legal move generation.
export function generatePseudoMovesForSquare(pos, r, c) {
  const board = pos.board;
  const piece = board[r]?.[c];
  if (!piece) return [];

  const color = colorOf(piece);
  const type = typeOf(piece);
  const isWhite = color === 'w';
  const dir = isWhite ? -1 : 1;
  const moves = [];

  const addPseudo = (nr, nc, capture) => {
    const move = { fromR: r, fromC: c, toR: nr, toC: nc, capture: Boolean(capture) };
    if (type === 'pawn' && (nr === 0 || nr === 7)) {
      move.promotion = 'q';
    }
    moves.push(move);
  };

  if (type === 'pawn') {
    const r1 = r + dir;
    if (r1 >= 0 && r1 < 8 && !board[r1][c]) {
      addPseudo(r1, c, false);
      const startRow = isWhite ? 6 : 1;
      const r2 = r + dir * 2;
      if (r === startRow && !board[r2][c]) {
        addPseudo(r2, c, false);
      }
    }
    for (const dc of [-1, 1]) {
      const nc = c + dc;
      if (r1 >= 0 && r1 < 8 && nc >= 0 && nc < 8) {
        const target = board[r1][nc];
        if (target && colorOf(target) !== color) {
          addPseudo(r1, nc, true);
        }
      }
    }
  } else if (type === 'knight') {
    for (const [dr, dc] of KNIGHT_OFFSETS) {
      const nr = r + dr;
      const nc = c + dc;
      if (nr < 0 || nr >= 8 || nc < 0 || nc >= 8) continue;
      const target = board[nr][nc];
      if (!target) addPseudo(nr, nc, false);
      else if (colorOf(target) !== color) addPseudo(nr, nc, true);
    }
  } else if (type === 'king') {
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        const nr = r + dr;
        const nc = c + dc;
        if (nr < 0 || nr >= 8 || nc < 0 || nc >= 8) continue;
        const target = board[nr][nc];
        if (!target) addPseudo(nr, nc, false);
        else if (colorOf(target) !== color) addPseudo(nr, nc, true);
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
          addPseudo(nr, nc, false);
        } else {
          if (colorOf(target) !== color) addPseudo(nr, nc, true);
          break;
        }
      }
    }
  }

  return moves;
}

function leavesKingInCheck(pos, move, color) {
  const board = pos.board;
  const nextBoard = board.slice();
  const fromRow = board[move.fromR].slice();
  nextBoard[move.fromR] = fromRow;
  const piece = fromRow[move.fromC];
  fromRow[move.fromC] = null;
  if (move.toR === move.fromR) {
    fromRow[move.toC] = piece;
  } else {
    const toRow = board[move.toR].slice();
    nextBoard[move.toR] = toRow;
    toRow[move.toC] = piece;
  }
  return isInCheckBoard(nextBoard, color);
}

function addCastlingMoves(pos, r, c, piece, color, legal) {
  if (typeOf(piece) !== 'king') return;
  const homeRow = color === 'w' ? 7 : 0;
  if (r !== homeRow || c !== 4) return;

  const rights = pos.castling || '';
  const kingRight = color === 'w' ? 'K' : 'k';
  const queenRight = color === 'w' ? 'Q' : 'q';
  const rookChar = color === 'w' ? 'R' : 'r';
  const oppColor = color === 'w' ? 'b' : 'w';
  const board = pos.board;

  if (isSquareAttacked(board, homeRow, 4, oppColor)) return;

  if (
    rights.includes(kingRight) &&
    board[homeRow][7] === rookChar &&
    !board[homeRow][5] &&
    !board[homeRow][6]
  ) {
    if (
      !isSquareAttacked(board, homeRow, 5, oppColor) &&
      !isSquareAttacked(board, homeRow, 6, oppColor)
    ) {
      legal.push({
        fromR: homeRow,
        fromC: 4,
        toR: homeRow,
        toC: 6,
        capture: false,
        castle: 'k'
      });
    }
  }

  if (
    rights.includes(queenRight) &&
    board[homeRow][0] === rookChar &&
    !board[homeRow][1] &&
    !board[homeRow][2] &&
    !board[homeRow][3]
  ) {
    if (
      !isSquareAttacked(board, homeRow, 3, oppColor) &&
      !isSquareAttacked(board, homeRow, 2, oppColor)
    ) {
      legal.push({
        fromR: homeRow,
        fromC: 4,
        toR: homeRow,
        toC: 2,
        capture: false,
        castle: 'q'
      });
    }
  }
}

export function generateLegalMovesForSquare(pos, r, c) {
  const piece = pos.board[r]?.[c];
  if (!piece) return [];
  const color = colorOf(piece);
  if (color !== pos.turn) return [];

  const pseudo = generatePseudoMovesForSquare(pos, r, c);
  const legal = [];
  for (const move of pseudo) {
    if (!leavesKingInCheck(pos, move, color)) {
      legal.push(move);
    }
  }
  addCastlingMoves(pos, r, c, piece, color, legal);
  return legal;
}

export function generateLegalMoves(pos) {
  const all = [];
  const color = pos.turn;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const piece = pos.board[r][c];
      if (piece && colorOf(piece) === color) {
        const moves = generateLegalMovesForSquare(pos, r, c);
        for (const move of moves) all.push(move);
      }
    }
  }
  return all;
}

export function makeMove(pos, move) {
  const { fromR, fromC, toR, toC } = move;
  const board = pos.board;
  const piece = board[fromR]?.[fromC];
  if (!piece) {
    throw new Error(`makeMove: no piece at (${fromR}, ${fromC})`);
  }

  const color = colorOf(piece);
  const type = typeOf(piece);
  const captured = board[toR]?.[toC] || null;
  const nextBoard = board.slice();
  const ensureRow = (r) => {
    if (nextBoard[r] === board[r]) {
      nextBoard[r] = board[r].slice();
    }
    return nextBoard[r];
  };

  const isCastle =
    type === 'king' &&
    (move.castle === 'k' ||
      move.castle === 'q' ||
      (fromR === toR && Math.abs(toC - fromC) === 2));

  if (isCastle) {
    const side =
      move.castle === 'k' || move.castle === 'q'
        ? move.castle
        : toC > fromC
          ? 'k'
          : 'q';
    const row = fromR;
    const rookFromC = side === 'k' ? 7 : 0;
    const rookToC = side === 'k' ? 5 : 3;
    const rook = board[row][rookFromC];
    ensureRow(row)[fromC] = null;
    ensureRow(row)[toC] = piece;
    if (rook) {
      ensureRow(row)[rookFromC] = null;
      ensureRow(row)[rookToC] = rook;
    }
  } else {
    ensureRow(fromR)[fromC] = null;
    let placed = piece;
    if (type === 'pawn' && (toR === 0 || toR === 7)) {
      // Promotion is always to a queen.
      placed = color === 'w' ? 'Q' : 'q';
    }
    ensureRow(toR)[toC] = placed;
  }

  let castling = pos.castling || '';
  if (type === 'king') {
    castling = removeRights(castling, color === 'w' ? 'KQ' : 'kq');
  } else if (type === 'rook') {
    if (color === 'w') {
      if (fromR === 7 && fromC === 0) castling = removeRights(castling, 'Q');
      if (fromR === 7 && fromC === 7) castling = removeRights(castling, 'K');
    } else {
      if (fromR === 0 && fromC === 0) castling = removeRights(castling, 'q');
      if (fromR === 0 && fromC === 7) castling = removeRights(castling, 'k');
    }
  }
  if (captured === 'R') {
    if (toR === 7 && toC === 0) castling = removeRights(castling, 'Q');
    if (toR === 7 && toC === 7) castling = removeRights(castling, 'K');
  } else if (captured === 'r') {
    if (toR === 0 && toC === 0) castling = removeRights(castling, 'q');
    if (toR === 0 && toC === 7) castling = removeRights(castling, 'k');
  }

  const isCapture = Boolean(captured);
  const halfmove =
    type === 'pawn' || isCapture ? 0 : (pos.halfmove !== undefined ? pos.halfmove : 0) + 1;
  const fullmove =
    (pos.fullmove !== undefined ? pos.fullmove : 1) + (color === 'b' ? 1 : 0);

  return {
    board: nextBoard,
    turn: color === 'w' ? 'b' : 'w',
    castling,
    ep: null,
    halfmove,
    fullmove
  };
}

export function getTerminalResult(pos) {
  const legalMoves = generateLegalMoves(pos);
  if (legalMoves.length > 0) {
    return { over: false, reason: null, winner: null };
  }
  if (isInCheck(pos, pos.turn)) {
    return {
      over: true,
      reason: 'checkmate',
      winner: pos.turn === 'w' ? 'b' : 'w'
    };
  }
  return { over: true, reason: 'stalemate', winner: null };
}

export function perft(pos, depth) {
  if (depth <= 0) return 1;
  const moves = generateLegalMoves(pos);
  if (depth === 1) return moves.length;
  let nodes = 0;
  for (const move of moves) {
    nodes += perft(makeMove(pos, move), depth - 1);
  }
  return nodes;
}

export function moveToUci(move) {
  const fromFile = String.fromCharCode(97 + move.fromC);
  const fromRank = String(8 - move.fromR);
  const toFile = String.fromCharCode(97 + move.toC);
  const toRank = String(8 - move.toR);
  let uci = `${fromFile}${fromRank}${toFile}${toRank}`;
  if (move.promotion) {
    const promo = String(move.promotion).toLowerCase();
    uci += promo.length === 1 ? promo : promo[0];
  }
  return uci;
}

export function uciToMove(pos, uci) {
  if (typeof uci !== 'string') return null;
  const match = /^([a-h])([1-8])([a-h])([1-8])([qrbn])?$/i.exec(uci.trim());
  if (!match) return null;
  const fromC = match[1].toLowerCase().charCodeAt(0) - 97;
  const fromR = 8 - parseInt(match[2], 10);
  const toC = match[3].toLowerCase().charCodeAt(0) - 97;
  const toR = 8 - parseInt(match[4], 10);
  const promo = match[5] ? match[5].toLowerCase() : null;
  if (promo && promo !== 'q') return null;
  const legalMoves = generateLegalMoves(pos);
  return (
    legalMoves.find(
      (m) => m.fromR === fromR && m.fromC === fromC && m.toR === toR && m.toC === toC
    ) || null
  );
}

// Small deterministic PRNG for reproducible "Classic" AI runs.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function nextRandom() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
