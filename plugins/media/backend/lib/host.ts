import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import type { JsonValue } from "@ryot-app/plugin-backend-sdk/wire";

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

export const getUserAllowNsfw = (host: Pick<ScriptHost, "getUserSettings">) =>
	host.getUserSettings().pipe(
		Effect.flatMap(Schema.decodeUnknownEffect(userSettingsSchema)),
		Effect.map(({ allowNsfw }) => allowNsfw),
	);
