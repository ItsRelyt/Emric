// Import tests: the pure CSV / Strava / Garmin reading code of index.html (marked /*@pipe*/ ... /*@endpipe*/)
// runs in a bare vm context, the same way tests/engine.test.mjs loads the coaching engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const regions = [...html.matchAll(/\/\*@pipe\*\/([\s\S]*?)\/\*@endpipe\*\//g)].map((m) => m[1]);
assert.ok(regions.length >= 8, `expected at least 8 @pipe regions in index.html, found ${regions.length}`);

const ctx = vm.createContext({
  console,
  todayStr: () => '2027-01-01',
  profile: { span: 'week', date: '', sessionStyle: 'dist', athlete: {}, off: [] },
});
vm.runInContext(
  regions.join('\n;\n') +
  '\n;globalThis.__api = { parseCSV, stravaCsvKind, stravaRows, stravaType, stravaDate, stravaClock, qtyKm, qtyMi, qtyMetres };',
  ctx,
);
const api = ctx.__api;

// The shape of a Strava bulk-export training log: a BOM, a quoted weekday/date cell with a comma, units on every quantity.
const BULK = '\uFEFFActivity ID,URL,Date (YYYY-MM-DD),Sport,Date,Title,Time,Distance,Elevation\r\n' +
  '21530761721,https://www.strava.com/activities/21530761721,2026-12-31,Run,"Thu, 31/12/2026",Last run for 2026,25:19,3.27 km,15 m\r\n' +
  '21504443754,https://www.strava.com/activities/21504443754,2026-12-29,Walk,"Tue, 29/12/2026",Morning Walk,2:59:14,10.50 km,318 m\r\n' +
  '14539658645,https://www.strava.com/activities/14539658645,2026-12-23,Ride,"Wed, 23/12/2026",Evening Ride,17:27:00,5.00 km,0 m\r\n' +
  '14628519358,https://www.strava.com/activities/14628519358,2025-05-29,Swim,"Thu, 29/05/2025",Swimming lesson,30:00,600 m,0 m\r\n';

test('a Strava bulk-export training log is told apart from classic Strava, Garmin and Emric exports', () => {
  assert.equal(api.stravaCsvKind(['Activity ID', 'URL', 'Date (YYYY-MM-DD)', 'Sport', 'Date', 'Title', 'Time', 'Distance', 'Elevation']), 'strava');
  assert.equal(api.stravaCsvKind(['Activity ID', 'Activity Date', 'Activity Name', 'Activity Type', 'Distance', 'Moving Time']), 'strava');
  assert.equal(api.stravaCsvKind(['Activity Type', 'Date', 'Title', 'Distance', 'Time', 'Avg HR', 'Total Ascent']), 'garmin');
  assert.equal(api.stravaCsvKind(['Date', 'ActivityType', 'Title', 'Distance', 'TimeSeconds', 'Pace', 'AvgHeartRate', 'ElevationGain', 'Description', 'Effort', 'RPE', 'Feel']), '');
  assert.equal(api.stravaCsvKind(['Date', 'Title', 'Distance']), '');
  assert.equal(api.stravaCsvKind([]), '');
});

test('the bulk-export rows parse into the app\u2019s own workouts', () => {
  const rows = api.parseCSV(BULK);
  assert.equal(rows.length, 4);
  const items = api.stravaRows(rows);
  assert.equal(items.length, 4);

  const last = items[0];
  assert.equal(last.date, '2026-12-31');
  assert.equal(last.type, 'Run');
  assert.equal(last.title, 'Last run for 2026');
  assert.equal(last.km, 3.27);
  assert.equal(last.sec, 1519);            // 25:19
  assert.equal(last.pace, 465);            // 7:45/km
  assert.equal(last.elev, 15);
  assert.equal(last.notes, '[strava://21530761721]');
  assert.equal(last.id, '2026-12-31|Run|3.27|1519');

  const walk = items[1];
  assert.equal(walk.type, 'Walk');
  assert.equal(walk.date, '2026-12-29');
  assert.equal(walk.sec, 10754);           // 2:59:14
  assert.equal(walk.km, 10.5);
  assert.equal(walk.elev, 318);

  assert.equal(items[2].type, 'Ride');
  assert.equal(items[3].type, 'Swim');
  assert.equal(items[3].km, 0.6);          // 600 m
});

