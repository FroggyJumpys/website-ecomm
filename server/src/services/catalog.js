import { AppError } from '../lib/errors.js';
import { catalogCache } from '../lib/catalogCache.js';
import { env } from '../config/env.js';
import {
  listProducts,
  findProductBySlug,
  listRelatedProducts,
  listCategories,
  listBrands,
  listFilterOptions,
} from '../db/catalog.js';

/**
 * Catalogue services. Thin by design: the shape translation lives in the query
 * layer, so a controller gets exactly the JSON body it returns.
 *
 * Public reads go through the read-through cache (step 05d). Only these public
 * catalogue reads are cached; carts, checkout, orders, payments and sessions
 * never touch it. Admin writes bump the cache version (see admin-catalog.js).
 */

export function getProducts(pool, filters) {
  return catalogCache.getOrSet('products', filters, env.CACHE_TTL_PRODUCT_LIST_SECONDS, () =>
    listProducts(pool, filters),
  );
}

export function getCategories(pool) {
  return catalogCache.getOrSet('categories', {}, env.CACHE_TTL_TAXONOMY_SECONDS, () =>
    listCategories(pool),
  );
}

export function getBrands(pool) {
  return catalogCache.getOrSet('brands', {}, env.CACHE_TTL_TAXONOMY_SECONDS, () =>
    listBrands(pool),
  );
}

export function getFilterOptions(pool) {
  return catalogCache.getOrSet('filters', {}, env.CACHE_TTL_TAXONOMY_SECONDS, () =>
    listFilterOptions(pool),
  );
}

/**
 * 404 rather than an empty body: a missing product is a real not-found. The
 * error is thrown inside the loader, so a not-found is never cached.
 */
export function getProduct(pool, slug) {
  return catalogCache.getOrSet('product', { slug }, env.CACHE_TTL_PRODUCT_DETAIL_SECONDS, async () => {
    const product = await findProductBySlug(pool, slug);

    if (!product) {
      throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Produk tidak ditemukan.');
    }

    return product;
  });
}

/**
 * A missing source product is not an error here: the detail page only asks for
 * related products once it has a product, and a stale slug should leave the
 * rail empty rather than break the page.
 */
export function getRelatedProducts(pool, slug, limit) {
  return catalogCache.getOrSet(
    'related',
    { slug, limit },
    env.CACHE_TTL_PRODUCT_LIST_SECONDS,
    () => listRelatedProducts(pool, slug, limit),
  );
}
