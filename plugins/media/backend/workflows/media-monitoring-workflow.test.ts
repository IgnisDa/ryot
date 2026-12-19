import { expect } from "bun:test";

import { driveWorkflowReplay } from "@ryot-io/plugin-backend-sdk/testing";
import type { WorkflowReplayEnvelope } from "@ryot-io/plugin-backend-sdk/workflow/protocol";
import type { JsonValue } from "@ryot-io/plugin-kit/schema";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import workflow from "./media-monitoring-sweep.sandbox";

const target = (index: number) => ({
	entitySchemaSlug: "movie",
	entityId: `entity-${index}`,
	externalId: `external-${index}`,
	providerId: `provider-${index}`,
});

type DurableRequest = WorkflowReplayEnvelope["requests"][number];
type ChildRequest = Extract<DurableRequest, { readonly kind: "child" }>;
type ActivityRequest = Extract<DurableRequest, { readonly kind: "activity" }>;

const RefreshInput = Schema.Struct({
	mode: Schema.Literal("refresh"),
	reportFailures: Schema.Literal(true),
	items: Schema.Array(
		Schema.Struct({
			externalId: Schema.String,
			providerId: Schema.String,
			entitySchemaSlug: Schema.String,
		}),
	),
});

it.live(
	"keeps refreshing later pages and counts failed targets across checkpoints",
	() =>
		Effect.gen(function* () {
			const pages = [
				Array.from({ length: 100 }, (_, index) => target(index)),
				Array.from({ length: 100 }, (_, index) => target(index + 100)),
				Array.from({ length: 5 }, (_, index) => target(index + 200)),
			];
			const requests: DurableRequest[] = [];
			const result = yield* driveWorkflowReplay(workflow.run, {}, (request): JsonValue => {
				requests.push(request);
				if (request.kind === "activity") {
					const pageIndex = Number(request.name.slice("targets-".length));
					return {
						items: pages[pageIndex] ?? [],
						nextCursor: pageIndex < pages.length - 1 ? `cursor-${pageIndex}` : null,
					};
				}
				return { failedCount: request.name === "refresh-0" ? 1 : 0 };
			});
			assert(result.state === "completed");
			expect(result.output).toEqual({ batchCount: 3, failedCount: 1, targetCount: 205 });
			const activities = requests.filter(
				(request): request is ActivityRequest => request.kind === "activity",
			);
			expect(activities.map(({ args, name }) => ({ name, input: args.input }))).toEqual([
				{ name: "targets-0", input: { limit: 100 } },
				{ name: "targets-1", input: { limit: 100, after: "cursor-0" } },
				{ name: "targets-2", input: { limit: 100, after: "cursor-1" } },
			]);
			const children = requests.filter(
				(request): request is ChildRequest => request.kind === "child",
			);
			expect(children.map(({ name }) => name)).toEqual(["refresh-0", "refresh-1", "refresh-2"]);
			expect(children.map(({ args }) => args.workflowSlug)).toEqual([
				"kernel:provider-entity-population",
				"kernel:provider-entity-population",
				"kernel:provider-entity-population",
			]);
			const refreshInputs = yield* Effect.forEach(children, ({ args }) =>
				Schema.decodeUnknownEffect(RefreshInput)(args.input),
			);
			expect(refreshInputs.map(({ items }) => items.length)).toEqual([100, 100, 5]);
			expect(requests.map(({ kind, name }) => `${kind}:${name}`)).toEqual([
				"activity:targets-0",
				"child:refresh-0",
				"activity:targets-1",
				"child:refresh-1",
				"activity:targets-2",
				"child:refresh-2",
			]);

			const firstRefresh = refreshInputs[0];
			assert(firstRefresh);
			expect(firstRefresh.mode).toBe("refresh");
			expect(firstRefresh.items[0]).toEqual({
				externalId: "external-0",
				providerId: "provider-0",
				entitySchemaSlug: "movie",
			});
		}),
	testTimeout,
);

it.live(
	"ends on an empty page and does not request an empty continuation",
	() =>
		Effect.gen(function* () {
			const empty = yield* driveWorkflowReplay(workflow.run, {}, () => ({
				items: [],
				nextCursor: null,
			}));
			assert(empty.state === "completed");
			expect(empty.output).toEqual({ batchCount: 0, failedCount: 0, targetCount: 0 });
			expect(empty.requests.map(({ kind, name }) => `${kind}:${name}`)).toEqual([
				"activity:targets-0",
			]);

			const invalid = yield* driveWorkflowReplay(workflow.run, {}, (request): JsonValue =>
				request.kind === "activity" ? { nextCursor: "", items: [target(0)] } : { failedCount: 0 },
			);
			assert(invalid.state === "completed");
			expect(invalid.output).toEqual({ batchCount: 1, failedCount: 0, targetCount: 1 });
			expect(invalid.requests.map(({ kind, name }) => `${kind}:${name}`)).toEqual([
				"activity:targets-0",
				"child:refresh-0",
			]);
		}),
	testTimeout,
);
