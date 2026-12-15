# Walkthrough, AI architecture, and evidence

## Five-minute walkthrough

1. `npm install && npm run dev`, then open `http://localhost:3000`.
2. Enter the Sanctum. Classic is selected by default in the top HUD pill group.
3. Make a move as White. Black replies automatically (or click **AI Move** on
   demand). Click **Why this move?** to open the explanation panel; in Classic
   it lists the heuristic terms, and in Quick/Deep it shows the selected move,
   score perspective, depth, nodes, cutoffs, cache hits, and predicted line.
4. Switch to **Quick** or **Deep** mid-game. The active pill updates, any
   in-flight search is cancelled, and the next AI turn runs in a Web Worker
   without blocking camera/orbit controls.
5. Check a tactical fork (e.g. from `benchmarks/tactics.json`, fixture T11) to
   see Quick miss `Nf6+` while Deep finds it, or compare the modes on any
   position from the fixture suite.
6. Start a new game or toggle sides while a Deep search is running: the stale
   result is discarded and the board stays consistent. If a worker cannot
   start, the game falls back to a legal Classic move instead of locking.
7. Run `npm test`, `npm run test:tactics`, `npm run bench:smoke`, `npm run
   lint`, and `npm run build` to reproduce the local gates.

## Opponent modes

| Mode | Search | Options | Notes |
| --- | --- | --- | --- |
| Classic (default) | Original one-ply heuristic | Existing material/center/pawn/check/recapture scoring with jitter; injected seeded RNG available for tests/benchmarks | Preserves original behavior; no depth/nodes data shown |
| Quick | Deterministic two-ply alpha-beta | `maxDepth: 2`, TT off, ordering on | Runs in the Web Worker |
| Deep | Iterative deepening up to four plies | `maxDepth: 4`, TT on, ordering on, `nodeBudget: 45000`, `timeLimitMs: 1200` | Runs in the Web Worker; returns last completed iteration |

Search results report `{ move, score, scorePerspective: 'side-to-move', depth,
completedDepth, nodes, cutoffs, cacheHits, pv, elapsedMs, stopReason,
terminal }`. Mate scores are `+/- (1000000 - plies)` so faster mates are
preferred and forced losses are delayed. The transposition table is bounded
and keyed by placement + side to move + castling rights.

## Architecture

```text
src/App.tsx (React HUD: AI mode pills, Why this move? panel, cleanup)
        |
        v
src/wizardChessEngine.js (Three.js scene + game state)
   |        |                     |
   |        +--> src/chessRules.js (headless immutable rules, FEN/UCI, perft)
   |        +--> src/chessClassic.js (seeded Classic policy, used by engine + bench)
   |        +--> src/aiModes.js (mode presets/budgets)
   |
   +--> Classic: synchronous chooseClassicMove -> executeChessMove
   |
   +--> Quick/Deep: new Worker(new URL('./aiWorker.js', import.meta.url))
              |
              v
        src/aiWorker.js --> src/chessSearch.js
              |                evaluation, reference negamax, alpha-beta,
              |                bounded TT, iterative deepening, quiescence
              v
        result { id, type, result } -> validate request/generation/live legality
                                   -> executeChessMove + Why-this-move insight
```

`chessRules.js`, `chessClassic.js`, and `chessSearch.js` have no DOM/Three
dependencies and run in the browser, Worker, and Node. Search never calls
`executeChessMove`, mutates the live scene, plays audio, or sends multiplayer
events.

## Benchmark reproduction

```sh
npm run test:tactics      # node --test test/tactics.test.mjs
npm run bench:smoke       # deterministic legality/replay smoke matches
npm run bench:tournament  # node scripts/bench.mjs all --out benchmarks/results.json --md benchmarks/results.md
```

`bench:smoke` runs four deterministic games with fixed node budgets and checks
move legality, no duplicate commits, replay reconstruction of the final
position, and identical reruns. No timing-based thresholds are used in CI.
The full tournament takes roughly four minutes on the recorded hardware; its
manifest records commit SHA, runtime, hardware, seeds, openings, budgets,
algorithm settings, adjudication, and suite version.

### Measured summary

- **Tactics (24 authored, 8 held-out, strict expected moves):** Classic seed 42
  scored 20/24 (6/8 held-out), Quick 17/24 (6/8), Deep 20/24 (7/8). Deep fixed
  Quick's T11/T12 fork and T14 skewer misses. Retained failures: Deep's T03,
  T22, T23 choices are also immediate mates under the rules, and T05 has two
  winning captures; the single-entry `expectedMoves` is stricter than the
  stated outcome. Details are in `benchmarks/results.md`.
- **Primary tournament B vs E:** 100 games (10 openings x 5 seeds x 2 colors),
  B 1 win / 20 draws / 79 losses (11.0%, 11.7% excluding 6 duplicate histories),
  E 89.0%. No illegal moves or unfinished games. E averaged ~2488 nodes/move
  (budget 2500), median 35.9 ms, p95 48.2 ms per move in that match.
- **Secondary matches:** A-B 32.5% (A), B-C 15.0% (B), C-D 20.0% (C), D-E 60.0%
  (D). C-D and D-E use 10 games each and are deliberately small samples.

## Known limitations and untested paths

- Rules intentionally omit en passant, underpromotion, threefold repetition,
  fifty-move, and insufficient-material draws (matching the pre-existing live
  game). Benchmark adjudication adds explicit insufficient-material and
  max-80-ply draws for tournament completion.
- The tactical suite is small and authored for this project; some mate
  fixtures have multiple valid moves and strict single-move expectations, as
  recorded in the retained failures.
- Browser manual checks still required: each mode, rapid resets and side
  switches during Deep search, manual/auto turns, checkmate/stalemate, worker
  failure fallback, responsive camera during Deep search, narrow/desktop
  layouts, and existing demo/replay/multiplayer/audio paths.
- `GEMINI_API_KEY` is only needed for `/api/dialogue/bake`; search and tests
  require no key, network inference, or GPU.

## Proposed GitHub About copy

> Play 3D chess against a classic heuristic or a deeper alpha-beta opponent.
> Inspect predicted lines and replay seeded matches in a headless benchmark.
