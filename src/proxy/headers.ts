import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ResolvedDemoApiConfig } from '../types.js';

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function parseConnectionHeaderTokens(value: string | string[] | undefined): Set<string> {
  const tokens = new Set<string>();
  if (!value) return tokens;
  const raw = Array.isArray(value) ? value.join(',') : value;
  for (const part of raw.split(',')) {
    const token = part.trim().toLowerCase();
    if (token) tokens.add(token);
  }
  return tokens;
}

/**
 * Builds the outgoing `Headers` for a normal proxied HTTP request to ApiHub.
 * Preserves client headers (Cookies, Authorization, Content-Type, etc.),
 * strips hop-by-hop headers, attaches forwarding metadata, `extraHeaders`,
 * and always sets the configured `org` and `prefix` headers.
 */
export function buildForwardHeaders(
  req: IncomingMessage,
  config: ResolvedDemoApiConfig
): Headers {
  const headers = new Headers();
  const connectionTokens = parseConnectionHeaderTokens(req.headers.connection);

  for (const [rawKey, rawValue] of Object.entries(req.headers)) {
    if (rawValue === undefined) continue;
    const lowerKey = rawKey.toLowerCase();

    if (
      lowerKey === 'host' ||
      lowerKey === 'content-length' ||
      HOP_BY_HOP_HEADERS.has(lowerKey) ||
      connectionTokens.has(lowerKey)
    ) {
      continue;
    }

    if (Array.isArray(rawValue)) {
      for (const item of rawValue) {
        headers.append(rawKey, item);
      }
    } else {
      headers.set(rawKey, rawValue);
    }
  }

  const clientHost = req.headers.host;
  if (clientHost && !headers.has('x-forwarded-host')) {
    headers.set('x-forwarded-host', clientHost);
  }

  const encrypted = Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
  if (!headers.has('x-forwarded-proto')) {
    headers.set('x-forwarded-proto', encrypted ? 'https' : 'http');
  }

  const remoteAddress = req.socket?.remoteAddress;
  if (remoteAddress) {
    const existingFor = headers.get('x-forwarded-for');
    headers.set('x-forwarded-for', existingFor ? `${existingFor}, ${remoteAddress}` : remoteAddress);
  }

  for (const [key, value] of Object.entries(config.extraHeaders)) {
    headers.set(key, value);
  }

  // Enforce configured ApiHub metadata headers
  headers.set(config.headers.org, config.org);
  headers.set(config.headers.prefix, config.prefix);

  // Ensure normal requests never accidentally carry the ping header
  headers.delete(config.headers.ping);

  return headers;
}

/**
 * Builds the outgoing `Headers` for a wake-on-request ping fetch.
 */
export function buildPingHeaders(config: ResolvedDemoApiConfig): Headers {
  const headers = new Headers();
  headers.set('accept', '*/*');
  headers.set('cache-control', 'no-cache');

  for (const [key, value] of Object.entries(config.extraHeaders)) {
    headers.set(key, value);
  }

  headers.set(config.headers.org, config.org);
  headers.set(config.headers.prefix, config.prefix);
  headers.set(config.headers.ping, config.ping.headerValue);

  return headers;
}

/**
 * Copies status and headers from a Fetch `Response` onto Node's `ServerResponse`.
 * Properly preserves multiple `Set-Cookie` headers and avoids `ERR_CONTENT_DECODING_FAILED`
 * when Node's `fetch` transparently decompresses upstream gzip/br/deflate payloads.
 */
export function applyResponseHeaders(upstream: Response, res: ServerResponse): void {
  const connectionTokens = parseConnectionHeaderTokens(upstream.headers.get('connection') ?? undefined);
  const isEncoded = upstream.headers.has('content-encoding');

  upstream.headers.forEach((value, key) => {
    const lowerKey = key.toLowerCase();
    if (
      lowerKey === 'set-cookie' ||
      HOP_BY_HOP_HEADERS.has(lowerKey) ||
      connectionTokens.has(lowerKey)
    ) {
      return;
    }

    // Node fetch transparently decompresses encoded bodies while retaining original headers
    if (isEncoded && (lowerKey === 'content-encoding' || lowerKey === 'content-length')) {
      return;
    }

    res.setHeader(key, value);
  });

  if (typeof upstream.headers.getSetCookie === 'function') {
    const cookies = upstream.headers.getSetCookie();
    if (cookies.length > 0) {
      res.setHeader('set-cookie', cookies);
    }
  } else {
    const singleCookie = upstream.headers.get('set-cookie');
    if (singleCookie) {
      res.setHeader('set-cookie', singleCookie);
    }
  }
}
