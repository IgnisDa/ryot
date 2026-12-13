import { expect } from "bun:test";

import type { ContractRequest } from "@ryot-io/contract/client";
import { SubmissionExpired } from "@ryot-io/contract/errors";
import {
	ApplicationActionUnavailable,
	ApplicationConflict,
	type ApplicationShortcut,
} from "@ryot-io/contract/modules/applications/schemas";
import { PluginOperationRejected } from "@ryot-io/contract/modules/plugins/schemas";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Deferred, Effect, Layer } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { testMessage, testMessageCatalog } from "#/modules/i18n/provider.test-support";
import { fakeClientStorageLayer } from "#/persistence/storage.test-layer";

import { HomeShortcuts } from "./home-shortcuts";

const action = {
	operationSlug: "record-reading",
	installationId: "installation-climate",
	packageId: PluginPackageId.make("test/climate"),
};
const pin = { revisionId: "revision-1", configRevisionId: "config-1" };
const options = [
	{ unit: "°C", id: "temperature", name: "Room temperature" },
	{ unit: "%", id: "humidity", name: "Humidity" },
];
const shortcut: ApplicationShortcut = {
	action,
	optionId: "temperature",
	id: "6f1c3c1e-8a52-4d47-9d1f-4b8f6f0f6d11",
};

const mountHome = (
	options_: {
		readonly pin?: typeof pin;
		readonly writable?: boolean;
		readonly stored?: Map<string, string>;
		readonly home?: readonly ApplicationShortcut[];
		readonly lookup?: Effect.Effect<void, AuthenticatedApiError>;
		readonly replace?: (attempt: number) => undefined | AuthenticatedApiError;
		readonly invoke?: (attempt: number) => Effect.Effect<void, AuthenticatedApiError>;
	} = {},
) => {
	const state = { revision: 3, canUndo: false, home: options_.home ?? [] };
	const history: (typeof state)[] = [];
	const replaced: Array<ContractRequest<"applications", "replaceHome">> = [];
	const undone: Array<ContractRequest<"applications", "undoHome">> = [];
	const invoked: Array<ContractRequest<"applications", "invokeAction">> = [];
	const snapshot = () => ({ ...state, applicationId: "application-1" });
	const stored = options_.stored ?? new Map<string, string>();
	const view = mountHostedTestScreen(<HomeShortcuts compact={false} readOnly={false} />, {
		query: () => Effect.succeed({ data: {} }),
		catalogs: [testMessageCatalog("Record a reading")],
		layer: Layer.merge(
			fakeClientStorageLayer({
				getItem: (key) => stored.get(key) ?? null,
				removeItem: (key) => void stored.delete(key),
				setItem: (key, value) => {
					if (options_.writable === false) {
						throw new DOMException("Storage is full", "QuotaExceededError");
					}
					stored.set(key, value);
				},
			}),
			makeApplicationsApi({
				actionOptions: () =>
					(options_.lookup ?? Effect.void).pipe(Effect.as({ options, pin: options_.pin ?? pin })),
				get: () =>
					Effect.succeed({
						...snapshot(),
						actions: [{ action, title: testMessage("Record a reading") }],
					}),
				invokeAction: (_scope, request) => {
					invoked.push(request);
					return (options_.invoke?.(invoked.length) ?? Effect.void).pipe(
						Effect.as({ result: null, committed: { events: [] } }),
					);
				},
				undoHome: (_scope, request) =>
					Effect.sync(() => {
						undone.push(request);
						const previous = history.pop() ?? state;
						Object.assign(state, {
							canUndo: false,
							home: previous.home,
							revision: state.revision + 1,
						});
						return snapshot();
					}),
				replaceHome: (_scope, request) =>
					Effect.suspend(() => {
						replaced.push(request);
						const failure = options_.replace?.(replaced.length);
						if (failure !== undefined) {
							return Effect.fail(failure);
						}
						history.push({ ...state });
						Object.assign(state, {
							canUndo: true,
							home: request.payload.home,
							revision: state.revision + 1,
						});
						return Effect.succeed(snapshot());
					}),
			}),
		),
	});
	return { view, stored, undone, invoked, replaced };
};

const openShortcut = Effect.fnUntraced(function* () {
	fireEvent.click(
		yield* Effect.promise(() => screen.findByRole("button", { name: /^Room temperature/ })),
	);
	return yield* Effect.promise(() => screen.findByRole("dialog", { name: "Record a reading" }));
});

