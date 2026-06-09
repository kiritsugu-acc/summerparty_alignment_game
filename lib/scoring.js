'use strict';

/**
 * Pure scoring logic for "Aligned".
 *
 * The core rule: within a group, a question's score is the size of the largest
 * cluster of identical answers. Players who did not answer are excluded — they
 * do NOT form their own bucket. Ties do not stack (it's the single highest count).
 */

/**
 * Given a list of chosen option indices (non-answers already removed by the
 * caller), return the size of the largest cluster of identical choices.
 *
 * @param {number[]} answers - option indices actually chosen
 * @returns {number} largest single-option count (0 if nobody answered)
 */
function largestCluster(answers) {
  const counts = new Map();
  let max = 0;
  for (const a of answers) {
    const n = (counts.get(a) || 0) + 1;
    counts.set(a, n);
    if (n > max) max = n;
  }
  return max;
}

/**
 * Score one question for one group.
 *
 * @param {Array<number|null|undefined>} answersByPlayer - per-player chosen
 *   option index; null/undefined means the player did not answer.
 * @returns {number} group score for the question
 */
function scoreQuestionForGroup(answersByPlayer) {
  const answered = answersByPlayer.filter(
    (a) => a !== null && a !== undefined
  );
  return largestCluster(answered);
}

/**
 * Compute the alignment fraction for a single group on a single question:
 * largestCluster / numberWhoAnswered. Returns null when nobody answered, so
 * empty groups don't drag down the average.
 *
 * @param {Array<number|null|undefined>} answersByPlayer
 * @returns {number|null} alignment in [0,1], or null if no answers
 */
function groupAlignment(answersByPlayer) {
  const answered = answersByPlayer.filter(
    (a) => a !== null && a !== undefined
  );
  if (answered.length === 0) return null;
  return largestCluster(answered) / answered.length;
}

/**
 * Turn per-round, per-group raw scores into running cumulative totals.
 *
 * @param {Object} perRoundPerGroup - { [groupId]: number[] } where each array
 *   is that group's per-round raw score, indexed by round (0-based).
 * @returns {Object} { [groupId]: number[] } cumulative totals per round.
 */
function cumulativeScores(perRoundPerGroup) {
  const out = {};
  for (const [groupId, rounds] of Object.entries(perRoundPerGroup)) {
    let running = 0;
    out[groupId] = rounds.map((s) => (running += s));
  }
  return out;
}

/**
 * Determine the winner(s) from final totals. Ties at the top yield multiple
 * winners.
 *
 * @param {Object} totalsByGroup - { [groupId]: number }
 * @returns {{ winners: string[], topScore: number }}
 */
function winners(totalsByGroup) {
  let topScore = -Infinity;
  for (const v of Object.values(totalsByGroup)) {
    if (v > topScore) topScore = v;
  }
  if (topScore === -Infinity) return { winners: [], topScore: 0 };
  const winnerIds = Object.entries(totalsByGroup)
    .filter(([, v]) => v === topScore)
    .map(([id]) => id);
  return { winners: winnerIds, topScore };
}

/**
 * Identify which question united everyone the most and which split everyone the
 * most, by averaging each group's alignment fraction across all groups for that
 * question. Groups with no answers are skipped for that question.
 *
 * @param {Array<Object>} perQuestionPerGroup - one entry per question; each is
 *   { [groupId]: Array<number|null|undefined> } (per-player answers).
 * @returns {{
 *   perQuestion: Array<{ avgAlignment: number|null }>,
 *   mostAligned: number|null,
 *   mostDivided: number|null
 * }}
 */
function alignmentStats(perQuestionPerGroup) {
  const perQuestion = perQuestionPerGroup.map((groups) => {
    const fracs = [];
    for (const answers of Object.values(groups)) {
      const f = groupAlignment(answers);
      if (f !== null) fracs.push(f);
    }
    if (fracs.length === 0) return { avgAlignment: null };
    const avg = fracs.reduce((a, b) => a + b, 0) / fracs.length;
    return { avgAlignment: avg };
  });

  let mostAligned = null;
  let mostDivided = null;
  let hi = -Infinity;
  let lo = Infinity;
  perQuestion.forEach((q, i) => {
    if (q.avgAlignment === null) return;
    if (q.avgAlignment > hi) {
      hi = q.avgAlignment;
      mostAligned = i;
    }
    if (q.avgAlignment < lo) {
      lo = q.avgAlignment;
      mostDivided = i;
    }
  });

  return { perQuestion, mostAligned, mostDivided };
}

/**
 * Find the single biggest agreement across the whole game: the (question,
 * option) chosen by the most players. Non-answerers are simply absent.
 *
 * @param {Array<Array<{token: any, option: number}>>} perRoundChoices - one
 *   entry per question; each is the list of {token, option} for players who
 *   actually answered that question.
 * @returns {{ questionIndex: number, option: number, tokens: any[] }|null}
 *   the largest cluster (tie → lowest question index, then lowest option), or
 *   null if nobody answered anything.
 */
function mostSharedAnswer(perRoundChoices) {
  let best = null; // { questionIndex, option, tokens }
  perRoundChoices.forEach((choices, q) => {
    const byOption = new Map(); // option -> tokens[]
    for (const { token, option } of choices) {
      if (!byOption.has(option)) byOption.set(option, []);
      byOption.get(option).push(token);
    }
    // iterate options ascending so ties resolve to the lowest option
    const options = [...byOption.keys()].sort((a, b) => a - b);
    for (const option of options) {
      const tokens = byOption.get(option);
      if (!best || tokens.length > best.tokens.length) {
        best = { questionIndex: q, option, tokens };
      }
    }
  });
  return best;
}

/**
 * For each player, find who they agreed with most — overall and within their
 * own group — counting questions where both players answered the same option.
 *
 * @param {Array<Object>} perRoundByToken - one entry per question; each is a
 *   plain object/Map of token -> chosen option index (answerers only).
 * @param {Array<{token: any, groupId: any}>} players
 * @returns {Object} map token -> {
 *   overall: { token, same, comparable } | null,
 *   inGroup: { token, same, comparable } | null
 * }
 */
function closestMatches(perRoundByToken, players) {
  const get = (round, token) => {
    const r = perRoundByToken[round];
    if (!r) return undefined;
    if (r instanceof Map) return r.get(token);
    return r[token];
  };
  const rounds = perRoundByToken.length;
  const out = {};

  for (const a of players) {
    let overall = null;
    let inGroup = null;
    for (const b of players) {
      if (b.token === a.token) continue;
      let same = 0;
      let comparable = 0;
      for (let r = 0; r < rounds; r++) {
        const av = get(r, a.token);
        const bv = get(r, b.token);
        if (av === undefined || av === null || bv === undefined || bv === null) continue;
        comparable++;
        if (av === bv) same++;
      }
      const cand = { token: b.token, same, comparable };
      // pick the highest agreement count; ties keep the first seen (stable)
      if (!overall || cand.same > overall.same) overall = cand;
      if (b.groupId === a.groupId) {
        if (!inGroup || cand.same > inGroup.same) inGroup = cand;
      }
    }
    out[a.token] = { overall, inGroup };
  }
  return out;
}

module.exports = {
  largestCluster,
  scoreQuestionForGroup,
  groupAlignment,
  cumulativeScores,
  winners,
  alignmentStats,
  mostSharedAnswer,
  closestMatches,
};
