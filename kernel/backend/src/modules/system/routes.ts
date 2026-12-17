import { RyotHttpApi } from "@ryot-io/contract/contract";
import {
	type SystemConfigResponse,
	SystemHealthFailure,
} from "@ryot-io/contract/modules/system/contract";
import { minimumClientVersion } from "@ryot-io/contract/modules/system/version";
import type { Entitlements } from "@ryot-io/contract/schema/entitlement";
import { sql } from "drizzle-orm";
import { Effect, Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { ServerRelease } from "#platform/build-info";
import { AppConfig, type AppConfigValue } from "#platform/config/service";
import { DatabaseSession } from "#platform/db/session";
import { EntitlementService } from "#platform/entitlements";

const nonEmpty = (value: Option.Option<string>) =>
	Option.filter(value, (candidate) => candidate.length > 0);

const umamiAnalytics = (config: AppConfigValue) => {
	if (config.disableTelemetry) {
		return undefined;
	}
	const hostUrl = nonEmpty(config.frontend.umami.hostUrl);
	const websiteId = nonEmpty(config.frontend.umami.websiteId);
	if (Option.isNone(hostUrl) || Option.isNone(websiteId)) {
		return undefined;
	}
	return { hostUrl: hostUrl.value, websiteId: websiteId.value };
};

export const publicSystemConfig = (
	release: string,
	config: AppConfigValue,
	entitlements: Entitlements,
	permanentUploadProvider: "s3" | "local",
) =>
	({
		entitlements,
		version: release,
		frontendOrigin: config.frontendUrl,
		deployment: config.server.deployment,
		analytics: { umami: umamiAnalytics(config) },
		minimumClientVersion: minimumClientVersion(release),
		notifications: { smtpEnabled: Option.isSome(config.server.smtp) },
		fileStorage: {
			temporaryUploadProvider: "local",
			preferredPermanentUploadProvider: permanentUploadProvider,
		},
		auth: {
			oidcEnabled: Option.isSome(config.server.oidc),
			localAuthDisabled: config.users.disableLocalAuth,
			signupAllowed: config.users.allowRegistration && !config.users.disableLocalAuth,
			oidcButtonLabel: Option.getOrUndefined(nonEmpty(config.frontend.oidcButtonLabel)),
		},
	}) satisfies SystemConfigResponse;

export const SystemRoutesLive = HttpApiBuilder.group(RyotHttpApi, "system", (handlers) =>
	handlers
		.handle("health", () =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;

				yield* database
					.run((db) => db.execute(sql`select 1`))
					.pipe(
						Effect.tapError((cause) =>
							Effect.logError("system health database check failed", cause),
						),
						Effect.mapError(
							() => new SystemHealthFailure({ reason: { code: "database-unavailable" } }),
						),
					);

				return { status: "healthy" as const };
			}),
		)
		.handle("config", () =>
			Effect.gen(function* () {
				const config = yield* AppConfig;
				const objectStorage = yield* ObjectStorageService;
				const entitlements = yield* (yield* EntitlementService).current;
				return publicSystemConfig(
					yield* ServerRelease,
					config,
					entitlements,
					yield* objectStorage.permanentStorageProvider,
				);
			}),
		),
);
