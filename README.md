# Draft War Room — Worldwide League (2026-27, Yahoo 9-cat)

Mobile-first draft assistant for a 10-team, head-to-head 9-category Yahoo snake draft with a 1-minute clock.
No backend, no accounts, no paid APIs. State is saved in your browser (localStorage).

## Open it on your phone

1. **Hosted (easiest):** open the published artifact link from the Claude session, or
   `https://rawcdn.githack.com/travex-pixel/NBA-fantasy-/<branch>/dist/index.html`
   (replace `<branch>` with the branch name, e.g. `ccr-1b751505-sk0yh9`; `main` after merging).
2. **Offline:** download `dist/index.html` to your phone and open it in Chrome. It is fully self-contained.
3. **Locally:** `npm run serve` then open `http://localhost:8080/`.

## Using it during the draft

* **Setup:** tap your draft slot (1-10). Change it later under *Strategy → My draft slot* if the order is announced late.
* **Draft Now (default):** shows *BEST PICK NOW*, three reasons, category chips (green = strength, red = weakness),
  roster fit, risk flag, ADP note, confidence, and two backups. Tap **Draft ME** when you take a player.
* **Marking other teams' picks (fast):** type into the top box, e.g. `TAKEN: Anthony Edwards, Brunson, Wembanyama`
  and press *Mark taken*. Each name is assigned to the team on the clock in snake order. Ambiguous names (e.g. "Murray")
  pop a chooser; nothing is removed until you confirm. Or tap **Taken** on any player card.
* **Undo:** `↶ Undo last pick` reverses the last action (multi-level).
* **Players tab:** search by name/team/position; tap a row for details; mark **Not in pool** to hide a player.
* **Strategy tab:** draft plan, punt toggles (off by default), weight-by-games toggle, model board, sources, reset.
* **Timer:** tap `60s` in the header to run a pick countdown (turns red under 15 s).

## Fallback workflow if something breaks

Open the Players tab and use it as a ranked cheat sheet: it is sorted by 9-cat model value and shows ADP.
Mark players *Taken* as they go. If the page is lost, reopen it — the ledger is persisted in the browser.
If the player pool is wrong for a name, use *Players → Log a pick ... not in this list*.

## How the model works (transparent)

* Per-game 2026-27 estimates (see `src/data.js` header for provenance) → z-scores per category against a
  130-player "draftable" pool (two-pass).
* FG% and FT% use **volume-weighted impact**: `(player% − pool%) × attempts`.
* Turnovers are sign-flipped (fewer = better). Games-played scales counting value (toggle).
* Punted categories get weight 0 (never on by default).
* Recommendation = category value × roster-need weights + position fit (two C slots!) + "will they survive to
  your next pick" (ADP vs snake order) − flags. Confidence reflects the gap to the backups and risk flags.
* Missing stats → z = 0 and the player is flagged `fallback`; no fabricated numbers.

## Week tab (in-season)

* **My Yahoo roster / Opponent:** paste the names from Yahoo (or type them). Names resolve against the draft pool
  plus every player ESPN lists with 3+ games and 10+ minutes, so waiver-wire players are found too (their
  positions are ESPN's and marked `?`; check Yahoo's eligibility). Unmatched or ambiguous names are reported.