test('times read as mm:ss and h:mm:ss, and quantities carry their units', () => {
  assert.equal(api.stravaClock('25:19'), 1519);
  assert.equal(api.stravaClock('2:59:14'), 10754);
  assert.equal(api.stravaClock('17:27:00'), 62820);   // a 3-part time is h:mm:ss
  assert.equal(api.stravaClock('1519'), 1519);        // a bare number is already seconds
  assert.equal(api.stravaClock(''), 0);

  assert.equal(api.qtyKm('3.27 km'), 3.27);
  assert.equal(api.qtyKm('600 m'), 0.6);
  assert.equal(api.qtyKm('5 mi'), 8.04672);
  assert.equal(api.qtyKm('3,5 km'), 3.5);
  assert.equal(api.qtyKm('3.27'), 3.27);              // unitless reads as kilometres
  assert.equal(api.qtyMi('5'), 8.04672);              // unitless in a miles column reads as miles
  assert.equal(api.qtyMetres('15 m'), 15);
  assert.equal(api.qtyMetres('1 km'), 1000);
  assert.equal(api.qtyMetres('15'), 15);
});

test('unitless distances still fall back to the metre-or-kilometre heuristic', () => {
  const rows = [
    { Date: '2026-01-02', ActivityType: 'Run', Title: 'Big', Distance: '500', Time: '1800' },
    { Date: '2026-01-03', ActivityType: 'Run', Title: 'Bigger', Distance: '1200', Time: '3600' },
  ];
  const items = api.stravaRows(rows);
  assert.equal(items.length, 2);
  assert.ok(Math.abs(items[0].km - 0.5) < 0.001, `expected 500 to read as metres, got ${items[0].km}`);
  assert.ok(Math.abs(items[1].km - 1.2) < 0.001, `expected 1200 to read as metres, got ${items[1].km}`);
});

test('sports map through stravaType and the date falls back to the day-first Date column', () => {
  assert.equal(api.stravaType('Run'), 'Run');
  assert.equal(api.stravaType('Walk'), 'Walk');
  assert.equal(api.stravaType('Ride'), 'Ride');
  assert.equal(api.stravaType('Swim'), 'Swim');
  assert.equal(api.stravaType('TrailRun'), 'Trail run');
  assert.equal(api.stravaType('EBikeRide'), 'Ride');
  assert.equal(api.stravaType('VirtualRide'), 'Ride');
  assert.equal(api.stravaType('Hike'), 'Hike');
  assert.equal(api.stravaType('Rowing'), 'Workout');

  assert.equal(api.stravaDate('2026-12-31'), '2026-12-31');
  assert.equal(api.stravaDate('Thu, 31/12/2026'), '2026-12-31');
  assert.equal(api.stravaDate('Jan 5, 2024, 6:32:18 PM'), '2024-01-05');

  const rows = [
    { 'Activity ID': '99', 'Date (YYYY-MM-DD)': '', Sport: 'Run', Date: 'Thu, 31/12/2026', Title: 'No ISO date', Time: '25:19', Distance: '3.27 km', Elevation: '15 m' },
  ];
  const items = api.stravaRows(rows);
  assert.equal(items.length, 1);
  assert.equal(items[0].date, '2026-12-31');
  assert.equal(items[0].type, 'Run');
});

test('re-importing the same export adds nothing because workout ids are content-based', () => {
  const rows = api.parseCSV(BULK);
  const first = api.stravaRows(rows);
  const seen = new Set(first.map((w) => w.id));
  assert.equal(seen.size, first.length, 'every row of the export has its own id');
  const second = api.stravaRows(api.parseCSV(BULK));
  const fresh = second.filter((w) => !seen.has(w.id));
  assert.equal(fresh.length, 0, 'a second import of the same file adds no workouts');
});
