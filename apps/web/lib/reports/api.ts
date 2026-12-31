import {
  correctionsReportResponseSchema,
  overviewResponseSchema,
  profitReportResponseSchema,
  reportPlacesResponseSchema,
  reservationsReportResponseSchema,
  salesCategoriesResponseSchema,
  salesHoursResponseSchema,
  salesItemsResponseSchema,
  salesSummaryResponseSchema,
  tablesReportResponseSchema,
  tipsReportResponseSchema,
} from '@durby/shared';
import { type Api, read } from '../api-call';

/** Calls of the report pages (docs/modules/reports.md → Routes), parsed with the shared schemas. */

export interface ReportFilter {
  from: string;
  to: string;
  locationId: string | null;
}

const BASE = '/api/v1/reports';

export function reportQuery({ from, to, locationId }: ReportFilter): string {
  const search = new URLSearchParams({ from, to });
  if (locationId) search.set('locationId', locationId);
  return `?${search.toString()}`;
}

export type PlacesKind = 'sales' | 'reservations' | 'profit' | 'tips' | 'corrections';

/** The locations a tab may show and their business day now: `sales` for sales and tables. */
export const loadPlaces = (store: Api, kind: PlacesKind) =>
  read(store, `${BASE}/${kind}/places`, reportPlacesResponseSchema);

export const loadOverview = (store: Api) => read(store, `${BASE}/overview`, overviewResponseSchema);

export const loadSummary = (store: Api, filter: ReportFilter) =>
  read(store, `${BASE}/sales/summary${reportQuery(filter)}`, salesSummaryResponseSchema);

export const loadHours = (store: Api, filter: ReportFilter) =>
  read(store, `${BASE}/sales/hours${reportQuery(filter)}`, salesHoursResponseSchema);

export const loadItems = (store: Api, filter: ReportFilter) =>
  read(store, `${BASE}/sales/items${reportQuery(filter)}`, salesItemsResponseSchema);

export const loadCategories = (store: Api, filter: ReportFilter) =>
  read(store, `${BASE}/sales/categories${reportQuery(filter)}`, salesCategoriesResponseSchema);

export const loadTables = (store: Api, filter: ReportFilter) =>
  read(store, `${BASE}/tables${reportQuery(filter)}`, tablesReportResponseSchema);

export const loadReservations = (store: Api, filter: ReportFilter) =>
  read(store, `${BASE}/reservations${reportQuery(filter)}`, reservationsReportResponseSchema);

export const loadProfit = (store: Api, filter: ReportFilter) =>
  read(store, `${BASE}/profit${reportQuery(filter)}`, profitReportResponseSchema);

export const loadTips = (store: Api, filter: ReportFilter) =>
  read(store, `${BASE}/tips${reportQuery(filter)}`, tipsReportResponseSchema);

export const loadCorrections = (store: Api, filter: ReportFilter) =>
  read(store, `${BASE}/corrections${reportQuery(filter)}`, correctionsReportResponseSchema);
