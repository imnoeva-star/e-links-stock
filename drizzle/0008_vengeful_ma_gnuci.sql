ALTER TABLE "sale_lines" ALTER COLUMN "stock_item_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_movements" ALTER COLUMN "stock_item_id" DROP NOT NULL;