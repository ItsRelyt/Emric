// Engine tests for Emric's coaching brain. They load the pure regions of index.html (marked /*@pipe*/ ... /*@endpipe*/)
// and exercise them directly in a bare vm context, so no browser or DOM is needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const regions = [...html.matchAll(/\/\*@pipe\*\/([\s\S]*?)\/\*@endpipe\*\//g)].map((m) => m[1]);
assert.ok(regions.length >= 8, `expected at least 8 @pipe engine regions in index.html, found ${regions.length}`);

const TODAY = '2027-01-01';
const ctx = vm.createContext({
  console,
  todayStr: () => TODAY,
  profile: { span: 'week', date: '', sessionStyle: 'dist', athlete: {}, off: [] },
});
vm.runInContext(
  regions.join('\n;\n') +
  '\n;globalThis.__api = { parseGoal, parseGoalTime, goalDistanceKm, goalTimeSec, goalSpec, goalSummary, goalFields, fmtGoalTime, fmtDistKm, buildPlan, enforceDays, goalAssessment, goalProjection, cleanProfile, cleanAthlete, migrateGoal, phaseMap, weekBounds, planLen, dayLabel, addDays };',
  ctx,
);
const api = ctx.__api;

const RUNKINDS = ['easy run', 'tempo', 'intervals', 'long run'];
const HARD = ['tempo', 'intervals', 'long run'];

// A realistic athlete context shaped like analyze()'s output, for buildPlan/enforceDays.
function ctxFor({ goal = 'marathon 3:30', date = '', days = 5, exp = 'experienced', weeklyKm = 40, off = [], style = 'dist' } = {}) {
  const profile = api.cleanProfile({ goal, date, days, off, longDay: 'Sun', sessionStyle: style, athlete: { exp, weeklyKm, onboarded: true } });
  const blocks = [0.95, 1, 1, 1].map((f) => ({ run_km: weeklyKm * f, runs: days, active_minutes: weeklyKm * 6 * f, longest_run_km: weeklyKm * 0.3 }));
  const facts = {
    today: { date: TODAY, weekday: 'Fri' },
    load: { rolling_7_day_blocks_oldest_first: blocks },
    recency: { no_runs_logged: false, returning_from_break: false },
    habits: { usual_run_weekdays_last8wk: { Tue: 6, Thu: 6, Sat: 5, Sun: 6 } },
    paces: { pace_guide: { easy_per_km: '5:30-6:30', tempo_per_km: '4:40-4:55', intervals_per_km: '4:15-4:25', long_run_per_km: '5:30-6:15' }, run_pace_percentiles_per_km: null },
  };
  return {
    profile, facts, target: { min: weeklyKm * 0.95, max: weeklyKm * 1.05, basis: 'test' }, longCap: weeklyKm * 0.35,
    allowed: ['easy run', 'tempo', 'intervals', 'long run', 'cross-train', 'active recovery', 'rest'],
    cutback: false, spike: false, returning: false, phase: 'build',
  };
}
const byWeek = (plan) => api.weekBounds(plan.map((x) => x.date)).map(([s, e]) => {
  const chunk = plan.slice(s, e);
  return {
    start: chunk[0].date, end: chunk[chunk.length - 1].date, len: chunk.length, phase: chunk[0].ph,
    km: Math.round(chunk.reduce((t, x) => t + (RUNKINDS.includes(x.kind) ? x.km || 0 : 0), 0) * 10) / 10,
    runs: chunk.filter((x) => RUNKINDS.includes(x.kind)),
  };
});

function runList() {
  const out = [];
  for (let i = 0; i < 8; i++) {
    const d = api.addDays(TODAY, -(i * 7 + 2));
    out.push({ date: d, type: 'Run', title: 'Easy run', km: 5, sec: 1500, pace: 300, hr: 150, notes: '', effort: '' });
    const d2 = api.addDays(TODAY, -(i * 7 + 5));
    out.push({ date: d2, type: 'Run', title: 'Easy run', km: 5, sec: 1500, pace: 300, hr: 150, notes: '', effort: '' });
  }
  return out;
}

