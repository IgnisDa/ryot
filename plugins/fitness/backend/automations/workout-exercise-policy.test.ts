import { expect } from "bun:test";

import { automationPolicyInputSchema } from "@ryot-io/plugin-backend-sdk/automation";
import { defineSandboxTestHost } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import definition from "./workout-exercise-policy.sandbox";

const { manifest } = definition;

const now = "2026-10-01T10:00:00.000Z";
const properties = {
	targets: [],
	equipment: [],
	occurrenceKey: 0,
	exerciseOrder: 0,
	exerciseKind: "reps",
};
const input = (
	operation: "create" | "update",
	changes: Record<string, unknown> = {},
	exerciseCreated = false,
) => {
	const draft = {
		occurredAt: now,
		entityId: "exercise",
		sessionEntityId: "workout",
		entitySchemaSlug: "exercise",
		eventSchemaPluginId: "fitness",
		entitySchemaPluginId: "fitness",
		eventSchemaSlug: "workout-exercise",
		properties: { ...properties, ...changes },
	};
	return Schema.decodeUnknownEffect(automationPolicyInputSchema)({
		automation: {
			occurredAt: now,
			executionUserId: "user",
			hookSlug: "fitness.workout-exercise",
			causation: {
				depth: 0,
				source: "api",
				parentRunId: null,
				lane: "interactive",
				parentTriggerId: null,
				executionId: "execution",
				rootExecutionId: "execution",
				initiator: { id: "user", kind: "user" },
			},
			payload: {
				draft,
				operation,
				resource: "event",
				category: "request",
				...(operation === "update"
					? {
							changedProperties: Object.keys(changes),
							before: { ...draft, properties, createdAt: now, updatedAt: now, id: "occurrence" },
						}
					: {}),
			},
			references: {
				workout: {
					created: false,
					entitySchemaSlug: "workout",
					properties: { startedAt: now },
					entitySchemaPluginId: "fitness",
				},
				exercise: {
					created: exerciseCreated,
					entitySchemaSlug: "exercise",
					properties: { kind: "reps" },
					entitySchemaPluginId: "fitness",
				},
			},
		},
	}).pipe(
		Effect.orDie,
		Effect.map(({ automation: { payload, ...automation } }) => ({
			automation,
			items: [{ payload, itemIdentity: "occurrence" }],
		})),
	);
};

const links = (hasMore: boolean, items: ReadonlyArray<unknown>) => ({
	items,
	pageInfo: { hasMore, limit: 100 },
});

const host = (hasMore = false, reads: Array<unknown> = []) =>
	defineSandboxTestHost(manifest, {
		executeRyotql: (document) => {
			reads.push(document);
			return Effect.succeed({
				data: Object.fromEntries(
					Object.keys(bindTestRequest(document).queries).map((key) => [
						key,
						{
							type: "rows",
							pageInfo: { limit: 100, hasMore: false, nextCursor: null },
							items: [
								{
									id: "exercise",
									equipment: links(hasMore, [{ id: "barbell", name: "Barbell" }]),
									targets: links(hasMore, [{ id: "chest", name: "Chest", role: "secondary" }]),
								},
							],
						},
					]),
				),
			});
		},
	});

it.effect(
	"captures identities and roles for every occurrence from one taxonomy read",
	() =>
		Effect.gen(function* () {
			const reads: Array<unknown> = [];
			const single = yield* input("create", { exerciseKind: "duration" });
			const [item] = single.items;
			assert(item);
			const result = yield* definition.run(
				{ ...single, items: [item, { ...item, itemIdentity: "second" }] },
				host(false, reads),
			);
			expect(reads).toHaveLength(1);
			expect(result.items[1]?.decision).toEqual(result.items[0]?.decision);
			expect(result.items[0]?.decision).toEqual({
				action: "transform",
				patch: {
					resource: "event",
					draft: {
						properties: {
							remove: [],
							set: {
								exerciseKind: "reps",
								equipment: ["barbell"],
								targets: [{ entityId: "chest", role: "secondary" }],
							},
						},
					},
				},
			});
		}),
	testTimeout,
);

it.effect(
	"allows occurrence updates without reading taxonomy",
	() =>
		Effect.gen(function* () {
			expect(
				(yield* definition.run(
					yield* input("update", { exerciseOrder: 2 }),
					defineSandboxTestHost(manifest, {}),
				)).items[0]?.decision,
			).toEqual({ action: "allow" });
		}),
	testTimeout,
);

it.effect(
	"freezes every link of an exercise whose inline read was cut, in entity order",
	() =>
		Effect.gen(function* () {
			const pages = [
				[{ id: "chest", name: "Chest", role: "primary", relationshipId: "r1" }],
				[{ id: "back", role: null, name: "Back", relationshipId: "r2" }],
				[{ id: "rack", role: null, name: "Rack", relationshipId: "r3" }],
				[{ role: null, id: "barbell", name: "Barbell", relationshipId: "r4" }],
			];
			let read = 0;
			const paged = defineSandboxTestHost(manifest, {
				executeRyotql: (document) => {
					const [key = ""] = Object.keys(bindTestRequest(document).queries);
					if (key !== "links") {
						return host(true).executeRyotql(document);
					}
					const items = pages[read] ?? [];
					read += 1;
					return Effect.succeed({
						data: {
							links: {
								items,
								type: "rows",
								pageInfo: { limit: 100, nextCursor: null, hasMore: read % 2 === 1 },
							},
						},
					});
				},
			});
			expect((yield* definition.run(yield* input("create"), paged)).items[0]?.decision).toEqual({
				action: "transform",
				patch: {
					resource: "event",
					draft: {
						properties: {
							remove: [],
							set: {
								exerciseKind: "reps",
								equipment: ["barbell", "rack"],
								targets: [
									{ role: null, entityId: "back" },
									{ role: "primary", entityId: "chest" },
								],
							},
						},
					},
				},
			});
		}),
	testTimeout,
);

const emptyTaxonomy = defineSandboxTestHost(manifest, {
	executeRyotql: (document) =>
		Effect.succeed({
			data: Object.fromEntries(
				Object.keys(bindTestRequest(document).queries).map((key) => [
					key,
					{ items: [], type: "rows", pageInfo: { limit: 100, hasMore: false, nextCursor: null } },
				]),
			),
		}),
});

it.effect(
	"freezes no links for an exercise the same change creates",
	() =>
		Effect.gen(function* () {
			expect(
				(yield* definition.run(yield* input("create", {}, true), emptyTaxonomy)).items[0]?.decision,
			).toEqual({
				action: "transform",
				patch: {
					resource: "event",
					draft: {
						properties: { remove: [], set: { targets: [], equipment: [], exerciseKind: "reps" } },
					},
				},
			});
		}),
	testTimeout,
);

it.effect(
	"rejects a stored exercise whose taxonomy it cannot read",
	() =>
		Effect.gen(function* () {
			expect(
				(yield* definition.run(yield* input("create"), emptyTaxonomy)).items[0]?.decision,
			).toMatchObject({ action: "reject" });
		}),
	testTimeout,
);
