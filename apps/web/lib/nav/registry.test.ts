import { dictionaries, isLabelKey } from '@durby/i18n';
import { FEATURE_MODULES, FEATURES, PERMISSIONS } from '@durby/shared';
import { describe, expect, it } from 'vitest';
import { activeNavItem, NAV_GROUPS, NAV_ITEMS, type NavItem, visibleNav } from './registry';
import { INVENTORY_PAGES } from './inventory-pages';
import { SETTINGS_TABS } from './settings-tabs';

const ids = (items: NavItem[]) => items.map((i) => i.id);
/** Main and module items: settings items depend on permissions, not on the plan. */
const moduleIds = (items: NavItem[]) => ids(items.filter((i) => i.group !== 'settings'));

describe('NAV_ITEMS', () => {
  it('uses registered features and permissions, and labels present in en and de', () => {
    for (const item of [...NAV_ITEMS, ...SETTINGS_TABS, ...INVENTORY_PAGES]) {
      if (item.feature) expect(Object.keys(FEATURES)).toContain(item.feature);
      if (item.permission) expect(Object.keys(PERMISSIONS)).toContain(item.permission);
      expect(isLabelKey(item.label)).toBe(true);
      expect(dictionaries.de[item.label]).toBeTruthy();
    }
    for (const group of NAV_GROUPS) {
      if (group.label) expect(dictionaries.de[group.label]).toBeTruthy();
    }
  });

  // A module that a customer doesn't have must vanish from the menu (admin portal 1d): every module
  // item, and every item behind a module's permission, names its feature.
  it('gives every module item a feature', () => {
    const flat = (items: readonly NavItem[]): NavItem[] =>
      items.flatMap((i) => [i, ...flat(i.children ?? [])]);
    const missing = flat([...NAV_ITEMS, ...SETTINGS_TABS]).filter((item) => {
      const modulePermission = FEATURE_MODULES.some((m) => item.permission?.startsWith(`${m}.`));
      return (item.group === 'modules' || modulePermission) && item.feature === undefined;
    });
    expect(missing.map((i) => i.id)).toEqual([]);
  });

  it('has unique ids and hrefs', () => {
    expect(new Set(NAV_ITEMS.map((i) => i.id)).size).toBe(NAV_ITEMS.length);
    expect(new Set(NAV_ITEMS.map((i) => i.href)).size).toBe(NAV_ITEMS.length);
  });
});

describe('visibleNav', () => {
  const items: NavItem[] = [
    { ...NAV_ITEMS[0]!, id: 'open' },
    { ...NAV_ITEMS[0]!, id: 'feature', feature: 'inventory' },
    { ...NAV_ITEMS[0]!, id: 'permission', permission: 'platform.audit.read' },
    { ...NAV_ITEMS[0]!, id: 'both', feature: 'billing', permission: 'platform.users.read' },
  ];

  it('shows only items without requirements to a session without features or permissions', () => {
    expect(ids(visibleNav(items, { activeFeatures: [], activePermissions: [] }))).toEqual(['open']);
  });

  it('needs the feature, the permission, or both', () => {
    expect(
      ids(visibleNav(items, { activeFeatures: ['inventory', 'billing'], activePermissions: [] })),
    ).toEqual(['open', 'feature']);
    expect(
      ids(
        visibleNav(items, {
          activeFeatures: [],
          activePermissions: ['platform.audit.read', 'platform.users.read'],
        }),
      ),
    ).toEqual(['open', 'permission']);
    expect(
      ids(
        visibleNav(items, {
          activeFeatures: ['billing'],
          activePermissions: ['platform.users.read'],
        }),
      ),
    ).toEqual(['open', 'both']);
  });

  // Billing and POS aren't built yet: hidden whatever the plan.
  it('never shows planned modules', () => {
    const everything = {
      activeFeatures: Object.keys(FEATURES),
      activePermissions: Object.keys(PERMISSIONS),
    };
    expect(ids(visibleNav(NAV_ITEMS, everything))).toEqual([
      'home',
      'inventory',
      'catalog',
      'billing',
      'service',
      'checkout',
      'kitchen',
      'bar',
      'reservations',
      'tables',
      'reports',
      'staff',
      'settings',
      'audit',
    ]);
    expect(NAV_ITEMS.filter((i) => i.planned).map((i) => i.id)).toEqual(['pos']);
  });

  it('shows Reports only with the till or reservations, and the key for it', () => {
    const shown = (activeFeatures: string[], activePermissions: string[]) =>
      ids(visibleNav(NAV_ITEMS, { activeFeatures, activePermissions })).includes('reports');
    const keys = ['reports.sales.read', 'reports.reservations.read'];
    // A distributor: reports in the plan, no till.
    expect(shown(['reports', 'inventory', 'orders'], keys)).toBe(false);
    expect(shown(['reports', 'pos'], keys)).toBe(true);
    expect(shown(['reports', 'pos'], [])).toBe(false);
    expect(shown(['reports', 'pos'], ['reports.reservations.read'])).toBe(false);
    expect(shown(['reports', 'reservations'], ['reports.reservations.read'])).toBe(true);
    expect(shown(['pos'], keys)).toBe(false);
  });

  it('shows Settings while any of its tabs is visible', () => {
    // The Company and Plan tabs need no permission: everyone has Settings.
    expect(ids(visibleNav(NAV_ITEMS, { activeFeatures: [], activePermissions: [] }))).toEqual([
      'home',
      'settings',
    ]);
    const parent: NavItem = {
      ...NAV_ITEMS[0]!,
      id: 'parent',
      children: [{ ...NAV_ITEMS[0]!, id: 'child', permission: 'platform.audit.read' }],
    };
    expect(ids(visibleNav([parent], { activeFeatures: [], activePermissions: [] }))).toEqual([]);
    expect(
      ids(visibleNav([parent], { activeFeatures: [], activePermissions: ['platform.audit.read'] })),
    ).toEqual(['parent']);
  });
});

