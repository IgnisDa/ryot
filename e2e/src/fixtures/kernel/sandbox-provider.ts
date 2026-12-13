import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type {
	AuthoredPropertySchema,
	ManifestText,
} from "@ryot-io/contract/modules/plugins/manifest-text";
import {
	PluginProviderOperation,
	providerOperationScriptSlug,
} from "@ryot-io/contract/modules/plugins/provider-inputs";
import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import {
	EntitySchemaSlug,
	type PluginPackageId,
	pluginPackageSegments,
	type SandboxProviderId,
	type SandboxScriptId,
} from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { readPluginArchive } from "@ryot-io/plugin-archive";
import type {
	providerAssetsResultSchema,
	ProviderDetailsResult,
	ProviderRelatedResult,
	ProviderResolveResult,
	ProviderSearchOptionsResult,
	ProviderSearchResult,
	ProviderTranslateResult,
} from "@ryot-io/plugin-backend-sdk/provider";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect, Record } from "effect";

import { requirePresent } from "~/support/assertions";
import { getSharedHarnessTarget, type HarnessTarget } from "~/support/harness-target";
import { sourceLiteral } from "~/support/source-literal";

import { listAdminSandboxScripts } from "./admin-sandbox-scripts";
import { listAdminSystemPlugins } from "./admin-system-plugins";
import type { Client } from "./auth";
import { compilePluginPackage } from "./compiled-package";
import { manifestText } from "./manifest-text";
import {
	encodePluginSourceFiles,
	type InstalledTestPlugin,
	installTestPluginBundle,
	reinstallTestPluginScript,
	testPluginEntitySchema,
	testPluginManifest,
	type TestPluginScript,
	uninstallTestPlugin,
	updateTestSupportSystemPlugin,
} from "./test-plugin";

export type AttachedTestProvider = Pick<
	InstalledTestProvider,
	"pluginId" | "providerId" | "providerSlug" | "providerScriptId"
>;
export type InstalledTestProvider = Omit<InstalledTestPlugin, "slug" | "scriptId"> & {
	providerSlug: string;
	providerId: SandboxProviderId;
	providerScriptId: SandboxScriptId;
};
type ProviderOperation = PluginProviderOperation;

type HttpCalls = { readonly url: string; readonly count: number };

type TestPluginManifestInput = Parameters<typeof testPluginManifest>[0];

type PluginProviderInformation = PluginManifest["providers"][number]["information"];

type TestProviderPlugin = {
	client: Client;
	scope?: "system";
	pluginSlug?: string;
	savedViews?: PluginManifest["savedViews"];
	entitySchemas?: PluginManifest["entitySchemas"];
	relationshipSchemas?: PluginManifest["relationshipSchemas"];
};

type TestProviderDeclaration = {
	readonly httpOrigins?: ReadonlyArray<string>;
	readonly files: Readonly<Record<string, string>>;
	readonly scripts: NonNullable<TestPluginManifestInput["scripts"]>;
	readonly provider: NonNullable<TestPluginManifestInput["providers"]>[number];
};

type ProviderOperationResult =
	| ProviderSearchResult
	| ProviderDetailsResult
	| ProviderResolveResult
	| ProviderSearchOptionsResult
	| typeof providerAssetsResultSchema.Type
	| Readonly<Record<string, ProviderRelatedResult>>
	| Readonly<Record<string, ProviderTranslateResult>>;

type ProviderOperationSpec = {
	readonly delayMs?: number;
	readonly httpCalls?: HttpCalls;
	readonly executionFailure?: string;
	readonly operation: ProviderOperation;
	readonly result: ProviderOperationResult;
	readonly relatedPageHttpCalls?: Readonly<Record<string, HttpCalls>>;
};

