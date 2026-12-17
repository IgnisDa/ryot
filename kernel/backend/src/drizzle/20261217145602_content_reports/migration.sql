CREATE TABLE "content_report" (
	"details" text,
	"resolved_at" timestamp(3) with time zone,
	"subject_name" text NOT NULL,
	"subject_detail" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"subject_kind" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"reporter_id" text,
	"entity_id" text,
	"plugin_id" text,
	"id" text PRIMARY KEY,
	CONSTRAINT "content_report_status_check" CHECK ("status" in ('open', 'resolved', 'dismissed')),
	CONSTRAINT "content_report_subject_check" CHECK ("entity_id" is null or "plugin_id" is null),
	CONSTRAINT "content_report_resolution_check" CHECK (("status" = 'open') = ("resolved_at" is null))
);
--> statement-breakpoint
CREATE TABLE "hidden_entity" (
	"entity_name" text NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"user_id" text,
	"entity_id" text NOT NULL,
	"id" text PRIMARY KEY
);
--> statement-breakpoint
CREATE INDEX "content_report_status_idx" ON "content_report" ("status","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "hidden_entity_user_idx" ON "hidden_entity" ("user_id","entity_id") WHERE ("user_id" is not null);--> statement-breakpoint
CREATE UNIQUE INDEX "hidden_entity_everyone_idx" ON "hidden_entity" ("entity_id") WHERE ("user_id" is null);--> statement-breakpoint
CREATE INDEX "hidden_entity_entity_idx" ON "hidden_entity" ("entity_id");--> statement-breakpoint
ALTER TABLE "content_report" ADD CONSTRAINT "content_report_reporter_id_user_id_fkey" FOREIGN KEY ("reporter_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "content_report" ADD CONSTRAINT "content_report_entity_id_entity_id_fkey" FOREIGN KEY ("entity_id") REFERENCES "entity"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "content_report" ADD CONSTRAINT "content_report_plugin_id_plugin_id_fkey" FOREIGN KEY ("plugin_id") REFERENCES "plugin"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "hidden_entity" ADD CONSTRAINT "hidden_entity_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "hidden_entity" ADD CONSTRAINT "hidden_entity_entity_id_entity_id_fkey" FOREIGN KEY ("entity_id") REFERENCES "entity"("id") ON DELETE CASCADE;