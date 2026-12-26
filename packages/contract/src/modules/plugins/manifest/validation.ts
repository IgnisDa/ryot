import { Schema } from "effect";

import { relationshipEnds } from "../../relationships/orientation";
import { POLICY_SAFE_SANDBOX_CAPABILITIES } from "../../scripts/wire";
import { hasReachableExternalEffects, hasValidExecutableDependencies } from "../execution";
import { httpOriginAllows, httpRequestOrigin } from "../http-origins";
import { pluginConfigEnvironmentKey } from "../plugin-config";
import { acceptsNumericAction, hasValidClientManifestReferences } from "./client-validation";
import {
	hasValidFoldSubjects,
	hasValidLocalDeclarations,
	uniqueSlugs,
} from "./definition-validation";
import type { AuthoredPluginManifestFields, PluginManifestFields } from "./fields";
import { hasDynamicChoices } from "./property-schemas";

const hasValidHookTargets = (manifest: typeof PluginManifestFields.Type) => {
	if (new Set(manifest.hooks.map(({ slug }) => slug)).size !== manifest.hooks.length) {
		return false;
	}
	for (const hook of manifest.hooks) {
		for (const target of hook.targets) {
			if (target.owner.kind !== "self") {
				continue;
			}
			switch (target.resource) {
				case "event":
					if (
						!manifest.entitySchemas.some(
							(entity) =>
								entity.slug === target.entitySchemaSlug &&
								entity.eventSchemas.some(({ slug }) => slug === target.eventSchemaSlug),
						)
					) {
						return false;
					}
					break;
				case "entity":
				case "provider-entity-import":
					if (!manifest.entitySchemas.some(({ slug }) => slug === target.entitySchemaSlug)) {
						return false;
					}
					break;
				case "relationship":
					if (
						!manifest.relationshipSchemas.some(({ slug }) => slug === target.relationshipSchemaSlug)
					) {
						return false;
					}
					break;
				case "signal":
					if (!manifest.signalSchemas.some(({ slug }) => slug === target.signalSchemaSlug)) {
						return false;
					}
			}
		}
	}
	return manifest.signalSchemas.every((signal) =>
		manifest.hooks.some(
			(hook) =>
				hook.slug === signal.notificationHookSlug &&
				hook.stage === "after" &&
				hook.targets.some(
					(target) => target.resource === "signal" && target.signalSchemaSlug === signal.slug,
				),
		),
	);
};

const hasValidOAuthProviders = (
	manifest: Pick<typeof AuthoredPluginManifestFields.Type, "configSchema" | "oauthProviders">,
) => {
	const oauthProviders = manifest.oauthProviders ?? [];
	const oauthProviderSlugs = new Set(oauthProviders.map(({ slug }) => slug));
	if (oauthProviderSlugs.size !== oauthProviders.length) {
		return false;
	}
	for (const provider of oauthProviders) {
		const clientId = manifest.configSchema.fields[provider.clientIdConfigKey];
		const clientSecret = manifest.configSchema.fields[provider.clientSecretConfigKey];
		if (
			provider.clientIdConfigKey === provider.clientSecretConfigKey ||
			clientId?.type !== "string" ||
			clientSecret?.type !== "string" ||
			clientSecret.secret !== true
		) {
			return false;
		}
	}
	return true;
};

const hasValidIntegrationProviderConnections = (
	manifest: Pick<typeof PluginManifestFields.Type, "oauthProviders" | "integrationProviders">,
) => {
	const oauthProviderSlugs = new Set((manifest.oauthProviders ?? []).map(({ slug }) => slug));
	return manifest.integrationProviders.every((integrationProvider) =>
		Object.values(integrationProvider.settingsSchema.fields).every(
			(field) =>
				field.type !== "string" ||
				field.format?.kind !== "oauth-connection" ||
				oauthProviderSlugs.has(field.format.provider),
		),
	);
};

export const hasValidAuthoredPluginManifestReferences = (
	manifest: Omit<typeof AuthoredPluginManifestFields.Type, "queries">,
) => {
	const configEnvironmentKeys = Object.keys(manifest.configSchema.fields).map((key) =>
		pluginConfigEnvironmentKey(manifest.metadata.packageId, key),
	);
	return (
		hasValidLocalDeclarations(manifest) &&
		hasValidClientManifestReferences(manifest) &&
		hasValidOAuthProviders(manifest) &&
		new Set(configEnvironmentKeys).size === configEnvironmentKeys.length &&
		uniqueSlugs(manifest.userBootstrap)
	);
};