test('parseGoal reads how people actually write goals', () => {
  const cases = [
    ['5K under 25 minutes', 5, 1500],
    ['10K in 50 mins', 10, 3000],
    ['sub-25 5K', 5, 1500],
    ['marathon 3:30', 42.195, 12600],
    ['half in 1:45', 21.0975, 6300],
    ['1:45 half', 21.0975, 6300],
    ['half marathon under 2 hours', 21.0975, 7200],
    ['sub 4 hour marathon', 42.195, 14400],
    ['sub-4 marathon', 42.195, 14400],
    ['parkrun sub 22', 5, 1320],
    ['5K 22:30', 5, 1350],
    ['10k in 45:00', 10, 2700],
    ['marathon 3h 30', 42.195, 12600],
    ['run 15 km in 80 minutes', 15, 4800],
  ];
  for (const [text, D, sec] of cases) {
    const g = api.parseGoal(text);
    assert.ok(g, `expected "${text}" to parse`);
    assert.ok(Math.abs(g.D - D) < 0.01, `"${text}" distance ${g.D} != ${D}`);
    assert.equal(g.sec, sec, `"${text}" time ${g.sec} != ${sec}`);
  }
  for (const bad of ['', 'get faster', 'feel better', '25:00', 'fitness']) assert.equal(api.parseGoal(bad), null, `expected "${bad}" to be rejected`);
});

test('goal times format as 25:00 / 1:45:00, not 25m 0s', () => {
  assert.equal(api.fmtGoalTime(1500), '25:00');
  assert.equal(api.fmtGoalTime(6300), '1:45:00');
  assert.equal(api.fmtGoalTime(12600), '3:30:00');
  assert.equal(api.fmtGoalTime(1350), '22:30');
  assert.equal(api.fmtDistKm(5), '5K');
  assert.equal(api.fmtDistKm(21.0975), 'Half marathon');
  assert.equal(api.fmtDistKm(42.195), 'Marathon');
});

test('structured goal wins and old free-text profiles migrate on load', () => {
  const plain = (o) => JSON.parse(JSON.stringify(o));
  const structured = api.cleanProfile({ goalD: 5, goalSec: 1500, date: api.addDays(TODAY, 42), goal: '' });
  assert.deepEqual(plain(api.goalSpec(structured)), { D: 5, sec: 1500 });
  assert.equal(api.goalSummary(structured, TODAY), '5K · target 25:00 · 42 days to go');
  const old = api.migrateGoal(api.cleanProfile({ goal: '5K under 25 minutes' }));
  assert.deepEqual(plain(api.goalSpec(old)), { D: 5, sec: 1500 });
  assert.equal(old.goalD, 5); assert.equal(old.goalSec, 1500);
  const marathon = api.cleanProfile({ goal: 'marathon 3:30' });
  assert.deepEqual(plain(api.goalSpec(marathon)), { D: 42.195, sec: 12600 });
});

// Settings keeps a picked goal distance before a target time is typed, and the next repaint (sync, reload,
// reopening Settings) must not drop it back to "No goal".
test('a goal distance picked on its own is kept until a target time is added', () => {
  const plain = (o) => JSON.parse(JSON.stringify(o));
  const picked = api.cleanProfile({ goalD: 10, goalSec: null, goal: '' });
  assert.equal(picked.goalD, 10);
  assert.equal(api.goalSpec(picked), null);                          // no target time yet: no paced goal to assess
  assert.match(api.goalSummary(picked, TODAY), /10K goal · add a target time/);
  assert.equal(api.migrateGoal(picked).goalD, 10);                   // load/sync migration must not drop it
  const withTime = api.cleanProfile({ ...picked, goalSec: 2700 });
  assert.deepEqual(plain(api.goalSpec(withTime)), { D: 10, sec: 2700 });
  // A picked distance outranks a free-text alias that still describes an older goal.
  const alias = api.cleanProfile({ goalD: 10, goalSec: null, goal: '5K in 25:00' });
  assert.equal(api.goalSpec(alias), null);
});

