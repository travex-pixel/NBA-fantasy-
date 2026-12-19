import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shortMissRate, simulateMatchup, actualsFromLogs, benchAdvice, planMoves, evaluateTrade, extendPool, benchmarkTeam, applyLiveStats, BLEND, AVAIL, parseYahooTotals } from '../src/engine.js';

const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
// Two teams that play every other day from 1 Nov, plus a team that plays every day of the test week.
const days = n => Array.from({ length: n }, (_, i) => addDays('2026-11-01', 2 * i));
const sched = { teams: {
  AAA: days(30).map(d => [d, 'BBB', 1]), BBB: days(30).map(d => [d, 'AAA', 0]),
  CCC: Array.from({ length: 7 }, (_, i) => [addDays('2026-12-14', i), 'X', 1]),
} };
const week = { start: '2026-12-14', end: '2026-12-20' };
const mk = (name, team, o = {}) => ({ id: name, name, team, positions: ['PG', 'SG', 'SF', 'PF', 'C'], pts: 15, reb: 5, ast: 3, stl: 1, blk: 0.5, tpm: 1.5, tov: 1.5, fgp: 0.46, fga: 12, ftp: 0.78, fta: 3, value: 0, ...o });
const squad = (pre, team, n = 10, o) => Array.from({ length: n }, (_, i) => mk(pre + i, team, o));

test('shortMissRate counts 1-3 game absences, skips long ones and shrinks toward the league rate', () => {
  const g = days(20); // team games
  const missed = new Set([g[3], g[9], ...g.slice(12, 17)]); // two single misses and a five-game injury
  const rows = g.filter(d => !missed.has(d)).map(d => [d, 30, 10, 5, 3, 1, 0, 1, 4, 9, 1, 2, 1]).reverse();
  const r = shortMissRate(rows, sched, 'AAA', '2026-12-31');
  assert.equal(r.misses, 2); assert.equal(r.games, 15);
  assert.ok(Math.abs(r.rate - (2 + AVAIL.shrink * AVAIL.base) / (15 + AVAIL.shrink)) < 1e-12);
  assert.equal(shortMissRate(rows.slice(0, 2), sched, 'AAA', '2026-12-31'), null);
  // a game logged on a date the current team did not play (a trade) cuts the window to after it
  const traded = [...rows, ['2026-10-30', 30, 1, 1, 1, 0, 0, 0, 1, 2, 0, 0, 0]];
  assert.equal(shortMissRate(traded, sched, 'AAA', '2026-12-31').games, 15);
});

test('common random numbers: swapping one player leaves the opponent identical and shows the gain', () => {
  const opp = squad('o', 'BBB');
  const mine = squad('m', 'AAA');
  const better = [...mine.slice(0, 9), mk('star', 'AAA', { pts: 30, reb: 10, ast: 8, stl: 2, blk: 1.5, tpm: 3, fgp: 0.52, ftp: 0.88, fga: 20, fta: 7 })];
  const a = simulateMatchup(mine, opp, sched, { ...week, sims: 150 }), b = simulateMatchup(better, opp, sched, { ...week, sims: 150 });
  for (let i = 0; i < a.cats.length; i++) assert.equal(a.cats[i].theirs, b.cats[i].theirs);
  assert.ok(b.expCats > a.expCats + 0.3, `${a.expCats} -> ${b.expCats}`);
});

test('activeFrom / activeUntil limit which days a player can count', () => {
  const opp = squad('o', 'BBB');
  const late = [mk('a', 'CCC', { activeFrom: '2026-12-18' })];
  const r = simulateMatchup(late, opp, sched, { ...week, sims: 100, pInj: 0, pRest: 0 });
  assert.equal(r.gamesMine, 3);
  const early = [mk('a', 'CCC', { activeUntil: '2026-12-15' })];
  assert.equal(simulateMatchup(early, opp, sched, { ...week, sims: 100, pInj: 0, pRest: 0 }).gamesMine, 2);
});

test('benchMine keeps a player out of that day\'s lineup', () => {
  const me = [mk('a', 'CCC'), mk('b', 'CCC')];
  const r = simulateMatchup(me, squad('o', 'BBB'), sched, { ...week, sims: 50, pInj: 0, pRest: 0, benchMine: { '2026-12-16': ['a'] } });
  assert.equal(r.gamesMine, 13);
});

