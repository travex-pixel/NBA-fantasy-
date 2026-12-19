// Draft War Room engine — pure logic, no DOM. Works as an ES module and when inlined.
// Everything here is deterministic and unit-tested (see test/engine.test.js).

export const CATS = [
  { key: 'fgp', label: 'FG%', higherIsBetter: true,  pct: true, att: 'fga' },
  { key: 'ftp', label: 'FT%', higherIsBetter: true,  pct: true, att: 'fta' },
  { key: 'tpm', label: '3PM', higherIsBetter: true },
  { key: 'pts', label: 'PTS', higherIsBetter: true },
  { key: 'reb', label: 'REB', higherIsBetter: true },
  { key: 'ast', label: 'AST', higherIsBetter: true },
  { key: 'stl', label: 'ST',  higherIsBetter: true },
  { key: 'blk', label: 'BLK', higherIsBetter: true },
  { key: 'tov', label: 'TO',  higherIsBetter: false },
];

export const LEAGUE = {
  name: 'Worldwide League',
  yahooLeagueId: 60156,
  season: '2026-27',
  teams: 10,
  pickClockSeconds: 60,
  scoring: 'H2H 9-cat',
  // Active roster slots in Yahoo order. IL slots are separate (4) and only usable for injured players.
  slots: ['PG', 'SG', 'G', 'SF', 'PF', 'F', 'C', 'C', 'Util', 'Util', 'BN', 'BN', 'BN'],
  ilSlots: 4,
};

export const SLOT_ELIGIBILITY = {
  PG: ['PG'], SG: ['SG'], G: ['PG', 'SG'], SF: ['SF'], PF: ['PF'], F: ['SF', 'PF'],
  C: ['C'], Util: null, BN: null, // null = any position
};

export const ROSTER_SIZE = LEAGUE.slots.length; // 13 draftable players

// ---------- Snake draft math ----------
export function teamOnClock(overallPick, numTeams) {
  if (overallPick < 1) throw new Error('overallPick must be >= 1');
  const round = Math.ceil(overallPick / numTeams);
  const idx = (overallPick - 1) % numTeams; // 0-based position within the round
  return round % 2 === 1 ? idx + 1 : numTeams - idx; // 1-based draft slot
}
export function roundOf(overallPick, numTeams) { return Math.ceil(overallPick / numTeams); }
export function pickInRound(overallPick, numTeams) { return ((overallPick - 1) % numTeams) + 1; }

/** All overall pick numbers belonging to draft slot `slot` (1-based). */
export function picksForSlot(slot, numTeams, rounds = ROSTER_SIZE) {
  const out = [];
  for (let r = 1; r <= rounds; r++) {
    const pos = r % 2 === 1 ? slot : numTeams + 1 - slot;
    out.push((r - 1) * numTeams + pos);
  }
  return out;
}
export function nextPickForSlot(slot, numTeams, currentOverall, rounds = ROSTER_SIZE) {
  return picksForSlot(slot, numTeams, rounds).find(p => p >= currentOverall) ?? null;
}
export function followingPickForSlot(slot, numTeams, currentOverall, rounds = ROSTER_SIZE) {
  const list = picksForSlot(slot, numTeams, rounds).filter(p => p > currentOverall);
  return list[0] ?? null;
}

// ---------- Names ----------
export function normaliseName(s) {
  return String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’'`.]/g, '')
    .replace(/\b(jr|sr|ii|iii|iv)\b/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ').trim()
    .replace(/^.*$/, n => NAME_ALIASES[n] || n);
}
/** Yahoo / common short forms -> the spelling ESPN uses (both sides normalised). */
const NAME_ALIASES = { 'herb jones': 'herbert jones', 'lu dort': 'luguentz dort', 'nicolas claxton': 'nic claxton', 'carlton carrington': 'bub carrington', 'cam johnson': 'cameron johnson', 'moe wagner': 'moritz wagner', 'nahshon hyland': 'bones hyland', 'cameron thomas': 'cam thomas', 'alexandre sarr': 'alex sarr' };

/**
 * Resolve a typed name against players. Returns { match } for a unique hit,
 * { ambiguous: [players] } when several fit, or { none: true }.
 */
export function resolveName(input, players) {
  const q = normaliseName(input);
  if (!q) return { none: true };
  const exact = players.filter(p => normaliseName(p.name) === q);
  if (exact.length === 1) return { match: exact[0] };
  if (exact.length > 1) return { ambiguous: exact };
  const parts = q.split(' ');
  const last = parts[parts.length - 1];
  // last-name only, or "first last" with partial first name, or contains
  const contains = players.filter(p => normaliseName(p.name).includes(q));
  if (contains.length === 1) return { match: contains[0] };
  if (contains.length > 1) return { ambiguous: contains };
  const lastOnly = players.filter(p => normaliseName(p.name).split(' ').slice(-1)[0] === last);
  if (lastOnly.length === 1 && parts.length === 1) return { match: lastOnly[0] };
  if (parts.length > 1) {
    const firstInit = parts[0];
    const fl = lastOnly.filter(p => normaliseName(p.name).startsWith(firstInit));
    if (fl.length === 1) return { match: fl[0] };
    if (fl.length > 1) return { ambiguous: fl };
  }
  if (lastOnly.length > 1) return { ambiguous: lastOnly };
  return { none: true };
}

/** Parse "TAKEN: A, B, C" / newline / semicolon separated lists. */
export function parseNameList(text) {
  return String(text || '')
    .replace(/^\s*(taken|drafted|gone)\s*:\s*/i, '')
    .split(/[\n,;]+/).map(s => s.trim()).filter(Boolean);
}

// ---------- Category value model (z-scores) ----------
const COUNTING = ['tpm', 'pts', 'reb', 'ast', 'stl', 'blk', 'tov'];

function mean(a) { return a.reduce((s, x) => s + x, 0) / (a.length || 1); }
function sd(a) { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length || 1)) || 1; }

/**
 * Compute per-category z-scores for every player.
 * - Counting stats: z of per-game value (optionally scaled by games played / 82).
 * - Percentages: impact = (pct - poolAvgPct) * attempts, then z of impact (volume-aware).
 * - Turnovers: sign flipped so fewer = better.
 * - Players with a missing stat get z = 0 for that cat (no artificial advantage) and `missing` listed.
 * The pool used for mean/SD is the top `poolSize` players by a first-pass total, so the baseline is
 * "a draftable player", not the whole NBA.
 */
export function computeValues(players, opts = {}) {
  const poolSize = opts.poolSize ?? 130;
  const gpWeight = opts.gpWeight ?? true;
  const weights = opts.weights ?? {};
  const scale = p => (gpWeight && p.gp ? Math.min(p.gp, 82) / 82 : 1);

  const stat = (p, k) => (typeof p[k] === 'number' && !Number.isNaN(p[k]) ? p[k] : null);

  function pass(pool) {
    const poolFga = pool.map(p => stat(p, 'fga') ?? 0);
    const poolFta = pool.map(p => stat(p, 'fta') ?? 0);
    const avgFgp = pool.reduce((s, p) => s + (stat(p, 'fgp') ?? 0) * (stat(p, 'fga') ?? 0), 0) / (poolFga.reduce((a, b) => a + b, 0) || 1);
    const avgFtp = pool.reduce((s, p) => s + (stat(p, 'ftp') ?? 0) * (stat(p, 'fta') ?? 0), 0) / (poolFta.reduce((a, b) => a + b, 0) || 1);
    const impact = (p, pk, ak, avg) => {
      const v = stat(p, pk), a = stat(p, ak);
      return v == null || a == null ? null : (v - avg) * a;
    };
    const raw = {};
    for (const k of COUNTING) raw[k] = pool.map(p => { const v = stat(p, k); return v == null ? null : v * scale(p); });
    raw.fgp = pool.map(p => { const v = impact(p, 'fgp', 'fga', avgFgp); return v == null ? null : v * scale(p); });
    raw.ftp = pool.map(p => { const v = impact(p, 'ftp', 'fta', avgFtp); return v == null ? null : v * scale(p); });
    const stats = {};
    for (const k of Object.keys(raw)) {
      const vals = raw[k].filter(v => v != null);
      stats[k] = { m: mean(vals), s: sd(vals) };
    }
    return { stats, avgFgp, avgFtp };
  }

  function zFor(p, model, sc = scale) {
    const z = {}; const missing = [];
    for (const c of CATS) {
      let v;
      if (c.pct) {
        const pv = stat(p, c.key), a = stat(p, c.att);
        v = pv == null || a == null ? null : (pv - (c.key === 'fgp' ? model.avgFgp : model.avgFtp)) * a * sc(p);
      } else {
        const pv = stat(p, c.key);
        v = pv == null ? null : pv * sc(p);
      }
      if (v == null) { z[c.key] = 0; missing.push(c.key); continue; }
      let zz = (v - model.stats[c.key].m) / model.stats[c.key].s;
      if (!c.higherIsBetter) zz = -zz;
      z[c.key] = zz;
    }
    return { z, missing };
  }

  const total = (z) => CATS.reduce((s, c) => s + (weights[c.key] ?? 1) * z[c.key], 0);

  // First pass over everyone, pick the pool, second pass with the pool baseline.
  let model = pass(players);
  let scored = players.map(p => ({ p, ...zFor(p, model) }));
  scored.sort((a, b) => total(b.z) - total(a.z));
  const pool = scored.slice(0, Math.min(poolSize, scored.length)).map(s => s.p);
  model = pass(pool);
  const out = players.map(p => {
    const { z, missing } = zFor(p, model);
    // valuePG: the same z-scores without the games-played weighting. Daily lineups use it, because on a night a
    // player has a game his projected missed games are irrelevant.
    const valuePG = gpWeight ? total(zFor(p, model, () => 1).z) : total(z);
    return { ...p, z, missing, value: total(z), valuePG, fallback: missing.length > 0 };
  });
  out.sort((a, b) => b.value - a.value);
  out.forEach((p, i) => { p.modelRank = i + 1; });
  return out;
}

