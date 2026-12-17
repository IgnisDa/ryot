CREATE TABLE "assistant_consent" (
	"user_id" text PRIMARY KEY,
	"id" text NOT NULL,
	"binding" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "assistant_conversation" ADD COLUMN "screenshot_consent" text;--> statement-breakpoint
ALTER TABLE "assistant_turn" ADD COLUMN "consent_id" text;--> statement-breakpoint
ALTER TABLE "assistant_consent" ADD CONSTRAINT "assistant_consent_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;