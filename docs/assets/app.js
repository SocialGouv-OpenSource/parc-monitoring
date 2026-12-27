/**
 * Tableau de bord du parc applicatif.
 * Lit les données publiées sur la branche `data` du dépôt (fichiers JSON) et
 * les affiche : état courant, disponibilité 90 jours, heatmap 12 mois, latence.
 */

import {
  aggregateBuckets,
  availabilityLevel,
  buildHourlySeries,
  formatDayShort,
  formatLongDate,
  formatMs,
  formatPercent,
  lastNDates,
  lastNHourKeys,
  zonedDateKey,
  zonedHourKey,
} from './core.js';
import { initTooltips, renderHeatmap, renderLatencyChart } from './charts.js';

const REFRESH_INTERVAL_MS = 60_000;
const CLOCK_TICK_MS = 15_000;
const APP_ID_PATTERN = /^#\/app\/([a-z0-9][a-z0-9_-]{0,63})$/;

const ICONS = {
  external:
    '<svg class="icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M6.5 3.5H3.8A1.3 1.3 0 0 0 2.5 4.8v7.4a1.3 1.3 0 0 0 1.3 1.3h7.4a1.3 1.3 0 0 0 1.3-1.3V9.5"/><path d="M9.5 2.5h4v4"/><path d="M13.5 2.5 7.5 8.5"/></svg>',
  close:
    '<svg class="icon" width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/></svg>',
  chevron:
    '<svg class="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M6 3.5 10.5 8 6 12.5"/></svg>',
  sun:
    '<svg class="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="3"/><path d="M8 1.2v1.6M8 13.2v1.6M1.2 8h1.6M13.2 8h1.6M3.2 3.2l1.1 1.1M11.7 11.7l1.1 1.1M12.8 3.2l-1.1 1.1M4.3 11.7l-1.1 1.1"/></svg>',
  moon:
    '<svg class="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M13.5 9.4A5.8 5.8 0 0 1 6.6 2.5a5.8 5.8 0 1 0 6.9 6.9Z"/></svg>',
  info:
    '<svg class="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="6.2"/><path d="M8 7.2v3.6M8 5v.2"/></svg>',
  warning:
    '<svg class="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 2.2 14.3 13H1.7L8 2.2Z"/><path d="M8 6.2v3.2M8 11.4v.2"/></svg>',
  error:
    '<svg class="icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="6.2"/><path d="M5.7 5.7l4.6 4.6M10.3 5.7l-4.6 4.6"/></svg>',
};

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ESCAPES[character]);
}

function $(selector, root = document) {
  return root.querySelector(selector);
}

/**
 * URL de base des données JSON.
 * - `docs/config.js` peut forcer une URL (`dataBaseUrl`), utile pour un domaine personnalisé.
 * - Sur GitHub Pages (`*.github.io`), on déduit propriétaire/dépôt de l'URL de la page.
 * - En local, `npm run preview` sert les données sous `/data`.
 */
function resolveDataBase() {
  const configured = window.PARC_MONITORING?.dataBaseUrl;
  if (typeof configured === 'string' && configured.trim() !== '') {
    return configured.trim().replace(/\/+$/, '');
  }
  const host = window.location.hostname;
  const githubPages = /^([a-z0-9-]+)\.github\.io$/i.exec(host);
  if (githubPages) {
    const owner = githubPages[1];
    const repo = window.location.pathname.split('/').filter(Boolean)[0] ?? `${owner}.github.io`;
    return `https://raw.githubusercontent.com/${owner}/${repo}/data`;
  }
  return '/data';
}

const state = {
  dataBase: resolveDataBase(),
  status: null,
  daily: null,
  hourly: {},
  hourlyError: null,
  loading: true,
  fetching: false,
  waiting: false,
  error: null,
  openAppId: null,
  theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
};

let hideTooltip = () => {};

// ---------------------------------------------------------------------------
// Formatage / calculs d'affichage
// ---------------------------------------------------------------------------

