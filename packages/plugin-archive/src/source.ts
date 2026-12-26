import { isPluginSourceFile } from "@ryot-io/plugin-client-contract";
import {
	CATALOG_MESSAGES_DIRECTORY,
	CATALOG_MESSAGES_MODULE,
} from "@ryot-io/plugin-kit/messages-module";
import { utf8ByteLength } from "@ryot-io/ts-utils/bytes";
import { canonicalByteFileSetHash } from "@ryot-io/ts-utils/crypto";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { canonicalRelativePosixPathIssue } from "@ryot-io/ts-utils/path";

/** A plugin's authoring source: canonical relative POSIX paths to file bytes. */
export type PluginSourceTree = Readonly<Record<string, Uint8Array>>;

export const PLUGIN_SOURCE_MANIFEST_ENTRY = "manifest/plugin.ts";

export const PLUGIN_SOURCE_ROOTS = ["manifest", "backend", "shared", "client"] as const;

export const PLUGIN_SOURCE_LIMITS = {
	maxFiles: 2048,
	maxPathBytes: 256,
	maxFileBytes: 1024 * 1024,
	maxTotalBytes: 16 * 1024 * 1024,
} as const;

export type PluginSourceIssue = {
	readonly path?: string;
	readonly message: string;
	readonly code: PluginSourceIssueCode;
};

export type PluginSourceIssueCode =
	| "source-path-invalid"
	| "source-bytes-exceeded"
	| "source-file-bytes-exceeded"
	| "source-file-count-exceeded";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/** Whether `path` is a test, test support, fixture or generated file, which sources leave out. */
export const isExcludedPluginSourcePath = (path: string) => {
	const segments = path.split("/");
	const name = segments.at(-1) ?? "";
	return (
		path === CATALOG_MESSAGES_MODULE ||
		name.includes(".test.") ||
		name.includes(".test-support.") ||
		segments.slice(0, -1).some((segment) => segment === "fixtures" || segment === "test-fixtures")
	);
};

const hasControlCharacter = (path: string) => {
	for (let index = 0; index < path.length; index += 1) {
		const code = path.charCodeAt(index);
		if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
			return true;
		}
	}
	return false;
};

const isCatalogSourcePath = (path: string) =>
	path.startsWith(`${CATALOG_MESSAGES_DIRECTORY}/`) &&
	path.endsWith(".json") &&
	!path.slice(CATALOG_MESSAGES_DIRECTORY.length + 1).includes("/");

/** Whether `path` names a TypeScript source of the `manifest/` region. */
export const isPluginManifestSource = (path: string) =>
	path.startsWith("manifest/") && path.endsWith(".ts");

/** Why `path` cannot name a file of a plugin's source tree, or null when it can. */
export const pluginSourcePathIssue = (path: string) => {
	const canonical = canonicalRelativePosixPathIssue(path);
	if (canonical !== null) {
		return `${path} ${canonical}`;
	}
	if (decoder.decode(encoder.encode(path)) !== path) {
		return `${path} is not valid UTF-8`;
	}
	if (hasControlCharacter(path)) {
		return `${JSON.stringify(path)} contains a control character`;
	}
	if (utf8ByteLength(path) > PLUGIN_SOURCE_LIMITS.maxPathBytes) {
		return `${path} is longer than ${PLUGIN_SOURCE_LIMITS.maxPathBytes} bytes`;
	}
	if (isExcludedPluginSourcePath(path)) {
		return `${path} is a test, fixture or generated file`;
	}
	return isPluginManifestSource(path) || isCatalogSourcePath(path) || isPluginSourceFile(path)
		? null
		: `${path} is not a manifest, backend, shared, client or message catalog source`;
};

/** Every path and size limit `tree` breaks; empty when it is a valid source tree. */
export const pluginSourceTreeIssues = (
	tree: PluginSourceTree,
): ReadonlyArray<PluginSourceIssue> => {
	const issues: PluginSourceIssue[] = [];
	const paths = Object.keys(tree).sort(compareCodeUnits);
	if (paths.length > PLUGIN_SOURCE_LIMITS.maxFiles) {
		issues.push({
			code: "source-file-count-exceeded",
			message: `The source has more than ${PLUGIN_SOURCE_LIMITS.maxFiles} files`,
		});
	}
	let totalBytes = 0;
	for (const path of paths) {
		const pathIssue = pluginSourcePathIssue(path);
		if (pathIssue !== null) {
			issues.push({ path, message: pathIssue, code: "source-path-invalid" });
		}
		const bytes = tree[path]?.byteLength ?? 0;
		if (bytes > PLUGIN_SOURCE_LIMITS.maxFileBytes) {
			issues.push({
				path,
				code: "source-file-bytes-exceeded",
				message: `${path} is larger than ${PLUGIN_SOURCE_LIMITS.maxFileBytes} bytes`,
			});
		}
		totalBytes += bytes;
	}
	if (totalBytes > PLUGIN_SOURCE_LIMITS.maxTotalBytes) {
		issues.push({
			code: "source-bytes-exceeded",
			message: `The source is larger than ${PLUGIN_SOURCE_LIMITS.maxTotalBytes} bytes`,
		});
	}
	return issues;
};

/** The canonical hash of a source tree's paths and bytes. */
export const pluginSourceHash = (tree: PluginSourceTree) =>
	canonicalByteFileSetHash(Object.entries(tree).map(([path, contents]) => ({ path, contents })));
