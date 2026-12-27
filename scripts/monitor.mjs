#!/usr/bin/env node
/**
 * Point d'entrée du pipeline : lit la liste d'applications, vérifie chaque URL,
 * met à jour l'instantané et l'historique dans un dossier de sortie.
 *
 *   node scripts/monitor.mjs --targets targets.json --config config.json \
 *     --history snapshot --out out
 *
 * Le dossier `--history` est la copie locale de la branche `data` (lecture seule).
 * Le dossier `--out` est entièrement régénéré : c'est le futur contenu de la branche.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readJsonFile, validateConfig, validateTargets } from './lib/config.mjs';
import { pingApplication } from './lib/ping.mjs';
import {
  SCHEMA_VERSION,
  buildDailyDocument,
  buildHourlyDocument,
  buildStatus,
  pruneHistory,
  retentionCutoff,
  updateHistory,
} from './lib/history.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

const HELP = `Usage : node scripts/monitor.mjs [options]

Options :
  --targets <fichier>   Liste des applications (défaut : targets.json)
  --config <fichier>    Réglages du pipeline (défaut : config.json)
  --history <dossier>   Copie locale de la branche data (défaut : snapshot)
  --out <dossier>       Dossier de sortie régénéré (défaut : out)
  --help                Affiche cette aide
`;

export function parseArgs(argv) {
  const options = {
    targets: path.join(REPO_ROOT, 'targets.json'),
    config: path.join(REPO_ROOT, 'config.json'),
    history: path.join(REPO_ROOT, 'snapshot'),
    out: path.join(REPO_ROOT, 'out'),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    const match = /^--(targets|config|history|out)(?:=(.*))?$/.exec(arg);
    if (!match) throw new Error(`Option inconnue : ${arg}`);
    const value = match[2] ?? argv[++i];
    if (!value) throw new Error(`Valeur manquante pour --${match[1]}`);
    options[match[1]] = path.resolve(value);
  }
  return options;
}

async function readHistory(historyDir) {
  const dailyApps = {};
  const hourly = {};

  let dailyRaw;
  try {
    dailyRaw = JSON.parse(await fs.readFile(path.join(historyDir, 'daily.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw new Error(`Historique journalier illisible (daily.json) : ${error.message}`);
    }
  }
  if (dailyRaw !== undefined) {
    if (!dailyRaw?.applications || typeof dailyRaw.applications !== 'object') {
      throw new Error('Historique journalier (daily.json) : format inattendu');
    }
    Object.assign(dailyApps, dailyRaw.applications);
  }

  let files = [];
  try {
    files = (await fs.readdir(path.join(historyDir, 'hourly'))).filter((name) =>
      /^\d{4}-\d{2}\.json$/.test(name),
    );
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  for (const file of files.sort()) {
    const monthKey = file.slice(0, 7);
    let parsed;
    try {
      parsed = JSON.parse(await fs.readFile(path.join(historyDir, 'hourly', file), 'utf8'));
    } catch (error) {
      throw new Error(`Historique horaire illisible (hourly/${file}) : ${error.message}`);
    }
    if (!parsed?.applications || typeof parsed.applications !== 'object') {
      throw new Error(`Historique horaire (hourly/${file}) : format inattendu`);
    }
    hourly[monthKey] = parsed.applications;
  }
  return { dailyApps, hourly };
}

/** Exécute une fonction sur chaque élément avec au plus `limit` tâches simultanées. */
export async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index], index);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => run());
  await Promise.all(workers);
  return results;
}

