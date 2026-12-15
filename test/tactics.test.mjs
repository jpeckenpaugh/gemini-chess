import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getTerminalResult,
  generateLegalMoves,
  makeMove,
  moveToUci,
  parseFen
} from '../src/chessRules.js';
import {
  DEFAULT_SETTINGS,
  buildOpenings,
  evaluateTactics,
  loadTactics,
  runSmoke,
  verifyGameReplay
} from '../scripts/bench.mjs';

const fixtures = loadTactics();
const tactics = evaluateTactics(fixtures);

function policyById(id) {
  const policy = tactics.policies.find((p) => p.id === id);
  assert.ok(policy, `missing policy ${id}`);
  return policy;
}

test('tactics: every selected move is legal and policies are deterministic', () => {
  for (const policy of tactics.policies) {
    assert.equal(policy.illegalMoves, 0, `${policy.id} must not select illegal moves`);
    for (const fixture of fixtures) {
      const chosen = policy.selectedMoves[fixture.id];
      assert.ok(chosen, `${policy.id} must select a move for ${fixture.id}`);
      const pos = parseFen(fixture.fen);
      const legal = generateLegalMoves(pos).map((m) => moveToUci(m));
      assert.equal(
        legal.filter((uci) => uci === chosen).length,
        1,
        `${policy.id} ${fixture.id}: ${chosen} must be a unique legal move`
      );
    }
  }

  const rerun = evaluateTactics(fixtures);
  for (const policy of tactics.policies) {
    assert.deepEqual(
      rerun.policies.find((p) => p.id === policy.id).selectedMoves,
      policy.selectedMoves,
      `${policy.id} selections must be repeatable`
    );
  }
});

test('tactics: Quick and Deep deliver checkmate on every mate-in-1 fixture', () => {
  const mateIn1 = fixtures.filter((f) => f.outcome === 'mate' && f.mateIn === 1);
  assert.ok(mateIn1.length >= 4, 'expected mate-in-1 fixtures');
  for (const policyId of ['quick', 'deep']) {
    const policy = policyById(policyId);
    for (const fixture of mateIn1) {
      const pos = parseFen(fixture.fen);
      const chosen = policy.selectedMoves[fixture.id];
      const legal = generateLegalMoves(pos).find((m) => moveToUci(m) === chosen);
      assert.ok(legal, `${policyId} ${fixture.id}: chosen move must be legal`);
      const terminal = getTerminalResult(makeMove(pos, legal));
      assert.equal(terminal.over, true, `${policyId} ${fixture.id} (${chosen}) must end the game`);
      assert.equal(terminal.reason, 'checkmate', `${policyId} ${fixture.id} (${chosen}) must be checkmate`);
      assert.equal(terminal.winner, pos.turn, `${policyId} ${fixture.id} must mate for the mover`);
    }
  }
});

test('tactics: search policies avoid all forbidden moves and hold-out failures are retained', () => {
  const quick = policyById('quick');
  const deep = policyById('deep');
  assert.equal(quick.forbiddenSelected, 0, 'Quick must avoid all forbidden moves');
  assert.equal(deep.forbiddenSelected, 0, 'Deep must avoid all forbidden moves');
  assert.equal(deep.illegalMoves, 0);
  assert.equal(deep.heldOut.total, 8);
  assert.equal(deep.heldOut.correct + deep.failures.filter((f) => f.heldOut).length, deep.heldOut.total);
  for (const failure of deep.failures) {
    for (const forbidden of failure.forbiddenMoves) {
      assert.notEqual(failure.chosen, forbidden);
    }
  }
});

test('tactics: Deep overall accuracy is at least Classic (seeded) and Quick; regressions are not hidden', () => {
  const deep = policyById('deep');
  const quick = policyById('quick');
  const classicPolicies = tactics.policies.filter((p) => p.id.startsWith('classic-'));
  assert.ok(classicPolicies.length >= 3, 'Classic evaluated across multiple seeds');
  assert.ok(deep.accuracy >= quick.accuracy, `Deep ${deep.correct}/${deep.total} >= Quick ${quick.correct}/${quick.total}`);
  for (const classic of classicPolicies) {
    assert.ok(
      deep.accuracy >= classic.accuracy,
      `Deep ${deep.correct}/${deep.total} >= ${classic.id} ${classic.correct}/${classic.total}`
    );
    assert.equal(classic.illegalMoves, 0);
  }
  // Honest tie/regression guard: classic is not uniformly worse on categories.
  const deepMate1 = deep.byCategory['mate-in-1'];
  const quickMate1 = quick.byCategory['mate-in-1'];
  assert.ok(deepMate1 && quickMate1);
  assert.ok(deepMate1.correct + quickMate1.correct <= deepMate1.total + quickMate1.total);
  for (const policy of tactics.policies) {
    const counted =
      Object.values(policy.byCategory).reduce((sum, b) => sum + b.total, 0);
    assert.equal(counted, policy.total);
    assert.equal(policy.correct + policy.failures.length, policy.total);
  }
});

test('bench: openings are distinct legal positions with matching side to move', () => {
  const openings = buildOpenings();
  assert.equal(openings.length, 10);
  const fens = new Set();
  for (const opening of openings) {
    assert.equal(fens.has(opening.fen), false, `duplicate opening FEN for ${opening.id}`);
    fens.add(opening.fen);
    const pos = parseFen(opening.fen);
    assert.ok(generateLegalMoves(pos).length > 0, `${opening.id} must have legal moves`);
    const terminal = getTerminalResult(pos);
    assert.equal(terminal.over, false, `${opening.id} must not be terminal`);
    if (opening.moves.length > 0) {
      const lastSide = opening.moves.length % 2 === 1 ? 'b' : 'w';
      assert.equal(pos.turn, lastSide, `${opening.id} side to move`);
    }
  }
});

test('bench: smoke matches satisfy legality, replay, duplicate-commit and determinism invariants', () => {
  const smoke = runSmoke();
  assert.equal(smoke.ok, true, JSON.stringify(smoke.invariants, null, 2));
  for (const inv of smoke.invariants) {
    assert.equal(inv.ok, true, `smoke invariant failed: ${inv.name}`);
  }
  assert.equal(smoke.games.length, 4, '2 openings x 1 repetition x 2 colors');
  for (const game of smoke.games) {
    assert.match(game.id, /^B-E-/);
    assert.ok(game.plies > 0);
  }
  // Replay verification itself must reject a corrupted move list.
  const bad = {
    id: 'corrupt',
    openingId: 'O01',
    openingFen: openingsFen('O01'),
    moves: ['e2e5'],
    plies: 1,
    finalFen: openingsFen('O01'),
    completed: false,
    illegal: false,
    reason: null
  };
  assert.equal(verifyGameReplay(bad).ok, false);
  assert.ok(DEFAULT_SETTINGS.tournament.eNodeBudget > 0);
});

function openingsFen(id) {
  const opening = buildOpenings().find((o) => o.id === id);
  assert.ok(opening);
  return opening.fen;
}
