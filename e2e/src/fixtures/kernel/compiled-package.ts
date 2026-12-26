import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type { PluginClientEntry } from "@ryot-io/contract/modules/plugins/manifest/client";
import { DERIVED_MANIFEST_KEYS } from "@ryot-io/contract/modules/plugins/manifest/fields";
import { PluginScript } from "@ryot-io/contract/modules/plugins/manifest/scripts";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import { manifestCatalogs } from "@ryot-io/contract/testing";
import type { CompiledMessage } from "@ryot-io/i18n/catalog";
import { writePluginArchive } from "@ryot-io/plugin-archive";
import type {
	PluginArchiveCatalogs,
	PluginArchivePackage,
	PluginArchivePackageInput,
} from "@ryot-io/plugin-archive";
import {
	PLUGIN_SOURCE_MANIFEST_ENTRY,
	pluginSourcePathIssue,
	type PluginSourceTree,
} from "@ryot-io/plugin-archive/source";
import {
	compiledPluginModules,
	derivePluginSandboxScripts,
} from "@ryot-io/plugin-build/backend/plugin-manifest";
import type { PluginClientCompilerPackageInput } from "@ryot-io/plugin-build/client/input";
import { compileClientPluginModule } from "@ryot-io/plugin-build/client/module";
import { clientDeclarationHash } from "@ryot-io/plugin-client-contract";
import { CATALOG_MESSAGES_DIRECTORY } from "@ryot-io/plugin-kit/messages-module";
import { Effect, Schema } from "effect";

import { manifestEnglish } from "./manifest-text";

const decoder = new TextDecoder("utf-8", { fatal: true });

/** What a private upload needs: the source tree and the manifest naming its package and release. */
export type PluginSourcePackage = Pick<CompiledPluginPackage, "source" | "manifest">;

/** A package compiled for tests, with the source tree it builds from. */
export type CompiledPluginPackage = { readonly source: PluginSourceTree } & Omit<
	PluginArchivePackage,
	"recordedManifest"
>;

export type PluginPackageInput = Pick<PluginArchivePackageInput, "manifest"> &
	Pick<PluginClientCompilerPackageInput, "files"> &
	Partial<Pick<PluginArchivePackageInput, "catalogs" | "compiledClient" | "compiledScripts">>;

const encoder = new TextEncoder();

const icuSource = (message: CompiledMessage) =>
	message
		.map((element) => {
			if (element.type === 0) {
				return element.value
					.replaceAll("'", "''")
					.replaceAll(/[{}<]/g, (special) => `'${special}'`);
			}
			if (element.type === 1) {
				return `{${element.value}}`;
			}
			throw new Error(`Fixture catalogs hold only text and arguments, not element ${element.type}`);
		})
		.join("");

const clientSource = (client: PluginClientEntry) => {
	const { routes, exports, homeSections, analyticsSections, ...fields } = client;
	return {
		...fields,
		exports: Object.fromEntries<unknown>(
			Object.entries(exports ?? {}).map(([exportName, declaration]) => {
				if (declaration.kind === "page") {
					const paths = Object.keys(routes ?? {}).filter((path) => routes?.[path] === exportName);
					return [exportName, { ...declaration, ...(paths.length === 0 ? {} : { routes: paths }) }];
				}
				if (declaration.kind === "home-section" || declaration.kind === "analytics-section") {
					const slot = declaration.kind === "home-section" ? homeSections : analyticsSections;
					const sections = Object.entries(slot ?? {}).flatMap(
						([slug, { exportName: assigned, ...section }]) =>
							assigned === exportName ? [[slug, section] as const] : [],
					);
					return [
						exportName,
						{
							...declaration,
							...(sections.length === 0 ? {} : { sections: Object.fromEntries<unknown>(sections) }),
						},
					];
				}
				return [exportName, declaration];
			}),
		),
	};
};

const pluginManifestModule = (
	manifest: PluginManifest,
	client: unknown = manifest.client === undefined ? undefined : clientSource(manifest.client),
) => {
	const derived = new Set(DERIVED_MANIFEST_KEYS);
	const authored = Object.fromEntries(
		Object.entries(manifest).filter(([key]) => !derived.has(key)),
	);
	return `export default ${JSON.stringify({ ...authored, client }, null, "\t")};\n`;
};

/**
 * The source tree a fixture package builds from: its source files, its `manifest/plugin.ts`, and
 * the catalog messages and fixture texts the tree names.
 */
