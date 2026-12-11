import { expect } from "bun:test";

import { testPluginPackageId } from "@ryot-io/contract/testing";
import { pluginSourceHash } from "@ryot-io/plugin-archive/source";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { asc, eq, sql } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { PluginRepository } from "../packages/repository";
import { revisionDatabaseLayer } from "../packages/revision.test-support";
import { PluginWorkspaceRepository } from "./repository";

const text = (value: string) => new TextEncoder().encode(value);

const createWorkspace = (tree: Readonly<Record<string, Uint8Array>>) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const plugins = yield* PluginRepository;
		const workspaces = yield* PluginWorkspaceRepository;
		return yield* session.transaction(
			Effect.gen(function* () {
				const pluginId = yield* plugins.reservePrivatePlugin({
					ownerId: "owner",
					packageId: testPluginPackageId(),
				});
				assert(pluginId !== null);
				return yield* workspaces.create({ tree, pluginId, origin: "user", ownerUserId: "owner" });
			}),
		);
	});

const storedFiles = (pluginId: string) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({
					path: tables.pluginWorkspaceFile.path,
					isText: tables.pluginWorkspaceFile.isText,
					version: sql<string>`${tables.pluginWorkspaceFile}.xmin::text`,
				})
				.from(tables.pluginWorkspaceFile)
				.where(eq(tables.pluginWorkspaceFile.pluginId, pluginId))
				.orderBy(asc(tables.pluginWorkspaceFile.path)),
		),
	);

layer(PluginWorkspaceRepository.layer.pipe(Layer.provideMerge(revisionDatabaseLayer)))(
	"plugin workspace repository",
	(it) => {
		it.effect(
			"rewrites only the files a write changes and marks files that are not UTF-8",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const workspaces = yield* PluginWorkspaceRepository;
					const created = yield* createWorkspace({
						"client/icon.png": new Uint8Array([0xff, 0xfe]),
						"manifest/plugin.ts": text("export default {};\n"),
						"shared/names.ts": text("export const name = 1;\n"),
					});
					expect(created.draftRevision).toBe(1);
					const before = yield* storedFiles(created.pluginId);
					expect(before.map(({ path, isText }) => ({ path, isText }))).toEqual([
						{ isText: false, path: "client/icon.png" },
						{ isText: true, path: "manifest/plugin.ts" },
						{ isText: true, path: "shared/names.ts" },
					]);

					const next = {
						"backend/run.ts": text("export const run = 1;\n"),
						"manifest/plugin.ts": text("export default {};\n"),
						"shared/names.ts": text("export const name = 2;\n"),
					};
					const written = yield* session.transaction(
						workspaces.writeTree({
							tree: next,
							origin: "assistant",
							expectedDraftRevision: 1,
							pluginId: created.pluginId,
						}),
					);
					expect(written).toMatchObject({
						draftRevision: 2,
						origin: "assistant",
						draftSourceHash: pluginSourceHash(next),
					});
					const after = yield* storedFiles(created.pluginId);
					expect(after.map(({ path }) => path)).toEqual([
						"backend/run.ts",
						"manifest/plugin.ts",
						"shared/names.ts",
					]);
					const version = (files: typeof before, path: string) =>
						files.find((file) => file.path === path)?.version;
					expect(version(after, "manifest/plugin.ts")).toBe(version(before, "manifest/plugin.ts"));
					expect(version(after, "shared/names.ts")).not.toBe(version(before, "shared/names.ts"));
					expect(yield* workspaces.readTree(created.pluginId)).toEqual(next);
				}),
			testTimeout,
		);

		it.effect(
			"refuses writes and builds of a draft revision that has moved on",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const workspaces = yield* PluginWorkspaceRepository;
					const tree = { "manifest/plugin.ts": text("export default {};\n") };
					const created = yield* createWorkspace(tree);
					const write = workspaces.writeTree({
						tree,
						origin: "assistant",
						expectedDraftRevision: 1,
						pluginId: created.pluginId,
					});
					expect(yield* session.transaction(write)).not.toBeNull();
					expect(yield* session.transaction(write)).toBeNull();

					const diagnostics = [
						{ code: "syntax", phase: "compile", severity: "error", message: "Unexpected" },
					] as const;
					const record = (draftRevision: number) =>
						session.transaction(
							workspaces.recordBuild({
								draftRevision,
								pluginId: created.pluginId,
								build: { diagnostics, status: "failed" },
							}),
						);
					expect(yield* record(1)).toBe(false);
					expect(yield* record(2)).toBe(true);
					expect(
						yield* workspaces.find({ ownerUserId: "owner", pluginId: created.pluginId }),
					).toMatchObject({
						builtRevisionId: null,
						builtDraftRevision: null,
						lastBuild: { diagnostics, draftRevision: 2, status: "failed" },
					});
					expect(
						yield* workspaces.find({ ownerUserId: "recipient", pluginId: created.pluginId }),
					).toBeNull();
				}),
			testTimeout,
		);
	},
);
