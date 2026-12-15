import { Module } from '@nestjs/common';
import { BillingModule } from './modules/billing';
import { CatalogModule } from './modules/catalog';
import { FiscalModule } from './modules/fiscal';
import { InventoryModule } from './modules/inventory';
import { OrdersModule } from './modules/orders';
import { PosModule } from './modules/pos';
import { ReportsModule } from './modules/reports';
import { ReservationsModule } from './modules/reservations';
import { WorkspaceModule } from './modules/workspace';
import { PlatformModule } from './platform/platform.module';

@Module({
  imports: [
    PlatformModule,
    BillingModule,
    CatalogModule,
    InventoryModule,
    FiscalModule,
    OrdersModule,
    PosModule,
    ReservationsModule,
    ReportsModule,
    WorkspaceModule,
  ],
})
export class AppModule {}