type TestProviderSpec = {
	slug?: string;
	name?: string;
	detailsDelayMs?: number;
	rootEntitySchemaSlug: string;
	detailsHttpCalls?: HttpCalls;
	search?: ProviderSearchResult;
	searchOptionsFailure?: string;
	details: ProviderDetailsResult;
	resolve?: ProviderResolveResult;
	detailsFailure?: string | undefined;
	information?: PluginProviderInformation;
	searchOptions?: ProviderSearchOptionsResult;
	searchOptionsSchema?: AuthoredPropertySchema;
	assets?: typeof providerAssetsResultSchema.Type;
	relatedPageHttpCalls?: Readonly<Record<string, HttpCalls>>;
	relatedPages?: Readonly<Record<string, ProviderRelatedResult>>;
	translationInputs?: Readonly<Record<string, readonly string[]>>;
	translations?: Readonly<Record<string, ProviderTranslateResult>>;
};

const specsBySlug = new Map<string, TestProviderSpec>();

const testProviderDeclaration = (input: TestProviderSpec): TestProviderDeclaration => {
	const name = input.name ?? "E2E Provider Script";
	const providerSlug = input.slug ?? `e2e-provider-${crypto.randomUUID()}`;
	specsBySlug.set(providerSlug, { ...input, slug: providerSlug });
	const operations: Array<ProviderOperationSpec> = [
		{
			operation: "details",
			result: input.details,
			...(input.detailsDelayMs === undefined ? {} : { delayMs: input.detailsDelayMs }),
			...(input.detailsFailure === undefined ? {} : { executionFailure: input.detailsFailure }),
			...(input.detailsHttpCalls === undefined ? {} : { httpCalls: input.detailsHttpCalls }),
		},
	];
	if (input.search) {
		operations.push({ operation: "search", result: input.search });
	}
	if (input.searchOptions !== undefined || input.searchOptionsFailure !== undefined) {
		operations.push({
			operation: "search-options",
			result: input.searchOptions ?? { sources: {} },
			...(input.searchOptionsFailure === undefined
				? {}
				: { executionFailure: input.searchOptionsFailure }),
		});
	}
	if (input.resolve) {
		operations.push({ operation: "resolve", result: input.resolve });
	}
	if (input.assets) {
		operations.push({ operation: "assets", result: input.assets });
	}
	if (input.relatedPages) {
		operations.push({
			operation: "related",
			result: input.relatedPages,
			...(input.relatedPageHttpCalls === undefined
				? {}
				: { relatedPageHttpCalls: input.relatedPageHttpCalls }),
		});
	}
	if (input.translations) {
		operations.push({ operation: "translate", result: input.translations });
	}
	const entry = `backend/providers/${providerSlug}/provider.sandbox.ts`;
	const information = input.information ?? { source: "e2e" };
	const spec = {
		operations,
		information,
		slug: providerSlug,
		name: manifestText(name),
		entitySchema: input.rootEntitySchemaSlug,
		...(input.searchOptionsSchema === undefined
			? {}
			: { searchOptionsSchema: input.searchOptionsSchema }),
		...(input.assets === undefined ? {} : { assetInputs: { [input.rootEntitySchemaSlug]: [] } }),
		...(input.translations === undefined
			? {}
			: { translationInputs: input.translationInputs ?? { [input.rootEntitySchemaSlug]: [] } }),
	};
	const source = providerSandboxSource(spec);
	const files = { [entry]: source };
	const script = { ...providerSandboxScript(source), entry };
	const provider = {
		information,
		name: spec.name,
		slug: providerSlug,
		rootEntitySchemaSlug: input.rootEntitySchemaSlug,
	};
	const httpOrigins = [
		input.detailsHttpCalls,
		...Object.values(input.relatedPageHttpCalls ?? {}),
	].flatMap((calls) => (calls === undefined ? [] : [new URL(calls.url).origin]));
	return { files, provider, httpOrigins, scripts: [script] };
};

