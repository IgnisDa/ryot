CREATE TABLE "shared_edition" (
	"id" text PRIMARY KEY,
	"page_id" text NOT NULL,
	"request" jsonb NOT NULL,
	"title" text NOT NULL,
	"evidence" text NOT NULL,
	"count" integer NOT NULL,
	"expires_at" timestamp(3) with time zone
);
--> statement-breakpoint
CREATE TABLE "shared_page" (
	"id" text PRIMARY KEY,
	"user_id" text NOT NULL,
	"source" text NOT NULL,
	"edition" text,
	"preparation" text,
	"link_hash" text,
	"secret" jsonb,
	"opened_at" timestamp(3) with time zone
);
--> statement-breakpoint
CREATE TABLE "shared_row" (
	"edition_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"subject" text NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"detail" text,
	"image" text
);
--> statement-breakpoint
CREATE INDEX "shared_edition_expiry_idx" ON "shared_edition" ("expires_at");--> statement-breakpoint
CREATE INDEX "shared_edition_page_idx" ON "shared_edition" ("page_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_page_source_idx" ON "shared_page" ("user_id","source");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_row_position_idx" ON "shared_row" ("edition_id","ordinal");--> statement-breakpoint
CREATE INDEX "shared_row_subject_idx" ON "shared_row" ("subject");--> statement-breakpoint
ALTER TABLE "shared_edition" ADD CONSTRAINT "shared_edition_page_id_shared_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "shared_page"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "shared_page" ADD CONSTRAINT "shared_page_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "shared_row" ADD CONSTRAINT "shared_row_edition_id_shared_edition_id_fkey" FOREIGN KEY ("edition_id") REFERENCES "shared_edition"("id") ON DELETE CASCADE;