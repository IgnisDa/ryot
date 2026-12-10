import type { JsonValue } from "@ryot-io/contract/schema/json";
import type { AppSchema } from "@ryot-io/contract/schema/property-schema";
import { decodeAppSchemaPropertyValues } from "@ryot-io/contract/schema/property-values";
import { jsonValueEquals } from "@ryot-io/ts-utils/json";
import { Result } from "effect";

/**
 * The stored user settings `next` still declares: unchanged since `base`, or with a value that still
 * decodes. Only changed settings are decoded, so one whose value can't be checked here survives.
 */
export const retainedUserSettings = (
	settings: Readonly<Record<string, JsonValue>>,
	base: undefined | AppSchema<unknown>,
	next: undefined | AppSchema<unknown>,
) =>
	Object.fromEntries(
		Object.entries(settings).filter(([key, value]) => {
			const property = next?.fields[key];
			if (property === undefined) {
				return false;
			}
			const previous = base?.fields[key];
			return (
				(previous !== undefined && jsonValueEquals(previous, property)) ||
				Result.isSuccess(
					decodeAppSchemaPropertyValues({ fields: { [key]: property } }, { [key]: value }),
				)
			);
		}),
	);
