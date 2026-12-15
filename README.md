<p align="center">
  <a href="https://www.livive.net/">
    <img src="docs/assets/livive-banner.png" alt="Livive — interactive portfolio of games, AI/ML, vision, language, and dev tools" width="100%">
  </a>
</p>

# gemini-chess

A playable 3D wizard-chess duel set in a Gothic cathedral: sculpted stone armies,
cinematic melee captures, procedural sound, voice-acted battle cries, and a
heuristic AI opponent. Built with React 19, Three.js, Vite, and an Express server
with Gemini TTS tooling.

[![CI](https://github.com/jpeckenpaugh/gemini-chess/actions/workflows/ci.yml/badge.svg)](https://github.com/jpeckenpaugh/gemini-chess/actions/workflows/ci.yml)
[![Livive project](https://img.shields.io/badge/Livive-project%20page-blue.svg)](https://www.livive.net/p/gemini-chess/)

**▶ [Run the full game locally](#quick-start)** — `npm install && npm run dev` serves the playable build at `http://localhost:3000`.

<p align="center">
  <a href="https://www.livive.net/p/gemini-chess/">
    <img src="docs/assets/gemini-chess-gameplay.webp" alt="Gemini Chess gameplay: white and black sculpted stone armies on a black-and-gold chessboard inside a Gothic cathedral" width="100%">
  </a>
</p>
<p align="center"><sub>Gameplay · <a href="https://www.livive.net/p/gemini-chess/">Livive project page</a> · <a href="#quick-start">Run locally</a></sub></p>

## What it is

- **Gothic 3D board.** Three.js cathedral scene with sculpted GLB armies, PMREM
  lighting, orbit controls, and player/overhead/side/cathedral camera presets.
- **Cinematic combat.** Weapon swings, melee impacts, stone-shatter debris, and
  piece-slide animations, paired with procedural Web Audio SFX for selection,
  check, and checkmate.
- **Playable chess rules.** Legal move generation with square highlighting,
  castling, queen promotion, check/checkmate detection, move history, and
  captured-piece trays.
- **Three opponent strengths.** **Classic** is the original one-ply heuristic over
  material, center control, pawn advancement, check pressure, and recapture risk
  (default). **Quick** runs a deterministic two-ply alpha-beta search. **Deep**
  runs iterative deepening up to four plies with move ordering and a bounded
  transposition table in a dedicated Web Worker, with stale-result cancellation
  and a Classic fallback if the worker fails. Gameplay uses local search only;
  Gemini is used for optional dialogue generation.
- **Explainable AI.** A dismissible **Why this move?** panel shows the selected
  move, score perspective, completed depth, visited nodes, cutoffs, cache hits,
  and the predicted principal variation from actual search data (or the Classic
  heuristic terms when Classic is selected).
- **Voice-acted dialogue.** 32 pre-baked lines across British and American voice
  sets, RASP Rust/WASM pitch-formant modulation, and offline Kokoro or Gemini TTS
  bake scripts.

## Quick start

```sh
npm install
npm run dev        # http://localhost:3000
```

Run the checks:

```sh
npm test               # rules, search, HUD, AI UI, tactics and GLB asset checks
npm run test:tactics   # curated tactical suite only
npm run bench:smoke    # fast deterministic legality/replay smoke matches
npm run lint           # TypeScript typecheck
npm run build          # production bundle
npm run bench:tournament  # full tactical eval + 100-game B-vs-E tournament (~4 min)
```

`GEMINI_API_KEY` is only needed for the `/api/dialogue/bake` TTS endpoint; the
game ships with pre-baked dialogue.

## Documentation

| Doc | Contents |
| --- | --- |
| [Setup & deployment](docs/setup.md) | local development, `GEMINI_API_KEY`, Docker Compose, configuration |
| [Walkthrough & AI notes](docs/walkthrough.md) | five-minute walkthrough, mode comparison, architecture, benchmark reproduction, limitations |
| [Benchmark results](benchmarks/results.md) | measured tactical accuracy and headless tournament results with manifest |
| [Default config](config/default.toml) | server host/port and Gemini model defaults |

## Project layout

```
src/         React shell, Three.js game engine, Web Audio and dialogue playback
  chessRules.js     headless immutable rules (FEN/UCI, legal moves, perft)
  chessClassic.js   seeded original one-ply heuristic policy
  chessSearch.js    reference/alpha-beta search, TT, quiescence, evaluation
  aiWorker.js       Web Worker entry for Quick/Deep search
  aiModes.js        Classic/Quick/Deep presets shared by engine and tests
public/      base64 GLB models, pre-baked WAV/WebA dialogue, RASP WASM
scripts/     Gemini TTS and Kokoro dialogue bakers, headless bench harness
benchmarks/  tactical fixtures, results, and reproduction notes
config/      server and Gemini model defaults (default.toml)
docker/      production image and Compose service
docs/        setup guide, walkthrough, Livive banner, gameplay screenshot
test/        Node test-runner checks for rules, search, tactics, UI and assets
server.ts    Express + Vite middleware and Gemini TTS bake API
```

## Rules scope and limitations

The live game and search share one rules module. It implements standard piece
movement, castling, queen-only promotion, check, checkmate and stalemate. It
intentionally does **not** implement en passant, underpromotion, threefold
repetition, the fifty-move rule, or insufficient-material draws; the live game
already used these rules before this work, and they are documented rather than
claimed as full standard-chess compatibility.

## Benchmark results

Headless results are saved in [benchmarks/results.md](benchmarks/results.md) and
[benchmarks/results.json](benchmarks/results.json). Primary result: in 100 games
between the preserved Classic opponent (B) and iterative-deepening search up to
four plies with ordering and a bounded transposition table (E), B scored 11.0%
(1 win, 20 draws, 79 losses); E scored 89.0%. Across 24 authored tactical
fixtures, Deep and Classic scored 20/24 under strict expected-move matching
(Deep led the held-out subset 7/8 vs 6/8 and fixed Quick's fork/skewer misses);
remaining failures and fixture-strictness caveats are retained in the results
document rather than hidden.

## License

No license file is included in this repository, so no reuse license is granted by
default. Contact the author before redistributing or incorporating the code elsewhere.

-----

[![Mapped by AI-Atlas](https://getaiatlas.com/api/badge/jpeckenpaugh/gemini-chess)](https://getaiatlas.com/projects/jpeckenpaugh/gemini-chess)
