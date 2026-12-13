import { describe, expect } from "bun:test";

import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import {
	BACKGROUND_SUBMISSION_LIMITS,
	type BackgroundSubmissionOutcome,
	type PluginBackgroundOperationRequest,
} from "@ryot-io/plugin-client-contract";
import { testCatalog } from "@ryot-io/plugin-client-sdk/testing";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { assert } from "@ryot-io/testing/assert";
import { arrayContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Deferred, Effect, Schema } from "effect";
import { TestClock } from "effect/testing";

import { ServerOrigin } from "#/api/origin";
import { type ApiScope, apiScopeKey } from "#/api/scope";
import { makeAuthorizationState } from "#/modules/auth/authorization";
import { makeStoredTokenSet } from "#/modules/auth/oauth-storage.test-support";
import { OAuthTokenService } from "#/modules/auth/token-service";
import { makeOAuthTokenServiceStub } from "#/modules/auth/token-service.test-layer";
import {
	type CapturedAnswers,
	CaptureRecoveryStorage,
	readCaptureRecoveries,
} from "#/modules/background-submissions/recovery";
import {
	ANNOUNCEMENT_INTERVAL_MS,
	type BackgroundSubmissionBinding,
	type BackgroundSubmissionEntry,
	BackgroundSubmissionService,
	type BackgroundSubmissionTarget,
	type BackgroundSubmissionTray,
	resolveBackgroundSubmissionTarget,
	SUCCESS_DISMISS_MS,
} from "#/modules/background-submissions/service";
import { backgroundSubmissionTrayEntry } from "#/modules/background-submissions/tray";
import { testTranslate } from "#/modules/i18n/provider.test-support";
import { PluginOperationsService } from "#/modules/pages/bridge/operations";

const rejection = { namespace: "fixture", key: "operation.rejected" };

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
		homeSavedView: null,
		hasRootRoute: false,
		clientEntities: null,
		assistantStarters: null,
		pluginId: target.pluginId,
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
			"activity.logged": [
				{ type: 0, value: "Logged " },
				{ type: 1, value: "entry" },
			],
		},
	},
	testCatalog("plugin-tasks", { "plugin.name": "Tasks" }),
	testCatalog("fixture", { "operation.rejected": "Rejected by the plugin" }),
]);

const sessionToken = (jti: string) =>
	`header.${btoa(JSON.stringify({ jti, sub: "user-1", sid: "session-1" })).replaceAll("=", "")}.signature`;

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
	const authorization = makeAuthorizationState();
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
	const tokens = makeOAuthTokenServiceStub({ authorization });
	const values = new Map<string, string>();
	const storage = {
		getItem: (key: string) => values.get(key) ?? null,
		removeItem: (key: string) => void values.delete(key),
		setItem: (key: string, value: string) => void values.set(key, value),
	};
	return { calls, tokens, storage, operations, interrupted, authorization };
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

const openTray = (test: ReturnType<typeof harness>, hints: string[] = []) =>
	Effect.gen(function* () {
		const service = yield* BackgroundSubmissionService;
		return yield* service.open({ scope, onSucceeded: () => hints.push("hint") });
	}).pipe(
		Effect.provideServiceEffect(BackgroundSubmissionService, BackgroundSubmissionService.make),
		Effect.provideService(PluginOperationsService, test.operations),
		Effect.provideService(OAuthTokenService, test.tokens),
		Effect.provideService(CaptureRecoveryStorage, test.storage),
	);

