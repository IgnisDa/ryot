import { commonMessageKeyIssues } from "@ryot-io/contract/modules/plugins/common-messages";
import type { CompiledCatalog } from "@ryot-io/i18n/catalog";
import { pseudoLocalizeCatalog } from "@ryot-io/i18n/compiler/pseudo";
import {
	isReferenceSource,
	referenceDiagnostics,
	scanMessageReferences,
} from "@ryot-io/i18n/compiler/references";
import { validateCatalogSources } from "@ryot-io/i18n/compiler/validate";
import { PSEUDO_LOCALE, SOURCE_LOCALE } from "@ryot-io/i18n/locale";
import type { PluginSourceTree } from "@ryot-io/plugin-archive/source";
import {
	CATALOG_MESSAGE_BUILDER,
	CATALOG_MESSAGES_DIRECTORY,
	CATALOG_ROW_TEXT_BUILDER,
	catalogMessagesModule,
} from "@ryot-io/plugin-kit/messages-module";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Effect, Result } from "effect";

import { buildError, catalogPluginDiagnostic, pluginBuildFailure } from "./diagnostics";

const decoder = new TextDecoder("utf-8", { fatal: true });

/** The UTF-8 text of `paths` in `tree`, failing with a source diagnostic for any that is not. */
export const sourceTexts = (tree: PluginSourceTree, paths: ReadonlyArray<string>) => {
	const texts: Array<{ readonly path: string; readonly content: string }> = [];
	const invalid: string[] = [];
	for (const path of paths) {
		try {
			texts.push({ path, content: decoder.decode(tree[path]) });
		} catch {
			invalid.push(path);
		}
	}
	return invalid.length === 0
		? Effect.succeed(texts)
		: Effect.fail(
				pluginBuildFailure(
					invalid.map((path) =>
						buildError("source", "source-not-utf8", `${path} is not valid UTF-8`, path),
					),
				),
			);
};

const sortedPaths = (tree: PluginSourceTree, include: (path: string) => boolean) =>
	Object.keys(tree).filter(include).sort(compareCodeUnits);

const isCatalogPath = (path: string) =>
	path.startsWith(`${CATALOG_MESSAGES_DIRECTORY}/`) && path.endsWith(".json");

/** Validates `shared/messages/<locale>.json` with the kernel's catalog rules and compiles them. */
const validateCatalogFiles = Effect.fnUntraced(function* (tree: PluginSourceTree) {
	const catalogFiles = yield* sourceTexts(tree, sortedPaths(tree, isCatalogPath));
	const validated = validateCatalogSources(
		catalogFiles.map(({ path, content }) => ({
			path,
			content,
			locale: path.slice(CATALOG_MESSAGES_DIRECTORY.length + 1, -".json".length),
		})),
	);
	const source = validated.catalogs.get(SOURCE_LOCALE);
	const validation = validated.diagnostics.map(catalogPluginDiagnostic);
	const validationErrors = validation.filter(({ severity }) => severity === "error");
	if (source === undefined || validationErrors.length > 0) {
		return yield* pluginBuildFailure(validationErrors);
	}
	return { source, validated, validation };
});

/** The compiled English catalog of a built plugin's sources, such as a dependency's. */
export const sourceCatalog = (tree: PluginSourceTree) =>
	validateCatalogFiles(tree).pipe(Effect.map(({ source }) => source));

/**
 * Validates `shared/messages/<locale>.json` with the kernel's catalog rules, fails on unknown and
 * unused keys across the tree's sources and on kernel common message keys, and generates the typed
 * `catalogMessage` builder module. `warnings` are the diagnostics that do not fail the build.
 */
export const compilePluginCatalogs = Effect.fn("compilePluginCatalogs")(function* (
	tree: PluginSourceTree,
) {
	const { source, validated, validation } = yield* validateCatalogFiles(tree);
	const keys = Object.keys(source);
	const references = referenceDiagnostics({
		keys,
		catalogPath: `${CATALOG_MESSAGES_DIRECTORY}/${SOURCE_LOCALE}.json`,
		scan: scanMessageReferences({
			keys: new Set(keys),
			builders: [CATALOG_MESSAGE_BUILDER, CATALOG_ROW_TEXT_BUILDER],
			files: yield* sourceTexts(tree, sortedPaths(tree, isReferenceSource)),
		}),
	}).map(catalogPluginDiagnostic);
	const referenceErrors = references.filter(({ severity }) => severity === "error");
	if (referenceErrors.length > 0) {
		return yield* pluginBuildFailure(referenceErrors);
	}
	const shadowed = commonMessageKeyIssues(source);
	if (shadowed.length > 0) {
		return yield* pluginBuildFailure(
			shadowed.map((message) => buildError("messages", "common-message-key", message)),
		);
	}
	const module = catalogMessagesModule(source, validated.descriptions);
	if (Result.isFailure(module)) {
		return yield* pluginBuildFailure(
			module.failure.map((message) => buildError("messages", "argument-conflict", message)),
		);
	}
	const catalogs: Record<string, CompiledCatalog> = Object.fromEntries(validated.catalogs);
	catalogs[PSEUDO_LOCALE] = pseudoLocalizeCatalog(source);
	return { source, catalogs, module: module.success, warnings: [...validation, ...references] };
});
