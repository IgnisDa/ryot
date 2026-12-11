import { pluginPackageKey } from "@ryot-io/contract/modules/plugins/references";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import {
	PLUGIN_SOURCE_LIMITS,
	type PluginSourceTree,
	pluginSourceTreeIssues,
} from "@ryot-io/plugin-archive/source";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Effect, Schema, Stream } from "effect";

import type { ValidatedArchiveBinary } from "./archive/archive";
import { archiveError } from "./archive/error";
import type { ArchivePluginWorkspace } from "./archive/schemas";
import type { ArchiveMetadata } from "./archive/sections";

const path = "plugin-workspaces.ndjson";

const UserPackageKey = Schema.fromJsonString(
	Schema.Tuple([Schema.Literal("user"), PluginPackageId]),
);

const invalid = (message: string) => archiveError("invalid_entry", message, path);

const readFile = Effect.fn(function* (
	file: Extract<ArchivePluginWorkspace["files"], ReadonlyArray<unknown>>[number],
	blobs: ReadonlyMap<string, ValidatedArchiveBinary>,
) {
	const blob = blobs.get(file.sha256);
	if (!blob || blob.size !== file.size) {
		return yield* invalid("Backup plugin workspace file is missing");
	}
	const contents = new Uint8Array(file.size);
	let offset = 0;
	yield* Stream.runForEach(blob.stream, (chunk) =>
		offset + chunk.byteLength > contents.byteLength
			? Effect.fail(archiveError("checksum_mismatch", "Backup binary size mismatch", blob.path))
			: Effect.sync(() => {
					contents.set(chunk, offset);
					offset += chunk.byteLength;
				}),
	);
	if (offset !== file.size || sha256Hex(contents) !== file.sha256) {
		return yield* archiveError("checksum_mismatch", "Backup binary checksum mismatch", blob.path);
	}
	return contents;
});

/**
 * An archived workspace's plugin package, origin and draft files: its files' blobs, or the source of
 * the private plugin the archive restores when the draft is that source.
 */
export const readArchivedWorkspace = Effect.fn(function* (
	workspace: ArchivePluginWorkspace,
	metadata: ArchiveMetadata,
	blobs: ReadonlyMap<string, ValidatedArchiveBinary>,
) {
	const [, packageId] = yield* Schema.decodeEffect(UserPackageKey)(workspace.packageKey).pipe(
		Effect.mapError(() => invalid("Backup plugin workspace identity is invalid")),
	);
	if (workspace.packageKey !== pluginPackageKey({ packageId, scope: "user" })) {
		return yield* invalid("Backup plugin workspace identity is invalid");
	}
	const { files, origin } = workspace;
	if (files === "active-source") {
		const plugin = metadata.privatePlugins.find(({ key }) => key === workspace.packageKey);
		if (!plugin) {
			return yield* invalid("Backup plugin workspace source is unavailable");
		}
		return { origin, packageId, tree: plugin.source };
	}
	if (
		files.length > PLUGIN_SOURCE_LIMITS.maxFiles ||
		files.reduce((total, file) => total + file.size, 0) > PLUGIN_SOURCE_LIMITS.maxTotalBytes
	) {
		return yield* invalid("Backup plugin workspace source is invalid");
	}
	const tree: Record<string, Uint8Array> = {};
	for (const file of files) {
		if (Object.hasOwn(tree, file.path)) {
			return yield* invalid("Backup plugin workspace source is invalid");
		}
		tree[file.path] = yield* readFile(file, blobs);
	}
	if (pluginSourceTreeIssues(tree).length > 0) {
		return yield* invalid("Backup plugin workspace source is invalid");
	}
	const source: PluginSourceTree = tree;
	return { origin, packageId, tree: source };
});