// ---------- Roster / slots ----------
export function canFillSlot(slot, positions) {
  const elig = SLOT_ELIGIBILITY[slot];
  if (elig === null) return true;
  return positions.some(pos => elig.includes(pos));
}

/**
 * Greedy-with-backtracking assignment of players to slots. Returns { assignments: {slot_i: player}, unfilled: [slots], overflow: [players] }.
 * Tries to place every player; specific slots are filled before flex slots.
 */
export function assignRoster(players, slots = LEAGUE.slots) {
  const order = slots.map((s, i) => ({ s, i }));
  const specificity = s => (SLOT_ELIGIBILITY[s] === null ? 9 : SLOT_ELIGIBILITY[s].length);
  const assignment = new Array(slots.length).fill(null);
  const placed = new Set();
  // Sort players by how few slots they can fill (most constrained first)
  const sorted = [...players].sort((a, b) => {
    const ca = order.filter(o => canFillSlot(o.s, a.positions)).length;
    const cb = order.filter(o => canFillSlot(o.s, b.positions)).length;
    return ca - cb;
  });
  function tryPlace(idx) {
    if (idx >= sorted.length) return true;
    const pl = sorted[idx];
    const candidates = order.filter(o => assignment[o.i] === null && canFillSlot(o.s, pl.positions))
      .sort((x, y) => specificity(x.s) - specificity(y.s));
    for (const c of candidates) {
      assignment[c.i] = pl; placed.add(pl);
      if (tryPlace(idx + 1)) return true;
      assignment[c.i] = null; placed.delete(pl);
    }
    // could not place this player anywhere: skip (overflow) and continue
    return tryPlace(idx + 1);
  }
  tryPlace(0);
  const assignments = slots.map((s, i) => ({ slot: s, player: assignment[i] }));
  const unfilled = assignments.filter(a => !a.player).map(a => a.slot);
  const overflow = players.filter(p => !placed.has(p));
  return { assignments, unfilled, overflow };
}

export function openSlots(roster, slots = LEAGUE.slots) {
  return assignRoster(roster, slots).unfilled;
}

/** Sum of z per category for a roster. */
export function teamProfile(roster) {
  const prof = {};
  for (const c of CATS) prof[c.key] = roster.reduce((s, p) => s + (p.z?.[c.key] ?? 0), 0);
  return prof;
}

// ---------- Recommendation ----------
/**
 * Score available players for THIS roster. Returns sorted candidates with reasons.
 * opts: { punts: ['ftp'], nextPick, currentPick, numTeams, rosterSlots }
 */
export function recommend(available, roster, opts = {}) {
  const punts = new Set(opts.punts || []);
  const slots = opts.rosterSlots || LEAGUE.slots;
  const open = openSlots(roster, slots);
  const prof = teamProfile(roster);
  const nextPick = opts.nextPick ?? null;
  const currentPick = opts.currentPick ?? null;
  const rosterCount = roster.length;
  const draftProgress = rosterCount / slots.length; // 0..1

  // Need weights: the more negative a category total is relative to roster size, the more a contribution there is worth.
  // Scale shrinks early (little info) and grows mid-draft. Punted categories get 0.
  const needWeight = {};
  for (const c of CATS) {
    if (punts.has(c.key)) { needWeight[c.key] = 0; continue; }
    const perPlayer = rosterCount ? prof[c.key] / rosterCount : 0; // avg z per rostered player
    const need = Math.max(-1.5, Math.min(1.5, -perPlayer)); // weak cat => positive need
    needWeight[c.key] = 1 + 0.35 * need * Math.min(1, rosterCount / 4);
  }

  const centresOpen = open.filter(s => s === 'C').length;
  const guardsOpen = open.filter(s => ['PG', 'SG', 'G'].includes(s)).length;
  const fwdOpen = open.filter(s => ['SF', 'PF', 'F'].includes(s)).length;
  const flexOpen = open.filter(s => ['Util', 'BN'].includes(s)).length;

  const cands = available.map(p => {
    const fitZ = CATS.reduce((s, c) => s + needWeight[c.key] * (p.z?.[c.key] ?? 0), 0);
    const baseZ = CATS.reduce((s, c) => s + (punts.has(c.key) ? 0 : (p.z?.[c.key] ?? 0)), 0);
    let score = fitZ;
    const reasons = [];
    const flags = [];

    // Position fit
    const fillsSpecific = open.some(s => SLOT_ELIGIBILITY[s] && canFillSlot(s, p.positions));
    const fillsAny = open.some(s => canFillSlot(s, p.positions));
    if (!fillsAny) { score -= 3; flags.push('No open slot fits this player'); }
    else if (!fillsSpecific && flexOpen <= 1 && open.length > 0) { score -= 0.5; flags.push('Only a flex/bench slot fits'); }
    if (p.positions.includes('C') && centresOpen > 0 && draftProgress >= 0.4) { score += 0.35 * centresOpen; reasons.push(`Fills an open C slot (${centresOpen} open)`); }
    if (!p.positions.includes('C') && centresOpen >= 2 && draftProgress >= 0.6 && open.length <= 5) { score -= 0.5; flags.push('Two C slots still open'); }

    // Availability risk / injuries
    if (p.gp != null && p.gp < 55) { flags.push(`Projected ~${p.gp} games`); }
    if (p.injury) {
      const st = String(p.injury.status || '').toLowerCase();
      const isOut = /out/.test(st) && !/doubt/.test(st);
      flags.push(`${p.injury.status || 'Injury'}${p.injury.type ? ' (' + p.injury.type + ')' : ''}${p.injury.returnDate ? ', est. return ' + p.injury.returnDate : ''}`);
      score -= isOut ? 0.8 : /doubtful/.test(st) ? 0.4 : 0.1;
    }
    if (p.risk) flags.push(p.risk);

    // ADP / value & survive-to-next-pick
    let adpNote = null; let likelyGone = null;
    if (typeof p.adp === 'number' && currentPick) {
      const diff = p.adp - currentPick;
      adpNote = diff >= 8 ? `Value: ADP ~${p.adp} vs pick ${currentPick}` : diff <= -8 ? `Reach: ADP ~${p.adp} vs pick ${currentPick}` : `Fair: ADP ~${p.adp}`;
      if (nextPick) likelyGone = p.adp < nextPick - 3;
      if (likelyGone === true) score += 0.25; // taking players who will not survive is how value is captured
      if (likelyGone === false && nextPick - currentPick > 3) score -= 0.15;
    }

    // Top category contributions for the "why"
    const contribs = CATS.filter(c => !punts.has(c.key)).map(c => ({ c, z: p.z?.[c.key] ?? 0 }))
      .sort((a, b) => b.z - a.z);
    const strengths = contribs.filter(x => x.z >= 0.6).slice(0, 4).map(x => x.c.label);
    const weaknesses = contribs.filter(x => x.z <= -0.8).map(x => x.c.label);
    const helpsNeeds = contribs.filter(x => x.z >= 0.5 && needWeight[x.c.key] > 1.1).map(x => x.c.label);
    if (strengths.length) reasons.unshift(`Elite/strong in ${strengths.join(', ')}`);
    if (helpsNeeds.length) reasons.push(`Shores up your weak cats: ${helpsNeeds.join(', ')}`);
    if (p.note) reasons.push(p.note);

    return { player: p, score, baseZ, fitZ, reasons: reasons.slice(0, 3), flags, strengths, weaknesses, adpNote, likelyGone };
  });
  cands.sort((a, b) => b.score - a.score);

  const best = cands[0] || null;
  let confidence = 'low', confidenceWhy = 'No candidates';
  if (best) {
    const gap = cands[1] ? best.score - cands[1].score : 1;
    const missing = best.player.missing?.length || 0;
    if (gap >= 0.6 && missing === 0 && !best.player.risk) { confidence = 'high'; confidenceWhy = 'Clear gap to next option and no major risk flag'; }
    else if (gap >= 0.25 || (!best.player.risk && missing === 0)) { confidence = 'medium'; confidenceWhy = gap < 0.25 ? 'Close call with the backups' : (best.player.risk ? 'Reasonable gap but carries a risk flag' : 'Moderate gap to the backups'); }
    else { confidence = 'low'; confidenceWhy = 'Close call and/or risk flag — backups are nearly as good'; }
  }
  return { candidates: cands, best, backups: cands.slice(1, 3), confidence, confidenceWhy, open, needWeight, profile: prof };
}

