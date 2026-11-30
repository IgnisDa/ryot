CREATE TABLE "entity_provider_asset" (
	"purpose" text NOT NULL,
	"source_id" text,
	"generation" text,
	"position" integer NOT NULL,
	"published" boolean NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"asset" jsonb NOT NULL,
	"entity_id" text,
	CONSTRAINT "entity_provider_asset_pkey" PRIMARY KEY("entity_id","generation","source_id")
);
--> statement-breakpoint
CREATE TABLE "entity_provider_asset_sync" (
	"request_id" text,
	"completed_request_id" text,
	"entity_id" text PRIMARY KEY
);
--> statement-breakpoint
CREATE INDEX "entity_provider_asset_position_idx" ON "entity_provider_asset" ("entity_id","position","source_id") WHERE "published";--> statement-breakpoint
CREATE INDEX "entity_provider_asset_primary_idx" ON "entity_provider_asset" ("entity_id") WHERE "published" and "is_primary";--> statement-breakpoint
CREATE INDEX "entity_provider_asset_purpose_idx" ON "entity_provider_asset" ("entity_id","purpose","position","source_id") WHERE "published";--> statement-breakpoint
CREATE INDEX "entity_provider_asset_pending_idx" ON "entity_provider_asset_sync" ("entity_id") WHERE "request_id" is null;--> statement-breakpoint
ALTER TABLE "entity_provider_asset" ADD CONSTRAINT "entity_provider_asset_entity_id_entity_id_fkey" FOREIGN KEY ("entity_id") REFERENCES "entity"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "entity_provider_asset_sync" ADD CONSTRAINT "entity_provider_asset_sync_entity_id_entity_id_fkey" FOREIGN KEY ("entity_id") REFERENCES "entity"("id") ON DELETE CASCADE;