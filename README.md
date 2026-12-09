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
- **Heuristic AI opponent.** One-ply move scoring over material, center control,
  pawn advancement, check pressure, and recapture risk, with automatic or
  on-demand AI turns.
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
npm test           # HUD contract + GLB asset validation
npm run lint       # TypeScript typecheck
npm run build      # production bundle
```

`GEMINI_API_KEY` is only needed for the `/api/dialogue/bake` TTS endpoint; the
game ships with pre-baked dialogue.

## Documentation

| Doc | Contents |
| --- | --- |
| [Setup & deployment](docs/setup.md) | local development, `GEMINI_API_KEY`, Docker Compose, configuration |
| [Default config](config/default.toml) | server host/port and Gemini model defaults |

## Project layout

```
src/         React shell, Three.js game engine, Web Audio and dialogue playback
public/      base64 GLB models, pre-baked WAV/WebA dialogue, RASP WASM
scripts/     Gemini TTS and Kokoro dialogue bakers
config/      server and Gemini model defaults (default.toml)
docker/      production image and Compose service
docs/        setup guide, Livive banner, gameplay screenshot
test/        Node test-runner checks for HUD contract and 3D assets
server.ts    Express + Vite middleware and Gemini TTS bake API
```

## License

No license file is included in this repository, so no reuse license is granted by
default. Contact the author before redistributing or incorporating the code elsewhere.

-----

[![Mapped by AI-Atlas](https://getaiatlas.com/api/badge/jpeckenpaugh/gemini-chess)](https://getaiatlas.com/projects/jpeckenpaugh/gemini-chess)
