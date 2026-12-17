CREATE TABLE "usage_consent" (
	"user_id" text PRIMARY KEY,
	"destination" text NOT NULL,
	"allowed" boolean NOT NULL,
	"country" text
);
--> statement-breakpoint
CREATE TABLE "usage_day" (
	"user_id" text NOT NULL,
	"day" integer NOT NULL,
	"counts" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_report" (
	"singleton" boolean PRIMARY KEY,
	"day" integer NOT NULL,
	"active_month" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX "usage_account_day" ON "usage_day" ("user_id","day");--> statement-breakpoint
ALTER TABLE "usage_consent" ADD CONSTRAINT "usage_consent_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "usage_day" ADD CONSTRAINT "usage_day_user_id_usage_consent_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "usage_consent"("user_id") ON DELETE CASCADE;