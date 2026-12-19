CREATE TABLE "push_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"endpoint" varchar(2048) NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_subscriptions_shop_user_endpoint_uq" UNIQUE("shop_id","user_id","endpoint")
);
--> statement-breakpoint
CREATE TABLE "sales_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"sale_line_id" uuid NOT NULL,
	"seller_name" varchar(120) NOT NULL,
	"category_name" varchar(80) NOT NULL,
	"brand_name" varchar(80) NOT NULL,
	"model_name" varchar(100) NOT NULL,
	"quantity" integer NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"currency" varchar(3) NOT NULL,
	"stock_remaining" integer,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_alerts_shop_line_uq" UNIQUE("shop_id","sale_line_id"),
	CONSTRAINT "sales_alerts_quantity_positive_ck" CHECK ("sales_alerts"."quantity" > 0),
	CONSTRAINT "sales_alerts_currency_ck" CHECK ("sales_alerts"."currency" in ('CDF', 'USD', 'EUR'))
);
--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_shop_user_fk" FOREIGN KEY ("shop_id","user_id") REFERENCES "public"."shop_memberships"("shop_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_alerts" ADD CONSTRAINT "sales_alerts_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_alerts" ADD CONSTRAINT "sales_alerts_shop_sale_fk" FOREIGN KEY ("shop_id","sale_id") REFERENCES "public"."sales"("shop_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_alerts" ADD CONSTRAINT "sales_alerts_shop_sale_line_fk" FOREIGN KEY ("shop_id","sale_line_id") REFERENCES "public"."sale_lines"("shop_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "push_subscriptions_shop_idx" ON "push_subscriptions" USING btree ("shop_id");--> statement-breakpoint
CREATE INDEX "sales_alerts_shop_created_idx" ON "sales_alerts" USING btree ("shop_id","created_at");--> statement-breakpoint
CREATE INDEX "sales_alerts_shop_read_idx" ON "sales_alerts" USING btree ("shop_id","read_at");