CREATE TABLE "response_report" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"reason" text NOT NULL,
	"explanation" text,
	"excerpt" text,
	"created" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" text
);
--> statement-breakpoint
CREATE TABLE "response_report_total" (
	"reason" text,
	"outcome" text,
	"total" bigint NOT NULL,
	CONSTRAINT "response_report_total_pkey" PRIMARY KEY("reason","outcome")
);