function getTimeZone() {
  return state.status?.timezone || state.daily?.timezone || 'Europe/Paris';
}

function getIntervalMinutes() {
  return state.status?.intervalMinutes || 5;
}

function relativeTime(iso, now = new Date()) {
  const timestamp = new Date(iso).getTime();
  if (!Number.isFinite(timestamp)) return 'à une date inconnue';
  const diffSeconds = Math.max(0, Math.round((now.getTime() - timestamp) / 1000));
  if (diffSeconds < 10) return "à l'instant";
  if (diffSeconds < 60) return `il y a ${diffSeconds} s`;
  const minutes = Math.floor(diffSeconds / 60);
  if (minutes < 60) return `il y a ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours < 24) {
    return remainingMinutes > 0
      ? `il y a ${hours} h ${String(remainingMinutes).padStart(2, '0')}`
      : `il y a ${hours} h`;
  }
  const days = Math.floor(hours / 24);
  return `il y a ${days} j`;
}

function formatFullDate(date, timeZone) {
  try {
    return new Intl.DateTimeFormat('fr-FR', {
      timeZone,
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

function displayUrl(url) {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === '/' ? '' : parsed.pathname;
    return `${parsed.host}${path}${parsed.search}`;
  } catch {
    return url;
  }
}

function isStale(generatedAt) {
  const timestamp = new Date(generatedAt).getTime();
  if (!Number.isFinite(timestamp)) return true;
  const maxAgeMs = Math.max(getIntervalMinutes() * 3, 15) * 60_000;
  return Date.now() - timestamp > maxAgeMs;
}

function getApp(id) {
  return state.status?.applications?.find((app) => app.id === id) ?? null;
}

function appIdFromHash() {
  const match = APP_ID_PATTERN.exec(window.location.hash);
  return match ? match[1] : null;
}

function currentHourKeys(now = new Date()) {
  return lastNHourKeys(zonedHourKey(now, getTimeZone()), 24);
}

function hourlyMonthsNeeded(now = new Date()) {
  const hours = currentHourKeys(now);
  return new Set([hours[0].slice(0, 7), hours[hours.length - 1].slice(0, 7)]);
}

function isHourlyReady(now = new Date()) {
  return [...hourlyMonthsNeeded(now)].every((month) => state.hourly[month] !== undefined);
}

/** Statistiques et séries d'une application pour les fenêtres affichées. */
function appView(appId, now = new Date()) {
  const timezone = getTimeZone();
  const today = zonedDateKey(now, timezone);
  const dailyApp = state.daily?.applications?.[appId] ?? {};
  const getBucket = (hourKey) => state.hourly[hourKey.slice(0, 7)]?.[appId]?.[hourKey];
  const hours = currentHourKeys(now);
  const windowStats = (days) =>
    aggregateBuckets(lastNDates(today, days).map((dateKey) => dailyApp[dateKey]));

  return {
    timezone,
    today,
    dailyApp,
    hours,
    series: buildHourlySeries(hours, getBucket),
    h24: aggregateBuckets(hours.map(getBucket)),
    d7: windowStats(7),
    d30: windowStats(30),
    d90: windowStats(90),
    windowDays: lastNDates(today, 90),
  };
}

// ---------------------------------------------------------------------------
// Chargement des données
// ---------------------------------------------------------------------------

async function fetchJson(relativePath) {
  const url = `${state.dataBase}/${relativePath}?t=${Date.now()}`;
  let response;
  try {
    response = await fetch(url, { cache: 'no-store', headers: { accept: 'application/json' } });
  } catch (error) {
    throw new Error(`chargement de ${relativePath} impossible (${error.message || 'erreur réseau'})`);
  }
  if (response.status === 404) return { missing: true, data: null };
  if (!response.ok) throw new Error(`chargement de ${relativePath} impossible (HTTP ${response.status})`);
  try {
    return { missing: false, data: await response.json() };
  } catch {
    throw new Error(`${relativePath} n’est pas un JSON valide`);
  }
}

/**
 * (Re)charge les fichiers horaires nécessaires aux dernières 24 heures.
 * Les mois déjà en cache restent affichés pendant le rechargement (pas de
 * clignotement), et sont remplacés seulement quand la réponse arrive.
 */
async function refreshHourlyForCurrentWindow() {
  state.hourlyError = null;
  for (const month of hourlyMonthsNeeded()) {
    try {
      const result = await fetchJson(`hourly/${month}.json`);
      state.hourly[month] = result.data?.applications ?? {};
    } catch (error) {
      state.hourlyError = error.message || String(error);
    }
  }
}

function setRefreshButton(spinning) {
  const button = $('#refresh-btn');
  if (!button) return;
  button.classList.toggle('spinning', spinning);
  button.disabled = spinning;
  button.setAttribute('aria-busy', String(spinning));
}

async function loadAll() {
  if (state.fetching) return;
  state.fetching = true;
  setRefreshButton(true);
  try {
    const statusResult = await fetchJson('status.json');
    if (statusResult.missing || !statusResult.data) {
      state.status = null;
      state.daily = null;
      state.hourly = {};
      state.waiting = true;
    } else {
      const dailyResult = await fetchJson('daily.json');
      state.status = statusResult.data;
      state.daily = dailyResult.missing ? null : dailyResult.data;
      state.hourlyError = null;
      state.waiting = false;
    }
    state.error = null;
  } catch (error) {
    state.error = error.message || String(error);
  }
  state.loading = false;
  state.fetching = false;
  setRefreshButton(false);
  render();

  const dialog = $('#detail-dialog');
  if (state.openAppId) {
    if (dialog.open) {
      const appId = state.openAppId;
      refreshHourlyForCurrentWindow().then(() => {
        if (state.openAppId === appId) renderDetail();
      });
    } else if (!getApp(state.openAppId)) {
      state.openAppId = null;
    }
  } else {
    const hashId = appIdFromHash();
    if (hashId) {
      if (getApp(hashId)) openApp(hashId, { syncHash: false });
      else window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }
}

// ---------------------------------------------------------------------------
// Rendu : en-tête, bannière, héros
// ---------------------------------------------------------------------------

function renderFreshness() {
  const element = $('#freshness');
  if (!element) return;
  element.classList.remove('is-fresh', 'is-stale', 'is-loading');
  const status = state.status;
  if (!status) {
    element.classList.add('is-loading');
    element.innerHTML = `<span class="pulse-dot" aria-hidden="true"></span><span>${state.error ? 'Données indisponibles' : state.waiting ? 'En attente des premières données' : 'Chargement…'}</span>`;
    element.removeAttribute('title');
    return;
  }
  const generatedAt = new Date(status.generatedAt);
  const stale = isStale(status.generatedAt);
  element.classList.add(stale ? 'is-stale' : 'is-fresh');
  const relative = relativeTime(status.generatedAt);
  element.innerHTML = `<span class="pulse-dot" aria-hidden="true"></span><span class="freshness-text"><span class="freshness-prefix">Mis à jour </span>${escapeHtml(relative)}</span>`;
  element.setAttribute('aria-label', `Mis à jour ${relative}`);
  element.title = `Dernière vérification : ${formatFullDate(generatedAt, getTimeZone())}`;
}

function renderBanner() {
  const banner = $('#banner');
  let info = null;
  if (state.error) {
    info = {
      type: 'error',
      text: `Impossible de récupérer les données : ${state.error}.${state.status ? ' Les dernières données connues sont affichées ci-dessous.' : ''}`,
    };
  } else if (state.waiting) {
    info = {
      type: 'info',
      text: "Aucune donnée n’a encore été publiée. Le premier passage du pipeline prend quelques secondes ; cette page se mettra à jour automatiquement.",
    };
  } else if (state.status && isStale(state.status.generatedAt)) {
    info = {
      type: 'warning',
      text: `Les données semblent anciennes : la dernière vérification a eu lieu ${relativeTime(state.status.generatedAt)}. Le pipeline planifié est peut-être retardé ou interrompu (voir l’onglet Actions du dépôt).`,
    };
  }
  if (!info) {
    banner.hidden = true;
    banner.innerHTML = '';
    return;
  }
  const icon = info.type === 'error' ? ICONS.error : info.type === 'warning' ? ICONS.warning : ICONS.info;
  banner.hidden = false;
  banner.className = `banner banner-${info.type}`;
  banner.innerHTML = `${icon}<p>${escapeHtml(info.text)}</p>`;
}

function setHeroStats(total, up, down) {
  const set = (id, value, tone) => {
    const element = $(id);
    if (!element) return;
    element.textContent = value;
    element.classList.remove('tone-up', 'tone-down', 'tone-muted');
    if (tone) element.classList.add(`tone-${tone}`);
  };
  if (total === null) {
    set('#stat-total', '—', 'muted');
    set('#stat-up', '—', 'muted');
    set('#stat-down', '—', 'muted');
    return;
  }
  set('#stat-total', String(total), 'neutral');
  set('#stat-up', String(up), up > 0 ? 'up' : 'muted');
  set('#stat-down', String(down), down > 0 ? 'down' : 'muted');
}

function renderHero() {
  const hero = $('#hero');
  const title = $('#hero-title');
  const subtitle = $('#hero-subtitle');
  hero.classList.remove('is-up', 'is-down', 'is-loading', 'is-waiting');

  if (state.loading && !state.status) {
    hero.classList.add('is-loading');
    title.textContent = 'Chargement des données…';
    subtitle.textContent = 'Récupération de l’état du parc applicatif.';
    setHeroStats(null);
    return;
  }
  if (!state.status) {
    hero.classList.add('is-waiting');
    title.textContent = state.error ? 'Données momentanément indisponibles' : 'En attente des premières données';
    subtitle.textContent = state.error
      ? 'La page réessaiera automatiquement dans quelques instants.'
      : 'Le premier passage du pipeline n’a pas encore publié de résultat.';
    setHeroStats(null);
    return;
  }

  const apps = state.status.applications ?? [];
  const up = apps.filter((app) => app.status === 'up').length;
  const down = apps.length - up;
  const plural = apps.length > 1 ? 's' : '';
  hero.classList.add(down === 0 ? 'is-up' : 'is-down');
  if (down === 0) {
    title.textContent = apps.length === 1 ? 'Le service est opérationnel' : 'Tous les services sont opérationnels';
    subtitle.textContent = `${apps.length} application${plural} vérifiée${plural} toutes les ${getIntervalMinutes()} minutes.`;
  } else {
    title.textContent = down === 1 ? '1 service indisponible' : `${down} services indisponibles`;
    subtitle.textContent = `${up} sur ${apps.length} application${plural} répond${up > 1 ? 'ent' : 't'} normalement.`;
  }
  setHeroStats(apps.length, up, down);
}

// ---------------------------------------------------------------------------
// Rendu : heatmap globale et liste des applications
// ---------------------------------------------------------------------------

function legendHtml() {
  return [
    ['level-0', 'Aucune donnée'],
    ['level-1', '< 95 %'],
    ['level-2', '95–99 %'],
    ['level-3', '99–100 %'],
    ['level-4', '100 %'],
  ]
    .map(([level, label]) => `<span class="legend-item"><span class="legend-swatch ${level}"></span>${escapeHtml(label)}</span>`)
    .join('');
}

function renderGlobalHeatmap() {
  const container = $('#global-heatmap');
  if (!state.daily?.applications || Object.keys(state.daily.applications).length === 0) {
    const message =
      state.loading && !state.status
        ? 'Chargement de l’historique…'
        : state.waiting
          ? 'Le premier relevé sera affiché ici dès que le pipeline aura publié ses données.'
          : 'Historique indisponible pour le moment.';
    container.innerHTML = `<p class="chart-empty">${escapeHtml(message)}</p>`;
    return;
  }
  const today = zonedDateKey(new Date(), getTimeZone());
  const apps = Object.values(state.daily.applications);
  renderHeatmap(container, {
    endKey: today,
    totalDays: 365,
    getStats: (dateKey) => aggregateBuckets(apps.map((days) => days?.[dateKey])),
    label: 'Disponibilité globale du parc, jour par jour sur les 12 derniers mois',
  });
}

function barsHtml(days, dailyApp) {
  return days
    .map((dateKey, index) => {
      const stats = aggregateBuckets([dailyApp?.[dateKey]]);
      const level = availabilityLevel(stats);
      const isCurrentDay = index === days.length - 1;
      let tip = `${formatLongDate(dateKey)}${isCurrentDay ? ' (en cours)' : ''}`;
      tip +=
        stats.total > 0
          ? `\nDisponibilité : ${formatPercent(stats.uptime)} (${stats.up}/${stats.total} vérifications)`
          : '\nAucune donnée';
      return `<div class="bar level-${level}" data-tip="${escapeHtml(tip)}" aria-hidden="true"></div>`;
    })
    .join('');
}

function barsLabel(stats) {
  return stats.total > 0
    ? `Disponibilité quotidienne sur les 90 derniers jours : ${formatPercent(stats.uptime)}`
    : 'Disponibilité quotidienne sur les 90 derniers jours : aucune donnée';
}

function appCardHtml(app, view, now) {
  const isUp = app.status === 'up';
  const statusLabel = isUp ? 'Opérationnel' : 'Indisponible';
  return `<article class="app-card ${isUp ? 'is-up' : 'is-down'}" data-app-id="${escapeHtml(app.id)}">
    <div class="app-summary">
      <div class="app-identity">
        <div class="app-title-row">
          <span class="status-dot ${isUp ? 'up' : 'down'}" aria-hidden="true"></span>
          <button type="button" class="app-name" aria-label="Voir le détail de ${escapeHtml(app.name)}">${escapeHtml(app.name)}</button>
          <a class="app-link" href="${escapeHtml(app.url)}" target="_blank" rel="noopener noreferrer" title="Ouvrir le site" aria-label="Ouvrir ${escapeHtml(app.name)} dans un nouvel onglet">${ICONS.external}</a>
        </div>
        <p class="app-host">${escapeHtml(displayUrl(app.url))}</p>
      </div>
      <div class="app-summary-right">
        <span class="badge ${isUp ? 'up' : 'down'}"><span class="badge-dot" aria-hidden="true"></span>${statusLabel}</span>
        <span class="card-chevron" aria-hidden="true">${ICONS.chevron}</span>
      </div>
    </div>
    <dl class="app-metrics">
      <div><dt>Code HTTP</dt><dd>${app.httpStatus !== null && app.httpStatus !== undefined ? escapeHtml(app.httpStatus) : '—'}</dd></div>
      <div><dt>Latence</dt><dd>${app.latencyMs !== null && app.latencyMs !== undefined ? escapeHtml(formatMs(app.latencyMs)) : '—'}</dd></div>
      <div><dt>Dernière vérification</dt><dd>${escapeHtml(relativeTime(app.checkedAt, now))}</dd></div>
    </dl>
    ${!isUp && app.error ? `<p class="app-error">${escapeHtml(app.error)}</p>` : ''}
    <div class="app-history">
      <div class="history-head">
        <span class="history-label">Disponibilité sur 90 jours</span>
        <span class="history-value">${view.d90.total > 0 ? escapeHtml(formatPercent(view.d90.uptime)) : '<span class="muted">Pas encore d’historique</span>'}</span>
      </div>
      <div class="bars" role="img" aria-label="${escapeHtml(barsLabel(view.d90))}">${barsHtml(view.windowDays, view.dailyApp)}</div>
      <div class="bars-axis"><span>${formatDayShort(view.windowDays[0])}</span><span>Aujourd’hui</span></div>
    </div>
  </article>`;
}

function skeletonHtml() {
  return Array.from(
    { length: 2 },
    () => `<div class="app-card skeleton-card" aria-hidden="true">
      <div class="skeleton skeleton-title"></div>
      <div class="skeleton skeleton-line"></div>
      <div class="skeleton skeleton-bars"></div>
    </div>`,
  ).join('');
}

function renderAppList() {
  const list = $('#app-list');
  const count = $('#apps-count');

  if (state.loading && !state.status) {
    count.textContent = '';
    list.innerHTML = skeletonHtml();
    return;
  }
  if (!state.status) {
    count.textContent = '';
    list.innerHTML = `<div class="empty-state">
      <div class="empty-icon" aria-hidden="true">${ICONS.info}</div>
      <h3>Aucune application à afficher pour le moment</h3>
      <p>Les résultats apparaîtront ici dès que le pipeline aura publié son premier instantané.</p>
    </div>`;
    return;
  }
  const apps = state.status.applications ?? [];
  count.textContent = `${apps.length} application${apps.length > 1 ? 's' : ''} surveillée${apps.length > 1 ? 's' : ''}`;
  if (apps.length === 0) {
    list.innerHTML = `<div class="empty-state">
      <div class="empty-icon" aria-hidden="true">${ICONS.info}</div>
      <h3>Aucune application configurée</h3>
      <p>Ajoutez des applications dans <code>targets.json</code> pour commencer la surveillance.</p>
    </div>`;
    return;
  }
  const now = new Date();
  list.innerHTML = apps.map((app) => appCardHtml(app, appView(app.id, now), now)).join('');
}

// ---------------------------------------------------------------------------
// Rendu : détail d'une application
// ---------------------------------------------------------------------------

function statCard(label, stats, { pending = false, error = null } = {}) {
  let value = '–';
  let detail = 'Pas encore de données';
  if (pending) {
    value = '…';
    detail = 'Chargement…';
  } else if (stats.total > 0) {
    value = formatPercent(stats.uptime);
    detail = `${stats.up} / ${stats.total} vérifications`;
  } else if (error) {
    detail = 'Historique horaire indisponible';
  }
  let tone = 'muted';
  if (stats.total > 0) {
    tone = stats.uptime >= 99 ? 'up' : stats.uptime >= 95 ? 'warn' : 'down';
  }
  return `<div class="stat-card tone-${tone}">
    <span class="stat-label">${escapeHtml(label)}</span>
    <span class="stat-value">${escapeHtml(value)}</span>
    <span class="stat-detail">${escapeHtml(detail)}</span>
  </div>`;
}

function renderDetail() {
  const app = getApp(state.openAppId);
  if (!app) return;
  const dialog = $('#detail-dialog');
  // Un rafraîchissement automatique ne doit pas faire remonter le défilement.
  const previousScrollTop = dialog.open ? dialog.scrollTop : 0;
  const content = $('#detail-content');
  const now = new Date();
  const view = appView(app.id, now);
  const isUp = app.status === 'up';
  const hourlyReady = isHourlyReady(now);

  content.innerHTML = `<header class="detail-header">
      <div class="detail-heading">
        <div class="detail-title-row">
          <span class="status-dot ${isUp ? 'up' : 'down'}" aria-hidden="true"></span>
          <h2 id="detail-title">${escapeHtml(app.name)}</h2>
          <a class="app-link" href="${escapeHtml(app.url)}" target="_blank" rel="noopener noreferrer" title="Ouvrir le site" aria-label="Ouvrir ${escapeHtml(app.name)} dans un nouvel onglet">${ICONS.external}</a>
        </div>
        <p class="detail-url">${escapeHtml(displayUrl(app.url))}</p>
      </div>
      <div class="detail-header-right">
        <span class="badge ${isUp ? 'up' : 'down'}"><span class="badge-dot" aria-hidden="true"></span>${isUp ? 'Opérationnel' : 'Indisponible'}</span>
        <button type="button" class="icon-btn" id="detail-close" aria-label="Fermer le détail">${ICONS.close}</button>
      </div>
    </header>
    ${!isUp && app.error ? `<div class="detail-error">${ICONS.warning}<p><strong>Dernière erreur :</strong> ${escapeHtml(app.error)}</p></div>` : ''}
    <div class="detail-metrics">
      <span>Code HTTP <strong>${app.httpStatus !== null && app.httpStatus !== undefined ? escapeHtml(app.httpStatus) : '—'}</strong></span>
      <span>Latence <strong>${app.latencyMs !== null && app.latencyMs !== undefined ? escapeHtml(formatMs(app.latencyMs)) : '—'}</strong></span>
      <span>Dernière vérification <strong>${escapeHtml(relativeTime(app.checkedAt, now))}</strong></span>
    </div>
    <div class="stat-grid">
      ${statCard('Disponibilité 24 h', view.h24, { pending: !hourlyReady && !state.hourlyError, error: state.hourlyError })}
      ${statCard('Disponibilité 7 jours', view.d7)}
      ${statCard('Disponibilité 30 jours', view.d30)}
      ${statCard('Disponibilité 90 jours', view.d90)}
    </div>
    <section class="detail-panel" aria-labelledby="detail-bars-title">
      <div class="panel-head">
        <h3 id="detail-bars-title">Disponibilité sur 90 jours</h3>
        <span class="panel-value">${view.d90.total > 0 ? escapeHtml(formatPercent(view.d90.uptime)) : '–'}</span>
      </div>
      <div class="bars bars-large" role="img" aria-label="${escapeHtml(barsLabel(view.d90))}">${barsHtml(view.windowDays, view.dailyApp)}</div>
      <div class="bars-axis"><span>${formatDayShort(view.windowDays[0])}</span><span>Aujourd’hui</span></div>
    </section>
    <section class="detail-panel" aria-labelledby="detail-latency-title">
      <div class="panel-head">
        <h3 id="detail-latency-title">Latence moyenne sur 24 h</h3>
        <span class="panel-hint">Heure par heure</span>
      </div>
      <div id="detail-latency" class="latency-chart"></div>
    </section>
    <section class="detail-panel" aria-labelledby="detail-heatmap-title">
      <div class="panel-head panel-head-wrap">
        <h3 id="detail-heatmap-title">Historique sur 12 mois</h3>
        <div class="legend">${legendHtml()}</div>
      </div>
      <div id="detail-heatmap" class="heatmap-container"></div>
    </section>
    <p class="detail-meta">Dernière vérification : ${escapeHtml(formatFullDate(new Date(app.checkedAt), view.timezone))} · Vérifications toutes les ${getIntervalMinutes()} minutes · Les heures sont affichées dans le fuseau ${escapeHtml(view.timezone)}.</p>`;

  const latencyContainer = $('#detail-latency', content);
  if (!hourlyReady) {
    latencyContainer.innerHTML = `<p class="chart-empty">${state.hourlyError ? `Historique horaire indisponible (${escapeHtml(state.hourlyError)}).` : 'Chargement de l’historique horaire…'}</p>`;
  } else {
    renderLatencyChart(latencyContainer, view.series);
  }

  renderHeatmap($('#detail-heatmap', content), {
    endKey: view.today,
    totalDays: 365,
    getStats: (dateKey) => aggregateBuckets([view.dailyApp[dateKey]]),
    label: `Disponibilité de ${app.name}, jour par jour sur les 12 derniers mois`,
  });
  $('#detail-close', content)?.addEventListener('click', () => closeDetail());
  if (dialog.open) dialog.scrollTop = previousScrollTop;
}

// ---------------------------------------------------------------------------
// Ouverture / fermeture du détail et navigation par ancre
// ---------------------------------------------------------------------------

/** Remet l'état de l'interface à plat après fermeture du détail. */
function resetDetailState() {
  state.openAppId = null;
  document.body.classList.remove('dialog-open');
  hideTooltip();
}

/**
 * Ferme le détail et nettoie immédiatement l'état (classe du body, ancre).
 * Le nettoyage est aussi fait dans l'événement `close` (fermeture native par
 * Échap), mais on ne dépend pas de lui : lors d'un retour navigateur,
 * Chrome peut ne pas émettre `close` après un `dialog.close()` programmatique.
 */
function closeDetail() {
  const dialog = $('#detail-dialog');
  if (dialog.open) dialog.close();
  resetDetailState();
  if (window.location.hash) {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
}

async function openApp(id, { syncHash = true } = {}) {
  const app = getApp(id);
  if (!app) return;
  const previousAppId = state.openAppId;
  state.openAppId = id;
  if (syncHash) {
    const target = `#/app/${id}`;
    if (window.location.hash !== target) window.location.hash = target;
  }
  hideTooltip();
  const dialog = $('#detail-dialog');
  if (!dialog.open) dialog.showModal();
  document.body.classList.add('dialog-open');
  // Ouverture d'une autre application (navigation par ancre) : on repart du haut.
  if (previousAppId !== id) dialog.scrollTop = 0;
  // Rendu après affichage : le graphique de latence mesure la largeur réelle du conteneur.
  renderDetail();

  // L'historique horaire (latence, 24 h) est chargé à la demande.
  if (!isHourlyReady()) {
    await refreshHourlyForCurrentWindow();
    if (state.openAppId === id) renderDetail();
  }
}

