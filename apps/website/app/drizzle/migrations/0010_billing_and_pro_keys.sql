CREATE TABLE "billing_event" (
	"notice" text,
	"id" text,
	"provider" "payment_provider",
	"notified_on" timestamp with time zone,
	"completed_on" timestamp with time zone,
	"customer_id" uuid NOT NULL,
	"created_on" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_event_pkey" PRIMARY KEY("provider","id")
);
--> statement-breakpoint
ALTER TABLE "customer" ADD COLUMN "pro_key_hash" text;--> statement-breakpoint
ALTER TABLE "customer" ADD COLUMN "pro_key_verified_on" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customer" ADD CONSTRAINT "customer_pro_key_hash_key" UNIQUE("pro_key_hash");--> statement-breakpoint
CREATE INDEX "billing_event_pending_customer_idx" ON "billing_event" ("customer_id") WHERE ("completed_on" is null);--> statement-breakpoint
ALTER TABLE "billing_event" ADD CONSTRAINT "billing_event_customer_id_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customer"("id");