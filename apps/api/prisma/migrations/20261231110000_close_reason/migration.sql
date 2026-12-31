-- ADR 0111: why an order was closed with items not billed or not paid. Expand only (ADR 0004): one nullable column;
-- older releases ignore it.
ALTER TABLE "pos_orders" ADD COLUMN "close_reason" TEXT;
ALTER TABLE "pos_orders" ADD CONSTRAINT "pos_orders_close_reason_check"
  CHECK ("close_reason" IS NULL OR char_length("close_reason") BETWEEN 1 AND 40);
