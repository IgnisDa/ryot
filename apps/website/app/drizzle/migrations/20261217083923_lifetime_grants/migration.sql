ALTER TABLE "customer_purchase" DROP CONSTRAINT "customer_purchase_cloud_grant";--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD CONSTRAINT "customer_purchase_lifetime_grant" CHECK (not "customer_purchase"."is_grant" or (
				"customer_purchase"."plan_type" = 'lifetime'
				and "customer_purchase"."renew_on" is null and "customer_purchase"."payment_provider" is null
				and "customer_purchase"."provider_price_id" is null and "customer_purchase"."provider_product_id" is null
			));