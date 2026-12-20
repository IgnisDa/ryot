CREATE TABLE "system_definition_validation" (
	"singleton" boolean PRIMARY KEY DEFAULT true,
	"fingerprint" text NOT NULL,
	CONSTRAINT "system_definition_validation_singleton_check" CHECK ("singleton" = true)
);