it.live("adds a shortcut to an empty Home and undoes it", () =>
	Effect.gen(function* () {
		const home = mountHome();
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByText("No shortcuts yet"));
		fireEvent.click(screen.getByRole("button", { name: "Add shortcut" }));
		const dialog = yield* Effect.promise(() =>
			screen.findByRole("dialog", { name: "Add shortcut" }),
		);
		const add = within(dialog).getByRole("button", { name: "Add to Home" });
		expect(add.hasAttribute("disabled")).toBe(true);
		fireEvent.click(
			yield* Effect.promise(() => within(dialog).findByRole("radio", { name: "Humidity" })),
		);
		fireEvent.click(add);
		yield* Effect.promise(() => screen.findByText("Added Humidity to Home"));
		expect(home.replaced).toHaveLength(1);
		expect(home.replaced[0].payload).toMatchObject({
			expectedRevision: 3,
			home: [{ action, optionId: "humidity" }],
		});
		yield* Effect.promise(() => screen.findByRole("button", { name: /^Humidity/ }));
		fireEvent.click(screen.getByRole("button", { name: "Undo" }));
		yield* Effect.promise(() => screen.findByText("No shortcuts yet"));
		expect(home.undone.map(({ payload }) => payload.expectedRevision)).toEqual([4]);
	}),
);

it.live("logs a value through the shortcut with its current unit", () =>
	Effect.gen(function* () {
		const home = mountHome({ home: [shortcut] });
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const sheet = yield* openShortcut();
		expect(within(sheet).getByText("°C")).toBeTruthy();
		const input = within(sheet).getByLabelText("Room temperature");
		fireEvent.change(input, { target: { value: "warm" } });
		fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));
		expect(within(sheet).getByText("Enter a number.")).toBeTruthy();
		expect(home.invoked).toEqual([]);
		fireEvent.change(input, { target: { value: "21.5" } });
		fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));
		yield* Effect.promise(() => screen.findByText("Saved 21.5 °C"));
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(home.invoked.map(({ payload }) => payload)).toMatchObject([
			{ pin, action, value: 21.5, optionId: "temperature" },
		]);
		expect(home.stored.size).toBe(0);
	}),
);

it.live("retries an unconfirmed save with the same submission", () =>
	Effect.gen(function* () {
		const home = mountHome({
			home: [shortcut],
			invoke: (attempt) =>
				attempt === 1
					? Effect.fail(new AuthenticatedApiError({ cause: "Connection lost" }))
					: Effect.void,
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const sheet = yield* openShortcut();
		fireEvent.change(within(sheet).getByLabelText("Room temperature"), { target: { value: "19" } });
		fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));
		yield* Effect.promise(() =>
			within(sheet).findByText("Couldn't confirm your entry was saved. Try again."),
		);
		expect(within(sheet).getByLabelText("Room temperature").hasAttribute("disabled")).toBe(false);
		expect(within(sheet).getByLabelText("Room temperature").closest("fieldset")?.disabled).toBe(
			true,
		);
		fireEvent.click(within(sheet).getByRole("button", { name: "Try again" }));
		yield* Effect.promise(() => screen.findByText("Saved 19 °C"));
		expect(home.invoked).toHaveLength(2);
		expect(home.invoked[1].payload).toEqual(home.invoked[0].payload);
	}),
);

it.live("keeps a rejected value editable and sends a correction as a new submission", () =>
	Effect.gen(function* () {
		const home = mountHome({
			home: [shortcut],
			invoke: (attempt) =>
				attempt === 1
					? Effect.fail(
							new AuthenticatedApiError({
								cause: new PluginOperationRejected({ reason: testMessage("Too high") }),
							}),
						)
					: Effect.void,
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const sheet = yield* openShortcut();
		const input = within(sheet).getByLabelText("Room temperature");
		fireEvent.change(input, { target: { value: "190" } });
		fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));
		yield* Effect.promise(() => waitFor(() => expect(home.invoked).toHaveLength(1)));
		yield* Effect.promise(() =>
			waitFor(() => expect(within(sheet).getByRole("alert")).toBeTruthy()),
		);
		fireEvent.change(input, { target: { value: "19" } });
		fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));
		yield* Effect.promise(() => screen.findByText("Saved 19 °C"));
		expect(home.invoked[1].payload.value).toBe(19);
		expect(home.invoked[1].payload.idempotencyKey).not.toBe(home.invoked[0].payload.idempotencyKey);
	}),
);

it.live("offers removal when a shortcut's choice is gone", () =>
	Effect.gen(function* () {
		const home = mountHome({ home: [{ ...shortcut, optionId: "pressure" }] });
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() => screen.findByText("Needs attention"));
		fireEvent.click(screen.getByRole("button", { name: /^Record a reading/ }));
		const sheet = yield* Effect.promise(() =>
			screen.findByRole("dialog", { name: "Record a reading" }),
		);
		expect(within(sheet).queryByRole("textbox")).toBeNull();
		fireEvent.click(within(sheet).getByRole("button", { name: "Remove from Home" }));
		yield* Effect.promise(() => screen.findByText("No shortcuts yet"));
		expect(home.replaced.map(({ payload }) => payload.home)).toEqual([[]]);
	}),
);

