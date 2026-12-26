import type { PluginScript } from "@ryot-io/contract/modules/plugins/manifest/scripts";

export type PluginScriptMetadata = PluginScript extends infer Script
	? Script extends { readonly entry: string }
		? Omit<Script, "entry">
		: never
	: never;

export const declaredScriptMetadata = (script: PluginScript): PluginScriptMetadata => {
	const execution = {
		runtimeImports: script.runtimeImports,
		oauthConnectionFields: script.oauthConnectionFields,
		executableDependencies: script.executableDependencies,
		optionalPluginConfigKeys: script.optionalPluginConfigKeys,
	};
	if (script.kind === "operation") {
		return {
			...execution,
			slug: script.slug,
			name: script.name,
			kind: script.kind,
			capabilities: script.capabilities,
			requiredPluginConfigKeys: script.requiredPluginConfigKeys,
			...(script.providerSlug ? { providerSlug: script.providerSlug } : {}),
		};
	}
	if (script.kind === "automation") {
		if (script.automationType === "policy") {
			return {
				...execution,
				slug: script.slug,
				name: script.name,
				kind: script.kind,
				capabilities: script.capabilities,
				automationType: script.automationType,
				inputProjection: script.inputProjection,
				requiredPluginConfigKeys: script.requiredPluginConfigKeys,
			};
		}
		return {
			...execution,
			slug: script.slug,
			name: script.name,
			kind: script.kind,
			capabilities: script.capabilities,
			automationType: script.automationType,
			inputProjection: script.inputProjection,
			requiredPluginConfigKeys: script.requiredPluginConfigKeys,
		};
	}
	if (script.kind === "query") {
		return {
			...execution,
			slug: script.slug,
			name: script.name,
			kind: script.kind,
			capabilities: script.capabilities,
			requiredPluginConfigKeys: script.requiredPluginConfigKeys,
		};
	}
	if (script.kind === "page-recognition") {
		return {
			...execution,
			slug: script.slug,
			name: script.name,
			kind: script.kind,
			capabilities: script.capabilities,
			requiredPluginConfigKeys: script.requiredPluginConfigKeys,
		};
	}
	if (script.kind === "fold") {
		return {
			...execution,
			slug: script.slug,
			name: script.name,
			kind: script.kind,
			capabilities: script.capabilities,
			requiredPluginConfigKeys: script.requiredPluginConfigKeys,
		};
	}
	if (script.kind === "workflow") {
		return {
			...execution,
			kind: "workflow",
			slug: script.slug,
			name: script.name,
			capabilities: script.capabilities,
			requiredPluginConfigKeys: script.requiredPluginConfigKeys,
		};
	}
	return {
		...execution,
		kind: "provider",
		slug: script.slug,
		name: script.name,
		capabilities: script.capabilities,
		providerOperations: script.providerOperations,
		requiredPluginConfigKeys: script.requiredPluginConfigKeys,
		...(script.httpOrigins ? { httpOrigins: script.httpOrigins } : {}),
		...(script.assetInputs ? { assetInputs: script.assetInputs } : {}),
		...(script.relatedInputs ? { relatedInputs: script.relatedInputs } : {}),
		...(script.translationInputs ? { translationInputs: script.translationInputs } : {}),
		...(script.searchOptionsSchema ? { searchOptionsSchema: script.searchOptionsSchema } : {}),
	};
};
