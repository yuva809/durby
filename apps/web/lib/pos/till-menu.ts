import type { PricesResponse, Product, ProductCategory } from '@durby/shared';
import type { Api, Result } from '../api-call';
import { loadCategories, loadProducts } from '../catalog/api';
import { loadPrices } from '../catalog/prices-api';
import { keepLast } from '../offline/last-good';

/** What the till's menu shows; the last good answer while the api can't be reached (ADR 0098). */

export interface TillMenu {
  categories: ProductCategory[];
  products: Product[];
}

export const loadTillMenu = (store: Api, owner: string): Promise<Result<TillMenu>> =>
  keepLast(owner, 'menu', async () => {
    const [categories, products] = await Promise.all([loadCategories(store), loadProducts(store)]);
    if (!categories.ok) return categories;
    if (!products.ok) return products;
    return { ok: true, data: { categories: categories.data, products: products.data } };
  });

export const loadTillPrices = (
  store: Api,
  owner: string,
  locationId: string,
): Promise<Result<PricesResponse>> =>
  keepLast(owner, `prices|${locationId}`, () => loadPrices(store, locationId));
