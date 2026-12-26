import { describe, expect } from "bun:test";

import { EventId, PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import {
	BACKGROUND_SUBMISSION_LIMITS,
	type BackgroundSubmissionOutcome,
	type PluginBackgroundOperationRequest,
} from "@ryot-io/plugin-client-contract";
import { testCatalog } from "@ryot-io/plugin-client-sdk/testing";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { arrayContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Deferred, Effect, Schema } from "effect";
import { TestClock } from "effect/testing";

import { ServerOrigin } from "#/api/origin";
import type { ApiScope } from "#/api/scope";
import {
	ANNOUNCEMENT_INTERVAL_MS,
	type BackgroundSubmissionBinding,
	type BackgroundSubmissionEntry,
	BackgroundSubmissionService,
	type BackgroundSubmissionTarget,
	type BackgroundSubmissionTray,
	FOLLOW_UP_DISMISS_MS,
	resolveBackgroundSubmissionTarget,
	SUCCESS_DISMISS_MS,
} from "#/modules/background-submissions/service";
import { backgroundSubmissionTrayEntry } from "#/modules/background-submissions/tray";
import { testTranslate } from "#/modules/i18n/provider.test-support";
import { PluginOperationsService } from "#/modules/pages/bridge/operations";

const scope: ApiScope = { userId: "user-1", serverUrl: ServerOrigin.make("https://ryot.example") };

const journal: BackgroundSubmissionTarget = {
	contentHash: "hash-journal-1",
	installationId: "installation-journal",
	pluginId: PluginId.make("plugin-journal"),
	packageId: PluginPackageId.make("test/journal"),
	pluginName: { key: "plugin.name", namespace: "plugin-journal" },
};

const catalogEntry = (target: BackgroundSubmissionTarget) =>
	({
		sortOrder: 0,
		icon: "puzzle",
		scope: "system",
		isHidden: false,
		health: "ready",
		dataAllowed: true,
		gettingStarted: [],
		createRoutes: null,
		hasRootRoute: false,
		assistantStarters: null,
		pluginId: target.pluginId,
		activationId: "activation",
		packageId: target.packageId,
		contentHash: target.contentHash,
		installationId: target.installationId,
		name: { key: "plugin.name", namespace: target.pluginId },
	}) satisfies PluginClientCatalog[number];

const catalog: PluginClientCatalog = [catalogEntry(journal)];

const t = testTranslate([
	{
		locale: "en",
		namespace: "plugin-journal",
		catalog: {
			"plugin.name": [{ type: 0, value: "Journal" }],
			"activity.more": [{ type: 0, value: "Log 2 earlier" }],
			"activity.more-done": [{ type: 0, value: "2 earlier logged" }],
			"activity.logged": [
				{ type: 0, value: "Logged " },
				{ type: 1, value: "entry" },
			],
		},
	},
	testCatalog("plugin-tasks", { "plugin.name": "Tasks" }),
	testCatalog("fixture", { "operation.rejected": "Rejected by the plugin" }),
]);

const request = (key: string): PluginBackgroundOperationRequest => ({
	idempotencyKey: key,
	operationSlug: "entry-log",
	submittedAt: "2026-10-25T08:00:00.000Z",
	packageId: PluginPackageId.make("test/journal"),
	input: { key, values: [1, 2, 3], entityId: "entity-1" },
	label: { key: "activity.logged", params: { entry: key } },
});

type Invocation = Parameters<PluginOperationsService["Service"]["invoke"]>[0];
type DispatchOutcome = Effect.Success<ReturnType<PluginOperationsService["Service"]["invoke"]>>;

const harness = () => {
	const calls: Array<{
		readonly invocation: Invocation;
		readonly reply: Deferred.Deferred<DispatchOutcome>;
	}> = [];
	const interrupted: string[] = [];
	const operations: PluginOperationsService["Service"] = {
		invoke: (invocation) =>
			Effect.gen(function* () {
				const reply = yield* Deferred.make<DispatchOutcome>();
				calls.push({ reply, invocation });
				return yield* Deferred.await(reply);
			}).pipe(
				Effect.onInterrupt(() =>
					Effect.sync(() => interrupted.push(invocation.request.idempotencyKey ?? "")),
				),
			),
	};
	return { calls, operations, interrupted };
};

const settle = (deferred: Deferred.Deferred<DispatchOutcome>) => (outcome: DispatchOutcome) =>
	Deferred.succeed(deferred, outcome).pipe(Effect.andThen(drain));

const reply = (test: ReturnType<typeof harness>, index: number) => settle(test.calls[index].reply);

const present = (
	tray: BackgroundSubmissionTray,
	entry: BackgroundSubmissionEntry,
	options: { readonly onReload?: () => void; readonly catalog?: PluginClientCatalog } = {},
) =>
	backgroundSubmissionTrayEntry({
		t,
		tray,
		entry,
		today: "2026-10-25",
		ratingScale: "hundred",
		catalog: options.catalog ?? catalog,
		onReload: options.onReload ?? (() => undefined),
	});

const announcement = (tray: BackgroundSubmissionTray): string | undefined => {
	const { announcement: message } = tray.getSnapshot();
	return message === undefined ? undefined : t(message);
};

const drain = Effect.gen(function* () {
	for (let index = 0; index < 10; index += 1) {
		yield* Effect.yieldNow;
	}
});

const openTray = (
	test: ReturnType<typeof harness>,
	hints: string[] = [],
	offersClosed: boolean[] = [],
) =>
	Effect.gen(function* () {
		const service = yield* BackgroundSubmissionService;
		return yield* service.open({
			scope,
			onSucceeded: () => hints.push("hint"),
			onOffersClosed: (used) => offersClosed.push(used),
		});
	}).pipe(
		Effect.provideServiceEffect(BackgroundSubmissionService, BackgroundSubmissionService.make),
		Effect.provideService(PluginOperationsService, test.operations),
	);

const binding = (settled: BackgroundSubmissionOutcome[] = []): BackgroundSubmissionBinding => ({
	session: {},
	settle: (_id, outcome) => settled.push(outcome),
});

const event = (id: string, kind: "create" | "update" = "create") => ({
	kind,
	itemIdentity: id,
	eventId: EventId.make(id),
});

describe("background submission targets", () => {
	const tasks: BackgroundSubmissionTarget = {
		contentHash: "hash-tasks-1",
		installationId: "installation-tasks",
		pluginId: PluginId.make("plugin-tasks"),
		packageId: PluginPackageId.make("test/tasks"),
		pluginName: { key: "plugin.name", namespace: "plugin-tasks" },
	};
	const identity = {
		operationTargets: [journal, tasks].map(({ pluginName: _name, ...target }) => target),
		contributors: [
			{
				kind: "plugin" as const,
				revisionId: "revision-1",
				pluginId: journal.pluginId,
				packageId: journal.packageId,
				contentHash: journal.contentHash,
				installationId: journal.installationId,
			},
		],
	};
	const both = [catalogEntry(journal), catalogEntry(tasks)];

	it("binds a document only to plugin packages that contribute to it", () => {
		expect(resolveBackgroundSubmissionTarget(identity, both, "test/journal")).toEqual(journal);
		expect(resolveBackgroundSubmissionTarget(identity, both, "test/tasks")).toBeUndefined();
		expect(resolveBackgroundSubmissionTarget(identity, both, "test/unknown")).toBeUndefined();
	});

	it("rejects a contributor whose installation differs from the operation target", () => {
		const moved = {
			...identity,
			contributors: identity.contributors.map((contributor) => ({
				...contributor,
				installationId: "installation-other",
			})),
		};
		expect(resolveBackgroundSubmissionTarget(moved, both, "test/journal")).toBeUndefined();
		expect(
			resolveBackgroundSubmissionTarget(identity, [catalogEntry(tasks)], "test/journal"),
		).toBeUndefined();
	});
});

describe("background submission tray", () => {
	it.effect(
		"starts only after acceptance and settles after the document is gone",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const hints: string[] = [];
				const tray = yield* openTray(test, hints);
				const reservation = tray.reserve({
					target: journal,
					request: request("k1"),
					binding: {
						session: {},
						settle: () => {
							throw new Error("document unmounted");
						},
					},
				});
				expect(reservation).toBeDefined();
				yield* drain;
				expect(test.calls).toHaveLength(0);
				expect(tray.getSnapshot().entries).toEqual([]);

				reservation?.start();
				yield* drain;
				expect(test.calls).toHaveLength(1);
				expect(test.calls[0].invocation.contentHash).toBe("hash-journal-1");
				expect(tray.getSnapshot().entries.map(({ state }) => state.status)).toEqual(["pending"]);

				yield* reply(
					test,
					0,
				)({ outcome: "success", value: { count: 3 }, committed: { events: [] } });
				expect(tray.getSnapshot().entries.map(({ state }) => state.status)).toEqual(["succeeded"]);
				expect(hints).toEqual(["hint"]);

				yield* TestClock.adjust(SUCCESS_DISMISS_MS - 1);
				expect(tray.getSnapshot().entries).toHaveLength(1);
				yield* TestClock.adjust(1);
				yield* drain;
				expect(tray.getSnapshot().entries).toEqual([]);
			}),
		testTimeout,
	);

	it.effect(
		"cancels a reservation without starting it",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const tray = yield* openTray(test);
				const reservation = tray.reserve({
					target: journal,
					binding: binding(),
					request: request("k1"),
				});
				reservation?.cancel();
				reservation?.start();
				yield* drain;
				expect(test.calls).toEqual([]);
				expect(tray.getSnapshot().entries).toEqual([]);
			}),
		testTimeout,
	);

	it.effect(
		"retries a transport failure with identical input, key, and captured hash",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const settled: BackgroundSubmissionOutcome[] = [];
				const hints: string[] = [];
				const tray = yield* openTray(test, hints);
				const original = request("k1");
				const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
				const encoded = yield* encode(original.input);
				tray.reserve({ target: journal, request: original, binding: binding(settled) })?.start();
				yield* drain;
				yield* reply(test, 0)({ outcome: "failure", reason: "transport" });
				expect(hints).toEqual([]);
				expect(settled).toEqual([{ status: "failed", reason: "transport" }]);
				const [entry] = tray.getSnapshot().entries;
				expect(entry.state).toEqual({ status: "failed", reason: "transport" });

				present(tray, entry).action?.onClick();
				yield* drain;
				expect(test.calls).toHaveLength(2);
				const [first, second] = test.calls.map(({ invocation }) => invocation);
				expect(yield* encode(second.request.input)).toBe(encoded);
				expect(second.request.idempotencyKey).toBe("k1");
				expect(second.contentHash).toBe("hash-journal-1");
				expect(second.request).toEqual(first.request);
				expect(second.request).toEqual({
					idempotencyKey: "k1",
					input: original.input,
					packageId: original.packageId,
					submittedAt: original.submittedAt,
					operationSlug: original.operationSlug,
				});

				yield* reply(test, 1)({ value: null, outcome: "success", committed: { events: [] } });
				expect(settled.at(-1)).toEqual({ status: "succeeded" });
				expect(hints).toEqual(["hint"]);
			}),
		testTimeout,
	);

	it.effect(
		"settles a changes conflict as a final conflict with its code",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const settled: BackgroundSubmissionOutcome[] = [];
				const tray = yield* openTray(test);
				tray
					.reserve({ target: journal, request: request("k1"), binding: binding(settled) })
					?.start();
				yield* drain;
				yield* reply(
					test,
					0,
				)({ outcome: "failure", conflict: "entity-stale", reason: "changes-conflict" });
				const [conflicted] = tray.getSnapshot().entries;
				expect(settled).toEqual([
					{ status: "failed", conflict: "entity-stale", reason: "changes-conflict" },
				]);
				expect(tray.retry(conflicted.id, catalog)).toBe(false);
				expect(present(tray, conflicted)).toMatchObject({
					action: undefined,
					status: "Changed elsewhere, not saved",
				});
				expect(test.calls).toHaveLength(1);
			}),
		testTimeout,
	);

	it.effect(
		"makes app-updated final and says it may have been saved after a transport",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const tray = yield* openTray(test);
				const reloads: string[] = [];
				tray.reserve({ target: journal, binding: binding(), request: request("k1") })?.start();
				tray.reserve({ target: journal, binding: binding(), request: request("k2") })?.start();
				yield* drain;
				yield* reply(test, 0)({ outcome: "failure", reason: "transport" });
				yield* reply(test, 1)({ outcome: "stale-session" });
				const first = tray.getSnapshot().entries[0];
				expect(tray.retry(first.id, catalog)).toBe(true);
				yield* drain;
				yield* reply(test, 2)({ outcome: "stale-session" });

				const [afterTransport, direct] = tray.getSnapshot().entries;
				for (const entry of [afterTransport, direct]) {
					expect(entry.state).toEqual({ status: "failed", reason: "app-updated" });
					expect(tray.retry(entry.id, catalog)).toBe(false);
				}
				const onReload = () => reloads.push("reload");
				expect(present(tray, afterTransport, { onReload })).toMatchObject({
					status: "Ryot was updated",
					action: { label: "Reload" },
					detail: "It may have been saved. Reload to see the latest version.",
				});
				expect(present(tray, direct, { onReload })).toMatchObject({
					action: { label: "Reload" },
					detail: "It wasn't saved. Reload, then try again.",
				});
				present(tray, direct, { onReload }).action?.onClick();
				expect(reloads).toEqual(["reload"]);
				expect(test.calls).toHaveLength(3);
			}),
		testTimeout,
	);

	it.effect(
		"refuses Retry after the captured installation leaves the catalog",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const tray = yield* openTray(test);
				tray.reserve({ target: journal, binding: binding(), request: request("k1") })?.start();
				yield* drain;
				yield* reply(test, 0)({ outcome: "failure", reason: "transport" });
				const [entry] = tray.getSnapshot().entries;
				const reinstalled = [
					{ ...catalogEntry(journal), installationId: "installation-journal-2" },
				];

				expect(tray.retry(entry.id, reinstalled)).toBe(false);
				expect(tray.retry(entry.id, [])).toBe(false);
				expect(present(tray, entry, { catalog: reinstalled }).action).toBeUndefined();
				yield* drain;
				expect(test.calls).toHaveLength(1);
			}),
		testTimeout,
	);

	it.effect(
		"rejects over the in-flight caps without starting anything",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const tray = yield* openTray(test);
				const session = binding();
				const accepted = Array.from(
					{ length: BACKGROUND_SUBMISSION_LIMITS.inFlightPerSession },
					(_, index) =>
						tray.reserve({ target: journal, binding: session, request: request(`s${index}`) }),
				);
				expect(accepted.every((reservation) => reservation !== undefined)).toBe(true);
				expect(
					tray.reserve({ target: journal, binding: session, request: request("s-over") }),
				).toBe(undefined);
				for (const reservation of accepted) {
					reservation?.start();
				}
				const other = binding();
				const remaining =
					BACKGROUND_SUBMISSION_LIMITS.inFlightPerService -
					BACKGROUND_SUBMISSION_LIMITS.inFlightPerSession;
				for (let index = 0; index < remaining; index += 1) {
					const sessionBinding = index % 2 === 0 ? other : binding();
					tray
						.reserve({ target: journal, binding: sessionBinding, request: request(`o${index}`) })
						?.start();
				}
				yield* drain;
				expect(test.calls).toHaveLength(BACKGROUND_SUBMISSION_LIMITS.inFlightPerService);
				expect(
					tray.reserve({ target: journal, binding: binding(), request: request("over") }),
				).toBe(undefined);
				yield* drain;
				expect(test.calls).toHaveLength(BACKGROUND_SUBMISSION_LIMITS.inFlightPerService);
				expect(test.calls.map(({ invocation }) => invocation.request.idempotencyKey)).not.toContain(
					"over",
				);
			}),
		testTimeout,
	);

	it.effect(
		"evicts a success when full and never a pending entry",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const tray = yield* openTray(test);
				const fill = (prefix: string, count: number) =>
					Effect.gen(function* () {
						for (let index = 0; index < count; index += 1) {
							tray
								.reserve({
									target: journal,
									binding: binding(),
									request: request(`${prefix}${index}`),
								})
								?.start();
							yield* drain;
							const call = test.calls.at(-1);
							if (call !== undefined) {
								yield* settle(call.reply)(
									prefix === "ok"
										? { value: null, outcome: "success", committed: { events: [] } }
										: { outcome: "failure", reason: "operation-failed" },
								);
							}
						}
					});
				yield* fill("bad", BACKGROUND_SUBMISSION_LIMITS.entries - 3);
				yield* fill("ok", 1);
				tray
					.reserve({ target: journal, binding: binding(), request: request("pending-1") })
					?.start();
				tray
					.reserve({ target: journal, binding: binding(), request: request("pending-2") })
					?.start();
				yield* drain;
				expect(tray.getSnapshot().entries).toHaveLength(BACKGROUND_SUBMISSION_LIMITS.entries);

				const keys = (): readonly string[] =>
					tray.getSnapshot().entries.map(({ label }) => t(label));
				tray.reserve({ target: journal, binding: binding(), request: request("next-1") })?.start();
				yield* drain;
				expect(keys()).not.toContain("Logged ok0");
				expect(keys()).toEqual<unknown>(arrayContaining(["Logged pending-1", "Logged pending-2"]));

				const callsBefore = test.calls.length;
				expect(
					tray.reserve({ target: journal, binding: binding(), request: request("full") }),
				).toBe(undefined);
				yield* drain;
				expect(test.calls).toHaveLength(callsBefore);
				expect(keys()).toHaveLength(BACKGROUND_SUBMISSION_LIMITS.entries);
			}),
		testTimeout,
	);

	it.effect(
		"offers what can follow a save, carries every created event, and undoes them together",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const settled: BackgroundSubmissionOutcome[] = [];
				const offersClosed: boolean[] = [];
				const tray = yield* openTray(test, [], offersClosed);
				const only = () => tray.getSnapshot().entries[0];
				tray
					.reserve({ target: journal, request: request("k1"), binding: binding(settled) })
					?.start();
				yield* drain;
				yield* reply(
					test,
					0,
				)({
					outcome: "success",
					committed: { events: [event("event-1"), event("moved", "update")] },
					value: {
						count: 1,
						followUps: {
							rate: true,
							undo: true,
							context: { entry: "k1" },
							operationSlug: "entry-follow-up",
							more: { label: { key: "activity.more" }, done: { key: "activity.more-done" } },
						},
					},
				});
				expect(present(tray, only()).actions?.map(({ label }) => label)).toEqual<unknown>([
					"Log 2 earlier",
					"Undo",
				]);

				present(tray, only()).actions?.[0]?.onClick();
				yield* drain;
				expect(present(tray, only()).actions?.every(({ disabled }) => disabled)).toBe(true);
				yield* reply(
					test,
					1,
				)({
					outcome: "success",
					committed: { events: [event("event-2"), event("event-3")] },
					value: { count: 2, followUpContext: { more: true, entry: "k1" } },
				});
				expect<string>(present(tray, only()).title).toBe("2 earlier logged");
				present(tray, only()).rating?.onChange(80);
				yield* drain;
				yield* reply(
					test,
					2,
				)({ outcome: "success", value: { count: 1 }, committed: { events: [event("event-4")] } });
				expect(only().followUps?.rating).toBe(80);
				present(tray, only()).actions?.[0]?.onClick();
				yield* drain;
				expect(test.calls[3].invocation.scope.place).toBe("follow-up");
				expect(test.calls[3].invocation.request).toMatchObject({
					operationSlug: "entry-follow-up",
					input: {
						action: { kind: "undo" },
						context: { more: true, entry: "k1" },
						eventIds: ["event-1", "event-2", "event-3", "event-4"],
					},
				});
				yield* reply(
					test,
					3,
				)({ outcome: "success", value: { count: 4 }, committed: { events: [] } });
				expect<string>(present(tray, only()).title).toBe("Undone");
				expect(only().followUps).toBeUndefined();
				expect(settled).toEqual([{ status: "succeeded" }]);
				expect(offersClosed).toEqual([]);
				tray.dismiss(only().id);
				expect(offersClosed).toEqual([true]);
			}),
		testTimeout,
	);

	it.effect(
		"keeps an entry while a person is using it and replaces it with the next save",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const offersClosed: boolean[] = [];
				const tray = yield* openTray(test, [], offersClosed);
				const save = (key: string, index: number) =>
					Effect.gen(function* () {
						tray.reserve({ target: journal, binding: binding(), request: request(key) })?.start();
						yield* drain;
						yield* reply(
							test,
							index,
						)({
							outcome: "success",
							committed: { events: [] },
							value: { followUps: { undo: true, context: null, operationSlug: "entry-follow-up" } },
						});
					});
				yield* save("a", 0);
				const [first] = tray.getSnapshot().entries;
				tray.hold(first.id, true);
				yield* TestClock.adjust(FOLLOW_UP_DISMISS_MS * 2);
				yield* drain;
				expect(tray.getSnapshot().entries).toHaveLength(1);
				yield* save("b", 1);
				expect(tray.getSnapshot().entries.map(({ label }) => t(label))).toEqual<unknown>([
					"Logged b",
				]);
				yield* TestClock.adjust(FOLLOW_UP_DISMISS_MS);
				yield* drain;
				expect(tray.getSnapshot().entries).toEqual([]);
				expect(offersClosed).toEqual([false, false]);
			}),
		testTimeout,
	);

	it.effect(
		"drops entries and interrupts work on disposal",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const tray = yield* openTray(test);
				tray.reserve({ target: journal, binding: binding(), request: request("k1") })?.start();
				yield* drain;
				tray.dispose();
				yield* drain;
				expect(test.interrupted).toEqual(["k1"]);
				expect(tray.getSnapshot().entries).toEqual([]);
				expect(tray.reserve({ target: journal, binding: binding(), request: request("k2") })).toBe(
					undefined,
				);
			}),
		testTimeout,
	);

	it.effect(
		"throttles live-region announcements across a burst",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const tray = yield* openTray(test);
				tray.reserve({ target: journal, binding: binding(), request: request("a") })?.start();
				expect(announcement(tray)).toBe("Journal: Logged a – Saving…");
				for (const key of ["b", "c", "d"]) {
					tray.reserve({ target: journal, binding: binding(), request: request(key) })?.start();
				}
				yield* drain;
				expect(announcement(tray)).toBe("Journal: Logged a – Saving…");

				yield* TestClock.adjust(ANNOUNCEMENT_INTERVAL_MS - 1);
				expect(announcement(tray)).toBe("Journal: Logged a – Saving…");
				yield* TestClock.adjust(1);
				yield* drain;
				expect(announcement(tray)).toBe(
					"3 background updates. Latest: Journal: Logged d – Saving…",
				);

				yield* reply(test, 0)({ value: null, outcome: "success", committed: { events: [] } });
				expect(announcement(tray)).toBe(
					"3 background updates. Latest: Journal: Logged d – Saving…",
				);
				yield* TestClock.adjust(ANNOUNCEMENT_INTERVAL_MS);
				yield* drain;
				expect(announcement(tray)).toBe("Journal: Logged a – Saved");
			}),
		testTimeout,
	);
});

