CREATE TYPE "ticket_product" AS ENUM('cloud', 'self_hosted', 'general');--> statement-breakpoint
CREATE TABLE "deletion_notice" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"recipient" text NOT NULL,
	"created_on" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ticket" ADD COLUMN "product_type" "ticket_product" DEFAULT 'general'::"ticket_product" NOT NULL;