// ---------- Draft state ----------
export function createState(overrides = {}) {
  return {
    numTeams: LEAGUE.teams,
    mySlot: null,
    teamNames: Array.from({ length: LEAGUE.teams }, (_, i) => `Team ${i + 1}`),
    picks: [], // { overall, playerId, slot }
    punts: [],
    gpWeight: true,
    removed: [], // player ids manually removed (e.g. "not in this player pool")
    ...overrides,
  };
}

export function currentOverall(state) { return state.picks.length + 1; }
export function isMyTurn(state) { return state.mySlot != null && teamOnClock(currentOverall(state), state.numTeams) === state.mySlot; }
export function draftedIds(state) { return new Set(state.picks.map(p => p.playerId)); }
export function myRoster(state, players) {
  const byId = new Map(players.map(p => [p.id, p]));
  return state.picks.filter(p => p.slot === state.mySlot).map(p => byId.get(p.playerId)).filter(Boolean);
}
export function rosterForSlot(state, players, slot) {
  const byId = new Map(players.map(p => [p.id, p]));
  return state.picks.filter(p => p.slot === slot).map(p => byId.get(p.playerId)).filter(Boolean);
}
export function availablePlayers(state, players) {
  const gone = draftedIds(state); const removed = new Set(state.removed || []);
  return players.filter(p => !gone.has(p.id) && !removed.has(p.id));
}

/** Immutable draft: returns a new state, or throws for duplicates / completed drafts. */
export function draftPlayer(state, playerId, opts = {}) {
  if (draftedIds(state).has(playerId)) throw new Error('Player already drafted');
  const overall = currentOverall(state);
  const maxPicks = state.numTeams * ROSTER_SIZE;
  if (overall > maxPicks) throw new Error('Draft is complete');
  const slot = opts.slot ?? teamOnClock(overall, state.numTeams);
  return { ...state, picks: [...state.picks, { overall, playerId, slot }] };
}
export function undoLastPick(state) {
  if (!state.picks.length) return state;
  return { ...state, picks: state.picks.slice(0, -1) };
}

// ---------- Live stats blending ----------
/** Per-stat blend weights, chosen on held-out players by scripts/backtest.mjs --per-stat (Dec 2026 logs).
 *  live: how many games the preseason estimate is worth against this season's average (smaller = trust this
 *  season sooner). form: k in the last-10 weight 10/(10+k) (smaller = follow recent form harder).
 *  Volume stats (points, shots, rebounds, assists) settle fast and follow role changes; steals and blocks are
 *  noisy week to week, so they lean on the preseason estimate much longer. Holdout error vs one global
 *  setting: -1% over the next 3 games, -2.4% over the next 10 (steals -4%, blocks -7%, shot volume -7%). */
export const BLEND = {
  live: { pts: 8, fgm: 8, fga: 8, reb: 8, ast: 8, tpm: 10, ftm: 40, fta: 40, tov: 20, stl: 60, blk: 60 },
  form: { pts: 20, fgm: 20, fga: 8, reb: 30, ast: 30, tpm: 40, ftm: 15, fta: 15, tov: 20, stl: 40, blk: 40 },
};
/**
 * Attach live 2026-27 per-game stats to pool players (matched by normalised name) and produce a
 * blended projection: blended = (preseason * K + live * gp) / (K + gp). K = how many games the
 * preseason estimate is "worth"; with K=25 a player with 25 games played is weighted 50/50.
 * Percentages are blended on made/attempted volume so a 3-of-4 night cannot swing FG% much.
 * Returns NEW player objects; originals are untouched. Players without a live match keep their
 * preseason line and have live = null. Nothing is invented for missing live fields.
 */
export function applyLiveStats(players, liveMap, opts = {}) {
  const Kmap = opts.kByStat || (typeof opts.k === 'number' ? null : BLEND.live);
  const Kof = key => (Kmap ? Kmap[key] : opts.k ?? 25);
  const use = opts.use ?? true;
  const idx = new Map();
  for (const [name, row] of Object.entries(liveMap || {})) idx.set(normaliseName(name), row);
  const injIdx = new Map();
  for (const [name, row] of Object.entries(opts.injuries || {})) injIdx.set(normaliseName(name), row);
  let matched = 0;
  const out = players.map(p => {
    const live = idx.get(normaliseName(p.name)) || null;
    const injury = injIdx.get(normaliseName(p.name)) || null;
    if (!live || !(live.gp > 0)) return { ...p, live: null, injury, preseason: p.preseason || null };
    matched++;
    const gp = live.gp;
    const wt = key => { const K = Kof(key); return { w: K / (K + gp), v: gp / (K + gp) }; };
    const pre = p.preseason || { pts: p.pts, reb: p.reb, ast: p.ast, stl: p.stl, blk: p.blk, tpm: p.tpm, fgp: p.fgp, fga: p.fga, ftp: p.ftp, fta: p.fta, tov: p.tov, gp: p.gp };
    if (!use) return { ...p, ...pre, team: live.team ? normTeam(live.team) : p.team, live, injury, preseason: pre };
    const b = {};
    for (const k of ['pts', 'reb', 'ast', 'stl', 'blk', 'tpm', 'tov']) { const { w, v } = wt(k); b[k] = typeof live[k] === 'number' ? +(pre[k] * w + live[k] * v).toFixed(2) : pre[k]; }
    // percentages: blend makes and attempts separately, then divide, so a 3-of-4 night cannot swing FG% much
    const blend = (key, preVal, liveVal) => { const { w, v } = wt(key); return preVal * w + (typeof liveVal === 'number' ? liveVal : preVal) * v; };
    const fga = blend('fga', pre.fga, live.fga), fta = blend('fta', pre.fta, live.fta);
    const fgm = blend('fgm', pre.fgp * pre.fga, live.fgm), ftm = blend('ftm', pre.ftp * pre.fta, live.ftm);
    b.fga = +fga.toFixed(2); b.fta = +fta.toFixed(2);
    b.fgp = fga > 0 ? +(fgm / fga).toFixed(3) : pre.fgp;
    b.ftp = fta > 0 ? +(ftm / fta).toFixed(3) : pre.ftp;
    // ESPN's current team wins over the preseason one, so traded players get the right schedule.
    const team = live.team ? normTeam(live.team) : p.team;
    return { ...p, ...b, team, live, injury, preseason: pre };
  });
  return { players: out, matched, unmatched: players.length - matched };
}

// ---------- Season calendar, schedule and weekly projection ----------
/** ESPN team codes -> the codes used in data.js / Yahoo. */
export const ESPN_TEAM_MAP = { GS: 'GSW', SA: 'SAS', NY: 'NYK', NO: 'NOP', UTAH: 'UTA', WSH: 'WAS' };
export function normTeam(t) { return ESPN_TEAM_MAP[t] || t; }

/** Game dates are stored as US-Eastern calendar dates (YYYY-MM-DD), which is how Yahoo scores a "day". */
export function etDateOf(isoUtc) {
  const d = new Date(isoUtc);
  const y = d.getUTCFullYear();
  // US DST: second Sunday of March 2am -> first Sunday of November 2am (approximate with UTC dates)
  const nthSunday = (year, month, n) => { const first = new Date(Date.UTC(year, month, 1)); const day = first.getUTCDay(); return 1 + ((7 - day) % 7) + 7 * (n - 1); };
  const dstStart = Date.UTC(y, 2, nthSunday(y, 2, 2), 7); // 2am EST = 07:00 UTC
  const dstEnd = Date.UTC(y, 10, nthSunday(y, 10, 1), 6); // 2am EDT = 06:00 UTC
  const offsetH = d.getTime() >= dstStart && d.getTime() < dstEnd ? 4 : 5;
  const local = new Date(d.getTime() - offsetH * 3600000);
  return local.toISOString().slice(0, 10);
}

/** Yahoo fantasy weeks for 2026-27. Week 1 is the short opening week; week 2 onward run Monday to Sunday,
 *  except the long weeks listed in longWeeks (two Monday-to-Sunday spans). Week 7 (30 Nov - 13 Dec, around the
 *  NBA Cup knockouts) is confirmed long from the league's matchup screen on 8 Dec. Yahoo often also merges the
 *  All-Star break; that is not confirmed yet, so numbering after mid-February is approximate. */
