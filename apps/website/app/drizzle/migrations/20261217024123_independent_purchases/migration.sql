CREATE TABLE "billing_event" (
	"pending" jsonb,
	"encrypted_key" text,
	"product_type" "product_type" NOT NULL,
	"id" text NOT NULL,
	"provider" "payment_provider" NOT NULL,
	"notified_on" timestamp with time zone,
	"completed_on" timestamp with time zone,
	"customer_id" uuid NOT NULL,
	"created_on" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_event_provider_id_pk" PRIMARY KEY("provider","id")
);
--> statement-breakpoint
CREATE TABLE "checkout_session" (
	"id" text NOT NULL,
	"provider" "payment_provider" NOT NULL,
	"product_type" "product_type" NOT NULL,
	"customer_id" uuid NOT NULL,
	CONSTRAINT "checkout_session_customer_id_product_type_pk" PRIMARY KEY("customer_id","product_type")
);
--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD COLUMN "is_grant" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD COLUMN "provider_order_id" text;--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD COLUMN "provider_subscription_id" text;--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD COLUMN "provider_updated_on" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD COLUMN "is_suspended" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD COLUMN "is_trial" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD COLUMN "ends_on" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customer" ADD COLUMN "pro_key_hash" text;--> statement-breakpoint
ALTER TABLE "customer" ADD COLUMN "pro_key_verified_on" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "billing_event" ADD CONSTRAINT "billing_event_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_session" ADD CONSTRAINT "checkout_session_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_event_pending_customer_idx" ON "billing_event" USING btree ("customer_id","product_type") WHERE "billing_event"."completed_on" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_purchase_active_product" ON "customer_purchase" USING btree ("customer_id","product_type") WHERE "customer_purchase"."cancelled_on" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_purchase_subscription" ON "customer_purchase" USING btree ("payment_provider","provider_subscription_id");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_purchase_order" ON "customer_purchase" USING btree ("payment_provider","provider_order_id");--> statement-breakpoint
ALTER TABLE "customer" ADD CONSTRAINT "customer_pro_key_hash_unique" UNIQUE("pro_key_hash");--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD CONSTRAINT "customer_purchase_cloud_grant" CHECK (not "customer_purchase"."is_grant" or (
				"customer_purchase"."product_type" = 'cloud' and "customer_purchase"."plan_type" = 'lifetime'
				and "customer_purchase"."renew_on" is null and "customer_purchase"."payment_provider" is null
				and "customer_purchase"."provider_price_id" is null and "customer_purchase"."provider_product_id" is null
			));--> statement-breakpoint
ALTER TABLE "customer_purchase" ADD CONSTRAINT "customer_purchase_reference" CHECK ((
            "customer_purchase"."provider_subscription_id" is null or (
                "customer_purchase"."payment_provider" is not null and "customer_purchase"."plan_type" in ('monthly','yearly')
                and length("customer_purchase"."provider_subscription_id") > 0
            )) and (
            "customer_purchase"."provider_order_id" is null or (
                "customer_purchase"."payment_provider" is not null and "customer_purchase"."plan_type" = 'lifetime'
                and length("customer_purchase"."provider_order_id") > 0
            )));