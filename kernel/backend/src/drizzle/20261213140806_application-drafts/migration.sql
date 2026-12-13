CREATE TABLE "application_draft" (
	"user_id" text,
	"actor" text,
	"family" text,
	"fingerprint" text NOT NULL,
	CONSTRAINT "application_draft_pkey" PRIMARY KEY("user_id","actor","family")
);
--> statement-breakpoint
ALTER TABLE "application_revision" ADD COLUMN "author" text;--> statement-breakpoint
ALTER TABLE "application_revision" ADD COLUMN "added_fields" jsonb;--> statement-breakpoint
ALTER TABLE "application_draft" ADD CONSTRAINT "application_draft_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;