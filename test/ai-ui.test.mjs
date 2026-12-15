import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AI_MODES, AI_MODE_SEARCH_OPTIONS, DEFAULT_AI_MODE, isAIMode } from '../src/aiModes.js';
import { startingPosition, generateLegalMoves, moveToUci } from '../src/chessRules.js';
import { searchPosition } from '../src/chessSearch.js';

const ROOT = process.cwd();
const appTsx = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf-8');
const engineSrc = fs.readFileSync(path.join(ROOT, 'src/wizardChessEngine.js'), 'utf-8');
const stylesCss = fs.readFileSync(path.join(ROOT, 'src/styles.css'), 'utf-8');

test('AI mode controls and insight panel exist in App.tsx without forbidden HUD IDs', () => {
  for (const requiredId of [
    'ai-mode-bar',
    'btn-ai-classic',
    'btn-ai-quick',
    'btn-ai-deep',
    'btn-why-move',
    'ai-insight-panel',
    'ai-insight-body',
    'btn-side-toggle',
    'btn-ai-move',
    'btn-reset'
  ]) {
    assert.ok(appTsx.includes(`id="${requiredId}"`), `Missing #${requiredId} in App.tsx`);
  }

  assert.match(appTsx, /aria-label="AI opponent strength"/);
  assert.match(appTsx, /id="ai-insight-panel"[\s\S]*?hidden/);
  assert.match(appTsx, /id="btn-ai-classic"[\s\S]*?aria-pressed="true"/);
  assert.match(appTsx, /aria-controls="ai-insight-panel"/);
  assert.match(appTsx, /disposeAI/);

  for (const forbiddenId of [
    'cam-speed-wrap',
    'input-cam-speed',
    'rot-speed-wrap',
    'input-rot-speed',
    'script-bar',
    'btn-script-modal',
    'btn-script-prev',
    'btn-script-next',
    'btn-lobby',
    'lobby-modal',
    'room-pill',
    'btn-checkmate-stepback'
  ]) {
    assert.ok(!appTsx.includes(forbiddenId), `Forbidden UI element #${forbiddenId} found`);
  }

  for (const selector of ['#ai-mode-bar', '#ai-insight-panel', '.ai-mode-btn']) {
    assert.ok(stylesCss.includes(selector), `Missing CSS selector ${selector}`);
  }
});

test('AI mode presets default to Classic and configure deterministic Quick/Deep search', () => {
  assert.deepEqual([...AI_MODES], ['classic', 'quick', 'deep']);
  assert.equal(DEFAULT_AI_MODE, 'classic');
  assert.equal(isAIMode('classic'), true);
  assert.equal(isAIMode('deep'), true);
  assert.equal(isAIMode('bogus'), false);

  const quick = AI_MODE_SEARCH_OPTIONS.quick;
  assert.equal(quick.maxDepth, 2);
  assert.equal(quick.useTT, false);
  assert.equal(quick.useOrdering, true);

  const deep = AI_MODE_SEARCH_OPTIONS.deep;
  assert.equal(deep.maxDepth, 4);
  assert.equal(deep.useTT, true);
  assert.equal(deep.useOrdering, true);
  assert.ok(deep.nodeBudget >= 30000 && deep.nodeBudget <= 60000);
  assert.ok(deep.timeLimitMs >= 1000 && deep.timeLimitMs <= 1500);
  assert.ok(Object.isFrozen(AI_MODE_SEARCH_OPTIONS));

  // Quick search executes deterministically through the shared search module.
  const pos = startingPosition();
  const legal = generateLegalMoves(pos).map(moveToUci);
  const first = searchPosition(pos, quick);
  const second = searchPosition(pos, quick);
  assert.ok(first.move, 'Quick search should return a move');
  assert.ok(legal.includes(moveToUci(first.move)), 'Quick search move must be legal');
  assert.equal(moveToUci(first.move), moveToUci(second.move));
  assert.equal(first.completedDepth, 2);
  assert.equal(first.scorePerspective, 'side-to-move');
});

test('engine exposes AI mode APIs, worker lifecycle, and cancellation hooks', () => {
  // Defaults and public API
  assert.match(engineSrc, /aiMode = DEFAULT_AI_MODE/);
  assert.match(engineSrc, /function setAIMode\(mode\)/);
  assert.match(engineSrc, /function getAIMode\(\)/);
  assert.match(engineSrc, /setAIMode,/);
  assert.match(engineSrc, /getAIMode,/);
  assert.match(engineSrc, /getAIInsight:/);
  assert.match(engineSrc, /disposeAI,/);
  assert.match(engineSrc, /function disposeAI\(\)/);
  assert.match(engineSrc, /aiMode,\s*aiPending,\s*aiInsight:/);

  // Worker import + failure handling
  assert.ok(
    engineSrc.includes(
      "new Worker(new URL('./aiWorker.js', import.meta.url), { type: 'module' })"
    ),
    'Engine must create the Vite-compatible module worker'
  );
  assert.match(engineSrc, /aiWorker\.onmessage = handleAIWorkerMessage/);
  assert.match(engineSrc, /aiWorker\.onerror/);
  assert.match(engineSrc, /aiWorker\.onmessageerror/);
  assert.match(engineSrc, /fallbackToClassicAfterFailure/);
  assert.match(engineSrc, /typeof Worker === 'undefined'/);

  // Request id + generation token and live legality verification
  assert.match(engineSrc, /id: \+\+aiRequestSeq/);
  assert.match(engineSrc, /generation: \+\+aiGeneration/);
  assert.match(engineSrc, /pending\.generation === aiGeneration/);
  assert.match(engineSrc, /isWorkerResultApplicable/);
  assert.match(engineSrc, /Search returned an illegal move/);

  // Mode buttons wired in the engine
  assert.match(engineSrc, /document\.getElementById\(`btn-ai-\$\{mode\}`\)/);
  assert.match(engineSrc, /document\.getElementById\('btn-why-move'\)/);

  // Cancellation hooks in board lifecycle paths
  const resetBlock = engineSrc.slice(
    engineSrc.indexOf('function resetChessBoard'),
    engineSrc.indexOf('// Legal Chess Move Generation')
  );
  assert.ok(resetBlock.includes("cancelAIPendingSearch('reset')"), 'reset must cancel pending AI');
  assert.ok(resetBlock.includes('clearAIInsight()'), 'reset must clear insight');

  const restoreBlock = engineSrc.slice(
    engineSrc.indexOf('function restoreBoardSnapshot'),
    engineSrc.indexOf('function resetChessBoard')
  );
  assert.ok(
    restoreBlock.includes("cancelAIPendingSearch('restore')"),
    'snapshot restore must cancel pending AI'
  );

  assert.match(engineSrc, /function stopMultiplayerSync\(\) \{\s*cancelAIPendingSearch\('multiplayer-change'\)/);
  assert.match(engineSrc, /cancelAIPendingSearch\('custom-scenario'\)/);
  assert.match(engineSrc, /cancelAIPendingSearch\('demo-start'\)/);
  assert.match(engineSrc, /cancelAIPendingSearch\('script-forward'\)/);
  assert.match(engineSrc, /cancelAIPendingSearch\('mode-change'\)/);
  assert.match(engineSrc, /cancelAIPendingSearch\('position-changed'\)/);
  assert.match(engineSrc, /cancelAIPendingSearch\('replay'\)/);
  assert.match(engineSrc, /cancelAIPendingSearch\('game-over'\)/);
});
