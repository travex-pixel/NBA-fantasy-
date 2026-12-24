#!/usr/bin/env node
// Pre-tip lineup check for one US game day: for each rostered player, the tip time, whether the game has started,
// the live ESPN injury tag, and whether it is the second night of a back-to-back (when veterans get rested).
// Reads ESPN's public scoreboard and injury report live; nothing is guessed. A scratch announced after this runs
// is not covered, so the report always prints when it was taken.
//
// Usage: node scripts/pretip.mjs [--date YYYY-MM-DD] [--tz Australia/Sydney] [--slots 10] "Player One" "Player Two" ...
//   --date is the US Eastern game date (default: today in US Eastern time).
import { readFileSync } from 'node:fs';
import { normaliseInjuries, etDateOf } from './fetch-espn.mjs';
import { normaliseName, resolveName } from '../src/engine.js';

const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36', 'Accept': 'application/json' };
const SCOREBOARD_URL = d => `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${d.replaceAll('-', '')}`;
const INJ_URL = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/injuries';
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** Scoreboard payload -> { TEAM: { tip, opp, home, state } } keyed by ESPN abbreviation. state: pre | in | post. */
export function gamesByTeam(json) {
  if (!Array.isArray(json?.events)) throw new Error('unexpected ESPN scoreboard payload shape');
  const out = {};
  for (const ev of json.events) {
    const comp = ev.competitions?.[0]; const cs = comp?.competitors || []; if (cs.length !== 2 || !ev.date) continue;
    const state = comp.status?.type?.state || ev.status?.type?.state || 'pre';
    const detail = comp.status?.type?.description || ev.status?.type?.description || '';
    for (const c of cs) {
      const o = cs.find(x => x !== c);
      out[c.team?.abbreviation] = { tip: new Date(ev.date).toISOString(), opp: o.team?.abbreviation, home: c.homeAway === 'home', state: /postpon|cancel/i.test(detail) ? 'off' : state };
    }
  }
  return out;
}

/**
 * Build the report. Pure: all inputs are passed in.
 * roster: [{ name, team }] (team = ESPN abbreviation, or null if unknown); today/prev: scoreboard payloads for the
 * game date and the day before; injuries: normaliseInjuries() output; now: Date.
 */
export function buildReport({ date, roster, today, prev, injuries, now = new Date(), slots = 10 }) {
  const games = gamesByTeam(today), yesterday = gamesByTeam(prev);
  const injByName = Object.fromEntries(Object.entries(injuries || {}).map(([n, v]) => [normaliseName(n), v]));
  const rows = [], idle = [], unknown = [];
  for (const p of roster) {
    if (!p.team) { unknown.push(p.name); continue; }
    const g = games[p.team];
    const inj = injByName[normaliseName(p.name)] || null;
    const status = inj?.status || null;
    const out = /^out|suspen/i.test(status || ''), doubt = /doubt/i.test(status || '') || /doubtful/i.test(inj?.comment || '');
    const flag = out ? 'OUT' : doubt ? 'DOUBTFUL' : status ? 'CHECK' : null;
    if (!g || g.state === 'off') { idle.push({ name: p.name, team: p.team, status, flag }); continue; }
    rows.push({ name: p.name, team: p.team, opp: g.opp, home: g.home, tip: g.tip, started: g.state !== 'pre' || new Date(g.tip) <= now,
      status, flag, b2b: !!yesterday[p.team] && yesterday[p.team].state !== 'off', comment: inj?.comment || null, injuryDate: inj?.date || null });
  }
  rows.sort((a, b) => a.tip.localeCompare(b.tip) || a.name.localeCompare(b.name));
  const open = rows.filter(r => !r.started);
  const bench = rows.filter(r => r.flag === 'OUT' || r.flag === 'DOUBTFUL');
  const check = rows.filter(r => r.flag === 'CHECK');
  const restRisk = rows.filter(r => r.b2b && !r.flag);
  const usable = rows.filter(r => r.flag !== 'OUT' && r.flag !== 'DOUBTFUL').length;
  return { date, takenAt: now.toISOString(), slots, rows, idle, unknown, firstTip: rows[0]?.tip || null, nextTip: open[0]?.tip || null,
    bench, check, restRisk, usable, mustSit: Math.max(0, usable - slots), emptySlots: Math.max(0, slots - usable) };
}

