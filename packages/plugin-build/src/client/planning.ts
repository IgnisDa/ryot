import { PLUGIN_DEPENDENCY_LIMITS } from "@ryot-io/contract/modules/plugins/manifest/metadata";
import type { PluginPackageReference } from "@ryot-io/contract/modules/plugins/references";
import { isPluginSharedSource } from "@ryot-io/contract/modules/plugins/shared-file-policy";
import {
	isPluginClientTextSource,
	pluginClientAssetMimeType,
	pluginClientFileExtension,
} from "@ryot-io/plugin-client-contract";
import { CATALOG_MESSAGES_MODULE } from "@ryot-io/plugin-kit/messages-module";
import { utf8ByteLength } from "@ryot-io/ts-utils/bytes";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { canonicalRelativePosixPathIssue } from "@ryot-io/ts-utils/path";
import { Effect } from "effect";

import {
	dependencySourceKey,
	dependencySourceLayout,
	isDependencySourcePath,
} from "./dependency-staging";
import { clientPluginEntryFailure, type PluginClientCompilerFailure } from "./diagnostics";
import { packageValidationSource } from "./generated-source";
import type { PluginClientCompilerPackageInput } from "./input";

const CLIENT_SOURCE_ROOT = "client/";
const SHARED_SOURCE_ROOT = "shared/";
const PUBLIC_EXPORT_NAME = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;

export const isClientSourcePath = (path: string) => path.startsWith(CLIENT_SOURCE_ROOT);
export const isSharedSourcePath = (path: string) => path.startsWith(SHARED_SOURCE_ROOT);
export const isCompiledTextSource = (path: string) =>
	isSharedSourcePath(path) ? isPluginSharedSource(path) : isPluginClientTextSource(path);

const sourcePathIssue = (path: string) => {
	const canonicalIssue = canonicalRelativePosixPathIssue(path);
	if (canonicalIssue !== null) {
		return canonicalIssue;
	}
	if (isClientSourcePath(path)) {
		return pluginClientFileExtension(path) === undefined ? "unsupported client file" : null;
	}
	return isPluginSharedSource(path) ? null : "unsupported shared file";
};

export interface PlannedPluginDependency {
	readonly exportNames: ReadonlySet<string>;
	readonly reference: PluginPackageReference;
}

interface ClientCompilationPlan {
	readonly entry: string;
	readonly validationSource: string;
	readonly files: Readonly<Record<string, Uint8Array>>;
	readonly typeAliases: Readonly<Record<string, string>>;
	readonly referenceFiles: Readonly<Record<string, string>>;
	readonly pluginDependencies: Readonly<Record<string, PlannedPluginDependency>>;
}

export const planClientCompilation = (
	input: PluginClientCompilerPackageInput,
): Effect.Effect<ClientCompilationPlan, PluginClientCompilerFailure> =>
	Effect.gen(function* () {
		for (const path of Object.keys(input.files)) {
			if (path === CATALOG_MESSAGES_MODULE) {
				return yield* clientPluginEntryFailure(
					path,
					"RYOT_CLIENT_SOURCE_PATH",
					`Source "${path}" is reserved for the message builder the compiler generates from the catalog`,
				);
			}
			if (
				(isClientSourcePath(path) || isSharedSourcePath(path)) &&
				sourcePathIssue(path) !== null
			) {
				return yield* clientPluginEntryFailure(
					path,
					"RYOT_CLIENT_SOURCE_PATH",
					`Source "${path}" must be an allowed canonical client/ or shared/ file`,
				);
			}
		}
		for (const [name, declaration] of Object.entries(input.publicExports)) {
			if (
				!PUBLIC_EXPORT_NAME.test(name) ||
				canonicalRelativePosixPathIssue(declaration.entry) !== null ||
				!declaration.entry.startsWith(CLIENT_SOURCE_ROOT) ||
				pluginClientFileExtension(declaration.entry) === undefined ||
				!Object.hasOwn(input.files, declaration.entry)
			) {
				return yield* clientPluginEntryFailure(
					declaration.entry,
					"RYOT_CLIENT_PUBLIC_EXPORT",
					`Public export "${name}" must reference a client TypeScript source present in the plugin package`,
				);
			}
		}
		const aliases = input.pluginDependencies ?? {};
		const packages = input.dependencySources ?? {};
		const firstAliases = new Map<string, string>();
		for (const [alias, reference] of Object.entries(aliases)) {
			const key = dependencySourceKey(reference);
			if (!firstAliases.has(key)) {
				firstAliases.set(key, alias);
			}
		}
		let totalBytes = 0;
		for (const [key, source] of Object.entries(packages)) {
			const alias = firstAliases.get(key);
			if (
				alias === undefined ||
				!Object.hasOwn(source.files, CATALOG_MESSAGES_MODULE) ||
				Object.keys(source.files).some(
					(path) => path !== CATALOG_MESSAGES_MODULE && !isDependencySourcePath(path),
				) ||
				Object.entries(source.exports).some(
					([name, entry]) =>
						!PUBLIC_EXPORT_NAME.test(name) ||
						!entry.startsWith(CLIENT_SOURCE_ROOT) ||
						!isDependencySourcePath(entry),
				)
			) {
				return yield* clientPluginEntryFailure(
					"client",
					"RYOT_CLIENT_DEPENDENCY_SOURCE",
					`Invalid prepared sources for dependency "${alias ?? key}"`,
				);
			}
			const bytes = Object.values(source.files).reduce(
				(sum, contents) => sum + utf8ByteLength(contents),
				0,
			);
			if (bytes > PLUGIN_DEPENDENCY_LIMITS.sourceBytes) {
				return yield* clientPluginEntryFailure(
					"client",
					"RYOT_CLIENT_DEPENDENCY_SIZE",
					`Dependency "${alias}" source exceeds ${PLUGIN_DEPENDENCY_LIMITS.sourceBytes} bytes`,
				);
			}
			totalBytes += bytes;
		}
		if (totalBytes > PLUGIN_DEPENDENCY_LIMITS.totalSourceBytes) {
			return yield* clientPluginEntryFailure(
				"client",
				"RYOT_CLIENT_DEPENDENCY_SIZE",
				`Dependency sources exceed ${PLUGIN_DEPENDENCY_LIMITS.totalSourceBytes} bytes`,
			);
		}
		const staged = dependencySourceLayout(aliases, packages);
		return {
			entry: "client",
			files: input.files,
			referenceFiles: staged.files,
			validationSource: packageValidationSource(input.publicExports),
			typeAliases: {
				...Object.fromEntries(
					sortBy(Object.entries(input.publicExports), ([name]) => name).map(
						([, declaration], index) => [
							`@ryot-internal/package-export-${index}`,
							declaration.entry,
						],
					),
				),
				...staged.paths,
			},
			pluginDependencies: Object.fromEntries(
				Object.entries(aliases).map(([alias, reference]): [string, PlannedPluginDependency] => [
					alias,
					{
						reference,
						exportNames: new Set(
							Object.keys(packages[dependencySourceKey(reference)]?.exports ?? {}),
						),
					},
				]),
			),
		};
	});

export const sourceAssetEntries = (files: Readonly<Record<string, Uint8Array>>) =>
	Object.entries(files).filter(
		([path]) => isClientSourcePath(path) && pluginClientAssetMimeType(path) !== undefined,
	);
