import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  DemoApiConfig,
  DemoApiLogger,
  DemoApiViteOptions,
  ResolvedDemoApiConfig,
  ResolvedDemoApiHeaders,
  ResolvedDemoApiPingConfig,
} from '../types.js';
import { parseJsonc } from './jsonc.js';

export const DEFAULT_MODE = 'demo';
export const DEFAULT_PACKAGE_JSON_KEY = 'demoApiVite';

export const DEFAULT_HEADERS: Readonly<ResolvedDemoApiHeaders> = Object.freeze({
  org: 'X-ApiHub-Org',
  prefix: 'X-ApiHub-Prefix',
  ping: 'X-ApiHub-Ping',
});

export const DEFAULT_PING_CONFIG: Readonly<ResolvedDemoApiPingConfig> = Object.freeze({
  enabled: true,
  interval: 10_000,
  timeout: 10_000,
  method: 'GET',
  path: undefined,
  headerValue: 'true',
  maxAttempts: 0,
  triggerStatuses: [502, 503, 504],
});

const AUTO_CONFIG_FILES = [
  'demo-api-vite.config.ts',
  'demo-api-vite.config.mts',
  'demo-api-vite.config.mjs',
  'demo-api-vite.config.js',
  'demo-api-vite.jsonc',
  'demo-api-vite.json',
] as const;

export type JsModuleLoader = (filePath: string) => Promise<Record<string, unknown>>;

export interface LoadedRawDemoApiConfig {
  merged: DemoApiConfig;
  packageJsonPath: string | null;
  configFilePath: string | null;
}

export interface LoadedResolvedDemoApiConfig {
  config: ResolvedDemoApiConfig;
  packageJsonPath: string | null;
  configFilePath: string | null;
}

/**
 * Helper for TypeScript autocomplete in `demo-api-vite.config.ts`.
 */
