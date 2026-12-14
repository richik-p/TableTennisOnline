import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newGame, awardPoint, serverAt, pointWinner } from '../shared/rules.js';

test('serve changes every two points', () => {
  const seq = Array.from({ length: 8 }, (_, i) => serverAt(0, i));
  assert.deepEqual(seq, [0, 0, 1, 1, 0, 0, 1, 1]);
  assert.deepEqual([0, 1, 2, 3].map((i) => serverAt(1, i)), [1, 1, 0, 0]);
});

test('from 10-10 the serve changes every point', () => {
  assert.deepEqual([18, 19, 20, 21, 22, 23, 24].map((i) => serverAt(0, i)), [1, 1, 0, 1, 0, 1, 0]);
});

test('game ends at 11 with a two point lead', () => {
  const g = newGame(0);
  for (let i = 0; i < 10; i++) awardPoint(g, 0);
  assert.equal(g.over, false);
  awardPoint(g, 0);
  assert.equal(g.over, true);
  assert.equal(g.winner, 0);
  assert.deepEqual(g.score, [11, 0]);
  awardPoint(g, 1); // ignored once over
  assert.deepEqual(g.score, [11, 0]);
});

test('deuce needs two clear points', () => {
  const g = newGame(1);
  for (let i = 0; i < 10; i++) { awardPoint(g, 0); awardPoint(g, 1); }
  assert.deepEqual(g.score, [10, 10]);
  awardPoint(g, 0);
  assert.equal(g.over, false);
  awardPoint(g, 1);
  assert.equal(g.over, false);
  awardPoint(g, 1);
  awardPoint(g, 1);
  assert.equal(g.over, true);
  assert.equal(g.winner, 1);
  assert.deepEqual(g.score, [11, 13]);
});

test('server tracks the score during play', () => {
  const g = newGame(0);
  assert.equal(g.server, 0);
  awardPoint(g, 1);
  assert.equal(g.server, 0);
  awardPoint(g, 1);
  assert.equal(g.server, 1);
});

test('short games for testing honour the points setting', () => {
  const g = newGame(0, 3);
  awardPoint(g, 0); awardPoint(g, 0); awardPoint(g, 0);
  assert.equal(g.over, true);
});

test('faults go against the hitter, misses against the receiver', () => {
  for (const o of ['net', 'out', 'own', 'serve']) assert.equal(pointWinner(0, o), 1);
  for (const o of ['miss', 'double', 'timeout']) assert.equal(pointWinner(0, o), 0);
  assert.equal(pointWinner(1, 'net'), 0);
});
