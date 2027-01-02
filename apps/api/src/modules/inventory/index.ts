// Public API of the inventory module (docs/modules/inventory.md). Other modules import only this file.
export { InventoryModule } from './inventory.module';
export { StockService } from './stock.service';
export { ExpiryAlert } from './expiry-alert.service';
export { ExpiryAlertScheduler } from './expiry-alert.scheduler';
export { InventoryLookup } from './inventory-lookup.service';
export { RequestGoodsReader, type SuppliedItem } from './request-goods-reader';
export { ConsumptionCostReader, type LineCost } from './consumption-cost-reader';
