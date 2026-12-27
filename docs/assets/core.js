/**
 * Logique pure du tableau de bord (aucun accès au DOM) : dates, agrégats de
 * disponibilité, niveaux de couleur, géométrie du calendrier « façon GitHub ».
 * Ce module est aussi importé par les tests Node.
 */

export const DAY_MS = 86_400_000;

export const MONTHS_SHORT = [
  'janv.',
  'févr.',
  'mars',
  'avr.',
  'mai',
  'juin',
  'juil.',
  'août',
  'sept.',
  'oct.',
  'nov.',
  'déc.',
];

const dateKeyPattern = /^(\d{4})-(\d{2})-(\d{2})$/;
const hourKeyPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})$/;

/** Convertit une clé `YYYY-MM-DD` en Date UTC à minuit. */
export function parseDateKey(key) {
  const match = dateKeyPattern.exec(key ?? '');
  if (!match) throw new Error(`Clé de date invalide : ${key}`);
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== key) {
    throw new Error(`Clé de date invalide : ${key}`);
  }
  return date;
}

function keyFromUTC(date) {
  return date.toISOString().slice(0, 10);
}

/** Décale une clé de jour de `delta` jours. */
export function addDays(dateKey, delta) {
  const date = parseDateKey(dateKey);
  date.setUTCDate(date.getUTCDate() + delta);
  return keyFromUTC(date);
}

/** Les `count` derniers jours (clé la plus ancienne d'abord), `endKey` inclus. */
export function lastNDates(endKey, count) {
  const dates = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) dates.push(addDays(endKey, -offset));
  return dates;
}

const zonedFormatters = new Map();

function zonedFormatter(timeZone) {
  let formatter = zonedFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    });
    zonedFormatters.set(timeZone, formatter);
  }
  return formatter;
}

function zonedParts(date, timeZone) {
  const parts = {};
  for (const { type, value } of zonedFormatter(timeZone).formatToParts(date)) parts[type] = value;
  if (parts.hour === '24') parts.hour = '00';
  return parts;
}

/** Clé `YYYY-MM-DD` d'un instant dans le fuseau configuré. */
export function zonedDateKey(date, timeZone) {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${p.month}-${p.day}`;
}

/** Clé `YYYY-MM-DDTHH` d'un instant dans le fuseau configuré. */
export function zonedHourKey(date, timeZone) {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${p.month}-${p.day}T${p.hour}`;
}

/** Décale une clé d'heure `YYYY-MM-DDTHH` de `delta` heures (heures « murales »). */
export function shiftHourKey(hourKey, delta) {
  const match = hourKeyPattern.exec(hourKey ?? '');
  if (!match) throw new Error(`Clé d'heure invalide : ${hourKey}`);
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4])),
  );
  date.setUTCHours(date.getUTCHours() + delta);
  return date.toISOString().slice(0, 13);
}

/** Les `count` dernières heures (la plus ancienne d'abord), `endHourKey` inclus. */
export function lastNHourKeys(endHourKey, count) {
  const keys = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    keys.push(shiftHourKey(endHourKey, -offset));
  }
  return keys;
}

/** « 27 déc. » à partir d'une clé de jour. */
export function formatDayShort(dateKey) {
  const date = parseDateKey(dateKey);
  return `${date.getUTCDate()} ${MONTHS_SHORT[date.getUTCMonth()]}`;
}

const longDateFormatter = new Intl.DateTimeFormat('fr-FR', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

/** « dimanche 27 décembre 2026 » à partir d'une clé de jour. */
export function formatLongDate(dateKey) {
  return longDateFormatter.format(parseDateKey(dateKey));
}

/**
 * Agrège des buckets `{up, down, latencySum, latencyCount, latencyMax}`.
 * `uptime` vaut null quand aucune vérification n'est disponible.
 */
export function aggregateBuckets(buckets) {
  let up = 0;
  let down = 0;
  let latencySum = 0;
  let latencyCount = 0;
  let latencyMax = 0;
  for (const bucket of buckets) {
    if (!bucket) continue;
    up += Number(bucket.up) || 0;
    down += Number(bucket.down) || 0;
    latencySum += Number(bucket.latencySum) || 0;
    latencyCount += Number(bucket.latencyCount) || 0;
    latencyMax = Math.max(latencyMax, Number(bucket.latencyMax) || 0);
  }
  const total = up + down;
  return {
    up,
    down,
    total,
    uptime: total > 0 ? (up / total) * 100 : null,
    latencySum,
    latencyCount,
    latencyMax,
    latencyAvg: latencyCount > 0 ? latencySum / latencyCount : null,
  };
}

export function bucketStats(bucket) {
  return aggregateBuckets([bucket]);
}

/**
 * Niveau de couleur d'une disponibilité (0 à 4), comme les cases GitHub :
 * 0 = aucune donnée (gris), 1 = < 95 % (rouge), 2 = 95–99 % (orange),
 * 3 = 99–100 % (vert clair), 4 = 100 % (vert foncé).
 */
export function availabilityLevel(stats) {
  if (!stats || !stats.total) return 0;
  if (stats.down === 0) return 4;
  if (stats.uptime >= 99) return 3;
  if (stats.uptime >= 95) return 2;
  return 1;
}

const percentFormatter = new Intl.NumberFormat('fr-FR', {
  maximumFractionDigits: 2,
  minimumFractionDigits: 0,
});

/** « 99,98 % » ; renvoie « – » si la valeur est absente. */
export function formatPercent(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '–';
  return `${percentFormatter.format(value)} %`;
}

const integerFormatter = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });

