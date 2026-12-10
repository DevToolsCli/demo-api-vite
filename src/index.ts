import { existsSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { Plugin, PreviewServer, ResolvedConfig, ViteDevServer } from 'vite';
import {
  DEFAULT_HEADERS,
  DEFAULT_MODE,
  DEFAULT_PACKAGE_JSON_KEY,
  DEFAULT_PING_CONFIG,
  defineDemoApiConfig,
  loadRawDemoApiConfig,
  loadResolvedDemoApiConfig,
  normalizePrefix,
  normalizeTarget,
  resolveDemoApiConfig,
  type JsModuleLoader,
} from './config/load-config.js';
import { createDemoApiEngine, type DemoApiEngine, type FetchLike } from './proxy/engine.js';
import { buildPingUrl, buildTargetUrl, matchesPrefix } from './proxy/url.js';
import type { DemoApiLogger, DemoApiViteOptions } from './types.js';

export {
  DEFAULT_HEADERS,
  DEFAULT_MODE,
  DEFAULT_PACKAGE_JSON_KEY,
  DEFAULT_PING_CONFIG,
  defineDemoApiConfig,
  loadRawDemoApiConfig,
  loadResolvedDemoApiConfig,
  normalizePrefix,
  normalizeTarget,
  resolveDemoApiConfig,
};
export { createDemoApiEngine, type DemoApiEngine, type FetchLike };
export { buildPingUrl, buildTargetUrl, matchesPrefix };
export type {
  DemoApiConfig,
  DemoApiHeadersConfig,
  DemoApiLogger,
  DemoApiPingConfig,
  DemoApiViteOptions,
  LogMode,
  ResolvedDemoApiConfig,
  ResolvedDemoApiHeaders,
  ResolvedDemoApiPingConfig,
} from './types.js';

function isDemoModeActive(
  viteMode: string,
  enabledOption: boolean | undefined,
  modeOption: string | string[] | undefined
): boolean {
  if (typeof enabledOption === 'boolean') {
    return enabledOption;
  }
  const allowedModes = Array.isArray(modeOption)
    ? modeOption
    : [modeOption ?? DEFAULT_MODE];
  return allowedModes.includes(viteMode);
}

function createDebouncedWatcher(
  filePath: string,
  onChange: () => void,
  debounceMs = 120
): FSWatcher | null {
  const dir = dirname(filePath);
  const targetName = basename(filePath);
  if (!existsSync(dir)) return null;

  let timer: NodeJS.Timeout | null = null;
  try {
    return watch(dir, { persistent: false }, (_eventType, changedFilename) => {
      if (changedFilename && changedFilename !== targetName) {
        return;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        onChange();
      }, debounceMs);
    });
  } catch {
    return null;
  }
}

/**
 * Vite plugin that connects `vite --mode demo` and `vite preview --mode demo`
 * to a wake-on-request ApiHub server over HTTP `fetch`, attaching configurable
 * metadata headers and pinging every 10s until the API wakes up with HTTP 200.
 */
export function demoApiVite(options: DemoApiViteOptions = {}): Plugin {
  let viteConfig: ResolvedConfig | null = null;
  let rootDir = options.root ?? process.cwd();
  let engine: DemoApiEngine | null = null;
  let watchers: FSWatcher[] = [];

  const cleanup = () => {
    for (const w of watchers) {
      try {
        w.close();
      } catch {
        // ignore watcher close errors
      }
    }
    watchers = [];
    engine?.dispose();
    engine = null;
  };

  const makeLogger = (cfg: ResolvedConfig | null): DemoApiLogger => ({
    info: (msg) => (cfg ? cfg.logger.info(msg) : console.log(msg)),
    warn: (msg) => (cfg ? cfg.logger.warn(msg) : console.warn(msg)),
    error: (msg) => (cfg ? cfg.logger.error(msg) : console.error(msg)),
  });

  async function mountMiddleware(
    server: ViteDevServer | PreviewServer,
    isDevServer: boolean
  ): Promise<void> {
    const logger = makeLogger(viteConfig);
    const viteMode = viteConfig?.mode ?? process.env.NODE_ENV ?? 'development';

    const jsLoader: JsModuleLoader | undefined = isDevServer
      ? async (filePath: string) => {
          const devServer = server as ViteDevServer;
          const existing = devServer.moduleGraph.getModulesByFile(filePath);
          if (existing) {
            for (const mod of existing) {
              devServer.moduleGraph.invalidateModule(mod);
            }
          }
          return devServer.ssrLoadModule(filePath);
        }
      : undefined;

    const rawLoaded = await loadRawDemoApiConfig(rootDir, options, jsLoader, logger);

    // Check mode BEFORE validating required fields so non-demo modes are completely untouched
    const active = isDemoModeActive(viteMode, rawLoaded.merged.enabled, rawLoaded.merged.mode);
    if (!active) {
      return;
    }

    const resolvedConfig = resolveDemoApiConfig(rawLoaded.merged);

    cleanup();
    engine = createDemoApiEngine({
      config: resolvedConfig,
      logger,
    });

    const configSummary = rawLoaded.configFilePath
      ? `, config: ${basename(rawLoaded.configFilePath)}`
      : rawLoaded.packageJsonPath
        ? ', config: package.json'
        : '';

    const prefixMode = resolvedConfig.stripPrefix ? 'strip' : 'keep';
    const pingSummary = resolvedConfig.ping.enabled
      ? `, ping: ${resolvedConfig.ping.interval / 1000}s (${resolvedConfig.headers.ping})`
      : ', ping: off';

    logger.info(
      `[demo-api-vite] Active in mode "${viteMode}" — ${resolvedConfig.prefix} (${prefixMode}) -> ${resolvedConfig.target} [org: ${resolvedConfig.org}${pingSummary}${configSummary}]`
    );

    // Register HTTP middleware BEFORE Vite's internal proxy middleware
    server.middlewares.use((req, res, next) => {
      if (!engine) {
        next();
        return;
      }
      engine.handleRequest(req, res, next).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        logger.error(`[demo-api-vite] Unhandled error forwarding ${req.method} ${req.url}: ${message}`);
        if (!res.headersSent) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: 'demo-api-vite internal error', message }));
        }
      });
    });

    // Hot-reload watchers for package.json and external configFile
    const reloadConfig = () => {
      loadResolvedDemoApiConfig(rootDir, options, jsLoader, logger)
        .then((reloaded) => {
          engine?.update(reloaded.config);
          logger.info(
            `[demo-api-vite] Reloaded config — ${reloaded.config.prefix} -> ${reloaded.config.target} [org: ${reloaded.config.org}]`
          );
        })
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          logger.error(`[demo-api-vite] Failed to reload config: ${message}`);
        });
    };

    const watchedPaths = new Set<string>();
    const watchFile = (filePath: string | null) => {
      if (!filePath || watchedPaths.has(filePath)) return;
      watchedPaths.add(filePath);
      const w = createDebouncedWatcher(filePath, reloadConfig);
      if (w) watchers.push(w);
    };

    watchFile(rawLoaded.packageJsonPath);
    watchFile(rawLoaded.configFilePath);

    server.httpServer?.once('close', cleanup);
  }

  return {
    name: 'demo-api-vite',

    configResolved(config) {
      viteConfig = config;
      rootDir = options.root ?? config.root ?? process.cwd();
    },

    async configureServer(server) {
      await mountMiddleware(server, true);
    },

    async configurePreviewServer(server) {
      await mountMiddleware(server, false);
    },

    closeBundle() {
      cleanup();
    },
  };
}

export default demoApiVite;
