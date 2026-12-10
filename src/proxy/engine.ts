import type { IncomingMessage, ServerResponse } from 'node:http';
import { logForwardedRequest, logPingAttempt, logPingReady } from '../logger.js';
import type { DemoApiLogger, ResolvedDemoApiConfig } from '../types.js';
import { applyResponseHeaders, buildForwardHeaders, buildPingHeaders } from './headers.js';
import { buildPingUrl, buildTargetUrl, matchesPrefix, splitRawUrl } from './url.js';

export type FetchLike = typeof fetch;

export interface DemoApiEngineOptions {
  config: ResolvedDemoApiConfig;
  logger: DemoApiLogger;
  fetchImpl?: FetchLike;
}

export interface DemoApiEngine {
  readonly config: ResolvedDemoApiConfig;
  readonly isAwake: boolean;
  handleRequest(req: IncomingMessage, res: ServerResponse, next: () => void): Promise<void>;
  update(config: ResolvedDemoApiConfig): void;
  resetWakeState(): void;
  dispose(): void;
}

class ClientAbortedError extends Error {
  constructor() {
    super('Client disconnected');
    this.name = 'ClientAbortedError';
  }
}

class WakeTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WakeTimeoutError';
  }
}

function readRequestBody(req: IncomingMessage): Promise<Uint8Array | undefined> {
  const method = (req.method ?? 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') {
    return Promise.resolve(undefined);
  }

  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolveBody(undefined);
        return;
      }
      const combined = Buffer.concat(chunks);
      resolveBody(new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength));
    });
    req.on('error', rejectBody);
  });
}

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new Error('Aborted'));
  }
  return new Promise((resolveSleep, rejectSleep) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolveSleep();
    }, ms);
    timer.unref?.();

    const onAbort = () => {
      clearTimeout(timer);
      rejectSleep(signal.reason ?? new Error('Aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function combineSignals(
  primary: AbortSignal,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();

  const onPrimaryAbort = () => {
    controller.abort(primary.reason ?? new Error('Aborted'));
  };

  if (primary.aborted) {
    onPrimaryAbort();
    return { signal: controller.signal, cleanup: () => {} };
  }

  primary.addEventListener('abort', onPrimaryAbort, { once: true });

  let timer: NodeJS.Timeout | null = null;
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      primary.removeEventListener('abort', onPrimaryAbort);
      if (timer) clearTimeout(timer);
    },
  };
}

function writeJsonError(
  res: ServerResponse,
  statusCode: number,
  error: string,
  detail: string
): void {
  if (res.headersSent || res.writableEnded) return;
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ error, message: detail }));
}

function formatErrorReason(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as Error & { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code) {
      return `${err.message} (${cause.code})`;
    }
    return err.message;
  }
  return String(err);
}

/**
 * Core HTTP forwarding engine for `@dev_tools_cli/demo-api-vite`.
 *
 * Handles prefix matching, metadata header injection, wake-on-request 10s ping loop
 * with single-flight deduplication, and faithful response streaming.
 */