it.live("reports a Home changed elsewhere instead of overwriting it", () =>
	Effect.gen(function* () {
		const home = mountHome({
			home: [shortcut],
			replace: () =>
				new AuthenticatedApiError({
					cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
				}),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		fireEvent.click(
			yield* Effect.promise(() =>
				screen.findByRole("button", { name: "Options for Room temperature" }),
			),
		);
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("menuitem", { name: "Remove from Home" })),
		);
		yield* Effect.promise(() => screen.findByText("Home changed on another device."));
		expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
		expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
		expect(screen.getByRole("button", { name: /^Room temperature/ })).toBeTruthy();
	}),
);

const connectionLost = () => new AuthenticatedApiError({ cause: "Connection lost" });

const storedKinds = (stored: Map<string, string>) =>
	[...stored.keys()].map((key) => key.split(":")[1]);

const storeUnconfirmedSave = Effect.fnUntraced(function* () {
	const first = mountHome({ home: [shortcut], invoke: () => Effect.fail(connectionLost()) });
	const sheet = yield* openShortcut();
	fireEvent.change(within(sheet).getByLabelText("Room temperature"), { target: { value: "19" } });
	fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));
	yield* Effect.promise(() =>
		waitFor(() => expect(storedKinds(first.stored)).toEqual(["pending-actions"])),
	);
	yield* Effect.promise(first.view.dispose);
	return first.stored;
});

const retryWhenReady = Effect.fnUntraced(function* () {
	const retry = yield* Effect.promise(() => screen.findByRole("button", { name: "Try again" }));
	yield* Effect.promise(() => waitFor(() => expect(retry.hasAttribute("disabled")).toBe(false)));
	fireEvent.click(retry);
});

const typeDraft = Effect.fnUntraced(function* (value: string) {
	const first = mountHome({ home: [shortcut] });
	const sheet = yield* openShortcut();
	fireEvent.change(within(sheet).getByLabelText("Room temperature"), { target: { value } });
	yield* Effect.promise(() =>
		waitFor(() => expect(storedKinds(first.stored)).toEqual(["action-drafts"])),
	);
	yield* Effect.promise(first.view.dispose);
	return first.stored;
});

it.live("restores an unsent entry after a reload until it is cancelled", () =>
	Effect.gen(function* () {
		const stored = yield* typeDraft("21.5");
		const reloaded = mountHome({ stored, home: [shortcut] });
		yield* Effect.addFinalizer(() => Effect.promise(reloaded.view.dispose));
		let sheet = yield* openShortcut();
		expect(within(sheet).getByLabelText<HTMLInputElement>("Room temperature").value).toBe("21.5");
		expect(reloaded.invoked).toEqual([]);
		fireEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
		yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()));
		expect(stored.size).toBe(0);
		sheet = yield* openShortcut();
		expect(within(sheet).getByLabelText<HTMLInputElement>("Room temperature").value).toBe("");
	}),
);

it.live("does not restore an unsent entry for a changed action", () =>
	Effect.gen(function* () {
		const stored = yield* typeDraft("21.5");
		const reloaded = mountHome({
			stored,
			home: [shortcut],
			pin: { ...pin, configRevisionId: "config-2" },
		});
		yield* Effect.addFinalizer(() => Effect.promise(reloaded.view.dispose));
		const sheet = yield* openShortcut();
		expect(within(sheet).getByLabelText<HTMLInputElement>("Room temperature").value).toBe("");
	}),
);

it.live("keeps an unconfirmed save through a reload and retries it unchanged", () =>
	Effect.gen(function* () {
		const first = mountHome({ home: [shortcut], invoke: () => Effect.fail(connectionLost()) });
		const sheet = yield* openShortcut();
		fireEvent.change(within(sheet).getByLabelText("Room temperature"), { target: { value: "19" } });
		fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));
		yield* Effect.promise(() =>
			within(sheet).findByText("Couldn't confirm your entry was saved. Try again."),
		);
		const sent = first.invoked[0].payload;
		fireEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
		yield* Effect.promise(() =>
			screen.findByText("Couldn't confirm your Room temperature entry of 19 °C was saved."),
		);
		yield* Effect.promise(first.view.dispose);

		const reloaded = mountHome({ home: [shortcut], stored: first.stored });
		yield* Effect.addFinalizer(() => Effect.promise(reloaded.view.dispose));
		yield* Effect.promise(() =>
			screen.findByText("Couldn't confirm your Room temperature entry of 19 °C was saved."),
		);
		expect(reloaded.invoked).toEqual([]);
		yield* retryWhenReady();
		yield* Effect.promise(() => screen.findByText("Saved 19 °C"));
		expect(reloaded.invoked.map(({ payload }) => payload)).toEqual([sent]);
		expect(reloaded.stored.size).toBe(0);
		expect(screen.queryByText(/^Couldn't confirm/)).toBeNull();
	}),
);

