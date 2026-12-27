import test from 'node:test';
import assert from 'node:assert/strict';
import { addDaysToKey, assertTimeZone, localDateKey, localHourKey } from '../scripts/lib/time.mjs';

test('les clés de date et d’heure sont converties dans le fuseau configuré', () => {
  // 23 h 30 UTC le 27 décembre = 00 h 30 le 28 décembre à Paris (UTC+1).
  const winter = new Date('2026-12-27T23:30:00.000Z');
  assert.equal(localDateKey(winter, 'Europe/Paris'), '2026-12-28');
  assert.equal(localHourKey(winter, 'Europe/Paris'), '2026-12-28T00');
  assert.equal(localDateKey(winter, 'UTC'), '2026-12-27');
  assert.equal(localHourKey(winter, 'UTC'), '2026-12-27T23');

  // 22 h 30 UTC en été = 00 h 30 le lendemain à Paris (UTC+2).
  const summer = new Date('2026-07-15T22:30:00.000Z');
  assert.equal(localDateKey(summer, 'Europe/Paris'), '2026-07-16');
  assert.equal(localHourKey(summer, 'Europe/Paris'), '2026-07-16T00');
});

test('la clé d’heure gère le passage à l’heure d’été', () => {
  // Le 29 mars 2026, Paris passe de 01:59 à 03:00 (UTC+1 → UTC+2).
  assert.equal(localHourKey(new Date('2026-03-29T00:30:00.000Z'), 'Europe/Paris'), '2026-03-29T01');
  assert.equal(localHourKey(new Date('2026-03-29T01:30:00.000Z'), 'Europe/Paris'), '2026-03-29T03');
});

test('addDaysToKey franchit mois, années et années bissextiles', () => {
  assert.equal(addDaysToKey('2026-12-31', 1), '2027-01-01');
  assert.equal(addDaysToKey('2027-01-01', -1), '2026-12-31');
  assert.equal(addDaysToKey('2028-02-28', 1), '2028-02-29');
  assert.equal(addDaysToKey('2026-03-01', -1), '2026-02-28');
});

test('assertTimeZone refuse un fuseau invalide', () => {
  assert.equal(assertTimeZone('Europe/Paris'), 'Europe/Paris');
  assert.throws(() => assertTimeZone('Mars/Olympus'), /Fuseau horaire invalide/);
  assert.throws(() => assertTimeZone(''), /timezone/);
});
