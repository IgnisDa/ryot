CREATE TABLE "question_library" (
	"user_id" text PRIMARY KEY,
	"revision" integer NOT NULL,
	"saved" jsonb NOT NULL,
	"grants" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "question_library" ADD CONSTRAINT "question_library_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;