export const SEASON = { week1Start: '2026-10-20', week2Start: '2026-10-26', longWeeks: [7], playoffWeeks: [20, 21, 22], scoringStartsWeek: 2 };
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekLen = w => (SEASON.longWeeks.includes(w) ? 14 : 7);
export function weekRange(week) {
  if (week <= 1) return { week: 1, start: SEASON.week1Start, end: addDays(SEASON.week2Start, -1) };
  let start = SEASON.week2Start;
  for (let w = 2; w < week; w++) start = addDays(start, weekLen(w));
  return { week, start, end: addDays(start, weekLen(week) - 1) };
}
export function weekOf(dateStr) {
  if (dateStr < SEASON.week2Start) return weekRange(1);
  for (let w = 2; w < 60; w++) { const r = weekRange(w); if (dateStr <= r.end) return r; }
  return weekRange(60);
}

/** schedule = { teams: { CODE: [[dateET, oppCode, home(1|0)], ...] } } */
export function gamesFor(schedule, team, start, end) {
  const list = schedule?.teams?.[normTeam(team)] || [];
  return list.filter(g => g[0] >= start && g[0] <= end).map(g => ({ date: g[0], opp: g[1], home: !!g[2] }));
}
export function playoffGames(schedule, team) {
  return SEASON.playoffWeeks.reduce((s, w) => { const r = weekRange(w); return s + gamesFor(schedule, team, r.start, r.end).length; }, 0);
}

/** Order for filling a day's lineup: per-game value when known. */
const lineupRank = p => (typeof p.valuePG === 'number' ? p.valuePG : typeof p.value === 'number' ? p.value : 0);
export function injuryOut(p, end) {
  const st = String(p.injury?.status || '').toLowerCase();
  if (!st) return false;
  if (/out/.test(st) && !/day/.test(st)) { const rd = p.injury?.returnDate; return !rd || rd > end; }
  return false; // Doubtful / Day-To-Day: may still play; the simulation gives them a chance per game
}

/** Project a roster's category totals over a date range from per-game rates and the schedule.
 *  Players with status Out (and no return inside the range) count zero games. Returns per-player games,
 *  totals (counting stats, makes/attempts and the derived percentages) and a per-category variance. */
export function projectWeek(players, schedule, { start, end, fromDate = null, slots = LEAGUE.slots.slice(0, 10) } = {}) {
  // Yahoo only counts players in the ten starting slots each day. For each date, start the most valuable
  // healthy players who have a game, subject to slot eligibility (PG, SG, G, SF, PF, F, C, C, Util, Util).
  const totals = { pts: 0, reb: 0, ast: 0, stl: 0, blk: 0, tpm: 0, tov: 0, fgm: 0, fga: 0, ftm: 0, fta: 0 };
  const variance = { pts: 0, reb: 0, ast: 0, stl: 0, blk: 0, tpm: 0, tov: 0 };
  const info = new Map(players.map(p => [p, { player: p, games: 0, dates: [], benched: 0, out: injuryOut(p, end), gtd: /day|questionable|game time/i.test(p.injury?.status || '') }]));
  const days = [];
  for (let d = fromDate && fromDate > start ? fromDate : start; d <= end; d = addDays(d, 1)) days.push(d);
  for (const d of days) {
    const playing = players.filter(p => !injuryOut(p, d) && (!p.activeFrom || d >= p.activeFrom) && (!p.activeUntil || d <= p.activeUntil) && gamesFor(schedule, p.team, d, d).length).sort((a, b) => lineupRank(b) - lineupRank(a));
    const starters = [];
    for (const p of playing) {
      const trial = [...starters, p].map(x => (x.positions?.length ? x : { positions: ['PG', 'SG', 'SF', 'PF', 'C'] }));
      if (trial.length <= slots.length && assignRoster(trial, slots).overflow.length === 0) starters.push(p); else info.get(p).benched++;
    }
    for (const p of starters) {
      const x = info.get(p); x.games++; x.dates.push(d);
      for (const k of ['pts', 'reb', 'ast', 'stl', 'blk', 'tpm', 'tov']) { const r = p[k] || 0; totals[k] += r; variance[k] += Math.pow(0.45 * r + 0.3, 2); }
      totals.fgm += (p.fgp || 0) * (p.fga || 0); totals.fga += p.fga || 0;
      totals.ftm += (p.ftp || 0) * (p.fta || 0); totals.fta += p.fta || 0;
    }
  }
  totals.fgp = totals.fga ? totals.fgm / totals.fga : 0; totals.ftp = totals.fta ? totals.ftm / totals.fta : 0;
  variance.fgp = totals.fga ? (totals.fgp * (1 - totals.fgp)) / totals.fga : 0;
  variance.ftp = totals.fta ? (totals.ftp * (1 - totals.ftp)) / totals.fta : 0;
  const perPlayer = [...info.values()];
  return { perPlayer, totals, variance, games: perPlayer.reduce((s, x) => s + x.games, 0) };
}

/** Add actual week-to-date totals (from Yahoo's matchup screen) to a rest-of-week projection.
 *  actual: { fgm, fga, ftm, fta, tpm, pts, reb, ast, stl, blk, tov } */
export function addActuals(proj, actual) {
  const t = { ...proj.totals };
  for (const k of ['pts', 'reb', 'ast', 'stl', 'blk', 'tpm', 'tov', 'fgm', 'fga', 'ftm', 'fta']) t[k] = (t[k] || 0) + (actual?.[k] || 0);
  t.fgp = t.fga ? t.fgm / t.fga : 0; t.ftp = t.fta ? t.ftm / t.fta : 0;
  const v = { ...proj.variance };
  v.fgp = t.fga ? (t.fgp * (1 - t.fgp)) * (proj.totals.fga || 0) / (t.fga * t.fga) : 0;
  v.ftp = t.fta ? (t.ftp * (1 - t.ftp)) * (proj.totals.fta || 0) / (t.fta * t.fta) : 0;
  return { ...proj, totals: t, variance: v };
}

function normCdf(x) { const t = 1 / (1 + 0.2316419 * Math.abs(x)); const d = 0.3989423 * Math.exp(-x * x / 2); let p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x >= 0 ? 1 - p : p; }

/** Compare two weekly projections category by category. label: locked (>=80%), lean (65-80), swing (35-65), behind (20-35), lost (<20). */
export function compareWeek(mine, theirs) {
  return CATS.map(c => {
    const a = mine.totals[c.key], b = theirs.totals[c.key];
    const sd = Math.sqrt((mine.variance[c.key] || 0) + (theirs.variance[c.key] || 0)) || 1e-6;
    let z = (a - b) / sd; if (!c.higherIsBetter) z = -z;
    const p = normCdf(z);
    const label = p >= 0.8 ? 'locked' : p >= 0.65 ? 'lean' : p > 0.35 ? 'swing' : p > 0.2 ? 'behind' : 'lost';
    return { key: c.key, label: c.label, mine: a, theirs: b, pWin: p, state: label };
  });
}

/** Which categories to chase this week: swing and behind categories carry full weight, lean half, locked and lost none. */
export function needWeights(cmp) {
  const w = {}; for (const r of cmp) w[r.key] = r.state === 'swing' || r.state === 'behind' ? 1 : r.state === 'lean' ? 0.5 : 0; return w;
}

/** Rank free agents for streaming: category value in the needed categories times the games they would add.
 *  With `roster`, a game only counts if the free agent would actually start (an open slot that day), which is
 *  what matters when the roster already fills the lineup on busy nights. Days he is ruled out never count. */
export function streamCandidates(freeAgents, schedule, { start, end, fromDate = null }, weights, roster = null) {
  const baseGames = roster ? projectWeek(roster, schedule, { start, end, fromDate }).games : 0;
  return freeAgents.map(p => {
    const all = gamesFor(schedule, p.team, start, end); const left = (fromDate ? all.filter(g => g.date >= fromDate) : all).filter(g => !injuryOut(p, g.date));
    const games = roster ? projectWeek([...roster, p], schedule, { start, end, fromDate }).games - baseGames : left.length;
    const fit = CATS.reduce((s, c) => s + (weights[c.key] || 0) * (p.z?.[c.key] || 0), 0);
    return { player: p, games, dates: left.map(g => g.date), fit, score: games * (fit + 0.5) };
  }).sort((a, b) => b.score - a.score);
}

/** Players with a game on a given ET date, with injury flags. */
export function playingOn(players, schedule, dateET) {
  return players.map(p => ({ player: p, plays: gamesFor(schedule, p.team, dateET, dateET).length > 0, out: injuryOut(p, dateET), gtd: /day|questionable|game time/i.test(p.injury?.status || '') }));
}

