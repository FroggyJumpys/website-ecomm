import { describe, expect, it, vi } from 'vitest';
import { createCache, stableStringify } from '../lib/cache.js';

function createFakeClient() {
  const store = new Map();
  const writes = [];
  let down = false;

  const guard = () => {
    if (down) throw new Error('Redis is down');
  };

  return {
    store,
    writes,
    setDown(value) {
      down = value;
    },
    async get(key) {
      guard();
      return store.get(key) ?? null;
    },
    async set(key, value, mode, ttl) {
      guard();
      store.set(key, value);
      writes.push({ key, mode, ttl });
      return 'OK';
    },
    async incr(key) {
      guard();
      const next = Number(store.get(key) ?? 0) + 1;
      store.set(key, String(next));
      return next;
    },
  };
}

function setup() {
  const client = createFakeClient();
  const logger = { warn: vi.fn() };
  return { client, logger, cache: createCache({ client, logger }) };
}

describe('stableStringify', () => {
  it('ignores key order and undefined values', () => {
    expect(stableStringify({ b: 1, a: [2, { d: 1, c: undefined }] })).toBe(
      stableStringify({ a: [2, { d: 1 }], b: 1 }),
    );
  });
});

describe('cache hits and misses', () => {
  it('runs the loader once, then serves the stored value', async () => {
    const { cache } = setup();
    const loader = vi.fn().mockResolvedValue({ items: [1, 2] });

    const first = await cache.getOrSet('products', { page: 1 }, 60, loader);
    const second = await cache.getOrSet('products', { page: 1 }, 60, loader);

    expect(first).toEqual({ items: [1, 2] });
    expect(second).toEqual({ items: [1, 2] });
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('treats different params as different entries and key order as irrelevant', async () => {
    const { cache } = setup();
    const loader = vi.fn().mockResolvedValue('x');

    await cache.getOrSet('products', { page: 1, sort: 'new' }, 60, loader);
    await cache.getOrSet('products', { sort: 'new', page: 1 }, 60, loader);
    await cache.getOrSet('products', { page: 2, sort: 'new' }, 60, loader);

    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('stores entries with the requested TTL', async () => {
    const { cache, client } = setup();

    await cache.getOrSet('categories', {}, 600, async () => ['a']);

    expect(client.writes).toHaveLength(1);
    expect(client.writes[0]).toMatchObject({ mode: 'EX', ttl: 600 });
  });

  it('does not cache loader errors or undefined results', async () => {
    const { cache, client } = setup();
    const failing = vi.fn().mockRejectedValue(new Error('not found'));

    await expect(cache.getOrSet('product', { slug: 'x' }, 60, failing)).rejects.toThrow('not found');
    await cache.getOrSet('product', { slug: 'y' }, 60, async () => undefined);

    expect(client.writes).toHaveLength(0);
  });
});

describe('invalidation', () => {
  it('forces the next read to hit the loader again', async () => {
    const { cache } = setup();
    const loader = vi.fn().mockResolvedValueOnce('old').mockResolvedValueOnce('new');

    expect(await cache.getOrSet('product', { slug: 'a' }, 60, loader)).toBe('old');
    await cache.invalidate();
    expect(await cache.getOrSet('product', { slug: 'a' }, 60, loader)).toBe('new');
    expect(loader).toHaveBeenCalledTimes(2);
  });
});

describe('failover', () => {
  it('answers from the loader when Redis is down, without throwing', async () => {
    const { cache, client, logger } = setup();
    client.setDown(true);

    const value = await cache.getOrSet('products', {}, 60, async () => 'from-db');

    expect(value).toBe('from-db');
    expect(logger.warn).toHaveBeenCalled();
  });

  it('does not throw when invalidation cannot reach Redis', async () => {
    const { cache, client, logger } = setup();
    client.setDown(true);

    await expect(cache.invalidate()).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('recovers once Redis comes back', async () => {
    const { cache, client } = setup();
    const loader = vi.fn().mockResolvedValue('v');

    client.setDown(true);
    await cache.getOrSet('products', {}, 60, loader);
    client.setDown(false);
    await cache.getOrSet('products', {}, 60, loader);
    await cache.getOrSet('products', {}, 60, loader);

    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('ignores a corrupt cached value and reloads', async () => {
    const { cache, client } = setup();
    const loader = vi.fn().mockResolvedValue({ ok: true });

    await cache.getOrSet('products', {}, 60, loader);
    const [{ key }] = client.writes;
    client.store.set(key, '{not json');

    expect(await cache.getOrSet('products', {}, 60, loader)).toEqual({ ok: true });
    expect(loader).toHaveBeenCalledTimes(2);
  });
});

describe('disabled cache', () => {
  it('always runs the loader', async () => {
    const cache = createCache({ client: null });
    const loader = vi.fn().mockResolvedValue(1);

    await cache.getOrSet('products', {}, 60, loader);
    await cache.getOrSet('products', {}, 60, loader);
    await cache.invalidate();

    expect(cache.enabled).toBe(false);
    expect(loader).toHaveBeenCalledTimes(2);
  });
});
