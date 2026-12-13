ALTER TABLE "personal_entry" ADD COLUMN "access_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "personal_entry" ADD COLUMN "grant" jsonb;