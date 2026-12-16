-- Recipe lines by an item's content (ADR 0087). Expand only: one nullable column; a rollback needs nothing.

-- AlterTable
ALTER TABLE "recipe_lines" ADD COLUMN     "content_unit" "stock_unit";


ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_content_unit_check"
  CHECK ("content_unit" IS NULL OR "content_unit" IN ('g', 'kg', 'ml', 'l'));