test('actualsFromLogs fills starting slots by value and respects add dates', () => {
  const rowA = ['2026-12-14', 30, 20, 5, 5, 1, 0, 2, 8, 15, 2, 2, 2], rowB = ['2026-12-14', 30, 10, 2, 1, 0, 1, 1, 4, 9, 1, 2, 1];
  const A = mk('A', 'CCC', { value: 5, positions: ['C'] }), B = mk('B', 'CCC', { value: 1, positions: ['C'] });
  const logs = { A: [rowA], B: [rowB] };
  const one = actualsFromLogs([A, B], logs, '2026-12-14', '2026-12-14', { slots: ['C'] });
  assert.equal(one.games, 1); assert.equal(one.totals.pts, 20);
  const both = actualsFromLogs([A, B], logs, '2026-12-14', '2026-12-14', { slots: ['C', 'C'] });
  assert.equal(both.totals.pts, 30); assert.ok(Math.abs(both.totals.fgp - 12 / 24) < 1e-12);
  const added = actualsFromLogs([A, { ...B, activeFrom: '2026-12-15' }], logs, '2026-12-14', '2026-12-14', { slots: ['C', 'C'] });
  assert.equal(added.totals.pts, 20);
});

test('benchAdvice sits the player who hurts the matchup most on an overflow day', () => {
  const good = Array.from({ length: 10 }, (_, i) => mk('g' + i, 'CCC', { value: 2 }));
  const bad = mk('brick', 'CCC', { value: 3, fgp: 0.3, fga: 18, tov: 5, pts: 12, reb: 2, ast: 1, stl: 0.2, blk: 0, tpm: 0.5, ftp: 0.5, fta: 4 });
  const r = benchAdvice({ mine: [...good, bad], opp: squad('o', 'BBB'), schedule: sched, week, today: '2026-12-14', date: '2026-12-16', sims: 400 });
  assert.equal(r.surplus, 1);
  assert.deepEqual(r.bench, ['brick']);
  assert.deepEqual(r.default, ['g0']);
});

test('planMoves adds a clearly better free agent for the weakest player and respects the reserve', () => {
  const mine = [...Array.from({ length: 9 }, (_, i) => mk('m' + i, 'AAA', { value: 1 })), mk('weak', 'AAA', { value: -3, pts: 4, reb: 1, ast: 1, stl: 0.2, blk: 0.1, tpm: 0.3, fga: 5, fgp: 0.38, ftp: 0.6, fta: 1, tov: 1 })];
  const fa = [mk('stud', 'CCC', { value: 4, pts: 25, reb: 8, ast: 6, stl: 1.6, blk: 1, tpm: 2.5, fgp: 0.5, fga: 18, ftp: 0.85, fta: 6, tov: 2 }), mk('meh', 'AAA', { value: -2, pts: 4, reb: 1, ast: 1, stl: 0.2, blk: 0.1, tpm: 0.3, fga: 5, fgp: 0.38, ftp: 0.6, fta: 1, tov: 1 })];
  const plan = planMoves({ mine, opp: squad('o', 'BBB'), freeAgents: fa, schedule: sched, week, today: '2026-12-14', addsLeft: 2, reserve: 1, screenSims: 150, sims: 400, maxDrops: 3 });
  assert.equal(plan.moves.length, 1, 'keeps one add in reserve');
  assert.equal(plan.moves[0].add.id, 'stud'); assert.equal(plan.moves[0].drop.id, 'weak');
  assert.ok(plan.moves[0].dThis > 0.3);
  const none = planMoves({ mine, opp: squad('o', 'BBB'), freeAgents: [fa[1]], schedule: sched, week, today: '2026-12-14', addsLeft: 3, reserve: 0, screenSims: 150, sims: 400, minGain: 0.2 });
  assert.equal(none.moves.length, 0);
});

test('evaluateTrade: a lopsided deal helps one side and hurts the other; extra players are dropped', () => {
  const opp = [squad('o', 'BBB')];
  const mine = squad('m', 'AAA', 10, { value: 1 }), theirs = [...squad('t', 'AAA', 9, { value: 1 }), mk('ace', 'AAA', { value: 6, pts: 32, reb: 10, ast: 8, stl: 2, blk: 1.5, tpm: 3, fgp: 0.53, fga: 21, ftp: 0.9, fta: 8, tov: 2.5 })];
  const r = evaluateTrade({ mine, theirs, give: [mine[0], mine[1]], get: [theirs[9]], schedule: sched, weeks: [week], opps: opp, sims: 300, rosterLimit: 10 });
  assert.ok(r.me.delta > 0, String(r.me.delta)); assert.ok(r.them.delta < 0, String(r.them.delta));
  assert.equal(r.them.dropped.length, 1);
});

