import type { PluginPackageReference } from "@ryot-io/contract/modules/plugins/references";
import { isPluginSharedSource } from "@ryot-io/contract/modules/plugins/shared-file-policy";
import {
	isPluginClientTextSource,
	pluginClientAssetMimeType,
	pluginClientFileExtension,
} from "@ryot-io/plugin-client-contract";
import {
	CATALOG_MESSAGES_MODULE,
	catalogMessagesModule,
} from "@ryot-io/plugin-kit/messages-module";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { canonicalRelativePosixPathIssue } from "@ryot-io/ts-utils/path";
import { Effect, Result } from "effect";

import { clientPluginEntryFailure, type PluginClientCompilerFailure } from "./diagnostics";
import { packageValidationSource } from "./generated-source";
import type { PluginClientCompilerPackageInput } from "./input";

const CLIENT_SOURCE_ROOT = "client/";
const SHARED_SOURCE_ROOT = "shared/";
const PUBLIC_EXPORT_NAME = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const DEPENDENCY_SOURCE_ROOT = "__dependencies";
const TYPESCRIPT_SOURCE = /\.tsx?$/;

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

type DependencySource = NonNullable<PluginClientCompilerPackageInput["dependencySources"]>[string];

interface ClientCompilationPlan {
	readonly entry: string;
	readonly validationSource: string;
	readonly files: Readonly<Record<string, Uint8Array>>;
	readonly typeAliases: Readonly<Record<string, string>>;
	readonly referenceFiles: Readonly<Record<string, string>>;
	/** The bytes each dependency package stages, by the first alias that names it. */
	readonly dependencyBytes: Readonly<Record<string, number>>;
	readonly pluginDependencies: Readonly<Record<string, PlannedPluginDependency>>;
}

const isDependencyTypeSource = (path: string) =>
	canonicalRelativePosixPathIssue(path) === null &&
	(isClientSourcePath(path) || isSharedSourcePath(path)) &&
	TYPESCRIPT_SOURCE.test(path) &&
	path !== CATALOG_MESSAGES_MODULE;

const encoder = new TextEncoder();

/** Stages a dependency's TypeScript sources and catalog module under `root`, counting their bytes. */
const stageDependency = (root: string, source: DependencySource) => {
	const decoder = new TextDecoder();
	const referenceFiles: Record<string, string> = {};
	let bytes = 0;
	for (const [path, contents] of Object.entries(source.files)) {
		if (isDependencyTypeSource(path)) {
			referenceFiles[`${root}/${path}`] = decoder.decode(contents);
			bytes += contents.byteLength;
		}
	}
	const catalogModule = catalogMessagesModule(source.catalog);
	if (Result.isSuccess(catalogModule)) {
		referenceFiles[`${root}/${CATALOG_MESSAGES_MODULE}`] = catalogModule.success;
		bytes += encoder.encode(catalogModule.success).byteLength;
	}
	return { bytes, referenceFiles };
};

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
		const pluginDependencies: Record<string, PlannedPluginDependency> = {};
		const referenceFiles: Record<string, string> = {};
		const typeAliases: Record<string, string> = Object.fromEntries(
			sortBy(Object.entries(input.publicExports), ([name]) => name).map(
				([, declaration], index) => [`@ryot-internal/package-export-${index}`, declaration.entry],
			),
		);
		const stagedRoots = new Map<string, string>();
		const dependencyBytes: Record<string, number> = {};
		for (const [alias, reference] of Object.entries(input.pluginDependencies ?? {})) {
			const source = input.dependencySources?.[alias];
			pluginDependencies[alias] = {
				reference,
				exportNames: new Set(Object.keys(source?.exports ?? {})),
			};
			if (source === undefined) {
				continue;
			}
			const packageKey = `${reference.scope}:${reference.packageId}`;
			let root = stagedRoots.get(packageKey);
			if (root === undefined) {
				root = `${DEPENDENCY_SOURCE_ROOT}/${alias}`;
				stagedRoots.set(packageKey, root);
				const staged = stageDependency(root, source);
				Object.assign(referenceFiles, staged.referenceFiles);
				dependencyBytes[alias] = staged.bytes;
			}
			for (const [name, { entry }] of Object.entries(source.exports)) {
				if (canonicalRelativePosixPathIssue(entry) === null) {
					typeAliases[`@ryot-io/plugins/${alias}/${name}`] = `${root}/${entry}`;
				}
			}
		}
		return {
			typeAliases,
			referenceFiles,
			dependencyBytes,
			entry: "client",
			files: input.files,
			pluginDependencies,
			validationSource: packageValidationSource(input.publicExports),
		};
	});

export const sourceAssetEntries = (files: Readonly<Record<string, Uint8Array>>) =>
	Object.entries(files).filter(
		([path]) => isClientSourcePath(path) && pluginClientAssetMimeType(path) !== undefined,
	);
