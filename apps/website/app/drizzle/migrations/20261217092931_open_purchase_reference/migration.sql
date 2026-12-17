ALTER TABLE "customer_purchase" ADD CONSTRAINT "customer_purchase_open_reference" CHECK ("cancelled_on" is not null or "is_grant"
				or "provider_subscription_id" is not null or "provider_order_id" is not null);
