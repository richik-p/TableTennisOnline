// Scoring and serve rotation for one game.

import { RULES, FAULTS } from './constants.js';

export function newGame(firstServer, points = RULES.POINTS) {
  return {
    score: [0, 0],
    points,
    firstServer,
    server: firstServer,
    over: false,
    winner: -1,
  };
}

/** Who serves when `total` points have been played. */
export function serverAt(firstServer, total, points = RULES.POINTS) {
  const deuceAt = 2 * (points - 1); // e.g. 10-10
  if (total < deuceAt) return (firstServer + Math.floor(total / RULES.SERVES_EACH)) % 2;
  const atDeuce = (firstServer + Math.floor(deuceAt / RULES.SERVES_EACH)) % 2;
  return (atDeuce + (total - deuceAt)) % 2;
}

/** Give `winner` (0 or 1) a point and update server / game-over state. */
export function awardPoint(game, winner) {
  if (game.over) return game;
  game.score[winner] += 1;
  const [a, b] = game.score;
  if (Math.max(a, b) >= game.points && Math.abs(a - b) >= 2) {
    game.over = true;
    game.winner = a > b ? 0 : 1;
  } else {
    game.server = serverAt(game.firstServer, a + b, game.points);
  }
  return game;
}

/** Who wins the point when a shot by `hitter` ends with `outcome`. */
export function pointWinner(hitter, outcome) {
  return FAULTS.includes(outcome) ? 1 - hitter : hitter;
}