// ---------- Recent form from game logs ----------
/** gamelog rows: [dateET, min, pts, reb, ast, stl, blk, tpm, fgm, fga, ftm, fta, tov] newest first. */
export function recentAverages(rows, n = 10) {
  const g = (rows || []).filter(r => r && r[1] > 0).slice(0, n);
  if (!g.length) return null;
  const sum = i => g.reduce((s, r) => s + (r[i] || 0), 0);
  const L = g.length;
  const fga = sum(9) / L, fta = sum(11) / L;
  return { gp: L, min: sum(1) / L, pts: sum(2) / L, reb: sum(3) / L, ast: sum(4) / L, stl: sum(5) / L, blk: sum(6) / L, tpm: sum(7) / L, fga, fta, fgp: fga ? sum(8) / sum(9) : null, ftp: fta ? sum(10) / sum(11) : null, tov: sum(12) / L };
}
/** Blend the last-n form into each player's current line with weight n/(n+k). Idempotent (uses .preseason/.live baseline when present). */
export function applyRecentForm(players, gamelogs, { n = 10, k = null, kByStat = null, use = true } = {}) {
  const kmap = kByStat || (typeof k === 'number' ? null : BLEND.form);
  const wOf = (key, gp) => { const kk = kmap ? kmap[key] : k; return gp / (gp + kk); };
  const idx = new Map(); for (const [name, rows] of Object.entries(gamelogs || {})) idx.set(normaliseName(name), rows);
  let matched = 0;
  const out = players.map(p => {
    const rows = idx.get(normaliseName(p.name)); const form = rows ? recentAverages(rows, n) : null;
    if (!form) return { ...p, form: null };
    matched++;
    if (!use) return { ...p, form };
    const base = p.formBase || { pts: p.pts, reb: p.reb, ast: p.ast, stl: p.stl, blk: p.blk, tpm: p.tpm, fgp: p.fgp, fga: p.fga, ftp: p.ftp, fta: p.fta, tov: p.tov };
    const b = {};
    for (const key of ['pts', 'reb', 'ast', 'stl', 'blk', 'tpm', 'tov', 'fga', 'fta']) { const w = wOf(key, form.gp); b[key] = +(base[key] * (1 - w) + form[key] * w).toFixed(2); }
    const made = (key, pct, att) => { const w = wOf(key, form.gp); return base[pct] * base[att] * (1 - w) + (form[pct] ?? base[pct]) * form[att] * w; };
    b.fgp = form.fgp == null || !b.fga ? base.fgp : +(made('fgm', 'fgp', 'fga') / b.fga).toFixed(3);
    b.ftp = form.ftp == null || !b.fta ? base.ftp : +(made('ftm', 'ftp', 'fta') / b.fta).toFixed(3);
    return { ...p, ...b, form, formBase: base };
  });
  return { players: out, matched };
}

// ---------- Availability: rest days and short knocks ----------
/** League-wide rates measured from this season's logs (scripts/availability.mjs): players miss about 8.9% of
 *  their team's games in short absences (runs of 1-3 games), 7.9% on ordinary nights and 14.4% on the second
 *  night of a back-to-back. Longer absences are left to the injury report and the random-injury draw. */
export const AVAIL = { base: 0.089, normMult: 0.89, b2bMult: 1.62, shrink: 25, maxRun: 3 };
const dayNum = s => Math.round(Date.parse(s + 'T00:00:00Z') / 86400000);

/** A player's own short-absence rate from his game logs, counted over his team's schedule between his oldest
 *  logged game and `asOf` (exclusive) and shrunk toward the league rate with `shrink` pseudo-games (shrinking
 *  beat both the flat league rate and the raw personal rate at predicting the rest of the season).
 *  Misses inside runs longer than `maxRun`, or a run still going at `asOf`, are excluded: those are injuries.
 *  Games logged on dates that are not on his current team's schedule (a trade) cut the window to after them.
 *  Returns { rate, games, misses } or null when there is not enough to go on. */
export function shortMissRate(rows, schedule, team, asOf, o = AVAIL) {
  const dated = (rows || []).filter(r => r && r[0] && r[0] < asOf);
  const playedList = dated.filter(r => r[1] > 0).map(r => r[0]);
  const teamDates = (schedule?.teams?.[normTeam(team)] || []).map(g => g[0]);
  if (playedList.length < 3 || !teamDates.length) return null;
  const onSched = new Set(teamDates);
  let first = playedList.reduce((m, d) => (d < m ? d : m), playedList[0]);
  const foreign = playedList.filter(d => !onSched.has(d)).sort();
  if (foreign.length) { const after = playedList.filter(d => d > foreign.at(-1)).sort(); if (after.length < 3) return null; first = after[0]; }
  const played = new Set(playedList);
  const games = teamDates.filter(d => d >= first && d < asOf).sort();
  let n = 0, misses = 0;
  for (let i = 0; i < games.length;) {
    if (played.has(games[i])) { n++; i++; continue; }
    let j = i; while (j < games.length && !played.has(games[j])) j++;
    const len = j - i;
    if (len <= o.maxRun && j < games.length) { n += len; misses += len; }
    i = j;
  }
  return { rate: (misses + o.shrink * o.base) / (n + o.shrink), games: n, misses };
}

// ---------- Monte Carlo matchup simulation ----------
/** Small seeded RNG so a simulation gives the same answer every time for the same inputs. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** Stable 32-bit hash of a player id, and a mixer for (seed, run, player, day) streams. */
export function hashKey(s) { let h = 2166136261; s = String(s); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function mix(a, b) { let h = Math.imul((a ^ (b >>> 15)) >>> 0, 0x85EBCA6B) ^ Math.imul(b, 0x27D4EB2F); h = Math.imul(h ^ (h >>> 13), 0xC2B2AE35); return (h ^ (h >>> 16)) >>> 0; }
const SIM_KEYS = ['pts', 'reb', 'ast', 'stl', 'blk', 'tpm', 'tov', 'fgm', 'fga', 'ftm', 'fta'];
const NK = SIM_KEYS.length;
const SIM_ROW = { pts: 2, reb: 3, ast: 4, stl: 5, blk: 6, tpm: 7, fgm: 8, fga: 9, ftm: 10, fta: 11, tov: 12 };
const MAX_SIM_PLAYERS = 30; // starter cache uses a 32-bit availability mask
/** Defaults fitted by scripts/calibrate.mjs against weeks already played this season. restScale multiplies each
 *  player's own short-absence rate (back-to-back aware); pass a number as pRest to use one flat rate instead. */
export const SIM_DEFAULTS = { sims: 3000, seed: 7, pInj: 0.12, rateSd: 0.28, pGtdSoon: 0.5, pGtdLater: 0.8, pReturn: 0.6, pDoubtful: 0.25, restScale: 0.75, pRest: null };

function simPrep(players, schedule, days, gamelogs, slots, today, o) {
  const idx = new Map(); for (const [name, rows] of Object.entries(gamelogs || {})) idx.set(normaliseName(name), rows);
  const sorted = [...players].sort((a, b) => lineupRank(b) - lineupRank(a)).slice(0, MAX_SIM_PLAYERS);
  const list = sorted.map(p => {
    const proj = { pts: p.pts || 0, reb: p.reb || 0, ast: p.ast || 0, stl: p.stl || 0, blk: p.blk || 0, tpm: p.tpm || 0, tov: p.tov || 0, fga: p.fga || 0, fta: p.fta || 0, fgm: (p.fgp || 0) * (p.fga || 0), ftm: (p.ftp || 0) * (p.fta || 0) };
    const rowsAll = idx.get(normaliseName(p.name)) || [];
    const pool = rowsAll.filter(r => r && r[1] > 0);
    let scale = null;
    if (pool.length >= 4) {
      scale = {};
      for (const k of SIM_KEYS) { const m = pool.reduce((s, r) => s + (r[SIM_ROW[k]] || 0), 0) / pool.length; scale[k] = m > 0 ? Math.min(3, Math.max(0.33, proj[k] / m)) : null; }
    }
    const st = String(p.injury?.status || '').toLowerCase();
    const gtd = /day|questionable|game time|probable/.test(st);
    const doubt = /doubt/.test(st);
    const outish = /out/.test(st) && !/day/.test(st);
    const rd = p.injury?.returnDate || null;
    const asOf = o.asOf || today;
    const own = typeof o.pRest === 'number' ? null : shortMissRate(rowsAll, schedule, p.team, today);
    const rate = own ? own.rate : AVAIL.base;
    const teamSet = new Set((schedule?.teams?.[normTeam(p.team)] || []).map(g => g[0]));
    // per-day status probability of being active (before random rest and new injuries)
    const dayIdx = [], statusP = [], missP = [], dayKey = [];
    days.forEach((d, i) => {
      if (!teamSet.has(d)) return;
      if (p.activeFrom && d < p.activeFrom) return;
      if (p.activeUntil && d > p.activeUntil) return;
      let sp = 1;
      // Injury news goes stale: a tag read on `asOf` says a lot about the next game or two and little about a
      // game more than a week later (or more than a week after the estimated return).
      const since = dayNum(d) - dayNum(asOf);
      if (outish) { const back = rd ? dayNum(d) - dayNum(rd) : -1; sp = !rd || back < 0 ? 0 : back <= 2 ? null : back <= 7 ? -2 : 0.92; } // null => pReturn
      else if (doubt) sp = since <= 1 ? -3 : since <= 7 ? -1 : 0.9; // doubtful: unlikely soon, a coin flip later
      else if (gtd) sp = since <= 1 ? -1 : since <= 7 ? -2 : 0.95; // -1 soon, -2 later
      const b2b = teamSet.has(addDays(d, -1));
      const pm = typeof o.pRest === 'number' ? o.pRest : Math.min(0.6, rate * (b2b ? AVAIL.b2bMult : AVAIL.normMult) * o.restScale);
      dayIdx.push(i); statusP.push(sp); missP.push(pm); dayKey.push(dayNum(d));
    });
    return { p, proj, pool, scale, dayIdx, statusP, missP, dayKey, key: hashKey(p.id ?? p.name), on: new Uint8Array(days.length), buf: new Float64Array(days.length * NK), availRate: rate, availGames: own?.games || 0 };
  });
  const byDay = days.map((_, i) => list.map((x, j) => (x.dayIdx.includes(i) ? j : -1)).filter(j => j >= 0));
  return { list, byDay, slots, cache: days.map(() => new Map()) };
}
function simStarters(team, day, mask) {
  const c = team.cache[day]; let s = c.get(mask);
  if (s) return s;
  s = []; const chosen = [];
  for (const j of team.byDay[day]) {
    if (!(mask & (1 << j))) continue;
    const p = team.list[j].p;
    if (!p.positions?.length) { if (s.length < team.slots.length) { s.push(j); chosen.push({ positions: ['Util'] }); } continue; }
    chosen.push(p);
    if (chosen.length <= team.slots.length && assignRoster(chosen, team.slots).overflow.length === 0) s.push(j); else chosen.pop();
  }
  c.set(mask, s); return s;
}
function simPoisson(rnd, lam) {
  if (lam <= 0) return 0;
  if (lam > 30) return Math.max(0, Math.round(lam + Math.sqrt(lam) * simNormal(rnd)));
  const L = Math.exp(-lam); let k = 0, p = 1; do { k++; p *= rnd(); } while (p > L); return k - 1;
}
function simNormal(rnd) { let u = 0; while (u === 0) u = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd()); }
/** One simulated week for one team. Every random draw comes from a stream keyed by (seed, run, player) or
 *  (seed, run, player, calendar day), so changing one player on a roster leaves everyone else's simulated games
 *  identical ("common random numbers"). That makes before/after comparisons of a move far less noisy. */