test('extendPool adds missing ESPN players once with mapped positions; benchmarkTeam takes one per round', () => {
  const ext = extendPool([mk('Known Guy', 'AAA')], { 'Known Guy': { gp: 20, min: 30, pos: 'G' }, 'New Wing': { gp: 10, min: 22, pos: 'F', team: 'WSH', pts: 9, fga: 8, fgm: 4, fta: 2, ftm: 1.5 }, 'Bench Guy': { gp: 10, min: 6, pos: 'C' } });
  assert.equal(ext.length, 2); const nw = ext[1];
  assert.deepEqual(nw.positions, ['SF', 'PF']); assert.equal(nw.team, 'WAS'); assert.equal(nw.fgp, 0.5); assert.ok(nw.positionsApprox);
  const valued = Array.from({ length: 140 }, (_, i) => mk('p' + i, 'AAA', { value: 140 - i }));
  const b = benchmarkTeam(valued);
  assert.equal(b.length, 13); assert.equal(b[0].id, 'p5'); assert.equal(b[1].id, 'p15');
});

test('per-stat blending trusts this season sooner for points than for steals', () => {
  const pre = { id: 'x', name: 'X', team: 'AAA', positions: ['PG'], pts: 10, reb: 4, ast: 3, stl: 1, blk: 0.5, tpm: 1, fgp: 0.45, fga: 10, ftp: 0.8, fta: 2, tov: 1.5, gp: 70 };
  const live = { X: { gp: 20, pts: 20, reb: 4, ast: 3, stl: 2, blk: 0.5, tpm: 1, fgm: 4.5, fga: 10, ftm: 1.6, fta: 2, tov: 1.5 } };
  const p = applyLiveStats([pre], live).players[0];
  const ptsShare = (p.pts - 10) / 10, stlShare = (p.stl - 1) / 1;
  assert.ok(Math.abs(ptsShare - 20 / (20 + BLEND.live.pts)) < 0.01);
  assert.ok(Math.abs(stlShare - 20 / (20 + BLEND.live.stl)) < 0.01);
  assert.ok(ptsShare > stlShare);
  const uniform = applyLiveStats([pre], live, { k: 25 }).players[0];
  assert.ok(Math.abs(uniform.pts - (10 * 25 + 20 * 20) / 45) < 0.01);
});

test('parseYahooTotals: 18 numbers become sim-ready totals using estimated attempts', () => {
  const est = { mine: { fga: 100, fta: 20 }, opp: { fga: 90, fta: 30 } };
  const r = parseYahooTotals('.479 .778 10 130 63 42 5 5 16 | 46.4 76.6 12 152 48 23 8 4 9', est);
  assert.equal(r.error, undefined);
  assert.ok(Math.abs(r.mine.fgm - 47.9) < 1e-9 && r.mine.fga === 100 && Math.abs(r.mine.ftm - 15.56) < 1e-9);
  assert.equal(r.mine.tov, 16); assert.equal(r.opp.pts, 152);
  assert.ok(Math.abs(r.opp.fgp - 0.464) < 1e-9 && Math.abs(r.opp.fgm - 41.76) < 1e-9);
  assert.match(parseYahooTotals('1 2 3', est).error, /found 3/);
});

test('injury tags fade: a one-game "Out" does not cost games two weeks later', () => {
  const mk = (id, team) => ({ id, name: id, team, positions: ['PG', 'SG', 'SF', 'PF', 'C'], pts: 20, reb: 5, ast: 5, stl: 1, blk: 1, tpm: 2, fgm: 7, fga: 15, ftm: 4, fta: 5, tov: 2, value: 1 });
  const sched = { teams: { AAA: [], BBB: [] } };
  for (let i = 0; i < 28; i += 2) { sched.teams.AAA.push([addDays('2026-12-14', i), 'BBB', 1]); sched.teams.BBB.push([addDays('2026-12-14', i), 'AAA', 0]); }
  const hurt = { ...mk('hurt', 'AAA'), injury: { status: 'Out', returnDate: '2026-12-16' } }, fit = mk('fit', 'AAA'), opp = [mk('o', 'BBB')];
  const later = { start: '2026-12-28', end: '2027-01-03', sims: 800, pRest: 0, pInj: 0, rateSd: 0, asOf: '2026-12-15' };
  const a = simulateMatchup([hurt], opp, sched, later), b = simulateMatchup([fit], opp, sched, later);
  const pts = r => r.cats.find(c => c.key === 'pts').mine;
  assert.ok(pts(a) > 0.88 * pts(b), `two weeks on he plays nearly everything: ${pts(a).toFixed(1)} vs ${pts(b).toFixed(1)}`);
  const soon = { start: '2026-12-14', end: '2026-12-20', fromDate: '2026-12-15', sims: 800, pRest: 0, pInj: 0, rateSd: 0 };
  assert.ok(pts(simulateMatchup([hurt], opp, sched, soon)) < 0.75 * pts(simulateMatchup([fit], opp, sched, soon)), 'this week he still misses time');
});