test('goalFields stores a distance alone, adds the time, and clears the goal on "No goal"', () => {
  const plain = (o) => JSON.parse(JSON.stringify(o));
  const f = (o) => plain(api.goalFields(o));
  assert.deepEqual(f({ sel: '10', timeText: '', alias: '', prev: {} }), { goalD: 10, goalSec: null, goal: '' });
  assert.deepEqual(f({ sel: '10', timeText: '45:00', alias: '', prev: { goalD: 10, goalSec: null } }), { goalD: 10, goalSec: 2700, goal: '10K in 45:00' });
  assert.deepEqual(f({ sel: 'custom', customKm: '15', timeText: '1:10:00', alias: '', prev: {} }), { goalD: 15, goalSec: 4200, goal: '15 km in 1:10:00' });
  // "Other distance…" while the km box is still empty keeps the goal that was already there.
  assert.deepEqual(f({ sel: 'custom', customKm: '', alias: '', prev: { goalD: 5, goalSec: 1500, goal: '5K in 25:00' } }), { goalD: 5, goalSec: 1500, goal: '5K in 25:00' });
  // The app's own composed alias never revives the previous distance or time.
  const auto = { goalD: 5, goalSec: 1500, goal: '5K in 25:00' };
  assert.deepEqual(f({ sel: '42.195', timeText: '25:00', alias: '5K in 25:00', prev: auto }), { goalD: 42.195, goalSec: null, goal: '' });
  assert.deepEqual(f({ sel: '', timeText: '25:00', alias: '5K in 25:00', prev: auto }), { goalD: null, goalSec: null, goal: '' });
  // A goal description the athlete typed themselves goes with the goal; their own non-goal note stays.
  assert.deepEqual(f({ sel: '', timeText: '', alias: 'Gold Coast sub-45 10K', prev: { goalD: 10, goalSec: 2700, goal: 'Gold Coast sub-45 10K' } }), { goalD: null, goalSec: null, goal: '' });
  assert.deepEqual(f({ sel: '', timeText: '', alias: 'just enjoy running', prev: { goalD: 10, goalSec: 2700, goal: 'just enjoy running' } }), { goalD: null, goalSec: null, goal: 'just enjoy running' });
  // An alias the athlete wrote is kept when they change the structured fields.
  assert.deepEqual(f({ sel: '10', timeText: '45:00', alias: 'Gold Coast sub-45 10K', prev: {} }), { goalD: 10, goalSec: 2700, goal: 'Gold Coast sub-45 10K' });
  // An unreadable target time leaves the distance in place.
  assert.deepEqual(f({ sel: '5', timeText: 'soon', alias: '', prev: {} }), { goalD: 5, goalSec: null, goal: '' });
});

test('goalAssessment judges a goal from the athlete\'s real runs', () => {
  const ws = runList();
  const easy = api.cleanProfile({ goal: '5K under 25 minutes', date: api.addDays(TODAY, 42) });
  const ga = api.goalAssessment(ws, TODAY, easy);
  assert.ok(ga, 'goal should assess');
  assert.equal(ga.goal_time, '25:00');
  assert.equal(ga.verdict, 'on track');
  assert.ok(ga.projected_on_goal_date_sec <= 1500);

  const ambitious = api.cleanProfile({ goal: 'sub-18 5K', date: api.addDays(TODAY, 42) });
  const ga2 = api.goalAssessment(ws, TODAY, ambitious);
  assert.equal(ga2.verdict, 'not realistic by this date');
  assert.ok(ga2.training_pace_per_km, 'realistic training pace should be offered');
  assert.match(ga2.realistic_suggestion, /^\d+:\d\d for 5K$/);
  assert.equal(api.goalAssessment(ws, TODAY, api.cleanProfile({ goal: 'faster please' })), null);
});

