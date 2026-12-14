ALTER TABLE "platform_daily_reports" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_daily_reports" ADD COLUMN "next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_daily_reports" ADD CONSTRAINT "platform_daily_reports_delivery_status_ck" CHECK ("platform_daily_reports"."delivery_status" in ('sent', 'failed', 'pending'));--> statement-breakpoint
ALTER TABLE "platform_daily_reports" ADD CONSTRAINT "platform_daily_reports_attempts_ck" CHECK ("platform_daily_reports"."attempts" >= 0);