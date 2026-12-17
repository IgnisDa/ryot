CREATE TABLE "content_report_total" (
	"subject_kind" text,
	"reason" text,
	"status" text,
	"total" bigint NOT NULL,
	CONSTRAINT "content_report_total_pkey" PRIMARY KEY("subject_kind","reason","status")
);