const declaredHttpOrigins = (
	declarations: ReadonlyArray<TestProviderDeclaration>,
	declared: ReadonlyArray<string> = [],
) => [...new Set([...declared, ...declarations.flatMap(({ httpOrigins }) => httpOrigins ?? [])])];

const resolveTestProviders = <Key extends string>(
	declarations: Readonly<Record<Key, ReturnType<typeof testProviderDeclaration>>>,
	installed: {
		readonly target: HarnessTarget;
		readonly activePluginRevisionId: string;
		readonly scriptIds: Readonly<Record<string, SandboxScriptId>>;
	},
) =>
	listAdminSandboxScripts(installed.activePluginRevisionId, installed.target).pipe(
		Effect.map((storedScripts) =>
			Record.map(declarations, ({ provider: { slug: providerSlug } }) => {
				const providerScriptId = requirePresent(
					installed.scriptIds[providerOperationScriptSlug(providerSlug, "details")],
					`Provider '${providerSlug}' script was not installed`,
				);
				const providerId = requirePresent(
					storedScripts.find(({ id }) => id === providerScriptId)?.providerId,
					`Provider '${providerSlug}' ID was not returned by test support`,
				);
				return { providerId, providerSlug, providerScriptId };
			}),
		),
	);

export const installTestProviders = <Key extends string>(
	input: TestProviderPlugin & { providers: Readonly<Record<Key, TestProviderSpec>> },
) =>
	Effect.gen(function* () {
		const declarations = Record.map(input.providers, testProviderDeclaration);
		const declaredProviders = Record.values(declarations).map(({ provider }) => provider);
		const common = {
			pluginSlug: input.pluginSlug,
			savedViews: input.savedViews,
			relationshipSchemas: input.relationshipSchemas,
			httpOrigins: declaredHttpOrigins(Record.values(declarations)),
			scripts: Record.values(declarations).flatMap(({ scripts }) => scripts),
			files: Object.fromEntries(
				Record.values(declarations).flatMap(({ files }) => Object.entries(files)),
			),
			entitySchemas:
				input.entitySchemas ??
				[
					...new Set(
						Record.values(declarations).map(({ provider }) => provider.rootEntitySchemaSlug),
					),
				].map((slug) => testPluginEntitySchema({ slug })),
		};
		const installed = yield* installTestPluginBundle(
			input.scope === "system"
				? { ...common, scope: "system", target: input.client.target, providers: declaredProviders }
				: { client: input.client, ...common },
		);
		const providers = yield* resolveTestProviders(declarations, installed);
		const manifest = { ...installed.manifest, providers: declaredProviders };
		return Record.map(providers, (provider): InstalledTestProvider => ({
			...installed,
			manifest,
			...provider,
		}));
	});