const binding = (settled: BackgroundSubmissionOutcome[] = []): BackgroundSubmissionBinding => ({
	session: {},
	settle: (_id, outcome) => settled.push(outcome),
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

				expect(tray.retry(entry.id, catalog)).toBe(true);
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
		"offers Retry for an unconfirmed submission and resends the same input and key",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const tray = yield* openTray(test);
				tray.reserve({ target: journal, binding: binding(), request: request("k1") })?.start();
				yield* drain;
				yield* reply(test, 0)({ outcome: "failure", reason: "transport" });
				const [entry] = tray.getSnapshot().entries;
				const presented = present(tray, entry);
				expect(presented).toMatchObject({
					tone: "error",
					source: "Journal",
					title: "Logged k1",
					action: { label: "Try again" },
					status: "Couldn't confirm it was saved",
					detail: "It may have been saved. Retrying won't save it twice.",
				});

				presented.action?.onClick();
				yield* drain;
				expect(test.calls[1].invocation.request).toEqual(test.calls[0].invocation.request);
			}),
		testTimeout,
	);

	it.effect(
		"keeps rejections and declared failures final with their reason",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const settled: BackgroundSubmissionOutcome[] = [];
				const tray = yield* openTray(test);
				tray
					.reserve({ target: journal, request: request("k1"), binding: binding(settled) })
					?.start();
				tray
					.reserve({ target: journal, request: request("k2"), binding: binding(settled) })
					?.start();
				yield* drain;
				yield* reply(
					test,
					0,
				)({ outcome: "failure", message: rejection, reason: "operation-rejected" });
				yield* reply(test, 1)({ outcome: "failure", reason: "operation-failed" });
				const [rejected, failed] = tray.getSnapshot().entries;
				expect(settled).toEqual([
					{ status: "failed", message: rejection, reason: "operation-rejected" },
					{ status: "failed", reason: "operation-failed" },
				]);
				for (const entry of [rejected, failed]) {
					expect(tray.retry(entry.id, catalog)).toBe(false);
				}
				expect(present(tray, rejected)).toMatchObject({
					action: undefined,
					status: "Not saved",
					detail: "Rejected by the plugin",
				});
				expect(test.calls).toHaveLength(2);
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
					detail: "It was not saved. Reload, then try again.",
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
		"evicts only the oldest success when full and never a pending entry",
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
				yield* fill("ok", 2);
				yield* fill("bad", BACKGROUND_SUBMISSION_LIMITS.entries - 4);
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
				expect(keys()).toContain("Logged ok1");
				tray.reserve({ target: journal, binding: binding(), request: request("next-2") })?.start();
				yield* drain;
				expect(keys()).not.toContain("Logged ok1");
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
		"empties the tray and interrupts work when the same user logs in again",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const settled: BackgroundSubmissionOutcome[] = [];
				const server = test.authorization.forServer(scope.serverUrl);
				server.replace(makeStoredTokenSet({ accessToken: "first" }));
				const tray = yield* openTray(test);
				tray
					.reserve({ target: journal, request: request("k1"), binding: binding(settled) })
					?.start();
				tray
					.reserve({ target: journal, request: request("k2"), binding: binding(settled) })
					?.start();
				yield* drain;
				yield* reply(test, 0)({ outcome: "failure", reason: "transport" });
				expect(tray.getSnapshot().entries).toHaveLength(2);

				server.replace(null);
				server.replace(makeStoredTokenSet({ accessToken: "second" }));
				yield* drain;
				expect(tray.getSnapshot().entries).toEqual([]);
				expect(test.interrupted).toEqual(["k2"]);
				expect(settled).toEqual([{ status: "failed", reason: "transport" }]);

				tray.reserve({ target: journal, binding: binding(), request: request("k3") })?.start();
				yield* drain;
				expect<readonly string[]>(tray.getSnapshot().entries.map(({ label }) => t(label))).toEqual([
					"Logged k3",
				]);
			}),
		testTimeout,
	);

	it.effect(
		"keeps entries and pending work when another tab rotates the same session's tokens",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const settled: BackgroundSubmissionOutcome[] = [];
				const server = test.authorization.forServer(scope.serverUrl);
				server.replace(makeStoredTokenSet({ accessToken: sessionToken("access-1") }));
				const tray = yield* openTray(test);
				tray
					.reserve({ target: journal, request: request("k1"), binding: binding(settled) })
					?.start();
				yield* drain;

				server.observe(makeStoredTokenSet({ accessToken: sessionToken("access-2") }));
				yield* drain;
				expect(test.interrupted).toEqual([]);
				expect<readonly string[]>(tray.getSnapshot().entries.map(({ label }) => t(label))).toEqual([
					"Logged k1",
				]);

				yield* reply(test, 0)({ value: null, outcome: "success", committed: { events: [] } });
				expect(settled).toEqual([{ status: "succeeded" }]);
				tray.reserve({ target: journal, binding: binding(), request: request("k2") })?.start();
				yield* drain;
				expect<readonly string[]>(
					tray.getSnapshot().entries.map(({ label }) => t(label)),
				).toEqual<unknown>(arrayContaining(["Logged k1", "Logged k2"]));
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
				expect(announcement(tray)).toBe("Journal: Logged a. Saving….");
				for (const key of ["b", "c", "d"]) {
					tray.reserve({ target: journal, binding: binding(), request: request(key) })?.start();
				}
				yield* drain;
				expect(announcement(tray)).toBe("Journal: Logged a. Saving….");

				yield* TestClock.adjust(ANNOUNCEMENT_INTERVAL_MS - 1);
				expect(announcement(tray)).toBe("Journal: Logged a. Saving….");
				yield* TestClock.adjust(1);
				yield* drain;
				expect(announcement(tray)).toBe(
					"3 background updates. Latest: Journal: Logged d. Saving….",
				);

				yield* reply(test, 0)({ value: null, outcome: "success", committed: { events: [] } });
				expect(announcement(tray)).toBe(
					"3 background updates. Latest: Journal: Logged d. Saving….",
				);
				yield* TestClock.adjust(ANNOUNCEMENT_INTERVAL_MS);
				yield* drain;
				expect(announcement(tray)).toBe("Journal: Logged a. Saved.");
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

const field = (id: string, name: string) =>
	({ id, name, options: [], kind: "text", maximum: null, retired: false }) as const;

describe("unconfirmed private answers", () => {
	const recoveriesKey = `ryot:capture-recoveries:${apiScopeKey(scope)}`;
	const captured: CapturedAnswers = {
		title: "Dune",
		fields: [field("mood", "Mood"), field("energy", "Energy")],
		capture: {
			revision: 2,
			key: "v:journal",
			answers: { mood: "Calm" },
			scope: "test/journal:item:viewing",
		},
	};
	const reserveCaptured = (tray: BackgroundSubmissionTray, key: string) =>
		tray.reserve({ captured, target: journal, binding: binding(), request: request(key) });

	it.effect(
		"keeps only the answers and their questions from a save that wasn't confirmed",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const tray = yield* openTray(test);
				const reservation = reserveCaptured(tray, "k1");
				expect(readCaptureRecoveries(test.storage, scope)).toEqual([]);

				assert(reservation !== undefined);
				reservation.start();
				yield* drain;
				expect(test.calls[0].invocation.capture).toEqual(captured.capture);
				const kept = readCaptureRecoveries(test.storage, scope);
				expect(kept).toEqual([
					{
						title: "Dune",
						answers: { mood: "Calm" },
						id: reservation.submissionId,
						fields: [field("mood", "Mood")],
						savedAt: "2026-10-25T08:00:00.000Z",
					},
				]);
				expect(tray.getSnapshot().recoveries).toEqual([]);

				yield* reply(
					test,
					0,
				)({ outcome: "failure", reason: "changes-conflict", conflict: "state-conflict" });
				expect(tray.getSnapshot().recoveries).toEqual(kept);
				tray.dismiss(tray.getSnapshot().entries[0].id);
				expect(tray.getSnapshot().recoveries).toEqual(kept);

				const reloaded = yield* openTray(test);
				expect(reloaded.getSnapshot().recoveries).toEqual(kept);
				reloaded.releaseRecovery(kept[0].id);
				expect(reloaded.getSnapshot().recoveries).toEqual([]);
				expect(test.storage.getItem(recoveriesKey)).toBeNull();
			}),
		testTimeout,
	);

	it.effect(
		"forgets the answers once a retried save is confirmed",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const tray = yield* openTray(test);
				reserveCaptured(tray, "k1")?.start();
				yield* drain;
				yield* reply(test, 0)({ outcome: "failure", reason: "transport" });
				expect(tray.getSnapshot().recoveries).toHaveLength(1);

				tray.retry(tray.getSnapshot().entries[0].id, catalog);
				yield* drain;
				expect(tray.getSnapshot().recoveries).toEqual([]);
				yield* reply(test, 1)({ value: null, outcome: "success", committed: { events: [] } });
				expect(tray.getSnapshot().recoveries).toEqual([]);
				expect(readCaptureRecoveries(test.storage, scope)).toEqual([]);
			}),
		testTimeout,
	);

	it.effect(
		"keeps nothing for a save without answers",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const tray = yield* openTray(test);
				tray
					.reserve({
						target: journal,
						binding: binding(),
						request: request("k1"),
						captured: { ...captured, capture: { ...captured.capture, answers: {} } },
					})
					?.start();
				yield* drain;
				yield* reply(test, 0)({ outcome: "failure", reason: "transport" });
				expect(tray.getSnapshot().recoveries).toEqual([]);
				expect(readCaptureRecoveries(test.storage, scope)).toEqual([]);
			}),
		testTimeout,
	);

	it.effect(
		"forgets the answers when the person signs out",
		() =>
			Effect.gen(function* () {
				const test = harness();
				const server = test.authorization.forServer(scope.serverUrl);
				server.replace(makeStoredTokenSet({ accessToken: sessionToken("access-1") }));
				const tray = yield* openTray(test);
				reserveCaptured(tray, "k1")?.start();
				yield* drain;
				yield* reply(test, 0)({ outcome: "failure", reason: "transport" });
				expect(tray.getSnapshot().recoveries).toHaveLength(1);

				server.replace(null);
				yield* drain;
				expect(tray.getSnapshot().recoveries).toEqual([]);
				expect(readCaptureRecoveries(test.storage, scope)).toEqual([]);
			}),
		testTimeout,
	);

	it("ignores stored answers that don't match their questions", () => {
		const test = harness();
		const stored = {
			title: "Dune",
			id: "recovery-1",
			answers: { energy: "High" },
			fields: [field("mood", "Mood")],
			savedAt: "2026-10-25T08:00:00.000Z",
		};
		test.storage.setItem(recoveriesKey, JSON.stringify([stored]));
		expect(readCaptureRecoveries(test.storage, scope)).toEqual([]);
		test.storage.setItem(recoveriesKey, "{");
		expect(readCaptureRecoveries(test.storage, scope)).toEqual([]);
		test.storage.setItem(recoveriesKey, JSON.stringify([{ ...stored, answers: { mood: "Calm" } }]));
		expect(readCaptureRecoveries(test.storage, scope)).toEqual([
			{ ...stored, answers: { mood: "Calm" } },
		]);
	});
});
