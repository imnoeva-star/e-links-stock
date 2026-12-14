CREATE TABLE "platform_daily_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"report_date" varchar(10) NOT NULL,
	"payload" jsonb NOT NULL,
	"delivery_status" varchar(16) NOT NULL,
	"delivery_error" varchar(300),
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_daily_reports_report_date_unique" UNIQUE("report_date")
);
--> statement-breakpoint
CREATE TABLE "platform_health_state" (
	"id" varchar(32) PRIMARY KEY NOT NULL,
	"last_cron_at" timestamp with time zone,
	"last_successful_at" timestamp with time zone,
	"last_failure_at" timestamp with time zone,
	"last_failure_code" varchar(80),
	"last_report_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_incidents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fingerprint" varchar(64) NOT NULL,
	"severity" varchar(16) NOT NULL,
	"code" varchar(80) NOT NULL,
	"route" varchar(120) NOT NULL,
	"status" varchar(16) DEFAULT 'open' NOT NULL,
	"occurrences" integer DEFAULT 1 NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_notified_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_incidents_fingerprint_unique" UNIQUE("fingerprint"),
	CONSTRAINT "platform_incidents_severity_ck" CHECK ("platform_incidents"."severity" in ('warning', 'critical')),
	CONSTRAINT "platform_incidents_status_ck" CHECK ("platform_incidents"."status" in ('open', 'acknowledged', 'resolved')),
	CONSTRAINT "platform_incidents_occurrences_ck" CHECK ("platform_incidents"."occurrences" > 0)
);
--> statement-breakpoint
CREATE TABLE "platform_usage_daily" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"activity_date" varchar(10) NOT NULL,
	"logins" integer DEFAULT 0 NOT NULL,
	"sales" integer DEFAULT 0 NOT NULL,
	"restocks" integer DEFAULT 0 NOT NULL,
	"catalog_changes" integer DEFAULT 0 NOT NULL,
	"admin_actions" integer DEFAULT 0 NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_usage_daily_shop_date_uq" UNIQUE("shop_id","activity_date"),
	CONSTRAINT "platform_usage_daily_counts_ck" CHECK (
    "platform_usage_daily"."logins" >= 0 and
    "platform_usage_daily"."sales" >= 0 and
    "platform_usage_daily"."restocks" >= 0 and
    "platform_usage_daily"."catalog_changes" >= 0 and
    "platform_usage_daily"."admin_actions" >= 0
  )
);
--> statement-breakpoint
ALTER TABLE "platform_usage_daily" ADD CONSTRAINT "platform_usage_daily_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "platform_incidents_status_last_seen_idx" ON "platform_incidents" USING btree ("status","last_seen_at");--> statement-breakpoint
CREATE INDEX "platform_usage_daily_date_idx" ON "platform_usage_daily" USING btree ("activity_date");