it.live("waits for an unconfirmed save's choice before retrying it", () =>
	Effect.gen(function* () {
		const stored = yield* storeUnconfirmedSave();
		const lookup = yield* Deferred.make<void>();
		const reloaded = mountHome({ stored, home: [shortcut], lookup: Deferred.await(lookup) });
		yield* Effect.addFinalizer(() => Effect.promise(reloaded.view.dispose));
		const retry = yield* Effect.promise(() => screen.findByRole("button", { name: "Try again" }));
		expect(retry.hasAttribute("disabled")).toBe(true);
		yield* Deferred.succeed(lookup, undefined);
		yield* Effect.promise(() =>
			screen.findByText("Couldn't confirm your Room temperature entry of 19 °C was saved."),
		);
		yield* retryWhenReady();
		yield* Effect.promise(() => screen.findByText("Saved 19 °C"));
		yield* Effect.promise(() =>
			waitFor(() => expect(screen.queryByText(/^Couldn't confirm/)).toBeNull()),
		);
		expect(screen.getByText("Saved 19 °C")).toBeTruthy();
		expect(reloaded.invoked).toHaveLength(1);
	}),
);

for (const [outcome, cause] of [
	["is unavailable", new ApplicationActionUnavailable({ reason: { code: "action-unavailable" } })],
	["fails", "Connection lost"],
] as const) {
	it.live(`retries an unconfirmed save when its choice lookup ${outcome}`, () =>
		Effect.gen(function* () {
			const stored = yield* storeUnconfirmedSave();
			const reloaded = mountHome({
				stored,
				home: [],
				lookup: Effect.fail(new AuthenticatedApiError({ cause })),
			});
			yield* Effect.addFinalizer(() => Effect.promise(reloaded.view.dispose));
			yield* Effect.promise(() =>
				screen.findByText("Couldn't confirm your Record a reading entry of 19 was saved."),
			);
			yield* retryWhenReady();
			yield* Effect.promise(() => screen.findByText("Saved 19"));
			expect(reloaded.invoked).toHaveLength(1);
		}),
	);
}

it.live("stops keeping an unconfirmed save the server no longer accepts", () =>
	Effect.gen(function* () {
		const stored = yield* storeUnconfirmedSave();
		const reloaded = mountHome({
			stored,
			home: [shortcut],
			invoke: () =>
				Effect.fail(
					new AuthenticatedApiError({
						cause: new SubmissionExpired({ reason: testMessage("Expired") }),
					}),
				),
		});
		yield* Effect.addFinalizer(() => Effect.promise(reloaded.view.dispose));
		yield* retryWhenReady();
		yield* Effect.promise(() =>
			screen.findByText(
				"This entry took too long to confirm. Check your history before saving it again.",
			),
		);
		expect(reloaded.stored.size).toBe(0);
		expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
	}),
);

it.live("forgets a dismissed unconfirmed save without sending it", () =>
	Effect.gen(function* () {
		const stored = yield* storeUnconfirmedSave();
		const reloaded = mountHome({ stored, home: [] });
		yield* Effect.addFinalizer(() => Effect.promise(reloaded.view.dispose));
		fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: "Dismiss" })));
		yield* Effect.promise(() =>
			waitFor(() => expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull()),
		);
		expect(reloaded.stored.size).toBe(0);
		expect(reloaded.invoked).toEqual([]);
	}),
);

it.live("warns when this device cannot keep an unconfirmed save", () =>
	Effect.gen(function* () {
		const home = mountHome({
			writable: false,
			home: [shortcut],
			invoke: () => Effect.fail(connectionLost()),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		const sheet = yield* openShortcut();
		fireEvent.change(within(sheet).getByLabelText("Room temperature"), { target: { value: "19" } });
		fireEvent.click(within(sheet).getByRole("button", { name: "Save" }));
		yield* Effect.promise(() =>
			within(sheet).findByText(
				"Couldn't confirm your entry was saved. Try again before closing: this device can't keep it for later.",
			),
		);
		expect(home.stored.size).toBe(0);
	}),
);

it.live("stops offering new shortcuts once Home is full", () =>
	Effect.gen(function* () {
		const home = mountHome({
			home: Array.from({ length: 20 }, (_, index) => ({ ...shortcut, id: `shortcut-${index}` })),
		});
		yield* Effect.addFinalizer(() => Effect.promise(home.view.dispose));
		yield* Effect.promise(() =>
			screen.findByText("Home is full. Remove a shortcut to add another."),
		);
		expect(screen.getByRole("button", { name: "Add shortcut" }).hasAttribute("disabled")).toBe(
			true,
		);
	}),
);
