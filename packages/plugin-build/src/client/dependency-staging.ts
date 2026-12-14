import type { PluginPackageReference } from "@ryot-io/contract/modules/plugins/references";
import type { CompiledCatalog } from "@ryot-io/i18n/catalog";
import { isPluginSourceFile } from "@ryot-io/plugin-client-contract";
import {
	CATALOG_MESSAGES_MODULE,
	catalogMessagesModule,
} from "@ryot-io/plugin-kit/messages-module";
import { canonicalRelativePosixPathIssue } from "@ryot-io/ts-utils/path";
import { Result } from "effect";

const DEPENDENCY_SOURCE_ROOT = "__dependencies";
const TYPESCRIPT_SOURCE = /\.tsx?$/;

type StagedDependencySource = {
	readonly catalog: CompiledCatalog;
	readonly reference: PluginPackageReference;
	readonly files: Readonly<Record<string, Uint8Array>>;
	readonly exports: Readonly<Record<string, { readonly entry: string }>>;
};

export const isStagedDependencySource = (path: string) =>
	isPluginSourceFile(path) &&
	canonicalRelativePosixPathIssue(path) === null &&
	(path.startsWith("client/") || path.startsWith("shared/")) &&
	TYPESCRIPT_SOURCE.test(path) &&
	path !== CATALOG_MESSAGES_MODULE;

/**
 * Stages each dependency package's TypeScript sources and generated message builder once, under
 * `__dependencies/<alias>/` for the first alias that names it, and maps every alias's exports to
 * them in `paths`. `bytes` counts what each package stages, by that alias. Fails with the alias of a
 * package whose catalog has no message builder.
 */
export const stageDependencySources = (
	dependencies: Readonly<Record<string, StagedDependencySource>>,
): Result.Result<
	{
		readonly files: Readonly<Record<string, string>>;
		readonly paths: Readonly<Record<string, string>>;
		readonly bytes: Readonly<Record<string, number>>;
	},
	string
> => {
	const decoder = new TextDecoder();
	const encoder = new TextEncoder();
	const roots = new Map<string, string>();
	const files: Record<string, string> = {};
	const paths: Record<string, string> = {};
	const bytes: Record<string, number> = {};
	for (const [alias, { reference, ...source }] of Object.entries(dependencies)) {
		const packageKey = `${reference.scope}:${reference.packageId}`;
		let root = roots.get(packageKey);
		if (root === undefined) {
			const catalogModule = catalogMessagesModule(source.catalog);
			if (Result.isFailure(catalogModule)) {
				return Result.fail(alias);
			}
			root = `${DEPENDENCY_SOURCE_ROOT}/${alias}`;
			roots.set(packageKey, root);
			files[`${root}/${CATALOG_MESSAGES_MODULE}`] = catalogModule.success;
			let staged = encoder.encode(catalogModule.success).byteLength;
			for (const [path, contents] of Object.entries(source.files)) {
				if (isStagedDependencySource(path)) {
					files[`${root}/${path}`] = decoder.decode(contents);
					staged += contents.byteLength;
				}
			}
			bytes[alias] = staged;
		}
		for (const [name, { entry }] of Object.entries(source.exports)) {
			if (canonicalRelativePosixPathIssue(entry) === null) {
				paths[`@ryot-io/plugins/${alias}/${name}`] = `${root}/${entry}`;
			}
		}
	}
	return Result.succeed({ files, paths, bytes });
};