export const shippedPluginTestProviders = (
	packageId: PluginPackageId,
	target = getSharedHarnessTarget(),
) =>
	Effect.gen(function* () {
		const archiveUrl = new URL(
			`../../../../plugins/${pluginPackageSegments(packageId).name}/dist/${packageId}.zip`,
			import.meta.url,
		);
		const shippedArchive = yield* readPluginArchive(
			yield* Effect.promise(() => Bun.file(archiveUrl).bytes()),
			WORKSPACE_VERSION,
		);
		const shipped = requirePresent(
			shippedArchive.cache,
			`Shipped plugin '${packageId}' has no prebuilt cache`,
		);
		const pluginId = requirePresent(
			(yield* listAdminSystemPlugins(target)).find((plugin) => plugin.packageId === packageId),
			`Shipped plugin '${packageId}' is not installed`,
		).id;
		const specs = new Map<string, TestProviderSpec>();
		const attached = new Map<string, TestProviderDeclaration>();
		const publish = Effect.gen(function* () {
			const declarations = Record.fromEntries(attached);
			const compiled = yield* compilePluginPackage({
				files: encodePluginSourceFiles(
					Object.fromEntries(
						Record.values(declarations).flatMap(({ files }) => Object.entries(files)),
					),
				),
				manifest: testPluginManifest({
					pluginSlug: `attached-providers-${yield* randomUuid}`,
					scripts: Record.values(declarations).flatMap(({ scripts }) => scripts),
					providers: Record.values(declarations).map(({ provider }) => provider),
					entitySchemas: [
						...new Set(
							Record.values(declarations).map(({ provider }) => provider.rootEntitySchemaSlug),
						),
					].map((slug) => testPluginEntitySchema({ slug })),
				}),
			});
			const current = requirePresent(
				(yield* listAdminSystemPlugins(target)).find(({ id }) => id === pluginId),
				`Shipped plugin '${packageId}' is not installed`,
			);
			const updated = yield* updateTestSupportSystemPlugin({
				target,
				...shipped,
				pluginId,
				source: shippedArchive.source,
				compiledScripts: [...shipped.compiledScripts, ...compiled.compiledScripts],
				contentHash: requirePresent(current.contentHash, "Shipped plugin has no content hash"),
				catalogs: { ...shipped.catalogs, en: { ...shipped.catalogs.en, ...compiled.catalogs.en } },
				manifest: {
					...shipped.manifest,
					scripts: [...shipped.manifest.scripts, ...compiled.manifest.scripts],
					providers: [...shipped.manifest.providers, ...compiled.manifest.providers],
					httpOrigins: declaredHttpOrigins(
						Record.values(declarations),
						shipped.manifest.httpOrigins,
					),
				},
			});
			return yield* resolveTestProviders(declarations, {
				target,
				activePluginRevisionId: updated.activePluginRevisionId,
				scriptIds: Object.fromEntries(updated.scripts.map(({ id, slug }) => [slug, id])),
			});
		});
		const attachDeclarations = <Key extends string>(
			providers: Readonly<Record<Key, TestProviderDeclaration>>,
		) =>
			Effect.gen(function* () {
				for (const declaration of Record.values(providers)) {
					attached.set(declaration.provider.slug, declaration);
				}
				const published = yield* publish;
				return Record.map(providers, ({ provider }): AttachedTestProvider => ({
					...requirePresent(
						published[provider.slug],
						`Provider '${provider.slug}' was not published`,
					),
					pluginId,
				}));
			});
		const attach = <Key extends string>(providers: Readonly<Record<Key, TestProviderSpec>>) =>
			attachDeclarations(
				Record.map(providers, (provider) => {
					const providerSlug = provider.slug ?? `e2e-provider-${crypto.randomUUID()}`;
					specs.set(providerSlug, { ...provider, slug: providerSlug });
					return testProviderDeclaration({ ...provider, slug: providerSlug });
				}),
			);
		return {
			attach,
			attachDeclarations,
			attachProvider: (provider: TestProviderSpec) =>
				attach({ provider }).pipe(Effect.map(({ provider: attachedProvider }) => attachedProvider)),
			update: (providerSlug: string, changes: Partial<TestProviderSpec>) =>
				Effect.suspend(() => {
					const spec = {
						...requirePresent(
							specs.get(providerSlug),
							`Provider '${providerSlug}' is not attached`,
						),
						...changes,
						slug: providerSlug,
					};
					specs.set(providerSlug, spec);
					attached.set(providerSlug, testProviderDeclaration(spec));
					return publish;
				}).pipe(Effect.asVoid),
		};
	});

export const installTestProvider = (input: TestProviderSpec & TestProviderPlugin) =>
	installTestProviders({ ...input, providers: { provider: input } }).pipe(
		Effect.map(({ provider }) => provider),
	);

export const testProviderEntitySchema = (provider: InstalledTestProvider) => ({
	owner: definitionOwner(provider.pluginId),
	slug: EntitySchemaSlug.make(
		requirePresent(
			provider.manifest.providers.find(({ slug }) => slug === provider.providerSlug),
			`Provider '${provider.providerSlug}' is missing from its manifest`,
		).rootEntitySchemaSlug,
	),
});