test('a marathon block is varied, grows 4-8% a week with cutbacks and a real long run', () => {
  const a = ctxFor({ goal: 'marathon 3:30', date: api.addDays(TODAY, 83), days: 5, weeklyKm: 40 });
  const plan = api.buildPlan(a, TODAY, 84);
  assert.equal(plan.length, 84);

  const runs = plan.filter((x) => RUNKINDS.includes(x.kind));
  const specs = new Set(runs.map((x) => x.s.t));
  assert.ok(specs.size >= 5, `expected at least 5 different session specs, got ${[...specs]}`);
  assert.ok(specs.has('long'), 'long runs scheduled');
  assert.ok([...specs].some((s) => ['tempo', 'cruise', 'vo2', 'hills', 'fartlek', 'gp'].includes(s)), `expected real quality sessions, got ${[...specs]}`);
  assert.ok(specs.has('gp'), `marathon block should include goal-pace work, got ${[...specs]}`);

  const weeks = byWeek(plan).filter((w) => w.len === 7);
  const week1 = weeks[0].km;
  assert.ok(week1 >= 34 && week1 <= 48, `first full week should start near 40 km, got ${week1}`);
  const build = weeks.filter((w) => w.phase === 'build');
  const cut = weeks.filter((w) => w.phase === 'cutback');
  assert.ok(cut.length >= 1, 'expected at least one cutback week');
  for (const c of cut) assert.ok(c.km < weeks[weeks.indexOf(c) - 1].km, 'cutback week must be lighter than the week before');
  for (let i = 1; i < weeks.length; i++) {
    const d = weeks[i].km / weeks[i - 1].km;
    if (weeks[i].phase === 'build' && weeks[i - 1].phase === 'build') assert.ok(d >= 1.035 && d <= 1.085, `build week ${weeks[i].start} grew ${(d - 1) * 100}%`);
  }
  assert.ok(build.length >= 5, 'expected several build weeks');

  const longs = runs.filter((x) => x.kind === 'long run').map((x) => x.km);
  assert.ok(Math.max(...longs) >= 25, `marathon peak long run should be real, got ${Math.max(...longs)}`);
  assert.ok(Math.max(...longs) >= longs[1] * 1.6, 'the long run should grow substantially across the block');
  const peakWeek = Math.max(...weeks.filter((w) => w.phase !== 'taper').map((w) => w.km));
  const lastFull = weeks[weeks.length - 1];
  assert.ok(lastFull.km < peakWeek * 0.8, `taper should cut volume: last full week ${lastFull.start} ${lastFull.km} vs peak ${peakWeek}; weeks: ${weeks.map((w) => `${w.start}:${w.phase}:${w.km}`).join(' | ')}`);

  const race = plan.find((x) => x.race);
  assert.ok(race && race.date === a.profile.date, 'goal day is scheduled on the goal date');
  assert.ok(plan.some((x) => x.tuneup), 'expected a tune-up race before the goal');
});

test('a 30 km/week runner never gets "2 km every day"', () => {
  const a = ctxFor({ goal: '10K in 50 mins', days: 4, exp: 'improver', weeklyKm: 30 });
  const plan = api.buildPlan(a, TODAY, 56);
  const runs = plan.filter((x) => RUNKINDS.includes(x.kind));
  assert.ok(runs.length >= 20, `expected a normal number of runs, got ${runs.length}`);
  const short = runs.filter((x) => (x.km || 0) < 3.5);
  assert.equal(short.length, 0, `found short runs: ${short.map((x) => `${x.date}:${x.km}km`).join(', ')}`);
  const firstWeek = runs.filter((x) => x.date < api.addDays(TODAY, 7)).reduce((s, x) => s + x.km, 0);
  assert.ok(firstWeek >= 25 && firstWeek <= 36, `first week should reflect 30 km, got ${firstWeek}`);
  const specs = new Set(runs.map((x) => x.s.t));
  assert.ok(specs.size >= 4, `10K block should vary, got ${[...specs]}`);
  const easy = runs.filter((x) => x.kind === 'easy run');
  assert.ok(easy.some((x) => x.s.strides), 'easy days include strides');
});