function simTeamWeek(team, nDays, s, o, acc, bench) {
  for (const k of SIM_KEYS) acc[k] = 0;
  const L = team.list; const base = mix(o.seed >>> 0, s + 1);
  for (let j = 0; j < L.length; j++) {
    const x = L[j]; x.on.fill(0);
    const g = x.dayIdx.length; if (!g) continue;
    const pk = mix(base, x.key); const r = mulberry32(pk);
    const m = Math.exp(o.rateSd * simNormal(r) - 0.5 * o.rateSd * o.rateSd);
    // New injuries: o.pInj is the chance over a typical 3.5-game week, applied as a per-game hazard so a player
    // with one game left is not given a whole week's injury risk.
    const h = 1 - Math.pow(1 - o.pInj, 1 / 3.5); let injAt = Infinity;
    for (let q = 0; q < g; q++) if (r() < h) { injAt = x.dayKey[q]; break; }
    for (let q = 0; q < g; q++) {
      const d = x.dayIdx[q]; const rd = mulberry32(mix(pk, x.dayKey[q]));
      let sp = x.statusP[q]; sp = sp === null ? o.pReturn : sp === -1 ? o.pGtdSoon : sp === -2 ? o.pGtdLater : sp === -3 ? o.pDoubtful : sp;
      if (x.dayKey[q] >= injAt || sp <= 0 || rd() >= sp * (1 - x.missP[q])) continue;
      x.on[d] = 1; const off = d * NK; const b = x.buf;
      if (x.scale) {
        const row = x.pool[Math.floor(rd() * x.pool.length)];
        for (let k = 0; k < NK; k++) { const key = SIM_KEYS[k]; b[off + k] = x.scale[key] == null ? simPoisson(rd, x.proj[key] * m) : (row[SIM_ROW[key]] || 0) * x.scale[key] * m; }
        if (b[off + 7] > b[off + 8]) b[off + 7] = b[off + 8];
        if (b[off + 9] > b[off + 10]) b[off + 9] = b[off + 10];
      } else {
        const f = Math.max(0.1, 1 + 0.4 * simNormal(rd)) * m;
        const v = {};
        for (const key of ['reb', 'ast', 'stl', 'blk', 'tpm', 'tov']) v[key] = simPoisson(rd, x.proj[key] * f);
        const fga = simPoisson(rd, x.proj.fga * f), fta = simPoisson(rd, x.proj.fta * f);
        const fgp = x.proj.fga ? x.proj.fgm / x.proj.fga : 0, ftp = x.proj.fta ? x.proj.ftm / x.proj.fta : 0;
        let fgm = 0; for (let i = 0; i < fga; i++) if (rd() < fgp) fgm++;
        let ftm = 0; for (let i = 0; i < fta; i++) if (rd() < ftp) ftm++;
        v.fga = fga; v.fgm = fgm; v.fta = fta; v.ftm = ftm;
        v.pts = x.proj.fga > 0 ? x.proj.pts * (0.6 * (fgm / (x.proj.fgm || 1)) + 0.4 * f) : x.proj.pts * f;
        for (let k = 0; k < NK; k++) b[off + k] = v[SIM_KEYS[k]];
      }
    }
  }
  let games = 0;
  for (let d = 0; d < nDays; d++) {
    let mask = 0;
    for (const j of team.byDay[d]) if (L[j].on[d]) mask |= 1 << j;
    if (bench && bench[d]) for (const j of bench[d]) mask &= ~(1 << j);
    for (const j of simStarters(team, d, mask)) { games++; const b = L[j].buf, off = d * NK; for (let k = 0; k < NK; k++) acc[SIM_KEYS[k]] += b[off + k]; }
  }
  return games;
}

/**
 * Simulate a head-to-head week many times. For every scheduled game each starter draws one of his own real
 * recent box-score lines (so points, shots and percentages move together the way they really do), rescaled
 * to his projected rate. Injuries, rest days (from each player's own record, heavier on back-to-backs) and
 * "how good is the projection" uncertainty are drawn per run.
 * mine / theirs: valued player arrays (rates, positions, team, injury; optional activeFrom / activeUntil ET
 * dates for players being added or dropped mid-week). actualMine / actualTheirs: optional week-to-date totals
 * { fgm, fga, ftm, fta, tpm, pts, reb, ast, stl, blk, tov }. benchMine: optional { 'YYYY-MM-DD': [ids] } of my
 * players to keep out of the lineup that day. Returns per-category win / tie chances, expected categories
 * (what the standings count) and P(win the week).
 */
export function simulateMatchup(mine, theirs, schedule, opts = {}) {
  const o = { ...SIM_DEFAULTS, ...opts };
  const { start, end, fromDate = null, gamelogs = {}, actualMine = null, actualTheirs = null, slots = LEAGUE.slots.slice(0, 10) } = o;
  const days = []; const first = fromDate && fromDate > start ? fromDate : start;
  for (let d = first; d <= end; d = addDays(d, 1)) days.push(d);
  const A = simPrep(mine, schedule, days, gamelogs, slots, first, o), B = simPrep(theirs, schedule, days, gamelogs, slots, first, o);
  let bench = null;
  if (o.benchMine) {
    bench = days.map(d => (o.benchMine[d] || []).map(id => A.list.findIndex(x => (x.p.id ?? x.p.name) === id)).filter(j => j >= 0));
  }
  const a = {}, b = {}; const win = {}, tie = {}, sumA = {}, sumB = {};
  for (const c of CATS) { win[c.key] = 0; tie[c.key] = 0; sumA[c.key] = 0; sumB[c.key] = 0; }
  const dist = new Array(10).fill(0); let mWin = 0, mTie = 0, gA = 0, gB = 0, exp = 0;
  const total = (acc, act) => {
    const t = {}; for (const k of SIM_KEYS) t[k] = acc[k] + (act?.[k] || 0);
    for (const k of ['pts', 'reb', 'ast', 'stl', 'blk', 'tpm', 'tov']) t[k] = Math.round(t[k]);
    t.fgp = t.fga > 0 ? Math.round(1000 * t.fgm / t.fga) / 1000 : 0; t.ftp = t.fta > 0 ? Math.round(1000 * t.ftm / t.fta) / 1000 : 0;
    return t;
  };
  const oB = { ...o, seed: (o.seed ^ 0x5BD1E995) >>> 0 };
  for (let s = 0; s < o.sims; s++) {
    gA += simTeamWeek(A, days.length, s, o, a, bench); gB += simTeamWeek(B, days.length, s, oB, b, null);
    const ta = total(a, actualMine), tb = total(b, actualTheirs);
    let w = 0, l = 0;
    for (const c of CATS) {
      const x = ta[c.key], y = tb[c.key]; sumA[c.key] += x; sumB[c.key] += y;
      if (x === y) tie[c.key]++; else if ((x > y) === c.higherIsBetter) { win[c.key]++; w++; } else l++;
    }
    dist[w]++; exp += w + (9 - w - l) / 2;
    if (w > l) mWin++; else if (w === l) mTie++;
  }
  const N = o.sims || 1;
  const cats = CATS.map(c => {
    const pWin = win[c.key] / N, pTie = tie[c.key] / N; const p = pWin + pTie / 2;
    const state = p >= 0.8 ? 'locked' : p >= 0.65 ? 'lean' : p > 0.35 ? 'swing' : p > 0.2 ? 'behind' : 'lost';
    return { key: c.key, label: c.label, mine: sumA[c.key] / N, theirs: sumB[c.key] / N, pWin: p, pTie, state };
  });
  return { cats, expCats: exp / N, pWin: mWin / N, pTie: mTie / N, pLose: 1 - (mWin + mTie) / N, dist: dist.map(x => x / N), gamesMine: gA / N, gamesTheirs: gB / N, sims: N, days: days.length };
}

