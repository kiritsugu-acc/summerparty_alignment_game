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

// A single group holds at most this many players.
const MAX_GROUP_SIZE = 20;

/**
 * Pick the first palette color not already in use, so deleting and re-adding
 * groups doesn't produce duplicate colors. Cycles back to the start if every
 * palette color is taken.
 *
 * @param {string[]} usedColors - colors currently assigned to groups
 * @returns {string} a hex color
 */
function nextColor(usedColors) {
  const used = new Set(usedColors);
  for (const entry of PALETTE) {
    if (!used.has(entry.color)) return entry.color;
  }
  return PALETTE[usedColors.length % PALETTE.length].color;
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
  MAX_GROUP_SIZE,
  nextColor,
  smallestGroup,
};
