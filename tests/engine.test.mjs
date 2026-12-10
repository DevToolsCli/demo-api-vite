import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import { createDemoApiEngine, resolveDemoApiConfig } from '../dist/index.js';

function createSilentLogger() {
  const entries = [];
  return {
    entries,
    info: (msg) => entries.push(['info', msg]),
    warn: (msg) => entries.push(['warn', msg]),
    error: (msg) => entries.push(['error', msg]),
  };
}

function listenServer(handler) {
  return new Promise((resolveListen, rejectListen) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveListen({
        server,
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
    server.on('error', rejectListen);
  });
}

function readRawBody(req) {
  return new Promise((resolveBody) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
  });
}

test('cold-start wake loop pings until 200, then forwards POST intact without duplicating it', async () => {
  let pingCalls = 0;
  let realPostCalls = 0;
  const seenPingHeaders = [];
  let seenRealRequest = null;

  const upstream = await listenServer(async (req, res) => {
    if (req.headers['x-apihub-ping']) {
      pingCalls += 1;
      seenPingHeaders.push({
        method: req.method,
        url: req.url,
        org: req.headers['x-apihub-org'],
        prefix: req.headers['x-apihub-prefix'],
        ping: req.headers['x-apihub-ping'],
      });
      res.statusCode = pingCalls < 3 ? 503 : 200;
      res.end(pingCalls < 3 ? 'waking' : 'ready');
      return;
    }

    realPostCalls += 1;
    const body = await readRawBody(req);
    seenRealRequest = {
      method: req.method,
      url: req.url,
      org: req.headers['x-apihub-org'],
      prefix: req.headers['x-apihub-prefix'],
      ping: req.headers['x-apihub-ping'],
      auth: req.headers['authorization'],
      cookie: req.headers['cookie'],
      body,
    };

    res.statusCode = 201;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Set-Cookie', ['a=1; HttpOnly', 'b=2; Path=/']);
    res.end(JSON.stringify({ created: true, received: JSON.parse(body) }));
  });

  const logger = createSilentLogger();
  const config = resolveDemoApiConfig({
    target: upstream.url,
    org: 'acme',
    prefix: '/proxy',
    ping: { interval: 30, timeout: 2000 },
  });
  const engine = createDemoApiEngine({ config, logger });

  const proxyServer = await listenServer((req, res) => {
    engine.handleRequest(req, res, () => {
      res.statusCode = 404;
      res.end('fell-through');
    });
  });

  try {
    // 1) First request wakes API via 3 pings (503, 503, 200) then sends POST once
    const res1 = await fetch(`${proxyServer.url}/proxy/orders?source=web`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer secret-token',
        Cookie: 'session=xyz',
      },
      body: JSON.stringify({ item: 'book', qty: 2 }),
    });

    assert.equal(res1.status, 201);
    assert.deepEqual(await res1.json(), { created: true, received: { item: 'book', qty: 2 } });
    assert.deepEqual(res1.headers.getSetCookie(), ['a=1; HttpOnly', 'b=2; Path=/']);
    assert.equal(pingCalls, 3);
    assert.equal(realPostCalls, 1);
    assert.equal(engine.isAwake, true);

    assert.deepEqual(seenPingHeaders[0], {
      method: 'GET',
      url: '/proxy/orders',
      org: 'acme',
      prefix: '/proxy',
      ping: 'true',
    });

    assert.deepEqual(seenRealRequest, {
      method: 'POST',
      url: '/proxy/orders?source=web',
      org: 'acme',
      prefix: '/proxy',
      ping: undefined,
      auth: 'Bearer secret-token',
      cookie: 'session=xyz',
      body: '{"item":"book","qty":2}',
    });

    // 2) Second request goes straight to upstream without pinging again
    const res2 = await fetch(`${proxyServer.url}/proxy/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item: 'pen' }),
    });
    assert.equal(res2.status, 201);
    assert.equal(pingCalls, 3);
    assert.equal(realPostCalls, 2);

    // 3) Non-matching prefix falls through to next()
    const res3 = await fetch(`${proxyServer.url}/assets/app.js`);
    assert.equal(res3.status, 404);
    assert.equal(await res3.text(), 'fell-through');
  } finally {
    engine.dispose();
    await proxyServer.close();
    await upstream.close();
  }
});

test('re-sleep recovery: 503 on an awake API triggers ping loop and replays POST body', async () => {
  let asleep = false;
  let pingAttempts = 0;
  let deliveredBodies = [];

  const upstream = await listenServer(async (req, res) => {
    if (req.headers['x-apihub-ping']) {
      pingAttempts += 1;
      if (pingAttempts >= 2) {
        asleep = false;
        res.statusCode = 200;
        res.end('ok');
      } else {
        res.statusCode = 503;
        res.end('booting');
      }
      return;
    }

    const body = await readRawBody(req);
    if (asleep) {
      res.statusCode = 503;
      res.end('sleeping');
      return;
    }

    deliveredBodies.push(body);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ok: true }));
  });

  const config = resolveDemoApiConfig({
    target: upstream.url,
    org: 'acme',
    prefix: '/proxy',
    ping: { interval: 25, timeout: 2000 },
  });
  const engine = createDemoApiEngine({ config, logger: createSilentLogger() });

  const proxyServer = await listenServer((req, res) => {
    engine.handleRequest(req, res, () => {
      res.statusCode = 404;
      res.end();
    });
  });

  try {
    // Initial call wakes up (pingAttempts 1 -> 503, 2 -> 200)
    const first = await fetch(`${proxyServer.url}/proxy/ping-check`);
    assert.equal(first.status, 200);
    assert.equal(pingAttempts, 2);

    // Simulate API going back to sleep due to inactivity
    asleep = true;
    pingAttempts = 0;

    const replayRes = await fetch(`${proxyServer.url}/proxy/invoices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 420 }),
    });

    assert.equal(replayRes.status, 200);
    assert.equal(pingAttempts, 2);
    assert.deepEqual(deliveredBodies, ['', '{"amount":420}']);
  } finally {
    engine.dispose();
    await proxyServer.close();
    await upstream.close();
  }
});