export const uninstallTestProvider = (seeded: InstalledTestProvider) =>
	uninstallTestPlugin({ ...seeded, slug: seeded.providerSlug, scriptId: seeded.providerScriptId });

/** Recompiles an installed provider's module with `changes` applied to the spec it was installed from. */
export const updateTestProvider = (
	provider: Pick<InstalledTestProvider, "providerSlug" | "providerScriptId">,
	changes: Partial<TestProviderSpec>,
) =>
	Effect.suspend(() => {
		const spec = {
			...requirePresent(
				specsBySlug.get(provider.providerSlug),
				`Provider '${provider.providerSlug}' was not installed by this fixture`,
			),
			...changes,
		};
		const [source] = Object.values(testProviderDeclaration(spec).files);
		const present = requirePresent(source, `Provider '${provider.providerSlug}' has no source`);
		return reinstallTestPluginScript(
			provider.providerScriptId,
			present,
			providerSandboxScript(present),
		);
	}).pipe(Effect.asVoid);

type FakeSearchItem = Pick<
	ProviderSearchResult["items"][number],
	"title" | "metadata" | "externalId"
>;

export function fakeProviderSearchResult(
	items: ReadonlyArray<FakeSearchItem>,
): ProviderSearchResult {
	return { items };
}

export function fakeProviderDetailsResult(
	result: Pick<ProviderDetailsResult, "name"> &
		Partial<Pick<ProviderDetailsResult, "properties" | "childEntities" | "relatedEntityGroups">>,
): ProviderDetailsResult {
	return {
		name: result.name,
		properties: result.properties ?? {},
		...(result.childEntities ? { childEntities: result.childEntities } : {}),
		...(result.relatedEntityGroups ? { relatedEntityGroups: result.relatedEntityGroups } : {}),
	};
}

export const relatedPageKey = (continuation: JsonValue) => JSON.stringify(continuation);

export function fakeProviderTranslations(
	translations: Record<string, ProviderTranslateResult>,
): Readonly<Record<string, ProviderTranslateResult>> {
	return translations;
}

const providerMetadataBySource = new Map<string, Extract<TestPluginScript, { kind: "provider" }>>();

const operationSource = (spec: ProviderOperationSpec, index: number) => {
	const resultSchema = `providerOperationContracts[${sourceLiteral(spec.operation)}].output`;
	const constant = `result${index}`;
	const decoded = (schema: string) => `const ${constant} = Schema.decodeSync(${schema})(
  JSON.parse(${sourceLiteral(JSON.stringify(spec.result))}),
);`;
	const pageCalls = `pageHttpCalls${index}`;
	if (spec.executionFailure !== undefined) {
		return { declarations: "", run: `() => Effect.die(${sourceLiteral(spec.executionFailure)})` };
	}
	if (spec.operation === "related") {
		const declarations = decoded(`Schema.Record(Schema.String, ${resultSchema})`);
		if (spec.relatedPageHttpCalls === undefined) {
			return {
				declarations,
				run: `({ continuation }) => {
    const page = ${constant}[JSON.stringify(continuation)];
    return page === undefined
      ? Effect.die("No fixture related page for " + JSON.stringify(continuation))
      : Effect.succeed(page);
  }`,
			};
		}
		return {
			declarations: `${declarations}\nconst ${pageCalls}: Readonly<Record<string, { readonly url: string; readonly count: number }>> = ${sourceLiteral(spec.relatedPageHttpCalls)};`,
			run: `({ continuation }, host) => Effect.gen(function* () {
    const key = JSON.stringify(continuation);
    const calls = ${pageCalls}[key];
    if (calls !== undefined) {
      yield* Effect.forEach(Array.from({ length: calls.count }), () => host.httpCall("GET", calls.url), { discard: true });
    }
    const page = ${constant}[key];
    return page === undefined
      ? yield* Effect.die("No fixture related page for " + key)
      : page;
  })`,
		};
	}
	if (spec.operation === "translate") {
		return {
			run: `({ language }) => Effect.succeed(${constant}[language] ?? {})`,
			declarations: decoded(`Schema.Record(Schema.String, ${resultSchema})`),
		};
	}
	const declarations = decoded(resultSchema);
	if (spec.httpCalls !== undefined) {
		return {
			declarations,
			run: `(_input, host) => Effect.forEach(
    Array.from({ length: ${spec.httpCalls.count} }),
    () => host.httpCall("GET", ${sourceLiteral(spec.httpCalls.url)}),
    { discard: true },
  ).pipe(Effect.as(${constant}))`,
		};
	}
	return {
		declarations,
		run:
			spec.delayMs === undefined
				? `() => Effect.succeed(${constant})`
				: `() => Effect.sleep(${sourceLiteral(`${spec.delayMs} millis`)}).pipe(Effect.as(${constant}))`,
	};
};

