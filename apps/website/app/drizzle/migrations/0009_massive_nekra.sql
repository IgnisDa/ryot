CREATE TYPE "public"."ticket_message_author" AS ENUM('customer', 'support');--> statement-breakpoint
CREATE TYPE "public"."ticket_status" AS ENUM('awaiting_support', 'awaiting_customer', 'closed');--> statement-breakpoint
CREATE TABLE "ticket_message" (
	"body" text NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"author" "ticket_message_author" NOT NULL,
	"ticket_id" uuid NOT NULL,
	"created_on" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ticket" (
	"subject" text NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" "ticket_status" DEFAULT 'awaiting_support' NOT NULL,
	"customer_id" uuid NOT NULL,
	"ticket_number" bigint DEFAULT nextval('ticket_number_seq') NOT NULL,
	"created_on" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_on" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_ticket_number_unique" UNIQUE("ticket_number")
);
--> statement-breakpoint
ALTER TABLE "ticket_message" ADD CONSTRAINT "ticket_message_ticket_id_ticket_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."ticket"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket" ADD CONSTRAINT "ticket_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ticket_message_ticket_id_idx" ON "ticket_message" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "ticket_customer_id_idx" ON "ticket" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "ticket_status_updated_on_idx" ON "ticket" USING btree ("status","updated_on");