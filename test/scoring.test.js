'use strict';

const test = require('node:test');
const assert = require('node:assert');
const {
  largestCluster,
  scoreQuestionForGroup,
  groupAlignment,
  cumulativeScores,
  winners,
  alignmentStats,
} = require('../lib/scoring');

test('largestCluster: worked examples from spec', () => {
  // 2 players picked the same option -> 2
  assert.strictEqual(largestCluster([0, 0]), 2);
  // 2 picked A, 2 picked B (tie) -> still 2, ties do not stack
  assert.strictEqual(largestCluster([0, 0, 1, 1]), 2);
  // 3 picked the same, 1 differs -> 3
  assert.strictEqual(largestCluster([2, 2, 2, 5]), 3);
});

test('largestCluster: empty -> 0', () => {
  assert.strictEqual(largestCluster([]), 0);
});

test('scoreQuestionForGroup: non-answers are excluded, not bucketed', () => {
  // group of 6: 3 chose option 1, the rest did not answer.
  // Non-answers must NOT form a cluster of 3.
  const answers = [1, 1, 1, null, undefined, null];
  assert.strictEqual(scoreQuestionForGroup(answers), 3);
});

test('scoreQuestionForGroup: a single answer scores 1', () => {
  assert.strictEqual(scoreQuestionForGroup([4, null, null]), 1);
});

test('scoreQuestionForGroup: nobody answered -> 0', () => {
  assert.strictEqual(scoreQuestionForGroup([null, null, undefined]), 0);
});

test('groupAlignment: fraction of largest cluster over answered', () => {
  assert.strictEqual(groupAlignment([0, 0, 0, 1]), 0.75);
  assert.strictEqual(groupAlignment([0, 0, 1, 1]), 0.5);
  // non-answers excluded from denominator
  assert.strictEqual(groupAlignment([0, 0, null]), 1);
  // nobody answered -> null (so it can be skipped from averages)
  assert.strictEqual(groupAlignment([null, undefined]), null);
});

test('cumulativeScores: running totals per group per round', () => {
  const out = cumulativeScores({
    g1: [2, 3, 1],
    g2: [1, 1, 5],
  });
  assert.deepStrictEqual(out, {
    g1: [2, 5, 6],
    g2: [1, 2, 7],
  });
});

test('winners: single clear winner', () => {
  const { winners: w, topScore } = winners({ g1: 10, g2: 7, g3: 4 });
  assert.deepStrictEqual(w, ['g1']);
  assert.strictEqual(topScore, 10);
});

test('winners: tie at the top yields multiple winners', () => {
  const { winners: w, topScore } = winners({ g1: 9, g2: 9, g3: 4 });
  assert.deepStrictEqual(w.sort(), ['g1', 'g2']);
  assert.strictEqual(topScore, 9);
});

test('alignmentStats: identifies most aligned and most divided questions', () => {
  // Q0: both groups perfectly aligned (avg 1.0)
  // Q1: both groups split 2v2 (avg 0.5)
  // Q2: one group 3/4 aligned, other 2/4 (avg 0.625)
  const perQuestionPerGroup = [
    { g1: [0, 0, 0, 0], g2: [1, 1, 1, 1] },
    { g1: [0, 0, 1, 1], g2: [0, 0, 1, 1] },
    { g1: [0, 0, 0, 1], g2: [0, 0, 1, 1] },
  ];
  const { perQuestion, mostAligned, mostDivided } =
    alignmentStats(perQuestionPerGroup);
  assert.strictEqual(perQuestion[0].avgAlignment, 1);
  assert.strictEqual(perQuestion[1].avgAlignment, 0.5);
  assert.strictEqual(perQuestion[2].avgAlignment, 0.625);
  assert.strictEqual(mostAligned, 0);
  assert.strictEqual(mostDivided, 1);
});

test('alignmentStats: questions with no answers are skipped', () => {
  const { perQuestion, mostAligned, mostDivided } = alignmentStats([
    { g1: [null, null], g2: [undefined] },
    { g1: [0, 0, 0], g2: [1, 1] },
  ]);
  assert.strictEqual(perQuestion[0].avgAlignment, null);
  assert.strictEqual(mostAligned, 1);
  assert.strictEqual(mostDivided, 1);
});
