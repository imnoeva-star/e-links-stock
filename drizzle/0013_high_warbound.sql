ALTER TABLE "stock_movements" ADD COLUMN "category_name" varchar(80);--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "brand_name" varchar(80);--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "model_name" varchar(100);--> statement-breakpoint
UPDATE "stock_movements" AS movement
SET
  "category_name" = category."name",
  "brand_name" = brand."name",
  "model_name" = model."name"
FROM "stock_items" AS item
LEFT JOIN "categories" AS category
  ON category."shop_id" = item."shop_id" AND category."id" = item."category_id"
LEFT JOIN "device_models" AS model
  ON model."shop_id" = item."shop_id" AND model."id" = item."model_id"
LEFT JOIN "brands" AS brand
  ON brand."shop_id" = model."shop_id" AND brand."id" = model."brand_id"
WHERE movement."shop_id" = item."shop_id" AND movement."stock_item_id" = item."id";