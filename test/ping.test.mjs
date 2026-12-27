import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  describeNetworkError,
  describeExpectation,
  isExpectedStatus,
  normalizeExpectedStatus,
  pingApplication,
} from '../scripts/lib/ping.mjs';

let server;
let baseUrl;

test.before(async () => {
  server = http.createServer((req, res) => {
    const respond = (status, headers = {}, body = '') => {
      res.writeHead(status, { 'content-type': 'text/plain', ...headers });
      res.end(body);
    };
    switch (req.url) {
      case '/ok':
        respond(200, {}, 'ok');
        break;
      case '/redirect':
        respond(302, { location: '/ok' });
        break;
      case '/slow':
        setTimeout(() => respond(200, {}, 'trop tard'), 800);
        break;
      case '/erreur':
        respond(500, {}, 'boom');
        break;
      case '/introuvable':
        respond(404, {}, 'nope');
        break;
      case '/interdit':
        respond(403, {}, 'nope');
        break;
      default:
        respond(418, {}, 'théière');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('une réponse 200 est up, avec code HTTP, latence et horodatage', async () => {
  const result = await pingApplication({ id: 'ok', name: 'OK', url: `${baseUrl}/ok` });
  assert.equal(result.status, 'up');
  assert.equal(result.httpStatus, 200);
  assert.equal(result.error, null);
  assert.ok(Number.isInteger(result.latencyMs) && result.latencyMs >= 0);
  assert.ok(!Number.isNaN(Date.parse(result.checkedAt)));
  assert.equal(result.id, 'ok');
  assert.equal(result.name, 'OK');
});

test('les redirections sont suivies', async () => {
  const result = await pingApplication({ id: 'r', name: 'R', url: `${baseUrl}/redirect` });
  assert.equal(result.status, 'up');
  assert.equal(result.httpStatus, 200);
});

test('un code 5xx est down mais conserve le code et la latence', async () => {
  const result = await pingApplication({ id: 'e', name: 'E', url: `${baseUrl}/erreur` });
  assert.equal(result.status, 'down');
  assert.equal(result.httpStatus, 500);
  assert.ok(Number.isInteger(result.latencyMs));
  assert.match(result.error, /Statut HTTP 500 inattendu/);
});

test('un code 4xx est down par défaut', async () => {
  const result = await pingApplication({ id: 'n', name: 'N', url: `${baseUrl}/introuvable` });
  assert.equal(result.status, 'down');
  assert.equal(result.httpStatus, 404);
});

test('expectedStatus permet d’accepter des codes précis ou une plage', async () => {
  const allowed = normalizeExpectedStatus([403, 200]);
  assert.deepEqual(allowed, { values: [200, 403] });
  assert.equal(isExpectedStatus(403, allowed), true);
  assert.equal(isExpectedStatus(404, allowed), false);
  assert.equal(isExpectedStatus(418, normalizeExpectedStatus({ min: 400, max: 499 })), true);
  assert.equal(isExpectedStatus(200), true);
  assert.equal(isExpectedStatus(399), true);
  assert.equal(isExpectedStatus(400), false);

  const up = await pingApplication({
    id: 'i',
    name: 'I',
    url: `${baseUrl}/interdit`,
    expectedStatus: normalizeExpectedStatus([200, 403]),
  });
  assert.equal(up.status, 'up');
  assert.equal(up.httpStatus, 403);

  const down = await pingApplication({
    id: 't',
    name: 'T',
    url: `${baseUrl}/theiere`,
    expectedStatus: normalizeExpectedStatus([200, 204]),
  });
  assert.equal(down.status, 'down');
  assert.equal(down.httpStatus, 418);
  assert.match(down.error, /attendu : 200, 204/);
});

test('un délai dépassé est down, sans code HTTP ni latence', async () => {
  const result = await pingApplication(
    { id: 's', name: 'S', url: `${baseUrl}/slow` },
    { timeoutMs: 120 },
  );
  assert.equal(result.status, 'down');
  assert.equal(result.httpStatus, null);
  assert.equal(result.latencyMs, null);
  assert.equal(result.error, 'Délai dépassé (120 ms)');
});

test('une connexion refusée est down avec un message explicite', async () => {
  // Récupère un port libre puis le referme immédiatement.
  const closed = http.createServer();
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const { port } = closed.address();
  await new Promise((resolve) => closed.close(resolve));

  const result = await pingApplication({ id: 'c', name: 'C', url: `http://127.0.0.1:${port}/` });
  assert.equal(result.status, 'down');
  assert.equal(result.httpStatus, null);
  assert.equal(result.latencyMs, null);
  assert.match(result.error, /Connexion refusée/);
});

test('normalizeExpectedStatus rejette les valeurs invalides', () => {
  assert.throws(() => normalizeExpectedStatus([]), /tableau de codes HTTP/);
  assert.throws(() => normalizeExpectedStatus([99]), /tableau de codes HTTP/);
  assert.throws(() => normalizeExpectedStatus({ min: 500, max: 200 }), /utiliser/);
  assert.throws(() => normalizeExpectedStatus('200'), /utiliser/);
});

test('describeExpectation et describeNetworkError formatent les messages', () => {
  assert.equal(describeExpectation({ min: 200, max: 399 }), '200–399');
  assert.equal(describeExpectation({ values: [200, 204] }), '200, 204');
  assert.equal(describeNetworkError({ name: 'TimeoutError' }, 10000), 'Délai dépassé (10 s)');
  assert.equal(describeNetworkError({ name: 'AbortError' }, 1500), 'Délai dépassé (1500 ms)');
  assert.equal(
    describeNetworkError({ cause: { code: 'ENOTFOUND' } }),
    'Nom de domaine introuvable (ENOTFOUND)',
  );
  assert.match(
    describeNetworkError({ cause: { code: 'CERT_HAS_EXPIRED' } }),
    /Erreur de certificat ou de chiffrement TLS \(CERT_HAS_EXPIRED\)/,
  );
  assert.equal(describeNetworkError({ message: 'boum' }), 'boum');
});
