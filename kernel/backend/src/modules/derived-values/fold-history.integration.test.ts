import { expect } from "bun:test";

import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { PluginId, PluginRevisionId, UserId } from "@ryot-io/contract/schema/brands";
import { ascending, column, field, literal, rows, table } from "@ryot-io/ryotql";
import { foldSubjectEventPredicate } from "@ryot-io/ryotql-recipes/fold-events";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { DateTime, Effect, Layer } from "effect";

import { seedKernelDefinitions } from "#modules/definitions/test-support";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import type { NormalizedPlugin } from "#modules/plugins/packages/types";
import { unavailableComputedQueriesLayer } from "#modules/ryotql/computed.test-support";
import { RyotQLEngine } from "#modules/ryotql/engine";
import { RyotQLService } from "#modules/ryotql/service";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";

const owner = UserId.make("owner");

const testLayer = Layer.merge(
	RyotQLService.layer.pipe(Layer.provide(unavailableComputedQueriesLayer)),
	RyotQLEngine.layer,
).pipe(Layer.provideMerge(revisionDatabaseLayer), Layer.provide(makeAppConfigLayer()));

const withDependencies = (
	value: NormalizedPlugin,
	dependencies: PluginManifest["dependencies"],
): NormalizedPlugin => {
	const manifest = { ...value.manifest, dependencies };
	return { ...value, manifest, recordedManifest: manifest };
};

layer(testLayer)((test) => {
	test.effect(
		"reads a dependency's events a dependent fold names through the fold history helper",
		() =>
			Effect.gen(function* () {
				yield* seedKernelDefinitions();
				const libraryPackage = revisionPackage("library", "v1", "library-item");
				const dependency = {
					scope: "system",
					packageId: libraryPackage.manifest.metadata.packageId,
				} as const;
				const library = yield* installRevisionPackage(libraryPackage);
				const reader = yield* installRevisionPackage(
					withDependencies(revisionPackage("reader", "v1", "reader-item"), { library: dependency }),
				);
				const occurredAt = DateTime.toDate(DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"));
				yield* (yield* DatabaseSession).run((db) =>
					Effect.gen(function* () {
						yield* db
							.insert(tables.entity)
							.values({
								id: "book",
								name: "Book",
								userId: owner,
								entitySchemaSlug: "library-item",
								entitySchemaPluginId: library.pluginId,
							});
						yield* db.insert(tables.event).values([
							{
								occurredAt,
								userId: owner,
								entityId: "book",
								id: "library-event",
								eventSchemaSlug: "changed",
								eventSchemaPluginId: library.pluginId,
							},
							{
								occurredAt,
								userId: owner,
								entityId: "book",
								id: "reader-event",
								eventSchemaSlug: "changed",
								eventSchemaPluginId: reader.pluginId,
							},
						]);
					}),
				);
				const event = table("event", "event");
				const libraryOwner = { kind: "package", ...dependency } as const;
				const events = [{ owner: libraryOwner, eventSchemaSlug: "changed" }];
				const response = yield* (yield* RyotQLEngine).readForUser(
					{
						userId: owner,
						accessClass: "standard",
						definitionContext: {
							pluginId: PluginId.make(reader.pluginId),
							pluginRevisionId: PluginRevisionId.make(reader.revisionId),
						},
					},
					{
						source: {
							kind: "inline",
							document: {
								queries: {
									rows: rows(event, {
										orderBy: [ascending(column(event, "id"))],
										fields: [field("id", column(event, "id"))],
										where: foldSubjectEventPredicate(event, {
											events,
											subjects: [literal("book")],
											folds: [
												{
													events,
													subject: { owner: libraryOwner, entitySchemaSlug: "library-item" },
												},
											],
										}),
									}),
								},
							},
						},
					},
				);
				const result = response.data["rows"];
				assert(result?.type === "rows");
				expect(result.items.map((row) => row["id"])).toEqual(["library-event"]);
			}),
		testTimeout,
	);
});
