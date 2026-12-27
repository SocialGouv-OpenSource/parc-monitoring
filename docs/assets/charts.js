/**
 * Rendu des graphiques (DOM/SVG natif, aucune dépendance) :
 * - heatmap « façon GitHub » ;
 * - barres de disponibilité quotidiennes ;
 * - courbe de latence horaire ;
 * - infobulles personnalisées.
 */

import {
  MONTHS_SHORT,
  availabilityLevel,
  buildCalendar,
  formatLongDate,
  formatMs,
  formatPercent,
  niceAxis,
  parseDateKey,
} from './core.js';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function escapeAttr(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function dayTooltip(dateKey, stats) {
  const dateLabel = formatLongDate(dateKey);
  if (!stats || !stats.total) return `${dateLabel}\nAucune donnée`;
  return `${dateLabel}\nDisponibilité : ${formatPercent(stats.uptime)} (${stats.up}/${stats.total} vérifications)`;
}

/**
 * Calendrier de disponibilité.
 * @param {HTMLElement} container
 * @param {{endKey: string, totalDays?: number, getStats: (dateKey: string) => object|null, label?: string}} options
 */
export function renderHeatmap(container, { endKey, totalDays = 365, getStats, label }) {
  const calendar = buildCalendar(endKey, totalDays);
  const root = el('div', 'cal');

  const months = el('div', 'cal-months');
  months.style.gridTemplateColumns = `repeat(${calendar.columns}, var(--cal-cell))`;
  months.setAttribute('aria-hidden', 'true');
  for (const month of calendar.labels) {
    const span = el('span', 'cal-month', month.label);
    span.style.gridColumnStart = String(month.column + 1);
    months.append(span);
  }

  const body = el('div', 'cal-body');
  const dayLabels = el('div', 'cal-days');
  dayLabels.setAttribute('aria-hidden', 'true');
  const visibleDays = { 0: 'lun.', 2: 'mer.', 4: 'ven.' };
  for (let row = 0; row < 7; row += 1) {
    dayLabels.append(el('span', 'cal-day', visibleDays[row] ?? ''));
  }

  const grid = el('div', 'cal-grid');
  grid.style.gridTemplateColumns = `repeat(${calendar.columns}, var(--cal-cell))`;
  grid.setAttribute('role', 'img');
  grid.setAttribute(
    'aria-label',
    label ?? 'Disponibilité jour par jour sur les 12 derniers mois',
  );

  for (const cell of calendar.cells) {
    if (!cell) {
      const blank = el('div', 'cal-cell cal-blank');
      blank.setAttribute('aria-hidden', 'true');
      grid.append(blank);
      continue;
    }
    const stats = getStats(cell.dateKey);
    const level = availabilityLevel(stats);
    const node = el('div', `cal-cell level-${level}`);
    node.dataset.tip = dayTooltip(cell.dateKey, stats);
    node.setAttribute('aria-hidden', 'true');
    grid.append(node);
  }

  body.append(dayLabels, grid);
  root.append(months, body);
  container.replaceChildren(root);
}

function round(value) {
  return Math.round(value * 100) / 100;
}

function formatTick(value, step) {
  const decimals = step < 1 ? 2 : step % 1 !== 0 ? 1 : 0;
  return new Intl.NumberFormat('fr-FR', { maximumFractionDigits: decimals }).format(value);
}

/**
 * Courbe de latence moyenne horaire.
 * @param {HTMLElement} container
 * @param {Array<{hourKey: string, avgMs: number, maxMs: number, count: number}|null>} series
 */
export function renderLatencyChart(container, series) {
  const valid = [];
  series.forEach((point, index) => {
    if (point) valid.push({ ...point, index });
  });

  if (valid.length === 0) {
    container.replaceChildren(
      el('p', 'chart-empty', 'Pas encore de mesure de latence sur les dernières 24 heures.'),
    );
    return;
  }

  // Le viewBox épouse la largeur réelle du conteneur : les textes gardent leur
  // taille (11 px) et restent lisibles sur mobile, sans mise à l'échelle.
  const measuredWidth = container.clientWidth || 760;
  const compact = measuredWidth < 480;
  const width = Math.max(260, Math.round(measuredWidth));
  const height = compact ? 212 : 250;
  const margin = compact
    ? { top: 12, right: 10, bottom: 28, left: 48 }
    : { top: 14, right: 16, bottom: 32, left: 68 };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  const count = series.length;
  const axis = niceAxis(Math.max(...valid.map((point) => point.avgMs)));
  const xFor = (index) =>
    margin.left + (count <= 1 ? plotWidth / 2 : (index / (count - 1)) * plotWidth);
  const yFor = (value) => margin.top + plotHeight - (value / axis.max) * plotHeight;
  const baseline = margin.top + plotHeight;

  const gridParts = [];
  for (let tick = 0; tick <= 4; tick += 1) {
    const value = axis.step * tick;
    const y = round(yFor(value));
    gridParts.push(
      `<line class="grid-line" x1="${margin.left}" x2="${width - margin.right}" y1="${y}" y2="${y}"/>`,
      `<text class="axis-label y-label" x="${margin.left - (compact ? 7 : 10)}" y="${y + 4}" text-anchor="end">${formatTick(value, axis.step)} ms</text>`,
    );
  }

  let linePath = '';
  let areaPath = '';
  if (valid.length >= 2) {
    const coords = valid.map((point) => [round(xFor(point.index)), round(yFor(point.avgMs))]);
    linePath = `<path class="line" d="M ${coords.map(([x, y]) => `${x} ${y}`).join(' L ')}"/>`;
    areaPath = `<path class="area" d="M ${coords[0][0]} ${baseline} L ${coords
      .map(([x, y]) => `${x} ${y}`)
      .join(' L ')} L ${coords[coords.length - 1][0]} ${baseline} Z"/>`;
  }

  const dots = valid
    .map((point) => {
      const x = round(xFor(point.index));
      const y = round(yFor(point.avgMs));
      const dateKey = point.hourKey.slice(0, 10);
      const hour = point.hourKey.slice(11, 13);
      const tip = `${formatLongDate(dateKey)} à ${hour} h\nLatence moyenne : ${formatMs(point.avgMs)} (max. ${formatMs(point.maxMs)})\n${point.count} mesure${point.count > 1 ? 's' : ''} sur l’heure`;
      return `<circle class="dot" cx="${x}" cy="${y}" r="2.8"/><circle class="hit" cx="${x}" cy="${y}" r="10" data-tip="${escapeAttr(tip)}"/>`;
    })
    .join('');

  const labelIndexes = new Set(
    count <= 1
      ? [0]
      : compact
        ? [0, Math.round((count - 1) * 0.5), count - 1]
        : [0, Math.round((count - 1) * 0.25), Math.round((count - 1) * 0.5), Math.round((count - 1) * 0.75), count - 1],
  );
  let previousDateKey = null;
  const xLabels = [...labelIndexes]
    .sort((a, b) => a - b)
    .map((index) => {
      const point = series[index];
      if (!point) return '';
      const dateKey = point.hourKey.slice(0, 10);
      const hourLabel = `${point.hourKey.slice(11, 13)} h`;
      const date = parseDateKey(dateKey);
      const label =
        previousDateKey === null || previousDateKey !== dateKey
          ? `${date.getUTCDate()} ${MONTHS_SHORT[date.getUTCMonth()]} ${hourLabel}`
          : hourLabel;
      previousDateKey = dateKey;
      const x = round(xFor(index));
      const anchor = index === 0 ? 'start' : index === count - 1 ? 'end' : 'middle';
      return `<text class="axis-label" x="${x}" y="${height - (compact ? 7 : 8)}" text-anchor="${anchor}">${label}</text>`;
    })
    .join('');

  const svg = [
    `<svg class="latency-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Latence moyenne des réponses, heure par heure, sur les dernières 24 heures">`,
    '<defs><linearGradient id="latency-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" class="grad-top"/><stop offset="100%" class="grad-bottom"/></linearGradient></defs>',
    `<g class="grid">${gridParts.join('')}</g>`,
    areaPath,
    linePath,
    `<g class="dots">${dots}</g>`,
    `<g class="x-labels">${xLabels}</g>`,
    '</svg>',
  ].join('');

  container.innerHTML = svg;
}

/**
 * Infobulles pour tous les éléments portant un attribut `data-tip`.
 * Retourne une fonction `hide()` pour les masquer lors d'un re-rendu.
 */
export function initTooltips(tooltip) {
  let current = null;

  const position = (target) => {
    const rect = target.getBoundingClientRect();
    const tipRect = tooltip.getBoundingClientRect();
    const margin = 8;
    let left = rect.left + rect.width / 2 - tipRect.width / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - tipRect.width - margin));
    let top = rect.top - tipRect.height - 8;
    if (top < margin) top = rect.bottom + 8;
    tooltip.style.left = `${Math.round(left)}px`;
    tooltip.style.top = `${Math.round(top)}px`;
  };

  const show = (target) => {
    const text = target.getAttribute('data-tip');
    if (!text) return;
    current = target;
    tooltip.textContent = text;
    tooltip.hidden = false;
    position(target);
  };

  const hide = () => {
    current = null;
    tooltip.hidden = true;
  };

  document.addEventListener('pointerover', (event) => {
    const target = event.target instanceof Element ? event.target.closest('[data-tip]') : null;
    if (!target) {
      hide();
      return;
    }
    if (target !== current) show(target);
  });
  document.addEventListener('pointerleave', hide);
  window.addEventListener('scroll', hide, true);
  window.addEventListener('resize', hide);
  document.addEventListener('pointerdown', hide);
  return hide;
}