const fmt = (iso, tz) => new Intl.DateTimeFormat('en-AU', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));

/** Plain-text report. */
export function formatReport(r, tz = 'Australia/Sydney') {
  const L = [`PRE-TIP CHECK for US ${r.date} (times in ${tz}; injury report read ${fmt(r.takenAt, tz)})`];
  if (!r.rows.length) { L.push('No rostered player has a game on this date.'); if (r.unknown.length) L.push('Team not known for: ' + r.unknown.join(', ')); return L.join('\n'); }
  L.push(`First tip ${fmt(r.firstTip, tz)}${r.nextTip && r.nextTip !== r.firstTip ? `; next unlocked tip ${fmt(r.nextTip, tz)}` : r.nextTip ? '' : '; every game has started'}. ${r.rows.length} with games, ${r.usable} not ruled out, ${r.slots} slots` +
    (r.mustSit ? ` -> ${r.mustSit} must sit` : r.emptySlots ? ` -> ${r.emptySlots} empty` : '') + '.');
  if (r.bench.length) L.push('BENCH (ruled out or doubtful): ' + r.bench.map(x => x.name + (x.started ? ' [game started]' : '')).join(', '));
  if (r.check.length) L.push('CHECK AGAIN BEFORE TIP (questionable): ' + r.check.map(x => `${x.name} (${fmt(x.tip, tz)})`).join(', '));
  if (r.restRisk.length) L.push('BACK-TO-BACK, no tag yet (rest risk; put in a late or Util slot if you can): ' + r.restRisk.map(x => x.name).join(', '));
  if (!r.bench.length && !r.check.length && !r.restRisk.length) L.push('No injury tags and no back-to-backs.');
  L.push('');
  for (const x of r.rows) L.push(`  ${fmt(x.tip, tz).padEnd(13)} ${x.name.padEnd(20)} ${x.team} ${x.home ? 'v' : '@'} ${x.opp}`.padEnd(48) +
    [x.started ? 'STARTED' : '', x.flag ? `${x.flag}: ${x.status}` : 'ok', x.b2b ? 'B2B' : ''].filter(Boolean).join(' | ') + (x.comment ? `\n      ${x.comment.slice(0, 220)}` : ''));
  if (r.idle.length) L.push('  no game: ' + r.idle.map(x => x.name + (x.flag ? ` (${x.status})` : '')).join(', '));
  if (r.unknown.length) L.push('  team not known (not checked): ' + r.unknown.join(', '));
  return L.join('\n');
}

async function getJson(url) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(45000) });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  if (!/json/.test(res.headers.get('content-type') || '')) throw new Error(`non-JSON response from ${url}`);
  return res.json();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2); const opt = {}; const names = [];
  for (let i = 0; i < argv.length; i++) { if (argv[i].startsWith('--')) opt[argv[i].slice(2)] = argv[++i]; else names.push(argv[i]); }
  if (!names.length) { console.error('usage: node scripts/pretip.mjs [--date YYYY-MM-DD] [--tz Australia/Sydney] [--slots 10] "Player One" ...'); process.exit(1); }
  const date = opt.date || etDateOf(new Date().toISOString()); const tz = opt.tz || 'Australia/Sydney';
  const live = JSON.parse(readFileSync(new URL('../data/live-stats.json', import.meta.url), 'utf8'));
  const pool = Object.entries(live.players).map(([name, v]) => ({ name, team: v.team }));
  const roster = names.map(n => { const m = resolveName(n, pool).match; return { name: m ? m.name : n, team: m ? m.team : null }; });
  const [today, prev, injJson] = await Promise.all([getJson(SCOREBOARD_URL(date)), getJson(SCOREBOARD_URL(addDays(date, -1))), getJson(INJ_URL)]);
  const report = buildReport({ date, roster, today, prev, injuries: normaliseInjuries(injJson), slots: Number(opt.slots) || 10 });
  console.log(opt.json ? JSON.stringify(report) : formatReport(report, tz));
}
