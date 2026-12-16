'use client';

import {
  type Product,
  type ProductCategory,
  type DishCost,
  MENU_NUMBER_MAX_LENGTH,
  menuNumberSchema,
  priceSchema,
  taxRateSchema,
  CATALOG_NAME_MAX_LENGTH,
  PRODUCT_DESCRIPTION_MAX_LENGTH,
} from '@durby/shared';
import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  arrayMove,
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, ImagePlus, ScanText, Tags, X } from 'lucide-react';
import Link from 'next/link';
import { useId, useRef, useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import {
  bulkCategories,
  bulkProducts,
  createProduct,
  loadCategories,
  loadProducts,
  numberProducts,
  orderCategories,
  renumberProducts,
  updateCategory,
  updateProduct,
} from '../../lib/catalog/api';
import { marginPercent } from '../../lib/catalog/margin';
import { byMenuNumber, inOrder } from '../../lib/catalog/menu-order';
import { loadPrices } from '../../lib/catalog/prices-api';
import { loadCosts } from '../../lib/inventory/api';
import { loadLocations } from '../../lib/users/api';
import { errorLabel } from '../../lib/auth/errors';
import { useActionKey } from '../../lib/use-action-key';
import { resizeCategoryImage } from '../../lib/catalog/category-image';
import { removeProductImage, uploadProductImage } from '../../lib/catalog/product-image';
import { useResource } from '../../lib/use-resource';
import { cn } from '../../lib/utils';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Select } from '../ui/select';
import { ConfirmAction, Loaded, NoAccess } from '../users/common';
import { ArchiveToggle, Field, FormDialog } from '../form-dialog';
import { BulkBar, type KeptRows } from './bulk-bar';
import { AllergenFields, type AllergenForm } from './allergen-fields';
import { CategoryDialog } from './category-dialog';
import { ImportDialog } from './import-dialog';

export { CategoryDialog };

/** /catalog (docs/modules/catalog.md → Web). Editing needs `catalog.products.edit`. */
export function CatalogPage() {
  const { session } = useAuth();
  if (!session) return null;
  const permissions = new Set(session.activePermissions);
  if (!permissions.has('catalog.products.read')) return <NoAccess title="catalog.nav.title" />;
  return (
    <Catalog
      organizationId={session.activeOrganizationId}
      canManage={permissions.has('catalog.products.edit')}
      canReadCosts={permissions.has('inventory.costs.read')}
    />
  );
}

