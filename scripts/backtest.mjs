#!/usr/bin/env node
// Backtest: which blend of preseason estimate, season-to-date average and recent form best predicts a
// player's NEXT three games? Uses full-season game logs (data/gamelogs-full.json, from fetch-espn --keep 60).
// Usage: node scripts/backtest.mjs [--logs data/gamelogs-full.json] [--horizon 3]
import { readFileSync } from 'node:fs';
import { PLAYERS } from '../src/data.js';
import { normaliseName } from '../src/engine.js';

const args = Object.fromEntries(process.argv.slice(2).map((a, i, arr) => a.startsWith('--') ? [a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true] : null).filter(Boolean));
const logs = JSON.parse(readFileSync(args.logs || 'data/gamelogs-full.json', 'utf8')).players;
const H = Number(args.horizon) || 3;
// row: [date, min, pts, reb, ast, stl, blk, tpm, fgm, fga, ftm, fta, tov]
const STAT = { min: 1, pts: 2, reb: 3, ast: 4, stl: 5, blk: 6, tpm: 7, fgm: 8, fga: 9, ftm: 10, fta: 11, tov: 12 };
const KEYS = ['pts', 'reb', 'ast', 'stl', 'blk', 'tpm', 'fgm', 'fga', 'ftm', 'fta', 'tov'];
const prior = new Map(PLAYERS.map(p => [normaliseName(p.name), { pts: p.pts, reb: p.reb, ast: p.ast, stl: p.stl, blk: p.blk, tpm: p.tpm, fgm: p.fgp * p.fga, fga: p.fga, ftm: p.ftp * p.fta, fta: p.fta, tov: p.tov }]));
const mean = (rows, i) => rows.reduce((s, r) => s + r[i], 0) / rows.length;

// Build samples: (prior, history rows oldest->newest before t, target = mean of next H games)
const samples = [];
for (const [name, rowsNewest] of Object.entries(logs)) {
  const P = prior.get(normaliseName(name)); if (!P) continue;
  const rows = rowsNewest.filter(r => r[1] > 0).slice().reverse();
  for (let t = 3; t + H <= rows.length; t++) {
    const hist = rows.slice(0, t), fut = rows.slice(t, t + H);
    const target = {}; for (const k of KEYS) target[k] = mean(fut, STAT[k]);
    samples.push({ P, hist, target, t });
  }
}
// Scale for normalising errors: SD of the target per stat.
const sd = {}; for (const k of KEYS) { const xs = samples.map(s => s.target[k]); const m = xs.reduce((a, b) => a + b, 0) / xs.length; sd[k] = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length); }

function predict(s, { K, n, k, perMin = false, mN = 5 }) {
  const t = s.hist.length; const rec = s.hist.slice(-n); const w = rec.length / (rec.length + k);
  const out = {};
  for (const key of KEYS) {
    const S = mean(s.hist, STAT[key]); const base = (s.P[key] * K + S * t) / (K + t);
    out[key] = k === Infinity ? base : base * (1 - w) + mean(rec, STAT[key]) * w;
  }
  if (perMin) { // rescale by recent minutes relative to the minutes implied by the blend
    const mAll = mean(s.hist, 1), mRec = mean(s.hist.slice(-mN), 1); const mBlend = (() => { const r = s.hist.slice(-n); const w2 = r.length / (r.length + k); return k === Infinity ? mAll : mAll * (1 - w2) + mean(r, 1) * w2; })();
    const f = mBlend > 0 ? Math.min(1.3, Math.max(0.7, (0.5 * mRec + 0.5 * mBlend) / mBlend)) : 1;
    for (const key of KEYS) out[key] *= f;
  }
  return out;
}
function score(cfg) {
  const se = Object.fromEntries(KEYS.map(k => [k, 0]));
  for (const s of samples) { const p = predict(s, cfg); for (const k of KEYS) se[k] += ((p[k] - s.target[k]) / sd[k]) ** 2; }
  const per = Object.fromEntries(KEYS.map(k => [k, Math.sqrt(se[k] / samples.length)]));
  return { rmse: KEYS.reduce((a, k) => a + per[k], 0) / KEYS.length, per };
}
const grid = [];
for (const K of [0, 4, 8, 12, 18, 25, 40]) for (const n of [5, 7, 10, 15]) for (const k of [3, 6, 10, 20, Infinity]) for (const perMin of [false, true]) {
  if (k === Infinity && n !== 10) continue;
  grid.push({ K, n, k, perMin });
}
const results = grid.map(cfg => ({ cfg, ...score(cfg) })).sort((a, b) => a.rmse - b.rmse);
const current = score({ K: 25, n: 10, k: 10 });
console.log(`samples ${samples.length} from ${new Set(samples.map(s => s.P)).size} players, horizon ${H} games`);
console.log(`current engine (K=25, n=10, k=10): ${current.rmse.toFixed(4)}`);
console.log('season average only (K=0, no form):', score({ K: 0, n: 10, k: Infinity }).rmse.toFixed(4));
console.log('preseason only:', score({ K: 1e9, n: 10, k: Infinity }).rmse.toFixed(4));
console.log('last 5 only:', score({ K: 0, n: 5, k: 0 }).rmse.toFixed(4), ' last 10 only:', score({ K: 0, n: 10, k: 0 }).rmse.toFixed(4));
console.log('top 12:'); for (const r of results.slice(0, 12)) console.log(`  K=${r.cfg.K} n=${r.cfg.n} k=${r.cfg.k} perMin=${r.cfg.perMin}  ${r.rmse.toFixed(4)}`);
const best = results[0];
console.log('per-stat error, current -> best:'); for (const k of KEYS) console.log(`  ${k.padEnd(4)} ${current.per[k].toFixed(3)} -> ${best.per[k].toFixed(3)}`);
if (args.json) console.log(JSON.stringify({ best: best.cfg, bestRmse: best.rmse, currentRmse: current.rmse, samples: samples.length }));
