CREATE TABLE "application" (
	"id" text PRIMARY KEY,
	"revision" integer NOT NULL,
	"is_default" boolean NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "application_revision" (
	"application_id" text,
	"revision" integer,
	"previous_home" jsonb,
	"home" jsonb NOT NULL,
	CONSTRAINT "application_revision_pkey" PRIMARY KEY("application_id","revision")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "application_default_account_idx" ON "application" ("user_id") WHERE "is_default";--> statement-breakpoint
ALTER TABLE "application" ADD CONSTRAINT "application_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "application_revision" ADD CONSTRAINT "application_revision_application_id_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "application"("id") ON DELETE CASCADE;