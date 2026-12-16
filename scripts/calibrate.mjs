#!/usr/bin/env node
// Calibration check for the matchup simulator: replay 7-day windows that have already been played.
// For each window, build projections using ONLY games before the window, draw random 10-man teams,
// ask the simulator for category win chances, then compare with what actually happened.
// Usage: node scripts/calibrate.mjs [--matchups 120] [--sims 300] [--grid]
import { readFileSync } from 'node:fs';
import { PLAYERS } from '../src/data.js';
import { normaliseName, normTeam, computeValues, simulateMatchup, projectWeek, compareWeek, gamesFor, mulberry32, CATS, SIM_DEFAULTS } from '../src/engine.js';

const args = Object.fromEntries(process.argv.slice(2).map((a, i, arr) => a.startsWith('--') ? [a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true] : null).filter(Boolean));
const logs = JSON.parse(readFileSync(args.logs || 'data/gamelogs-full.json', 'utf8')).players;
const live = JSON.parse(readFileSync('data/live-stats.json', 'utf8')).players;
const schedule = JSON.parse(readFileSync('data/schedule.json', 'utf8'));
const M = Number(args.matchups) || 120, SIMS = Number(args.sims) || 300;
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const prior = new Map(PLAYERS.map(p => [normaliseName(p.name), p]));
const I = { min: 1, pts: 2, reb: 3, ast: 4, stl: 5, blk: 6, tpm: 7, fgm: 8, fga: 9, ftm: 10, fta: 11, tov: 12 };
const KEYS = ['pts', 'reb', 'ast', 'stl', 'blk', 'tpm', 'tov', 'fgm', 'fga', 'ftm', 'fta'];
const mean = (rows, i) => rows.reduce((s, r) => s + r[i], 0) / rows.length;
const lastDate = Object.values(logs).reduce((m, r) => (r[0] && r[0][0] > m ? r[0][0] : m), '');

function projectAsOf(name, start) {
  const all = logs[name].filter(r => r[1] > 0); const hist = all.filter(r => r[0] < start); // newest first
  if (hist.length < 4 || hist[0][0] < addDays(start, -6) || mean(hist, 1) < 18) return null;
  const team = live[name]?.team; if (!team) return null;
  // Traded players: their current team's schedule is wrong for windows before (or soon after) the trade.
  const teamDates = new Set((schedule.teams[normTeam(team)] || []).map(g => g[0]));
  if (all.some(r => !teamDates.has(r[0]) && r[0] >= addDays(start, -30))) return null;
  const P = prior.get(normaliseName(name)); const t = hist.length, K = P ? 25 : 0; const rec = hist.slice(0, 10); const w = rec.length / (rec.length + 10);
  const pr = P ? { pts: P.pts, reb: P.reb, ast: P.ast, stl: P.stl, blk: P.blk, tpm: P.tpm, tov: P.tov, fgm: P.fgp * P.fga, fga: P.fga, ftm: P.ftp * P.fta, fta: P.fta } : null;
  const v = {}; for (const k of KEYS) { const S = mean(hist, I[k]); const base = pr ? (pr[k] * K + S * t) / (K + t) : S; v[k] = base * (1 - w) + mean(rec, I[k]) * w; }
  return { id: name, name, team, positions: ['Util'], pts: v.pts, reb: v.reb, ast: v.ast, stl: v.stl, blk: v.blk, tpm: v.tpm, tov: v.tov, fga: v.fga, fta: v.fta, fgp: v.fga ? v.fgm / v.fga : 0, ftp: v.fta ? v.ftm / v.fta : 0, gp: 70, _pool: hist.slice(0, 10), _all: all };
}
function actualTotals(team, start, end) {
  const t = Object.fromEntries(KEYS.map(k => [k, 0]));
  for (const p of team) for (const r of p._all) if (r[0] >= start && r[0] <= end) for (const k of KEYS) t[k] += r[I[k]];
  t.fgp = t.fga ? Math.round(1000 * t.fgm / t.fga) / 1000 : 0; t.ftp = t.fta ? Math.round(1000 * t.ftm / t.fta) / 1000 : 0; return t;
}
const slots = new Array(10).fill('Util');
const windows = []; for (let s = '2026-11-02'; addDays(s, 6) <= lastDate; s = addDays(s, 2)) windows.push(s);
const rnd = mulberry32(12345);

