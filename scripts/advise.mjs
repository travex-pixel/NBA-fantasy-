#!/usr/bin/env node
// Weekly advisor: one command that turns "my roster, their roster, who is on the wire" into odds, lineup calls,
// add/drop moves and (optionally) a trade check. Everything is simulated with the same engine the app uses.
//
// Usage: node scripts/advise.mjs path/to/input.json [--sims 2000] [--quick]
//
// input.json (names as Yahoo shows them; full names are safest):
// {
//   "today": "2026-12-16",            US Eastern date (default: now in ET)
//   "started": false,                 true once today's games have begun: moves then count from tomorrow
//   "week": 8,                        default: the Yahoo week containing today
//   "mine": ["Tyrese Maxey", ...],     active roster (not IL)
//   "added":   { "Grayson Allen": "2026-12-15" },     players I added this week -> first date they counted
//   "dropped": { "Payton Pritchard": "2026-12-14" },  players I dropped this week -> last date they counted
//   "opp": [...], "oppAdded": {}, "oppDropped": {},
//   "benched": { "2026-12-14": ["Brook Lopez"] }, "oppBenched": {...}   players who sat on a past day by choice
//   "actuals": { "mine": {...}, "opp": {...} },       optional Yahoo matchup totals (fgm, fga, ftm, fta, tpm,
//                                                     pts, reb, ast, stl, blk, tov); default: from box scores
//   "freeAgents": [...], "addsLeft": 2, "reserve": 1, "protect": [...],
//   "positions": { "Grayson Allen": ["SG", "SF"] },   optional Yahoo eligibility overrides
//   "futureOpps": [[...], [...]],                     optional; default: a typical league team
//   "trade": { "partner": [...], "give": [...], "get": [...] }   optional
// }
import { readFileSync } from 'node:fs';
import * as E from '../src/engine.js';
import { PLAYERS } from '../src/data.js';

