#!/usr/bin/env node
/**
 * Aperçu local du tableau de bord, sans dépendance.
 *
 *   npm run monitor   # génère out/ (instantané + historique) en pinguant réellement
 *   npm run preview   # sert docs/ sur http://localhost:4173 avec /data -> out/
 *
 * Variables facultatives : PORT (4173), PREVIEW_DATA_DIR (out).
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS_DIR = path.join(ROOT, 'docs');
const DATA_DIR = path.resolve(process.env.PREVIEW_DATA_DIR || path.join(ROOT, 'out'));
const PORT = Number(process.env.PORT || 4173);
const HOST = '127.0.0.1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function resolveInside(baseDir, requestPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const candidate = path.resolve(baseDir, `.${path.posix.normalize(`/${decoded}`)}`);
  const relative = path.relative(baseDir, candidate);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
  return candidate;
}

async function resolveFile(baseDir, requestPath, { spaFallback = false } = {}) {
  const candidate = resolveInside(baseDir, requestPath);
  if (!candidate) return null;
  try {
    const stat = await fs.stat(candidate);
    if (stat.isDirectory()) {
      // Redirige /dossier vers /dossier/ pour que les chemins relatifs restent corrects.
      return { directory: true, file: path.join(candidate, 'index.html') };
    }
    return { file: candidate };
  } catch {
    if (spaFallback) return { file: path.join(baseDir, 'index.html') };
    return null;
  }
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? `${HOST}:${PORT}`}`);
    let pathname = url.pathname;

    if (pathname === '/data' || pathname.startsWith('/data/')) {
      const subPath = pathname.slice('/data'.length) || '/';
      let resolved = await resolveFile(DATA_DIR, subPath);
      if (!resolved) {
        response.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        response.end(JSON.stringify({ error: 'Données introuvables. Lancez `npm run monitor` pour générer out/.' }));
        return;
      }
      // Même comportement que raw.githubusercontent.com pour un fichier absent.
      try {
        await fs.access(resolved.file);
      } catch {
        response.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        response.end(JSON.stringify({ error: 'Fichier de données introuvable' }));
        return;
      }
      await sendFile(response, resolved.file);
      return;
    }

    if (pathname.endsWith('/') && pathname !== '/') {
      pathname = pathname.replace(/\/+$/, '');
    }
    let resolved = await resolveFile(DOCS_DIR, pathname, { spaFallback: false });
    if (!resolved) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('404 — page introuvable');
      return;
    }
    if (resolved.directory) {
      if (!pathname.endsWith('/')) {
        response.writeHead(301, { location: `${pathname}/` });
        response.end();
        return;
      }
      resolved = { file: resolved.file };
    }
    await sendFile(response, resolved.file);
  } catch (error) {
    response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    response.end(`Erreur interne : ${error.message}`);
  }
});

async function sendFile(response, filePath) {
  const data = await fs.readFile(filePath);
  const type = MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
  response.writeHead(200, {
    'content-type': type,
    'content-length': data.length,
    'cache-control': 'no-store',
  });
  response.end(data);
}

server.listen(PORT, HOST, async () => {
  let hasData = false;
  try {
    await fs.access(path.join(DATA_DIR, 'status.json'));
    hasData = true;
  } catch {
    hasData = false;
  }
  console.log(`Aperçu local : http://${HOST}:${PORT}/`);
  console.log(`Données servies depuis ${DATA_DIR}${hasData ? '' : ' (aucune donnée pour le moment : lancez `npm run monitor`)'}`);
  console.log('Ctrl+C pour arrêter.');
});
