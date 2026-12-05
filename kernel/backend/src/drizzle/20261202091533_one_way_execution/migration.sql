ALTER TABLE "job" ADD COLUMN "backoff_ms" integer NOT NULL DEFAULT 10000;--> statement-breakpoint
ALTER TABLE "job" ALTER COLUMN "backoff_ms" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "retry_until" timestamp(3) with time zone;--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "completes" json;--> statement-breakpoint
CREATE UNIQUE INDEX "job_running_key_unique" ON "job" ("kind","key") WHERE "status" = 'running' and "key" is not null;