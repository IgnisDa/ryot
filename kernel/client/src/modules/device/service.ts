import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";
import type { PluginClientCapability } from "@ryot-io/contract/modules/plugins/manifest/client";
import { stampNamespace } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import type {
	PluginDeviceOutcome,
	PluginDeviceRequest,
	PluginDeviceResult,
	PluginHapticKind,
	PluginNavigationTarget,
} from "@ryot-io/plugin-client-contract";
import { createListeners } from "@ryot-io/ts-utils/listeners";
import { Context, Effect, Exit, Layer, Result, Schema, Scope, Semaphore } from "effect";

import type { ApiScope } from "#/api/scope";
import { apiScopeKey } from "#/api/scope";
import {
	type DeviceState,
	emptyDeviceState,
	MAX_ALERTS,
	MAX_NATIVE_ALERT_ID,
} from "#/modules/device/state";
import { validatePluginLocation } from "#/modules/plugins/catalog/location";
import { devicePermissionKey } from "#/persistence/plugin-permissions";
import { ClientStorage } from "#/persistence/storage";

const MAX_PATH_LENGTH = 512;
const MAX_SEARCH_LENGTH = 1024;

export type AlertChannelNames = { readonly silent: Text; readonly audible: Text };

export type DeviceNavigation = {
	readonly open: (target: PluginNavigationTarget) => void;
	readonly hrefOf: (target: PluginNavigationTarget) => string | undefined;
};

type ScheduleRequest = Extract<PluginDeviceRequest, { action: "schedule" }> & {
	/** The app's address of the target, for an alert that opens the app itself. */
	readonly href: string | undefined;
};

export class DevicePlatformError extends Schema.TaggedError<
	DevicePlatformError,
	{ readonly brand: unique symbol }
>()("DevicePlatformError", { cause: Schema.Unknown }) {}

export const platformError = (cause: unknown) => new DevicePlatformError({ cause });

export class AlertChannelsUnsupported extends Schema.TaggedError<
	AlertChannelsUnsupported,
	{ readonly brand: unique symbol }
>()("AlertChannelsUnsupported", {}) {}

export class DevicePlatform extends Context.Service<
	DevicePlatform,
	{
		readonly haptic: (kind: PluginHapticKind) => Effect.Effect<void>;
		readonly cancel: (id: number) => Effect.Effect<void, DevicePlatformError>;
		readonly awake: (enabled: boolean) => Effect.Effect<void, DevicePlatformError>;
		readonly allowExactAlerts: Effect.Effect<PluginDeviceResult, DevicePlatformError>;
		readonly nameAlertChannels: (
			names: AlertChannelNames,
		) => Effect.Effect<void, DevicePlatformError | AlertChannelsUnsupported>;
		readonly schedule: (
			id: number,
			request: ScheduleRequest,
			isAuthorized: () => boolean,
		) => Effect.Effect<PluginDeviceResult, DevicePlatformError>;
		readonly listen: (
			tap: (id: number) => void,
			foreground: (active: boolean) => void,
			delivered: (id: number) => void,
		) => Effect.Effect<void, DevicePlatformError, Scope.Scope>;
	}
>()("@ryot-io/kernel-client/modules/device/service/DevicePlatform") {}

const installedOwner = (
	contributors: PreparedClientPage["identity"]["contributors"],
	pluginId: string,
) => {
	const owner = contributors.find(
		(contributor) => contributor.kind === "plugin" && contributor.pluginId === pluginId,
	);
	return owner?.kind === "plugin" && owner.installationId !== null
		? { installationId: owner.installationId }
		: undefined;
};