/** « 142 ms » (arrondi à l'entier). */
export function formatMs(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '–';
  return `${integerFormatter.format(Math.round(value))} ms`;
}

/**
 * Série horaire de latence à partir des buckets d'une application.
 * Chaque entrée vaut `{hourKey, avgMs, maxMs, count}` ou null si aucune mesure.
 */
export function buildHourlySeries(hourKeys, getBucket) {
  return hourKeys.map((hourKey) => {
    const bucket = getBucket(hourKey);
    if (!bucket || !bucket.latencyCount) return null;
    return {
      hourKey,
      avgMs: bucket.latencySum / bucket.latencyCount,
      maxMs: bucket.latencyMax,
      count: bucket.latencyCount,
    };
  });
}

/**
 * Échelle « ronde » pour un axe Y à 4 intervalles.
 * Renvoie le pas et la valeur maximale (pas × 4).
 */
export function niceAxis(maxValue) {
  if (!Number.isFinite(maxValue) || maxValue <= 0) return { step: 1, max: 4 };
  const raw = maxValue / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const normalized = raw / magnitude;
  const steps = [1, 2, 2.5, 3, 4, 5, 6, 8, 10];
  const step = (steps.find((candidate) => normalized <= candidate + 1e-9) ?? 10) * magnitude;
  return { step, max: step * 4 };
}

/**
 * Construit la grille du calendrier « contributions » : colonnes de semaines
 * commençant le lundi, 7 lignes (lun. → dim.), jusqu'à `endKey` inclus.
 *
 * `cells` est en ordre colonne par ligne (prêt pour `grid-auto-flow: column`)
 * et contient `{dateKey, column, row}` ou null pour les jours futurs.
 */
export function buildCalendar(endKey, totalDays = 365) {
  const end = parseDateKey(endKey);
  const first = new Date(end);
  first.setUTCDate(first.getUTCDate() - (totalDays - 1));

  const mondayOffset = (first.getUTCDay() + 6) % 7; // lundi = 0 … dimanche = 6
  const gridStart = new Date(first);
  gridStart.setUTCDate(gridStart.getUTCDate() - mondayOffset);

  const totalCells = Math.round((end - gridStart) / DAY_MS) + 1;
  const columns = Math.ceil(totalCells / 7);
  const cells = [];
  const rawLabels = [];
  let lastLabeledMonth = -1;

  const addLabel = (column, date) => {
    const month = date.getUTCMonth();
    if (month !== lastLabeledMonth) {
      rawLabels.push({ column, label: MONTHS_SHORT[month] });
      lastLabeledMonth = month;
    }
  };

  for (let column = 0; column < columns; column += 1) {
    let firstOfMonth = null;
    for (let row = 0; row < 7; row += 1) {
      const date = new Date(gridStart);
      date.setUTCDate(date.getUTCDate() + column * 7 + row);
      if (date > end) {
        cells.push(null);
        continue;
      }
      cells.push({ dateKey: keyFromUTC(date), column, row });
      if (date.getUTCDate() === 1) firstOfMonth = date;
    }
    if (column === 0) addLabel(0, gridStart);
    if (firstOfMonth) addLabel(column, firstOfMonth);
  }

  // Évite que le libellé du tout premier mois chevauche celui du mois suivant.
  const labels = rawLabels.filter(
    (label, index) => index === rawLabels.length - 1 || rawLabels[index + 1].column - label.column >= 2,
  );

  return { columns, rows: 7, cells, labels, startKey: keyFromUTC(gridStart), endKey };
}
