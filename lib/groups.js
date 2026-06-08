'use strict';

/**
 * Group identity: color-blind-safe palette + memorable names, and round-robin
 * assignment so groups stay roughly even.
 *
 * Palette is based on Paul Tol's / Okabe-Ito qualitative color-blind-safe sets,
 * which remain distinguishable for the common forms of color vision deficiency.
 */

// Each entry pairs a distinct hue with a friendly animal name. Order matters:
// groups are created in this order, so the first few are the most distinct.
const PALETTE = [
  { name: 'Red Foxes', color: '#E69F00' }, // orange
  { name: 'Blue Whales', color: '#56B4E9' }, // sky blue
  { name: 'Green Turtles', color: '#009E73' }, // bluish green
  { name: 'Gold Lions', color: '#F0E442' }, // yellow
  { name: 'Navy Owls', color: '#0072B2' }, // blue
  { name: 'Coral Crabs', color: '#D55E00' }, // vermillion
  { name: 'Pink Flamingos', color: '#CC79A7' }, // reddish purple
  { name: 'Slate Wolves', color: '#999999' }, // grey
  { name: 'Teal Otters', color: '#44AA99' }, // teal
  { name: 'Plum Bats', color: '#882255' }, // wine
  { name: 'Olive Hawks', color: '#999933' }, // olive
  { name: 'Indigo Moths', color: '#332288' }, // indigo
];

const MAX_GROUPS = PALETTE.length;

/**
 * Build group descriptors for a session.
 *
 * @param {number} count - number of groups (clamped to [1, MAX_GROUPS])
 * @returns {Array<{ position: number, name: string, color: string }>}
 */
function makeGroups(count) {
  const n = Math.max(1, Math.min(MAX_GROUPS, Math.floor(count) || 1));
  const groups = [];
  for (let i = 0; i < n; i++) {
    groups.push({ position: i, name: PALETTE[i].name, color: PALETTE[i].color });
  }
  return groups;
}

/**
 * Decide how many groups to create from admin config.
 *
 * @param {Object} cfg
 * @param {('count'|'size')} cfg.mode
 * @param {number} cfg.value - number of groups (count mode) or target size
 * @param {number} cfg.expectedPlayers - used in size mode to estimate group count
 * @returns {number} group count (>=1)
 */
function resolveGroupCount({ mode, value, expectedPlayers }) {
  if (mode === 'size') {
    const size = Math.max(2, Math.floor(value) || 2);
    const players = Math.max(1, Math.floor(expectedPlayers) || size);
    return Math.max(1, Math.min(MAX_GROUPS, Math.ceil(players / size)));
  }
  return Math.max(1, Math.min(MAX_GROUPS, Math.floor(value) || 1));
}

/**
 * Pick the group with the fewest active members (round-robin balancing). Ties
 * break toward the lowest position so assignment is deterministic.
 *
 * @param {Array<{ id: any, position: number }>} groups
 * @param {Map<any, number>} sizes - groupId -> current member count
 * @returns {any} groupId of the smallest group
 */
function smallestGroup(groups, sizes) {
  let best = null;
  let bestSize = Infinity;
  const ordered = [...groups].sort((a, b) => a.position - b.position);
  for (const g of ordered) {
    const s = sizes.get(g.id) || 0;
    if (s < bestSize) {
      bestSize = s;
      best = g.id;
    }
  }
  return best;
}

module.exports = {
  PALETTE,
  MAX_GROUPS,
  makeGroups,
  resolveGroupCount,
  smallestGroup,
};
