CREATE TYPE "ticket_product" AS ENUM('cloud', 'self_hosted', 'general');--> statement-breakpoint
CREATE TABLE "deletion_notice" (
	"recipient" text NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"created_on" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "response_report" (
	"excerpt" text,
	"outcome" text,
	"explanation" text,
	"reason" text NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"created" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "response_report_total" (
	"reason" text,
	"outcome" text,
	"total" bigint NOT NULL,
	CONSTRAINT "response_report_total_pkey" PRIMARY KEY("reason","outcome")
);
--> statement-breakpoint
ALTER TABLE "billing_event" ADD COLUMN "provisioning_request_id" uuid;--> statement-breakpoint
ALTER TABLE "customer" ADD COLUMN "deleting_user_id" text;--> statement-breakpoint
ALTER TABLE "customer" ADD COLUMN "deletion_operation" text;--> statement-breakpoint
ALTER TABLE "customer" ADD COLUMN "deletion_cancelled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD COLUMN "retired" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket" ADD COLUMN "product_type" "ticket_product" DEFAULT 'general'::"ticket_product" NOT NULL;--> statement-breakpoint
DROP INDEX "billing_event_pending_customer_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "billing_event_pending_customer_idx" ON "billing_event" ("customer_id","product_type") WHERE ("completed_on" is null);--> statement-breakpoint
DROP INDEX "customer_purchase_active_product";--> statement-breakpoint
CREATE UNIQUE INDEX "customer_purchase_active_product" ON "customer_purchase" ("customer_id","product_type") WHERE ("cancelled_on" is null);--> statement-breakpoint
ALTER TABLE "customer" ADD CONSTRAINT "customer_ryot_user_id_key" UNIQUE("ryot_user_id");--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD CONSTRAINT "customer_purchase_open_reference" CHECK ("cancelled_on" is not null or "is_grant"
				or "provider_subscription_id" is not null or "provider_order_id" is not null);--> statement-breakpoint
ALTER TABLE "customer_purchase" DROP CONSTRAINT "customer_purchase_reference", ADD CONSTRAINT "customer_purchase_reference" CHECK ((
            "provider_subscription_id" is null or (
                "payment_provider" is not null and "plan_type" in ('monthly','yearly')
                and length("provider_subscription_id") > 0
            )) and (
            "provider_order_id" is null or (
                "payment_provider" is not null and "plan_type" = 'lifetime'
                and length("provider_order_id") > 0
            )));--> statement-breakpoint
ALTER TABLE "customer_purchase" DROP CONSTRAINT "customer_purchase_lifetime_grant", ADD CONSTRAINT "customer_purchase_lifetime_grant" CHECK (not "is_grant" or (
				"plan_type" = 'lifetime'
				and "renew_on" is null and "payment_provider" is null
				and "provider_price_id" is null and "provider_product_id" is null
			));