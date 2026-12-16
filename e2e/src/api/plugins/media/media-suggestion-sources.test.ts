import { mediaPlugin } from "@ryot-io/media-plugin";
import { consumptionBasisFor } from "@ryot-io/media-plugin/shared/consumption";
import { randomUuid } from "@ryot-io/testing/random";
import { DateTime, Effect } from "effect";

import {
	createAuthenticatedClient,
	fakeProviderDetailsResult,
	getEntity,
	shippedPluginTestProviders,
} from "~/fixtures/kernel";
import { listEventSchemas, requireEventSchemaBySlug } from "~/fixtures/kernel/event-schemas";
import type { AttachedTestProvider } from "~/fixtures/kernel/sandbox-provider";
import {
	findMediaEntitySchema,
	seedMediaEntity,
	triggerCronAndWaitForEntity,
} from "~/fixtures/plugins/media";
import { assertCondition } from "~/support/assertions";
import { afterAll, beforeAll, describe, expect, it, runPromise } from "~/support/effect-test";
import { startIsolatedHarness } from "~/support/isolated-harness";

let provider: AttachedTestProvider;
let harness: undefined | Effect.Success<ReturnType<typeof startIsolatedHarness>>;
let target: Effect.Success<ReturnType<typeof startIsolatedHarness>>["target"];

beforeAll(() =>
	runPromise(
		Effect.gen(function* () {
			harness = yield* startIsolatedHarness("Media Suggestion Sources");
			target = harness.target;
			const media = yield* shippedPluginTestProviders(mediaPlugin.metadata.packageId, target);
			({ movie: provider } = yield* media.attach({
				movie: {
					rootEntitySchemaSlug: "movie",
					name: "Media Suggestion Sources E2E Provider",
					details: fakeProviderDetailsResult({
						name: "Suggestion Source",
						properties: { publishYear: 2026 },
					}),
				},
			}));
		}),
	),
);

afterAll(() => runPromise(harness?.stop ?? Effect.void));

describe("media suggestion sources", () => {
	it.live("fetches the full details of finished titles only", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient(target);
			const { schema } = yield* findMediaEntitySchema(client, "movie");
			const seed = (name: string) =>
				Effect.flatMap(randomUuid, (id) =>
					seedMediaEntity({
						name,
						target,
						properties: {},
						entitySchemaSlug: schema.id,
						providerId: provider.providerId,
						externalId: `suggestion-source-${id}`,
					}),
				);
			const finished = yield* seed("Finished movie");
			const unfinished = yield* seed("Unfinished movie");
			const eventSchemas = yield* listEventSchemas(client, schema.reference);
			const occurredAt = DateTime.formatIso(yield* DateTime.now);
			const sourceRun = yield* randomUuid;
			const created = yield* client.call((c) =>
				c.events.create({
					payload: [
						{
							occurredAt,
							entityId: finished.id,
							eventSchemaSlug: requireEventSchemaBySlug(eventSchemas, "complete").id,
							properties: { sourceRun, consumptionBasis: consumptionBasisFor("movie", {}) },
						},
					],
				}),
			);
			assertCondition(
				created.outcomes.every(({ status }) => status === "written"),
				"Expected the completion to save",
			);

			yield* triggerCronAndWaitForEntity({ client }, finished.id, "media-suggestion-sources");

			expect((yield* getEntity(client, finished.id)).relatedPopulationStatus.availability).toBe(
				"complete",
			);
			expect((yield* getEntity(client, unfinished.id)).populatedAt).toBeNull();
		}),
	);
});