export function createDemoApiEngine(options: DemoApiEngineOptions): DemoApiEngine {
  let currentConfig = options.config;
  const logger = options.logger;
  const fetchFn: FetchLike = options.fetchImpl ?? globalThis.fetch;

  let awake = !currentConfig.ping.enabled;
  let disposed = false;

  // Single-flight wake state shared across concurrent incoming requests
  let activeWakePromise: Promise<void> | null = null;
  let activeWakeController: AbortController | null = null;
  let activeWakeWaiters = 0;

  async function runWakeLoop(pingUrl: string, loopController: AbortController): Promise<void> {
    const startTime = Date.now();
    let attempt = 0;

    while (!disposed && !loopController.signal.aborted) {
      attempt += 1;
      const cfg = currentConfig;
      const pingHeaders = buildPingHeaders(cfg);
      const { signal, cleanup } = combineSignals(loopController.signal, cfg.ping.timeout);

      let reason: string;
      try {
        const res = await fetchFn(pingUrl, {
          method: cfg.ping.method,
          headers: pingHeaders,
          redirect: 'manual',
          signal,
        });

        // Drain body so connections are reused cleanly
        await res.body?.cancel().catch(() => {});

        if (res.status === 200) {
          awake = true;
          logPingReady(logger, cfg.log, {
            org: cfg.org,
            attempts: attempt,
            durationMs: Date.now() - startTime,
          });
          return;
        }

        reason = `returned HTTP ${res.status}`;
      } catch (err) {
        if (loopController.signal.aborted || disposed) {
          throw err;
        }
        reason = `failed (${formatErrorReason(err)})`;
      } finally {
        cleanup();
      }

      if (cfg.ping.maxAttempts > 0 && attempt >= cfg.ping.maxAttempts) {
        throw new WakeTimeoutError(
          `ApiHub did not respond 200 after ${attempt} ping attempt(s) (${reason}).`
        );
      }

      logPingAttempt(logger, cfg.log, {
        org: cfg.org,
        attempt,
        reason,
        intervalMs: cfg.ping.interval,
        pingUrl,
      });

      await sleepWithSignal(cfg.ping.interval, loopController.signal);
    }

    throw new ClientAbortedError();
  }

  async function ensureAwake(pingUrl: string, clientSignal: AbortSignal): Promise<void> {
    if (awake || !currentConfig.ping.enabled) {
      return;
    }

    if (clientSignal.aborted) {
      throw new ClientAbortedError();
    }

    if (!activeWakePromise) {
      const controller = new AbortController();
      activeWakeController = controller;
      activeWakePromise = runWakeLoop(pingUrl, controller).finally(() => {
        if (activeWakeController === controller) {
          activeWakePromise = null;
          activeWakeController = null;
        }
      });
    }

    const sharedPromise = activeWakePromise;
    activeWakeWaiters += 1;

    try {
      await new Promise<void>((resolveWait, rejectWait) => {
        const onClientAbort = () => {
          rejectWait(new ClientAbortedError());
        };

        if (clientSignal.aborted) {
          onClientAbort();
          return;
        }

        clientSignal.addEventListener('abort', onClientAbort, { once: true });

        sharedPromise.then(
          () => {
            clientSignal.removeEventListener('abort', onClientAbort);
            resolveWait();
          },
          (err) => {
            clientSignal.removeEventListener('abort', onClientAbort);
            rejectWait(err);
          }
        );
      });
    } finally {
      activeWakeWaiters = Math.max(0, activeWakeWaiters - 1);
      if (activeWakeWaiters === 0 && activeWakeController && !awake) {
        activeWakeController.abort(new ClientAbortedError());
      }
    }
  }

  async function sendForwardFetch(
    targetUrl: string,
    method: string,
    headers: Headers,
    body: Uint8Array | undefined,
    clientSignal: AbortSignal,
    timeoutMs: number
  ): Promise<Response> {
    const { signal, cleanup } = combineSignals(clientSignal, timeoutMs);
    try {
      return await fetchFn(targetUrl, {
        method,
        headers,
        body: body ? Buffer.from(body) : undefined,
        redirect: 'manual',
        signal,
      });
    } finally {
      cleanup();
    }
  }

  async function writeUpstreamResponse(
    upstream: Response,
    reqMethod: string,
    res: ServerResponse,
    clientSignal: AbortSignal
  ): Promise<void> {
    if (clientSignal.aborted || res.writableEnded) {
      await upstream.body?.cancel().catch(() => {});
      return;
    }

    res.statusCode = upstream.status;
    applyResponseHeaders(upstream, res);

    const noBodyStatus = upstream.status === 204 || upstream.status === 304;
    if (reqMethod === 'HEAD' || noBodyStatus || !upstream.body) {
      await upstream.body?.cancel().catch(() => {});
      res.end();
      return;
    }

    const reader = upstream.body.getReader();
    try {
      while (!clientSignal.aborted && !res.writableEnded) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          const canContinue = res.write(value);
          if (!canContinue) {
            await new Promise<void>((resolveDrain) => {
              const onClose = () => {
                res.off('drain', onDrain);
                resolveDrain();
              };
              const onDrain = () => {
                res.off('close', onClose);
                resolveDrain();
              };
              res.once('drain', onDrain);
              res.once('close', onClose);
            });
          }
        }
      }
    } finally {
      reader.releaseLock();
      if (!res.writableEnded) {
        res.end();
      }
    }
  }

  async function handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void
  ): Promise<void> {
    const cfg = currentConfig;
    const rawUrl = req.url ?? '/';
    const { pathname } = splitRawUrl(rawUrl);

    if (!matchesPrefix(pathname, cfg.prefix)) {
      next();
      return;
    }

    const startedAt = Date.now();
    const method = (req.method ?? 'GET').toUpperCase();
    const targetUrl = buildTargetUrl(cfg.target, rawUrl, cfg.prefix, cfg.stripPrefix);
    const pingUrl = buildPingUrl(cfg.target, rawUrl, cfg.prefix, cfg.stripPrefix, cfg.ping.path);

    const clientController = new AbortController();
    const onResClose = () => {
      if (!res.writableEnded) {
        clientController.abort(new ClientAbortedError());
      }
    };
    res.once('close', onResClose);

    try {
      const body = await readRequestBody(req);
      const forwardHeaders = buildForwardHeaders(req, cfg);

      let replayed = false;

      if (cfg.ping.enabled && !awake) {
        await ensureAwake(pingUrl, clientController.signal);
      }

      let upstream: Response | null = null;
      let forwardError: unknown = null;

      try {
        upstream = await sendForwardFetch(
          targetUrl,
          method,
          forwardHeaders,
          body,
          clientController.signal,
          cfg.timeout
        );
      } catch (err) {
        forwardError = err;
      }

      const needsWakeRetry =
        cfg.ping.enabled &&
        !clientController.signal.aborted &&
        ((forwardError !== null && !(forwardError instanceof ClientAbortedError)) ||
          (upstream !== null && cfg.ping.triggerStatuses.includes(upstream.status)));

      if (needsWakeRetry) {
        const triggerDetail = upstream
          ? `HTTP ${upstream.status}`
          : formatErrorReason(forwardError);
        await upstream?.body?.cancel().catch(() => {});

        awake = false;
        if (cfg.log !== false) {
          logger.info(
            `[demo-api-vite] Upstream asleep or unreachable (${triggerDetail}) on ${method} ${pathname} — starting ping wakeup...`
          );
        }

        await ensureAwake(pingUrl, clientController.signal);

        replayed = true;
        forwardError = null;
        upstream = await sendForwardFetch(
          targetUrl,
          method,
          buildForwardHeaders(req, cfg),
          body,
          clientController.signal,
          cfg.timeout
        );
      }

      if (forwardError !== null) {
        throw forwardError;
      }

      if (!upstream) {
        throw new Error('No response received from ApiHub target.');
      }

      await writeUpstreamResponse(upstream, method, res, clientController.signal);

      logForwardedRequest(logger, cfg.log, {
        method,
        path: rawUrl,
        targetUrl,
        status: upstream.status,
        durationMs: Date.now() - startedAt,
        replayed,
      });
    } catch (err) {
      if (err instanceof ClientAbortedError || clientController.signal.aborted || disposed) {
        return;
      }

      const detail = formatErrorReason(err);
      logger.error(`[demo-api-vite] ${method} ${rawUrl} -> proxy error: ${detail}`);

      if (err instanceof WakeTimeoutError) {
        writeJsonError(res, 504, 'demo-api-vite wake timeout', detail);
        return;
      }

      writeJsonError(res, 502, 'demo-api-vite upstream error', detail);
    } finally {
      res.off('close', onResClose);
    }
  }

  return {
    get config() {
      return currentConfig;
    },
    get isAwake() {
      return awake;
    },
    handleRequest,
    update(newConfig: ResolvedDemoApiConfig) {
      const targetChanged =
        newConfig.target !== currentConfig.target ||
        newConfig.org !== currentConfig.org ||
        newConfig.prefix !== currentConfig.prefix;

      currentConfig = newConfig;

      if (!newConfig.ping.enabled) {
        awake = true;
        activeWakeController?.abort(new Error('Ping disabled by config reload'));
      } else if (targetChanged) {
        awake = false;
        activeWakeController?.abort(new Error('Target changed by config reload'));
      }
    },
    resetWakeState() {
      awake = !currentConfig.ping.enabled;
      activeWakeController?.abort(new Error('Wake state reset'));
    },
    dispose() {
      disposed = true;
      activeWakeController?.abort(new Error('Engine disposed'));
      activeWakePromise = null;
      activeWakeController = null;
      activeWakeWaiters = 0;
    },
  };
}
