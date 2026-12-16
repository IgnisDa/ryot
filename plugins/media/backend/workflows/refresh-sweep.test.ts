import { expect } from "bun:test";

import { driveWorkflowReplay } from "@ryot-io/plugin-backend-sdk/testing";
import type { WorkflowReplayEnvelope } from "@ryot-io/plugin-backend-sdk/workflow/protocol";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import workflow from "./media-monitoring-sweep.sandbox";
import suggestionSourcesWorkflow from "./media-suggestion-sources-sweep.sandbox";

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
	mode: Schema.Literals(["ensure", "refresh"]),
	items: Schema.Array(
		Schema.Struct({
			externalId: Schema.String,
			providerId: Schema.String,
			entitySchemaSlug: Schema.String,
		}),
	),
});

it.live(
	"refreshes each live target page before fetching the next and counts bounded batches",
	() =>
		Effect.gen(function* () {
			const pages = [
				Array.from({ length: 100 }, (_, index) => target(index)),
				Array.from({ length: 100 }, (_, index) => target(index + 100)),
				Array.from({ length: 5 }, (_, index) => target(index + 200)),
			];
			const requests: DurableRequest[] = [];
			const result = yield* driveWorkflowReplay(workflow.run, {}, (request) => {
				requests.push(request);
				if (request.kind === "activity") {
					const pageIndex = Number(request.name.slice("targets-".length));
					return {
						items: pages[pageIndex] ?? [],
						nextCursor: pageIndex < pages.length - 1 ? `cursor-${pageIndex}` : null,
					};
				}
				return [];
			});
			assert(result.state === "completed");
			expect(result.output).toEqual({ batchCount: 3, targetCount: 205 });
			const activities = requests.filter(
				(request): request is ActivityRequest => request.kind === "activity",
			);
			expect(activities.map(({ args, name }) => ({ name, input: args.input }))).toEqual([
				{ name: "targets-0", input: { limit: 100, targets: "monitored" } },
				{ name: "targets-1", input: { limit: 100, after: "cursor-0", targets: "monitored" } },
				{ name: "targets-2", input: { limit: 100, after: "cursor-1", targets: "monitored" } },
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
			expect(empty.output).toEqual({ batchCount: 0, targetCount: 0 });
			expect(empty.requests.map(({ kind, name }) => `${kind}:${name}`)).toEqual([
				"activity:targets-0",
			]);

			const invalid = yield* driveWorkflowReplay(workflow.run, {}, (request) =>
				request.kind === "activity" ? { nextCursor: "", items: [target(0)] } : [],
			);
			assert(invalid.state === "completed");
			expect(invalid.output).toEqual({ batchCount: 1, targetCount: 1 });
			expect(invalid.requests.map(({ kind, name }) => `${kind}:${name}`)).toEqual([
				"activity:targets-0",
				"child:refresh-0",
			]);
		}),
	testTimeout,
);

it.live(
	"ensures finished titles once instead of refreshing them",
	() =>
		Effect.gen(function* () {
			const result = yield* driveWorkflowReplay(suggestionSourcesWorkflow.run, {}, (request) =>
				request.kind === "activity" ? { nextCursor: null, items: [target(0)] } : [],
			);
			assert(result.state === "completed");
			const [activity, child] = result.requests;
			assert(activity?.kind === "activity" && child?.kind === "child");
			expect(activity.args.input).toEqual({ limit: 100, targets: "finished" });
			expect((yield* Schema.decodeUnknownEffect(RefreshInput)(child.args.input)).mode).toBe(
				"ensure",
			);
		}),
	testTimeout,
);
