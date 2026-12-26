import { KeepAwake } from "@capacitor-community/keep-awake";
import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import type { PluginDeviceResult } from "@ryot-io/plugin-client-contract";
import { Clock, Effect, Fiber, Layer } from "effect";

import { impactHaptic, selectionHaptic } from "#/modules/device/haptics";
import { listenDeviceEvents } from "#/modules/device/listeners";
import {
	allowExactNativeAlerts,
	cancelNativeAlert,
	createNativeAlertChannels,
	removeDeliveredNativeAlerts,
	scheduleNativeAlert,
} from "#/modules/device/native-alerts";
import { DevicePlatform, type DevicePlatformError, platformError } from "#/modules/device/service";
import { createWebAlerts, listenWebAlertTaps } from "#/modules/device/web-alerts";

export const DevicePlatformLive = Layer.effect(
	DevicePlatform,
	Effect.gen(function* () {
		const runFork = Effect.runForkWith(yield* Effect.context());
		const scope = yield* Effect.scope;
		const native = Capacitor.isNativePlatform();
		const android = Capacitor.getPlatform() === "android";
		const callbacks = new Map<number, Fiber.Fiber<void>>();
		const webAlerts = createWebAlerts(
			"serviceWorker" in navigator ? navigator.serviceWorker : undefined,
		);
		let onTap: undefined | ((id: number) => void);
		let wakeLock: undefined | WakeLockSentinel;
		let askedForNotifications = false;
		let awakeWanted = false;
		let awakeGeneration = 0;
		const cancelWeb = (id: number) => {
			const callback = callbacks.get(id);
			if (callback) {
				runFork(Fiber.interrupt(callback));
			}
			callbacks.delete(id);
			runFork(webAlerts.close(id).pipe(Effect.ignore));
		};
		return {
			haptic: (kind) => (kind === "selection" ? selectionHaptic : impactHaptic),
			cancel: (id) =>
				native ? cancelNativeAlert(LocalNotifications, id) : Effect.sync(() => cancelWeb(id)),
			nameAlertChannels: (names) =>
				android ? createNativeAlertChannels(LocalNotifications, names) : Effect.void,
			allowExactAlerts: Effect.suspend<PluginDeviceResult, DevicePlatformError, never>(() =>
				android
					? allowExactNativeAlerts(LocalNotifications)
					: Effect.succeed({ status: "unsupported" } as const),
			),
			listen: (tap, foreground, receivedAlert) =>
				Effect.gen(function* () {
					yield* Effect.acquireRelease(
						Effect.sync(() => {
							onTap = tap;
						}),
						() =>
							Effect.sync(() => {
								onTap = undefined;
							}),
					);
					if (!native) {
						yield* Effect.acquireRelease(
							Effect.sync(() => listenWebAlertTaps(tap)),
							(release) => Effect.sync(release),
						);
					}
					yield* listenDeviceEvents(
						{ native, app: App, document, notifications: LocalNotifications },
						tap,
						(active) => {
							foreground(active);
							if (!active) {
								return;
							}
							if (native) {
								runFork(removeDeliveredNativeAlerts(LocalNotifications).pipe(Effect.ignore));
							} else {
								runFork(webAlerts.close().pipe(Effect.ignore));
							}
						},
						receivedAlert,
					);
				}),
			awake: (enabled) =>
				Effect.gen(function* () {
					awakeWanted = enabled;
					const generation = ++awakeGeneration;
					if (native) {
						yield* Effect.tryPromise({
							catch: platformError,
							try: () => (enabled ? KeepAwake.keepAwake() : KeepAwake.allowSleep()),
						});
						return;
					}
					if (!enabled) {
						const previous = wakeLock;
						wakeLock = undefined;
						if (previous) {
							yield* Effect.tryPromise({ catch: platformError, try: () => previous.release() });
						}
					} else if ("wakeLock" in navigator && document.visibilityState === "visible") {
						const lock = yield* Effect.tryPromise({
							catch: platformError,
							try: () => navigator.wakeLock.request("screen"),
						});
						if (awakeWanted && generation === awakeGeneration) {
							wakeLock = lock;
						} else {
							yield* Effect.tryPromise({ catch: platformError, try: () => lock.release() });
						}
					}
				}),
			schedule: (id, request, isAuthorized) =>
				Effect.gen(function* () {
					if (Date.parse(request.deadline) <= (yield* Clock.currentTimeMillis)) {
						return { status: "done" } as const;
					}
					if (!native) {
						if (typeof Notification === "undefined") {
							return { status: "unsupported" } as const;
						}
						let permission = Notification.permission;
						if (permission === "default" && !askedForNotifications) {
							askedForNotifications = true;
							permission = yield* Effect.tryPromise({
								catch: platformError,
								try: () => Notification.requestPermission(),
							});
						}
						if (permission !== "granted" || !isAuthorized()) {
							return { status: "denied" } as const;
						}
						cancelWeb(id);
						// Registered now, since a tab in the background may be too slow to do it on time.
						yield* webAlerts.register;
						const deliver = Effect.suspend(() => {
							callbacks.delete(id);
							return document.visibilityState === "visible" || Notification.permission !== "granted"
								? Effect.void
								: webAlerts
										.show(id, { ...request, page: window.location.href }, () => onTap?.(id))
										.pipe(
											Effect.tapError((error) => Effect.logError("Web alert failed", error)),
											Effect.ignore,
										);
						});
						callbacks.set(
							id,
							runFork(
								Effect.sleep(
									Math.max(0, Date.parse(request.deadline) - (yield* Clock.currentTimeMillis)),
								).pipe(Effect.andThen(deliver)),
								{ onFiberStart: Fiber.runIn(scope) },
							),
						);
						return { status: "inexact" } as const;
					}
					return yield* scheduleNativeAlert(LocalNotifications, android, id, request, isAuthorized);
				}),
		};
	}),
);
