import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PublicMenu, SettingKey, SettingValue } from '@durby/shared';
import { AuthRateLimits, Clock } from '../../platform/auth';
import { type ResolvedSettings, SettingsService } from '../../platform/config/settings';
import { EntitlementService } from '../../platform/config/entitlements';
import { OrganizationService } from '../../platform/organization';
import { TENANT_PRISMA, TenantContext, type TenantPrismaClient } from '../../platform/tenancy';
import { AvailabilityService, CatalogService, PricingService } from '../catalog';
import { posErrors } from './pos-errors';

/** No user reads the public menu; audit and RLS only need an id. */
const ANONYMOUS = '00000000-0000-0000-0000-000000000000';

/** `<organizationId>.<menuToken>` (docs/modules/pos.md → QR menu), else null. */
export function parseMenuToken(
  token: string,
): { organizationId: string; menuToken: string } | null {
  const match =
    /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\.([A-Za-z0-9_-]{24})$/.exec(
      token,
    );
  return match ? { organizationId: match[1]!.toLowerCase(), menuToken: match[2]! } : null;
}

/** A picture's code: names no product (ADR 0026), and a replaced picture or a new QR code gets another one. */
function imageCode(menuToken: string, image: { productId: string; updatedAt: Date }): string {
  return createHash('sha256')
    .update(`${menuToken}:${image.productId}:${image.updatedAt.toISOString()}`)
    .digest('base64url');
}

/**
 * The menu a guest sees after scanning a table's QR code (ADR 0026). Reads in the organization the
 * token names (RLS), so a token never reaches another tenant's rows; an unknown token, an archived
 * table or an organization without `pos` are all "not found". No ids, VAT or staff data.
 */
@Injectable()
export class PublicMenuService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly limits: AuthRateLimits,
    private readonly entitlements: EntitlementService,
    private readonly settings: SettingsService,
    private readonly organization: OrganizationService,
    private readonly catalog: CatalogService,
    private readonly pricing: PricingService,
    private readonly availability: AvailabilityService,
    private readonly clock: Clock,
  ) {}

  async menu(token: string, ip: string): Promise<PublicMenu> {
    await this.limits.enforce([this.limits.rules.publicMenuIp, ip]);
    return this.atTable(token, async (table) => {
      const [resolved, organizationName, categories, products, pictures, { prices, soldOut }] =
        await Promise.all([
          this.settings.all({ locationId: table.locationId }),
          this.organization.name(),
          this.catalog.listCategories({ includeArchived: false }),
          this.catalog.listProducts({ includeArchived: false }),
          this.catalog.menuImages(),
          // What this location charges now, after price rules (ADR 0030).
          this.db.$transaction(async (tx) => {
            const { locationId } = table;
            const at = this.clock.now();
            return {
              prices: await this.pricing.pricesAt(tx, { locationId, at }),
              soldOut: await this.availability.soldOutIds(tx, locationId, at),
            };
          }),
        ]);
      const header = setting(resolved, 'pos.billHeader');
      const images = new Map(
        setting(resolved, 'pos.menuShowPictures')
          ? pictures.map((i) => [i.productId, imageCode(table.menuToken, i)])
          : [],
      );
      return {
        name: header.name ?? organizationName,
        logo: header.logo,
        tableName: table.name,
        currency: setting(resolved, 'currency'),
        locale: setting(resolved, 'locale'),
        categories: categories
          .map((category) => ({
            name: category.name,
            products: products
              .filter((p) => p.categoryId === category.id && !soldOut.has(p.id))
              .map((p) => ({
                name: p.name,
                description: p.description,
                price: prices.get(p.id)?.price ?? p.price,
                allergens: p.allergens,
                additives: p.additives,
                allergensChecked: p.allergensChecked,
                image: images.get(p.id) ?? null,
              })),
          }))
          .filter((category) => category.products.length > 0),
      };
    });
  }

  /** One picture of that menu, by the code the menu gave; anything else is "not found". */
  async image(token: string, image: string, ip: string) {
    await this.limits.enforce([this.limits.rules.publicMenuImageIp, ip]);
    return this.atTable(token, async ({ menuToken, locationId }) => {
      if (!(await this.settings.get('pos.menuShowPictures', { locationId }))) {
        throw posErrors.menuNotFound();
      }
      const match = (await this.catalog.menuImages()).find(
        (i) => imageCode(menuToken, i) === image,
      );
      const found = match && (await this.catalog.productImage(match.productId));
      if (!found) throw posErrors.menuNotFound();
      return found;
    });
  }

  /** Runs `work` in the organization of the link's table. */
  private async atTable<T>(
    token: string,
    work: (table: { name: string; locationId: string; menuToken: string }) => Promise<T>,
  ): Promise<T> {
    const parsed = parseMenuToken(token);
    if (!parsed) throw posErrors.menuNotFound();
    const { organizationId, menuToken } = parsed;
    return this.tenantContext.run({ tenantId: organizationId, userId: ANONYMOUS }, async () => {
      const table = await this.db.diningTable.findFirst({
        where: { menuToken, archivedAt: null },
        select: { name: true, locationId: true },
      });
      if (!table || !(await this.entitlements.isEnabled('pos'))) throw posErrors.menuNotFound();
      return work({ ...table, menuToken });
    });
  }
}

/** A resolved value; every registered key resolves (code default at the latest). */
function setting<K extends SettingKey>(resolved: ResolvedSettings, key: K): SettingValue<K> {
  return resolved.get(key)?.value as SettingValue<K>;
}
