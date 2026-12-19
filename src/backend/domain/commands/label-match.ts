/**
 * Resolving the names people use to the things Block List stores — the
 * matching half of ScreenControl's `CommandValidator`.
 *
 * Case-insensitive exact match first, then a unique prefix, then a unique
 * substring. Anything else — several candidates, or none — becomes a question
 * rather than a guess, which is what lets an agent say "Morning" and have it
 * land on "Morning Hook", but never on the wrong list.
 *
 * Pure: nothing here touches disk or the network.
 */

export type Match<T> =
  | { kind: "one"; value: T }
  | { kind: "several"; values: T[] }
  | { kind: "none" };

export function matchByLabel<T>(query: string, items: T[], label: (item: T) => string): Match<T> {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return { kind: "none" };

  const exact = items.filter((item) => label(item).toLowerCase() === q);
  if (exact.length === 1) return { kind: "one", value: exact[0] };
  if (exact.length > 1) return { kind: "several", values: exact };

  const prefix = items.filter((item) => label(item).toLowerCase().startsWith(q));
  if (prefix.length === 1) return { kind: "one", value: prefix[0] };

  const contains = items.filter((item) => label(item).toLowerCase().includes(q));
  if (contains.length === 1) return { kind: "one", value: contains[0] };

  const candidates = [...new Set([...prefix, ...contains])];
  return candidates.length === 0 ? { kind: "none" } : { kind: "several", values: candidates };
}

/** Bundle-id shaped: reverse-DNS, no spaces. `com.hnc.Discord`, not `Discord`. */
export function looksLikeBundleId(value: string): boolean {
  return /^[a-z0-9][a-z0-9_-]*(\.[a-z0-9_-]+)+$/i.test(value.trim());
}
