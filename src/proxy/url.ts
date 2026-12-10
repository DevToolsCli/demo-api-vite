/**
 * Checks whether an incoming request pathname matches the configured proxy prefix,
 * respecting path segment boundaries (so `"/proxy"` matches `"/proxy"` and `"/proxy/users"`,
 * but NOT `"/proxy-other"`).
 */
export function matchesPrefix(pathname: string, normalizedPrefix: string): boolean {
  if (normalizedPrefix === '/') {
    return pathname.startsWith('/');
  }
  if (pathname === normalizedPrefix) {
    return true;
  }
  return pathname.startsWith(`${normalizedPrefix}/`);
}

/**
 * Splits a raw Node `req.url` into pathname and raw search string (`?a=1`).
 */
export function splitRawUrl(rawUrl: string): { pathname: string; search: string } {
  const queryIndex = rawUrl.indexOf('?');
  if (queryIndex === -1) {
    return { pathname: rawUrl || '/', search: '' };
  }
  return {
    pathname: rawUrl.slice(0, queryIndex) || '/',
    search: rawUrl.slice(queryIndex),
  };
}

/**
 * Builds the upstream ApiHub target URL from the incoming raw URL.
 *
 * - `stripPrefix: false` (default): `/proxy/users?page=1` -> `<target>/proxy/users?page=1`
 * - `stripPrefix: true`: `/proxy/users?page=1` -> `<target>/users?page=1`
 */
export function buildTargetUrl(
  normalizedTarget: string,
  rawUrl: string,
  normalizedPrefix: string,
  stripPrefix: boolean
): string {
  const { pathname, search } = splitRawUrl(rawUrl);

  let forwardPath = pathname;
  if (stripPrefix && normalizedPrefix !== '/') {
    if (pathname === normalizedPrefix) {
      forwardPath = '/';
    } else if (pathname.startsWith(`${normalizedPrefix}/`)) {
      forwardPath = pathname.slice(normalizedPrefix.length);
    }
  }

  if (!forwardPath.startsWith('/')) {
    forwardPath = `/${forwardPath}`;
  }

  return `${normalizedTarget}${forwardPath}${search}`;
}

/**
 * Builds the URL used for wake-on-request ping requests.
 * If `pingPath` is explicitly configured, targets `<target><pingPath>`.
 * Otherwise targets `<target><forwardedPathname>` (without query string) so ApiHub
 * knows which API route is being requested.
 */
export function buildPingUrl(
  normalizedTarget: string,
  rawUrl: string,
  normalizedPrefix: string,
  stripPrefix: boolean,
  pingPath: string | undefined
): string {
  if (pingPath) {
    const cleanPath = pingPath.startsWith('/') ? pingPath : `/${pingPath}`;
    return `${normalizedTarget}${cleanPath}`;
  }

  const { pathname } = splitRawUrl(rawUrl);
  return buildTargetUrl(normalizedTarget, pathname, normalizedPrefix, stripPrefix);
}
