import type { CaptureAnswers } from "@ryot-io/contract/modules/applications/schemas";
import type {
	ClientPageOperationTarget,
	PreparedClientPage,
} from "@ryot-io/contract/modules/pages/schemas";
import { type Message, stampNamespace } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	BACKGROUND_SUBMISSION_LIMITS,
	type BackgroundSubmissionFailureClass,
	type BackgroundSubmissionOutcome,
	mayHaveApplied,
	type PluginBackgroundOperationRequest,
	type PluginOperationRequest,
} from "@ryot-io/plugin-client-contract";
import { entitlementRequiredMessage } from "@ryot-io/plugin-ui-sdk";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { createListeners } from "@ryot-io/ts-utils/listeners";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Cause, Clock, Context, Effect, Exit, type Fiber, Layer } from "effect";

import type { ApiScope } from "#/api/scope";
import { oauthTokenSessionKey } from "#/modules/auth/token-identity";
import { OAuthTokenService } from "#/modules/auth/token-service";
import {
	CAPTURE_RECOVERY_LIMIT,
	type CapturedAnswers,
	type CaptureRecovery,
	captureRecovery,
	CaptureRecoveryStorage,
	readCaptureRecoveries,
	writeCaptureRecoveries,
} from "#/modules/background-submissions/recovery";
import {
	type PluginOperationDispatchOutcome,
	PluginOperationsService,
} from "#/modules/pages/bridge/operations";

export const SUCCESS_DISMISS_MS = 6_000;
export const ANNOUNCEMENT_INTERVAL_MS = 2_000;

export type BackgroundSubmissionTarget = ClientPageOperationTarget & {
	readonly pluginName: Message;
	readonly readOnlyFrame?: true;
};

export type BackgroundSubmissionReservation = {
	readonly start: () => void;
	readonly cancel: () => void;
	readonly submissionId: string;
};

export type BackgroundSubmissionBinding = {
	readonly session: object;
	readonly settle: (submissionId: string, outcome: BackgroundSubmissionOutcome) => void;
};

export type BackgroundSubmissionEntry = {
	readonly id: string;
	readonly label: Message;
	readonly pluginName: Message;
	readonly installationId: string;
	readonly transportSeen: boolean;
	readonly state: BackgroundSubmissionState;
};

type BackgroundSubmissionState =
	| { readonly status: "pending" }
	| { readonly status: "succeeded" }
	| Extract<BackgroundSubmissionOutcome, { readonly status: "failed" }>;

type BackgroundSubmissionSnapshot = {
	readonly announcement: Message | undefined;
	readonly recoveries: readonly CaptureRecovery[];
	readonly entries: readonly BackgroundSubmissionEntry[];
};

type SubmissionRecord = {
	reserved: boolean;
	readonly id: string;
	transportSeen: boolean;
	readonly label: Message;
	readonly session: object;
	state: BackgroundSubmissionState;
	readonly capture?: CaptureAnswers;
	readonly recovery?: CaptureRecovery;
	readonly request: PluginOperationRequest;
	readonly target: BackgroundSubmissionTarget;
	fiber: undefined | Fiber.Fiber<unknown, unknown>;
	readonly settle: BackgroundSubmissionBinding["settle"];
};

export const isRetryable = (state: BackgroundSubmissionState) =>
	state.status === "failed" && mayHaveApplied(state.reason);

export const resolveBackgroundSubmissionTarget = (
	identity: Pick<PreparedClientPage["identity"], "contributors" | "operationTargets">,
	catalog: PluginClientCatalog,
	packageId: string,
): undefined | BackgroundSubmissionTarget => {
	const target = identity.operationTargets.find((candidate) => candidate.packageId === packageId);
	const contributor = identity.contributors.find(
		(candidate) =>
			candidate.kind === "plugin" &&
			candidate.packageId === packageId &&
			candidate.installationId === target?.installationId &&
			candidate.pluginId === target.pluginId,
	);
	const plugin = catalog.find((entry) => entry.installationId === target?.installationId);
	return target === undefined || contributor === undefined || plugin === undefined
		? undefined
		: { ...target, pluginName: plugin.name };
};

