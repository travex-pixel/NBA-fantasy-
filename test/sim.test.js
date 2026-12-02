import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulateMatchup, mulberry32, CATS } from '../src/engine.js';

const sched = { teams: {
  AAA: [['2026-12-01', 'BBB', 1], ['2026-12-03', 'BBB', 1], ['2026-12-05', 'BBB', 0]],
  BBB: [['2026-12-01', 'AAA', 0], ['2026-12-03', 'AAA', 0], ['2026-12-05', 'AAA', 1]],
} };
const range = { start: '2026-11-30', end: '2026-12-06' };
const mk = (name, team, o = {}) => ({ id: name, name, team, positions: ['PG', 'SG'], pts: 20, reb: 5, ast: 4, stl: 1, blk: 0.5, tpm: 2, tov: 2, fgp: 0.47, fga: 15, ftp: 0.8, fta: 4, value: 1, ...o });
const squad = (pre, team, o) => [1, 2, 3, 4, 5].map(i => mk(pre + i, team, o));

test('mulberry32 is deterministic and in [0,1)', () => {
  const a = mulberry32(42), b = mulberry32(42);
  for (let i = 0; i < 50; i++) { const x = a(); assert.equal(x, b()); assert.ok(x >= 0 && x < 1); }
});

test('same inputs and seed give the same answer', () => {
  const r1 = simulateMatchup(squad('a', 'AAA'), squad('b', 'BBB'), sched, { ...range, sims: 300 });
  const r2 = simulateMatchup(squad('a', 'AAA'), squad('b', 'BBB'), sched, { ...range, sims: 300 });
  assert.deepEqual(r1, r2);
});

test('even teams are near a coin flip and probabilities are coherent', () => {
  const r = simulateMatchup(squad('a', 'AAA'), squad('b', 'BBB'), sched, { ...range, sims: 1500 });
  assert.equal(r.cats.length, CATS.length);
  for (const c of r.cats) assert.ok(c.pWin > 0.35 && c.pWin < 0.65, `${c.key} ${c.pWin}`);
  assert.ok(Math.abs(r.pWin + r.pTie + r.pLose - 1) < 1e-9);
  assert.ok(Math.abs(r.dist.reduce((s, x) => s + x, 0) - 1) < 1e-9);
  assert.ok(r.expCats > 3.8 && r.expCats < 5.2);
});

test('a clearly better team is favoured, and turnovers count as lower-is-better', () => {
  const strong = squad('a', 'AAA', { pts: 30, reb: 9, ast: 8, stl: 2, blk: 1.5, tpm: 3.5, tov: 1, fgp: 0.55, ftp: 0.9 });
  const r = simulateMatchup(strong, squad('b', 'BBB'), sched, { ...range, sims: 1000 });
  assert.ok(r.pWin > 0.9);
  assert.ok(r.cats.find(c => c.key === 'tov').pWin > 0.8);
  assert.ok(r.cats.find(c => c.key === 'pts').pWin > 0.8);
});

test('players ruled out contribute no games; questionable players contribute fewer', () => {
  const healthy = simulateMatchup(squad('a', 'AAA'), squad('b', 'BBB'), sched, { ...range, sims: 600 });
  const out = squad('a', 'AAA').map(p => ({ ...p, injury: { status: 'Out' } }));
  const r = simulateMatchup(out, squad('b', 'BBB'), sched, { ...range, sims: 600 });
  assert.equal(r.gamesMine, 0);
  assert.ok(r.cats.find(c => c.key === 'pts').pWin < 0.02);
  const gtd = squad('a', 'AAA').map(p => ({ ...p, injury: { status: 'Day-To-Day' } }));
  const q = simulateMatchup(gtd, squad('b', 'BBB'), sched, { ...range, sims: 600 });
  assert.ok(q.gamesMine < healthy.gamesMine && q.gamesMine > 0);
});

test('week-to-date actual totals shift the result', () => {
  const lead = { pts: 400, reb: 0, ast: 0, stl: 0, blk: 0, tpm: 0, tov: 0, fgm: 0, fga: 0, ftm: 0, fta: 0 };
  const r = simulateMatchup(squad('a', 'AAA'), squad('b', 'BBB'), sched, { ...range, sims: 500, actualMine: lead });
  assert.ok(r.cats.find(c => c.key === 'pts').pWin > 0.97);
});

test('real game logs are used when present and keep totals near the projection', () => {
  const rows = [[null, 30, 30, 5, 4, 1, 0, 2, 11, 20, 6, 8, 2], [null, 30, 10, 5, 4, 1, 1, 2, 4, 10, 0, 0, 2], [null, 30, 20, 5, 4, 1, 0, 2, 7, 15, 4, 4, 2], [null, 30, 20, 5, 4, 1, 1, 2, 8, 15, 2, 4, 2]];
  const A = squad('a', 'AAA'), B = squad('b', 'BBB');
  const gamelogs = Object.fromEntries([...A, ...B].map(p => [p.name, rows]));
  const r = simulateMatchup(A, B, sched, { ...range, sims: 800, gamelogs, pInj: 0, pRest: 0, rateSd: 0 });
  assert.equal(r.gamesMine, 15);
  const pts = r.cats.find(c => c.key === 'pts');
  assert.ok(Math.abs(pts.mine - 300) < 12, String(pts.mine));
  assert.ok(Math.abs(r.cats.find(c => c.key === 'fgp').mine - 0.47) < 0.02);
});

test('daily starter cap: an eleventh player with a game does not add an eleventh start', () => {
  const big = Array.from({ length: 12 }, (_, i) => mk('a' + i, 'AAA', { positions: ['PG', 'SG', 'SF', 'PF', 'C'] }));
  const r = simulateMatchup(big, squad('b', 'BBB'), sched, { ...range, sims: 200, pInj: 0, pRest: 0 });
  assert.equal(r.gamesMine, 30);
});
