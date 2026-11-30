export const PUBLIC_PATH_PREFIXES = ["/auth"] as const;
export const API_PATH_PREFIX = "/api";

const TRAVERSAL_OR_ENCODED_RE = /(?:^|\/)\.\.(?:\/|$)|\\|%2e|%2f|%5c/i;

export function isSegmentPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function hasUnsafePathSequence(pathname: string): boolean {
  return TRAVERSAL_OR_ENCODED_RE.test(pathname);
}

/**
 * Determines whether an unauthenticated request should receive a 307 redirect
 * to /auth/login. API routes are excluded so their route handlers can return
 * structured JSON 401 responses instead of HTML/text redirects.
 */
export function shouldRedirectToLogin(
  pathname: string,
  hasUser: boolean,
): boolean {
  if (hasUser) {
    return false;
  }

  if (hasUnsafePathSequence(pathname)) {
    return true;
  }

  if (pathname === "/") {
    return false;
  }

  if (PUBLIC_PATH_PREFIXES.some((prefix) => isSegmentPrefix(pathname, prefix))) {
    return false;
  }

  if (isSegmentPrefix(pathname, API_PATH_PREFIX)) {
    return false;
  }

  return true;
}

/**
 * Copies Set-Cookie updates (e.g. cleared/refreshed Supabase auth cookies)
 * onto a replacement response such as a redirect so browser state stays in sync.
 */
export function copyResponseCookies<
  TCookie extends { name: string; value: string },
>(
  source: { cookies: { getAll(): readonly TCookie[] } },
  target: { cookies: { set(cookie: NoInfer<TCookie>): unknown } },
): void {
  for (const cookie of source.cookies.getAll()) {
    target.cookies.set(cookie);
  }
}