const settledState = (outcome: PluginOperationDispatchOutcome): BackgroundSubmissionState => {
	if (outcome.outcome === "stale-session") {
		return { status: "failed", reason: "app-updated" };
	}
	if (outcome.outcome === "failure") {
		const { outcome: _failure, ...failure } = outcome;
		return { ...failure, status: "failed" };
	}
	return { status: "succeeded" };
};

const wireOutcome = (state: BackgroundSubmissionState): undefined | BackgroundSubmissionOutcome => {
	if (state.status === "pending") {
		return undefined;
	}
	if (state.status !== "failed") {
		return { status: state.status };
	}
	return state;
};

const failureStatus = {
	"entitlement-required": entitlementRequiredMessage("pro"),
	transport: kernelMessage("client.background-submissions.status.transport"),
	"app-updated": kernelMessage("client.background-submissions.status.app-updated"),
	"changes-conflict": kernelMessage("client.background-submissions.status.changed"),
	"operation-failed": kernelMessage("client.background-submissions.status.not-saved"),
	"operation-rejected": kernelMessage("client.background-submissions.status.not-saved"),
	"read-only-frame": kernelMessage("client.background-submissions.status.read-only-frame"),
	"malformed-result": kernelMessage("client.background-submissions.status.malformed-result"),
} as const satisfies Record<BackgroundSubmissionFailureClass, Message>;

const settledStatus = {
	pending: kernelMessage("common.status.saving"),
	succeeded: kernelMessage("client.background-submissions.status.saved"),
} as const satisfies Record<"pending" | "succeeded", Message>;

export const backgroundSubmissionStatus = ({ state }: BackgroundSubmissionEntry): Message =>
	state.status === "failed" ? failureStatus[state.reason] : settledStatus[state.status];

const announcementText = (entry: BackgroundSubmissionEntry) =>
	kernelMessage("client.background-submissions.announcement", {
		label: entry.label,
		plugin: entry.pluginName,
		status: backgroundSubmissionStatus(entry),
	});

export type BackgroundSubmissionTray = {
	readonly dispose: () => void;
	readonly dismiss: (id: string) => void;
	readonly releaseRecovery: (id: string) => void;
	readonly getSnapshot: () => BackgroundSubmissionSnapshot;
	readonly subscribe: (listener: () => void) => () => void;
	readonly retry: (id: string, catalog: PluginClientCatalog) => boolean;
	readonly reserve: (submission: {
		readonly captured?: CapturedAnswers;
		readonly target: BackgroundSubmissionTarget;
		readonly binding: BackgroundSubmissionBinding;
		readonly request: PluginBackgroundOperationRequest;
	}) => undefined | BackgroundSubmissionReservation;
};

