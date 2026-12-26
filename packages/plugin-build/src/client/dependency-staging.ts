import type { PluginPackageReference } from "@ryot-io/contract/modules/plugins/references";
import type { CompiledCatalog } from "@ryot-io/i18n/catalog";
import { pluginSourcePathIssue } from "@ryot-io/plugin-archive/source";
import {
	CATALOG_MESSAGES_MODULE,
	catalogMessagesModule,
} from "@ryot-io/plugin-kit/messages-module";
import { utf8ByteLength } from "@ryot-io/ts-utils/bytes";
import { decodeExecutableText } from "@ryot-io/ts-utils/executable-text";
import { Result } from "effect";

import type { PluginDependencySource } from "../ports";
import type { PreparedDependencySource } from "./input";

const DEPENDENCY_SOURCE_ROOT = "__dependencies";
const TYPESCRIPT_SOURCE = /\.tsx?$/;

export const dependencySourceKey = ({ scope, packageId }: PluginPackageReference) =>
	`${scope}/${packageId}`;

export const isDependencySourcePath = (path: string) =>
	(path.startsWith("client/") || path.startsWith("shared/")) &&
	TYPESCRIPT_SOURCE.test(path) &&
	pluginSourcePathIssue(path) === null;

export const stageDependencySource = (source: PluginDependencySource, catalog: CompiledCatalog) => {
	const module = catalogMessagesModule(catalog);
	if (Result.isFailure(module)) {
		return Result.fail("catalog");
	}
	const files: Record<string, string> = { [CATALOG_MESSAGES_MODULE]: module.success };
	let bytes = utf8ByteLength(module.success);
	for (const [path, contents] of Object.entries(source.files)) {
		if (isDependencySourcePath(path)) {
			try {
				files[path] = decodeExecutableText(contents);
			} catch {
				return Result.fail("source");
			}
			bytes += contents.byteLength;
		}
	}
	const exports = Object.fromEntries(
		Object.entries(source.exports)
			.filter(([, { entry }]) => isDependencySourcePath(entry) && entry.startsWith("client/"))
			.map(([name, { entry }]) => [name, entry]),
	);
	const prepared: PreparedDependencySource = { files, exports };
	return Result.succeed({ bytes, prepared });
};

export const dependencySourceLayout = (
	aliases: Readonly<Record<string, PluginPackageReference>>,
	packages: Readonly<Record<string, PreparedDependencySource>>,
) => {
	const files: Record<string, string> = {};
	const paths: Record<string, string> = {};
	for (const [key, source] of Object.entries(packages)) {
		for (const [path, contents] of Object.entries(source.files)) {
			files[`${DEPENDENCY_SOURCE_ROOT}/${key}/${path}`] = contents;
		}
	}
	for (const [alias, reference] of Object.entries(aliases)) {
		const key = dependencySourceKey(reference);
		for (const [name, entry] of Object.entries(packages[key]?.exports ?? {})) {
			paths[`@ryot-io/plugins/${alias}/${name}`] = `${DEPENDENCY_SOURCE_ROOT}/${key}/${entry}`;
		}
	}
	return { files, paths };
};
