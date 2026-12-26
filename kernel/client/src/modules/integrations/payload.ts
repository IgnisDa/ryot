import { browserSiteFromText } from "@ryot-io/contract/modules/browser-sources/sites";
import type {
	CreateIntegrationBody,
	UpdateIntegrationBody,
} from "@ryot-io/contract/modules/integrations/schemas";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import {
	initialSchemaFormValues,
	type SchemaFormValues,
	toSchemaFormPayload,
} from "@ryot-io/plugin-ui-sdk/schema-form";

import type {
	IntegrationClientDetail,
	IntegrationProviderItem,
} from "#/modules/integrations/service";

const stringField = (payload: Record<string, JsonValue>, key: string) => {
	const value = payload[key];
	return typeof value === "string" ? value : undefined;
};

const numberField = (payload: Record<string, JsonValue>, key: string) => {
	const value = payload[key];
	return typeof value === "number" ? value : undefined;
};

const booleanField = (payload: Record<string, JsonValue>, key: string) => {
	const value = payload[key];
	return typeof value === "boolean" ? value : undefined;
};

/** Text that names no site is kept, so saving reports it instead of dropping it. */
const sitesField = (payload: Record<string, JsonValue>, key: string) => {
	const value = payload[key];
	return Array.isArray(value)
		? [
				...new Set(
					value
						.filter((item): item is string => typeof item === "string" && item.trim() !== "")
						.map((item) => browserSiteFromText(item.trim()) ?? item),
				),
			]
		: undefined;
};

/**
 * `commonSchema` decides which of these controls a provider renders, but the request body itself is
 * a fixed typed shape, so the known keys are read back out rather than spread blindly. Anything the
 * schema did not render is omitted, which on update means "leave what the server already has".
 */
const integrationCommonBody = (
	commonSchema: PropertySchema,
	values: SchemaFormValues,
	originalName: null | string = null,
) => {
	const payload = toSchemaFormPayload(commonSchema, values);
	const name = stringField(payload, "name")?.trim() ?? "";
	const isDisabled = booleanField(payload, "isDisabled");
	const excludedSites = sitesField(payload, "excludedSites");
	const minimumProgress = numberField(payload, "minimumProgress");
	const maximumProgress = numberField(payload, "maximumProgress");
	const disableOnContinuousErrors = booleanField(payload, "disableOnContinuousErrors");
	return {
		...(name === (originalName ?? "") ? {} : { name }),
		...(isDisabled === undefined ? {} : { isDisabled }),
		...(excludedSites === undefined ? {} : { excludedSites }),
		...(minimumProgress === undefined ? {} : { minimumProgress }),
		...(maximumProgress === undefined ? {} : { maximumProgress }),
		...(disableOnContinuousErrors === undefined
			? {}
			: { extraSettings: { disableOnContinuousErrors } }),
	};
};

export const createIntegrationBody = (input: {
	readonly values: SchemaFormValues;
	readonly provider: IntegrationProviderItem;
}): CreateIntegrationBody => ({
	provider: input.provider.reference,
	...integrationCommonBody(input.provider.commonSchema, input.values),
	providerSpecifics: toSchemaFormPayload(input.provider.settingsSchema, input.values),
});

export const updateIntegrationBody = (input: {
	readonly values: SchemaFormValues;
	readonly provider: IntegrationProviderItem;
	readonly integration: IntegrationClientDetail;
}): UpdateIntegrationBody => ({
	...integrationCommonBody(input.provider.commonSchema, input.values, input.integration.name),
	providerSpecifics: toSchemaFormPayload(
		input.provider.settingsSchema,
		input.values,
		"edit",
		initialSchemaFormValues(
			input.provider.settingsSchema,
			undefined,
			input.integration.providerSpecifics,
		),
	),
});

export const initialIntegrationFormValues = (
	provider: IntegrationProviderItem,
): SchemaFormValues => ({
	...initialSchemaFormValues(provider.commonSchema),
	...initialSchemaFormValues(provider.settingsSchema),
});

/**
 * Secret settings are stripped before they reach the client, so they seed blank and stay blank
 * unless the user replaces them.
 */
export const storedIntegrationFormValues = (input: {
	readonly provider: IntegrationProviderItem;
	readonly integration: IntegrationClientDetail;
}): SchemaFormValues => {
	return {
		...initialSchemaFormValues(input.provider.commonSchema),
		...initialSchemaFormValues(
			input.provider.settingsSchema,
			undefined,
			input.integration.providerSpecifics,
		),
		name: input.integration.name ?? "",
		isDisabled: input.integration.isDisabled,
		excludedSites: input.integration.excludedSites,
		minimumProgress: input.integration.minimumProgress,
		maximumProgress: input.integration.maximumProgress,
		disableOnContinuousErrors: input.integration.extraSettings.disableOnContinuousErrors,
	};
};