test('single-flight deduplicates concurrent requests while API is waking', async () => {
  let pingCount = 0;

  const upstream = await listenServer((req, res) => {
    if (req.headers['x-custom-ping']) {
      pingCount += 1;
      res.statusCode = pingCount >= 2 ? 200 : 503;
      res.end();
      return;
    }
    res.statusCode = 200;
    res.end(req.url);
  });

  const config = resolveDemoApiConfig({
    target: upstream.url,
    org: 'team-x',
    prefix: '/org',
    stripPrefix: true,
    headers: {
      org: 'X-Team',
      prefix: 'X-Base',
      ping: 'X-Custom-Ping',
    },
    ping: { interval: 40, timeout: 2000 },
  });
  const engine = createDemoApiEngine({ config, logger: createSilentLogger() });

  const proxyServer = await listenServer((req, res) => {
    engine.handleRequest(req, res, () => {
      res.statusCode = 404;
      res.end();
    });
  });

  try {
    const responses = await Promise.all([
      fetch(`${proxyServer.url}/org/a`).then((r) => r.text()),
      fetch(`${proxyServer.url}/org/b`).then((r) => r.text()),
      fetch(`${proxyServer.url}/org/c`).then((r) => r.text()),
      fetch(`${proxyServer.url}/org/d`).then((r) => r.text()),
    ]);

    assert.deepEqual(responses, ['/a', '/b', '/c', '/d']);
    assert.equal(pingCount, 2);
  } finally {
    engine.dispose();
    await proxyServer.close();
    await upstream.close();
  }
});

test('handles gzip upstream responses, 302 redirects manually, and 504 on maxAttempts', async () => {
  const upstream = await listenServer((req, res) => {
    if (req.url === '/proxy/gzip') {
      const compressed = gzipSync(Buffer.from(JSON.stringify({ hello: 'compressed' })));
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', String(compressed.length));
      res.end(compressed);
      return;
    }

    if (req.url === '/proxy/redirect') {
      res.statusCode = 302;
      res.setHeader('Location', '/login');
      res.setHeader('Set-Cookie', 'oauth_state=123; HttpOnly');
      res.end();
      return;
    }

    res.statusCode = 503;
    res.end('never ready');
  });

  // 1) gzip + manual redirect with ping disabled
  const directEngine = createDemoApiEngine({
    config: resolveDemoApiConfig({
      target: upstream.url,
      org: 'acme',
      prefix: '/proxy',
      ping: { enabled: false },
    }),
    logger: createSilentLogger(),
  });

  const directServer = await listenServer((req, res) => {
    directEngine.handleRequest(req, res, () => {
      res.statusCode = 404;
      res.end();
    });
  });

  // 2) maxAttempts returns 504
  const timeoutEngine = createDemoApiEngine({
    config: resolveDemoApiConfig({
      target: upstream.url,
      org: 'acme',
      prefix: '/proxy',
      ping: { interval: 20, maxAttempts: 2 },
    }),
    logger: createSilentLogger(),
  });

  const timeoutServer = await listenServer((req, res) => {
    timeoutEngine.handleRequest(req, res, () => {
      res.statusCode = 404;
      res.end();
    });
  });

  try {
    const gzipRes = await fetch(`${directServer.url}/proxy/gzip`);
    assert.equal(gzipRes.status, 200);
    assert.deepEqual(await gzipRes.json(), { hello: 'compressed' });

    const redirRes = await fetch(`${directServer.url}/proxy/redirect`, { redirect: 'manual' });
    assert.equal(redirRes.status, 302);
    assert.equal(redirRes.headers.get('location'), '/login');
    assert.deepEqual(redirRes.headers.getSetCookie(), ['oauth_state=123; HttpOnly']);

    const failRes = await fetch(`${timeoutServer.url}/proxy/always-503`);
    assert.equal(failRes.status, 504);
    const body = await failRes.json();
    assert.equal(body.error, 'demo-api-vite wake timeout');
  } finally {
    directEngine.dispose();
    timeoutEngine.dispose();
    await directServer.close();
    await timeoutServer.close();
    await upstream.close();
  }
});