describe('table service items', () => {
  it('shows Products, Service and Tables with their feature, each behind its read key', () => {
    const features = ['catalog', 'pos'];
    expect(
      moduleIds(visibleNav(NAV_ITEMS, { activeFeatures: features, activePermissions: [] })),
    ).toEqual(['home']);
    expect(
      moduleIds(
        visibleNav(NAV_ITEMS, {
          activeFeatures: features,
          activePermissions: ['catalog.products.read', 'pos.orders.read', 'pos.tables.read'],
        }),
      ),
    ).toEqual(['home', 'catalog', 'service', 'tables']);
  });
});

describe('Inventory pages', () => {
  const pages = (activePermissions: string[], activeFeatures = ['inventory', 'catalog']) =>
    ids(visibleNav(INVENTORY_PAGES, { activeFeatures, activePermissions }));

  it('lists its pages under Inventory, each behind its own key', () => {
    expect(pages(['inventory.stock.read'])).toEqual([
      'inventory-stock',
      'inventory-variants',
      'inventory-attributes',
      'inventory-units',
      'inventory-lots',
      'inventory-bom',
      'inventory-production',
    ]);
    expect(
      pages(['inventory.stock.read', 'inventory.stock.adjust', 'catalog.products.read']),
    ).toEqual(INVENTORY_PAGES.map((p) => p.id));
    // Products and categories are catalog's: gone without the catalog feature.
    expect(pages(['inventory.stock.read', 'catalog.products.read'], ['inventory'])).not.toContain(
      'inventory-products',
    );
  });

  it.each([
    ['/inventory', 'inventory-stock'],
    ['/inventory/adjustments', 'inventory-adjustments'],
    ['/inventory/units', 'inventory-units'],
    ['/inventory/production', 'inventory-production'],
  ])('%s → %s', (path, id) => {
    expect(activeNavItem(INVENTORY_PAGES, path)?.id).toBe(id);
  });
});

describe('activeNavItem', () => {
  it.each([
    ['/', 'home'],
    ['/inventory', 'inventory'],
    ['/inventory/items/1', 'inventory'],
    ['/inventoryx', undefined],
    ['/pos', 'pos'],
    ['/settings', 'settings'],
    ['/settings/members', 'settings'],
    ['/audit', 'audit'],
    ['/service', 'service'],
    ['/service/x', 'service'],
    ['/tables', 'tables'],
    // One item for Host, Bookings and Customers, active on each of its tabs.
    ['/host', 'reservations'],
    ['/reservations', 'reservations'],
    ['/reservations/customers', 'reservations'],
    ['/reservations/import', 'reservations'],
    ['/unknown', undefined],
  ])('%s → %s', (path, id) => {
    expect(activeNavItem(NAV_ITEMS, path)?.id).toBe(id);
  });
});

describe('menu switches (ADR 0073 settings)', () => {
  it('hides a menu item while the setting it names is off for the organization', () => {
    const item = {
      id: 'orders',
      href: '/orders',
      label: 'platform.nav.salesOrders',
      icon: () => null,
      group: 'operations',
      menuSetting: 'orders.showSalesOrders',
    } as unknown as NavItem;
    const base = { activeFeatures: [], activePermissions: [] };
    expect(visibleNav([item], base)).toHaveLength(1);
    expect(visibleNav([item], { ...base, offSettings: [] })).toHaveLength(1);
    expect(visibleNav([item], { ...base, offSettings: ['orders.showSalesOrders'] })).toHaveLength(
      0,
    );
  });
});

describe('start page (ADR 0075)', () => {
  it('hides the Overview item when the start page is Inventory', () => {
    const home = {
      id: 'home',
      href: '/',
      label: 'platform.nav.home',
      icon: () => null,
      group: 'main',
    } as unknown as NavItem;
    const base = { activeFeatures: [], activePermissions: [] };
    expect(visibleNav([home], base)).toHaveLength(1);
    expect(visibleNav([home], { ...base, hideHome: true })).toHaveLength(0);
  });
});
