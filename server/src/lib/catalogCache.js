import Redis from 'ioredis';
import { env } from '../config/env.js';
import { createCache } from './cache.js';

/**
 * The process-wide catalogue cache. Without `REDIS_URL`, or with
 * `CACHE_ENABLED=false`, no connection is made and the cache is a pass-through.
 *
 * The client never blocks startup (`lazyConnect`), never queues commands while
 * disconnected (`enableOfflineQueue: false`) and gives up on a slow command
 * quickly (`commandTimeout`), so a dead Redis costs a request a few
 * milliseconds, not a hang. It keeps reconnecting in the background.
 */
function createClient() {
  if (!env.CACHE_ENABLED || !env.REDIS_URL) return null;

  const client = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 2000,
    commandTimeout: 250,
    retryStrategy: (attempt) => Math.min(attempt * 500, 10_000),
  });

  // Without a listener an 'error' event would crash the process.
  client.on('error', (error) => {
    console.warn(`[cache] Redis error: ${error.message}`);
  });

  client.connect().catch(() => {});

  return client;
}

const client = createClient();

export const catalogCache = createCache({ client });

/** For graceful shutdown and test teardown, so an open socket cannot keep the process alive. */
export async function closeCatalogCache() {
  if (!client) return;

  try {
    await client.quit();
  } catch {
    client.disconnect();
  }
}