export function defineDemoApiConfig(config: DemoApiConfig): DemoApiConfig {
  return config;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function findNearestPackageJson(startDir: string): string | null {
  let current = resolve(startDir);
  while (true) {
    const candidate = join(current, 'package.json');
    if (existsSync(candidate)) {
      return candidate;
    }
    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function readPackageJsonConfig(
  rootDir: string,
  packageJsonKey: string,
  logger?: DemoApiLogger
): { config: DemoApiConfig; path: string | null } {
  const pkgPath = findNearestPackageJson(rootDir);
  if (!pkgPath) {
    return { config: {}, path: null };
  }

  try {
    const raw = readFileSync(pkgPath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const section = parsed[packageJsonKey];
    if (section === undefined) {
      return { config: {}, path: pkgPath };
    }
    if (!isPlainObject(section)) {
      logger?.warn(
        `[demo-api-vite] Ignoring "${packageJsonKey}" in ${pkgPath}: expected a JSON object.`
      );
      return { config: {}, path: pkgPath };
    }
    return { config: section as DemoApiConfig, path: pkgPath };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`[demo-api-vite] Failed to parse ${pkgPath}: ${message}`);
  }
}

function findConfigFile(rootDir: string, configFileOption: string | false | undefined): string | null {
  if (configFileOption === false) {
    return null;
  }

  if (typeof configFileOption === 'string') {
    const explicitPath = isAbsolute(configFileOption)
      ? configFileOption
      : resolve(rootDir, configFileOption);
    if (!existsSync(explicitPath)) {
      throw new Error(`[demo-api-vite] Configured configFile not found: ${explicitPath}`);
    }
    return explicitPath;
  }

  for (const filename of AUTO_CONFIG_FILES) {
    const candidate = join(rootDir, filename);
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

async function loadExternalConfigFile(
  filePath: string,
  jsLoader?: JsModuleLoader
): Promise<DemoApiConfig> {
  const ext = extname(filePath).toLowerCase();

  if (ext === '.json' || ext === '.jsonc') {
    const raw = readFileSync(filePath, 'utf8');
    const parsed = parseJsonc(raw);
    if (!isPlainObject(parsed)) {
      throw new Error(`[demo-api-vite] Config file ${filePath} must export a JSON object.`);
    }
    return parsed as DemoApiConfig;
  }

  if (ext === '.js' || ext === '.mjs' || ext === '.ts' || ext === '.mts') {
    let mod: Record<string, unknown>;
    if (jsLoader) {
      mod = await jsLoader(filePath);
    } else {
      const fileUrl = `${pathToFileURL(filePath).href}?t=${Date.now()}`;
      mod = (await import(fileUrl)) as Record<string, unknown>;
    }
    const rawExport = 'default' in mod ? mod.default : mod;
    const evaluated = typeof rawExport === 'function' ? await rawExport() : rawExport;
    if (!isPlainObject(evaluated)) {
      throw new Error(`[demo-api-vite] Config file ${filePath} must default-export a config object.`);
    }
    return evaluated as DemoApiConfig;
  }

  throw new Error(`[demo-api-vite] Unsupported config file extension "${ext}" (${filePath}).`);
}

function mergeDemoApiConfigs(...configs: Array<DemoApiConfig | undefined>): DemoApiConfig {
  const result: DemoApiConfig = {};

  for (const cfg of configs) {
    if (!cfg) continue;

    if (cfg.target !== undefined) result.target = cfg.target;
    if (cfg.org !== undefined) result.org = cfg.org;
    if (cfg.prefix !== undefined) result.prefix = cfg.prefix;
    if (cfg.stripPrefix !== undefined) result.stripPrefix = cfg.stripPrefix;
    if (cfg.timeout !== undefined) result.timeout = cfg.timeout;
    if (cfg.mode !== undefined) result.mode = cfg.mode;
    if (cfg.enabled !== undefined) result.enabled = cfg.enabled;
    if (cfg.log !== undefined) result.log = cfg.log;

    if (cfg.headers) {
      result.headers = {
        ...result.headers,
        ...cfg.headers,
      };
    }

    if (cfg.extraHeaders) {
      result.extraHeaders = {
        ...result.extraHeaders,
        ...cfg.extraHeaders,
      };
    }

    if (cfg.ping) {
      result.ping = {
        ...result.ping,
        ...cfg.ping,
      };
    }
  }

  return result;
}

export function normalizeTarget(rawTarget: string): string {
  const trimmed = rawTarget.trim();
  if (!trimmed) {
    throw new Error('[demo-api-vite] "target" must be a non-empty URL (e.g. "http://100.x.x.x:8080").');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      `[demo-api-vite] Invalid "target" URL "${rawTarget}". Expected an http:// or https:// URL.`
    );
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `[demo-api-vite] Unsupported protocol "${parsed.protocol}" in "target". Use http:// or https://.`
    );
  }

  return trimmed.replace(/\/+$/, '');
}

export function normalizePrefix(rawPrefix: string): string {
  const trimmed = rawPrefix.trim();
  if (!trimmed) {
    throw new Error('[demo-api-vite] "prefix" must be a non-empty path prefix (e.g. "/proxy").');
  }

  const withLeadingSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  if (withLeadingSlash === '/') {
    return '/';
  }
  return withLeadingSlash.replace(/\/+$/, '');
}

function normalizeHeaderName(value: string | undefined, fallback: string, key: string): string {
  const resolved = (value ?? fallback).trim();
  if (!resolved) {
    throw new Error(`[demo-api-vite] "headers.${key}" must be a non-empty HTTP header name.`);
  }
  return resolved;
}

/**
 * Validates and finalizes a merged `DemoApiConfig`.
 * Enforces that `target`, `org`, and `prefix` are present; applies defaults to every other option.
 */
export function resolveDemoApiConfig(merged: DemoApiConfig): ResolvedDemoApiConfig {
  const missing: string[] = [];
  if (typeof merged.target !== 'string' || !merged.target.trim()) missing.push('target');
  if (typeof merged.org !== 'string' || !merged.org.trim()) missing.push('org');
  if (typeof merged.prefix !== 'string' || !merged.prefix.trim()) missing.push('prefix');

  if (missing.length > 0) {
    throw new Error(
      `[demo-api-vite] Missing required option(s): ${missing.join(', ')}. ` +
        `Provide them in vite.config.ts, package.json ("${DEFAULT_PACKAGE_JSON_KEY}"), or a demo-api-vite config file.`
    );
  }

  const target = normalizeTarget(merged.target!);
  const org = merged.org!.trim();
  const prefix = normalizePrefix(merged.prefix!);

  const headers: ResolvedDemoApiHeaders = {
    org: normalizeHeaderName(merged.headers?.org, DEFAULT_HEADERS.org, 'org'),
    prefix: normalizeHeaderName(merged.headers?.prefix, DEFAULT_HEADERS.prefix, 'prefix'),
    ping: normalizeHeaderName(merged.headers?.ping, DEFAULT_HEADERS.ping, 'ping'),
  };

  const pingInput = merged.ping ?? {};
  const interval = pingInput.interval ?? DEFAULT_PING_CONFIG.interval;
  const pingTimeout = pingInput.timeout ?? DEFAULT_PING_CONFIG.timeout;
  const maxAttempts = pingInput.maxAttempts ?? DEFAULT_PING_CONFIG.maxAttempts;

  if (!Number.isFinite(interval) || interval <= 0) {
    throw new Error(`[demo-api-vite] "ping.interval" must be a positive number (received ${interval}).`);
  }
  if (!Number.isFinite(pingTimeout) || pingTimeout <= 0) {
    throw new Error(`[demo-api-vite] "ping.timeout" must be a positive number (received ${pingTimeout}).`);
  }
  if (!Number.isFinite(maxAttempts) || maxAttempts < 0) {
    throw new Error(
      `[demo-api-vite] "ping.maxAttempts" must be >= 0 (0 = unlimited, received ${maxAttempts}).`
    );
  }

  const requestTimeout = merged.timeout ?? 0;
  if (!Number.isFinite(requestTimeout) || requestTimeout < 0) {
    throw new Error(`[demo-api-vite] "timeout" must be >= 0 (received ${requestTimeout}).`);
  }

  const pingPath =
    typeof pingInput.path === 'string' && pingInput.path.trim()
      ? pingInput.path.trim().startsWith('/')
        ? pingInput.path.trim()
        : `/${pingInput.path.trim()}`
      : undefined;

  const ping: ResolvedDemoApiPingConfig = {
    enabled: pingInput.enabled ?? DEFAULT_PING_CONFIG.enabled,
    interval,
    timeout: pingTimeout,
    method: (pingInput.method ?? DEFAULT_PING_CONFIG.method).trim().toUpperCase() || 'GET',
    path: pingPath,
    headerValue: pingInput.headerValue ?? DEFAULT_PING_CONFIG.headerValue,
    maxAttempts,
    triggerStatuses: Array.isArray(pingInput.triggerStatuses)
      ? [...pingInput.triggerStatuses]
      : [...DEFAULT_PING_CONFIG.triggerStatuses],
  };

  const extraHeaders: Record<string, string> = {};
  if (merged.extraHeaders) {
    for (const [key, value] of Object.entries(merged.extraHeaders)) {
      if (value !== undefined) {
        extraHeaders[key] = String(value);
      }
    }
  }

  return {
    target,
    org,
    prefix,
    stripPrefix: merged.stripPrefix ?? false,
    headers,
    extraHeaders,
    ping,
    timeout: requestTimeout,
    mode: merged.mode ?? DEFAULT_MODE,
    enabled: merged.enabled,
    log: merged.log ?? true,
  };
}

/**
 * Loads and merges configuration from:
 * 1. `package.json` (`packageJsonKey`, default `"demoApiVite"`)
 * 2. Standalone config file (autodetected or `configFile`)
 * 3. Direct options passed to `demoApiVite(options)`
 *
 * Does not enforce required fields yet so callers can check `mode` / `enabled` first.
 */
export async function loadRawDemoApiConfig(
  rootDir: string,
  options: DemoApiViteOptions = {},
  jsLoader?: JsModuleLoader,
  logger?: DemoApiLogger
): Promise<LoadedRawDemoApiConfig> {
  const packageJsonKey = options.packageJsonKey ?? DEFAULT_PACKAGE_JSON_KEY;
  const pkgResult = readPackageJsonConfig(rootDir, packageJsonKey, logger);

  const configFilePath = findConfigFile(rootDir, options.configFile);
  const externalConfig = configFilePath
    ? await loadExternalConfigFile(configFilePath, jsLoader)
    : {};

  const merged = mergeDemoApiConfigs(pkgResult.config, externalConfig, options);

  return {
    merged,
    packageJsonPath: pkgResult.path,
    configFilePath,
  };
}

/**
 * Loads, merges, and validates configuration (enforcing required `target`, `org`, `prefix`).
 */
export async function loadResolvedDemoApiConfig(
  rootDir: string,
  options: DemoApiViteOptions = {},
  jsLoader?: JsModuleLoader,
  logger?: DemoApiLogger
): Promise<LoadedResolvedDemoApiConfig> {
  const raw = await loadRawDemoApiConfig(rootDir, options, jsLoader, logger);
  return {
    config: resolveDemoApiConfig(raw.merged),
    packageJsonPath: raw.packageJsonPath,
    configFilePath: raw.configFilePath,
  };
}
