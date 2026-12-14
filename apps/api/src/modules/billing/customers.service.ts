import { Inject, Injectable } from '@nestjs/common';
import type {
  BillingCustomer,
  CreateBillingCustomerRequest,
  EinvoiceFormat,
  ListBillingCustomersQuery,
  UpdateBillingCustomerRequest,
} from '@durby/shared';
import { auditActor, AuditService, snapshot } from '../../platform/audit';
import { IdempotencyService } from '../../platform/idempotency';
import { NumberingService } from '../../platform/numbering';
import { AccessService } from '../../platform/rbac';
import { TENANT_PRISMA, TenantContext, type TenantPrismaClient } from '../../platform/tenancy';
import { billingErrors } from './billing-errors';

const CUSTOMER_SELECT = {
  id: true,
  number: true,
  name: true,
  contact: true,
  street: true,
  postalCode: true,
  city: true,
  country: true,
  vatId: true,
  email: true,
  phone: true,
  buyerReference: true,
  paymentDays: true,
  note: true,
  einvoiceFormat: true,
  archivedAt: true,
} as const satisfies Record<keyof BillingCustomer, true>;

type CustomerRow = Omit<BillingCustomer, 'archivedAt' | 'einvoiceFormat'> & {
  archivedAt: Date | null;
  einvoiceFormat: string;
};

/**
 * The businesses invoices go to (docs/modules/billing.md → Customers, ADR 0101): archived, never deleted. Audit rows
 * hold the number and the names of changed fields, never the details (personal data, ADR 0008).
 */
@Injectable()
export class BillingCustomersService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly db: TenantPrismaClient,
    private readonly tenantContext: TenantContext,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly numbering: NumberingService,
    private readonly access: AccessService,
  ) {}

  async list(query: ListBillingCustomersQuery): Promise<BillingCustomer[]> {
    const rows = await this.db.billingCustomer.findMany({
      where: query.includeArchived ? {} : { archivedAt: null },
      select: CUSTOMER_SELECT,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(customerResponse);
  }

  create(body: CreateBillingCustomerRequest): Promise<BillingCustomer> {
    const { tenantId, userId } = this.tenantContext.require();
    return this.db.$transaction(async (tx) => {
      const { number } = await this.numbering.next('billing.customer', tx);
      const row = await tx.billingCustomer.create({
        data: { tenantId, number, ...body },
        select: CUSTOMER_SELECT,
      });
      const response = customerResponse(row);
      await this.audit.record(tx, {
        action: 'billing.customer.created',
        actor: auditActor.user(userId),
        entityId: row.id,
        after: snapshot('billing_customer', response),
      });
      await this.idempotency.completeInTransaction(tx, response);
      return response;
    });
  }

  /** The same values again write nothing. */
  update(id: string, body: UpdateBillingCustomerRequest): Promise<BillingCustomer> {
    const { userId } = this.tenantContext.require();
    const { archived, ...fields } = body;
    return this.db.$transaction(async (tx) => {
      const current = await tx.billingCustomer.findUnique({
        where: { id },
        select: CUSTOMER_SELECT,
      });
      if (!current) throw billingErrors.customerNotFound();
      const before = customerResponse(current);
      const changed = (Object.keys(fields) as (keyof typeof fields)[]).filter(
        (key) => fields[key] !== undefined && fields[key] !== before[key],
      );
      const toggles = archived !== undefined && archived !== (current.archivedAt !== null);
      // Archiving or restoring is the Delete box; the route checks `billing.customers.edit`.
      if (toggles) await this.access.assert('billing.customers.delete');
      if (changed.length === 0 && !toggles) return before;
      const row = await tx.billingCustomer.update({
        where: { id },
        data: { ...fields, ...(toggles && { archivedAt: archived ? new Date() : null }) },
        select: CUSTOMER_SELECT,
      });
      const after = customerResponse(row);
      await this.audit.record(tx, {
        action: toggles
          ? archived
            ? 'billing.customer.archived'
            : 'billing.customer.restored'
          : 'billing.customer.updated',
        actor: auditActor.user(userId),
        entityId: id,
        before: snapshot('billing_customer', before),
        after: snapshot('billing_customer', {
          ...after,
          ...(changed.length > 0 && { changedFields: changed.join(', ') }),
        }),
      });
      return after;
    });
  }
}

function customerResponse(row: CustomerRow): BillingCustomer {
  return {
    ...row,
    einvoiceFormat: row.einvoiceFormat as EinvoiceFormat,
    archivedAt: row.archivedAt?.toISOString() ?? null,
  };
}
