import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  aggregateBuckets,
  availabilityLevel,
  buildCalendar,
  buildHourlySeries,
  formatMs,
  formatPercent,
  lastNDates,
  lastNHourKeys,
  niceAxis,
  parseDateKey,
  shiftHourKey,
  zonedDateKey,
  zonedHourKey,
} from '../docs/assets/core.js';

test('parseDateKey valide les clés et addDays gère les mois', () => {
  assert.equal(parseDateKey('2026-12-27').toISOString(), '2026-12-27T00:00:00.000Z');
  assert.throws(() => parseDateKey('2026-02-31'), /date invalide/i);
  assert.throws(() => parseDateKey('27/12/2026'), /date invalide/i);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2028-03-01', -1), '2028-02-29');
  assert.equal(lastNDates('2026-03-02', 3).join(','), '2026-02-28,2026-03-01,2026-03-02');
  assert.equal(lastNDates('2026-12-27', 90).length, 90);
});

test('les clés locales du tableau de bord suivent Europe/Paris', () => {
  const instant = new Date('2026-12-27T23:30:00.000Z');
  assert.equal(zonedDateKey(instant, 'Europe/Paris'), '2026-12-28');
  assert.equal(zonedHourKey(instant, 'Europe/Paris'), '2026-12-28T00');
  assert.equal(zonedDateKey(instant, 'UTC'), '2026-12-27');
});

