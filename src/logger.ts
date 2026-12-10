import type { DemoApiLogger, LogMode } from './types.js';

function formatTimestamp(date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function logForwardedRequest(
  logger: DemoApiLogger,
  logMode: LogMode,
  params: {
    method: string;
    path: string;
    targetUrl: string;
    status: number;
    durationMs: number;
    replayed?: boolean;
  }
): void {
  if (logMode === false) return;

  const method = params.method.toUpperCase().padEnd(6, ' ');
  const suffix = params.replayed ? ' [replayed after wake]' : '';

  if (logMode === 'minimal') {
    logger.info(`[demo-api-vite] ${method} ${params.path} -> ${params.status} (${params.durationMs}ms)${suffix}`);
    return;
  }

  const time = formatTimestamp();
  const extra = logMode === 'verbose' ? ` => ${params.targetUrl}` : '';
  logger.info(
    `[demo-api-vite] ${time} ${method} ${params.path} -> ${params.status} (${params.durationMs}ms)${suffix}${extra}`
  );
}

export function logPingAttempt(
  logger: DemoApiLogger,
  logMode: LogMode,
  params: {
    org: string;
    attempt: number;
    reason: string;
    intervalMs: number;
    pingUrl: string;
  }
): void {
  if (logMode === false) return;
  const seconds = Math.round((params.intervalMs / 1000) * 10) / 10;
  const targetDetail = logMode === 'verbose' ? ` (${params.pingUrl})` : '';
  logger.info(
    `[demo-api-vite] Waiting for API (org: ${params.org}) — ping #${params.attempt} ${params.reason}, retrying in ${seconds}s${targetDetail}`
  );
}

export function logPingReady(
  logger: DemoApiLogger,
  logMode: LogMode,
  params: {
    org: string;
    attempts: number;
    durationMs: number;
  }
): void {
  if (logMode === false) return;
  const seconds = (params.durationMs / 1000).toFixed(1);
  const attemptWord = params.attempts === 1 ? 'ping' : 'pings';
  logger.info(
    `[demo-api-vite] API ready (org: ${params.org}) after ${params.attempts} ${attemptWord} (${seconds}s)`
  );
}
