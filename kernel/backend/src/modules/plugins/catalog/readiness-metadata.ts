import type { IngestionReadinessMetadata } from "@ryot-io/contract/modules/plugins/ingestion-readiness";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { parsePropertyValuesSafe } from "@ryot-io/contract/schema/property-values";
import { stampNamespace } from "@ryot-io/i18n/message";

export const availablePluginConfigKeys = (
	configSchema: PropertySchema<unknown>,
	oauthProviders: IngestionReadinessMetadata["oauthProviders"],
	properties: Readonly<Record<string, unknown>>,
) => {
	const oauthClientKeys = new Set(
		oauthProviders.flatMap(({ clientIdConfigKey, clientSecretConfigKey }) => [
			clientIdConfigKey,
			clientSecretConfigKey,
		]),
	);
	return Object.entries(configSchema.fields)
		.flatMap(([key, property]) => {
			const configuredValue = Object.hasOwn(properties, key) ? properties[key] : undefined;
			const parsed = parsePropertyValuesSafe({
				kind: "Plugin configuration",
				propertiesSchema: { fields: { [key]: property } },
				properties: configuredValue === undefined ? {} : { [key]: configuredValue },
			});
			if (!parsed.success) {
				return [];
			}
			const value = Object.hasOwn(parsed.data, key) ? parsed.data[key] : undefined;
			return value !== undefined &&
				value !== null &&
				(!oauthClientKeys.has(key) || (typeof value === "string" && value.length > 0))
				? [key]
				: [];
		})
		.sort();
};

export const ingestionReadinessMetadata = (
	pluginId: string,
	manifest: Pick<PluginManifest, "scripts" | "workflows" | "configSchema"> & {
		readonly oauthProviders?: null | PluginManifest["oauthProviders"];
	},
	configuredKeys: ReadonlyArray<string>,
	hasConfigRevision: boolean,
): IngestionReadinessMetadata => ({
	workflows: manifest.workflows.map(({ slug, scriptSlug }) => ({ slug, scriptSlug })),
	oauthProviders: (manifest.oauthProviders ?? []).map(
		({ slug, clientIdConfigKey, clientSecretConfigKey }) => ({
			slug,
			clientIdConfigKey,
			clientSecretConfigKey,
		}),
	),
	configLabels: Object.fromEntries(
		Object.entries(manifest.configSchema.fields).map(([key, { label }]) => [
			key,
			"namespace" in label ? label : stampNamespace(pluginId, label),
		]),
	),
	availableConfigKeys: [
		...new Set([
			...configuredKeys,
			...(hasConfigRevision
				? []
				: availablePluginConfigKeys(manifest.configSchema, manifest.oauthProviders ?? [], {})),
		]),
	].sort(),
	scripts: manifest.scripts.map(
		({
			slug,
			capabilities,
			oauthConnectionFields,
			executableDependencies,
			requiredPluginConfigKeys,
			optionalPluginConfigKeys,
		}) => ({
			slug,
			capabilities,
			oauthConnectionFields,
			executableDependencies,
			requiredPluginConfigKeys,
			optionalPluginConfigKeys,
		}),
	),
});
