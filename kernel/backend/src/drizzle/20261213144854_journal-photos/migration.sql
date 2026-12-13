CREATE TABLE "journal_photo" (
	"user_id" text,
	"id" text,
	"entry_id" text,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"mime" text NOT NULL,
	"original" text NOT NULL,
	"thumbnail" text NOT NULL,
	CONSTRAINT "journal_photo_pkey" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
ALTER TABLE "personal_entry" ADD COLUMN "local_date" text;--> statement-breakpoint
CREATE INDEX "journal_photo_user_id_entry_id_index" ON "journal_photo" ("user_id","entry_id");--> statement-breakpoint
ALTER TABLE "journal_photo" ADD CONSTRAINT "journal_photo_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "journal_photo" ADD CONSTRAINT "journal_photo_user_id_entry_id_personal_entry_user_id_id_fkey" FOREIGN KEY ("user_id","entry_id") REFERENCES "personal_entry"("user_id","id") ON DELETE CASCADE;