test('shiftHourKey et lastNHourKeys franchissent jours, mois et années', () => {
  assert.equal(shiftHourKey('2026-12-31T23', 1), '2027-01-01T00');
  assert.equal(shiftHourKey('2027-01-01T00', -1), '2026-12-31T23');
  assert.equal(shiftHourKey('2026-03-01T00', -1), '2026-02-28T23');
  const hours = lastNHourKeys('2026-12-28T00', 24);
  assert.equal(hours.length, 24);
  assert.equal(hours[0], '2026-12-27T01');
  assert.equal(hours[23], '2026-12-28T00');
  assert.throws(() => shiftHourKey('2026-12-27', 1), /Clé d'heure invalide/);
});

test('aggregateBuckets cumule les compteurs et calcule la disponibilité', () => {
  const stats = aggregateBuckets([
    null,
    { up: 5, down: 0, latencySum: 500, latencyCount: 5, latencyMax: 140 },
    { up: 2, down: 1, latencySum: 90, latencyCount: 3, latencyMax: 60 },
  ]);
  assert.equal(stats.up, 7);
  assert.equal(stats.down, 1);
  assert.equal(stats.total, 8);
  assert.equal(stats.uptime, 87.5);
  assert.equal(stats.latencySum, 590);
  assert.equal(stats.latencyCount, 8);
  assert.equal(stats.latencyMax, 140);
  assert.equal(stats.latencyAvg, 73.75);

  const empty = aggregateBuckets([undefined, null]);
  assert.equal(empty.total, 0);
  assert.equal(empty.uptime, null);
  assert.equal(empty.latencyAvg, null);
});

test('availabilityLevel reprend les seuils de la légende', () => {
  const level = (up, down) => availabilityLevel(aggregateBuckets([{ up, down }]));
  assert.equal(availabilityLevel(null), 0);
  assert.equal(availabilityLevel(aggregateBuckets([null])), 0);
  assert.equal(level(100, 0), 4);
  assert.equal(level(199, 1), 3); // 99,5 %
  assert.equal(level(198, 2), 3); // 99 %
  assert.equal(level(197, 3), 2); // 98,5 %
  assert.equal(level(95, 5), 2); // 95 %
  assert.equal(level(94, 6), 1); // 94 %
  assert.equal(level(0, 5), 1);
});

test('formatPercent et formatMs sont au format français', () => {
  const clean = (value) => value.replace(/[\u202f\u00a0]/g, ' ');
  assert.equal(clean(formatPercent(100)), '100 %');
  assert.equal(clean(formatPercent(99.983)), '99,98 %');
  assert.equal(clean(formatPercent(99.999)), '100 %');
  assert.equal(formatPercent(null), '–');
  assert.equal(clean(formatMs(141.6)), '142 ms');
  assert.equal(clean(formatMs(1234.2)), '1 234 ms');
  assert.equal(formatMs(null), '–');
});

test('buildHourlySeries ignore les heures sans mesure de latence', () => {
  const buckets = {
    '2026-12-27T23': { up: 10, down: 2, latencySum: 1300, latencyCount: 12, latencyMax: 250 },
    '2026-12-28T00': { up: 3, down: 0, latencySum: 0, latencyCount: 0, latencyMax: 0 },
  };
  const series = buildHourlySeries(['2026-12-27T22', '2026-12-27T23', '2026-12-28T00'], (key) => buckets[key]);
  assert.equal(series.length, 3);
  assert.equal(series[0], null);
  assert.deepEqual(series[1], {
    hourKey: '2026-12-27T23',
    avgMs: 1300 / 12,
    maxMs: 250,
    count: 12,
  });
  assert.equal(series[2], null);
});

test('niceAxis produit une échelle lisible', () => {
  assert.deepEqual(niceAxis(143), { step: 40, max: 160 });
  assert.deepEqual(niceAxis(0), { step: 1, max: 4 });
  assert.deepEqual(niceAxis(7), { step: 2, max: 8 });
  assert.deepEqual(niceAxis(23), { step: 6, max: 24 });
  assert.equal(niceAxis(1234).step * 4, niceAxis(1234).max);
  assert.ok(niceAxis(1234).max >= 1234);
});

test('buildCalendar aligne les semaines du lundi au dimanche et se termine aujourd’hui', () => {
  // 27 décembre 2026 est un dimanche.
  const calendar = buildCalendar('2026-12-27', 365);
  assert.equal(calendar.cells.length, calendar.columns * 7);
  assert.equal(calendar.columns, 53);
  const first = calendar.cells.find(Boolean);
  const last = [...calendar.cells].reverse().find(Boolean);
  assert.equal(parseDateKey(first.dateKey).getUTCDay(), 1, 'la grille commence un lundi');
  assert.equal(last.dateKey, '2026-12-27');
  assert.equal(last.row, 6, 'la dernière case est un dimanche');
  assert.equal(last.column, calendar.columns - 1);
  // La grille est complétée jusqu'au lundi précédant le début de la plage (371 jours affichés).
  assert.equal(calendar.cells.filter(Boolean).length, 371);
  // Premier jour de la plage : 28 déc. 2025 (365 jours incluant le 27 déc. 2026).
  const inRange = calendar.cells.filter((cell) => cell && cell.dateKey >= '2025-12-28');
  assert.equal(inRange.length, 365);
  assert.equal(inRange[0].dateKey, '2025-12-28');
  // Le 27 décembre 2026 étant un dimanche, la grille se termine exactement sur ce jour.
  assert.equal(calendar.cells[calendar.cells.length - 1].dateKey, '2026-12-27');
  // En milieu de semaine, les cases après aujourd'hui sont nulles (pas de données futures).
  const midweek = buildCalendar('2026-12-23', 365);
  assert.equal(midweek.cells[midweek.cells.length - 1], null);
  assert.equal(midweek.cells.filter(Boolean).at(-1).dateKey, '2026-12-23');
  assert.equal(midweek.cells.filter(Boolean).at(-1).row, 2);
  for (const cell of calendar.cells) {
    if (!cell) continue;
    assert.equal(cell.row, (parseDateKey(cell.dateKey).getUTCDay() + 6) % 7);
  }
});

test('buildCalendar place les libellés de mois sans chevauchement', () => {
  const calendar = buildCalendar('2026-12-27', 365);
  assert.ok(calendar.labels.length >= 11 && calendar.labels.length <= 13);
  for (let i = 1; i < calendar.labels.length; i += 1) {
    assert.ok(calendar.labels[i].column - calendar.labels[i - 1].column >= 2);
    assert.ok(calendar.labels[i].column < calendar.columns);
  }
  // Le libellé du mois de janvier se trouve sur la semaine contenant le 1er janvier.
  const january = calendar.labels.find((label) => label.label === 'janv.');
  const janFirst = calendar.cells.find((cell) => cell?.dateKey === '2026-01-01');
  assert.ok(january && janFirst);
  assert.ok(january.column <= janFirst.column && janFirst.column <= january.column + 1);
});

test('buildCalendar gère une année bissextile et un 1er janvier', () => {
  const calendar = buildCalendar('2028-02-29', 30);
  const first = calendar.cells.find(Boolean);
  assert.equal(parseDateKey(first.dateKey).getUTCDay(), 1);
  const dates = calendar.cells.filter(Boolean).map((cell) => cell.dateKey);
  assert.equal(dates.filter((dateKey) => dateKey === '2028-02-29').length, 1);
  assert.equal(dates[dates.length - 1], '2028-02-29');
  // 30 jours en février 2028 (bissextile) + 7 jours de complément pour finir le dimanche.
  assert.ok(dates.includes('2028-01-31'));
  assert.equal(buildCalendar('2027-01-01', 1).endKey, '2027-01-01');
});
