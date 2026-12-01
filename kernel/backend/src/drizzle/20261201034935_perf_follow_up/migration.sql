CREATE TABLE "derived_rebuild" (
	"revision" integer DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"user_id" text,
	"plugin_id" text,
	CONSTRAINT "derived_rebuild_pkey" PRIMARY KEY("user_id","plugin_id"),
	CONSTRAINT "derived_rebuild_status_check" CHECK ("status" in ('pending', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "derived_rollup" (
	"at" timestamp(3) with time zone,
	"day" timestamp(3) with time zone,
	"dimension1" text,
	"dimension2" text,
	"dimension3" text,
	"dimension4" text,
	"rollup" text,
	"target_id" text,
	"measure1" double precision,
	"measure2" double precision,
	"measure3" double precision,
	"measure4" double precision,
	"measure5" double precision,
	"measure6" double precision,
	"measure7" double precision,
	"measure8" double precision,
	"measure9" double precision,
	"measure10" double precision,
	"measure11" double precision,
	"measure12" double precision,
	"measure13" double precision,
	"measure14" double precision,
	"measure15" double precision,
	"measure16" double precision,
	"measure17" double precision,
	"measure18" double precision,
	"measure19" double precision,
	"measure20" double precision,
	"measure21" double precision,
	"measure22" double precision,
	"measure23" double precision,
	"measure24" double precision,
	"measure25" double precision,
	"measure26" double precision,
	"measure27" double precision,
	"measure28" double precision,
	"measure29" double precision,
	"measure30" double precision,
	"measure31" double precision,
	"measure32" double precision,
	"user_id" text,
	"plugin_id" text NOT NULL,
	"subject_entity_id" text NOT NULL,
	CONSTRAINT "derived_rollup_pkey" PRIMARY KEY("user_id","target_id","rollup")
);
--> statement-breakpoint
CREATE TABLE "user_plugin" (
	"owner_user_id" text,
	"config_revision_id" text,
	"is_hidden" boolean NOT NULL,
	"is_listed" boolean NOT NULL,
	"sort_order" integer NOT NULL,
	"is_executable" boolean NOT NULL,
	"installation_id" text PRIMARY KEY,
	"is_definition_effective" boolean NOT NULL,
	"scope" text NOT NULL,
	"package_id" text NOT NULL,
	"user_id" text NOT NULL,
	"health" text NOT NULL,
	"plugin_id" text NOT NULL,
	"active_revision_id" text NOT NULL,
	CONSTRAINT "user_plugin_user_id_plugin_id_unique" UNIQUE("user_id","plugin_id")
);
--> statement-breakpoint
ALTER TABLE "definition_provider_operation" ADD COLUMN "options_schema" jsonb;--> statement-breakpoint
ALTER TABLE "derived_value" ADD COLUMN "filter_key" text;--> statement-breakpoint
ALTER TABLE "derived_value" ADD COLUMN "sort_at" timestamp(3) with time zone;--> statement-breakpoint
ALTER TABLE "derived_value" ADD COLUMN "target_schema_slug" text;--> statement-breakpoint
DROP INDEX "automation_run_history_idx";--> statement-breakpoint
CREATE INDEX "automation_run_history_idx" ON "automation_run" ("execution_user_id","queued_at","id" collate "C");--> statement-breakpoint
DROP INDEX "event_user_entity_schema_order_idx";--> statement-breakpoint
CREATE INDEX "event_user_entity_schema_order_idx" ON "event" ("user_id","entity_id","event_schema_slug","occurred_at","created_at","id" collate "C");--> statement-breakpoint
DROP INDEX "event_user_schema_occurred_at_idx";--> statement-breakpoint
CREATE INDEX "event_user_schema_occurred_at_idx" ON "event" ("user_id","event_schema_plugin_id","event_schema_slug","occurred_at","created_at","id" collate "C");--> statement-breakpoint
DROP INDEX "event_user_session_order_idx";--> statement-breakpoint
CREATE INDEX "event_user_session_order_idx" ON "event" ("user_id","session_entity_id","occurred_at","created_at","id" collate "C");--> statement-breakpoint
DROP INDEX "import_run_user_id_created_at_idx";--> statement-breakpoint
CREATE INDEX "import_run_user_id_created_at_idx" ON "import_run" ("user_id","created_at");--> statement-breakpoint
DROP INDEX "import_run_integration_id_created_at_idx";--> statement-breakpoint
CREATE INDEX "import_run_integration_id_created_at_idx" ON "import_run" ("integration_id","created_at");--> statement-breakpoint
DROP INDEX "integration_user_id_created_at_idx";--> statement-breakpoint
CREATE INDEX "integration_user_id_created_at_idx" ON "integration" ("user_id","created_at");--> statement-breakpoint
DROP INDEX "notification_owner_idx";--> statement-breakpoint
CREATE INDEX "notification_owner_idx" ON "notification" ("user_id","created_at","id" collate "C");--> statement-breakpoint
DROP INDEX "notification_channel_user_id_created_at_idx";--> statement-breakpoint
CREATE INDEX "notification_channel_user_id_created_at_idx" ON "notification_channel" ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "derived_rollup_day_idx" ON "derived_rollup" ("user_id","plugin_id","rollup","day");--> statement-breakpoint
CREATE INDEX "derived_rollup_subject_idx" ON "derived_rollup" ("subject_entity_id","user_id");--> statement-breakpoint
CREATE INDEX "derived_value_key_idx" ON "derived_value" ("user_id","plugin_id","target_schema_slug","filter_key","sort_at" DESC NULLS LAST,"subject_entity_id" collate "C" desc,"target_id" collate "C") WHERE "kind" = 'relationship';--> statement-breakpoint
CREATE INDEX "derived_value_unsettled_idx" ON "derived_value" ("user_id","plugin_id") WHERE "kind" = 'subject' and "status" <> 'ready';--> statement-breakpoint
CREATE INDEX "user_plugin_plugin_id_idx" ON "user_plugin" ("plugin_id");--> statement-breakpoint
CREATE INDEX "user_plugin_active_revision_id_idx" ON "user_plugin" ("active_revision_id");--> statement-breakpoint
ALTER TABLE "derived_rebuild" ADD CONSTRAINT "derived_rebuild_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "derived_rebuild" ADD CONSTRAINT "derived_rebuild_plugin_id_plugin_id_fkey" FOREIGN KEY ("plugin_id") REFERENCES "plugin"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "derived_rollup" ADD CONSTRAINT "derived_rollup_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "derived_rollup" ADD CONSTRAINT "derived_rollup_plugin_id_plugin_id_fkey" FOREIGN KEY ("plugin_id") REFERENCES "plugin"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "derived_rollup" ADD CONSTRAINT "derived_rollup_subject_entity_id_entity_id_fkey" FOREIGN KEY ("subject_entity_id") REFERENCES "entity"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "user_plugin" ADD CONSTRAINT "user_plugin_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "user_plugin" ADD CONSTRAINT "user_plugin_plugin_id_plugin_id_fkey" FOREIGN KEY ("plugin_id") REFERENCES "plugin"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "user_plugin" ADD CONSTRAINT "user_plugin_active_revision_id_plugin_revision_id_fkey" FOREIGN KEY ("active_revision_id") REFERENCES "plugin_revision"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "user_plugin" ADD CONSTRAINT "user_plugin_installation_fk" FOREIGN KEY ("installation_id","user_id") REFERENCES "plugin_installation"("id","user_id") ON DELETE CASCADE;