export const pluginSourceTree = (
	input: Pick<PluginPackageInput, "files" | "catalogs" | "manifest">,
): PluginSourceTree => {
	const files = Object.fromEntries(
		Object.entries(input.files).filter(([path]) => pluginSourcePathIssue(path) === null),
	);
	const manifestModule = pluginManifestModule(input.manifest);
	const texts = [
		manifestModule,
		...Object.values(files).map((contents) => decoder.decode(contents)),
	];
	const named = (key: string) =>
		texts.some((text) => text.includes(JSON.stringify(key)) || text.includes(`'${key}'`));
	const catalogs = input.catalogs ?? manifestCatalogs(input.manifest, manifestEnglish);
	const fixtureTexts = Object.fromEntries(
		Object.entries(manifestEnglish).map(([key, text]): [string, CompiledMessage] => [
			key,
			[{ type: 0, value: text }],
		]),
	);
	return {
		...files,
		[PLUGIN_SOURCE_MANIFEST_ENTRY]: encoder.encode(manifestModule),
		...Object.fromEntries(
			Object.entries({ ...catalogs, en: { ...fixtureTexts, ...catalogs.en } }).map(
				([locale, catalog]) => [
					`${CATALOG_MESSAGES_DIRECTORY}/${locale}.json`,
					encoder.encode(
						`${JSON.stringify(
							Object.fromEntries(
								Object.entries(catalog).flatMap(([key, message]) =>
									named(key) ? [[key, icuSource(message)]] : [],
								),
							),
							null,
							"\t",
						)}\n`,
					),
				],
			),
		),
	};
};

export const sourceArchiveWithClientExports = (
	source: PluginSourceTree,
	manifest: PluginManifest,
	exportOverrides: Readonly<Record<string, unknown>>,
) => {
	const client = clientSource(manifest.client ?? { homeView: null });
	const module = pluginManifestModule(manifest, {
		...client,
		exports: { ...client.exports, ...exportOverrides },
	});
	return writePluginArchive({
		ryotRelease: WORKSPACE_VERSION,
		source: { ...source, [PLUGIN_SOURCE_MANIFEST_ENTRY]: encoder.encode(module) },
	});
};

const sandboxSources = (files: PluginPackageInput["files"]) =>
	Object.fromEntries(
		Object.entries(files)
			.filter(([path]) => path.startsWith("backend/") || path.startsWith("shared/"))
			.map(([path, contents]) => [path, decoder.decode(contents)]),
	);

const clientSources = (files: PluginPackageInput["files"]) =>
	Object.fromEntries(
		Object.entries(files).filter(
			([path]) => path.startsWith("client/") || path.startsWith("shared/"),
		),
	);

const compileClient = (
	manifest: PluginManifest,
	files: PluginPackageInput["files"],
	catalog: PluginArchiveCatalogs[string],
) => {
	const client = manifest.client;
	if (!client) {
		return Effect.void;
	}
	return compileClientPluginModule({
		catalog,
		kind: "plugin",
		files: clientSources(files),
		packageId: manifest.metadata.packageId,
		pluginDependencies: manifest.dependencies ?? {},
		clientDeclarationHash: clientDeclarationHash(client),
		publicExports: Object.fromEntries(
			Object.entries(client.exports ?? {}).map(([name, declaration]) => [
				name,
				{ kind: declaration.kind, entry: declaration.entry },
			]),
		),
	}).pipe(Effect.map(({ artifact }) => artifact));
};

export const compilePluginPackage = (input: PluginPackageInput) =>
	Effect.gen(function* () {
		const catalogs = input.catalogs ?? manifestCatalogs(input.manifest, manifestEnglish);
		const catalog = catalogs.en;
		const derived = input.compiledScripts
			? undefined
			: yield* derivePluginSandboxScripts(sandboxSources(input.files), catalog);
		const byEntry = new Map(derived?.map(({ script }) => [script.entry, script]));
		const manifest = {
			...input.manifest,
			scripts: yield* Effect.forEach(input.manifest.scripts, (script) => {
				const generated = byEntry.get(script.entry);
				return generated
					? Schema.decodeUnknownEffect(PluginScript)({
							...script,
							capabilities: generated.capabilities,
							runtimeImports: generated.runtimeImports,
							oauthConnectionFields: generated.oauthConnectionFields,
							executableDependencies: generated.executableDependencies,
							requiredPluginConfigKeys: generated.requiredPluginConfigKeys,
							optionalPluginConfigKeys: generated.optionalPluginConfigKeys,
						})
					: Effect.succeed(script);
			}),
		};
		const compiledScripts =
			input.compiledScripts ??
			compiledPluginModules(
				derived?.filter(({ script }) =>
					manifest.scripts.some(({ entry }) => entry === script.entry),
				) ?? [],
			);
		const compiledClient =
			input.compiledClient ?? (yield* compileClient(manifest, input.files, catalog));
		return {
			manifest,
			catalogs,
			compiledScripts,
			source: pluginSourceTree({ ...input, catalogs }),
			...(compiledClient ? { compiledClient } : {}),
		} satisfies CompiledPluginPackage;
	});
