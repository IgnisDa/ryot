import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";

import { Entitlements } from "../../schema/entitlement";

const SystemHealthFailureReason = Schema.Union([
	Schema.Struct({ code: Schema.Literal("database-unavailable") }),
]);

export class SystemHealthFailure extends Schema.TaggedError<
	SystemHealthFailure,
	{ readonly brand: unique symbol }
>()("SystemHealthFailure", { reason: SystemHealthFailureReason }) {}

const HealthResponse = Schema.Struct({ status: Schema.Literal("healthy") });

const AuthConfig = Schema.Struct({
	oidcEnabled: Schema.Boolean,
	signupAllowed: Schema.Boolean,
	localAuthDisabled: Schema.Boolean,
	oidcButtonLabel: Schema.optional(Schema.String),
});

const NotificationConfig = Schema.Struct({ smtpEnabled: Schema.Boolean });

const UmamiConfig = Schema.Struct({ hostUrl: Schema.String, websiteId: Schema.String });

const AnalyticsConfig = Schema.Struct({ umami: Schema.optional(UmamiConfig) });

const FileStorageConfig = Schema.Struct({
	temporaryUploadProvider: Schema.Literal("local"),
	preferredPermanentUploadProvider: Schema.Literals(["local", "s3"]),
});

export const SystemConfigResponse = Schema.Struct({
	auth: AuthConfig,
	// Every release reports these two, across majors; clients read them before anything else.
	version: Schema.String,
	entitlements: Entitlements,
	analytics: AnalyticsConfig,
	frontendOrigin: Schema.String,
	fileStorage: FileStorageConfig,
	notifications: NotificationConfig,
	minimumClientVersion: Schema.String,
	deployment: Schema.Literals(["self-hosted", "cloud"]),
});
export type SystemConfigResponse = typeof SystemConfigResponse.Type;

export const SystemGroup = HttpApiGroup.make("system")
	.annotate(OpenApi.Description, "Provides system health and public configuration.")
	.add(
		HttpApiEndpoint.get("health", "/system/health", {
			success: HealthResponse.pipe(HttpApiSchema.status(200)),
			error: SystemHealthFailure.pipe(HttpApiSchema.status(503)),
		}).annotate(OpenApi.Description, "Checks whether the system is healthy."),
	)
	.add(
		HttpApiEndpoint.get("config", "/system/config", {
			success: SystemConfigResponse.pipe(HttpApiSchema.status(200)),
		}).annotate(OpenApi.Description, "Returns the public system configuration."),
	);
