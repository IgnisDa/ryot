CREATE TABLE "passkey" (
	"name" text,
	"aaguid" text,
	"transports" text,
	"id" text PRIMARY KEY,
	"counter" integer NOT NULL,
	"public_key" text NOT NULL,
	"backed_up" boolean NOT NULL,
	"device_type" text NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now(),
	"credential_id" text NOT NULL UNIQUE,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "passkey_userId_idx" ON "passkey" ("user_id");--> statement-breakpoint
ALTER TABLE "passkey" ADD CONSTRAINT "passkey_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;