// ---------- In-season decisions: pool, week-to-date, moves, lineups, trades ----------
const ESPN_POS = { PG: ['PG'], SG: ['SG'], G: ['PG', 'SG'], SF: ['SF'], PF: ['PF'], F: ['SF', 'PF'], C: ['C'], 'G-F': ['SG', 'SF'], 'F-G': ['SG', 'SF'], 'F-C': ['PF', 'C'], 'C-F': ['PF', 'C'] };
/** Add every ESPN player with a real role (gp >= minGp, minutes >= minMin) who is missing from the draft pool,
 *  so waiver-wire names resolve. Their line is this season's average; positions come from ESPN's coarse
 *  G / F / C tag, so Yahoo eligibility may differ (positionsApprox: true). */
export function extendPool(players, liveMap, { minGp = 3, minMin = 10 } = {}) {
  const have = new Set(players.map(p => normaliseName(p.name)));
  const extra = [];
  for (const [name, r] of Object.entries(liveMap || {})) {
    if (!(r && r.gp >= minGp && r.min >= minMin) || have.has(normaliseName(name))) continue;
    have.add(normaliseName(name));
    extra.push({ id: 'x-' + normaliseName(name).replace(/ /g, '-'), name, team: normTeam(r.team), positions: ESPN_POS[r.pos] || ['SF', 'PF'], positionsApprox: true,
      pts: r.pts, reb: r.reb, ast: r.ast, stl: r.stl, blk: r.blk, tpm: r.tpm, tov: r.tov, fga: r.fga, fta: r.fta,
      fgp: r.fga ? r.fgm / r.fga : 0.45, ftp: r.fta ? r.ftm / r.fta : 0.75, gp: 70, adp: null, risk: null, note: 'Added from ESPN season stats (not in the draft pool)' });
  }
  return [...players, ...extra];
}

const anyPos = p => (p.positions?.length ? p : { ...p, positions: ['PG', 'SG', 'SF', 'PF', 'C'] });
const activeOn = (p, d) => (!p.activeFrom || d >= p.activeFrom) && (!p.activeUntil || d <= p.activeUntil);

/** Week-to-date totals from box scores. On each day the players who played fill the ten starting slots in order
 *  of value, which is what Yahoo's "Start Active Players" does. Players added or dropped this week carry
 *  activeFrom / activeUntil so games played for another team are not counted. benched: { date: [ids] } for
 *  players the manager sat by choice. Assumes lineups were set every day. */
export function actualsFromLogs(players, gamelogs, start, endInclusive, { slots = LEAGUE.slots.slice(0, 10), benched = {} } = {}) {
  const idx = new Map(); for (const [name, rows] of Object.entries(gamelogs || {})) idx.set(normaliseName(name), rows);
  const t = Object.fromEntries(SIM_KEYS.map(k => [k, 0])); let games = 0; const perPlayer = {};
  const sorted = [...players].sort((a, b) => lineupRank(b) - lineupRank(a));
  for (let d = start; d <= endInclusive; d = addDays(d, 1)) {
    const chosen = [];
    for (const p of sorted) {
      if (!activeOn(p, d) || (benched[d] || []).includes(p.id)) continue;
      const row = (idx.get(normaliseName(p.name)) || []).find(r => r && r[0] === d && r[1] > 0);
      if (!row) continue;
      const trial = [...chosen.map(c => anyPos(c.p)), anyPos(p)];
      if (trial.length <= slots.length && assignRoster(trial, slots).overflow.length === 0) chosen.push({ p, row });
    }
    for (const { p, row } of chosen) { games++; perPlayer[p.id] = (perPlayer[p.id] || 0) + 1; for (const k of SIM_KEYS) t[k] += row[SIM_ROW[k]] || 0; }
  }
  t.fgp = t.fga ? t.fgm / t.fga : 0; t.ftp = t.fta ? t.ftm / t.fta : 0;
  return { totals: t, games, perPlayer };
}

/** Yahoo's week-to-date matchup line typed by hand: 18 numbers, my nine then theirs, in Yahoo's column order
 *  (FG%, FT%, 3PTM, PTS, REB, AST, ST, BLK, TO). Yahoo shows percentages only, so makes are rebuilt from the
 *  attempts in `est` (box-score estimate per side); percentages may be typed as .479 or 47.9.
 *  Returns { mine, opp } totals for simulateMatchup, or { error }. */
export function parseYahooTotals(text, est) {
  const nums = String(text || '').match(/-?\d*\.?\d+/g)?.map(Number) || [];
  if (nums.length !== 18) return { error: `Need 18 numbers (9 for you, 9 for them); found ${nums.length}.` };
  const side = (v, e) => {
    const pc = x => (x > 1 ? x / 100 : x);
    const fga = e?.fga || 0, fta = e?.fta || 0;
    const t = { fgm: pc(v[0]) * fga, fga, ftm: pc(v[1]) * fta, fta, tpm: v[2], pts: v[3], reb: v[4], ast: v[5], stl: v[6], blk: v[7], tov: v[8] };
    t.fgp = pc(v[0]); t.ftp = pc(v[1]);
    return t;
  };
  if (nums[0] > 100 || nums[9] > 100 || nums[1] > 100 || nums[10] > 100) return { error: 'FG% and FT% must be percentages.' };
  return { mine: side(nums.slice(0, 9), est?.mine), opp: side(nums.slice(9), est?.opp) };
}

/** A typical opponent for "is this better in general" questions: in a 10-team league, the players at value
 *  ranks 5, 15, 25 ... (one per round of a snake draft), skipping anyone ruled out past `asOf`. */
export function benchmarkTeam(valued, { teams = LEAGUE.teams, size = ROSTER_SIZE, asOf = '9999-12-31' } = {}) {
  const pool = [...valued].filter(p => !injuryOut(p, asOf)).sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
  const out = []; for (let i = 0; i < size; i++) { const p = pool[i * teams + Math.floor(teams / 2)]; if (p) out.push(p); }
  return out;
}

/** Future weeks to judge a move on: the next `n` Yahoo weeks after `week`, each against `opp`. */
export function futureWeeks(week, n, opp) {
  const out = []; for (let i = 1; i <= n; i++) { const r = weekRange(week + i); out.push({ start: r.start, end: r.end, opp }); } return out;
}

const stripWindow = p => { const { activeFrom, activeUntil, ...rest } = p; return rest; };
const idOf = p => p.id ?? p.name;

/**
 * Rank add/drop moves by simulation, for the rest of this week AND the weeks after it.
 * Every candidate is scored with common random numbers against the same opponent draws, first quickly
 * (screenSims) over the weakest `maxDrops` rostered players x the best `maxAdds` free agents, then the top few
 * again with `sims`. A move is taken greedily if it gains at least `minGain` expected categories (this week plus
 * decayed future weeks), keeping `reserve` adds back for injuries unless a move is worth `reserveGain` or more.
 * effectiveFrom: first ET date the new player can count (use tomorrow once today's games have started; Yahoo
 * locks players whose game has begun). Games the dropped player plays before then still count for you.
 * o: { mine, opp, freeAgents, schedule, gamelogs, week: {start, end}, today, effectiveFrom, actualMine,
 *      actualTheirs, addsLeft, reserve, reserveGain, minGain, future: [{start, end, opp, weight}], decay, protect: [ids],
 *      maxDrops, maxAdds, screenSims, sims, refine, seed, onProgress }
 */
