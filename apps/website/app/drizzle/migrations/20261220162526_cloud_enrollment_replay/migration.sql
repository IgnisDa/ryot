ALTER TABLE "billing_event" ADD COLUMN "provisioning_request_id" uuid;--> statement-breakpoint
ALTER TABLE "customer" ADD CONSTRAINT "customer_ryot_user_id_key" UNIQUE("ryot_user_id");