import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { mapWithConcurrency, parseArgs, runMonitor } from '../scripts/monitor.mjs';
import { validateConfig, validateTargets } from '../scripts/lib/config.mjs';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MONITOR = path.join(ROOT, 'scripts', 'monitor.mjs');

let server;
let baseUrl;

test.before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/ok') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
    } else if (req.url === '/panne') {
      res.writeHead(503, { 'content-type': 'text/plain' });
      res.end('indisponible');
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function tempDir(prefix = 'parc-monitoring-test-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

test('validateTargets accepte la configuration fournie et rejette les erreurs', () => {
  const targets = validateTargets({
    applications: [
      { id: 'egapro', name: 'EGAPRO', url: 'https://egapro.travail.gouv.fr/' },
      { id: 'auth', name: 'Auth', url: 'https://exemple.gouv.fr/auth', expectedStatus: [200, 401] },
    ],
  });
  assert.equal(targets.length, 2);
  assert.equal(targets[0].expectedStatus.min, 200);
  assert.equal(targets[0].expectedStatus.max, 399);
  assert.deepEqual(targets[1].expectedStatus, { values: [200, 401] });

  assert.throws(() => validateTargets({}), /propriété "applications"/);
  assert.throws(() => validateTargets({ applications: [] }), /au moins une application/);
  assert.throws(
    () => validateTargets({ applications: [{ id: 'A Maj', name: 'x', url: 'https://a.fr' }] }),
    /id invalide/,
  );
  assert.throws(
    () =>
      validateTargets({
        applications: [
          { id: 'a', name: 'A', url: 'https://a.fr' },
          { id: 'a', name: 'B', url: 'https://b.fr' },
        ],
      }),
    /identifiant en double/,
  );
  assert.throws(
    () => validateTargets({ applications: [{ id: 'a', name: '', url: 'https://a.fr' }] }),
    /name/,
  );
  assert.throws(
    () => validateTargets({ applications: [{ id: 'a', name: 'A', url: 'ftp://a.fr' }] }),
    /http:\/\/ ou https:\/\//,
  );
  assert.throws(
    () => validateTargets({ applications: [{ id: 'a', name: 'A', url: 'https://user:pass@a.fr' }] }),
    /identifiants/,
  );
  assert.throws(
    () => validateTargets({ applications: [{ id: 'a', name: 'A', url: 'pas une url' }] }),
    /url invalide/,
  );
});

test('validateConfig applique les valeurs par défaut et rejette les valeurs hors bornes', () => {
  const config = validateConfig({});
  assert.equal(config.timezone, 'Europe/Paris');
  assert.equal(config.intervalMinutes, 5);
  assert.equal(config.timeoutMs, 10000);
  assert.equal(config.retentionDays, 400);
  assert.throws(() => validateConfig({ timeoutMs: 10 }), /timeoutMs/);
  assert.throws(() => validateConfig({ timezone: 'Inexistant/Test' }), /Fuseau horaire invalide/);
  assert.throws(() => validateConfig({ maxConcurrency: 0 }), /maxConcurrency/);
  assert.throws(() => validateConfig([]), /objet JSON/);
});

test('parseArgs lit les options et refuse les inconnues', () => {
  const options = parseArgs(['--targets', 'a.json', '--out=resultat', '--out', 'x']);
  assert.equal(options.targets, path.resolve('a.json'));
  assert.equal(options.out, path.resolve('x'));
  assert.deepEqual(parseArgs(['--help']), { help: true });
  assert.throws(() => parseArgs(['--bidule']), /Option inconnue/);
  assert.throws(() => parseArgs(['--out']), /Valeur manquante/);
});

test('mapWithConcurrency respecte la limite et conserve l’ordre', async () => {
  let active = 0;
  let peak = 0;
  const items = Array.from({ length: 12 }, (_, i) => i);
  const results = await mapWithConcurrency(items, 3, async (item) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5 + (item % 3)));
    active -= 1;
    return item * 2;
  });
  assert.deepEqual(results, items.map((item) => item * 2));
  assert.ok(peak <= 3, `pic de concurrence inattendu : ${peak}`);
});

