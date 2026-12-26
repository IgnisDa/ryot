import { expect } from "bun:test";

import type { ContractRequest } from "@ryot-io/contract/client";
import { createTestRyotClock } from "@ryot-io/plugin-client-sdk/testing";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, ManagedRuntime } from "effect";

import { ServerOrigin } from "#/api/origin";
import { makeAuthenticatedApiStub } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";

import { UsageNotice } from "./notice";
import { openUsage, UsageContext } from "./usage";

const scope = { userId: "user-1", serverUrl: ServerOrigin.make("https://example.test") };
type Command = ContractRequest<"account", "usage">["payload"];

it.live(
	"asks after the first save, once no release notes are waiting, and takes no for an answer",
	() =>
		Effect.gen(function* () {
			let ask = false;
			let releases = [{ intro: "", sections: [], version: "11.0.0", date: "2026-12-20" }];
			const sent: Command[] = [];
			const layer = makeAuthenticatedApiStub({
				releaseNotes: { unseen: () => Effect.sync(() => ({ releases })) },
				account: {
					usage: (_scope, { payload }) =>
						Effect.sync(() => {
							sent.push(payload);
							const allowed = payload.kind === "choose" ? payload.allowed : null;
							return {
								allowed,
								kinds: [],
								country: null,
								destination: "test",
								ask: ask && allowed === null,
								recipient: "https://analytics.invalid",
							};
						}),
				},
			});
			const runtime = ManagedRuntime.make(layer);
			const { client } = createTestRyotClock({ query: () => Effect.die("unused") });
			const usage = openUsage(runtime, scope, client.mutationCompleted);
			const view = () =>
				mountHostedTestScreen(
					<UsageContext value={usage}>
						<UsageNotice />
						<p>Home</p>
					</UsageContext>,
					{ layer, query: () => Effect.die("unused") },
				);
			usage.refresh();
			yield* Effect.promise(() => waitFor(() => expect(usage.getSnapshot().status).not.toBeNull()));
			ask = true;
			yield* client.mutationCompleted.refresh;
			yield* Effect.promise(() =>
				waitFor(() => expect(usage.getSnapshot().status?.ask).toBe(true)),
			);
			const reading = view();
			yield* Effect.promise(() => screen.findByText("Home"));
			expect(screen.queryByText("Help improve Ryot?")).toBeNull();
			yield* Effect.promise(reading.dispose);
			releases = [];
			const asked = view();
			yield* Effect.addFinalizer(() => Effect.promise(asked.dispose));
			const decline = yield* Effect.promise(() =>
				screen.findByRole("button", { name: "No thanks" }),
			);
			usage.track({ action: "backup" });
			fireEvent.click(decline);
			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByText("Help improve Ryot?")).toBeNull()),
			);
			expect(sent.map(({ kind }) => kind)).toEqual(["status", "status", "choose"]);
			expect(sent.at(-1)).toMatchObject({ country: null, allowed: false });
		}),
	testTimeout,
);
