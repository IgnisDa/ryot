ALTER TABLE "customer" ADD COLUMN "deleting_user_id" text;--> statement-breakpoint
ALTER TABLE "customer" ADD COLUMN "deletion_operation" text;--> statement-breakpoint
ALTER TABLE "customer" ADD COLUMN "deletion_cancelled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD COLUMN "retired" boolean DEFAULT false NOT NULL;