export class BackgroundSubmissionService extends Context.Service<BackgroundSubmissionService>()(
	"@ryot-io/kernel-client/modules/background-submissions/service/BackgroundSubmissionService",
	{
		make: Effect.gen(function* () {
			const operations = yield* PluginOperationsService;
			const tokens = yield* OAuthTokenService;

			const open = Effect.fn("BackgroundSubmissionService.open")(function* (options: {
				readonly scope: ApiScope;
				readonly onSucceeded: () => void;
			}) {
				const context = yield* Effect.context();
				const storage = yield* CaptureRecoveryStorage;
				const runFork = Effect.runForkWith(context);
				const now = () => Effect.runSyncWith(context)(Clock.currentTimeMillis);
				const authorization = tokens.authorization.forServer(options.scope.serverUrl);
				let login = authorization.current;
				let loginSession = login.browser?.session ?? oauthTokenSessionKey(login.tokens);
				let disposed = false;
				const records = new Map<string, SubmissionRecord>();
				const timers = new Set<Fiber.Fiber<unknown, unknown>>();
				const listeners = createListeners();
				let announcement: Message | undefined;
				let announcedAt: number | undefined;
				let queued: Message[] = [];
				let announcing: undefined | Fiber.Fiber<unknown, unknown>;
				let recoveries = readCaptureRecoveries(storage, options.scope);
				let snapshot: BackgroundSubmissionSnapshot = { recoveries, entries: [], announcement };

				const toEntry = (record: SubmissionRecord): BackgroundSubmissionEntry => ({
					id: record.id,
					state: record.state,
					label: record.label,
					transportSeen: record.transportSeen,
					pluginName: record.target.pluginName,
					installationId: record.target.installationId,
				});
				const publish = () => {
					snapshot = {
						announcement,
						entries: [...records.values()].filter((record) => !record.reserved).map(toEntry),
						recoveries: recoveries.filter(
							(recovery) => records.get(recovery.id)?.state.status !== "pending",
						),
					};
					listeners.notify();
				};
				const keepRecoveries = (next: readonly CaptureRecovery[]) => {
					recoveries = next.slice(0, CAPTURE_RECOVERY_LIMIT);
					writeCaptureRecoveries(storage, options.scope, recoveries);
				};
				const releaseRecovery = (id: string) => {
					if (recoveries.some((recovery) => recovery.id === id)) {
						keepRecoveries(recoveries.filter((recovery) => recovery.id !== id));
					}
				};
				const schedule = (delayMs: number, run: () => void) => {
					const fiber: Fiber.Fiber<void> = runFork(
						Effect.sleep(delayMs).pipe(
							Effect.andThen(Effect.sync(run)),
							Effect.ensuring(Effect.sync(() => timers.delete(fiber))),
						),
					);
					timers.add(fiber);
					return fiber;
				};
				const flushAnnouncements = () => {
					announcing = undefined;
					if (queued.length === 0) {
						return;
					}
					const latest = queued.at(-1);
					announcement =
						queued.length === 1 || latest === undefined
							? latest
							: kernelMessage("client.background-submissions.announcement-burst", {
									latest,
									count: queued.length,
								});
					queued = [];
					announcedAt = now();
					publish();
				};
				const announce = (record: SubmissionRecord) => {
					queued.push(announcementText(toEntry(record)));
					if (announcing !== undefined) {
						return;
					}
					const wait =
						announcedAt === undefined
							? 0
							: Math.max(0, announcedAt + ANNOUNCEMENT_INTERVAL_MS - now());
					if (wait === 0) {
						flushAnnouncements();
						return;
					}
					announcing = schedule(wait, flushAnnouncements);
				};
				const inFlight = (session?: object) =>
					[...records.values()].filter(
						(record) =>
							record.state.status === "pending" &&
							(session === undefined || record.session === session),
					).length;
				const settle = (record: SubmissionRecord, state: BackgroundSubmissionState) => {
					record.fiber = undefined;
					record.state = state;
					if (state.status === "failed" && state.reason === "transport") {
						record.transportSeen = true;
					}
					const outcome = wireOutcome(state);
					if (outcome !== undefined) {
						try {
							record.settle(record.id, outcome);
						} catch {
							/* Delivery to a departed document is best effort. */
						}
					}
					if (state.status === "succeeded") {
						releaseRecovery(record.id);
						options.onSucceeded();
						schedule(SUCCESS_DISMISS_MS, () => {
							if (records.get(record.id)?.state.status === "succeeded") {
								records.delete(record.id);
								publish();
							}
						});
					}
					announce(record);
					publish();
				};
				const attempt = (record: SubmissionRecord) => {
					record.state = { status: "pending" };
					record.fiber = runFork(
						operations
							.invoke({
								request: record.request,
								...(record.capture ? { capture: record.capture } : {}),
								contentHash: record.target.contentHash,
								scope: record.target.readOnlyFrame
									? { ...options.scope, readOnlyFrame: record.target.readOnlyFrame }
									: options.scope,
							})
							.pipe(
								Effect.onExit((exit) =>
									Effect.sync(() => {
										if (Exit.isSuccess(exit)) {
											settle(record, settledState(exit.value));
										} else if (!Cause.hasInterruptsOnly(exit.cause)) {
											settle(record, { status: "failed", reason: "transport" });
										}
									}),
								),
							),
					);
				};
				const clear = () => {
					for (const record of records.values()) {
						record.fiber?.interruptUnsafe();
					}
					for (const timer of timers) {
						timer.interruptUnsafe();
					}
					records.clear();
					timers.clear();
					queued = [];
					announcing = undefined;
					announcement = undefined;
					announcedAt = undefined;
					publish();
				};
				const syncLogin = () => {
					if (authorization.isCurrent(login)) {
						return;
					}
					login = authorization.current;
					const next = login.browser?.session ?? oauthTokenSessionKey(login.tokens);
					if (next !== loginSession) {
						loginSession = next;
						keepRecoveries([]);
						clear();
					}
				};
				const releaseLogin = authorization.store.subscribe(syncLogin);
				const admit = () => {
					if (records.size < BACKGROUND_SUBMISSION_LIMITS.entries) {
						return true;
					}
					const evictable = [...records.values()].find(
						(record) => !record.reserved && record.state.status === "succeeded",
					);
					if (evictable === undefined) {
						return false;
					}
					records.delete(evictable.id);
					return true;
				};

				const tray: BackgroundSubmissionTray = {
					getSnapshot: () => snapshot,
					subscribe: listeners.subscribe,
					releaseRecovery: (id) => {
						releaseRecovery(id);
						publish();
					},
					dispose: () => {
						if (disposed) {
							return;
						}
						disposed = true;
						releaseLogin();
						clear();
						listeners.clear();
					},
					dismiss: (id) => {
						const record = records.get(id);
						if (record !== undefined && !record.reserved && record.state.status !== "pending") {
							records.delete(id);
							publish();
						}
					},
					retry: (id, catalog) => {
						const record = records.get(id);
						if (
							record === undefined ||
							!isRetryable(record.state) ||
							inFlight() >= BACKGROUND_SUBMISSION_LIMITS.inFlightPerService ||
							!catalog.some(
								({ pluginId, installationId }) =>
									installationId === record.target.installationId &&
									pluginId === record.target.pluginId,
							)
						) {
							return false;
						}
						attempt(record);
						announce(record);
						publish();
						return true;
					},
					reserve: ({ target, binding, request, captured }) => {
						syncLogin();
						if (
							disposed ||
							inFlight() >= BACKGROUND_SUBMISSION_LIMITS.inFlightPerService ||
							inFlight(binding.session) >= BACKGROUND_SUBMISSION_LIMITS.inFlightPerSession ||
							!admit()
						) {
							return undefined;
						}
						const id = createUuid();
						const recovery = captured && captureRecovery(id, request.submittedAt, captured);
						const record: SubmissionRecord = {
							...(captured ? { capture: captured.capture } : {}),
							...(recovery ? { recovery } : {}),
							id,
							target,
							reserved: true,
							fiber: undefined,
							transportSeen: false,
							settle: binding.settle,
							session: binding.session,
							state: { status: "pending" },
							label: stampNamespace(target.pluginId, request.label),
							request: {
								input: request.input,
								packageId: request.packageId,
								submittedAt: request.submittedAt,
								operationSlug: request.operationSlug,
								idempotencyKey: request.idempotencyKey,
							},
						};
						records.set(record.id, record);
						publish();
						return {
							submissionId: record.id,
							cancel: () => {
								if (records.get(record.id) === record && record.reserved) {
									records.delete(record.id);
									publish();
								}
							},
							start: () => {
								if (records.get(record.id) !== record || !record.reserved) {
									return;
								}
								record.reserved = false;
								if (record.recovery !== undefined) {
									keepRecoveries([
										record.recovery,
										...recoveries.filter((kept) => kept.id !== record.id),
									]);
								}
								attempt(record);
								announce(record);
								publish();
							},
						};
					},
				};
				return tray;
			});

			return { open };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
