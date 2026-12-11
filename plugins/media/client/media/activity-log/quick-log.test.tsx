import { afterEach, describe, expect } from "bun:test";

import type { PluginBridgeExecutionRequest } from "@ryot-io/plugin-client-contract";
import { RyotClientError } from "@ryot-io/plugin-client-sdk";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { createTestBackgroundSubmissions } from "@ryot-io/plugin-client-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { getByRole, getByText, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { Deferred } from "effect";

import { catalogMessage } from "../../../shared/messages.generated";
import { activityLogQuery, contextTarget } from "../../../tests/client/activity-log/fixtures";
import { clickRyotElement, mountRyotClient } from "../../../tests/client/test-support";
import { activityLogContextQuery } from "./queries";
import { useQuickLog } from "./quick-log";

function Probe() {
	const quick = useQuickLog("entity-1");
	const context = useRyotQuery(activityLogContextQuery, { entityId: "entity-1" });
	return (
		<div>
			<p>{quick.context?.name ?? "No context"}</p>
			<button type="button" onClick={context.refetch}>
				Reload
			</button>
			<button
				type="button"
				disabled={quick.locked}
				onClick={() =>
					quick.log.submit({
						label: catalogMessage("log.success.status", { status: "dropped" }),
						entry: { kind: "status", status: "dropped", entityId: "entity-1" },
					})
				}
			>
				Log
			</button>
		</div>
	);
}

const named = (name: string) => activityLogQuery({ target: contextTarget({ name }) });

const mountProbe = (
	answers: readonly ((
		request: PluginBridgeExecutionRequest,
	) => Effect.Effect<unknown, RyotClientError>)[],
) => {
	const background = createTestBackgroundSubmissions();
	let contexts = 0;
	const view = mountRyotClient(
		{
			...background.adapter,
			watchEntities: () => ({ update: () => undefined, dispose: () => undefined }),
			query: (request) => {
				const answer = answers[contexts] ?? answers[answers.length - 1];
				contexts += 1;
				return answer === undefined ? named("Heat")(request) : answer(request);
			},
		},
		<Probe />,
	);
	const log = () => getByRole(view.container, "button", { name: "Log" });
	return {
		log,
		view,
		requests: background.requests,
		saved: () => background.settle("submission-1", { status: "succeeded" }),
	};
};

let unmount: undefined | (() => void);

afterEach(() => {
	unmount?.();
	unmount = undefined;
});

describe("useQuickLog", () => {
	it.live(
		"unlocks only after a refetch that starts after the save, not an earlier one",
		() =>
			Effect.gen(function* () {
				const stale = yield* Deferred.make<void>();
				const fresh = yield* Deferred.make<void>();
				const mounted = mountProbe([
					(request) => named("Heat")(request),
					(request) => Deferred.await(stale).pipe(Effect.andThen(named("Stale")(request))),
					(request) => Deferred.await(fresh).pipe(Effect.andThen(named("Fresh")(request))),
				]);
				unmount = mounted.view.unmount;
				yield* Effect.promise(() =>
					waitFor(() => expect(getByText(mounted.view.container, "Heat")).toBeDefined()),
				);
				clickRyotElement(getByRole(mounted.view.container, "button", { name: "Reload" }));
				clickRyotElement(mounted.log());
				yield* Effect.promise(() => waitFor(() => expect(mounted.requests).toHaveLength(1)));
				yield* Effect.promise(() =>
					waitFor(() => expect(mounted.log().hasAttribute("disabled")).toBe(true)),
				);
				mounted.saved();
				yield* Deferred.succeed(stale, undefined);
				expect(mounted.log().hasAttribute("disabled")).toBe(true);
				yield* Deferred.succeed(fresh, undefined);
				yield* Effect.promise(() =>
					waitFor(() => {
						expect(getByText(mounted.view.container, "Fresh")).toBeDefined();
						expect(mounted.log().hasAttribute("disabled")).toBe(false);
					}),
				);
			}),
		testTimeout,
	);

	for (const [label, refresh, shown] of [
		[
			"a successful refresh shows the refreshed context",
			(request: PluginBridgeExecutionRequest) => named("Fresh")(request),
			"Fresh",
		],
		[
			"a failed refresh keeps the previous context",
			(_request: PluginBridgeExecutionRequest) =>
				Effect.fail(new RyotClientError({ reason: "operation-failed" })),
			"Heat",
		],
	] as const) {
		it.live(
			`unlocks after ${label}`,
			() =>
				Effect.gen(function* () {
					const release = yield* Deferred.make<void>();
					const mounted = mountProbe([
						(request) => named("Heat")(request),
						(request) => Deferred.await(release).pipe(Effect.andThen(refresh(request))),
					]);
					unmount = mounted.view.unmount;
					yield* Effect.promise(() =>
						waitFor(() => expect(getByText(mounted.view.container, "Heat")).toBeDefined()),
					);
					clickRyotElement(mounted.log());
					yield* Effect.promise(() =>
						waitFor(() => expect(mounted.log().hasAttribute("disabled")).toBe(true)),
					);
					mounted.saved();
					yield* Deferred.succeed(release, undefined);
					yield* Effect.promise(() =>
						waitFor(() => {
							expect(getByText(mounted.view.container, shown)).toBeDefined();
							expect(mounted.log().hasAttribute("disabled")).toBe(false);
						}),
					);
				}),
			testTimeout,
		);
	}
});
