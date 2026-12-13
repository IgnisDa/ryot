ALTER TABLE "application_revision" ADD COLUMN "undo_tracker" jsonb;--> statement-breakpoint
ALTER TABLE "personal_tracker" ADD COLUMN "access_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "personal_tracker" ADD COLUMN "design_grant" jsonb;