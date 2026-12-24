import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReport, formatReport, gamesByTeam } from '../scripts/pretip.mjs';

const ev = (date, away, home, state = 'pre', description = 'Scheduled') => ({ date, competitions: [{ status: { type: { state, description } },
  competitors: [{ homeAway: 'home', team: { abbreviation: home } }, { homeAway: 'away', team: { abbreviation: away } }] }] });
const today = { events: [ev('2026-12-24T00:00Z', 'CLE', 'WSH'), ev('2026-12-24T02:00Z', 'IND', 'PHX'), ev('2026-12-24T03:30Z', 'GS', 'LAC'), ev('2026-12-24T01:00Z', 'TOR', 'MEM', 'pre', 'Postponed')] };
const prev = { events: [ev('2026-12-23T00:00Z', 'TOR', 'WSH', 'post', 'Final')] };
const roster = [{ name: 'Anthony Davis', team: 'WSH' }, { name: 'Jarrett Allen', team: 'CLE' }, { name: 'Ivica Zubac', team: 'IND' }, { name: 'Brook Lopez', team: 'LAC' },
  { name: 'Tyrese Maxey', team: 'PHI' }, { name: 'Zach Edey', team: 'MEM' }, { name: 'Mystery Man', team: null }];
const injuries = { 'Anthony Davis': { status: 'Out', comment: 'Davis will sit out the second leg of this back-to-back.' }, 'Ivica Zubac': { status: 'Day-To-Day', comment: 'Zubac is questionable.' } };

test('scoreboard maps each team to its tip, opponent and state; bad payloads are refused', () => {
  const g = gamesByTeam(today);
  assert.deepEqual(g.WSH, { tip: '2026-12-24T00:00:00.000Z', opp: 'CLE', home: true, state: 'pre' });
  assert.equal(g.CLE.home, false);
  assert.equal(g.MEM.state, 'off');
  assert.throws(() => gamesByTeam({}), /unexpected/);
});

test('pre-tip report flags ruled-out players, questionable players and back-to-backs', () => {
  const r = buildReport({ date: '2026-12-23', roster, today, prev, injuries, now: new Date('2026-12-23T23:10Z'), slots: 2 });
  assert.deepEqual(r.rows.map(x => x.name), ['Anthony Davis', 'Jarrett Allen', 'Ivica Zubac', 'Brook Lopez']);
  assert.deepEqual(r.bench.map(x => x.name), ['Anthony Davis']);
  assert.deepEqual(r.check.map(x => x.name), ['Ivica Zubac']);
  assert.equal(r.rows[0].b2b, true);          // Washington played the night before
  assert.equal(r.rows[1].b2b, false);
  assert.deepEqual(r.restRisk, []);            // Davis is already tagged, so he is not listed twice
  assert.deepEqual(r.idle.map(x => x.name), ['Tyrese Maxey', 'Zach Edey']); // no game, and a postponed game
  assert.deepEqual(r.unknown, ['Mystery Man']);
  assert.equal(r.usable, 3); assert.equal(r.mustSit, 1);
  assert.equal(r.firstTip, '2026-12-24T00:00:00.000Z');
  const text = formatReport(r, 'Australia/Sydney');
  assert.match(text, /BENCH \(ruled out or doubtful\): Anthony Davis/);
  assert.match(text, /CHECK AGAIN BEFORE TIP \(questionable\): Ivica Zubac \(Thu 1:00 pm\)/i);
  assert.match(text, /First tip Thu 11:00 am/i);
});

test('an untagged player on a back-to-back is a rest risk, and started games are marked locked', () => {
  const r = buildReport({ date: '2026-12-23', roster, today, prev, injuries: {}, now: new Date('2026-12-24T00:30Z') });
  assert.deepEqual(r.restRisk.map(x => x.name), ['Anthony Davis']);
  assert.equal(r.rows.find(x => x.name === 'Anthony Davis').started, true);
  assert.equal(r.rows.find(x => x.name === 'Brook Lopez').started, false);
  assert.equal(r.nextTip, '2026-12-24T02:00:00.000Z');
  assert.equal(r.emptySlots, 6);
  const none = buildReport({ date: '2026-12-24', roster, today: { events: [] }, prev: today, injuries: {} });
  assert.match(formatReport(none), /No rostered player has a game/);
});
