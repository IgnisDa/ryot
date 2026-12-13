CREATE TABLE "personal_rule" (
	"user_id" text,
	"id" text,
	"record" jsonb NOT NULL,
	"next_check" timestamp(3) with time zone,
	"notification_id" text,
	"channel_updated_at" timestamp(3) with time zone,
	CONSTRAINT "personal_rule_pkey" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE INDEX "personal_rule_due_idx" ON "personal_rule" ("next_check");--> statement-breakpoint
ALTER TABLE "personal_rule" ADD CONSTRAINT "personal_rule_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;