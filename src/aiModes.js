// Opponent strength presets shared by the live engine and contract tests.
//
// Classic keeps the original one-ply heuristic (with its existing jitter).
// Quick and Deep run deterministic alpha-beta search in a Web Worker.
// Deep budgets are tuned for responsive interactive browser play; expose
// `nodeBudget` and `timeLimitMs` explicitly so they are easy to adjust.

export const AI_MODES = Object.freeze(['classic', 'quick', 'deep']);
export const DEFAULT_AI_MODE = 'classic';

export const AI_MODE_SEARCH_OPTIONS = Object.freeze({
  quick: Object.freeze({
    maxDepth: 2,
    useTT: false,
    useOrdering: true
  }),
  deep: Object.freeze({
    maxDepth: 4,
    useTT: true,
    useOrdering: true,
    nodeBudget: 45000,
    timeLimitMs: 1200
  })
});

export function isAIMode(mode) {
  return AI_MODES.includes(mode);
}