/** Every rate-limited origin and OAuth token endpoint is one of the origins the plugin declares. */
export const declaresHttpOrigins = Schema.makeFilter(
	(
		manifest: Pick<
			typeof AuthoredPluginManifestFields.Type,
			"httpOrigins" | "httpRateLimits" | "oauthProviders"
		>,
	) => {
		const declared = manifest.httpOrigins ?? [];
		const isDeclared = (origin: string) =>
			declared.some((entry) => httpOriginAllows(entry, origin));
		for (const { key, origins } of manifest.httpRateLimits) {
			const undeclared = origins.find((origin) => !isDeclared(origin));
			if (undeclared !== undefined) {
				return `HTTP rate limit ${key} names ${undeclared}, which httpOrigins does not list`;
			}
		}
		for (const { slug, tokenUrl } of manifest.oauthProviders ?? []) {
			const origin = httpRequestOrigin(tokenUrl);
			if (origin === null || !isDeclared(origin)) {
				return `OAuth provider ${slug} has a token URL whose origin httpOrigins does not list`;
			}
		}
		return true;
	},
);

export const hasValidPluginManifestReferences = (manifest: typeof PluginManifestFields.Type) => {
	const operationSlugs = new Set(manifest.operations.map(({ slug }) => slug));
	if (
		manifest.entitySchemas.some(({ library }) =>
			library?.bulkActions?.some(({ operationSlug }) => !operationSlugs.has(operationSlug)),
		)
	) {
		return false;
	}
	for (const tracker of Object.values(manifest.client?.trackers ?? {})) {
		if (
			tracker.action &&
			!manifest.operations.some((op) => op.slug === tracker.action && op.numericAction)
		) {
			return false;
		}
	}
	if (
		!hasValidAuthoredPluginManifestReferences(manifest) ||
		!hasValidHookTargets(manifest) ||
		!hasValidFoldSubjects(manifest) ||
		!hasValidIntegrationProviderConnections(manifest) ||
		manifest.operations.some((operation) => {
			if (!operation.numericAction) {
				return false;
			}
			const { rows, query } = operation.numericAction;
			const source = manifest.queries?.[query];
			if (source?.kind !== "document") {
				return true;
			}
			const output = source.document.queries[rows]?.output;
			return (
				output?.type !== "rows" ||
				!["id", "name", "unit"].every((key) =>
					output.fields.some((field) => "key" in field && field.key === key),
				) ||
				!acceptsNumericAction(operation.input)
			);
		})
	) {
		return false;
	}
	const entitySchemaSlugs = new Set(manifest.entitySchemas.map(({ slug }) => slug));
	const scriptSlugs = new Set(manifest.scripts.map(({ slug }) => slug));
	const workflowSlugs = new Set(manifest.workflows.map(({ slug }) => slug));
	const providerSlugs = new Set(manifest.providers.map(({ slug }) => slug));
	const configKeys = new Set(Object.keys(manifest.configSchema.fields));
	const requiredConfigKeys = [
		...manifest.scripts.flatMap(({ requiredPluginConfigKeys }) => requiredPluginConfigKeys),
		...manifest.scripts.flatMap(({ optionalPluginConfigKeys }) => optionalPluginConfigKeys),
	];
	if (
		!requiredConfigKeys.every((key) => configKeys.has(key)) ||
		![
			manifest.operations,
			manifest.scripts,
			manifest.providers,
			manifest.workflows,
			manifest.importSources,
			manifest.integrationProviders,
		].every(uniqueSlugs) ||
		!manifest.providers.every(({ rootEntitySchemaSlug }) =>
			entitySchemaSlugs.has(rootEntitySchemaSlug),
		)
	) {
		return false;
	}
	if (manifest.importSources.some(({ workflowSlug }) => !workflowSlugs.has(workflowSlug))) {
		return false;
	}
	if (
		manifest.workflows.some(
			(workflow) =>
				manifest.scripts.find(({ slug }) => slug === workflow.scriptSlug)?.kind !== "workflow",
		)
	) {
		return false;
	}
	if (
		Object.values(manifest.queries ?? {}).some(
			(query) =>
				query.kind === "script" &&
				manifest.scripts.find(({ slug }) => slug === query.scriptSlug)?.kind !== "query",
		)
	) {
		return false;
	}
	if (
		manifest.folds.some(
			(fold) => manifest.scripts.find(({ slug }) => slug === fold.scriptSlug)?.kind !== "fold",
		)
	) {
		return false;
	}
	if (
		manifest.userBootstrap.some(
			(entry) =>
				"scriptSlug" in entry &&
				manifest.scripts.find(({ slug }) => slug === entry.scriptSlug)?.kind !== "operation",
		)
	) {
		return false;
	}
	if (
		manifest.hooks.some((hook) => {
			const script = manifest.scripts.find(({ slug }) => slug === hook.scriptSlug);
			if (script?.kind !== "automation") {
				return true;
			}
			const externalEffects = hasReachableExternalEffects(manifest, script.slug);
			if (hook.stage === "before") {
				return (
					script.automationType !== "policy" ||
					hook.targets.some((target) => {
						if (
							target.resource !== "entity" &&
							target.resource !== "event" &&
							target.resource !== "relationship"
						) {
							return true;
						}
						return script.inputProjection[target.resource] === undefined;
					}) ||
					script.capabilities.some(
						(capability) => !POLICY_SAFE_SANDBOX_CAPABILITIES.some((safe) => safe === capability),
					)
				);
			}
			return (
				script.automationType !== "automation" ||
				hook.targets.some((target) => {
					const projectionKey =
						target.resource === "provider-entity-import" ? "providerEntityImport" : target.resource;
					return script.inputProjection[projectionKey] === undefined;
				}) ||
				((hook.retry?.maxAttempts ?? 1) > 1 &&
					externalEffects !== false &&
					hook.retry?.externalIdempotency !== "run-id")
			);
		})
	) {
		return false;
	}

	const providerScripts = manifest.scripts.filter((script) => script.kind === "provider");
	if (
		providerScripts.length !== manifest.providers.length ||
		!providerScripts.every(({ slug }) => providerSlugs.has(slug)) ||
		manifest.scripts.some(
			(script) =>
				script.kind === "operation" &&
				script.providerSlug !== undefined &&
				!providerSlugs.has(script.providerSlug),
		)
	) {
		return false;
	}
	const declaresProperties = (schemaSlug: string, keys: ReadonlyArray<string>) => {
		const entitySchema = manifest.entitySchemas.find(({ slug }) => slug === schemaSlug);
		return (
			entitySchema !== undefined &&
			keys.every((key) => Object.hasOwn(entitySchema.propertiesSchema.fields, key))
		);
	};
	for (const script of providerScripts) {
		if (
			![script.translationInputs, script.assetInputs].every(
				(entityInputs) =>
					entityInputs === undefined ||
					Object.entries(entityInputs).every(([schemaSlug, keys]) =>
						declaresProperties(schemaSlug, keys),
					),
			) ||
			(script.searchOptionsSchema !== undefined &&
				Object.values(script.searchOptionsSchema.fields).some(hasDynamicChoices) &&
				!script.providerOperations.includes("search-options"))
		) {
			return false;
		}
		const provider = manifest.providers.find(({ slug }) => slug === script.slug);
		for (const [schemaSlug, input] of Object.entries(script.relatedInputs ?? {})) {
			if (
				schemaSlug === provider?.rootEntitySchemaSlug ||
				!declaresProperties(schemaSlug, input.properties) ||
				!input.groups.every((group) =>
					manifest.relationshipSchemas.some(
						(relationship) =>
							relationship.slug === group.relationshipSchemaSlug &&
							relationship[`${relationshipEnds(group.direction).anchor}EntitySchemaSlug`] ===
								schemaSlug,
					),
				)
			) {
				return false;
			}
		}
	}

	const referencedScriptSlugs = [
		...manifest.userBootstrap.flatMap((entry) => ("scriptSlug" in entry ? [entry.scriptSlug] : [])),
		...manifest.crons.map(({ scriptSlug }) => scriptSlug),
		...manifest.operations.map(({ scriptSlug }) => scriptSlug),
		...manifest.workflows.map(({ scriptSlug }) => scriptSlug),
		...manifest.hooks.map(({ scriptSlug }) => scriptSlug),
		...manifest.integrationProviders.flatMap((provider) =>
			provider.lot === "push" ? [] : [provider.scriptSlug],
		),
	];

	return (
		referencedScriptSlugs.every((scriptSlug) => scriptSlugs.has(scriptSlug)) &&
		hasValidExecutableDependencies(manifest)
	);
};

export const declaresPageRecognition = Schema.makeFilter(
	(manifest: typeof PluginManifestFields.Type) => {
		const invalid = manifest.integrationProviders.find(
			(provider) =>
				provider.lot === "browser" &&
				provider.recognize !== undefined &&
				!manifest.scripts.some(
					({ slug, kind }) => slug === provider.recognize && kind === "page-recognition",
				),
		);
		return (
			invalid === undefined ||
			`Integration provider ${invalid.slug} must recognize pages with a page recognition of this plugin`
		);
	},
);
