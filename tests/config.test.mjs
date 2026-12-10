import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_HEADERS,
  DEFAULT_MODE,
  DEFAULT_PING_CONFIG,
  loadResolvedDemoApiConfig,
  resolveDemoApiConfig,
} from '../dist/index.js';

function createTempDir() {
  return mkdtempSync(join(tmpdir(), 'demo-api-vite-cfg-'));
}

test('resolveDemoApiConfig requires target, org, and prefix and applies defaults to everything else', () => {
  assert.throws(() => resolveDemoApiConfig({}), /Missing required option\(s\): target, org, prefix/);
  assert.throws(() => resolveDemoApiConfig({ target: 'http://100.64.0.1:8080' }), /org, prefix/);

  const resolved = resolveDemoApiConfig({
    target: 'http://100.64.0.1:8080///',
    org: 'acme',
    prefix: 'proxy/',
  });

  assert.equal(resolved.target, 'http://100.64.0.1:8080');
  assert.equal(resolved.org, 'acme');
  assert.equal(resolved.prefix, '/proxy');
  assert.equal(resolved.stripPrefix, false);
  assert.equal(resolved.mode, DEFAULT_MODE);
  assert.deepEqual(resolved.headers, DEFAULT_HEADERS);
  assert.deepEqual(resolved.ping, DEFAULT_PING_CONFIG);
  assert.equal(resolved.timeout, 0);
  assert.equal(resolved.log, true);
});

test('resolveDemoApiConfig rejects invalid target URLs or non-http protocols', () => {
  assert.throws(
    () => resolveDemoApiConfig({ target: 'not-a-url', org: 'acme', prefix: '/proxy' }),
    /Invalid "target" URL/
  );
  assert.throws(
    () => resolveDemoApiConfig({ target: 'ftp://100.64.0.1', org: 'acme', prefix: '/proxy' }),
    /Unsupported protocol/
  );
});

test('loadResolvedDemoApiConfig reads package.json, JSONC config file, and inline options with proper precedence', async () => {
  const dir = createTempDir();
  try {
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        name: 'fixture-app',
        demoApiVite: {
          target: 'http://100.1.1.1:8080',
          org: 'pkg-org',
          prefix: '/pkg-prefix',
          stripPrefix: true,
          headers: {
            org: 'X-Pkg-Org',
            ping: 'ping',
          },
          ping: {
            interval: 5000,
          },
        },
      })
    );

    writeFileSync(
      join(dir, 'demo-api-vite.jsonc'),
      `{
        // override org & header from standalone JSONC
        "org": "jsonc-org",
        "headers": {
          "prefix": "X-Jsonc-Prefix",
        },
      }`
    );

    const loaded = await loadResolvedDemoApiConfig(dir, {
      prefix: '/inline-prefix',
    });

    assert.equal(loaded.config.target, 'http://100.1.1.1:8080');
    assert.equal(loaded.config.org, 'jsonc-org');
    assert.equal(loaded.config.prefix, '/inline-prefix');
    assert.equal(loaded.config.stripPrefix, true);
    assert.deepEqual(loaded.config.headers, {
      org: 'X-Pkg-Org',
      prefix: 'X-Jsonc-Prefix',
      ping: 'ping',
    });
    assert.equal(loaded.config.ping.interval, 5000);
    assert.equal(loaded.config.ping.enabled, true);

    // configFile: false skips demo-api-vite.jsonc
    const withoutFile = await loadResolvedDemoApiConfig(dir, { configFile: false });
    assert.equal(withoutFile.config.org, 'pkg-org');
    assert.equal(withoutFile.config.headers.prefix, 'X-ApiHub-Prefix');
    assert.equal(withoutFile.configFilePath, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loadResolvedDemoApiConfig supports ESM config file (demo-api-vite.config.mjs)', async () => {
  const dir = createTempDir();
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'esm-app' }));
    writeFileSync(
      join(dir, 'demo-api-vite.config.mjs'),
      `export default {
        target: 'https://apihub.tailnet.ts.net',
        org: 'esm-org',
        prefix: '/org',
        headers: { ping: 'X-Custom-Ping' },
      };`
    );

    const loaded = await loadResolvedDemoApiConfig(dir);
    assert.equal(loaded.config.target, 'https://apihub.tailnet.ts.net');
    assert.equal(loaded.config.org, 'esm-org');
    assert.equal(loaded.config.prefix, '/org');
    assert.equal(loaded.config.headers.org, 'X-ApiHub-Org');
    assert.equal(loaded.config.headers.prefix, 'X-ApiHub-Prefix');
    assert.equal(loaded.config.headers.ping, 'X-Custom-Ping');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
