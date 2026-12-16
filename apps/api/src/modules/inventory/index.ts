// Public API of the inventory module (docs/modules/inventory.md). Other modules import only this file.
export { InventoryModule } from './inventory.module';
export { StockService } from './stock.service';
export { InventoryLookup } from './inventory-lookup.service';
export { ConsumptionCostReader, type LineCost } from './consumption-cost-reader';
