import type { PluginDeviceRequest, PluginDeviceResult } from "@ryot-io/plugin-client-sdk/plugin";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";
import type { WorkoutEditorDraft } from "../../shared/workout-editor-draft";
import type { ExpectedCountdowns } from "./actions";
import type {
	ReadySnapshot,
	TimerName,
	WorkoutEditorControllerPorts,
	WorkoutEditorControllerSnapshot,
} from "./controller-types";

type TimerSnapshot = {
	readonly key: string;
	readonly clientId: string;
	readonly deadline: string;
	readonly audible: boolean;
};

const timerNames = ["execution", "rest"] as const;
const warningOffsets = [3000, 2000, 1000];

const alertKey = (draftId: string, timer: TimerName) =>
	`fitness-workout-editor:${draftId}:${timer}`;

export const createAlertSynchronizer = (host: {
	readonly isDisposed: () => boolean;
	readonly foreground: () => boolean;
	readonly getSnapshot: () => WorkoutEditorControllerSnapshot;
	readonly updateReady: (update: (current: ReadySnapshot) => ReadySnapshot) => void;
	readonly reconcile: (expected: ExpectedCountdowns) => Effect.Effect<void, unknown>;
	readonly ports: Pick<
		WorkoutEditorControllerPorts,
		"now" | "text" | "device" | "target" | "pluginId" | "schedule"
	>;
}) => {
	const { ports } = host;
	const timerCallbacks = new Map<
		TimerName,
		{ readonly cancel: () => void; readonly snapshot: TimerSnapshot }
	>();
	const alertAttempts = new Map<TimerName, TimerSnapshot>();
	let shortcutSet: boolean | undefined;

	const readNow = Effect.match(ports.now, {
		onSuccess: (now): number | undefined => now,
		onFailure: (error) => {
			host.updateReady((current) => ({ ...current, timerError: error }));
			return undefined;
		},
	});

	const runDevice = (request: PluginDeviceRequest): Effect.Effect<undefined | PluginDeviceResult> =>
		Effect.match(ports.device(request), {
			onSuccess: (result) => result,
			onFailure: (error) => {
				host.updateReady((current) => ({ ...current, deviceError: error }));
				return undefined;
			},
		});

	const syncShortcut = (draft: undefined | WorkoutEditorDraft) => {
		const shouldSet = draft?.mode.kind === "live" && draft.endedAt === undefined;
		if (shouldSet === shortcutSet) {
			return Effect.void;
		}
		return Effect.tap(
			runDevice({
				pluginId: ports.pluginId,
				action: "return-shortcut",
				shortcut: shouldSet
					? { target: ports.target, label: catalogMessage("client.home.draft-live-resume") }
					: null,
			}),
			(result) =>
				Effect.sync(() => {
					if (
						result !== undefined &&
						result.status !== "denied" &&
						result.status !== "unsupported"
					) {
						shortcutSet = shouldSet;
					}
				}),
		);
	};

	const desiredTimer = (draft: WorkoutEditorDraft, timer: TimerName): undefined | TimerSnapshot => {
		const countdown = timer === "execution" ? draft.executionCountdown : draft.restCountdown;
		if (countdown === undefined || countdown.pausedRemainingSeconds !== undefined) {
			return undefined;
		}
		return {
			clientId: countdown.clientId,
			deadline: countdown.deadline,
			key: alertKey(draft.draftId, timer),
			audible: !(
				draft.localPreferences?.muteSounds ??
				host.getSnapshot().context?.settings.muteSounds ??
				false
			),
		};
	};

	const matchesDesiredTimer = (timer: TimerName, wanted: TimerSnapshot) => {
		const snapshot = host.getSnapshot();
		if (snapshot.status !== "ready") {
			return false;
		}
		const current = desiredTimer(snapshot.draft, timer);
		return current?.clientId === wanted.clientId && current.deadline === wanted.deadline;
	};

	const pulseTimerWarning = Effect.fnUntraced(function* (
		timer: TimerName,
		wanted: TimerSnapshot,
		pulseAt: number,
	) {
		const canPulse = () =>
			!host.isDisposed() && host.foreground() && matchesDesiredTimer(timer, wanted);
		if (!canPulse()) {
			return;
		}
		const now = yield* readNow;
		if (now === undefined || !Number.isFinite(now) || now - pulseAt > 500 || !canPulse()) {
			return;
		}
		yield* runDevice({ kind: "impact", action: "haptic" });
	});

	const cancelTimerCallbacks = () => {
		for (const { cancel } of timerCallbacks.values()) {
			cancel();
		}
		timerCallbacks.clear();
	};

	const scheduleTimerCallbacks = (draft: WorkoutEditorDraft) =>
		host.isDisposed()
			? Effect.void
			: Effect.map(readNow, (now) => {
					if (now === undefined) {
						return;
					}
					for (const timer of timerNames) {
						const wanted = desiredTimer(draft, timer);
						const current = timerCallbacks.get(timer);
						if (
							wanted !== undefined &&
							current !== undefined &&
							current.snapshot.clientId === wanted.clientId &&
							current.snapshot.deadline === wanted.deadline
						) {
							continue;
						}
						current?.cancel();
						timerCallbacks.delete(timer);
						if (wanted === undefined) {
							continue;
						}
						const expected =
							timer === "execution"
								? { executionClientId: wanted.clientId }
								: { restClientId: wanted.clientId };
						const { schedule } = ports;
						const cancels: (() => void)[] = [];
						for (const offset of warningOffsets) {
							const pulseAt = Date.parse(wanted.deadline) - offset;
							if (pulseAt > now) {
								cancels.push(
									schedule.after(pulseAt - now, () =>
										schedule.run(
											Effect.ignore(pulseTimerWarning(timer, wanted, pulseAt)),
											() => undefined,
										),
									),
								);
							}
						}
						cancels.push(
							schedule.after(Math.max(0, Date.parse(wanted.deadline) - now), () =>
								schedule.run(Effect.ignore(host.reconcile(expected)), () => undefined),
							),
						);
						const cancel = () => {
							for (const cancelCallback of cancels) {
								cancelCallback();
							}
						};
						timerCallbacks.set(timer, { cancel, snapshot: wanted });
					}
				});

	const cancelAlert = (timer: TimerName, key: string) =>
		Effect.gen(function* () {
			const cancelled = yield* runDevice({ key, action: "cancel", pluginId: ports.pluginId });
			if (cancelled !== undefined && cancelled.status !== "denied") {
				alertAttempts.delete(timer);
			}
		});

	const syncAlerts = (draft: undefined | WorkoutEditorDraft, removedDraftId?: string) =>
		Effect.gen(function* () {
			for (const timer of timerNames) {
				const wanted = draft === undefined ? undefined : desiredTimer(draft, timer);
				const current = alertAttempts.get(timer);
				if (wanted === undefined) {
					const draftId = draft?.draftId ?? removedDraftId;
					const stableKey = draftId === undefined ? undefined : alertKey(draftId, timer);
					for (const key of new Set([stableKey, current?.key])) {
						if (key !== undefined) {
							yield* cancelAlert(timer, key);
						}
					}
					continue;
				}
				if (current !== undefined && current.key !== wanted.key) {
					yield* cancelAlert(timer, current.key);
				}
				const prior = alertAttempts.get(timer);
				if (
					prior?.key === wanted.key &&
					prior.deadline === wanted.deadline &&
					prior.clientId === wanted.clientId &&
					prior.audible === wanted.audible
				) {
					continue;
				}
				const result = yield* runDevice({
					key: wanted.key,
					action: "schedule",
					target: ports.target,
					audible: wanted.audible,
					pluginId: ports.pluginId,
					deadline: wanted.deadline,
					body: ports.text("client.alerts.body", { timer }),
					title: ports.text("client.alerts.title", { timer }),
				});
				if (result === undefined) {
					continue;
				}
				host.updateReady((currentState) => ({
					...currentState,
					deviceError: undefined,
					canAllowExactAlerts: result.canAllowExact === true,
					alertStatus: { ...currentState.alertStatus, [timer]: result.status },
				}));
				alertAttempts.set(timer, wanted);
			}
		});

	const allowExact = Effect.gen(function* () {
		const result = yield* runDevice({ pluginId: ports.pluginId, action: "allow-exact-alerts" });
		return result?.status === "done";
	});

	/** Makes the next synchronization schedule every running alert again. */
	const forgetAttempts = () => {
		alertAttempts.clear();
		host.updateReady((current) => ({ ...current, alertStatus: {}, canAllowExactAlerts: false }));
	};

	return {
		readNow,
		allowExact,
		forgetAttempts,
		dispose: cancelTimerCallbacks,
		synchronize: (draft: undefined | WorkoutEditorDraft, removedDraftId?: string) =>
			Effect.gen(function* () {
				yield* syncAlerts(draft, removedDraftId);
				yield* syncShortcut(draft);
				if (draft === undefined) {
					cancelTimerCallbacks();
				} else {
					yield* scheduleTimerCallbacks(draft);
				}
			}),
	};
};