const argv = process.argv.slice(2);
const flag = (k, d) => { const i = argv.indexOf('--' + k); return i < 0 ? d : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
const file = argv.find(a => !a.startsWith('--') && a.endsWith('.json'));
if (!file) { console.error('usage: node scripts/advise.mjs input.json [--sims 2000] [--quick]'); process.exit(1); }
const input = JSON.parse(readFileSync(file, 'utf8'));
const quick = !!flag('quick', false);
const SIMS = Number(flag('sims', quick ? 800 : 2000));
const D = new URL('../data/', import.meta.url);
const read = f => JSON.parse(readFileSync(new URL(f, D), 'utf8'));
const live = read('live-stats.json'), schedule = read('schedule.json'), logs10 = read('gamelogs.json'), logsFull = read('gamelogs-full.json');
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// ---- player pool: draft pool + every ESPN regular, blended and valued exactly like the app ----
let pool = E.extendPool(PLAYERS, live.players);
pool = E.applyLiveStats(pool, live.players, { injuries: live.injuries }).players;
pool = E.applyRecentForm(pool, logs10.players).players;
for (const [name, pos] of Object.entries(input.positions || {})) { const r = E.resolveName(name, pool); if (r.match) r.match.positions = pos, r.match.positionsApprox = false; }
const valued = E.computeValues(pool);
const warnings = [];
function resolve(names, label, { strict = true } = {}) {
  const out = [];
  for (const n of names || []) {
    const r = E.resolveName(n, valued);
    if (r.match) out.push(r.match);
    else if (r.ambiguous) warnings.push(`${label}: "${n}" is ambiguous (${r.ambiguous.slice(0, 4).map(p => p.name).join(' / ')}). Use the full name.`);
    else warnings.push(`${label}: "${n}" not found in ESPN data${strict ? '' : ' (skipped)'}.`);
  }
  return out;
}
const windowed = (players, added = {}, dropped = {}) => players.map(p => {
  const a = Object.entries(added).find(([n]) => E.resolveName(n, [p]).match), d = Object.entries(dropped).find(([n]) => E.resolveName(n, [p]).match);
  return { ...p, ...(a ? { activeFrom: a[1] } : {}), ...(d ? { activeUntil: d[1] } : {}) };
});

const today = input.today || E.etDateOf(new Date().toISOString());
const week = input.week ? E.weekRange(input.week) : E.weekOf(today);
const started = !!input.started;
const effective = started ? addDays(today, 1) : today;
const mine = resolve(input.mine, 'my roster');
const droppedMine = resolve(Object.keys(input.dropped || {}), 'dropped');
const opp = resolve(input.opp, 'opponent');
const droppedOpp = resolve(Object.keys(input.oppDropped || {}), 'opponent dropped');
const mineWeek = windowed([...mine, ...droppedMine.filter(p => !mine.includes(p))], input.added, input.dropped);
const oppWeek = windowed([...opp, ...droppedOpp.filter(p => !opp.includes(p))], input.oppAdded, input.oppDropped);
const fa = resolve(input.freeAgents, 'free agents', { strict: false }).filter(p => !mine.includes(p) && !opp.includes(p));

const latestLog = Object.values(logsFull.players).reduce((m, r) => (r[0] && r[0][0] > m ? r[0][0] : m), '');
const yesterday = addDays(today, -1);
const pct = x => (100 * x).toFixed(0) + '%';
const f3 = x => x.toFixed(3).replace(/^0/, '');
const fmt = (k, v) => (k === 'fgp' || k === 'ftp' ? f3(v) : Math.round(v).toString());
const last = p => p.name.split(' ').slice(-1)[0];
const line = s => console.log(s);

line(`WEEK ${week.week}  ${week.start} -> ${week.end}   today (US ET) ${today}${started ? ' (games under way: moves count from tomorrow)' : ''}`);
line(`data: stats ${live.fetchedAt} | box scores to ${latestLog} | schedule ${schedule.fetchedAt}`);
if (latestLog < yesterday && today > week.start) warnings.push(`Box scores only run to ${latestLog}; week-to-date totals miss games after that. Run fetch-espn first.`);

// ---- week to date ----
let actualMine = input.actuals?.mine || null, actualOpp = input.actuals?.opp || null;
if (today > week.start && (!actualMine || !actualOpp)) {
  const end = addDays(today, -1);
  const benchIds = m => Object.fromEntries(Object.entries(m || {}).map(([d, names]) => [d, resolve(names, 'benched').map(p => p.id)]));
  const am = E.actualsFromLogs(mineWeek, logsFull.players, week.start, end, { benched: benchIds(input.benched) }), ao = E.actualsFromLogs(oppWeek, logsFull.players, week.start, end, { benched: benchIds(input.oppBenched) });
  actualMine = actualMine || am.totals; actualOpp = actualOpp || ao.totals;
  line(`\nWEEK TO DATE (${week.start} .. ${end}, ${input.actuals ? 'from Yahoo' : `estimated from box scores: ${am.games} vs ${ao.games} starts`})`);
  line('  ' + E.CATS.map(c => `${c.label} ${fmt(c.key, actualMine[c.key])}-${fmt(c.key, actualOpp[c.key])}`).join('  '));
}

// ---- odds ----
const base = E.simulateMatchup(mineWeek, oppWeek, schedule, { ...week, fromDate: today, gamelogs: logs10.players, actualMine, actualTheirs: actualOpp, sims: SIMS * 2 });
line(`\nODDS (${base.sims} simulated weeks): win ${pct(base.pWin)}${base.pTie > 0.005 ? `, tie ${pct(base.pTie)}` : ''}, expected categories ${base.expCats.toFixed(2)} of 9. Starts left ${base.gamesMine.toFixed(1)} vs ${base.gamesTheirs.toFixed(1)}`);
for (const c of base.cats) line(`  ${c.label.padEnd(4)} ${pct(c.pWin).padStart(4)}  ${c.state.padEnd(6)}  final ~${fmt(c.key, c.mine)} vs ${fmt(c.key, c.theirs)}`);

// ---- lineups ----
line('\nLINEUP CALLS (days with more healthy players than starting slots)');
let anyBench = false;
for (let d = today; d <= week.end; d = addDays(d, 1)) {
  const r = E.benchAdvice({ mine: mineWeek, opp: oppWeek, schedule, gamelogs: logs10.players, week, today, date: d, actualMine, actualTheirs: actualOpp, sims: SIMS });
  if (!r.surplus) continue; anyBench = true;
  const name = id => valued.find(p => (p.id ?? p.name) === id)?.name || id;
  const top = r.options.slice(0, 3).map(o => `${last(o.player)} ${o.expCats.toFixed(2)}`).join(', ');
  line(`  ${d}: ${r.playing} playing for 10 slots -> sit ${r.bench.map(name).join(', ')}${r.default.join() !== r.bench.join() ? ` (Start Active Players would sit ${r.default.map(name).join(', ')})` : ''}   [exp. cats if sat: ${top}]`);
}
if (!anyBench) line('  none: everyone healthy fits every day');
const empty = [];
for (let d = today; d <= week.end; d = addDays(d, 1)) { const n = mineWeek.filter(p => (!p.activeFrom || d >= p.activeFrom) && (!p.activeUntil || d <= p.activeUntil) && E.gamesFor(schedule, p.team, d, d).length && !E.injuryOut(p, d)).length; if (n < 10) empty.push(`${d.slice(5)}: ${n}`); }
if (empty.length) line(`  healthy players with games (of 10 slots): ${empty.join(' | ')}`);

// ---- moves ----
if (fa.length) {
  const bench = E.benchmarkTeam(valued, { asOf: addDays(week.end, 1) });
  const futureOpps = (input.futureOpps || []).map((names, i) => resolve(names, `future opponent ${i + 1}`));
  const future = [];
  const opps = futureOpps.length ? futureOpps : [bench];
  // next two weeks, the second discounted (rosters and injuries change), each averaged over the opponents given
  for (let i = 1; i <= 2; i++) { const r = E.weekRange(week.week + i); for (const o of opps) future.push({ start: r.start, end: r.end, opp: o, weight: Math.pow(0.85, i - 1) / opps.length }); }
  const totalW = future.reduce((s, f) => s + f.weight, 0);
  const plan = E.planMoves({ mine: mineWeek.filter(p => !p.activeUntil || p.activeUntil >= today), opp: oppWeek, freeAgents: fa, schedule, gamelogs: logs10.players, week, today, effectiveFrom: effective,
    actualMine, actualTheirs: actualOpp, addsLeft: input.addsLeft ?? 3, reserve: input.reserve ?? 1, protect: resolve(input.protect || [], 'protect').map(p => p.id),
    future, screenSims: quick ? 250 : 500, sims: SIMS, maxDrops: quick ? 4 : 6, maxAdds: quick ? 10 : 18 });
  const perWeek = x => x / totalW; // weighted average gain per later week
  line(`\nMOVES (${input.addsLeft ?? 3} adds left, keeping ${input.reserve ?? 1} for injuries unless a move is worth 0.3+ categories; new players count from ${plan.effectiveFrom})`);
  if (!plan.moves.length) line('  none worth an add right now');
  plan.moves.forEach((m, i) => line(`  ${i + 1}. ADD ${m.add.name} (${m.add.team}, ${m.addGames} games left) / DROP ${m.drop.name} (${m.dropGames} left): this week ${m.dThis >= 0 ? '+' : ''}${m.dThis.toFixed(2)} cats, win ${pct(m.before.pWin)} -> ${pct(m.after.pWin)}; later weeks ${perWeek(m.dFuture) >= 0 ? '+' : ''}${perWeek(m.dFuture).toFixed(2)} cats/week${m.add.positionsApprox ? ' [positions approximate]' : ''}`
    + (m.after.cats ? `\n     win chance by category after the move (change): ${m.after.cats.map(c => { const b = base.cats.find(x => x.key === c.key); const dlt = Math.round(100 * (c.pWin - (b ? b.pWin : c.pWin))); return `${c.label} ${pct(c.pWin)} (${dlt >= 0 ? '+' : ''}${dlt})`; }).join(', ')}` : '')));
  line('  best alternatives considered (this week | later weeks per week):');
  for (const x of plan.ranked.slice(0, 8)) line(`    ${x.add.name} for ${x.drop.name}: ${x.dThis >= 0 ? '+' : ''}${x.dThis.toFixed(2)} | ${perWeek(x.dFuture) >= 0 ? '+' : ''}${perWeek(x.dFuture).toFixed(2)}${x.refined ? '' : ' (quick estimate)'}`);
}

// ---- trade ----
if (input.trade) {
  const partner = resolve(input.trade.partner, 'trade partner'), give = resolve(input.trade.give, 'give'), get = resolve(input.trade.get, 'get');
  const weeks = [1, 2, 3].map(i => E.weekRange(week.week + i));
  const bench = E.benchmarkTeam(valued, { asOf: weeks[0].start });
  const r = E.evaluateTrade({ mine, theirs: partner, give, get, schedule, gamelogs: logs10.players, weeks, opps: [bench, ...(input.futureOpps || []).map((n, i) => resolve(n, `future opponent ${i + 1}`))], sims: SIMS, today });
  line(`\nTRADE: give ${give.map(p => p.name).join(' + ')} for ${get.map(p => p.name).join(' + ')} (next 3 weeks, vs a typical team${input.futureOpps ? ' and your listed opponents' : ''})`);
  line(`  you:  ${r.me.delta >= 0 ? '+' : ''}${r.me.delta.toFixed(2)} cats/week${r.me.dropped.length ? `, then drop ${r.me.dropped.map(p => p.name).join(', ')}` : ''}`);
  line('        ' + E.CATS.map(c => `${c.label} ${r.me.cats[c.key] >= 0 ? '+' : ''}${(100 * r.me.cats[c.key]).toFixed(0)}`).join('  ') + '  (points of win chance)');
  line(`  them: ${r.them.delta >= 0 ? '+' : ''}${r.them.delta.toFixed(2)} cats/week${r.them.dropped.length ? `, then they drop ${r.them.dropped.map(p => p.name).join(', ')}` : ''}`);
}

const approx = [...mine, ...fa].filter(p => p.positionsApprox).map(p => p.name);
if (approx.length) warnings.push(`Positions guessed from ESPN for: ${approx.join(', ')}. Pass "positions" for exact Yahoo eligibility.`);
const injured = [...mine, ...opp].filter(p => p.injury).map(p => `${p.name} ${p.injury.status}${p.injury.returnDate ? ' (est. ' + p.injury.returnDate + ')' : ''}`);
if (injured.length) line(`\nINJURY REPORT: ${injured.join('; ')}`);
if (warnings.length) { line('\nWARNINGS'); for (const w of warnings) line('  - ' + w); }
