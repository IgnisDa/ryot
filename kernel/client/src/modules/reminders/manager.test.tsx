import { expect } from "bun:test";

import type { ContractRequest } from "@ryot-io/contract/client";
import { ReminderConflict } from "@ryot-io/contract/modules/reminders/schemas";
import { EntityId } from "@ryot-io/contract/schema/brands";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";

import { ReminderManager } from "./manager";
import {
	defaultReminderQueryResponse,
	makeReminderRow,
	mountReminderTestScreen,
} from "./reminder-screen.test-support";

const rowPage = (items: readonly unknown[]) => ({
	items,
	type: "rows",
	pageInfo: { limit: 20, hasMore: false, nextCursor: null },
});

const remindersQueries = (
	documents: ReturnType<typeof mountReminderTestScreen>["queryDocuments"],
) => documents.filter((document) => "reminders" in bindTestRequest(document).queries);

const waitForReadiness = () => screen.findByRole("link", { name: "Manage" });

it.live(
	"retries an uncertain cancellation with the same submission",
	() =>
		Effect.gen(function* () {
			const requests: Array<ContractRequest<"reminders", "cancel">> = [];
			const reminder = makeReminderRow({ revision: 9 });
			const view = mountReminderTestScreen(
				<ReminderManager entityId={EntityId.make("target-1")} />,
				{
					query: (document) =>
						"reminders" in bindTestRequest(document).queries
							? Effect.succeed({ data: { reminders: rowPage([reminder]) } })
							: Effect.succeed(defaultReminderQueryResponse(document)),
					remindersApi: {
						cancel: (_scope, request) =>
							Effect.suspend(() => {
								requests.push(request);
								return requests.length === 1
									? Effect.fail(new AuthenticatedApiError({ cause: "Connection lost" }))
									: Effect.succeed({ revision: 10, id: reminder.id, sendStarted: false });
							}),
					},
				},
			);
			try {
				yield* Effect.promise(waitForReadiness);
				yield* Effect.promise(() => screen.findByText("A reminder"));
				fireEvent.click(screen.getByRole("button", { name: "Cancel reminder" }));
				yield* Effect.promise(() =>
					screen.findByText("Couldn't confirm the change. Trying again won't repeat it."),
				);
				fireEvent.click(screen.getByRole("button", { name: "Cancel reminder" }));
				yield* Effect.promise(() => screen.findByText("Reminder cancelled."));
				expect(requests).toHaveLength(2);
				expect(requests[0]?.payload).toMatchObject({ revision: 9 });
				expect(requests[1]).toEqual(requests[0]);
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"does not reuse an uncertain cancellation as a history-removal submission",
	() =>
		Effect.gen(function* () {
			const cancellations: Array<ContractRequest<"reminders", "cancel">> = [];
			const removals: Array<ContractRequest<"reminders", "remove">> = [];
			const reminder = makeReminderRow({ revision: 9 });
			let committed = false;
			const view = mountReminderTestScreen(<ReminderManager />, {
				remindersApi: {
					remove: (_scope, request) =>
						Effect.sync(() => {
							removals.push(request);
							return { revision: 11, id: reminder.id, sendStarted: false };
						}),
					cancel: (_scope, request) =>
						Effect.suspend(() => {
							cancellations.push(request);
							committed = true;
							return Effect.fail(new AuthenticatedApiError({ cause: "Cancellation reply lost" }));
						}),
				},
				query: (document) => {
					if (!("reminders" in bindTestRequest(document).queries)) {
						return Effect.succeed(defaultReminderQueryResponse(document));
					}
					const history = JSON.stringify(bindTestRequest(document)).includes('"cancelled"');
					return Effect.succeed({
						data: {
							reminders: rowPage([
								history && committed
									? {
											...reminder,
											revision: 10,
											state: "cancelled",
											settledAt: "2026-10-28T11:00:00.000Z",
										}
									: reminder,
							]),
						},
					});
				},
			});
			try {
				yield* Effect.promise(waitForReadiness);
				yield* Effect.promise(() => screen.findByText("A reminder"));
				fireEvent.click(screen.getByRole("button", { name: "Cancel reminder" }));
				yield* Effect.promise(() =>
					screen.findByText("Couldn't confirm the change. Trying again won't repeat it."),
				);
				fireEvent.click(screen.getByRole("radio", { name: "History" }));
				yield* Effect.promise(() => screen.findByRole("button", { name: "Remove history" }));
				fireEvent.click(screen.getByRole("button", { name: "Remove history" }));
				yield* Effect.promise(() => screen.findByText("Reminder history removed."));
				expect(cancellations).toHaveLength(1);
				expect(removals).toHaveLength(1);
				expect(removals[0]?.payload.revision).toBe(10);
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"disables stale cancellation and Reload fetches the reminder again",
	() =>
		Effect.gen(function* () {
			const requests: Array<ContractRequest<"reminders", "cancel">> = [];
			const reminder = makeReminderRow();
			const view = mountReminderTestScreen(
				<ReminderManager entityId={EntityId.make("target-1")} />,
				{
					query: (document) =>
						"reminders" in bindTestRequest(document).queries
							? Effect.succeed({ data: { reminders: rowPage([reminder]) } })
							: Effect.succeed(defaultReminderQueryResponse(document)),
					remindersApi: {
						cancel: (_scope, request) =>
							Effect.suspend(() => {
								requests.push(request);
								return Effect.fail(
									new AuthenticatedApiError({
										cause: new ReminderConflict({ reason: "stale-revision" }),
									}),
								);
							}),
					},
				},
			);
			try {
				yield* Effect.promise(waitForReadiness);
				yield* Effect.promise(() => screen.findByText("A reminder"));
				const before = remindersQueries(view.queryDocuments).length;
				fireEvent.click(screen.getByRole("button", { name: "Cancel reminder" }));
				yield* Effect.promise(() =>
					screen.findByText("This reminder changed. Reload before you continue."),
				);
				const cancel = screen.getByRole("button", { name: "Cancel reminder" });
				expect(screen.getByRole("button", { name: "New reminder" })).toHaveProperty(
					"disabled",
					true,
				);
				expect(screen.getByRole("button", { name: "Edit" })).toHaveProperty("disabled", true);
				expect(cancel).toHaveProperty("disabled", true);
				fireEvent.click(cancel);
				expect(requests).toHaveLength(1);
				fireEvent.click(screen.getByRole("button", { name: "Reload" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(remindersQueries(view.queryDocuments).length).toBeGreaterThan(before),
					),
				);
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"shows accepted and uncertain channel outcomes in delivery details",
	() =>
		Effect.gen(function* () {
			const reminder = makeReminderRow({
				outcome: "unknown",
				state: "processing",
				processingAt: "2026-11-02T12:00:00.000Z",
			});
			const view = mountReminderTestScreen(
				<ReminderManager entityId={EntityId.make("target-1")} />,
				{
					query: (document) => {
						if ("reminders" in bindTestRequest(document).queries) {
							return Effect.succeed({ data: { reminders: rowPage([reminder]) } });
						}
						if ("deliveries" in bindTestRequest(document).queries) {
							return Effect.succeed({
								data: {
									deliveries: rowPage([
										{
											reason: null,
											channel: "email",
											status: "accepted",
											id: "delivery-accepted",
											description: "Email channel",
										},
										{
											status: "unknown",
											channel: "telegram",
											id: "delivery-unknown",
											reason: "delivery-unknown",
											description: "Telegram channel",
										},
									]),
								},
							});
						}
						return Effect.succeed(defaultReminderQueryResponse(document));
					},
				},
			);
			try {
				yield* Effect.promise(waitForReadiness);
				yield* Effect.promise(() => screen.findByText("May have been sent"));
				expect(screen.getByText("It may have been sent. Ryot won't send it again.")).toBeDefined();
				fireEvent.click(screen.getByRole("button", { name: "Delivery details" }));
				yield* Effect.promise(() => screen.findByText("Email channel: Sent"));
				expect(
					screen.getByText("Telegram channel: May have been sent · May have been sent"),
				).toBeDefined();
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);
