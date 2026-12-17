ALTER TABLE "customer_purchase" ADD COLUMN "is_grant" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD CONSTRAINT "customer_purchase_cloud_grant" CHECK (not "is_grant" or (
				"product_type" = 'cloud' and "plan_type" = 'lifetime'
				and "renew_on" is null and "payment_provider" is null
				and "provider_price_id" is null and "provider_product_id" is null
			));