import type {
	ClientPageOperationTarget,
	PreparedClientPage,
} from "@ryot-io/contract/modules/pages/schemas";
import {
	type OperationFollowUpAction,
	OperationFollowUpResult,
	OperationFollowUps,
} from "@ryot-io/contract/modules/plugins/follow-ups";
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
import { Cause, Clock, Context, Effect, Exit, type Fiber, Layer, Option, Schema } from "effect";

import type { ApiScope } from "#/api/scope";
import { currentUsagePlace } from "#/modules/analytics/place";
import {
	type PluginOperationDispatchOutcome,
	PluginOperationsService,
} from "#/modules/pages/bridge/operations";

export const SUCCESS_DISMISS_MS = 6_000;
export const FOLLOW_UP_DISMISS_MS = 12_000;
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
	readonly followUps: undefined | BackgroundFollowUps;
};

type SavedResult = Extract<PluginOperationDispatchOutcome, { readonly outcome: "success" }>;

type BackgroundSubmissionSnapshot = {
	readonly announcement: Message | undefined;
	readonly entries: readonly BackgroundSubmissionEntry[];
};

type BackgroundFollowUps = Pick<OperationFollowUps, "date" | "rate" | "undo"> & {
	readonly rating: null | number;
	readonly more: Message | undefined;
};

type BackgroundSubmissionState =
	| { readonly status: "pending" }
	| { readonly status: "succeeded" }
	| Extract<BackgroundSubmissionOutcome, { readonly status: "failed" }>;

type SubmissionRecord = {
	held: boolean;
	label: Message;
	reserved: boolean;
	readonly id: string;
	rating: null | number;
	transportSeen: boolean;
	place: ApiScope["place"];
	readonly session: object;
	request: PluginOperationRequest;
	/** Whether the entry offers things to do next and nobody has done any of them. */
	offering: boolean;
	state: BackgroundSubmissionState;
	createdEventIds: readonly string[];
	followUps: undefined | OperationFollowUps;
	readonly target: BackgroundSubmissionTarget;
	fiber: undefined | Fiber.Fiber<unknown, unknown>;
	followingUp: undefined | OperationFollowUpAction;
	dismissal: undefined | Fiber.Fiber<unknown, unknown>;
	readonly settle: BackgroundSubmissionBinding["settle"];
};

const decodeFollowUps = Schema.decodeUnknownOption(
	Schema.Struct({ followUps: OperationFollowUps }),
);

const decodeFollowUpResult = Schema.decodeUnknownOption(OperationFollowUpResult);

const createdEventIds = ({ committed }: SavedResult) =>
	committed.events.flatMap(({ kind, eventId }) => (kind === "create" ? [eventId] : []));

