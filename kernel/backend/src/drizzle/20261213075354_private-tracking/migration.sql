CREATE TABLE "personal_entry" (
	"user_id" text,
	"id" text,
	"item_type_id" text NOT NULL,
	"item_id" text NOT NULL,
	"tracker_id" text NOT NULL,
	"revision" integer NOT NULL,
	"occurred_at" timestamp(3) with time zone NOT NULL,
	"created_at" timestamp(3) with time zone NOT NULL,
	"answers" jsonb NOT NULL,
	CONSTRAINT "personal_entry_pkey" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "personal_item" (
	"user_id" text,
	"id" text,
	"item_type_id" text NOT NULL,
	"name" text NOT NULL,
	"revision" integer NOT NULL,
	CONSTRAINT "personal_item_pkey" PRIMARY KEY("user_id","id"),
	CONSTRAINT "personal_item_user_id_id_item_type_id_unique" UNIQUE("user_id","id","item_type_id")
);
--> statement-breakpoint
CREATE TABLE "personal_tracker" (
	"user_id" text,
	"id" text,
	"item_type_id" text NOT NULL,
	"definition" jsonb NOT NULL,
	CONSTRAINT "personal_tracker_pkey" PRIMARY KEY("user_id","id"),
	CONSTRAINT "personal_tracker_user_id_id_item_type_id_unique" UNIQUE("user_id","id","item_type_id")
);
--> statement-breakpoint
CREATE TABLE "personal_type" (
	"user_id" text,
	"id" text,
	CONSTRAINT "personal_type_pkey" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
CREATE INDEX "personal_history_idx" ON "personal_entry" ("user_id","tracker_id","occurred_at","created_at","id");--> statement-breakpoint
CREATE INDEX "personal_previous_idx" ON "personal_entry" ("user_id","tracker_id","item_id","occurred_at","created_at","id");--> statement-breakpoint
CREATE INDEX "personal_item_user_id_item_type_id_name_id_index" ON "personal_item" ("user_id","item_type_id","name","id");--> statement-breakpoint
ALTER TABLE "personal_entry" ADD CONSTRAINT "personal_entry_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "personal_entry" ADD CONSTRAINT "personal_entry_Amo62yG4Pevo_fkey" FOREIGN KEY ("user_id","tracker_id","item_type_id") REFERENCES "personal_tracker"("user_id","id","item_type_id");--> statement-breakpoint
ALTER TABLE "personal_entry" ADD CONSTRAINT "personal_entry_JLeNqcaEngmE_fkey" FOREIGN KEY ("user_id","item_id","item_type_id") REFERENCES "personal_item"("user_id","id","item_type_id");--> statement-breakpoint
ALTER TABLE "personal_item" ADD CONSTRAINT "personal_item_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "personal_item" ADD CONSTRAINT "personal_item_0FR8mn3UaQhh_fkey" FOREIGN KEY ("user_id","item_type_id") REFERENCES "personal_type"("user_id","id");--> statement-breakpoint
ALTER TABLE "personal_tracker" ADD CONSTRAINT "personal_tracker_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "personal_tracker" ADD CONSTRAINT "personal_tracker_YRrEt3oVT3zi_fkey" FOREIGN KEY ("user_id","item_type_id") REFERENCES "personal_type"("user_id","id");--> statement-breakpoint
ALTER TABLE "personal_type" ADD CONSTRAINT "personal_type_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;