function render() {
  hideTooltip();
  renderFreshness();
  renderBanner();
  renderHero();
  renderGlobalHeatmap();
  renderAppList();
  const dialog = $('#detail-dialog');
  if (state.openAppId && dialog.open) renderDetail();
}

// ---------------------------------------------------------------------------
// Thème clair / sombre
// ---------------------------------------------------------------------------

function initTheme() {
  const button = $('#theme-toggle');
  if (!button) return;
  const apply = (theme) => {
    state.theme = theme;
    document.documentElement.dataset.theme = theme;
    button.innerHTML = theme === 'dark' ? ICONS.sun : ICONS.moon;
    const label = theme === 'dark' ? 'Passer en thème clair' : 'Passer en thème sombre';
    button.setAttribute('aria-label', label);
    button.title = label;
  };
  apply(state.theme);
  button.addEventListener('click', () => {
    const next = state.theme === 'dark' ? 'light' : 'dark';
    apply(next);
    try {
      window.localStorage.setItem('parc-theme', next);
    } catch {
      /* stockage indisponible : le thème reste appliqué pour la session */
    }
  });
}

// ---------------------------------------------------------------------------
// Démarrage
// ---------------------------------------------------------------------------

function init() {
  hideTooltip = initTooltips($('#tooltip'));
  initTheme();
  $('#global-legend').innerHTML = legendHtml();

  $('#refresh-btn').addEventListener('click', () => {
    if (!state.fetching) loadAll();
  });

  $('#app-list').addEventListener('click', (event) => {
    if (event.target.closest('a')) return;
    const card = event.target.closest('.app-card[data-app-id]');
    if (card) openApp(card.dataset.appId);
  });

  const dialog = $('#detail-dialog');
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) closeDetail();
  });
  dialog.addEventListener('close', () => {
    resetDetailState();
    if (window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  });

  window.addEventListener('hashchange', () => {
    const id = appIdFromHash();
    if (!id) {
      if (dialog.open || state.openAppId) closeDetail();
      return;
    }
    if (!getApp(id)) {
      closeDetail();
      return;
    }
    if (state.openAppId !== id) openApp(id, { syncHash: false });
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !state.fetching) loadAll();
  });

  window.setInterval(() => {
    if (!state.fetching) loadAll();
  }, REFRESH_INTERVAL_MS);

  // Réadapte la courbe de latence (viewBox calculé sur la largeur réelle) au redimensionnement.
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      const dialog = $('#detail-dialog');
      if (state.openAppId && dialog.open) renderDetail();
    }, 180);
  });

  // Horloge légère : met à jour « il y a X min » sans reconstruire la page.
  window.setInterval(() => {
    renderFreshness();
    renderBanner();
  }, CLOCK_TICK_MS);

  render();
  loadAll();
}

init();