export function planMoves(o) {
  const { mine, opp, freeAgents = [], schedule, gamelogs = {}, week, today, actualMine = null, actualTheirs = null } = o;
  const addsLeft = o.addsLeft ?? 3, reserve = o.reserve ?? 1, reserveGain = o.reserveGain ?? 0.3, minGain = o.minGain ?? 0.04;
  const decay = o.decay ?? 0.85, maxDrops = o.maxDrops ?? 5, maxAdds = o.maxAdds ?? 15, screenSims = o.screenSims ?? 400, sims = o.sims ?? 2000, refine = o.refine ?? 6, seed = o.seed ?? 11;
  const future = o.future || [];
  const fromDate = today && today > week.start ? today : week.start;
  const eff = o.effectiveFrom && o.effectiveFrom > fromDate ? o.effectiveFrom : fromDate;
  const protect = new Set(o.protect || []);
  const thisWeek = (roster, n) => simulateMatchup(roster, opp, schedule, { start: week.start, end: week.end, fromDate, gamelogs, actualMine, actualTheirs, sims: n, seed });
  const futureScore = (roster, n) => future.reduce((s, f, i) => s + (f.weight ?? Math.pow(decay, i)) * simulateMatchup(roster.map(stripWindow), f.opp, schedule, { start: f.start, end: f.end, gamelogs, sims: n, seed: seed + 101 * (i + 1), asOf: today }).expCats, 0);
  const gamesFrom = (p, d) => gamesFor(schedule, p.team, d, week.end).filter(g => !injuryOut(p, g.date)).length;

  let rosterThis = [...mine];          // this week's list: dropped players stay with activeUntil
  let rosterNext = mine.map(stripWindow); // the roster from next week on
  let pool = freeAgents.filter(p => !mine.some(m => idOf(m) === idOf(p)));
  const moves = []; let ranked = null; let used = 0;
  const base0 = thisWeek(rosterThis, sims);
  const evalPair = (a, d, n) => {
    const t = rosterThis.map(p => (idOf(p) === idOf(d) ? { ...p, activeUntil: addDays(eff, -1) } : p)).concat({ ...stripWindow(a), activeFrom: eff });
    const f = rosterNext.filter(p => idOf(p) !== idOf(d)).concat(stripWindow(a));
    const w = thisWeek(t, n);
    return { w, f: future.length ? futureScore(f, n) : 0, t, next: f };
  };
  while (used < addsLeft) {
    const baseW = thisWeek(rosterThis, screenSims), baseF = future.length ? futureScore(rosterNext, screenSims) : 0;
    const drops = rosterNext.filter(p => !protect.has(idOf(p))).sort((a, b) => (a.value ?? 0) - (b.value ?? 0)).slice(0, maxDrops);
    const adds = [...pool].sort((a, b) => ((b.value ?? 0) + 0.15 * gamesFrom(b, eff)) - ((a.value ?? 0) + 0.15 * gamesFrom(a, eff))).slice(0, maxAdds);
    const screened = [];
    let k = 0;
    for (const a of adds) for (const d of drops) {
      const r = evalPair(a, d, screenSims);
      screened.push({ add: a, drop: d, dThis: r.w.expCats - baseW.expCats, dFuture: r.f - baseF });
      if (o.onProgress) o.onProgress(++k, adds.length * drops.length, used);
    }
    screened.forEach(x => { x.score = x.dThis + x.dFuture; });
    screened.sort((x, y) => y.score - x.score);
    const bW = thisWeek(rosterThis, sims), bF = future.length ? futureScore(rosterNext, sims) : 0;
    const top = screened.slice(0, refine).map(x => {
      const r = evalPair(x.add, x.drop, sims);
      return { ...x, dThis: r.w.expCats - bW.expCats, dFuture: r.f - bF, score: r.w.expCats - bW.expCats + r.f - bF, after: r.w, t: r.t, next: r.next };
    }).sort((x, y) => y.score - x.score);
    if (!ranked) ranked = [...top, ...screened.slice(refine)].map(({ t, next, after, ...x }) => ({ ...x, refined: !!after }));
    const best = top[0];
    const left = addsLeft - used;
    if (!best || best.score < minGain || (left <= reserve && best.score < reserveGain)) break;
    moves.push({ add: best.add, drop: best.drop, effectiveFrom: eff, dThis: best.dThis, dFuture: best.dFuture, score: best.score,
      addGames: gamesFrom(best.add, eff), dropGames: gamesFrom(best.drop, eff), before: { expCats: bW.expCats, pWin: bW.pWin }, after: { expCats: best.after.expCats, pWin: best.after.pWin, cats: best.after.cats } });
    rosterThis = best.t; rosterNext = best.next; pool = pool.filter(p => idOf(p) !== idOf(best.add)); used++;
  }
  return { base: base0, moves, ranked: ranked || [], effectiveFrom: eff, fromDate, future: future.map(f => ({ start: f.start, end: f.end })) };
}

/** Who to sit on a day when more of my healthy players have games than there are starting slots. Tries benching
 *  each player who plays that day (greedily, once per surplus player) and keeps the lineup with the most
 *  expected categories this week. `default` is who a value-order lineup would sit. */
export function benchAdvice(o) {
  const { mine, opp, schedule, gamelogs = {}, week, today, date, actualMine = null, actualTheirs = null } = o;
  const slots = o.slots || LEAGUE.slots.slice(0, 10); const sims = o.sims ?? 2000, seed = o.seed ?? 13;
  const fromDate = today && today > week.start ? today : week.start;
  const playing = mine.filter(p => activeOn(p, date) && gamesFor(schedule, p.team, date, date).length && !injuryOut(p, date));
  const surplus = assignRoster(playing.map(anyPos), slots).overflow.length;
  if (!surplus) return { date, playing: playing.length, surplus: 0, bench: [], options: [] };
  const run = benched => simulateMatchup(mine, opp, schedule, { start: week.start, end: week.end, fromDate, gamelogs, actualMine, actualTheirs, sims, seed, benchMine: { [date]: benched } });
  const benched = []; let options = [];
  for (let i = 0; i < surplus; i++) {
    options = playing.filter(p => !benched.includes(idOf(p))).map(p => { const r = run([...benched, idOf(p)]); return { player: p, expCats: r.expCats, pWin: r.pWin, cats: r.cats }; })
      .sort((a, b) => b.expCats - a.expCats);
    benched.push(idOf(options[0].player));
  }
  const byValue = [...playing].sort((a, b) => lineupRank(a) - lineupRank(b)).slice(0, surplus);
  return { date, playing: playing.length, surplus, bench: benched, options, default: byValue.map(idOf) };
}

/** Simulated effect of a trade on both teams over `weeks` ([{start, end}]), each played against every roster in
 *  `opps` (default: a benchmark team the caller builds). If a side ends up with more than `rosterLimit` players it
 *  drops its lowest-value extras unless dropMine / dropTheirs name them. Positive delta = more expected categories
 *  per week. */
export function evaluateTrade(o) {
  const { mine, theirs, give, get, schedule, gamelogs = {}, weeks, opps } = o;
  const sims = o.sims ?? 1500, seed = o.seed ?? 17, limit = o.rosterLimit ?? ROSTER_SIZE;
  const ids = xs => new Set(xs.map(idOf));
  const settle = (roster, drops) => {
    let r = roster.filter(p => !ids(drops).has(idOf(p))); const dropped = roster.filter(p => ids(drops).has(idOf(p)));
    while (r.length > limit) { const low = [...r].sort((a, b) => (a.value ?? 0) - (b.value ?? 0))[0]; dropped.push(low); r = r.filter(p => p !== low); }
    return { roster: r, dropped };
  };
  const mineAfter = settle([...mine.filter(p => !ids(give).has(idOf(p))), ...get], o.dropMine || []);
  const theirsAfter = settle([...theirs.filter(p => !ids(get).has(idOf(p))), ...give], o.dropTheirs || []);
  const score = (before, after) => {
    let delta = 0; const cats = Object.fromEntries(CATS.map(c => [c.key, 0])); const perWeek = [];
    for (const w of weeks) { let dw = 0; for (const opp of opps) {
      const a = simulateMatchup(before, opp, schedule, { start: w.start, end: w.end, gamelogs, sims, seed, asOf: o.today || null }), b = simulateMatchup(after, opp, schedule, { start: w.start, end: w.end, gamelogs, sims, seed, asOf: o.today || null });
      dw += (b.expCats - a.expCats) / opps.length; b.cats.forEach((c, i) => { cats[c.key] += (c.pWin - a.cats[i].pWin) / (opps.length * weeks.length); });
    } perWeek.push(dw); delta += dw / weeks.length; }
    return { delta, perWeek, cats };
  };
  return { me: { ...score(mine, mineAfter.roster), dropped: mineAfter.dropped }, them: { ...score(theirs, theirsAfter.roster), dropped: theirsAfter.dropped } };
}
