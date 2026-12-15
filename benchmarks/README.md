# Tactical evaluation suite

`tactics.json` is a curated, engine-independent tactical benchmark for comparing
Classic with stronger search modes. All 24 positions were authored by hand for
this project from chess knowledge (no engine, tablebase, or search-derived
answers). Positions use the rules implemented in `src/chessRules.js`: queen-only
promotion, no en passant, castling supported, no fifty-move/threefold/insufficient-
material draws.

## Fixture schema

```json
{
  "id": "T01",
  "category": "mate-in-1",
  "fen": "...",
  "turn": "w",
  "expectedMoves": ["e1e8"],
  "forbiddenMoves": ["b1b7"],
  "outcome": "mate",
  "mateIn": 1,
  "rationale": "Why the move works and, for traps, why the forbidden move fails.",
  "source": "authored",
  "heldOut": false
}
```

- `id`: unique fixture id (`T01`..`T24`).
- `category`: one of `mate-in-1`, `hanging-piece`, `recapture`, `fork`, `pin`,
  `skewer`, `defense`, `avoid-poisoned-capture`, `endgame-promotion`,
  `depth-benefit`.
- `fen` / `turn`: legal FEN placement and side to move; `turn` matches the FEN.
- `expectedMoves`: set of acceptable legal UCI moves. A single move means the
  expected answer is strict; multiple entries would mean genuinely equivalent
  alternatives. UCI promotion moves include the `q` suffix (for example `a7a8q`).
- `forbiddenMoves` (optional, `avoid-poisoned-capture` only): legal but losing
  tempting captures that must not be selected.
- `outcome`: `mate`, `win-material`, `defend`, or `promotion`.
- `mateIn` (optional, mate fixtures): mate distance in plies (`1` or `2`).
- `source`: `authored` for every entry (authored for this project).
- `heldOut`: `true` marks the evaluation hold-out subset.

## Counts

- 24 positions total: 15 White to move, 9 Black to move.
- Categories: `mate-in-1` 4, `hanging-piece` 3, `recapture` 3, `fork` 3,
  `pin` 1, `skewer` 1, `defense` 2, `avoid-poisoned-capture` 3,
  `endgame-promotion` 2, `depth-benefit` 2.
- Held-out IDs (8): `T02`, `T06`, `T10`, `T12`, `T15`, `T19`, `T21`, `T23`.
  Both colors and a mix of categories are represented in the held-out subset.

## Validation rules

Each fixture was checked with a temporary Node script using `src/chessRules.js`
(`parseFen`, `generateLegalMoves`, `uciToMove`, `moveToUci`, `makeMove`,
`getTerminalResult`, `isInCheck`):

- FEN parses; exactly one king per side; no pawns on rank 1/8; castling rights
  (none are used in this suite) are consistent with king/rook placement.
- Side to move matches `turn`; side not to move is not in check; initial
  position is not already terminal.
- Every `expectedMoves` / `forbiddenMoves` entry is legal and canonical
  according to `moveToUci`.
- Mate-in-1 expected moves yield `reason: "checkmate"` with the mover as winner
  and zero legal replies.
- Mate-in-2 expected first moves are non-terminal, and every legal opponent
  reply allows a mate-in-1 (T22: `e1e8 a8e8 a4e8#`; T23:
  `e8e1 a1e1 a5e1#`).
- Fork fixtures verify the moved piece attacks both targets and that after
  every legal opponent reply the follower can capture a forked piece (T11/T12
  keep the forking knight and take queen/rook; T24 captures one of the knights).
- Skewer T14 verifies `b1a2` is legal and after every black king reply `Bxg8`
  wins the rook with no recapture.
- Defense fixtures T15/T16 are checks with the expected block as the only legal
  response; the line after the block does not allow mate-in-1.
- Poisoned-capture fixtures verify the forbidden move is legal and immediately
  punishable by a recapture (`Qxb7?? Rxb7`, `Qxh2+?? Kxh2`, `Qxa7?? Nxa7`).
- Promotion fixtures verify the expected move produces a queen and gives check.
- For T24, T11, T12, and T14, all legal opponent replies were enumerated to
  confirm the follow-up capture is legal.
