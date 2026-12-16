// Holdout check of per-stat blend weights: choose weights on half the players, score on the other half.
import { readFileSync } from 'node:fs';
import { PLAYERS } from '../src/data.js';
import { normaliseName, hashKey } from '../src/engine.js';
const logs = JSON.parse(readFileSync('data/gamelogs-full.json', 'utf8')).players;
const STAT = { min: 1, pts: 2, reb: 3, ast: 4, stl: 5, blk: 6, tpm: 7, fgm: 8, fga: 9, ftm: 10, fta: 11, tov: 12 };
const KEYS = ['pts', 'reb', 'ast', 'stl', 'blk', 'tpm', 'fgm', 'fga', 'ftm', 'fta', 'tov'];
const prior = new Map(PLAYERS.map(p => [normaliseName(p.name), { pts: p.pts, reb: p.reb, ast: p.ast, stl: p.stl, blk: p.blk, tpm: p.tpm, fgm: p.fgp * p.fga, fga: p.fga, ftm: p.ftp * p.fta, fta: p.fta, tov: p.tov }]));
const mean = (rows, i) => rows.reduce((s, r) => s + r[i], 0) / rows.length;
const GROUPED = { pts: [8, 20], fgm: [8, 20], fga: [8, 8], ast: [8, 30], reb: [8, 30], tpm: [10, 40], ftm: [40, 15], fta: [40, 15], tov: [20, 20], stl: [60, 40], blk: [60, 40] };
for (const H of [3, 5, 10]) {
  const S = { 0: [], 1: [] };
  for (const [name, rowsNewest] of Object.entries(logs)) { const P = prior.get(normaliseName(name)); if (!P) continue; const half = hashKey(name) & 1; const rows = rowsNewest.filter(r => r[1] > 0).slice().reverse();
    for (let t = 3; t + H <= rows.length; t++) { const hist = rows.slice(0, t), fut = rows.slice(t, t + H); const target = {}; for (const k of KEYS) target[k] = mean(fut, STAT[k]); S[half].push({ P, hist, target }); } }
  const all = [...S[0], ...S[1]]; const sd = {}; for (const k of KEYS) { const xs = all.map(s => s.target[k]); const m = xs.reduce((a, b) => a + b, 0) / xs.length; sd[k] = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length); }
  const err = (samples, key, K, k) => { let se = 0; for (const s of samples) { const t = s.hist.length; const Sx = mean(s.hist, STAT[key]); const base = (s.P[key] * K + Sx * t) / (K + t); const rec = s.hist.slice(-10); const w = rec.length / (rec.length + k); const p = base * (1 - w) + mean(rec, STAT[key]) * w; se += ((p - s.target[key]) / sd[key]) ** 2; } return Math.sqrt(se / samples.length); };
  const fit = samples => Object.fromEntries(KEYS.map(key => { let b = [25, 10, Infinity]; for (const K of [5, 10, 15, 25, 40, 60, 100]) for (const k of [5, 10, 20, 40, 1e9]) { const e = err(samples, key, K, k); if (e < b[2]) b = [K, k, e]; } return [key, b]; }));
  let cur = 0, fitted = 0, grouped = 0;
  for (const [tr, te] of [[0, 1], [1, 0]]) { const f = fit(S[tr]); for (const key of KEYS) { cur += err(S[te], key, 25, 10); fitted += err(S[te], key, f[key][0], f[key][1]); grouped += err(S[te], key, ...GROUPED[key]); } }
  const n = 2 * KEYS.length;
  console.log(`horizon ${H}: holdout error current ${(cur / n).toFixed(4)} | per-stat fitted on other half ${(fitted / n).toFixed(4)} | grouped preset ${(grouped / n).toFixed(4)}`);
  for (const key of ['stl', 'blk', 'fga', 'pts', 'ftm']) { let c = 0, g = 0; for (const te of [0, 1]) { c += err(S[te], key, 25, 10); g += err(S[te], key, ...GROUPED[key]); } console.log(`   ${key}: current ${(c / 2).toFixed(4)} grouped ${(g / 2).toFixed(4)}`); }
}