/** One provider module that defines each operation from its fixture result, plus its manifest script. */
export function providerSandboxSource(input: {
	readonly slug: string;
	readonly name?: ManifestText;
	readonly entitySchema?: string;
	readonly information?: PluginProviderInformation;
	readonly searchOptionsSchema?: AuthoredPropertySchema;
	readonly operations: ReadonlyArray<ProviderOperationSpec>;
	readonly assetInputs?: Readonly<Record<string, readonly string[]>>;
	readonly translationInputs?: Readonly<Record<string, readonly string[]>>;
}) {
	const operations = input.operations.map((spec, index) => ({
		spec,
		...operationSource(spec, index),
	}));
	const optional = [
		input.searchOptionsSchema === undefined
			? ""
			: `searchOptionsSchema: ${sourceLiteral(input.searchOptionsSchema)},`,
		input.assetInputs === undefined ? "" : `assetInputs: ${sourceLiteral(input.assetInputs)},`,
		input.translationInputs === undefined
			? ""
			: `translationInputs: ${sourceLiteral(input.translationInputs)},`,
	].join("\n  ");
	const source = `
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineProvider, providerOperationContracts } from "@ryot-io/plugin-backend-sdk/provider";

${operations.map(({ declarations }) => declarations).join("\n")}

export default defineProvider({
  slug: ${sourceLiteral(input.slug)},
  name: ${sourceLiteral(input.name ?? { key: "e2e.provider" })},
  information: ${sourceLiteral(input.information ?? { source: "e2e" })},
  entitySchema: ${sourceLiteral(input.entitySchema ?? "e2e-entity")},
  ${optional}
  operations: {
    ${operations.map(({ run, spec }) => `${sourceLiteral(spec.operation)}: ${run},`).join("\n    ")}
  },
});
`;
	const declared = new Set(input.operations.map(({ operation }) => operation));
	providerMetadataBySource.set(source, {
		name: input.slug,
		slug: input.slug,
		kind: "provider",
		requiredPluginConfigKeys: [],
		providerOperations: PluginProviderOperation.literals.filter((operation) =>
			declared.has(operation),
		),
		capabilities: input.operations.some(
			({ httpCalls, relatedPageHttpCalls }) =>
				httpCalls !== undefined || relatedPageHttpCalls !== undefined,
		)
			? ["httpCall"]
			: [],
		...(input.searchOptionsSchema === undefined
			? {}
			: { searchOptionsSchema: input.searchOptionsSchema }),
		...(input.assetInputs === undefined ? {} : { assetInputs: input.assetInputs }),
		...(input.translationInputs === undefined
			? {}
			: { translationInputs: input.translationInputs }),
	});
	return source;
}

/** The manifest script `providerSandboxSource` declares for `source`. */
export const providerSandboxScript = (source: string) =>
	requirePresent(
		providerMetadataBySource.get(source),
		"Source was not built by providerSandboxSource",
	);
