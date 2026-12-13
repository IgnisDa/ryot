CREATE TABLE "upgrade_outcome" (
	"seq" serial PRIMARY KEY,
	"user_id" text NOT NULL,
	"source_kind" text NOT NULL,
	"source_id" text NOT NULL,
	"name" text NOT NULL,
	"category" text NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"entity_id" text,
	"event_id" text,
	"admission_key" text,
	"run_id" text,
	"operation_id" text,
	CONSTRAINT "upgrade_outcome_source" UNIQUE("user_id","source_kind","source_id")
);
--> statement-breakpoint
CREATE INDEX "upgrade_outcome_page" ON "upgrade_outcome" ("user_id","seq");--> statement-breakpoint
CREATE INDEX "upgrade_outcome_admission" ON "upgrade_outcome" ("user_id","admission_key");--> statement-breakpoint
CREATE INDEX "upgrade_outcome_operation" ON "upgrade_outcome" ("run_id","operation_id");--> statement-breakpoint
ALTER TABLE "upgrade_outcome" ADD CONSTRAINT "upgrade_outcome_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;