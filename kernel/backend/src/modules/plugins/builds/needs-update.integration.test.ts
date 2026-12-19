import { expect } from "bun:test";

import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Effect } from "effect";

import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { pluginNeedsUpdate } from "./rebuild-queue";

const needsUpdate = Effect.fn(function* (pluginId: string) {
	const session = yield* DatabaseSession;
	const [row] = yield* session.run((db) =>
		db
			.select({ needsUpdate: pluginNeedsUpdate("plugin") })
			.from(tables.plugin)
			.where(eq(tables.plugin.id, pluginId)),
	);
	return row?.needsUpdate;
});

const isFold = (slug: string) => slug === "reader.task";

layer(revisionDatabaseLayer)("plugin needs update", (it) => {
	it.effect(
		"counts a hook on a schema its dependency no longer declares",
		() =>
			Effect.gen(function* () {
				const library = revisionPackage("library", "v1", "book");
				const dependency = {
					scope: "system",
					packageId: library.manifest.metadata.packageId,
				} as const;
				const reader = revisionPackage("reader");
				const [hook] = reader.manifest.hooks;
				assert(hook);
				const manifest: PluginManifest = {
					...reader.manifest,
					dependencies: { library: dependency },
					hooks: [
						...reader.manifest.hooks,
						{
							stage: "after",
							name: "Library books",
							slug: "reader.library",
							executionScope: "user",
							scriptSlug: hook.scriptSlug,
							targets: [
								{
									resource: "entity",
									operation: "create",
									entitySchemaSlug: "book",
									owner: { kind: "package", ...dependency },
								},
							],
						},
					],
				};
				yield* installRevisionPackage(library);
				const installed = yield* installRevisionPackage({
					...reader,
					manifest,
					recordedManifest: manifest,
				});
				expect(yield* needsUpdate(installed.pluginId)).toBe(false);

				yield* installRevisionPackage(
					revisionPackage("library", "v2", "magazine", dependency.packageId),
				);
				expect(yield* needsUpdate(installed.pluginId)).toBe(true);
			}),
		testTimeout,
	);

	it.effect(
		"counts a fold reading a property its dependency no longer declares",
		() =>
			Effect.gen(function* () {
				const library = revisionPackage("library", "v1", "book");
				const dependency = {
					scope: "system",
					packageId: library.manifest.metadata.packageId,
				} as const;
				const owner = { kind: "package", ...dependency } as const;
				const reader = revisionPackage("reader");
				const manifest: PluginManifest = {
					...reader.manifest,
					dependencies: { library: dependency },
					scripts: reader.manifest.scripts.map((script) =>
						isFold(script.slug) ? Object.assign({}, script, { kind: "fold" as const }) : script,
					),
					folds: [
						{
							scriptSlug: "reader.task",
							subject: { owner, entitySchemaSlug: "book" },
							events: [{ owner, eventSchemaSlug: "changed" }],
							entityProperties: [{ owner, properties: ["kind"], entitySchemaSlug: "book" }],
						},
					],
				};
				yield* installRevisionPackage(library);
				const installed = yield* installRevisionPackage({
					...reader,
					manifest,
					recordedManifest: manifest,
					scripts: reader.scripts.map((script) =>
						isFold(script.slug)
							? Object.assign({}, script, {
									metadata: { ...script.metadata, kind: "fold" as const },
								})
							: script,
					),
				});
				expect(yield* needsUpdate(installed.pluginId)).toBe(false);

				const next = revisionPackage("library", "v2", "book", dependency.packageId);
				const [book] = next.manifest.entitySchemas;
				assert(book);
				const { kind: _kind, ...fields } = book.propertiesSchema.fields;
				const withoutKind: PluginManifest = {
					...next.manifest,
					entitySchemas: [{ ...book, propertiesSchema: { ...book.propertiesSchema, fields } }],
				};
				yield* installRevisionPackage({
					...next,
					manifest: withoutKind,
					recordedManifest: withoutKind,
				});
				expect(yield* needsUpdate(installed.pluginId)).toBe(true);
			}),
		testTimeout,
	);
});