* **Category race:** the week so far plus a simulation of the rest of the Yahoo week. Week-to-date is estimated
  from box scores (today's rosters, lineups set every day). For the exact score, type Yahoo's numbers into the
  *Yahoo so far* box: 18 numbers, your nine then theirs, in Yahoo's column order. Shows win chance per category
  with a state label (locked / lean / swing / behind / lost), expected categories won and the chance to win the
  week. "Chase" lists the categories worth streaming for.
* **Lineup calls:** on any remaining day where more healthy players have games than the 10 starting slots, the
  simulation tries benching each candidate and names who to sit. It flags when Yahoo's *Start Active Players*
  would sit someone else.
* **Tonight:** who on your roster plays today (US date), who is idle, who is OUT/GTD, and how many slots you can fill.
* **Add / drop:** paste the free agents from your Yahoo screenshot (only those names are considered).
  * *Quick list:* ranks free agents by the extra starts they would actually get on your roster this week
    (days your lineup is already full or the player is out don't count) times their fit to the categories you chase.
  * *Find best moves:* simulates every add/drop pair (best 10 adds × 4 weakest drops), first with a quick
    screen and then properly for the leaders. It scores each pair as categories gained this week plus next
    week against a typical team, and repeats for a second move.
  * Set *adds left*, and tick *today's games have started* when Yahoo has locked today's players, so moves
    count from tomorrow. One add is kept back for injuries unless a move is worth 0.3+ categories.
* **Trade check:** who you give, who you get, and optionally their whole roster. It simulates the next two weeks
  against a typical team for both sides (you drop your weakest if the trade adds bodies). It reports categories
  gained per week, the change per category, and whether they lose out (expect pushback).
* **Playoff games:** games per team in weeks 20-22 (8-28 Mar 2027; week 7 was a two-week matchup).
* **Form:** last-10 game logs are blended into every projection (toggle).

Yahoo weeks: week 1 = 20-25 Oct 2026, then Monday-Sunday; week 7 ran 30 Nov-13 Dec. Scoring starts week 2.

### Command-line advisor

`node scripts/advise.mjs input.json [--sims 2000]` runs the same engine with more detail. It is used to answer
questions in chat from screenshots. The input lists `today`, `mine`, `opp` and `freeAgents`, plus optional
`added`/`dropped` dates, benched players, Yahoo `actuals`, `addsLeft`, `positions` and a `trade`. See the header
of the script. It prints week-to-date, odds by category, lineup calls, the best moves with alternatives, an
optional trade verdict and the injury report.

### Pre-tip lineup check
`node scripts/pretip.mjs "Tyrese Maxey" "Anthony Davis" ...` reads ESPN's scoreboard and injury report live and, for one US game day (`--date YYYY-MM-DD`, default today in US Eastern time), lists each rostered player's tip time in your time zone (`--tz`, default Australia/Sydney), whether the game has started, any injury tag, and whether it is the second night of a back-to-back. It says who to bench, who to check again before tip, and how many players must sit or how many slots are empty. It only knows what ESPN has posted when it runs, so a scratch announced later is not covered; the report prints the time it was taken.

## Win probabilities: simulation, backtest and calibration

`simulateMatchup` in `src/engine.js` plays the week 2,000-3,000 times:

- every scheduled game, each starter draws one of his own real recent box-score lines (so points, shots and
  percentages move together as they really do), rescaled to his projected rate;
- **rest and minor absences come from each player's own record**: the share of his team's games he missed in short
  runs (1-3 games), shrunk towards the league rate and raised on the second night of a back-to-back;
- new injuries arrive as a per-game hazard, and "the projection itself is wrong" error is drawn each run.
  Questionable players play about half of their next game, doubtful ones a quarter;
- the ten-starter daily cap, slot eligibility, mid-week adds/drops and forced benching apply in every run;
- both sides of a comparison (with or without a move) use the same random draws, so small differences are real
  differences, not noise;
- it reports per-category win chance, **expected categories won** (what the standings count) and the chance to win the week.

The scripts that keep it honest use full-season game logs (`node scripts/fetch-espn.mjs --keep 60 --min-minutes 8 --gamelogs-out data/gamelogs-full.json`):

- `node scripts/backtest.mjs`: which blend of preseason estimate, season average and recent form best predicts a
  player's next games. Season average alone 0.721, last-10 alone 0.725, last-5 alone 0.771 (2 Dec); chasing a
  hot streak is the worst predictor tested.
- `node scripts/backtest-perstat.mjs`: per-stat weights, chosen on half the players and scored on the other half
  (16 Dec). Each stat now trusts this season's numbers as fast as it stabilises: points and shots after about
  8 games, steals and blocks only after about 60. Error falls from 0.672 to 0.667 (next 3 games), 0.610 to 0.602
  (next 5) and 0.543 to 0.531 (next 10). The biggest gains are in steals (0.876 to 0.838) and blocks (0.645 to 0.603).
- `node scripts/availability.mjs`: 373 players. Short absences are 8.8% of team games: 7.8% on normal nights and
  14.4% on the second night of a back-to-back. A player's own early rate, shrunk towards the league rate, predicts
  his later one better than a flat rate (error 0.0114 against 0.0126). His raw own rate alone is worse (0.0207).
- `node scripts/calibrate.mjs [--grid]`: replays 19 seven-day windows already played (2 Nov-8 Dec, 1,520
  matchups, 13,680 category results). Projections use only games before each window. The old normal
  approximation scores Brier 0.1936 with a 7.9-point calibration gap. The previous simulation (flat 4% rest)
  scores 0.1868 with a 1.8-point gap. The current settings (`SIM_DEFAULTS`: own-rate rest × 0.75, injury
  hazard 12% a week, projection error 0.28) score 0.1864 with a 1.3-point gap. Matchup Brier is 0.2027 against
  0.2039, with 97% of the real games simulated.

Still estimates: random teams are not real fantasy rosters, the settings were fitted on the same windows, and
week-wins at the extremes remain slightly overconfident. The overall accuracy gain from player-specific rest is
small. Its value is in the decisions it changes: back-to-back nights, rest-prone stars, and streamers judged on
the starts they would really get.

## Live NBA stats and injuries

`scripts/fetch-espn.mjs` pulls 2026-27 per-game stats for every player (ESPN `site.web.api.espn.com` byathlete API),
the league injury report (ESPN `site.api.espn.com` injuries API), all 30 team schedules (ET dates) and last-10 game
logs for players with minutes, into `data/live-stats.json`, `data/schedule.json` and `data/gamelogs.json`. The hosted page
reads the same payloads from its artifact database documents `stats/latest`, `stats/schedule` and `stats/gamelogs` (written with the ArtifactData tool);
other copies read the JSON file over HTTP. The model blends live and preseason lines
`(preseason × K + live × games) ÷ (K + games)` with K set per stat (`BLEND` in `src/engine.js`: 8 games for points,
rebounds, assists and shots, 10 for threes, 20 for turnovers, 40 for free throws, 60 for steals and blocks) and
percentages blended on makes and attempts (toggle under
*Strategy → Live NBA stats*), shows injury badges (OUT / GTD with return date) on every card, and the recommender
penalises OUT players.

Network requirements for the cloud environment: allow `site.web.api.espn.com` and `site.api.espn.com`.
`stats.nba.com` is allowed-but-useless from cloud addresses (it never answers), and `www.espn.com` sits behind a
bot challenge; `scripts/fetch-stats.mjs` (NBA Stats API) is kept for local use only.
A daily scheduled task ("Daily NBA live stats refresh", 3:47pm Sydney) runs the ESPN fetcher, commits the JSON and
writes the db document. Manual run:

```
node scripts/fetch-espn.mjs                                     # live
node scripts/fetch-espn.mjs --stats-fixture test/fixtures/espn-stats-sample.json --injury-fixture test/fixtures/espn-injuries-sample.json
```

## Yahoo integration

**Not connected.** Yahoo's Fantasy API requires a registered OAuth 2.0 app (client id/secret, redirect URI)
and a signed API agreement; none exist here, so the app runs in manual-assisted mode by design.

## Tests

```
npm test        # engine unit tests (node:test)
npm run build   # bundle to dist/index.html
node test/ui.smoke.mjs   # browser smoke test (needs Chromium + playwright-core)
```

## Data honesty

All ranking/news sites in the brief were blocked by the session's network policy on 20 Oct 2026; only
web-search summaries were readable. Player stats are analyst estimates from the 2025-26 baseline plus confirmed
offseason moves, ADP is quoted only where a snippet gave a number. See *Strategy → Data & sources*.

## Quick Pick from screenshot

In the Claude-hosted version, the Draft Now tab has **QUICK PICK FROM SCREENSHOT**. Pick a Yahoo draft-room
screenshot (Players list, Draft Results or My Team). The page sends the image to Claude through the artifact
runtime's `sample` capability (your Claude account; a one-time consent prompt) and asks for a strict JSON list of
legible names and their status. The app then:

* proposes ledger updates (Taken / My roster) that only apply after you confirm;
* shows BEST PICK NOW, BACKUP 1, BACKUP 2, a one-sentence WHY and a RISK line computed by the existing engine with
  the proposed updates applied tentatively;
* flags ambiguous names (you tap the right player), unreadable names, conflicts with the ledger, duplicate uploads,
  and a mismatch between the screenshot's pick number and the app's;
* never treats a partial list as the whole pool, and never recommends a player logged as drafted;
* logs your pick with one tap ("I drafted"); Undo reverts the whole batch.

The local/GitHub copy cannot send images to Claude, so it shows that limitation instead of an upload button.
Fallback: send the screenshot in the Claude Code chat and paste the names into the TAKEN box.
