/**
 * Vérification d'une URL : un GET HTTP suivi, sans lire le corps de la réponse.
 * « up »   = une réponse HTTP a été reçue et son code est attendu.
 * « down » = code inattendu, erreur réseau, DNS, TLS ou délai dépassé.
 */

export const DEFAULT_EXPECTED_STATUS = Object.freeze({ min: 200, max: 399 });

function isHttpStatus(value) {
  return Number.isInteger(value) && value >= 100 && value <= 599;
}

/**
 * Normalise la configuration `expectedStatus` d'une application.
 * Formes acceptées : absente (200–399), `{ "min": 200, "max": 399 }` ou `[200, 301, 302]`.
 */
export function normalizeExpectedStatus(value, { label = 'expectedStatus' } = {}) {
  if (value === undefined || value === null) return { ...DEFAULT_EXPECTED_STATUS };
  if (Array.isArray(value)) {
    if (value.length === 0 || !value.every(isHttpStatus)) {
      throw new Error(`${label} : tableau de codes HTTP attendu (entiers de 100 à 599)`);
    }
    return { values: [...new Set(value)].sort((a, b) => a - b) };
  }
  if (
    typeof value === 'object' &&
    isHttpStatus(value.min) &&
    isHttpStatus(value.max) &&
    value.min <= value.max
  ) {
    return { min: value.min, max: value.max };
  }
  throw new Error(`${label} : utiliser { "min": 200, "max": 399 } ou [200, 301, 302]`);
}

export function isExpectedStatus(status, expectation = DEFAULT_EXPECTED_STATUS) {
  if (expectation.values) return expectation.values.includes(status);
  return status >= expectation.min && status <= expectation.max;
}

export function describeExpectation(expectation = DEFAULT_EXPECTED_STATUS) {
  if (expectation.values) return expectation.values.join(', ');
  return `${expectation.min}–${expectation.max}`;
}

function formatDuration(ms) {
  return ms >= 1000 && ms % 1000 === 0 ? `${ms / 1000} s` : `${ms} ms`;
}

const NETWORK_ERROR_LABELS = {
  ENOTFOUND: 'Nom de domaine introuvable (ENOTFOUND)',
  EAI_AGAIN: 'Résolution DNS temporairement indisponible (EAI_AGAIN)',
  ECONNREFUSED: 'Connexion refusée (ECONNREFUSED)',
  ECONNRESET: 'Connexion réinitialisée (ECONNRESET)',
  ETIMEDOUT: 'Délai de connexion dépassé (ETIMEDOUT)',
  EHOSTUNREACH: 'Hôte injoignable (EHOSTUNREACH)',
  ENETUNREACH: 'Réseau injoignable (ENETUNREACH)',
  EPIPE: 'Connexion interrompue (EPIPE)',
  UND_ERR_CONNECT_TIMEOUT: 'Délai de connexion dépassé',
  UND_ERR_HEADERS_TIMEOUT: 'Délai dépassé en attente des en-têtes HTTP',
  UND_ERR_SOCKET: 'Connexion interrompue',
  UND_ERR_CLOSED: 'Connexion fermée prématurément',
};

const TLS_ERROR_PATTERN =
  /^(CERT_|ERR_TLS_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|ERR_SSL_|HOSTNAME_MISMATCH)/;

/** Transforme une erreur `fetch` en message court et lisible pour le tableau de bord. */
export function describeNetworkError(error, timeoutMs = 10000) {
  const name = error?.name ?? '';
  if (name === 'TimeoutError' || name === 'AbortError') {
    return `Délai dépassé (${formatDuration(timeoutMs)})`;
  }
  const cause = error?.cause;
  const code = cause?.code ?? error?.code;
  if (typeof code === 'string') {
    if (NETWORK_ERROR_LABELS[code]) return NETWORK_ERROR_LABELS[code];
    if (TLS_ERROR_PATTERN.test(code)) return `Erreur de certificat ou de chiffrement TLS (${code})`;
    if (code.startsWith('UND_ERR_')) return `Erreur réseau (${code})`;
    return `Erreur réseau (${code})`;
  }
  const raw = cause?.message || error?.message || 'Erreur inconnue';
  return String(raw).replace(/\s+/g, ' ').slice(0, 160);
}

const ACCEPT_HEADER = 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8';

/**
 * Vérifie une application. Ne rejette jamais : renvoie toujours un résultat
 * (`status: "up" | "down"`) exploitable pour l'instantané et l'historique.
 *
 * @param {{id: string, name: string, url: string, expectedStatus?: object}} app
 * @param {{timeoutMs?: number, userAgent?: string, fetchImpl?: typeof fetch}} [options]
 */
export async function pingApplication(app, options = {}) {
  const {
    timeoutMs = 10000,
    userAgent = 'parc-monitoring/1.0',
    fetchImpl = fetch,
  } = options;
  const expectation = app.expectedStatus ?? DEFAULT_EXPECTED_STATUS;
  const checkedAt = new Date().toISOString();
  const startedAt = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const base = { id: app.id, name: app.name, url: app.url, checkedAt };

  let response;
  try {
    response = await fetchImpl(app.url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': userAgent,
        accept: ACCEPT_HEADER,
        'accept-language': 'fr-FR,fr;q=0.9,en;q=0.8',
        'cache-control': 'no-cache',
      },
    });
  } catch (error) {
    clearTimeout(timer);
    return {
      ...base,
      status: 'down',
      httpStatus: null,
      latencyMs: null,
      error: describeNetworkError(error, timeoutMs),
    };
  }
  clearTimeout(timer);

  const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
  const httpStatus = response.status;
  // On ne télécharge pas la page : seuls les en-têtes nous intéressent.
  try {
    await response.body?.cancel();
  } catch {
    /* corps déjà consommé/fermé : sans importance */
  }

  if (isExpectedStatus(httpStatus, expectation)) {
    return { ...base, status: 'up', httpStatus, latencyMs, error: null };
  }
  return {
    ...base,
    status: 'down',
    httpStatus,
    latencyMs,
    error: `Statut HTTP ${httpStatus} inattendu (attendu : ${describeExpectation(expectation)})`,
  };
}
