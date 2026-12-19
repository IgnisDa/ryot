CREATE TABLE "shared_link" (
	"id" text PRIMARY KEY,
	"label" text NOT NULL,
	"opened_at" timestamp(3) with time zone,
	"expires_at" timestamp(3) with time zone,
	"link_hash" text NOT NULL UNIQUE,
	"secret" jsonb NOT NULL,
	"page_id" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "shared_page" ADD COLUMN "rule" text;--> statement-breakpoint
ALTER TABLE "shared_page" ADD COLUMN "entry_id" text;--> statement-breakpoint
ALTER TABLE "shared_page" ADD COLUMN "public_key" text;--> statement-breakpoint
ALTER TABLE "shared_page" ADD COLUMN "public_path" text;--> statement-breakpoint
ALTER TABLE "shared_page" ADD COLUMN "next_refresh_at" timestamp(3) with time zone;--> statement-breakpoint
ALTER TABLE "shared_page" ADD COLUMN "address" jsonb;--> statement-breakpoint
ALTER TABLE "shared_page" ADD COLUMN "failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "shared_page" ADD COLUMN "community" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "shared_row" ADD COLUMN "value" double precision;--> statement-breakpoint
ALTER TABLE "shared_row" ADD COLUMN "section" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "shared_row" ADD COLUMN "membership_id" text;--> statement-breakpoint
ALTER TABLE "shared_page" ADD CONSTRAINT "shared_page_public_path_key" UNIQUE("public_path");--> statement-breakpoint
CREATE INDEX "shared_link_page_idx" ON "shared_link" ("page_id");--> statement-breakpoint
CREATE INDEX "shared_page_refresh_idx" ON "shared_page" ("next_refresh_at");--> statement-breakpoint
ALTER TABLE "shared_link" ADD CONSTRAINT "shared_link_page_id_shared_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "shared_page"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "shared_page" ADD CONSTRAINT "shared_page_user_id_entry_id_personal_entry_user_id_id_fkey" FOREIGN KEY ("user_id","entry_id") REFERENCES "personal_entry"("user_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "shared_row" ADD CONSTRAINT "shared_row_membership_id_relationship_id_fkey" FOREIGN KEY ("membership_id") REFERENCES "relationship"("id") ON DELETE SET NULL;