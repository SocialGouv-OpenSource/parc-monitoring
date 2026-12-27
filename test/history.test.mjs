import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addToBucket,
  buildDailyDocument,
  buildHourlyDocument,
  buildStatus,
  createEmptyBucket,
  pruneHistory,
  retentionCutoff,
  updateHistory,
} from '../scripts/lib/history.mjs';

const TZ = 'Europe/Paris';

function result(overrides = {}) {
  return {
    id: 'egapro',
    name: 'EGAPRO',
    url: 'https://egapro.travail.gouv.fr/',
    status: 'up',
    httpStatus: 200,
    latencyMs: 100,
    error: null,
    checkedAt: '2026-12-27T22:55:00.000Z',
    ...overrides,
  };
}

test('updateHistory agrège les vérifications par jour et par heure locales', () => {
  const daily = {};
  const hourly = {};
  updateHistory(
    daily,
    hourly,
    [
      result({ latencyMs: 100 }),
      result({ latencyMs: 200 }),
      result({ status: 'down', httpStatus: 503, latencyMs: 50, checkedAt: '2026-12-27T22:57:00.000Z' }),
      result({ status: 'down', httpStatus: null, latencyMs: null, checkedAt: '2026-12-27T22:58:00.000Z' }),
    ],
    TZ,
  );

  // 22 h 55 UTC = 23 h 55 à Paris le 27.
  assert.deepEqual(daily.egapro['2026-12-27'], {
    up: 2,
    down: 2,
    latencySum: 350,
    latencyCount: 3,
    latencyMax: 200,
  });
  assert.deepEqual(hourly['2026-12'].egapro['2026-12-27T23'], daily.egapro['2026-12-27']);

  // 23 h 05 UTC = 00 h 05 à Paris le 28 : nouveau jour, nouvelle heure, même mois.
  updateHistory(daily, hourly, [result({ latencyMs: 80, checkedAt: '2026-12-27T23:05:00.000Z' })], TZ);
  assert.deepEqual(daily.egapro['2026-12-28'], {
    up: 1,
    down: 0,
    latencySum: 80,
    latencyCount: 1,
    latencyMax: 80,
  });
  assert.equal(hourly['2026-12'].egapro['2026-12-28T00'].up, 1);
});

test('updateHistory gère le changement de mois et d’année', () => {
  const daily = {};
  const hourly = {};
  // 31 décembre 2026 23:30 UTC = 1er janvier 2027 00:30 à Paris.
  updateHistory(daily, hourly, [result({ checkedAt: '2026-12-31T23:30:00.000Z' })], TZ);
  assert.ok(daily.egapro['2027-01-01']);
  assert.ok(hourly['2027-01'].egapro['2027-01-01T00']);
  assert.equal(hourly['2026-12'], undefined);
});

test('addToBucket crée un bucket vide et compte les statuts', () => {
  assert.deepEqual(createEmptyBucket(), { up: 0, down: 0, latencySum: 0, latencyCount: 0, latencyMax: 0 });
  const container = {};
  const bucket = addToBucket(container, 'a', '2026-12-27', result({ latencyMs: 42 }));
  assert.equal(bucket.up, 1);
  assert.equal(container.a['2026-12-27'].latencyMax, 42);
  assert.throws(() => addToBucket(container, 'a', '2026-12-27', { status: 'peut-être' }), /Statut inattendu/);
});

test('retentionCutoff et pruneHistory suppriment ce qui précède la rétention', () => {
  const now = new Date('2026-12-28T10:00:00.000Z');
  assert.equal(retentionCutoff(now, TZ, 7), '2026-12-22');

  const daily = {
    egapro: {
      '2026-12-21': { up: 1, down: 0, latencySum: 1, latencyCount: 1, latencyMax: 1 },
      '2026-12-22': { up: 2, down: 0, latencySum: 2, latencyCount: 2, latencyMax: 1 },
      '2026-12-28': { up: 3, down: 0, latencySum: 3, latencyCount: 3, latencyMax: 1 },
    },
    ancienne: {
      '2026-01-01': { up: 1, down: 0, latencySum: 1, latencyCount: 1, latencyMax: 1 },
    },
  };
  const hourly = {
    '2026-11': {
      egapro: { '2026-11-30T23': { up: 1, down: 0, latencySum: 1, latencyCount: 1, latencyMax: 1 } },
    },
    '2026-12': {
      egapro: {
        '2026-12-21T23': { up: 1, down: 0, latencySum: 1, latencyCount: 1, latencyMax: 1 },
        '2026-12-22T00': { up: 1, down: 0, latencySum: 1, latencyCount: 1, latencyMax: 1 },
      },
    },
  };

  pruneHistory(daily, hourly, '2026-12-22');

  assert.deepEqual(Object.keys(daily), ['egapro']);
  assert.deepEqual(Object.keys(daily.egapro), ['2026-12-22', '2026-12-28']);
  assert.deepEqual(Object.keys(hourly), ['2026-12']);
  assert.deepEqual(Object.keys(hourly['2026-12'].egapro), ['2026-12-22T00']);
});

test('buildStatus ne publie que les champs utiles du dernier passage', () => {
  const status = buildStatus(
    [
      result({ checkedAt: '2026-12-27T22:55:00.000Z' }),
      result({ id: 'autre', name: 'Autre', url: 'https://exemple.gouv.fr/', status: 'down', httpStatus: null, latencyMs: null, error: 'Délai dépassé (10 s)' }),
    ],
    { generatedAt: '2026-12-27T22:55:02.000Z', timezone: TZ, intervalMinutes: 5 },
  );
  assert.deepEqual(status, {
    schemaVersion: 1,
    generatedAt: '2026-12-27T22:55:02.000Z',
    timezone: 'Europe/Paris',
    intervalMinutes: 5,
    applications: [
      {
        id: 'egapro',
        name: 'EGAPRO',
        url: 'https://egapro.travail.gouv.fr/',
        status: 'up',
        httpStatus: 200,
        latencyMs: 100,
        checkedAt: '2026-12-27T22:55:00.000Z',
        error: null,
      },
      {
        id: 'autre',
        name: 'Autre',
        url: 'https://exemple.gouv.fr/',
        status: 'down',
        httpStatus: null,
        latencyMs: null,
        checkedAt: '2026-12-27T22:55:00.000Z',
        error: 'Délai dépassé (10 s)',
      },
    ],
  });
});

test('les documents journalier et horaire portent leur schéma', () => {
  assert.deepEqual(buildDailyDocument({ a: {} }, TZ), {
    schemaVersion: 1,
    timezone: TZ,
    applications: { a: {} },
  });
  assert.deepEqual(buildHourlyDocument('2026-12', { a: {} }, TZ), {
    schemaVersion: 1,
    timezone: TZ,
    month: '2026-12',
    applications: { a: {} },
  });
});
