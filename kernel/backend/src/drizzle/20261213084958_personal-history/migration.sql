CREATE TABLE "history_notes" (
	"user_id" text,
	"scope" text,
	"target" text,
	"revision" integer NOT NULL,
	"fields" jsonb NOT NULL,
	"answers" jsonb NOT NULL,
	"title" text NOT NULL,
	"occurred_at" timestamp(3) with time zone NOT NULL,
	CONSTRAINT "history_notes_pkey" PRIMARY KEY("user_id","scope","target")
);
--> statement-breakpoint
ALTER TABLE "definition_event_schema" ADD COLUMN "history" jsonb;--> statement-breakpoint
CREATE INDEX "history_notes_user_id_target_index" ON "history_notes" ("user_id","target");--> statement-breakpoint
ALTER TABLE "history_notes" ADD CONSTRAINT "history_notes_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;