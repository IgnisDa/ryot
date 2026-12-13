import type { IntegrationProviderSettings } from "@ryot-io/contract/modules/integrations/schemas";
import type {
	AppPropertyDefinition,
	PropertySchema,
} from "@ryot-io/contract/schema/property-schema";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";

const redactPropertyValue = (definition: AppPropertyDefinition, value: unknown): unknown => {
	if (definition.type === "object" && isObjectRecord(value)) {
		return redactSecretValues(definition.properties, value);
	}
	if (definition.type === "array" && Array.isArray(value)) {
		if (definition.items.secret === true) {
			return [];
		}
		return value.map((item) => redactPropertyValue(definition.items, item));
	}
	return value;
};

const redactSecretValues = (
	fields: PropertySchema["fields"],
	value: Readonly<Record<string, unknown>>,
) => {
	const redacted = { ...value };
	for (const [key, definition] of Object.entries(fields)) {
		if (definition.secret === true) {
			Reflect.deleteProperty(redacted, key);
		} else if (Object.hasOwn(value, key)) {
			redacted[key] = redactPropertyValue(definition, value[key]);
		}
	}
	return redacted;
};

export const redactIntegrationForClient = (
	settingsSchema: null | PropertySchema,
	providerSpecifics: IntegrationProviderSettings,
): IntegrationProviderSettings => {
	if (!settingsSchema) {
		const kind = providerSpecifics["kind"];
		return typeof kind === "string" ? { kind } : {};
	}
	return redactSecretValues(settingsSchema.fields, providerSpecifics);
};
