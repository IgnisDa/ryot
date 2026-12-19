import { expect } from "bun:test";

import { EntityId, UserId } from "@ryot-io/contract/schema/brands";
import { testPluginPackageId } from "@ryot-io/contract/testing";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Effect, Layer } from "effect";

import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import { DatabaseSession } from "#platform/db/session";
import { entity, hiddenEntity } from "#schema/tables/combined";

import { PublishingRepository } from "./repository";

layer(PublishingRepository.layer.pipe(Layer.provideMerge(revisionDatabaseLayer)))((test) => {
	test.effect(
		"invalidates approval on property edits, changes to numeric meaning and restrictions",
		() =>
			Effect.gen(function* () {
				const owner = UserId.make("owner");
				const id = EntityId.make("subject");
				const packageId = testPluginPackageId();
				const install = (description: string) => {
					const input = revisionPackage("example", description, "entry", packageId);
					return installRevisionPackage(
						{
							...input,
							manifest: {
								...input.manifest,
								entitySchemas: Array.from(input.manifest.entitySchemas, (schema) => ({
									...schema,
									propertiesSchema: {
										fields: {
											amount: { description, type: "number", label: { key: "test.amount" } },
										},
									},
								})),
							},
						},
						owner,
					);
				};
				const { pluginId } = yield* install("minutes");
				const db = yield* DatabaseSession;
				const repository = yield* PublishingRepository;
				const evidence = repository.evidence(owner, { id, kind: "item" });
				yield* db.run((q) =>
					q
						.insert(entity)
						.values({
							id,
							userId: owner,
							name: "Entry",
							entitySchemaSlug: "entry",
							properties: { amount: 12 },
							entitySchemaPluginId: pluginId,
						}),
				);
				const original = yield* evidence;
				expect(yield* evidence).toEqual(original);
				yield* db.run((q) =>
					q
						.update(entity)
						.set({ properties: { amount: 15 } })
						.where(eq(entity.id, id)),
				);
				const edited = yield* evidence;
				expect(edited).not.toEqual(original);
				expect((yield* install("seconds")).pluginId).toEqual(pluginId);
				const changed = yield* evidence;
				expect(changed).not.toEqual(edited);
				yield* db.run((q) =>
					q.insert(hiddenEntity).values({ entityId: id, userId: owner, entityName: "Entry" }),
				);
				expect(yield* evidence).not.toEqual(changed);
			}),
		testTimeout,
	);
});