function Catalog({
  organizationId,
  canManage,
  canReadCosts,
}: {
  organizationId: string | null;
  canManage: boolean;
  canReadCosts: boolean;
}) {
  const t = useT();
  const { store } = useAuth();
  const id = useId();
  const [showArchived, setShowArchived] = useState(false);
  const [filter, setFilter] = useState<string | null>(null);
  const [pickedProducts, setPickedProducts] = useState<ReadonlySet<string>>(new Set());
  const [pickedCategories, setPickedCategories] = useState<ReadonlySet<string>>(new Set());
  const [kept, setKept] = useState<KeptRows | null>(null);
  const key = organizationId === null ? null : `${organizationId}:${showArchived}`;
  const [categories, reloadCategories] = useResource(key, () =>
    loadCategories(store, showArchived),
  );
  const [products, reloadProducts] = useResource(key, () => loadProducts(store, showArchived));
  const [costs, reloadCosts] = useResource(canReadCosts ? key : null, () => loadCosts(store));
  const [locations] = useResource(organizationId, () => loadLocations(store));
  const [priceLocation, setPriceLocation] = useState('');
  // The location's regular price (price rules without times, ADR 0030); margins use it.
  const [locationPrices] = useResource(priceLocation ? `${priceLocation}:${key ?? ''}` : null, () =>
    loadPrices(store, priceLocation, { timed: false }),
  );
  const priceOf = new Map(
    locationPrices.status === 'ready' && priceLocation
      ? locationPrices.data.data.map((p) => [p.productId, p.price] as const)
      : [],
  );
  const reload = () => {
    reloadCategories();
    reloadProducts();
    reloadCosts();
  };
  const openCategories =
    categories.status === 'ready' ? categories.data.filter((c) => c.archivedAt === null) : [];
  const numberAction = useActionKey();
  const renumberAction = useActionKey();
  // Drag-and-drop category order (ADR 0043): shown at once, saved in the background.
  const orderAction = useActionKey();
  const [categoryOrder, setCategoryOrder] = useState<string[] | null>(null);
  const [orderProblem, setOrderProblem] = useState<string | null>(null);
  const canReorder = canManage && !showArchived;
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const categoryName = (id: string | number) =>
    categories.status === 'ready'
      ? (categories.data.find((c) => c.id === String(id))?.name ?? '')
      : '';
  const onCategoryDrop = ({ active, over }: DragEndEvent, shown: ProductCategory[]) => {
    if (!over || active.id === over.id) return;
    const ids = shown.map((c) => c.id);
    const next = arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id)));
    setCategoryOrder(next);
    setOrderProblem(null);
    void orderCategories(store, orderAction, next).then((result) => {
      if (!result.ok) {
        setCategoryOrder(null);
        setOrderProblem(t(errorLabel(result.code)));
        reloadCategories();
      }
    });
  };
  // Active products: Renumber menu gives them 1…N (ADR 0043).
  const active =
    products.status === 'ready' ? products.data.filter((p) => p.archivedAt === null).length : 0;
  const unnumbered =
    products.status === 'ready'
      ? products.data.filter((p) => p.archivedAt === null && p.menuNumber === null).length
      : 0;
  // Picked ids that are gone after a reload (deleted) drop out here.
  const selectedProducts =
    products.status === 'ready' ? products.data.filter((p) => pickedProducts.has(p.id)) : [];
  const selectedCategories =
    categories.status === 'ready' ? categories.data.filter((c) => pickedCategories.has(c.id)) : [];
  const toggle =
    (set: ReadonlySet<string>, update: (next: ReadonlySet<string>) => void) =>
    (ids: string[], on: boolean) => {
      const next = new Set(set);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      update(next);
    };
  const clear = () => {
    setPickedProducts(new Set());
    setPickedCategories(new Set());
  };

  return (
    <div className={`flex flex-col gap-6${canManage ? ' pb-28 lg:pb-0' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">{t('catalog.nav.title')}</h1>
        {/* Phones: two even columns (labels may wrap) instead of four ragged rows. */}
        <div className="grid w-full grid-cols-2 gap-2 [&>*]:min-w-0 [&>*]:whitespace-normal [&>*]:py-1.5 [&>*]:text-center sm:flex sm:w-auto sm:flex-wrap sm:[&>*]:whitespace-nowrap sm:[&>*]:py-0">
          <Button variant="outline" asChild>
            <Link href="/catalog/prices" data-testid="price-rules-open">
              <Tags aria-hidden />
              {t('catalog.prices.open')}
            </Link>
          </Button>
          {canManage && (
            <>
              <Button variant="outline" asChild>
                <Link href="/catalog/scan" data-testid="scan-open">
                  <ScanText aria-hidden />
                  {t('catalog.scan.open')}
                </Link>
              </Button>
              <ImportDialog onDone={reload} />
              {unnumbered > 0 && (
                <ConfirmAction
                  trigger={t('catalog.page.fillNumbers')}
                  title={t('catalog.page.fillNumbersTitle', { count: String(unnumbered) })}
                  description={t('catalog.page.fillNumbersDescription')}
                  confirm={t('catalog.page.fillNumbersConfirm')}
                  run={() => numberProducts(store, numberAction)}
                  onDone={reload}
                  testId="fill-numbers"
                />
              )}
              {active > 0 && (
                <ConfirmAction
                  trigger={t('catalog.page.renumber')}
                  title={t('catalog.page.renumberTitle', { count: String(active) })}
                  description={t('catalog.page.renumberDescription')}
                  confirm={t('catalog.page.renumberConfirm')}
                  run={() => renumberProducts(store, renumberAction)}
                  onDone={reload}
                  testId="renumber-menu"
                />
              )}
              <CategoryDialog
                categories={categories.status === 'ready' ? categories.data : []}
                onDone={reload}
              />
              {openCategories.length > 0 && (
                <ProductDialog categories={openCategories} onDone={reload} />
              )}
            </>
          )}
        </div>
      </div>
      <div className="flex min-h-11 flex-wrap items-center gap-3">
        <Checkbox
          id={`${id}-archived`}
          checked={showArchived}
          onCheckedChange={(next) => setShowArchived(next === true)}
        />
        <Label htmlFor={`${id}-archived`} className="font-normal">
          {t('catalog.page.showArchived')}
        </Label>
        {locations.status === 'ready' && locations.data.length > 0 && (
          <div className="flex w-full items-center gap-2 sm:ml-auto sm:w-auto">
            <Label htmlFor={`${id}-price-location`} className="shrink-0 font-normal">
              {t('catalog.prices.menuLocation')}
            </Label>
            <Select
              id={`${id}-price-location`}
              value={priceLocation}
              onChange={(e) => setPriceLocation(e.target.value)}
              className="min-w-0 flex-1 sm:w-48 sm:flex-none"
              data-testid="menu-price-location"
            >
              <option value="">{t('catalog.prices.ownPrice')}</option>
              {locations.data.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </Select>
          </div>
        )}
      </div>
      {canManage && (
        <BulkBar
          products={selectedProducts}
          categories={selectedCategories}
          openCategories={openCategories}
          onClear={clear}
          onDone={(next) => {
            setKept(next);
            clear();
            reload();
          }}
        />
      )}
      {kept && (
        <KeptNotice
          kept={kept}
          onDismiss={() => setKept(null)}
          onDone={() => {
            setKept(null);
            reload();
          }}
        />
      )}
      <Loaded resource={categories} reload={reloadCategories}>
        {(loadedCategories) => {
          const categoryList = inOrder(loadedCategories, categoryOrder);
          return (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
              <section
                id="categories"
                className="flex min-w-0 scroll-mt-20 flex-col gap-2"
                aria-labelledby={`${id}-categories`}
              >
                <h2 id={`${id}-categories`} className="text-lg font-medium">
                  {t('catalog.page.categories')}
                </h2>
                {canReorder && categoryList.length > 1 && (
                  <p className="text-xs text-muted-foreground">{t('catalog.page.dragHint')}</p>
                )}
                <Notice text={orderProblem} tone="error" />
                {categoryList.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {t(canManage ? 'catalog.page.noCategoryHint' : 'catalog.page.emptyCategories')}
                  </p>
                ) : (
                  <DndContext
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    onDragEnd={(event) => onCategoryDrop(event, categoryList)}
                    accessibility={{
                      screenReaderInstructions: { draggable: t('catalog.scan.dnd.instructions') },
                      announcements: {
                        onDragStart: ({ active }) =>
                          t('catalog.scan.dnd.picked', { name: categoryName(active.id) }),
                        onDragOver: ({ active, over }) =>
                          over
                            ? t('catalog.scan.dnd.over', {
                                name: categoryName(active.id),
                                target: categoryName(over.id),
                              })
                            : undefined,
                        onDragEnd: ({ active, over }) =>
                          over
                            ? t('catalog.scan.dnd.dropped', {
                                name: categoryName(active.id),
                                target: categoryName(over.id),
                              })
                            : undefined,
                        onDragCancel: ({ active }) =>
                          t('catalog.scan.dnd.cancelled', { name: categoryName(active.id) }),
                      },
                    }}
                  >
                    <SortableContext
                      items={categoryList.map((c) => c.id)}
                      strategy={rectSortingStrategy}
                      disabled={!canReorder}
                    >
                      <ul className="flex flex-row items-start gap-2 overflow-x-auto pb-1 lg:flex-col lg:gap-1 lg:overflow-visible lg:pb-0">
                        <li className="shrink-0 lg:shrink">
                          <Button
                            variant={filter === null ? 'outline' : 'ghost'}
                            className="w-full justify-start"
                            aria-pressed={filter === null}
                            onClick={() => setFilter(null)}
                          >
                            {t('catalog.page.allCategories')}
                          </Button>
                        </li>
                        {categoryList.map((category) => (
                          <CategoryRow
                            key={category.id}
                            category={category}
                            selected={filter === category.id}
                            onSelect={() => setFilter(category.id)}
                            canManage={canManage}
                            picked={pickedCategories.has(category.id)}
                            onPick={(on) =>
                              toggle(pickedCategories, setPickedCategories)([category.id], on)
                            }
                            onDone={reload}
                            draggable={canReorder}
                            categories={categories.status === 'ready' ? categories.data : []}
                          />
                        ))}
                      </ul>
                    </SortableContext>
                  </DndContext>
                )}
              </section>
              <section className="flex min-w-0 flex-col gap-2" aria-label={t('catalog.nav.title')}>
                <Loaded resource={products} reload={reloadProducts}>
                  {(productList) => (
                    <ProductTable
                      // By menu number: 1, 2, 3 …, then other numbers, then unnumbered (ADR 0043).
                      products={byMenuNumber(
                        productList.filter((p) => filter === null || p.categoryId === filter),
                      )}
                      categories={categoryList}
                      canManage={canManage}
                      picked={pickedProducts}
                      onPick={toggle(pickedProducts, setPickedProducts)}
                      costs={costs.status === 'ready' ? costs.data : []}
                      canReadCosts={canReadCosts}
                      priceOf={priceOf}
                      onDone={reload}
                    />
                  )}
                </Loaded>
              </section>
            </div>
          );
        }}
      </Loaded>
    </div>
  );
}

function CategoryRow({
  category,
  selected,
  onSelect,
  canManage,
  picked,
  onPick,
  onDone,
  draggable,
  categories,
}: {
  category: ProductCategory;
  selected: boolean;
  onSelect: () => void;
  canManage: boolean;
  picked: boolean;
  onPick: (on: boolean) => void;
  onDone: () => void;
  /** Its handle drags it to a new place in the menu (ADR 0043). */
  draggable: boolean;
  /** All categories, for the edit dialog's secondary-category choice. */
  categories: readonly ProductCategory[];
}) {
  const t = useT();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: category.id,
    disabled: !draggable,
  });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        'flex shrink-0 flex-col gap-1 rounded-md lg:shrink',
        isDragging && 'relative z-10 bg-card shadow-md',
      )}
      data-testid="category-row"
      data-name={category.name}
    >
      <div className="flex items-center gap-1">
        {draggable && (
          <button
            type="button"
            className="flex size-11 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground hover:bg-muted active:cursor-grabbing"
            aria-label={t('catalog.page.dragCategory', { name: category.name })}
            data-testid="category-drag"
            {...attributes}
            {...listeners}
          >
            <GripVertical aria-hidden className="size-4" />
          </button>
        )}
        {canManage && (
          <Checkbox
            checked={picked}
            onCheckedChange={(next) => onPick(next === true)}
            aria-label={t('catalog.bulk.selectRow', { name: category.name })}
            data-testid="category-pick"
          />
        )}
        <Button
          variant={selected ? 'outline' : 'ghost'}
          className="min-w-0 flex-1 justify-start gap-2"
          aria-pressed={selected}
          onClick={onSelect}
        >
          <span className="truncate">{category.name}</span>
          {category.station === 'bar' && (
            <Badge data-testid="category-station">{t('catalog.stations.bar')}</Badge>
          )}
          {category.archivedAt && <Badge>{t('catalog.page.archived')}</Badge>}
        </Button>
      </div>
      {canManage && selected && (
        <div className="flex flex-wrap gap-2 px-2 pb-2">
          <CategoryDialog category={category} categories={categories} onDone={onDone} />
          <ArchiveCategory category={category} onDone={onDone} />
        </div>
      )}
    </li>
  );
}

function ProductTable({
  products,
  categories,
  canManage,
  picked,
  onPick,
  costs,
  canReadCosts,
  priceOf,
  onDone,
}: {
  products: Product[];
  categories: ProductCategory[];
  canManage: boolean;
  picked: ReadonlySet<string>;
  onPick: (ids: string[], on: boolean) => void;
  costs: DishCost[];
  canReadCosts: boolean;
  /** Prices at the chosen location; products not in it show their own price. */
  priceOf: ReadonlyMap<string, string>;
  onDone: () => void;
}) {
  const t = useT();
  // Guests read them on the QR menu, so only with the till; and only editors can fill them in.
  const { session } = useAuth();
  const showAllergens = canManage && (session?.activeFeatures.includes('pos') ?? false);
  if (products.length === 0) {
    return <p className="text-muted-foreground">{t('catalog.page.emptyProducts')}</p>;
  }
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  const open = categories.filter((c) => c.archivedAt === null);
  const allPicked = products.every((p) => picked.has(p.id));
  const costByProduct = new Map(costs.map((c) => [c.productId, c]));
  const priceFor = (product: Product) => priceOf.get(product.id) ?? product.price;
  const margin = (product: Product, cost: string) => {
    const value = marginPercent(priceFor(product), product.taxRate, cost);
    return value === null ? '–' : `${value}%`;
  };
  return (
    <Card className="overflow-x-auto p-0">
      {/* Below md a row is a card (name, then category, price and VAT, then actions): no sideways scroll. */}
      <table className="block w-full text-sm lg:table">
        <thead className="hidden border-b border-border text-left text-muted-foreground lg:table-header-group">
          <tr>
            {canManage && (
              <th className="w-10 p-3">
                <Checkbox
                  checked={allPicked}
                  onCheckedChange={(next) =>
                    onPick(
                      products.map((p) => p.id),
                      next === true,
                    )
                  }
                  aria-label={t('catalog.bulk.selectAll')}
                  data-testid="product-pick-all"
                />
              </th>
            )}
            <th className="p-3 font-medium">{t('catalog.fields.name')}</th>
            <th className="p-3 font-medium">{t('catalog.fields.category')}</th>
            <th className="p-3 text-right font-medium">{t('catalog.fields.price')}</th>
            <th className="p-3 text-right font-medium">{t('catalog.fields.taxRate')}</th>
            {canReadCosts && (
              <>
                <th className="p-3 text-right font-medium">{t('inventory.costs.cost')}</th>
                <th className="p-3 text-right font-medium">{t('inventory.costs.margin')}</th>
              </>
            )}
            {canManage && <th className="p-3" />}
          </tr>
        </thead>
        <tbody className="block lg:table-row-group">
          {products.map((product) => (
            <tr
              key={product.id}
              className="flex flex-wrap items-start gap-x-4 gap-y-2 border-b border-border p-3 last:border-0 lg:table-row lg:p-0"
              data-testid="product-row"
              data-name={product.name}
            >
              {canManage && (
                <td className="lg:p-3">
                  <Checkbox
                    checked={picked.has(product.id)}
                    onCheckedChange={(next) => onPick([product.id], next === true)}
                    aria-label={t('catalog.bulk.selectRow', { name: product.name })}
                    data-testid="product-pick"
                  />
                </td>
              )}
              <td className="min-w-0 flex-1 basis-40 lg:p-3">
                <div className="flex flex-wrap items-center gap-2">
                  {product.menuNumber && (
                    <span
                      className="rounded bg-muted px-1.5 font-mono text-xs tabular-nums"
                      data-testid="product-number"
                    >
                      {product.menuNumber}
                    </span>
                  )}
                  <span className="font-medium">{product.name}</span>
                  {product.archivedAt && <Badge>{t('catalog.page.archived')}</Badge>}
                  {showAllergens && !product.archivedAt && !product.allergensChecked && (
                    <Badge data-testid="product-allergens-missing">
                      {t('catalog.allergenInfo.missing')}
                    </Badge>
                  )}
                </div>
                {product.description && (
                  <p className="text-muted-foreground [overflow-wrap:anywhere]">
                    {product.description}
                  </p>
                )}
              </td>
              <td className="text-muted-foreground lg:p-3 lg:text-foreground">
                {categoryName.get(product.categoryId)}
              </td>
              <td className="tabular-nums lg:p-3 lg:text-right" data-testid="product-price">
                {priceFor(product)}
              </td>
              <td className="tabular-nums lg:p-3 lg:text-right">
                <span className="text-muted-foreground lg:hidden">
                  {t('catalog.fields.taxRate')}{' '}
                </span>
                {product.taxRate}
              </td>
              {canReadCosts && (
                <>
                  <td className="tabular-nums lg:p-3 lg:text-right text-muted-foreground">
                    {costByProduct.get(product.id)?.complete === false && (
                      <span className="text-xs">{t('inventory.costs.incomplete')}</span>
                    )}
                    {costByProduct.get(product.id)?.cost ?? '–'}
                  </td>
                  <td className="tabular-nums lg:p-3 lg:text-right text-muted-foreground">
                    {costByProduct.get(product.id)
                      ? margin(product, costByProduct.get(product.id)!.cost)
                      : '–'}
                  </td>
                </>
              )}
              {canManage && (
                <td className="w-full lg:w-auto lg:p-3">
                  <div className="flex flex-wrap gap-2 lg:justify-end">
                    {open.length > 0 && (
                      <ProductDialog product={product} categories={open} onDone={onDone} />
                    )}
                    <ArchiveProduct product={product} onDone={onDone} />
                  </div>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

export function ArchiveCategory({
  category,
  onDone,
}: {
  category: ProductCategory;
  onDone: () => void;
}) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  return (
    <ArchiveToggle
      archived={category.archivedAt !== null}
      labels={{
        archive: t('catalog.page.archive'),
        unarchive: t('catalog.page.unarchive'),
        title: t('catalog.page.archiveCategoryTitle'),
        description: t('catalog.page.archiveCategoryDescription', { name: category.name }),
      }}
      run={(archived) => updateCategory(store, action, category.id, { archived })}
      onDone={onDone}
    />
  );
}

function ArchiveProduct({ product, onDone }: { product: Product; onDone: () => void }) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  return (
    <ArchiveToggle
      archived={product.archivedAt !== null}
      labels={{
        archive: t('catalog.page.archive'),
        unarchive: t('catalog.page.unarchive'),
        title: t('catalog.page.archiveProductTitle'),
        description: t('catalog.page.archiveProductDescription', { name: product.name }),
      }}
      run={(archived) => updateProduct(store, action, product.id, { archived })}
      onDone={onDone}
    />
  );
}

/** Create (no `product`) or edit a product; `categories` are the non-archived ones. */
function ProductDialog({
  product,
  categories,
  onDone,
}: {
  product?: Product;
  categories: ProductCategory[];
  onDone: () => void;
}) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const id = useId();
  const [form, setForm] = useState({
    menuNumber: '',
    name: '',
    categoryId: '',
    description: '',
    price: '',
    taxRate: '',
  });
  const [allergens, setAllergens] = useState<AllergenForm>({
    allergens: [],
    additives: [],
    allergensChecked: false,
  });
  const [checked, setChecked] = useState(false);
  // The picture goes once the product exists (ADR 0049): keep it, set a new resized one, or remove it.
  const [picture, setPicture] = useState<
    { kind: 'keep' } | { kind: 'set'; blob: Blob; preview: string } | { kind: 'remove' }
  >({ kind: 'keep' });
  const [pictureProblem, setPictureProblem] = useState<string | null>(null);
  const pictureAction = useActionKey();
  const fileInput = useRef<HTMLInputElement>(null);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setPictureProblem(null);
    const blob = await resizeCategoryImage(file);
    if (!blob) {
      setPictureProblem(t('catalog.errors.productImageInvalid'));
      return;
    }
    setPicture({ kind: 'set', blob, preview: URL.createObjectURL(blob) });
  };
  const set = (field: keyof typeof form) => (value: string) =>
    setForm((current) => ({ ...current, [field]: value }));
  const problems = {
    menuNumber:
      form.menuNumber.trim() === '' || menuNumberSchema.safeParse(form.menuNumber).success
        ? null
        : t('catalog.page.menuNumberInvalid'),
    name: form.name.trim() === '' ? t('catalog.page.nameRequired') : null,
    categoryId: form.categoryId === '' ? t('catalog.page.categoryRequired') : null,
    price: priceSchema.safeParse(form.price.trim()).success ? null : t('catalog.page.priceInvalid'),
    taxRate: taxRateSchema.safeParse(form.taxRate.trim()).success
      ? null
      : t('catalog.page.taxRateInvalid'),
  };
  const shown = (field: keyof typeof problems) => (checked ? problems[field] : null);

  return (
    <FormDialog
      trigger={t(product ? 'catalog.page.edit' : 'catalog.page.createProduct')}
      triggerVariant={product ? 'outline' : 'default'}
      testId={product ? 'product-edit' : 'product-create'}
      title={t(product ? 'catalog.page.editProduct' : 'catalog.page.createProduct')}
      onOpen={() => {
        setPicture({ kind: 'keep' });
        setPictureProblem(null);
        setAllergens({
          allergens: product?.allergens ?? [],
          additives: product?.additives ?? [],
          allergensChecked: product?.allergensChecked ?? false,
        });
        setForm({
          menuNumber: product?.menuNumber ?? '',
          name: product?.name ?? '',
          categoryId:
            product?.categoryId && categories.some((c) => c.id === product.categoryId)
              ? product.categoryId
              : (categories[0]?.id ?? ''),
          description: product?.description ?? '',
          price: product?.price ?? '',
          taxRate: product?.taxRate ?? '',
        });
        setChecked(false);
      }}
      submit={() => {
        setChecked(true);
        if (Object.values(problems).some((p) => p !== null)) return null;
        const menuNumber = form.menuNumber.trim();
        const body = {
          name: form.name.trim(),
          categoryId: form.categoryId,
          description: form.description.trim(),
          price: form.price.trim(),
          taxRate: form.taxRate.trim(),
          ...allergens,
        };
        return (async () => {
          const saved = product
            ? await updateProduct(store, action, product.id, {
                ...body,
                menuNumber: menuNumber || null,
              })
            : await createProduct(store, action, { ...body, ...(menuNumber && { menuNumber }) });
          if (!saved.ok || !saved.data) return saved;
          if (picture.kind === 'set') {
            return uploadProductImage(store, pictureAction, saved.data.id, picture.blob);
          }
          if (picture.kind === 'remove' && saved.data.imageVersion) {
            return removeProductImage(store, pictureAction, saved.data.id);
          }
          return saved;
        })();
      }}
      onDone={onDone}
    >
      <div className="grid gap-4 sm:grid-cols-[7rem_minmax(0,1fr)]">
        <Field
          id={`${id}-number`}
          label={t('catalog.fields.menuNumber')}
          problem={shown('menuNumber')}
        >
          <Input
            id={`${id}-number`}
            value={form.menuNumber}
            maxLength={MENU_NUMBER_MAX_LENGTH}
            autoComplete="off"
            aria-describedby={`${id}-number-hint`}
            aria-invalid={shown('menuNumber') ? true : undefined}
            onChange={(e) => set('menuNumber')(e.target.value)}
            data-testid="product-number-input"
          />
        </Field>
        <Field id={`${id}-name`} label={t('catalog.fields.name')} problem={shown('name')}>
          <Input
            id={`${id}-name`}
            value={form.name}
            maxLength={CATALOG_NAME_MAX_LENGTH}
            aria-invalid={shown('name') ? true : undefined}
            onChange={(e) => set('name')(e.target.value)}
          />
        </Field>
      </div>
      <p id={`${id}-number-hint`} className="-mt-2 text-sm text-muted-foreground">
        {t('catalog.page.menuNumberHint')}
      </p>
      <Field
        id={`${id}-category`}
        label={t('catalog.fields.category')}
        problem={shown('categoryId')}
      >
        <Select
          id={`${id}-category`}
          value={form.categoryId}
          onChange={(e) => set('categoryId')(e.target.value)}
        >
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id={`${id}-price`} label={t('catalog.fields.price')} problem={shown('price')}>
          <Input
            id={`${id}-price`}
            inputMode="decimal"
            value={form.price}
            aria-invalid={shown('price') ? true : undefined}
            onChange={(e) => set('price')(e.target.value)}
          />
        </Field>
        <Field id={`${id}-tax`} label={t('catalog.fields.taxRate')} problem={shown('taxRate')}>
          <Input
            id={`${id}-tax`}
            inputMode="decimal"
            value={form.taxRate}
            aria-invalid={shown('taxRate') ? true : undefined}
            onChange={(e) => set('taxRate')(e.target.value)}
          />
        </Field>
      </div>
      <Field id={`${id}-description`} label={t('catalog.fields.description')} problem={null}>
        <Input
          id={`${id}-description`}
          value={form.description}
          maxLength={PRODUCT_DESCRIPTION_MAX_LENGTH}
          onChange={(e) => set('description')(e.target.value)}
        />
      </Field>
      <AllergenFields value={allergens} onChange={setAllergens} />
      <div className="grid gap-1.5">
        <span className="text-sm font-medium" id={`${id}-picture-label`}>
          {t('catalog.productDialog.image')}
        </span>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            aria-labelledby={`${id}-picture-label`}
            className="relative flex size-20 shrink-0 flex-col items-center justify-center gap-1 overflow-hidden rounded-lg border border-dashed border-input bg-muted text-xs font-medium text-muted-foreground hover:bg-accent"
            data-testid="product-image-pick"
          >
            {picture.kind === 'set' ? (
              // An object URL of the picked file: next/image can't optimize those.
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={picture.preview}
                alt=""
                className="absolute inset-0 size-full object-cover"
              />
            ) : (
              <>
                <ImagePlus aria-hidden className="size-5" />
                {t('catalog.productDialog.imageAdd')}
              </>
            )}
          </button>
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">{t('catalog.productDialog.imageHint')}</p>
            {(picture.kind === 'set' || (picture.kind === 'keep' && product?.imageVersion)) && (
              <Button
                type="button"
                variant="ghost"
                className="self-start"
                onClick={() => setPicture({ kind: 'remove' })}
                data-testid="product-image-remove"
              >
                <X aria-hidden />
                {t('catalog.productDialog.imageRemove')}
              </Button>
            )}
          </div>
        </div>
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            void pick(e.target.files?.[0]);
            e.target.value = '';
          }}
          data-testid="product-image-file"
        />
        {pictureProblem && (
          <p role="alert" className="text-sm text-destructive">
            {pictureProblem}
          </p>
        )}
      </div>
    </FormDialog>
  );
}

/** What a delete kept because it was sold, with archiving them as the next step. */
function KeptNotice({
  kept,
  onDismiss,
  onDone,
}: {
  kept: KeptRows;
  onDismiss: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const { store } = useAuth();
  const action = useActionKey();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = kept.items.map((i) => i.id);

  async function archive() {
    setBusy(true);
    setError(null);
    const result =
      kept.kind === 'products'
        ? await bulkProducts(store, action, { ids, action: { kind: 'archive' } })
        : await bulkCategories(store, action, { ids, action: 'archive' });
    setBusy(false);
    if (result.ok) onDone();
    else setError(t(errorLabel(result.code)));
  }

  return (
    <Card className="flex flex-col gap-2 p-4" data-testid="bulk-kept">
      <p role="status">
        {t('catalog.bulk.keptTitle', { names: kept.items.map((i) => i.name).join(', ') })}
      </p>
      <Notice text={error} tone="error" />
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => void archive()} data-testid="bulk-kept-archive">
          {t('catalog.bulk.archiveThem')}
        </Button>
        <Button variant="outline" onClick={onDismiss}>
          {t('catalog.bulk.dismiss')}
        </Button>
      </div>
    </Card>
  );
}
