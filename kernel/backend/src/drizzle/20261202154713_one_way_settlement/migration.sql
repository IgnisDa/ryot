ALTER TABLE "entity_enrichment_request" ADD COLUMN "completes" jsonb;--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "crashes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
INSERT INTO "job" ("id", "kind", "status", "payload", "key", "attempts", "priority", "max_attempts", "backoff_ms", "max_backoff_ms")
SELECT gen_random_uuid()::text, 'workflow-activation', 'queued', json_build_object('workflowName', "completes"->>'workflowName', 'executionId', "completes"->>'executionId'),
	'[' || to_json("completes"->>'workflowName')::text || ',' || to_json("completes"->>'executionId')::text || ']', 0, 0, 100, 1000, 3600000
FROM "job"
WHERE "kind" = 'entity-population-wait' AND "completes" IS NOT NULL
ON CONFLICT DO NOTHING;--> statement-breakpoint
DELETE FROM "job" WHERE "kind" = 'entity-population-wait';
