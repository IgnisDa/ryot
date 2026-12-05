DROP TABLE "agent_script_execution";--> statement-breakpoint
ALTER TABLE "script_run" DROP CONSTRAINT "script_run_kind_check", ADD CONSTRAINT "script_run_kind_check" CHECK (("kind" = 'after-hook' and "trigger_id" is not null and "hook_slug" is not null and "hook_name" is not null) or ("kind" in ('workflow', 'assistant') and "trigger_id" is null and "hook_slug" is null and "hook_name" is null));--> statement-breakpoint
ALTER TABLE "script_run" DROP CONSTRAINT "script_run_live_script_check", ADD CONSTRAINT "script_run_live_script_check" CHECK ("kind" = 'assistant' or "status" not in ('queued', 'running') or "sandbox_script_id" is not null);--> statement-breakpoint
WITH "waiting" AS (
	SELECT e."workflow_name", e."execution_id", c."id" AS "call_id"
	FROM "assistant_tool_call" c
	JOIN "workflow_execution" e ON e."workflow_name" = 'AssistantTurnWorkflow' AND e."status" = 'active'
		AND e."payload"->>'turnId' = c."turn_id"
	WHERE c."call"->>'kind' = 'capability' AND c."result" IS NULL AND c."decision" IS NULL
), "declined" AS (
	INSERT INTO "workflow_step" ("workflow_name", "execution_id", "kind", "name", "attempt", "exit")
	SELECT "workflow_name", "execution_id", 'deferred', 'approval:' || "call_id", 0, '{"_tag":"Success","value":"decline"}'::json
	FROM "waiting"
	ON CONFLICT DO NOTHING
)
INSERT INTO "job" ("id", "kind", "status", "payload", "key", "attempts", "priority", "max_attempts", "backoff_ms", "max_backoff_ms")
SELECT DISTINCT ON ("workflow_name", "execution_id") gen_random_uuid()::text, 'workflow-activation', 'queued',
	json_build_object('workflowName', "workflow_name", 'executionId', "execution_id"),
	'[' || to_json("workflow_name")::text || ',' || to_json("execution_id")::text || ']', 0, 0, 100, 1000, 3600000
FROM "waiting"
ON CONFLICT DO NOTHING;