it.effect(
	"keeps a read-only frame across background execution and retries, and settles its refusal",
	() =>
		Effect.gen(function* () {
			const test = harness();
			const tray = yield* openTray(test);
			const settled: BackgroundSubmissionOutcome[] = [];
			const reservation = tray.reserve({
				binding: binding(settled),
				request: request("preview-write"),
				target: { ...journal, readOnlyFrame: true },
			});
			expect(reservation).toBeDefined();
			reservation?.start();
			yield* drain;
			expect(test.calls[0].invocation.scope.readOnlyFrame).toBe(true);
			yield* reply(test, 0)({ outcome: "failure", reason: "transport" });
			expect(tray.retry(reservation?.submissionId ?? "", catalog)).toBe(true);
			yield* drain;
			expect(test.calls[1].invocation.scope.readOnlyFrame).toBe(true);
			yield* reply(test, 1)({ outcome: "failure", reason: "read-only-frame" });
			expect(settled.at(-1)).toEqual({ status: "failed", reason: "read-only-frame" });
			expect(tray.retry(reservation?.submissionId ?? "", catalog)).toBe(false);
			const presentation = present(tray, tray.getSnapshot().entries[0]);
			expect(presentation.status).toBe("Previews can't make changes");
			expect(presentation.action).toBeUndefined();
			expect(presentation.detail).toBeUndefined();
			tray.dispose();
		}),
	testTimeout,
);
