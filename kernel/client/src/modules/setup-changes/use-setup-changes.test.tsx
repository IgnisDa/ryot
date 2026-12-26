import { expect } from "bun:test";

import type { ContractRequest } from "@ryot-io/contract/client";
import { ApplicationConflict } from "@ryot-io/contract/modules/applications/schemas";
import { testText } from "@ryot-io/kernel-messages/testing";
import { ActivityTray } from "@ryot-io/plugin-ui-sdk";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeAuthenticatedApiStub } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { testMessage, testMessageCatalog } from "#/modules/i18n/provider.test-support";

import { SetupChanges } from "./service";
import { useSetupChangeEntries } from "./use-setup-changes";

const change = {
	revision: 4,
	applicationId: "garden",
	description: testMessage("Pinned Coffee to Home"),
};

function Tray(props: { readonly changes: SetupChanges["Service"] }) {
	return (
		<ActivityTray
			compact={false}
			announcement=""
			label={testText("Activity")}
			edge={{ inset: 0, side: "bottom" }}
			entries={useSetupChangeEntries(props.changes)}
		/>
	);
}

const mountTray = Effect.fnUntraced(function* (
	revert: (attempt: number) => Effect.Effect<void, AuthenticatedApiError>,
) {
	const changes = yield* SetupChanges.make;
	const reverts: Array<ContractRequest<"applications", "revertChange">["payload"]> = [];
	const view = mountHostedTestScreen(<Tray changes={changes} />, {
		query: () => Effect.succeed({ data: {} }),
		catalogs: [testMessageCatalog("Pinned Coffee to Home")],
		layer: Layer.merge(
			Layer.succeed(SetupChanges, changes),
			makeAuthenticatedApiStub({
				applications: {
					revertChange: (_scope, request) =>
						Effect.suspend(() => {
							reverts.push(request.payload);
							return revert(reverts.length);
						}).pipe(
							Effect.as({ home: [], revision: 5, latestChange: null, applicationId: "garden" }),
						),
				},
			}),
		),
	});
	yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
	changes.offer(change);
	const toast = yield* Effect.promise(() =>
		screen.findByRole("article", { name: "Your setup: Pinned Coffee to Home" }),
	);
	return { toast, reverts };
});

it.live(
	"undoes the offered change and reports it",
	() =>
		Effect.gen(function* () {
			const { toast, reverts } = yield* mountTray(() => Effect.void);
			expect(within(toast).getByText("Saved")).toBeTruthy();
			fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
			yield* Effect.promise(() => within(toast).findByText("Undone"));
			expect(within(toast).queryByRole("button", { name: "Undo" })).toBeNull();
			expect(reverts.map(({ revision, applicationId }) => ({ revision, applicationId }))).toEqual([
				{ revision: 4, applicationId: "garden" },
			]);
		}).pipe(Effect.scoped),
	testTimeout,
);

it.live(
	"retries an unconfirmed undo with the same submission and stops once the change is superseded",
	() =>
		Effect.gen(function* () {
			const { toast, reverts } = yield* mountTray((attempt) =>
				Effect.fail(
					new AuthenticatedApiError({
						cause:
							attempt === 1
								? new Error("offline")
								: new ApplicationConflict({ reason: { code: "change-superseded" } }),
					}),
				),
			);
			fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
			yield* Effect.promise(() => within(toast).findByText("Couldn't undo. Try again."));
			fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
			yield* Effect.promise(() =>
				within(toast).findByText("Something else changed since, so this can't be undone."),
			);
			expect(within(toast).queryByRole("button", { name: "Undo" })).toBeNull();
			expect(reverts).toHaveLength(2);
			expect(reverts[1]).toEqual(reverts[0]);
		}).pipe(Effect.scoped),
	testTimeout,
);
