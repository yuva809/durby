import { Controller, Get, Query } from '@nestjs/common';
import {
  type CorrectionsReportResponse,
  type OverviewResponse,
  type ProfitReportResponse,
  type ReportPlacesResponse,
  type ReportQuery,
  reportQuerySchema,
  type ReservationsReportResponse,
  type SalesCategoriesResponse,
  type SalesHoursResponse,
  type SalesItemsResponse,
  type SalesSummaryResponse,
  type TablesReportResponse,
  type TipsReportResponse,
} from '@durby/shared';
import { RequireFeature } from '../../platform/config/entitlements';
import { ZodQuery } from '../../platform/http';
import { RequirePermission } from '../../platform/rbac';
import { ReportsService } from './reports.service';

/** /api/v1/reports (docs/modules/reports.md → Routes). Reads only. */
@RequireFeature('reports')
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @RequireFeature('pos')
  @RequirePermission('reports.sales.read')
  @Get('overview')
  overview(): Promise<OverviewResponse> {
    return this.reports.overview();
  }

  /** The locations and business days of the sales and tables tabs. */
  @RequireFeature('pos')
  @RequirePermission('reports.sales.read')
  @Get('sales/places')
  salesPlaces(): Promise<ReportPlacesResponse> {
    return this.reports.placesFor('reports.sales.read');
  }

  /** The locations and business days of the reservations tab. */
  @RequireFeature('reservations')
  @RequirePermission('reports.reservations.read')
  @Get('reservations/places')
  reservationPlaces(): Promise<ReportPlacesResponse> {
    return this.reports.placesFor('reports.reservations.read');
  }

  /** The locations and business days of the profit tab (ADR 0107). */
  @RequireFeature('inventory')
  @RequirePermission('reports.profit.read')
  @Get('profit/places')
  profitPlaces(): Promise<ReportPlacesResponse> {
    return this.reports.placesFor('reports.profit.read');
  }

  /** Revenue without VAT against the ingredient cost booked when sold, per day and dish (ADR 0107). */
  @RequireFeature('inventory')
  @RequirePermission('reports.profit.read')
  @Get('profit')
  profit(
    @Query(new ZodQuery(reportQuerySchema)) query: ReportQuery,
  ): Promise<ProfitReportResponse> {
    return this.reports.profit(query);
  }

  /** The locations and business days of the tips tab (ADR 0108). */
  @RequireFeature('pos')
  @RequirePermission('reports.tips.read')
  @Get('tips/places')
  tipPlaces(): Promise<ReportPlacesResponse> {
    return this.reports.placesFor('reports.tips.read');
  }

  /** Tips per person who took the payment and per business day (ADR 0108). */
  @RequireFeature('pos')
  @RequirePermission('reports.tips.read')
  @Get('tips')
  tips(@Query(new ZodQuery(reportQuerySchema)) query: ReportQuery): Promise<TipsReportResponse> {
    return this.reports.tips(query);
  }

  /** The locations and business days of the corrections tab (ADR 0111). */
  @RequireFeature('pos')
  @RequirePermission('reports.corrections.read')
  @Get('corrections/places')
  correctionPlaces(): Promise<ReportPlacesResponse> {
    return this.reports.placesFor('reports.corrections.read');
  }

  /** Cancelled items and bills, discounts, refunds and tables closed unpaid, and who did it (ADR 0111). */
  @RequireFeature('pos')
  @RequirePermission('reports.corrections.read')
  @Get('corrections')
  corrections(
    @Query(new ZodQuery(reportQuerySchema)) query: ReportQuery,
  ): Promise<CorrectionsReportResponse> {
    return this.reports.corrections(query);
  }

  @RequireFeature('pos')
  @RequirePermission('reports.sales.read')
  @Get('sales/summary')
  summary(
    @Query(new ZodQuery(reportQuerySchema)) query: ReportQuery,
  ): Promise<SalesSummaryResponse> {
    return this.reports.summary(query);
  }

  @RequireFeature('pos')
  @RequirePermission('reports.sales.read')
  @Get('sales/hours')
  hours(@Query(new ZodQuery(reportQuerySchema)) query: ReportQuery): Promise<SalesHoursResponse> {
    return this.reports.hours(query);
  }

  @RequireFeature('pos')
  @RequirePermission('reports.sales.read')
  @Get('sales/items')
  items(@Query(new ZodQuery(reportQuerySchema)) query: ReportQuery): Promise<SalesItemsResponse> {
    return this.reports.items(query);
  }

  @RequireFeature('pos')
  @RequirePermission('reports.sales.read')
  @Get('sales/categories')
  categories(
    @Query(new ZodQuery(reportQuerySchema)) query: ReportQuery,
  ): Promise<SalesCategoriesResponse> {
    return this.reports.categories(query);
  }

  @RequireFeature('pos')
  @RequirePermission('reports.sales.read')
  @Get('tables')
  tables(
    @Query(new ZodQuery(reportQuerySchema)) query: ReportQuery,
  ): Promise<TablesReportResponse> {
    return this.reports.tables(query);
  }

  @RequireFeature('reservations')
  @RequirePermission('reports.reservations.read')
  @Get('reservations')
  reservations(
    @Query(new ZodQuery(reportQuerySchema)) query: ReportQuery,
  ): Promise<ReservationsReportResponse> {
    return this.reports.reservations(query);
  }
}
