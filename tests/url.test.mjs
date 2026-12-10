import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPingUrl, buildTargetUrl, matchesPrefix } from '../dist/index.js';

test('matchesPrefix respects path segment boundaries', () => {
  assert.equal(matchesPrefix('/proxy', '/proxy'), true);
  assert.equal(matchesPrefix('/proxy/', '/proxy'), true);
  assert.equal(matchesPrefix('/proxy/users/1', '/proxy'), true);

  assert.equal(matchesPrefix('/proxy-v2/users', '/proxy'), false);
  assert.equal(matchesPrefix('/other/proxy', '/proxy'), false);
  assert.equal(matchesPrefix('/', '/proxy'), false);

  assert.equal(matchesPrefix('/anything', '/'), true);
});

test('buildTargetUrl keeps or strips prefix according to stripPrefix', () => {
  assert.equal(
    buildTargetUrl('http://100.64.0.1:8080', '/proxy/users?page=2&sort=asc', '/proxy', false),
    'http://100.64.0.1:8080/proxy/users?page=2&sort=asc'
  );

  assert.equal(
    buildTargetUrl('http://100.64.0.1:8080', '/proxy/users?page=2&sort=asc', '/proxy', true),
    'http://100.64.0.1:8080/users?page=2&sort=asc'
  );

  assert.equal(
    buildTargetUrl('http://100.64.0.1:8080', '/proxy?foo=1', '/proxy', true),
    'http://100.64.0.1:8080/?foo=1'
  );
});

test('buildPingUrl uses forwarded pathname by default or explicit ping.path when provided', () => {
  assert.equal(
    buildPingUrl('http://100.64.0.1:8080', '/proxy/orders?draft=true', '/proxy', false, undefined),
    'http://100.64.0.1:8080/proxy/orders'
  );

  assert.equal(
    buildPingUrl('http://100.64.0.1:8080', '/proxy/orders?draft=true', '/proxy', true, undefined),
    'http://100.64.0.1:8080/orders'
  );

  assert.equal(
    buildPingUrl('http://100.64.0.1:8080', '/proxy/orders?draft=true', '/proxy', false, '/health'),
    'http://100.64.0.1:8080/health'
  );
});