test('the plan works from the onboarding answer when the log is empty', () => {
  const a = ctxFor({ goal: '5K under 25 minutes', days: 3, exp: 'improver', weeklyKm: 18 });
  a.facts.recency.no_runs_logged = true;
  a.facts.load.rolling_7_day_blocks_oldest_first = [{ run_km: 0, runs: 0, active_minutes: 0, longest_run_km: 0 }, { run_km: 0, runs: 0, active_minutes: 0, longest_run_km: 0 }, { run_km: 0, runs: 0, active_minutes: 0, longest_run_km: 0 }, { run_km: 0, runs: 0, active_minutes: 0, longest_run_km: 0 }];
  a.target = { min: 17, max: 19, basis: 'onboarding' };
  a.returning = true;
  const plan = api.buildPlan(a, TODAY, 28);
  const runs = plan.filter((x) => RUNKINDS.includes(x.kind));
  assert.ok(runs.length >= 6, 'a new runner still gets a real plan');
  const week1 = runs.filter((x) => x.date < api.addDays(TODAY, 7)).reduce((s, x) => s + x.km, 0);
  assert.ok(week1 >= 10 && week1 <= 22, `week 1 should match the stated 18 km, got ${week1}`);
  assert.ok(runs.every((x) => (x.km || 0) >= 2), 'no sub-2 km filler runs');
});

test('every session carries an estimated duration for time-based plans', () => {
  const a = ctxFor({ goal: 'marathon 3:30', days: 5, weeklyKm: 40, style: 'time' });
  const plan = api.buildPlan(a, TODAY, 35);
  const runs = plan.filter((x) => RUNKINDS.includes(x.kind));
  assert.ok(runs.every((x) => x.mins >= 20), `expected minutes on every run: ${runs.filter((x) => !(x.mins >= 20)).map((x) => x.date + ':' + x.mins).join(', ')}`);
  assert.equal(a.profile.sessionStyle, 'time');
});

test('enforceDays keeps the week safe', () => {
  const a = ctxFor({ days: 3, weeklyKm: 25 });
  const days = [
    { date: api.addDays(TODAY, 1), day: 'Sat', kind: 'tempo', plan: 'Tempo', km: 8 },
    { date: api.addDays(TODAY, 2), day: 'Sun', kind: 'intervals', plan: 'Intervals', km: 8 },
    { date: api.addDays(TODAY, 3), day: 'Mon', kind: 'long run', plan: 'Long', km: 14 },
    { date: api.addDays(TODAY, 4), day: 'Tue', kind: 'easy run', plan: 'Easy', km: 7 },
    { date: api.addDays(TODAY, 5), day: 'Wed', kind: 'easy run', plan: 'Easy', km: 7 },
    { date: api.addDays(TODAY, 6), day: 'Thu', kind: 'easy run', plan: 'Easy', km: 7 },
    { date: api.addDays(TODAY, 7), day: 'Fri', kind: 'easy run', plan: 'Easy', km: 7 },
  ];
  const fixes = api.enforceDays(days, a, api.addDays(TODAY, 1));
  assert.ok(fixes.length > 0, 'unsafe week should produce fixes');
  for (let i = 1; i < days.length; i++) assert.ok(!(HARD.includes(days[i].kind) && HARD.includes(days[i - 1].kind)), `back-to-back hard days at ${days[i].date}`);
  assert.ok(days.filter((x) => HARD.includes(x.kind)).length <= 2, 'at most 2 hard days a week');
  assert.ok(days.filter((x) => RUNKINDS.includes(x.kind)).length <= 3, 'run days capped at profile.days');
  assert.ok(days.some((x) => x.kind === 'rest'), 'one full rest day');
});
