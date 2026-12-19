ALTER TABLE "push_subscriptions" DROP CONSTRAINT "push_subscriptions_shop_user_fk";
--> statement-breakpoint
ALTER TABLE "sales_alerts" DROP CONSTRAINT "sales_alerts_shop_sale_fk";
--> statement-breakpoint
ALTER TABLE "sales_alerts" DROP CONSTRAINT "sales_alerts_shop_sale_line_fk";
--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_shop_user_fk" FOREIGN KEY ("shop_id","user_id") REFERENCES "public"."shop_memberships"("shop_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_alerts" ADD CONSTRAINT "sales_alerts_shop_sale_fk" FOREIGN KEY ("shop_id","sale_id") REFERENCES "public"."sales"("shop_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_alerts" ADD CONSTRAINT "sales_alerts_shop_sale_line_fk" FOREIGN KEY ("shop_id","sale_line_id") REFERENCES "public"."sale_lines"("shop_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
INSERT INTO "sales_alerts" (
	"shop_id",
	"sale_id",
	"sale_line_id",
	"seller_name",
	"category_name",
	"brand_name",
	"model_name",
	"quantity",
	"amount",
	"currency",
	"stock_remaining",
	"read_at",
	"created_at"
)
SELECT
	s."shop_id",
	s."id",
	sl."id",
	u."full_name",
	sl."category_name",
	sl."brand_name",
	sl."model_name",
	sl."quantity",
	CASE
		WHEN sl."line_total" IS NOT NULL THEN sl."line_total"
		WHEN sl."unit_price" IS NOT NULL THEN sl."unit_price" * sl."quantity"
		WHEN COUNT(*) OVER (PARTITION BY sl."shop_id", sl."sale_id") = 1 THEN s."total_amount"
		ELSE NULL
	END,
	sl."currency",
	sm."quantity_after",
	s."created_at",
	s."created_at"
FROM "sales" s
INNER JOIN "sale_lines" sl ON sl."shop_id" = s."shop_id" AND sl."sale_id" = s."id"
INNER JOIN "users" u ON u."id" = s."seller_id"
LEFT JOIN "stock_movements" sm ON sm."shop_id" = sl."shop_id" AND sm."sale_line_id" = sl."id" AND sm."type" = 'sale'
ON CONFLICT ("shop_id", "sale_line_id") DO NOTHING;