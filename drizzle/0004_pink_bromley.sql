ALTER TABLE "shops" ALTER COLUMN "currency" SET DEFAULT 'CDF';--> statement-breakpoint
UPDATE "shops" SET "currency" = 'CDF' WHERE "currency" = 'XOF';