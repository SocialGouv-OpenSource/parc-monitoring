/**
 * Lecture et validation de la configuration et de la liste des applications.
 */

import fs from 'node:fs/promises';
import { normalizeExpectedStatus } from './ping.mjs';
import { assertTimeZone } from './time.mjs';

export const DEFAULT_CONFIG = Object.freeze({
  timezone: 'Europe/Paris',
  intervalMinutes: 5,
  timeoutMs: 10000,
  maxConcurrency: 8,
  retentionDays: 400,
});

export async function readJsonFile(filePath, label) {
  let raw;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    throw new Error(`Impossible de lire ${label} (${filePath}) : ${error.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`${label} (${filePath}) n'est pas un JSON valide : ${error.message}`);
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function validateConfig(input) {
  if (!isPlainObject(input)) throw new Error('config.json : objet JSON attendu');
  const config = { ...DEFAULT_CONFIG, ...input };

  assertTimeZone(config.timezone);

  const integerInRange = (name, min, max) => {
    const value = config[name];
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(`config.json : "${name}" doit être un entier entre ${min} et ${max}`);
    }
  };
  integerInRange('intervalMinutes', 1, 1440);
  integerInRange('timeoutMs', 500, 60000);
  integerInRange('maxConcurrency', 1, 32);
  integerInRange('retentionDays', 7, 3650);

  if (config.userAgent !== undefined && (typeof config.userAgent !== 'string' || !config.userAgent.trim())) {
    throw new Error('config.json : "userAgent" doit être une chaîne non vide');
  }
  return config;
}

export function validateTargets(input) {
  const list = Array.isArray(input) ? input : input?.applications;
  if (!Array.isArray(list)) {
    throw new Error('targets.json : propriété "applications" (tableau) attendue');
  }
  if (list.length === 0) {
    throw new Error('targets.json : ajoutez au moins une application dans "applications"');
  }

  const seen = new Set();
  return list.map((entry, index) => {
    const label = `applications[${index}]`;
    if (!isPlainObject(entry)) throw new Error(`${label} : objet attendu`);

    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) {
      throw new Error(
        `${label}.id invalide (${JSON.stringify(entry.id)}) : minuscules, chiffres, "-" et "_" uniquement`,
      );
    }
    if (seen.has(id)) throw new Error(`targets.json : identifiant en double "${id}"`);
    seen.add(id);

    if (typeof entry.name !== 'string' || entry.name.trim() === '') {
      throw new Error(`${label}.name doit être une chaîne non vide`);
    }

    let url;
    try {
      url = new URL(entry.url);
    } catch {
      throw new Error(`${label}.url invalide : ${JSON.stringify(entry.url)}`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(`${label}.url doit commencer par http:// ou https://`);
    }
    if (url.username || url.password) {
      throw new Error(`${label}.url ne doit pas contenir d'identifiants (dépôt public)`);
    }

    const expectedStatus = normalizeExpectedStatus(entry.expectedStatus, {
      label: `${label}.expectedStatus`,
    });

    return { id, name: entry.name.trim(), url: url.href, expectedStatus };
  });
}
