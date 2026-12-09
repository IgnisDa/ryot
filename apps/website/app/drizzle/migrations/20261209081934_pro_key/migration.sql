ALTER TABLE "customer" ADD COLUMN "pro_key_hash" text;--> statement-breakpoint
ALTER TABLE "customer" ADD COLUMN "pro_key_verified_on" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customer" ADD CONSTRAINT "customer_pro_key_hash_key" UNIQUE("pro_key_hash");
