/**
 * Utilitaires de date/heure sans dépendance.
 * Les clés de jour (`YYYY-MM-DD`) et d'heure (`YYYY-MM-DDTHH`) sont exprimées
 * dans le fuseau horaire configuré (Europe/Paris par défaut).
 */

const formatters = new Map();

function formatterFor(timeZone) {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

export function assertTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || timeZone.trim() === '') {
    throw new Error('timezone doit être une chaîne non vide (ex. "Europe/Paris")');
  }
  try {
    formatterFor(timeZone).format(new Date(0));
  } catch {
    throw new Error(`Fuseau horaire invalide : "${timeZone}"`);
  }
  return timeZone;
}

function zonedParts(date, timeZone) {
  const parts = {};
  for (const { type, value } of formatterFor(timeZone).formatToParts(date)) {
    parts[type] = value;
  }
  if (parts.hour === '24') parts.hour = '00';
  return parts;
}

/** Clé de jour locale `YYYY-MM-DD` pour un instant donné. */
export function localDateKey(date, timeZone) {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${p.month}-${p.day}`;
}

/** Clé d'heure locale `YYYY-MM-DDTHH` pour un instant donné. */
export function localHourKey(date, timeZone) {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${p.month}-${p.day}T${p.hour}`;
}

/** Décale une clé de jour calendaire de `days` jours. */
export function addDaysToKey(dateKey, days) {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) throw new Error(`Clé de date invalide : ${dateKey}`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
