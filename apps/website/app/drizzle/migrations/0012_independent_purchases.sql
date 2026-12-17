ALTER TABLE "billing_event" ADD COLUMN "product_type" "product_type";--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD COLUMN "provider_order_id" text;--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD COLUMN "ends_on" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD COLUMN "is_trial" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD COLUMN "provider_subscription_id" text;--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD COLUMN "provider_updated_on" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_purchase_active_product" ON "customer_purchase" ("customer_id","product_type") WHERE ("cancelled_on" is null);--> statement-breakpoint
CREATE UNIQUE INDEX "customer_purchase_subscription" ON "customer_purchase" ("payment_provider","provider_subscription_id");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_purchase_order" ON "customer_purchase" ("payment_provider","provider_order_id");--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD CONSTRAINT "customer_purchase_reference" CHECK ((
            "provider_subscription_id" is null or (
                "payment_provider" is not null and "plan_type" in ('monthly','yearly')
                and length("provider_subscription_id") > 0
            )) and (
            "provider_order_id" is null or (
                "payment_provider" is not null and "plan_type" = 'lifetime'
                and length("provider_order_id") > 0
            )));