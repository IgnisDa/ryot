import {
	CACHE_SANDBOX_LIMITS,
	httpFailureResponse,
	type ScriptHost,
} from "@ryot-io/plugin-backend-sdk/core";
import type { ProviderSearchInput } from "@ryot-io/plugin-backend-sdk/provider";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import type { JsonValue } from "@ryot-io/plugin-kit/schema";

const userSettingsSchema = Schema.Struct({ allowNsfw: Schema.Boolean });

/** Caches `value`; a failed write is logged and still answers `value`. */
export const cacheBestEffort = <Value extends JsonValue>(
	host: Pick<ScriptHost, "log" | "setCachedValue">,
	key: string,
	value: Value,
	ttlSeconds: number,
) =>
	host.setCachedValue(key, value, ttlSeconds).pipe(
		Effect.catch((error) =>
			host
				.log([
					{
						level: "warning",
						message: "Cache write failed",
						attributes: { key, reason: error.message },
					},
				])
				.pipe(Effect.ignore),
		),
		Effect.as(value),
	);

export const tokenCacheTtlSeconds = (expiresIn: null | number) =>
	Math.min(
		CACHE_SANDBOX_LIMITS.ttlSeconds,
		Math.max(60, (expiresIn !== null && expiresIn > 0 ? expiresIn : 3600) - 300),
	);

/** Whether a search may include sexually explicit titles, which an app-store searcher never sees. */
export const searchesAdultTitles = (
	host: Pick<ScriptHost, "getUserSettings">,
	input: Pick<ProviderSearchInput, "restricted">,
) =>
	input.restricted
		? Effect.succeed(false)
		: host.getUserSettings().pipe(
				Effect.flatMap(Schema.decodeUnknownEffect(userSettingsSchema)),
				Effect.map(({ allowNsfw }) => allowNsfw),
			);

export const isNotFound = (error: unknown) => httpFailureResponse(error)?.status === 404;
