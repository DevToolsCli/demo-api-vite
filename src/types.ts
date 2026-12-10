export type LogMode = boolean | 'minimal' | 'verbose';

export interface DemoApiLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface DemoApiHeadersConfig {
  /** HTTP header name used to send `org` to ApiHub. Default: `"X-ApiHub-Org"`. */
  org?: string;
  /** HTTP header name used to send `prefix` to ApiHub. Default: `"X-ApiHub-Prefix"`. */
  prefix?: string;
  /** HTTP header name sent during wake-on-request pings. Default: `"X-ApiHub-Ping"`. */
  ping?: string;
}

export interface ResolvedDemoApiHeaders {
  org: string;
  prefix: string;
  ping: string;
}

export interface DemoApiPingConfig {
  /** Enable automatic ping wakeup before/after cold-start failures. Default: `true`. */
  enabled?: boolean;
  /** Milliseconds to wait between ping attempts. Default: `10000` (10s). */
  interval?: number;
  /** Timeout in milliseconds for each individual ping fetch. Default: `10000` (10s). */
  timeout?: number;
  /** HTTP method used for ping requests. Default: `"GET"`. */
  method?: string;
  /**
   * Optional fixed path (relative to `target`) for ping requests.
   * When omitted, pings target the same forwarded pathname as the incoming request
   * so ApiHub knows which service to wake.
   */
  path?: string;
  /** Value sent in the ping header (`headers.ping`). Default: `"true"`. */
  headerValue?: string;
  /**
   * Maximum number of ping attempts before failing with 504.
   * `0` means retry indefinitely until ApiHub responds 200 or the client disconnects.
   * Default: `0`.
   */
  maxAttempts?: number;
  /**
   * HTTP status codes on a normal request that indicate the upstream API went back to sleep
   * and trigger a fresh ping wakeup cycle + single replay.
   * Default: `[502, 503, 504]`.
   */
  triggerStatuses?: number[];
}

export interface ResolvedDemoApiPingConfig {
  enabled: boolean;
  interval: number;
  timeout: number;
  method: string;
  path: string | undefined;
  headerValue: string;
  maxAttempts: number;
  triggerStatuses: number[];
}

/**
 * Configuration shape accepted in `package.json` (`"demoApiVite"`),
 * standalone config files (`demo-api-vite.config.*` / `demo-api-vite.json[c]`),
 * and `defineDemoApiConfig(...)`.
 *
 * After merging all configuration sources, `target`, `org`, and `prefix` are required;
 * every other property is optional.
 */
export interface DemoApiConfig {
  /** Tailscale URL / IP / hostname of the ApiHub server (required). */
  target?: string;
  /** Organization identifier in ApiHub (required). */
  org?: string;
  /** Frontend proxy path prefix, e.g. `"/proxy"` or `"/org"` (required). */
  prefix?: string;
  /**
   * When `false` (default), forwards `/proxy/users` to `<target>/proxy/users`.
   * When `true`, strips `prefix` and forwards to `<target>/users`.
   */
  stripPrefix?: boolean;
  /** Custom HTTP header names sent to ApiHub. */
  headers?: DemoApiHeadersConfig;
  /** Optional static headers appended to every forwarded and ping request. */
  extraHeaders?: Record<string, string>;
  /** Wake-on-request ping loop configuration. */
  ping?: DemoApiPingConfig;
  /** Optional timeout in milliseconds for normal forwarded requests (`0` = no timeout). Default: `0`. */
  timeout?: number;
  /** Vite mode(s) where the plugin activates. Default: `"demo"`. */
  mode?: string | string[];
  /** Explicit boolean override to force enable/disable regardless of Vite mode. */
  enabled?: boolean;
  /** Terminal logging verbosity. Default: `true`. */
  log?: LogMode;
}

export interface DemoApiViteOptions extends DemoApiConfig {
  /** Path to an external config file, or `false` to disable config file lookup. */
  configFile?: string | false;
  /** Key to read from `package.json`. Default: `"demoApiVite"`. */
  packageJsonKey?: string;
  /** Project root directory override (defaults to Vite's resolved root). */
  root?: string;
}

export interface ResolvedDemoApiConfig {
  target: string;
  org: string;
  prefix: string;
  stripPrefix: boolean;
  headers: ResolvedDemoApiHeaders;
  extraHeaders: Record<string, string>;
  ping: ResolvedDemoApiPingConfig;
  timeout: number;
  mode: string | string[];
  enabled: boolean | undefined;
  log: LogMode;
}
