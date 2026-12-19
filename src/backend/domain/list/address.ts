/**
 * The canonical form of a web address, shared by rules and the matcher.
 *
 * Pure and free of Node imports, so the renderer can use it too.
 */

/**
 * Canonical form of a full address: host without `www.`, path without a
 * trailing slash, query preserved, scheme and fragment dropped. Dropping the
 * scheme means one rule covers both http and https.
 */
export function canonicalizeUrl(url: URL): string {
  const host = url.hostname
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/\.$/, "");
  const pathname = url.pathname.replace(/\/+$/, "");
  return `${host}${pathname}${url.search}`;
}