test('le CLI produit status.json, daily.json et hourly/YYY-MM.json puis accumule l’historique', async () => {
  const workspace = await tempDir();
  const targetsPath = path.join(workspace, 'targets.json');
  const configPath = path.join(workspace, 'config.json');
  await fs.writeFile(
    targetsPath,
    JSON.stringify({
      applications: [
        { id: 'egapro', name: 'EGAPRO', url: `${baseUrl}/ok` },
        { id: 'panne', name: 'En panne', url: `${baseUrl}/panne` },
      ],
    }),
  );
  await fs.writeFile(
    configPath,
    JSON.stringify({ timezone: 'Europe/Paris', timeoutMs: 2000, maxConcurrency: 4, retentionDays: 30 }),
  );

  const historyDir = path.join(workspace, 'snapshot');
  await fs.mkdir(historyDir);
  // Historique ancien qui doit être purgé (30 jours de rétention).
  await fs.writeFile(
    path.join(historyDir, 'daily.json'),
    JSON.stringify({
      schemaVersion: 1,
      timezone: 'Europe/Paris',
      applications: {
        egapro: {
          '2020-01-01': { up: 1, down: 0, latencySum: 10, latencyCount: 1, latencyMax: 10 },
        },
      },
    }),
  );

  const outDir = path.join(workspace, 'out1');
  const args = [
    MONITOR,
    '--targets',
    targetsPath,
    '--config',
    configPath,
    '--history',
    historyDir,
    '--out',
    outDir,
  ];
  // Une application en panne n'est pas une erreur du pipeline : code de sortie 0.
  const first = await execFileAsync(process.execPath, args);
  assert.match(first.stdout, /✓ EGAPRO — UP — HTTP 200/);
  assert.match(first.stdout, /✗ En panne — DOWN — HTTP 503/);

  const status = JSON.parse(await fs.readFile(path.join(outDir, 'status.json'), 'utf8'));
  assert.equal(status.timezone, 'Europe/Paris');
  assert.equal(status.intervalMinutes, 5);
  assert.equal(status.applications.length, 2);
  assert.equal(status.applications[0].status, 'up');
  assert.equal(status.applications[0].httpStatus, 200);
  assert.equal(status.applications[1].status, 'down');
  assert.equal(status.applications[1].httpStatus, 503);
  assert.match(status.applications[1].error, /Statut HTTP 503/);
  assert.ok(!Number.isNaN(Date.parse(status.generatedAt)));

  const daily = JSON.parse(await fs.readFile(path.join(outDir, 'daily.json'), 'utf8'));
  assert.equal(daily.schemaVersion, 1);
  assert.equal(daily.applications.egapro['2020-01-01'], undefined, 'les données hors rétention sont supprimées');
  assert.equal(Object.keys(daily.applications.egapro).length, 1);
  assert.equal(Object.keys(daily.applications.panne).length, 1);

  const todayKey = Object.keys(daily.applications.egapro)[0];
  const monthKey = todayKey.slice(0, 7);
  const hourly = JSON.parse(
    await fs.readFile(path.join(outDir, 'hourly', `${monthKey}.json`), 'utf8'),
  );
  assert.equal(hourly.month, monthKey);
  const hourKeys = Object.keys(hourly.applications.egapro);
  assert.equal(hourKeys.length, 1);
  assert.match(hourKeys[0], /^\d{4}-\d{2}-\d{2}T\d{2}$/);
  assert.equal(hourly.applications.egapro[hourKeys[0]].up, 1);
  assert.equal(hourly.applications.panne[hourKeys[0]].down, 1);

  // Deuxième passage : la copie de out1 sert d'historique, les compteurs s'accumulent.
  const second = await runMonitor({
    targetsPath,
    configPath,
    historyDir: outDir,
    outDir: path.join(workspace, 'out2'),
  });
  const totals = Object.values(second.dailyApps.egapro).reduce(
    (acc, bucket) => ({ up: acc.up + bucket.up, down: acc.down + bucket.down }),
    { up: 0, down: 0 },
  );
  assert.deepEqual(totals, { up: 2, down: 0 });
  assert.equal(Object.values(second.dailyApps.panne)[0].down, 2);
});

test('le dossier de sortie ne peut pas écraser l’historique, le dépôt ou les sources', async () => {
  const workspace = await tempDir();
  const targetsPath = path.join(workspace, 'targets.json');
  const configPath = path.join(workspace, 'config.json');
  await fs.writeFile(targetsPath, JSON.stringify({ applications: [{ id: 'a', name: 'A', url: `${baseUrl}/ok` }] }));
  await fs.writeFile(configPath, JSON.stringify({}));
  const historyDir = path.join(workspace, 'snapshot');
  await fs.mkdir(historyDir);

  await assert.rejects(
    () => runMonitor({ targetsPath, configPath, historyDir, outDir: workspace }),
    /ne doit pas contenir/,
  );
  await assert.rejects(
    () => runMonitor({ targetsPath, configPath, historyDir, outDir: historyDir }),
    /ne doit pas contenir/,
  );
  await assert.rejects(
    () => runMonitor({ targetsPath, configPath, historyDir, outDir: ROOT }),
    /ne doit pas contenir/,
  );
  // Le dossier de sortie est effacé avant écriture : les sources sont protégées.
  await assert.rejects(
    () => runMonitor({ targetsPath, configPath, historyDir, outDir: path.join(ROOT, 'docs') }),
    /ne doit pas contenir/,
  );
  await assert.rejects(
    () => runMonitor({ targetsPath, configPath, historyDir, outDir: path.join(ROOT, 'docs', 'assets') }),
    /ne doit pas contenir/,
  );
  await assert.rejects(
    () => runMonitor({ targetsPath, configPath, historyDir, outDir: path.join(ROOT, 'config.json') }),
    /ne doit pas contenir/,
  );
  // Un dossier de travail dédié reste autorisé.
  const safeOut = path.join(workspace, 'resultat');
  const summary = await runMonitor({ targetsPath, configPath, historyDir, outDir: safeOut });
  assert.equal(summary.status.applications.length, 1);
  await assert.doesNotReject(() => fs.access(path.join(safeOut, 'status.json')));
});

test('le CLI échoue proprement sur une configuration invalide', async () => {
  const workspace = await tempDir();
  const targetsPath = path.join(workspace, 'targets.json');
  const configPath = path.join(workspace, 'config.json');
  await fs.writeFile(targetsPath, JSON.stringify({ applications: [{ id: 'a', name: 'A', url: 'ftp://a.fr' }] }));
  await fs.writeFile(configPath, JSON.stringify({}));
  await assert.rejects(
    () =>
      execFileAsync(process.execPath, [
        MONITOR,
        '--targets',
        targetsPath,
        '--config',
        configPath,
        '--history',
        path.join(workspace, 'snapshot'),
        '--out',
        path.join(workspace, 'out'),
      ]),
    (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, /Erreur : applications\[0\]\.url/);
      return true;
    },
  );
});