const followUpLabels = {
	undo: kernelMessage("common.action.undo"),
	rate: kernelMessage("client.background-submissions.follow-up.rate"),
	date: kernelMessage("client.background-submissions.follow-up.change-date"),
} as const satisfies Record<Exclude<OperationFollowUpAction["kind"], "more">, Message>;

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
	"malformed-result": kernelMessage("client.background-submissions.status.transport"),
	"operation-rejected": kernelMessage("client.background-submissions.status.not-saved"),
	"read-only-frame": kernelMessage("client.background-submissions.status.read-only-frame"),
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
	readonly hold: (id: string, held: boolean) => void;
	readonly getSnapshot: () => BackgroundSubmissionSnapshot;
	readonly subscribe: (listener: () => void) => () => void;
	readonly retry: (id: string, catalog: PluginClientCatalog) => boolean;
	readonly followUp: (id: string, action: OperationFollowUpAction) => boolean;
	readonly reserve: (submission: {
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

			const open = Effect.fn("BackgroundSubmissionService.open")(function* (options: {
				readonly scope: ApiScope;
				readonly onSucceeded: () => void;
				/** Someone did something an entry offered, or the entry is gone without that. */
				readonly onOffersClosed: (used: boolean) => void;
			}) {
				const context = yield* Effect.context();
				const runFork = Effect.runForkWith(context);
				const now = () => Effect.runSyncWith(context)(Clock.currentTimeMillis);
				let disposed = false;
				const records = new Map<string, SubmissionRecord>();
				const timers = new Set<Fiber.Fiber<unknown, unknown>>();
				const listeners = createListeners();
				let announcement: Message | undefined;
				let announcedAt: number | undefined;
				let queued: Message[] = [];
				let announcing: undefined | Fiber.Fiber<unknown, unknown>;
				let snapshot: BackgroundSubmissionSnapshot = { entries: [], announcement };

				const toEntry = (record: SubmissionRecord): BackgroundSubmissionEntry => ({
					id: record.id,
					state: record.state,
					label: record.label,
					transportSeen: record.transportSeen,
					pluginName: record.target.pluginName,
					installationId: record.target.installationId,
					followUps:
						record.followUps === undefined || record.state.status === "failed"
							? undefined
							: {
									rating: record.rating,
									date: record.followUps.date,
									rate: record.followUps.rate,
									undo: record.followUps.undo,
									more:
										record.followUps.more === undefined
											? undefined
											: stampNamespace(record.target.pluginId, record.followUps.more.label),
								},
				});
				const publish = () => {
					snapshot = {
						announcement,
						entries: [...records.values()].filter((record) => !record.reserved).map(toEntry),
					};
					listeners.notify();
				};
				const closeOffers = (record: SubmissionRecord, used: boolean) => {
					if (record.offering) {
						record.offering = false;
						options.onOffersClosed(used);
					}
				};
				const remove = (record: SubmissionRecord) => {
					records.delete(record.id);
					closeOffers(record, false);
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
				const scheduleDismissal = (record: SubmissionRecord) => {
					record.dismissal?.interruptUnsafe();
					record.dismissal = undefined;
					if (record.held || record.state.status !== "succeeded") {
						return;
					}
					record.dismissal = schedule(
						record.followUps === undefined ? SUCCESS_DISMISS_MS : FOLLOW_UP_DISMISS_MS,
						() => {
							if (records.get(record.id)?.state.status === "succeeded") {
								remove(record);
								publish();
							}
						},
					);
				};
				/** Applies a saved result to the entry: what was done, and what can still be done. */
				const applyResult = (record: SubmissionRecord, saved: SavedResult) => {
					const action = record.followingUp;
					record.followingUp = undefined;
					if (action === undefined) {
						record.followUps = Option.getOrUndefined(decodeFollowUps(saved.value))?.followUps;
						record.createdEventIds = createdEventIds(saved);
						record.offering = record.followUps !== undefined;
						return;
					}
					record.createdEventIds = [...record.createdEventIds, ...createdEventIds(saved)];
					const next = Option.getOrUndefined(decodeFollowUpResult(saved.value))?.followUpContext;
					if (record.followUps !== undefined && next !== undefined) {
						record.followUps = { ...record.followUps, context: next };
					}
					switch (action.kind) {
						case "undo":
							record.followUps = undefined;
							record.label = kernelMessage("client.background-submissions.follow-up.undone");
							return;
						case "rate":
							record.rating = action.rating;
							record.label = kernelMessage("client.background-submissions.follow-up.rated");
							return;
						case "date":
							record.label = kernelMessage("client.background-submissions.follow-up.date-changed");
							return;
						case "more": {
							if (record.followUps?.more !== undefined) {
								const { more, ...rest } = record.followUps;
								record.label = stampNamespace(record.target.pluginId, more.done);
								record.followUps = rest;
							}
						}
					}
				};
				const settle = (record: SubmissionRecord, outcome: PluginOperationDispatchOutcome) => {
					if (disposed) {
						return;
					}
					const state = settledState(outcome);
					const followingUp = record.followingUp !== undefined;
					record.fiber = undefined;
					record.state = state;
					if (outcome.outcome === "success") {
						applyResult(record, outcome);
					}
					if (state.status === "failed" && state.reason === "transport") {
						record.transportSeen = true;
					}
					const settled = followingUp ? undefined : wireOutcome(state);
					if (settled !== undefined) {
						try {
							record.settle(record.id, settled);
						} catch {
							/* Delivery to a departed document is best effort. */
						}
					}
					if (state.status === "succeeded") {
						options.onSucceeded();
						for (const other of records.values()) {
							if (other !== record && other.state.status === "succeeded") {
								other.dismissal?.interruptUnsafe();
								remove(other);
							}
						}
						scheduleDismissal(record);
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
								contentHash: record.target.contentHash,
								scope: {
									...options.scope,
									place: record.place,
									...(record.target.readOnlyFrame ? { readOnlyFrame: true } : {}),
								},
							})
							.pipe(
								Effect.onExit((exit) =>
									Effect.sync(() => {
										if (Exit.isSuccess(exit)) {
											settle(record, exit.value);
										} else if (!Cause.hasInterruptsOnly(exit.cause)) {
											settle(record, { outcome: "failure", reason: "transport" });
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
					remove(evictable);
					return true;
				};

				const tray: BackgroundSubmissionTray = {
					getSnapshot: () => snapshot,
					subscribe: listeners.subscribe,
					dispose: () => {
						if (disposed) {
							return;
						}
						disposed = true;
						clear();
						listeners.clear();
					},
					hold: (id, held) => {
						const record = records.get(id);
						if (record !== undefined && record.held !== held) {
							record.held = held;
							scheduleDismissal(record);
						}
					},
					dismiss: (id) => {
						const record = records.get(id);
						if (record !== undefined && !record.reserved && record.state.status !== "pending") {
							remove(record);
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
					followUp: (id, action) => {
						const record = records.get(id);
						if (
							disposed ||
							record?.followUps === undefined ||
							record.state.status !== "succeeded" ||
							inFlight() >= BACKGROUND_SUBMISSION_LIMITS.inFlightPerService
						) {
							return false;
						}
						const submissionId = createUuid();
						const submittedAt = new Date(now()).toISOString();
						record.dismissal?.interruptUnsafe();
						record.dismissal = undefined;
						record.followingUp = action;
						closeOffers(record, true);
						record.place = "follow-up";
						record.label =
							action.kind === "more"
								? (toEntry(record).followUps?.more ?? record.label)
								: followUpLabels[action.kind];
						record.request = {
							submittedAt,
							idempotencyKey: submissionId,
							packageId: record.target.packageId,
							operationSlug: record.followUps.operationSlug,
							input: {
								action,
								submittedAt,
								submissionId,
								context: record.followUps.context,
								eventIds: [...record.createdEventIds],
							},
						};
						attempt(record);
						publish();
						return true;
					},
					reserve: ({ target, binding, request }) => {
						if (
							disposed ||
							inFlight() >= BACKGROUND_SUBMISSION_LIMITS.inFlightPerService ||
							inFlight(binding.session) >= BACKGROUND_SUBMISSION_LIMITS.inFlightPerSession ||
							!admit()
						) {
							return undefined;
						}
						const id = createUuid();
						const record: SubmissionRecord = {
							id,
							target,
							held: false,
							rating: null,
							offering: false,
							reserved: true,
							fiber: undefined,
							createdEventIds: [],
							dismissal: undefined,
							transportSeen: false,
							followUps: undefined,
							followingUp: undefined,
							settle: binding.settle,
							session: binding.session,
							place: currentUsagePlace(),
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
