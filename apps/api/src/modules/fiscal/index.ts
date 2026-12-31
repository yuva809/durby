// Public API of the fiscal module (docs/modules/fiscal.md, ADR 0090). Other modules import only this file.
export { FiscalModule } from './fiscal.module';
export { type ReceiptRefund, RefundReader } from './refund-reader';
export { type ReceiptTip, TipReader, type TipSpan } from './tip-reader';
