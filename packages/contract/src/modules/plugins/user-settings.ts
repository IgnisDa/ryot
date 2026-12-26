import { Effect, Schema } from "effect";

import { JsonValue } from "../../schema/json";
import type { PropertySchema } from "../../schema/property-schema";
import { parsePropertyValues } from "../../schema/property-values";

export const PLUGIN_USER_SETTINGS_MAX_BYTES = 64 * 1024;

export const resolvePluginUserSettings = Effect.fn("resolvePluginUserSettings")(function* (
	settingsSchema: PropertySchema<unknown>,
	values: unknown,
) {
	const parsed = yield* parsePropertyValues({
		properties: values,
		kind: "Plugin user settings",
		propertiesSchema: { ...settingsSchema, unknownKeys: "strict" },
	});
	return yield* Schema.decodeUnknownEffect(Schema.Record(Schema.String, JsonValue))(parsed);
});

export const resolveStoredPluginUserSettings = Effect.fn("resolveStoredPluginUserSettings")(
	function* (settingsSchema: PropertySchema<unknown>, values: Readonly<Record<string, unknown>>) {
		return yield* resolvePluginUserSettings(
			settingsSchema,
			Object.fromEntries(
				Object.entries(values).filter(([key]) => Object.hasOwn(settingsSchema.fields, key)),
			),
		);
	},
);