export class DeviceService extends Context.Service<DeviceService>()(
	"@ryot-io/kernel-client/modules/device/service/DeviceService",
	{
		make: Effect.gen(function* () {
			const platform = yield* DevicePlatform;
			const storage = yield* ClientStorage;
			const serviceScope = yield* Effect.scope;
			const runFork = Effect.runForkWith(yield* Effect.context());
			const mutex = Semaphore.makeUnsafe(1);
			const listeners = createListeners();
			const alertListeners = createListeners();
			const demands = new Map<string, { active: boolean; installationId: string }>();
			let state: DeviceState = emptyDeviceState;
			let loaded = false;
			let activeScope: string | undefined;
			let foreground = true;
			let awake = false;
			let pendingTap: number | undefined;
			let listenerScope: undefined | Scope.Closeable;
			let channelNames: undefined | AlertChannelNames;
			let channelsNamed: undefined | AlertChannelNames;
			let navigation: undefined | DeviceNavigation;
			const publish = () => listeners.notify();
			const load = Effect.gen(function* () {
				if (!loaded) {
					state = yield* storage.getDeviceState.pipe(Effect.mapError(platformError));
					loaded = true;
				}
			});
			const commit = Effect.fn("DeviceService.commit")(function* (next: DeviceState) {
				yield* storage.setDeviceState(next).pipe(Effect.mapError(platformError));
				state = next;
				publish();
			});
			const updateAwake = Effect.fn("DeviceService.updateAwake")(function* () {
				const enabled =
					foreground &&
					activeScope !== undefined &&
					[...demands.values()].some((demand) => demand.active);
				if (awake !== enabled) {
					yield* platform.awake(enabled);
					awake = enabled;
				}
			});
			const ensureChannels = Effect.gen(function* () {
				const names = channelNames;
				if (names === undefined || channelsNamed === names) {
					return;
				}
				yield* platform
					.nameAlertChannels(names)
					.pipe(Effect.catchTag("AlertChannelsUnsupported", () => Effect.void));
				channelsNamed = names;
			});
			const routeTap = () => {
				const alert = state.alerts.find(({ id }) => id === pendingTap);
				if (!alert) {
					pendingTap = undefined;
					return;
				}
				if (alert.scope === activeScope && navigation) {
					pendingTap = undefined;
					navigation.open(alert.target);
				}
			};
			const start = mutex.withPermit(
				Effect.gen(function* () {
					yield* load;
					if (listenerScope) {
						return;
					}
					yield* Effect.uninterruptibleMask((restore) =>
						Effect.gen(function* () {
							const registration = yield* Scope.fork(serviceScope);
							yield* restore(
								platform.listen(
									(id) => {
										pendingTap = id;
										routeTap();
									},
									(active) => {
										foreground = active;
										runFork(mutex.withPermit(updateAwake()));
									},
									(id) => {
										if (
											state.alerts.some((alert) => alert.id === id && alert.scope === activeScope)
										) {
											alertListeners.notify();
										}
									},
								),
							).pipe(
								Scope.provide(registration),
								Effect.onError((cause) => Scope.close(registration, Exit.failCause(cause))),
							);
							listenerScope = registration;
						}),
					);
				}),
			);
			const removeAccess = Effect.fn("DeviceService.removeAccess")(function* (
				remove: (installationId: string, capability: "keep-awake" | "scheduled-alerts") => boolean,
			) {
				for (const [frame, demand] of demands) {
					if (remove(demand.installationId, "keep-awake")) {
						demands.delete(frame);
					}
				}
				yield* updateAwake();
				yield* load;
				const alerts = state.alerts.filter(
					(alert) =>
						alert.scope === activeScope && !remove(alert.installationId, "scheduled-alerts"),
				);
				for (const alert of state.alerts) {
					if (!alerts.includes(alert)) {
						yield* platform.cancel(alert.id);
					}
				}
				if (alerts.length !== state.alerts.length) {
					yield* commit({ ...state, alerts });
				}
			});
			const revoke = (
				scope: ApiScope,
				installationId: string,
				capability: PluginClientCapability,
			) =>
				mutex.withPermit(
					Effect.suspend(() =>
						apiScopeKey(scope) === activeScope
							? removeAccess((id, kind) => id === installationId && kind === capability)
							: Effect.void,
					).pipe(Effect.uninterruptible),
				);
			const setScope = Effect.fn("DeviceService.setScope")(function* (
				scope: ApiScope | undefined,
				nextNavigation?: DeviceNavigation,
				allows?: (id: string, capability: PluginClientCapability) => boolean,
			) {
				const next = scope === undefined ? undefined : apiScopeKey(scope);
				if (activeScope !== next) {
					demands.clear();
				}
				activeScope = next;
				navigation = nextNavigation;
				yield* mutex.withPermit(
					Effect.gen(function* () {
						if (activeScope !== next) {
							return;
						}
						const decisions = scope && allows ? storage.permissions.read(scope) : undefined;
						yield* removeAccess(
							(id, capability) =>
								allows !== undefined &&
								(!allows(id, capability) || !decisions?.[devicePermissionKey(id, capability)]),
						);
						routeTap();
					}),
				);
			});
			const releaseFrame = (frame: string) =>
				mutex.withPermit(
					Effect.gen(function* () {
						demands.delete(frame);
						yield* updateAwake();
					}),
				);
			const setFrameActive = (frame: string, active: boolean) =>
				mutex.withPermit(
					Effect.gen(function* () {
						const demand = demands.get(frame);
						if (demand) {
							demands.set(frame, { ...demand, active });
						}
						yield* updateAwake();
					}),
				);
			/** Outside the mutex, so other requests are not held while the person is in system settings. */
			const allowExactAlerts = (
				scope: ApiScope,
				contributors: PreparedClientPage["identity"]["contributors"],
				pluginId: string,
				isAuthorized: () => boolean,
			): Effect.Effect<PluginDeviceOutcome> =>
				Effect.suspend<PluginDeviceOutcome, never, never>(() => {
					if (
						activeScope !== apiScopeKey(scope) ||
						installedOwner(contributors, pluginId) === undefined
					) {
						return Effect.succeed({ outcome: "failure", reason: "invalid-request" } as const);
					}
					if (!isAuthorized()) {
						return Effect.succeed({ outcome: "success", value: { status: "denied" } } as const);
					}
					return platform.allowExactAlerts.pipe(
						Effect.map((value) => ({ value, outcome: "success" }) as const),
						Effect.orElseSucceed(() => ({ outcome: "failure", reason: "transport" }) as const),
					);
				});
			const outcome = (
				scope: ApiScope,
				contributors: PreparedClientPage["identity"]["contributors"],
				frame: string,
				active: boolean,
				request: Exclude<PluginDeviceRequest, { action: "export-file" }>,
				isAuthorized: () => boolean,
			): Effect.Effect<PluginDeviceOutcome> => {
				if (request.action === "allow-exact-alerts") {
					return allowExactAlerts(scope, contributors, request.pluginId, isAuthorized);
				}
				return mutex
					.withPermit(
						Effect.gen(function* () {
							yield* load;
							const key = apiScopeKey(scope);
							if (activeScope !== key) {
								return { outcome: "failure", reason: "invalid-request" } as const;
							}
							if (!isAuthorized()) {
								return { outcome: "success", value: { status: "denied" } } as const;
							}
							if (request.action === "haptic") {
								if (active && foreground) {
									yield* platform.haptic(request.kind);
								}
								return { outcome: "success", value: { status: "done" } } as const;
							}
							const owner = installedOwner(contributors, request.pluginId);
							if (owner === undefined) {
								return { outcome: "failure", reason: "invalid-request" } as const;
							}
							let target: undefined | PluginNavigationTarget;
							if (request.action === "schedule") {
								target = request.target;
							} else if (request.action === "return-shortcut") {
								target = request.shortcut?.target;
							}
							if (
								target?.kind === "plugin-route" &&
								(target.path.length > MAX_PATH_LENGTH ||
									target.search.length > MAX_SEARCH_LENGTH ||
									!validatePluginLocation({ ...target, kind: "route" }))
							) {
								return { outcome: "failure", reason: "invalid-request" } as const;
							}
							const owned = (entry: { scope: string; installationId: string }) =>
								entry.scope === key && entry.installationId === owner.installationId;
							let value: PluginDeviceResult = { status: "done" };
							if (request.action === "awake") {
								if (request.enabled) {
									demands.set(frame, { active, installationId: owner.installationId });
								} else {
									demands.delete(frame);
								}
								const applied = yield* Effect.result(updateAwake());
								if (Result.isFailure(applied)) {
									demands.delete(frame);
									return { outcome: "success", value: { status: "denied" } } as const;
								}
							} else if (request.action === "return-shortcut") {
								yield* commit({
									...state,
									shortcuts: [
										...state.shortcuts.filter((entry) => !owned(entry)),
										...(request.shortcut === null
											? []
											: [
													{
														scope: key,
														pluginId: request.pluginId,
														target: request.shortcut.target,
														installationId: owner.installationId,
														label: stampNamespace(request.pluginId, request.shortcut.label),
													},
												]),
									],
								});
							} else {
								const previous = state.alerts.filter(
									(entry) => owned(entry) && entry.key === request.key,
								);
								for (const entry of previous) {
									yield* platform.cancel(entry.id);
								}
								const alerts = state.alerts.filter((entry) => !previous.includes(entry));
								if (request.action === "cancel") {
									yield* commit({ ...state, alerts });
								} else {
									const id = state.nextId;
									if (id > MAX_NATIVE_ALERT_ID || alerts.length >= MAX_ALERTS) {
										return { outcome: "failure", reason: "invalid-request" } as const;
									}
									yield* commit({
										...state,
										nextId: id + 1,
										alerts: [
											...alerts,
											{
												id,
												scope: key,
												key: request.key,
												target: request.target,
												pluginId: request.pluginId,
												installationId: owner.installationId,
											},
										],
									});
									yield* ensureChannels;
									const allowed = () => activeScope === key && isAuthorized();
									value = allowed()
										? yield* platform.schedule(
												id,
												{ ...request, href: navigation?.hrefOf(request.target) },
												allowed,
											)
										: { status: "denied" };
									if (value.status !== "scheduled" && value.status !== "inexact") {
										yield* commit({ ...state, alerts });
									}
								}
							}
							return { value, outcome: "success" } as const;
						}).pipe(Effect.uninterruptible),
					)
					.pipe(Effect.orElseSucceed(() => ({ outcome: "failure", reason: "transport" }) as const));
			};
			return {
				start,
				revoke,
				outcome,
				setScope,
				releaseFrame,
				setFrameActive,
				subscribe: listeners.subscribe,
				shortcuts: () => state.shortcuts,
				subscribeAlerts: alertListeners.subscribe,
				subscribePermissions: storage.permissions.subscribe,
				stop: mutex.withPermit(
					Effect.gen(function* () {
						if (listenerScope) {
							yield* Scope.close(listenerScope, Exit.void);
							listenerScope = undefined;
						}
						demands.clear();
						foreground = false;
						yield* updateAwake();
					}).pipe(Effect.uninterruptible),
				),
				/** Failures are retried before the next alert is scheduled, with the latest names. */
				nameAlertChannels: (names: AlertChannelNames) =>
					mutex.withPermit(
						Effect.suspend(() => {
							channelNames = names;
							return ensureChannels;
						}).pipe(
							Effect.catchTag("DevicePlatformError", (error) =>
								Effect.logWarning("Naming native alert channels failed", error.cause),
							),
						),
					),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
