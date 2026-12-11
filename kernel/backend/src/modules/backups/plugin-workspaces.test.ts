import { expect } from "bun:test";

import { pluginPackageKey } from "@ryot-io/contract/modules/plugins/references";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { defaultUserPreferences } from "@ryot-io/contract/schema/user-preferences";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Stream } from "effect";

import type { ValidatedArchiveBinary } from "./archive/archive";
import { archiveError } from "./archive/error";
import type { ArchivePluginWorkspace } from "./archive/schemas";
import type { ArchiveMetadata } from "./archive/sections";
import { readArchivedWorkspace } from "./plugin-workspaces";

const packageId = PluginPackageId.make("owner/tracker");
const packageKey = pluginPackageKey({ packageId, scope: "user" });
const manifest = new TextEncoder().encode("export default {};\n");
const sha256 = sha256Hex(manifest);

const blob = (contents: Uint8Array): ValidatedArchiveBinary => ({
	sha256,
	filePath: "",
	path: `blobs/${sha256}`,
	size: manifest.byteLength,
	stream: Stream.make(contents),
	contentType: "application/octet-stream",
});

const metadata = (sources: ReadonlyArray<string>): ArchiveMetadata => ({
	installations: [],
	profile: {
		image: null,
		name: "Owner",
		pluginPublisher: "owner",
		preferences: defaultUserPreferences,
	},
	privatePlugins: sources.map((key) => ({
		key,
		packageId,
		catalogs: {},
		version: "1.0.0",
		compiledScripts: [],
		contentHash: "0".repeat(64),
		manifest: fixtureManifest(packageId),
		source: { "manifest/plugin.ts": manifest },
		recordedManifest: fixtureManifest(packageId),
	})),
});

const drafted = (
	files: ArchivePluginWorkspace["files"],
	key = packageKey,
): ArchivePluginWorkspace => ({ files, packageKey: key, origin: "assistant" });

const manifestFile = { sha256, size: manifest.byteLength, path: "manifest/plugin.ts" };

it.effect(
	"reads a draft's files from their blobs and an unchanged draft from its plugin's source",
	() =>
		Effect.gen(function* () {
			const blobs = new Map([[sha256, blob(manifest)]]);
			expect(yield* readArchivedWorkspace(drafted([manifestFile]), metadata([]), blobs)).toEqual({
				packageId,
				origin: "assistant",
				tree: { "manifest/plugin.ts": manifest },
			});
			expect(
				yield* readArchivedWorkspace(drafted("active-source"), metadata([packageKey]), new Map()),
			).toEqual({ packageId, origin: "assistant", tree: { "manifest/plugin.ts": manifest } });
		}),
	testTimeout,
);

const invalid = (message: string) =>
	archiveError("invalid_entry", message, "plugin-workspaces.ndjson");

it.effect(
	"refuses workspaces whose identity, source or files the archive cannot vouch for",
	() =>
		Effect.gen(function* () {
			const blobs = new Map([[sha256, blob(manifest)]]);
			assertExitFails(
				yield* Effect.exit(
					readArchivedWorkspace(
						drafted([manifestFile], pluginPackageKey({ packageId, scope: "system" })),
						metadata([]),
						blobs,
					),
				),
				invalid("Backup plugin workspace identity is invalid"),
			);
			assertExitFails(
				yield* Effect.exit(
					readArchivedWorkspace(
						drafted([manifestFile], `[ "user", "${packageId}" ]`),
						metadata([]),
						blobs,
					),
				),
				invalid("Backup plugin workspace identity is invalid"),
			);
			assertExitFails(
				yield* Effect.exit(readArchivedWorkspace(drafted("active-source"), metadata([]), blobs)),
				invalid("Backup plugin workspace source is unavailable"),
			);
			assertExitFails(
				yield* Effect.exit(readArchivedWorkspace(drafted([manifestFile]), metadata([]), new Map())),
				invalid("Backup plugin workspace file is missing"),
			);
			assertExitFails(
				yield* Effect.exit(
					readArchivedWorkspace(
						drafted([{ ...manifestFile, path: "../escape.ts" }]),
						metadata([]),
						blobs,
					),
				),
				invalid("Backup plugin workspace source is invalid"),
			);
			const corrupt = manifest.slice();
			corrupt[0] = 0;
			assertExitFails(
				yield* Effect.exit(
					readArchivedWorkspace(
						drafted([manifestFile]),
						metadata([]),
						new Map([[sha256, blob(corrupt)]]),
					),
				),
				archiveError("checksum_mismatch", "Backup binary checksum mismatch", `blobs/${sha256}`),
			);
		}),
	testTimeout,
);