function isSameOrInside(candidate, directory) {
  const relative = path.relative(candidate, directory);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function assertSafeOutputDirectory(outDir, historyDir) {
  const resolvedOut = path.resolve(outDir);
  const resolvedHistory = path.resolve(historyDir);
  if (resolvedOut === path.parse(resolvedOut).root) {
    throw new Error('refus d’utiliser la racine du système comme dossier de sortie');
  }
  // Le dossier de sortie est effacé avant écriture : il ne doit contenir ni
  // l'historique d'entrée, ni le dépôt lui-même.
  if (isSameOrInside(resolvedOut, resolvedHistory) || isSameOrInside(resolvedOut, REPO_ROOT)) {
    throw new Error(
      `le dossier de sortie (${resolvedOut}) ne doit pas contenir l'historique ni le dépôt ; choisissez un dossier dédié (ex. out)`,
    );
  }
  // Le dossier de sortie est effacé avant écriture : protège aussi les sources
  // du dépôt contre une erreur de manipulation (--out docs, --out config.json…).
  const protectedDirs = ['.git', '.github', 'docs', 'scripts', 'test', 'node_modules'].map(
    (name) => path.join(REPO_ROOT, name),
  );
  const protectedFiles = [
    '.gitignore',
    'README.md',
    'config.json',
    'package.json',
    'targets.json',
  ].map((name) => path.join(REPO_ROOT, name));
  if (
    protectedDirs.some(
      (directory) => isSameOrInside(resolvedOut, directory) || isSameOrInside(directory, resolvedOut),
    ) ||
    protectedFiles.some((file) => resolvedOut === file || isSameOrInside(resolvedOut, file))
  ) {
    throw new Error(
      `le dossier de sortie (${resolvedOut}) ne doit pas contenir l'historique ni le dépôt, ni écraser un fichier ou dossier source ; choisissez un dossier dédié (ex. out)`,
    );
  }
}

async function writeJson(filePath, value, { pretty = false } = {}) {
  const content = pretty ? `${JSON.stringify(value, null, 2)}\n` : JSON.stringify(value);
  await fs.writeFile(filePath, content, 'utf8');
}

function logResult(result, timeoutMs) {
  const icon = result.status === 'up' ? '✓' : '✗';
  const details =
    result.status === 'up'
      ? `HTTP ${result.httpStatus} · ${result.latencyMs} ms`
      : result.httpStatus !== null
        ? `HTTP ${result.httpStatus} · ${result.latencyMs} ms · ${result.error}`
        : result.error ?? `échec (timeout ${timeoutMs} ms)`;
  console.log(`${icon} ${result.name} — ${result.status.toUpperCase()} — ${details}`);
}

/**
 * Cœur du pipeline, sans git : lit les entrées, pingue, écrit les sorties.
 */
export async function runMonitor({ targetsPath, configPath, historyDir, outDir }) {
  const config = validateConfig(await readJsonFile(configPath, 'config.json'));
  const targets = validateTargets(await readJsonFile(targetsPath, 'targets.json'));
  assertSafeOutputDirectory(outDir, historyDir);

  const { dailyApps, hourly } = await readHistory(historyDir);

  const userAgent =
    config.userAgent ??
    `parc-monitoring/1.0${process.env.GITHUB_REPOSITORY ? ` (+https://github.com/${process.env.GITHUB_REPOSITORY})` : ''}`;

  const results = await mapWithConcurrency(targets, config.maxConcurrency, (app) =>
    pingApplication(app, { timeoutMs: config.timeoutMs, userAgent }),
  );

  const generatedAt = new Date().toISOString();
  const now = new Date(generatedAt);
  updateHistory(dailyApps, hourly, results, config.timezone);
  pruneHistory(dailyApps, hourly, retentionCutoff(now, config.timezone, config.retentionDays));

  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(path.join(outDir, 'hourly'), { recursive: true });

  const status = buildStatus(results, {
    generatedAt,
    timezone: config.timezone,
    intervalMinutes: config.intervalMinutes,
  });
  await writeJson(path.join(outDir, 'status.json'), status, { pretty: true });
  await writeJson(path.join(outDir, 'daily.json'), buildDailyDocument(dailyApps, config.timezone));
  for (const [monthKey, apps] of Object.entries(hourly)) {
    await writeJson(
      path.join(outDir, 'hourly', `${monthKey}.json`),
      buildHourlyDocument(monthKey, apps, config.timezone),
    );
  }

  console.log(`Parc monitoring — ${results.length} application(s) vérifiée(s) — ${generatedAt}`);
  for (const result of results) logResult(result, config.timeoutMs);

  return { status, dailyApps, hourly, schemaVersion: SCHEMA_VERSION };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(HELP);
    return;
  }
  await runMonitor({
    targetsPath: options.targets,
    configPath: options.config,
    historyDir: options.history,
    outDir: options.out,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`Erreur : ${error.message}`);
    process.exitCode = 1;
  });
}
