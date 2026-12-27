/**
 * Agrégation de l'historique.
 *
 * - `dailyApps`  : { [appId]: { "YYYY-MM-DD": bucketJour } }
 * - `hourlyByMonth`: { "YYYY-MM": { [appId]: { "YYYY-MM-DDTHH": bucketHeure } } }
 *
 * Un bucket contient le nombre de vérifications up/down et les statistiques de
 * latence (somme, nombre de mesures, maximum). Les clés sont dans le fuseau
 * horaire configuré.
 */

import { addDaysToKey, localDateKey, localHourKey } from './time.mjs';

export const SCHEMA_VERSION = 1;

export function createEmptyBucket() {
  return { up: 0, down: 0, latencySum: 0, latencyCount: 0, latencyMax: 0 };
}

/** Ajoute un résultat de ping dans un bucket (le crée au besoin). */
export function addToBucket(container, appId, key, result) {
  if (!container[appId]) container[appId] = {};
  const bucket = (container[appId][key] ??= createEmptyBucket());
  if (result.status === 'up') bucket.up += 1;
  else if (result.status === 'down') bucket.down += 1;
  else throw new Error(`Statut inattendu pour ${appId} : ${result.status}`);

  if (typeof result.latencyMs === 'number' && Number.isFinite(result.latencyMs)) {
    bucket.latencySum += result.latencyMs;
    bucket.latencyCount += 1;
    if (result.latencyMs > bucket.latencyMax) bucket.latencyMax = result.latencyMs;
  }
  return bucket;
}

/**
 * Met à jour l'historique journalier et horaire avec les résultats d'un passage.
 * Mute `dailyApps` et `hourlyByMonth`, puis renvoie l'instant de référence.
 */
export function updateHistory(dailyApps, hourlyByMonth, results, timezone) {
  for (const result of results) {
    const checkedAt = new Date(result.checkedAt);
    if (Number.isNaN(checkedAt.getTime())) {
      throw new Error(`Date de vérification invalide pour ${result.id} : ${result.checkedAt}`);
    }
    const dayKey = localDateKey(checkedAt, timezone);
    const hourKey = localHourKey(checkedAt, timezone);
    const monthKey = hourKey.slice(0, 7);

    addToBucket(dailyApps, result.id, dayKey, result);
    if (!hourlyByMonth[monthKey]) hourlyByMonth[monthKey] = {};
    addToBucket(hourlyByMonth[monthKey], result.id, hourKey, result);
  }
  return { dailyApps, hourlyByMonth };
}

/** Clé de date la plus ancienne conservée (incluse). */
export function retentionCutoff(now, timezone, retentionDays) {
  const todayKey = localDateKey(now, timezone);
  return addDaysToKey(todayKey, -(retentionDays - 1));
}

/** Supprime les buckets antérieurs à `cutoffDateKey` (mutation). */
export function pruneHistory(dailyApps, hourlyByMonth, cutoffDateKey) {
  for (const [appId, days] of Object.entries(dailyApps)) {
    for (const dayKey of Object.keys(days)) {
      if (dayKey < cutoffDateKey) delete days[dayKey];
    }
    if (Object.keys(days).length === 0) delete dailyApps[appId];
  }
  for (const [monthKey, apps] of Object.entries(hourlyByMonth)) {
    for (const [appId, hours] of Object.entries(apps)) {
      for (const hourKey of Object.keys(hours)) {
        if (hourKey.slice(0, 10) < cutoffDateKey) delete hours[hourKey];
      }
      if (Object.keys(hours).length === 0) delete apps[appId];
    }
    if (Object.keys(apps).length === 0) delete hourlyByMonth[monthKey];
  }
}

/** Construit l'instantané `status.json` publié pour le tableau de bord. */
export function buildStatus(results, { generatedAt, timezone, intervalMinutes }) {
  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt,
    timezone,
    intervalMinutes,
    applications: results.map((result) => ({
      id: result.id,
      name: result.name,
      url: result.url,
      status: result.status,
      httpStatus: result.httpStatus ?? null,
      latencyMs: result.latencyMs ?? null,
      checkedAt: result.checkedAt,
      error: result.error ?? null,
    })),
  };
}

export function buildDailyDocument(dailyApps, timezone) {
  return { schemaVersion: SCHEMA_VERSION, timezone, applications: dailyApps };
}

export function buildHourlyDocument(month, apps, timezone) {
  return { schemaVersion: SCHEMA_VERSION, timezone, month, applications: apps };
}
