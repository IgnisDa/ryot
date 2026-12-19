ALTER TABLE "shared_edition" DROP CONSTRAINT "shared_edition_page_id_shared_page_id_fkey";--> statement-breakpoint
ALTER TABLE "shared_row" DROP CONSTRAINT "shared_row_edition_id_shared_edition_id_fkey";--> statement-breakpoint
ALTER TABLE "shared_link" DROP CONSTRAINT "shared_link_page_id_shared_page_id_fkey";--> statement-breakpoint
DROP TABLE "shared_edition";--> statement-breakpoint
DROP TABLE "shared_page";--> statement-breakpoint
DROP TABLE "shared_row";--> statement-breakpoint
DROP TABLE "shared_link";--> statement-breakpoint
ALTER TABLE "plugin_revision" ADD COLUMN "starting_points" jsonb;