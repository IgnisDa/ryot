ALTER TABLE "automation_run_attempt" DROP CONSTRAINT "automation_run_attempt_run_id_automation_run_id_fkey";--> statement-breakpoint
DROP TABLE "automation_run";--> statement-breakpoint
DROP TABLE "automation_run_attempt";--> statement-breakpoint
DROP TABLE "sandbox_journal_entry";--> statement-breakpoint
DELETE FROM "job" WHERE "kind" IN ('automation-run', 'sandbox-replay-interactive', 'sandbox-replay-background');--> statement-breakpoint
INSERT INTO "job" ("id", "kind", "status", "payload", "key", "attempts", "priority", "max_attempts", "backoff_ms")
SELECT gen_random_uuid()::text, 'workflow-activation', 'queued', json_build_object('workflowName', "workflow_name", 'executionId', "execution_id"),
	'[' || to_json("workflow_name")::text || ',' || to_json("execution_id")::text || ']', 0, 0, 100, 1000
FROM "workflow_execution"
WHERE "workflow_name" = 'ScriptExecutionWorkflow' AND "status" = 'active' AND "suspension" IS DISTINCT FROM 'failed'
ON CONFLICT DO NOTHING;--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "max_backoff_ms" integer NOT NULL DEFAULT 3600000;--> statement-breakpoint
ALTER TABLE "job" ALTER COLUMN "max_backoff_ms" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "reminder" DROP CONSTRAINT "reminder_processing_check", ADD CONSTRAINT "reminder_processing_check" CHECK ("state" <> 'processing' or ("processing_at" is not null and "formatter_run_id" is not null and "trigger_id" is not null and "reconcile_at" is not null));--> statement-breakpoint
ALTER TABLE "reminder" DROP COLUMN "dispatch";--> statement-breakpoint
CREATE TABLE "script_run" (
	"hook_slug" text,
	"hook_name" text,
	"id" text PRIMARY KEY,
	"started_at" timestamp(3) with time zone,
	"finished_at" timestamp(3) with time zone,
	"script_slug" text NOT NULL,
	"output" jsonb,
	"script_content_hash" text NOT NULL,
	"logs" jsonb,
	"history_payload" jsonb,
	"artifacts_expire_at" timestamp(3) with time zone NOT NULL,
	"error" jsonb,
	"timing" jsonb,
	"queued_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"skip_reason" jsonb,
	"failure_kind" text,
	"sandbox_script_id" text,
	"history_payload_truncated" boolean DEFAULT false NOT NULL,
	"plugin_id" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"execution_user_id" text,
	"trigger_id" text,
	"plugin_revision_id" text,
	"plugin_config_revision_id" text,
	CONSTRAINT "script_run_owner_check" CHECK (("plugin_id" is null and "plugin_revision_id" is null and "plugin_config_revision_id" is null) or ("plugin_id" is not null and "plugin_revision_id" is not null and "plugin_config_revision_id" is not null)),
	CONSTRAINT "script_run_kind_check" CHECK (("kind" = 'after-hook' and "trigger_id" is not null and "hook_slug" is not null and "hook_name" is not null) or ("kind" = 'workflow' and "trigger_id" is null and "hook_slug" is null and "hook_name" is null)),
	CONSTRAINT "script_run_status_check" CHECK ("status" in ('queued', 'running', 'succeeded', 'failed', 'skipped')),
	CONSTRAINT "script_run_live_script_check" CHECK ("status" not in ('queued', 'running') or "sandbox_script_id" is not null)
);
--> statement-breakpoint
CREATE INDEX "script_run_history_idx" ON "script_run" ("execution_user_id","queued_at","id" collate "C");--> statement-breakpoint
CREATE INDEX "script_run_trigger_idx" ON "script_run" ("trigger_id");--> statement-breakpoint
CREATE INDEX "script_run_plugin_idx" ON "script_run" ("plugin_id");--> statement-breakpoint
CREATE INDEX "script_run_revision_idx" ON "script_run" ("plugin_revision_id");--> statement-breakpoint
CREATE INDEX "script_run_config_idx" ON "script_run" ("plugin_config_revision_id");--> statement-breakpoint
CREATE INDEX "script_run_script_idx" ON "script_run" ("sandbox_script_id");--> statement-breakpoint
CREATE INDEX "script_run_artifact_retention_idx" ON "script_run" ("artifacts_expire_at","id");--> statement-breakpoint
CREATE INDEX "script_run_history_retention_idx" ON "script_run" ("queued_at","id");--> statement-breakpoint
ALTER TABLE "script_run" ADD CONSTRAINT "script_run_sandbox_script_id_sandbox_script_id_fkey" FOREIGN KEY ("sandbox_script_id") REFERENCES "sandbox_script"("id");--> statement-breakpoint
ALTER TABLE "script_run" ADD CONSTRAINT "script_run_plugin_id_plugin_id_fkey" FOREIGN KEY ("plugin_id") REFERENCES "plugin"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "script_run" ADD CONSTRAINT "script_run_execution_user_id_user_id_fkey" FOREIGN KEY ("execution_user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "script_run" ADD CONSTRAINT "script_run_trigger_id_automation_trigger_id_fkey" FOREIGN KEY ("trigger_id") REFERENCES "automation_trigger"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "script_run" ADD CONSTRAINT "script_run_plugin_revision_id_plugin_revision_id_fkey" FOREIGN KEY ("plugin_revision_id") REFERENCES "plugin_revision"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "script_run" ADD CONSTRAINT "script_run_P22mpJAonMkl_fkey" FOREIGN KEY ("plugin_config_revision_id") REFERENCES "plugin_config_revision"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "script_run" ADD CONSTRAINT "script_run_revision_owner_fk" FOREIGN KEY ("plugin_revision_id","plugin_id") REFERENCES "plugin_revision"("id","plugin_id");--> statement-breakpoint
ALTER TABLE "script_run" ADD CONSTRAINT "script_run_config_revision_fk" FOREIGN KEY ("plugin_config_revision_id","plugin_revision_id") REFERENCES "plugin_config_revision"("id","plugin_revision_id");--> statement-breakpoint
ALTER TABLE "script_run" ADD CONSTRAINT "script_run_script_revision_fk" FOREIGN KEY ("sandbox_script_id","plugin_revision_id") REFERENCES "sandbox_script"("id","plugin_revision_id");