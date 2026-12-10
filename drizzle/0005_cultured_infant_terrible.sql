CREATE TABLE "pending_signups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" varchar(254) NOT NULL,
	"full_name" varchar(120) NOT NULL,
	"shop_name" varchar(120) NOT NULL,
	"password_hash" text NOT NULL,
	"currency" varchar(3) DEFAULT 'CDF' NOT NULL,
	"timezone" varchar(80) DEFAULT 'Africa/Kinshasa' NOT NULL,
	"code_hash" varchar(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"send_available_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pending_signups_email_unique" UNIQUE("email"),
	CONSTRAINT "pending_signups_currency_ck" CHECK ("pending_signups"."currency" in ('CDF', 'USD', 'EUR')),
	CONSTRAINT "pending_signups_attempts_ck" CHECK ("pending_signups"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "shop_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"plan_name" varchar(80) NOT NULL,
	"status" varchar(16) NOT NULL,
	"starts_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"grace_days" integer DEFAULT 7 NOT NULL,
	"notes" varchar(500),
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shop_subscriptions_status_ck" CHECK ("shop_subscriptions"."status" in ('trialing', 'active', 'past_due', 'suspended', 'cancelled')),
	CONSTRAINT "shop_subscriptions_grace_days_ck" CHECK ("shop_subscriptions"."grace_days" between 0 and 30)
);
--> statement-breakpoint
ALTER TABLE "shop_subscriptions" ADD CONSTRAINT "shop_subscriptions_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shop_subscriptions" ADD CONSTRAINT "shop_subscriptions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pending_signups_expires_at_idx" ON "pending_signups" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "shop_subscriptions_shop_created_at_idx" ON "shop_subscriptions" USING btree ("shop_id","created_at");--> statement-breakpoint
INSERT INTO "shop_subscriptions" ("shop_id", "plan_name", "status", "starts_at", "expires_at", "grace_days")
SELECT "shops"."id", 'Ancien abonnement', 'active', "shops"."created_at", NULL, 7
FROM "shops"
WHERE NOT EXISTS (
	SELECT 1 FROM "shop_subscriptions"
	WHERE "shop_subscriptions"."shop_id" = "shops"."id"
);