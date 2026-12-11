# Billing module

- Code: `apps/api/src/modules/billing/`, `apps/api/src/platform/organization/business-profile.service.ts`,
  `packages/shared/src/api/billing.ts`, `apps/web/components/billing/`
- Decisions: [ADR 0101](../adr/0101-business-details-and-billing-customers.md)
- Feature: `billing`

Invoices to other businesses, for example for catering and events.

| Step | What                                                   | State |
| ---- | ------------------------------------------------------ | ----- |
| 1    | Business details and customers                         | built |
| 2    | Invoices and credit notes: numbered, VAT per rate, PDF | later |
| 3    | E-invoices: XRechnung and ZUGFeRD                      | later |
| 4    | Payments: open, partly paid, paid, overdue             | later |
| 5    | Automatic reminders                                    | later |

## Business details

One row per organization in `business_profiles` (RLS), or none yet. Not behind the feature.

| Route                                  | Key                             | Notes                                         |
| -------------------------------------- | ------------------------------- | --------------------------------------------- |
| `GET /organization/business-profile`   | `platform.businessProfile.read` | Empty details when there is no row            |
| `PATCH /organization/business-profile` | `platform.businessProfile.edit` | Only the fields given; `null` empties a field |

Owners and admins edit, managers see. Web: Settings → Business details.

## Customers

`billing_customers` (RLS): number (series `billing.customer`, `C-000001`), company name, address, and optionally
contact person, VAT ID, email, phone, buyer reference (the Leitweg-ID of a public body), note; days to pay (14).
Archived, never deleted.

| Route                          | Key                        | Notes                                            |
| ------------------------------ | -------------------------- | ------------------------------------------------ |
| `GET /billing/customers`       | `billing.customers.read`   | `?includeArchived=true`                          |
| `POST /billing/customers`      | `billing.customers.create` | Completes its idempotency key in the transaction |
| `PATCH /billing/customers/:id` | `billing.customers.edit`   | `archived` also needs `billing.customers.delete` |

All keys are organization-wide: somebody limited to some branches doesn't hold them. Owners and admins hold all,
managers all but delete. Error: `billing.customer_not_found`. Web: `/billing`, with a search over the loaded list.

## Audit

`platform.business_profile.updated`, `billing.customer.created|updated|archived|restored`: ids, the customer number
and the names of the changed fields, never the values.

## Tests

`apps/api/test/billing-customers.e2e.spec.ts`, `packages/shared/src/business-ids.test.ts`,
`apps/web/components/billing/billing.test.tsx`.
