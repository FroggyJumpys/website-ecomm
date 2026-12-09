# 05d: Redis caching

- **Status:** Awaiting review
- **Author:** <your name / executing model>
- **Reviewer:** <reviewing session/model> (AI reviewer)

> Align the headings with `.reviews/_TEMPLATE.md` before committing.

## Summary

Read-through Redis cache for public catalogue reads (categories, brands, filter options, product list, product detail, related products). Entries have bounded TTLs. Admin catalogue writes invalidate explicitly by bumping a version key. If Redis is unset, disabled or unreachable, the API reads from PostgreSQL as before.

## Files added / changed

- Added `server/src/lib/cache.js`: cache factory (`getOrSet`, `invalidate`), no env or Redis import so it is unit-testable.
- Added `server/src/lib/catalogCache.js`: ioredis client wired from env, plus `closeCatalogCache()`.
- Added `server/src/lib/cache.test.js`: unit tests with a fake client.
- Changed `server/src/services/catalog.js`: public reads go through the cache.
- Changed `server/src/services/admin-catalog.js`: every write invalidates after the store call returns.
- Changed `server/src/config/env.js`: `REDIS_URL`, `CACHE_ENABLED`, three TTL settings.
- Changed `server/.env.example` and `docker-compose.yml` (new `redis` service).
- Dependency: `ioredis` (installed with `npm install ioredis -w server`).

## How to run and verify

1. `npm install ioredis -w server`
2. `docker compose up -d db redis`, set `REDIS_URL=redis://localhost:6379` in `server/.env`.
3. `npm run test -w server` (unit tests in `cache.test.js` pass).
4. `npm run dev`, then `curl -s localhost:4000/api/v1/products` twice and `docker exec ba_dekor-redis redis-cli --scan --pattern 'catalog:*'`: keys exist after the first call.
5. As admin, edit a product, then re-run the scan: `catalog:version` incremented and the public detail reflects the change.
6. `docker compose stop redis`, call the products endpoint again: still 200 from PostgreSQL, one warning logged.
7. `npm run lint`.

## Decisions and trade-offs

- **Version bump instead of key deletion.** One `INCR` orphans every catalogue key, no `SCAN`. Costs one extra `GET` per read.
- **Invalidation after the store call returns**, i.e. after its transaction commits. A reader cannot re-cache pre-write data under the new version.
- **TTL is the safety net.** If Redis is down during an admin write, stale data lives at most the TTL (60 s lists, 120 s detail, 600 s taxonomy).
- **Fail open.** `enableOfflineQueue: false`, 250 ms command timeout, `lazyConnect`; Redis errors are logged and never reach the client or block startup.
- **Not cached:** sessions, carts, checkout, orders, payments, admin reads.

## Not done

- No cache stampede protection (single-flight); acceptable at this scale.
- No metrics beyond warning logs.

## Open questions for the reviewer

- Does `db/catalog.js` return anything per-user (e.g. wishlist flags)? If so that field must not be cached.
- Checkout (04g) and order cancellation (admin 04i, later 05f) change stock. Should they call `catalogCache.invalidate()` after commit, or is TTL staleness of displayed stock acceptable? Product decision for the team.

## Reviewer feedback

_(empty)_
