CREATE TABLE "shared_edition" (
	"byline" text,
	"id" text PRIMARY KEY,
	"draft" jsonb NOT NULL,
	"published_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"cover_id" text,
	"page_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shared_image" (
	"jpeg" text,
	"id" text PRIMARY KEY,
	"source" text NOT NULL,
	"page_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shared_link" (
	"label" text,
	"id" text PRIMARY KEY,
	"opened_at" timestamp(3) with time zone,
	"expires_at" timestamp(3) with time zone,
	"link_hash" text NOT NULL UNIQUE,
	"secret" jsonb NOT NULL,
	"page_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shared_page" (
	"public_key" text,
	"id" text PRIMARY KEY,
	"opened_at" timestamp(3) with time zone,
	"public_path" text UNIQUE,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"address" jsonb,
	"draft" jsonb NOT NULL,
	"draft_revision" integer DEFAULT 0 NOT NULL,
	"community" boolean DEFAULT false NOT NULL,
	"audience" text DEFAULT 'private' NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shared_row" (
	"part" text,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"subject" text NOT NULL,
	"ordinal" integer NOT NULL,
	"member_only" boolean DEFAULT false NOT NULL,
	"image_id" text,
	"values" jsonb NOT NULL,
	"membership_id" text,
	"section_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shared_section" (
	"user_id" text,
	"entry_id" text,
	"id" text PRIMARY KEY,
	"digest" text NOT NULL,
	"next_refresh_at" timestamp(3) with time zone,
	"position" integer NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"source" jsonb NOT NULL,
	"rule" jsonb,
	"kind" text NOT NULL,
	"period" jsonb,
	"chart" jsonb,
	"columns" jsonb NOT NULL,
	"edition_id" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "application" ADD COLUMN "offered_destinations" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "shared_edition_page_idx" ON "shared_edition" ("page_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_image_source_idx" ON "shared_image" ("page_id","source");--> statement-breakpoint
CREATE INDEX "shared_link_page_idx" ON "shared_link" ("page_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_link_own_idx" ON "shared_link" ("page_id") WHERE "label" is null;--> statement-breakpoint
CREATE INDEX "shared_page_owner_idx" ON "shared_page" ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "shared_row_image_idx" ON "shared_row" ("image_id");--> statement-breakpoint
CREATE INDEX "shared_row_subject_idx" ON "shared_row" ("subject");--> statement-breakpoint
CREATE INDEX "shared_row_membership_idx" ON "shared_row" ("membership_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_row_key_idx" ON "shared_row" ("section_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_row_position_idx" ON "shared_row" ("section_id","ordinal");--> statement-breakpoint
CREATE INDEX "shared_section_entry_idx" ON "shared_section" ("user_id","entry_id");--> statement-breakpoint
CREATE INDEX "shared_section_refresh_idx" ON "shared_section" ("next_refresh_at");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_section_position_idx" ON "shared_section" ("edition_id","position");--> statement-breakpoint
ALTER TABLE "shared_edition" ADD CONSTRAINT "shared_edition_cover_id_shared_image_id_fkey" FOREIGN KEY ("cover_id") REFERENCES "shared_image"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "shared_edition" ADD CONSTRAINT "shared_edition_page_id_shared_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "shared_page"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "shared_image" ADD CONSTRAINT "shared_image_page_id_shared_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "shared_page"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "shared_link" ADD CONSTRAINT "shared_link_page_id_shared_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "shared_page"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "shared_page" ADD CONSTRAINT "shared_page_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "shared_row" ADD CONSTRAINT "shared_row_image_id_shared_image_id_fkey" FOREIGN KEY ("image_id") REFERENCES "shared_image"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "shared_row" ADD CONSTRAINT "shared_row_membership_id_relationship_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "relationship"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "shared_row" ADD CONSTRAINT "shared_row_section_id_shared_section_id_fkey" FOREIGN KEY ("section_id") REFERENCES "shared_section"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "shared_section" ADD CONSTRAINT "shared_section_edition_id_shared_edition_id_fkey" FOREIGN KEY ("edition_id") REFERENCES "shared_edition"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "shared_section" ADD CONSTRAINT "shared_section_user_id_entry_id_personal_entry_user_id_id_fkey" FOREIGN KEY ("user_id","entry_id") REFERENCES "personal_entry"("user_id","id") ON DELETE CASCADE;