// Build all test matchups once so every parameter set is scored on the same games.
const tests = []; let played = 0, sched = 0, clean = 0, weeks = 0;
for (const start of windows) {
  const end = addDays(start, 6);
  let pool = Object.keys(logs).map(n => projectAsOf(n, start)).filter(Boolean);
  pool = computeValues(pool, { poolSize: 130 }).sort((a, b) => b.value - a.value).slice(0, 150);
  for (const p of pool) { const g = gamesFor(schedule, p.team, start, end).length; const a = p._all.filter(r => r[0] >= start && r[0] <= end).length; played += Math.min(a, g); sched += g; weeks++; if (a >= g) clean++; }
  const gamelogs = Object.fromEntries(pool.map(p => [p.name, p._pool]));
  for (let m = 0; m < M; m++) {
    const idx = pool.map((_, i) => i); for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
    const A = idx.slice(0, 10).map(i => pool[i]), B = idx.slice(10, 20).map(i => pool[i]);
    const ta = actualTotals(A, start, end), tb = actualTotals(B, start, end);
    const outcome = {}; let w = 0, l = 0;
    for (const c of CATS) { const x = ta[c.key], y = tb[c.key]; outcome[c.key] = x === y ? 0.5 : ((x > y) === c.higherIsBetter ? 1 : 0); if (outcome[c.key] === 1) w++; else if (outcome[c.key] === 0) l++; }
    const gamesA = A.reduce((s, p) => s + p._all.filter(r => r[0] >= start && r[0] <= end).length, 0);
    tests.push({ A, B, start, end, gamelogs, outcome, gamesA, cats: w + (9 - w - l) / 2, win: w > l ? 1 : w === l ? 0.5 : 0 });
  }
}
console.log(`${windows.length} windows (${windows[0]} .. ${windows.at(-1)}), ${tests.length} matchups, ${tests.length * 9} category results`);
console.log(`availability of recently-active players: played ${(100 * played / sched).toFixed(1)}% of scheduled games; ${(100 * clean / weeks).toFixed(1)}% of player-weeks had no missed game`);

function evaluate(label, predict) {
  let brier = 0, n = 0, mb = 0, expErr = 0, gPred = 0, gAct = 0; const bins = Array.from({ length: 10 }, () => ({ p: 0, y: 0, n: 0 })); const mbins = Array.from({ length: 5 }, () => ({ p: 0, y: 0, n: 0 }));
  for (const t of tests) {
    const r = predict(t);
    for (const c of r.cats) { const y = t.outcome[c.key]; brier += (c.pWin - y) ** 2; n++; const b = bins[Math.min(9, Math.floor(c.pWin * 10))]; b.p += c.pWin; b.y += y; b.n++; }
    const pw = r.pWin + (r.pTie || 0) / 2; mb += (pw - t.win) ** 2; const b = mbins[Math.min(4, Math.floor(pw * 5))]; b.p += pw; b.y += t.win; b.n++; // ties count half on both sides
    expErr += Math.abs(r.expCats - t.cats); if (r.gamesMine != null) { gPred += r.gamesMine; gAct += t.gamesA; }
  }
  const ece = bins.reduce((s, b) => s + (b.n ? Math.abs(b.p - b.y) : 0), 0) / n;
  return { label, brier: brier / n, ece, matchBrier: mb / tests.length, expErr: expErr / tests.length, games: gAct ? gPred / gAct : null, bins, mbins };
}
const show = r => {
  console.log(`\n${r.label}\n  category Brier ${r.brier.toFixed(4)} (0.25 = coin flip, lower is better) | calibration gap ${(100 * r.ece).toFixed(1)} pts | matchup Brier ${r.matchBrier.toFixed(4)} | avg error in categories won ${r.expErr.toFixed(2)}${r.games ? ` | simulated/actual games ${r.games.toFixed(3)}` : ''}`);
  console.log('  said -> happened (categories): ' + r.bins.filter(b => b.n > 30).map(b => `${Math.round(100 * b.p / b.n)}%->${Math.round(100 * b.y / b.n)}% (${b.n})`).join('  '));
  console.log('  said -> happened (week wins):  ' + r.mbins.filter(b => b.n > 20).map(b => `${Math.round(100 * b.p / b.n)}%->${Math.round(100 * b.y / b.n)}% (${b.n})`).join('  '));
};
const oldMethod = t => {
  const a = projectWeek(t.A, schedule, { start: t.start, end: t.end, slots }), b = projectWeek(t.B, schedule, { start: t.start, end: t.end, slots });
  const cats = compareWeek(a, b); const ps = cats.map(c => c.pWin);
  let d = [1]; for (const p of ps) { const nx = new Array(d.length + 1).fill(0); d.forEach((v, i) => { nx[i] += v * (1 - p); nx[i + 1] += v * p; }); d = nx; }
  return { cats, pWin: d.slice(5).reduce((x, y) => x + y, 0), expCats: ps.reduce((x, y) => x + y, 0) };
};
const sim = o => t => simulateMatchup(t.A, t.B, schedule, { start: t.start, end: t.end, gamelogs: t.gamelogs, slots, sims: SIMS, ...o });
show(evaluate('OLD method (normal approximation, no injury or projection uncertainty)', oldMethod));
if (args.grid) {
  const line = (lab, r) => console.log(`${lab}: Brier ${r.brier.toFixed(4)} gap ${(100 * r.ece).toFixed(1)} matchBrier ${r.matchBrier.toFixed(4)} expErr ${r.expErr.toFixed(3)} games ${r.games.toFixed(3)}`);
  line('flat pRest=0.04 pInj=0.12 (previous default)', evaluate('flat', sim({ pRest: 0.04, pInj: 0.12 })));
  for (const restScale of [0.5, 0.75, 1]) for (const pInj of [0.06, 0.12, 0.18]) line(`own-rate restScale=${restScale} pInj=${pInj}`, evaluate('g', sim({ restScale, pInj })));
} else show(evaluate(`NEW simulation (defaults: rateSd=${SIM_DEFAULTS.rateSd}, pInj=${SIM_DEFAULTS.pInj}, restScale=${SIM_DEFAULTS.restScale}, per-player rest with back-to-backs)`, sim({})));
