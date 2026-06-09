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
  mostSharedAnswer,
  closestMatches,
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

test('mostSharedAnswer: biggest single-option cluster across questions', () => {
  // Q0: option 1 chosen by 2; Q1: option 0 chosen by 3 -> Q1/option0 wins
  const res = mostSharedAnswer([
    [{ token: 'a', option: 1 }, { token: 'b', option: 1 }, { token: 'c', option: 0 }],
    [{ token: 'a', option: 0 }, { token: 'b', option: 0 }, { token: 'c', option: 0 }],
  ]);
  assert.strictEqual(res.questionIndex, 1);
  assert.strictEqual(res.option, 0);
  assert.deepStrictEqual(res.tokens.sort(), ['a', 'b', 'c']);
});

test('mostSharedAnswer: tie resolves to lowest question then option', () => {
  // both Q0/opt0 and Q1/opt1 have 2; lowest question (0), then it stays
  const res = mostSharedAnswer([
    [{ token: 'a', option: 0 }, { token: 'b', option: 0 }],
    [{ token: 'a', option: 1 }, { token: 'b', option: 1 }],
  ]);
  assert.strictEqual(res.questionIndex, 0);
  assert.strictEqual(res.option, 0);
});

test('mostSharedAnswer: nobody answered -> null', () => {
  assert.strictEqual(mostSharedAnswer([[], []]), null);
});

test('closestMatches: top match overall vs within group', () => {
  // a,b in group g1; c in group g2.
  // a matches b on Q0 only (1/3); a matches c on Q1,Q2 (2/3).
  const players = [
    { token: 'a', groupId: 'g1' },
    { token: 'b', groupId: 'g1' },
    { token: 'c', groupId: 'g2' },
  ];
  const rounds = [
    { a: 0, b: 0, c: 1 }, // a==b
    { a: 1, b: 2, c: 1 }, // a==c
    { a: 3, b: 4, c: 3 }, // a==c
  ];
  const m = closestMatches(rounds, players);
  assert.strictEqual(m.a.overall.token, 'c');
  assert.strictEqual(m.a.overall.same, 2);
  assert.strictEqual(m.a.inGroup.token, 'b'); // only same-group option
  assert.strictEqual(m.a.inGroup.same, 1);
});

test('closestMatches: solo in group -> inGroup null; non-answerer -> zero matches', () => {
  const players = [
    { token: 'a', groupId: 'g1' },
    { token: 'b', groupId: 'g2' },
  ];
  // b never answered
  const rounds = [{ a: 0 }, { a: 1 }];
  const m = closestMatches(rounds, players);
  assert.strictEqual(m.a.inGroup, null); // alone in g1
  assert.strictEqual(m.a.overall.token, 'b');
  assert.strictEqual(m.a.overall.same, 0);
  assert.strictEqual(m.a.overall.comparable, 0);
  assert.strictEqual(m.b.inGroup, null);
});
