import { createHash } from 'node:crypto';

/**
 * Read-through cache for public catalogue data (step 05d).
 *
 * Design rules:
 *  - The cache is an optimisation, never a dependency. Every Redis call is
 *    wrapped so a failure degrades to "ask the database" and is logged, never
 *    thrown to the caller.
 *  - Invalidation is a version bump, not a key scan. Every key embeds the
 *    current `catalog:version`; incrementing it orphans all older keys at once
 *    and they die on their own TTL. A reader that loaded stale data right
 *    before a bump can only write under the old version, which nobody reads.
 *  - Every entry has a TTL, so a missed invalidation (for example Redis being
 *    down during an admin write) is bounded by that TTL.
 *
 * The factory takes an already-built client so unit tests can pass a fake.
 * Passing `client: null` yields a disabled cache that always runs the loader.
 */

const VERSION_KEY = 'catalog:version';

/** JSON with sorted keys, so `{a, b}` and `{b, a}` hash to the same cache key. */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }

  if (typeof value.toJSON === 'function') {
    return stableStringify(value.toJSON());
  }

  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }

  const entries = Object.keys(value)
    .sort()
    .filter((key) => value[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`);

  return `{${entries.join(',')}}`;
}

function hashParams(params) {
  return createHash('sha256').update(stableStringify(params)).digest('hex').slice(0, 32);
}

export function createCache({ client = null, logger = console } = {}) {
  function warn(action, error) {
    logger.warn(`[cache] ${action} failed, falling back to the database: ${error.message}`);
  }

  /**
   * @param {string} kind        entry family, e.g. `products` or `product`
   * @param {unknown} params     anything that changes the result (filters, slug)
   * @param {number} ttlSeconds  how long the entry may be served
   * @param {() => Promise<unknown>} loader  the real database read
   */
  async function getOrSet(kind, params, ttlSeconds, loader) {
    if (!client) return loader();

    let key = null;

    try {
      const version = (await client.get(VERSION_KEY)) ?? '0';
      key = `catalog:v${version}:${kind}:${hashParams(params)}`;

      const hit = await client.get(key);
      if (hit !== null) return JSON.parse(hit);
    } catch (error) {
      warn(`read of ${kind}`, error);
    }

    // Loader errors (for example a 404) are the caller's business and are
    // never cached, so this call is deliberately outside the try block.
    const value = await loader();

    if (key && value !== undefined) {
      try {
        await client.set(key, JSON.stringify(value), 'EX', ttlSeconds);
      } catch (error) {
        warn(`write of ${kind}`, error);
      }
    }

    return value;
  }

  /** Orphans every catalogue entry. Call after the database write has committed. */
  async function invalidate() {
    if (!client) return;

    try {
      await client.incr(VERSION_KEY);
    } catch (error) {
      warn('invalidation', error);
    }
  }

  return { getOrSet, invalidate, enabled: client !== null };
}
