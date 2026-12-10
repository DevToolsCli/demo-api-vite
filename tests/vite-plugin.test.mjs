import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { demoApiVite } from '../dist/index.js';

function createFakeServer(rootDir, mode) {
  const middlewares = [];
  const logs = [];
  const resolvedConfig = {
    mode,
    root: rootDir,
    logger: {
      info: (m) => logs.push(['info', m]),
      warn: (m) => logs.push(['warn', m]),
      error: (m) => logs.push(['error', m]),
    },
  };

  const server = {
    middlewares: {
      use(fn) {
        middlewares.push(fn);
      },
    },
    httpServer: {
      once() {},
    },
  };

  return { resolvedConfig, server, middlewares, logs };
}

test('demoApiVite does not activate or throw outside mode "demo"', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'demo-api-vite-mode-'));
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'no-config-app' }));

    for (const mode of ['development', 'mock', 'production']) {
      const plugin = demoApiVite();
      const { resolvedConfig, server, middlewares } = createFakeServer(dir, mode);

      plugin.configResolved(resolvedConfig);
      await plugin.configureServer(server);
      await plugin.configurePreviewServer(server);

      assert.equal(middlewares.length, 0, `expected no middleware in mode "${mode}"`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('demoApiVite activates in mode "demo" for both dev and preview using package.json config', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'demo-api-vite-demo-'));
  const upstream = http.createServer((req, res) => {
    if (req.headers['x-apihub-ping']) {
      res.statusCode = 200;
      res.end('ready');
      return;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        url: req.url,
        org: req.headers['x-apihub-org'],
        prefix: req.headers['x-apihub-prefix'],
      })
    );
  });

  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;

  try {
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        name: 'demo-app',
        demoApiVite: {
          target: upstreamUrl,
          org: 'demo-org',
          prefix: '/proxy',
        },
      })
    );

    for (const hook of ['configureServer', 'configurePreviewServer']) {
      const plugin = demoApiVite();
      const { resolvedConfig, server, middlewares } = createFakeServer(dir, 'demo');

      plugin.configResolved(resolvedConfig);
      await plugin[hook](server);

      assert.equal(middlewares.length, 1, `expected middleware mounted in ${hook}`);

      // Mount middleware on a real HTTP server to exercise a request end-to-end
      const httpProxy = http.createServer((req, res) => {
        middlewares[0](req, res, () => {
          res.statusCode = 404;
          res.end();
        });
      });

      await new Promise((resolve) => httpProxy.listen(0, '127.0.0.1', resolve));
      try {
        const resp = await fetch(`http://127.0.0.1:${httpProxy.address().port}/proxy/health`);
        assert.equal(resp.status, 200);
        assert.deepEqual(await resp.json(), {
          url: '/proxy/health',
          org: 'demo-org',
          prefix: '/proxy',
        });
      } finally {
        await new Promise((resolve) => httpProxy.close(resolve));
        plugin.closeBundle();
      }
    }
  } finally {
    await new Promise((resolve) => upstream.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});
