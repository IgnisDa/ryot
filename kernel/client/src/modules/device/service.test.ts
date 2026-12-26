import { describe, expect } from "bun:test";

import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";
import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { Text } from "@ryot-io/i18n/text";
import type {
	PluginDeviceRequest,
	PluginHapticKind,
	PluginNavigationTarget,
} from "@ryot-io/plugin-client-contract";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Deferred, Effect, Fiber, Layer } from "effect";

import { ServerOrigin } from "#/api/origin";
import { noopDevicePlatform } from "#/modules/device/platform.test-layer";
import {
	type DeviceNavigation,
	DevicePlatform,
	DeviceService,
	platformError,
} from "#/modules/device/service";
import { type DeviceState, emptyDeviceState } from "#/modules/device/state";
import { DeviceStateAccessError } from "#/persistence/storage";
import { makeClientStorage } from "#/persistence/storage.test-layer";

const scope = { userId: "user-1", serverUrl: ServerOrigin.make("https://one.test") };
const otherScope = { ...scope, userId: "user-2" };
const pluginId = PluginId.make("other");
const target: PluginNavigationTarget = {
	search: "",
	path: "/editor",
	kind: "plugin-route",
	packageId: PluginPackageId.make("ryot/other"),
};
const contributors: PreparedClientPage["identity"]["contributors"] = [
	{
		pluginId,
		kind: "plugin",
		contentHash: "hash",
		revisionId: "revision-1",
		installationId: "installation-1",
		packageId: PluginPackageId.make("ryot/other"),
	},
];
const kernelContributors: PreparedClientPage["identity"]["contributors"] = [
	{ name: "table", kind: "kernel-renderer", sourceHash: "source-hash" },
];
const schedule: PluginDeviceRequest = {
	target,
	pluginId,
	body: "",
	key: "timer",
	audible: true,
	action: "schedule",
	title: "Timer complete",
	deadline: "2026-10-15T10:00:00.000Z",
};

const navigatesTo = (navigated: PluginNavigationTarget[]): DeviceNavigation => ({
	open: (to) => {
		navigated.push(to);
	},
	hrefOf: (to) => (to.kind === "plugin-route" ? `/other${to.path}` : undefined),
});

const harness = (initial: DeviceState = emptyDeviceState) => {
	let stored = initial;
	const cancelled: number[] = [];
	const scheduled: number[] = [];
	const awake: boolean[] = [];
	const haptics: PluginHapticKind[] = [];
	const navigated: PluginNavigationTarget[] = [];
	let tap: undefined | ((id: number) => void);
	let foreground: undefined | ((active: boolean) => void);
	let delivered: undefined | ((id: number) => void);
	let listens = 0;
	const platform = Layer.succeed(DevicePlatform, {
		...noopDevicePlatform,
		nameAlertChannels: () => Effect.void,
		cancel: (id) =>
			Effect.sync(() => {
				cancelled.push(id);
			}),
		haptic: (kind) =>
			Effect.sync(() => {
				haptics.push(kind);
			}),
		awake: (enabled) =>
			Effect.sync(() => {
				awake.push(enabled);
			}),
		schedule: (id) =>
			Effect.sync(() => {
				scheduled.push(id);
				return { status: "scheduled" } as const;
			}),
		listen: (onTap, onForeground, onDelivered) =>
			Effect.acquireRelease(
				Effect.sync(() => {
					listens++;
					tap = onTap;
					foreground = onForeground;
					delivered = onDelivered;
				}),
				() =>
					Effect.sync(() => {
						tap = undefined;
						foreground = undefined;
						delivered = undefined;
					}),
			),
	});
	return {
		awake,
		haptics,
		cancelled,
		scheduled,
		navigated,
		stored: () => stored,
		listens: () => listens,
		tap: (id: number) => tap?.(id),
		delivered: (id: number) => delivered?.(id),
		foreground: (active: boolean) => foreground?.(active),
		layer: DeviceService.layer.pipe(
			Layer.provide(platform),
			Layer.provide(
				makeClientStorage({
					getDeviceState: Effect.sync(() => stored),
					setDeviceState: (state) =>
						Effect.sync(() => {
							stored = state;
						}),
				}),
			),
		),
	};
};

describe("device authority", () => {
	const hapticRouting = harness();
	layer(hapticRouting.layer)((test) => {
		test.effect(
			"accepts ownerless haptics only for active foreground frames",
			() =>
				Effect.gen(function* () {
					const service = yield* DeviceService;
					yield* service.start;
					yield* service.setScope(scope);
					expect(
						yield* service.outcome(
							scope,
							kernelContributors,
							"frame",
							true,
							{ kind: "impact", action: "haptic" },
							() => true,
						),
					).toEqual({ outcome: "success", value: { status: "done" } });
					hapticRouting.foreground(false);
					expect(
						yield* service.outcome(
							scope,
							kernelContributors,
							"frame",
							true,
							{ action: "haptic", kind: "selection" },
							() => true,
						),
					).toEqual({ outcome: "success", value: { status: "done" } });
					hapticRouting.foreground(true);
					expect(
						yield* service.outcome(
							scope,
							kernelContributors,
							"frame",
							false,
							{ action: "haptic", kind: "selection" },
							() => true,
						),
					).toEqual({ outcome: "success", value: { status: "done" } });
					expect(hapticRouting.haptics).toEqual(["impact"]);
					expect(
						yield* service.outcome(
							otherScope,
							kernelContributors,
							"frame",
							true,
							{ action: "haptic", kind: "selection" },
							() => true,
						),
					).toEqual({ outcome: "failure", reason: "invalid-request" });
					expect(
						yield* service.outcome(scope, kernelContributors, "frame", true, schedule, () => true),
					).toEqual({ outcome: "failure", reason: "invalid-request" });
					expect(hapticRouting.scheduled).toEqual([]);
				}),
			testTimeout,
		);
	});
	const revoked = harness();
	layer(revoked.layer)((test) => {
		test.effect(
			"clears only the revoked installation and capability, and refuses stale work",
			() =>
				Effect.gen(function* () {
					const service = yield* DeviceService;
					yield* service.setScope(scope);
					yield* service.outcome(
						scope,
						contributors,
						"frame",
						true,
						{ pluginId, enabled: true, action: "awake" },
						() => true,
					);
					yield* service.outcome(scope, contributors, "frame", true, schedule, () => true);
					yield* service.revoke(otherScope, "installation-1", "scheduled-alerts");
					yield* service.revoke(scope, "replacement", "keep-awake");
					expect(revoked.awake).toEqual([true]);
					yield* service.revoke(scope, "installation-1", "keep-awake");
					expect(revoked.awake).toEqual([true, false]);
					expect(revoked.cancelled).toEqual([]);
					yield* service.revoke(scope, "installation-1", "scheduled-alerts");
					expect(revoked.cancelled).toEqual([1]);
					expect(revoked.stored().alerts).toEqual([]);
					expect(
						yield* service.outcome(scope, contributors, "frame", true, schedule, () => false),
					).toEqual({ outcome: "success", value: { status: "denied" } });
					expect(revoked.scheduled).toEqual([1]);
				}),
			testTimeout,
		);
	});
	const uninstalled = harness();
	layer(uninstalled.layer)((test) => {
		test.effect(
			"removes pending notifications and awake demand when an installation disappears",
			() =>
				Effect.gen(function* () {
					const service = yield* DeviceService;
					yield* service.setScope(scope);
					yield* service.outcome(
						scope,
						contributors,
						"frame",
						true,
						{ pluginId, enabled: true, action: "awake" },
						() => true,
					);
					yield* service.outcome(scope, contributors, "frame", true, schedule, () => true);
					yield* service.setScope(scope, undefined, () => false);
					expect(uninstalled.awake).toEqual([true, false]);
					expect(uninstalled.cancelled).toEqual([1]);
				}),
			testTimeout,
		);
	});
	const scopedAlerts = harness();
	layer(scopedAlerts.layer)((test) => {
		test.effect(
			"replaces scoped keys with fresh IDs and ignores stale taps",
			() =>
				Effect.gen(function* () {
					const service = yield* DeviceService;
					let refreshes = 0;
					const unsubscribe = service.subscribeAlerts(() => {
						refreshes++;
					});
					yield* service.start;
					yield* service.start;
					yield* service.setScope(scope, navigatesTo(scopedAlerts.navigated));
					expect(
						yield* service.outcome(scope, contributors, "frame", true, schedule, () => true),
					).toEqual({ outcome: "success", value: { status: "scheduled" } });
					yield* service.outcome(scope, contributors, "frame", true, schedule, () => true);
					expect(scopedAlerts.scheduled).toEqual([1, 2]);
					expect(scopedAlerts.cancelled).toEqual([1]);
					scopedAlerts.delivered(1);
					scopedAlerts.delivered(2);
					expect(refreshes).toBe(1);
					scopedAlerts.tap(1);
					expect(scopedAlerts.navigated).toEqual([]);
					scopedAlerts.tap(2);
					expect(scopedAlerts.navigated).toEqual([target]);
					yield* service.outcome(
						scope,
						contributors,
						"frame",
						true,
						{ pluginId, key: "timer", action: "cancel" },
						() => true,
					);
					expect(scopedAlerts.cancelled).toEqual([1, 2]);
					expect(scopedAlerts.stored().alerts).toEqual([]);
					expect(scopedAlerts.listens()).toBe(1);
					unsubscribe();
				}),
			testTimeout,
		);
	});
	const coldTap = harness({
		nextId: 8,
		shortcuts: [],
		alerts: [
			{
				id: 7,
				target,
				pluginId,
				key: "timer",
				installationId: "installation-1",
				scope: '["https://one.test","user-1"]',
			},
		],
	});
	layer(coldTap.layer)((test) => {
		test.effect(
			"restores cold taps only for the authenticated owner and cancels departing alerts",
			() =>
				Effect.gen(function* () {
					const service = yield* DeviceService;
					yield* service.start;
					coldTap.tap(7);
					expect(coldTap.navigated).toEqual([]);
					yield* service.setScope(scope, navigatesTo(coldTap.navigated));
					expect(coldTap.navigated).toEqual([target]);
					yield* service.setScope(otherScope, navigatesTo(coldTap.navigated));
					coldTap.tap(7);
					expect(coldTap.navigated).toEqual([target]);
					expect(coldTap.cancelled).toEqual([7]);
					expect(
						yield* service.outcome(scope, contributors, "frame", true, schedule, () => true),
					).toEqual({ outcome: "failure", reason: "invalid-request" });
					expect(
						yield* service.outcome(otherScope, [], "frame", true, schedule, () => true),
					).toEqual({ outcome: "failure", reason: "invalid-request" });
				}),
			testTimeout,
		);
	});
	const awakeDemand = harness();
	layer(awakeDemand.layer)((test) => {
		test.effect(
			"aggregates awake demand and keeps scheduled alerts after frame disposal",
			() =>
				Effect.gen(function* () {
					const service = yield* DeviceService;
					yield* service.start;
					yield* service.setScope(scope);
					yield* service.outcome(
						scope,
						contributors,
						"a",
						true,
						{ pluginId, enabled: true, action: "awake" },
						() => true,
					);
					yield* service.outcome(
						scope,
						contributors,
						"b",
						true,
						{ pluginId, enabled: true, action: "awake" },
						() => true,
					);
					yield* service.setFrameActive("a", false);
					yield* service.setFrameActive("b", false);
					yield* service.setFrameActive("a", true);
					expect(awakeDemand.awake).toEqual([true, false, true]);
					awakeDemand.foreground(false);
					yield* service.setFrameActive("a", true);
					awakeDemand.foreground(true);
					yield* service.setFrameActive("a", true);
					expect(awakeDemand.awake).toEqual([true, false, true, false, true]);
					yield* service.outcome(scope, contributors, "a", true, schedule, () => true);
					yield* service.releaseFrame("a");
					expect(awakeDemand.awake).toEqual([true, false, true, false, true, false]);
					expect(awakeDemand.cancelled).toEqual([]);
					expect(awakeDemand.stored().alerts).toHaveLength(1);
				}),
			testTimeout,
		);
	});
	let unreadableWrites = 0;
	const unreadablePlatform = Layer.succeed(DevicePlatform, {
		...noopDevicePlatform,
		schedule: () => Effect.die("must not schedule"),
	});
	const unreadableStorage = makeClientStorage({
		setDeviceState: () =>
			Effect.sync(() => {
				unreadableWrites++;
			}),
		getDeviceState: Effect.fail(new DeviceStateAccessError({ cause: "corrupt" })),
	});
	layer(
		DeviceService.layer.pipe(Layer.provide(unreadablePlatform), Layer.provide(unreadableStorage)),
	)((test) => {
		test.effect(
			"does not overwrite unreadable metadata or schedule without durable identity",
			() =>
				Effect.gen(function* () {
					const service = yield* DeviceService;
					expect(
						yield* service.outcome(scope, contributors, "frame", true, schedule, () => true),
					).toEqual({ outcome: "failure", reason: "transport" });
					expect(unreadableWrites).toBe(0);
				}),
			testTimeout,
		);
	});
	const gate = Deferred.makeUnsafe<void>();
	const entered = Deferred.makeUnsafe<void>();
	const cancelledDuringScheduling: number[] = [];
	const navigatedDuringScheduling: PluginNavigationTarget[] = [];
	let tapDuringScheduling: undefined | ((id: number) => void);
	const serializationPlatform = Layer.succeed(DevicePlatform, {
		...noopDevicePlatform,
		cancel: (id) =>
			Effect.sync(() => {
				cancelledDuringScheduling.push(id);
			}),
		schedule: () =>
			Deferred.succeed(entered, undefined).pipe(
				Effect.andThen(Deferred.await(gate)),
				Effect.as({ status: "scheduled" } as const),
			),
		listen: (tap) =>
			Effect.acquireRelease(
				Effect.sync(() => {
					tapDuringScheduling = tap;
				}),
				() =>
					Effect.sync(() => {
						tapDuringScheduling = undefined;
					}),
			),
	});
	layer(
		DeviceService.layer.pipe(
			Layer.provide(serializationPlatform),
			Layer.provide(makeClientStorage()),
		),
	)((test) => {
		test.effect(
			"finishes interrupted native scheduling before cancelling the departing scope",
			() =>
				Effect.gen(function* () {
					const service = yield* DeviceService;
					yield* service.start;
					yield* service.setScope(scope, navigatesTo(navigatedDuringScheduling));
					const saving = yield* Effect.forkChild(
						service.outcome(scope, contributors, "a", true, schedule, () => true),
					);
					yield* Deferred.await(entered);
					const interrupted = yield* Effect.forkChild(Fiber.interrupt(saving), {
						startImmediately: true,
					});
					const leaving = yield* Effect.forkChild(
						service.setScope(otherScope, navigatesTo(navigatedDuringScheduling)),
						{ startImmediately: true },
					);
					tapDuringScheduling?.(1);
					expect(navigatedDuringScheduling).toEqual([]);
					yield* Deferred.succeed(gate, undefined);
					yield* Fiber.join(interrupted);
					yield* Fiber.join(leaving);
					expect(cancelledDuringScheduling).toEqual([1]);
				}),
			testTimeout,
		);
	});

	const settingsClosed = Deferred.makeUnsafe<void>();
	layer(
		DeviceService.layer.pipe(
			Layer.provide(
				Layer.succeed(DevicePlatform, {
					...noopDevicePlatform,
					allowExactAlerts: Effect.as(Deferred.await(settingsClosed), { status: "done" } as const),
				}),
			),
			Layer.provide(makeClientStorage()),
		),
	)((test) => {
		test.effect(
			"keeps serving requests while the person is in alarm settings",
			() =>
				Effect.gen(function* () {
					const service = yield* DeviceService;
					yield* service.setScope(scope);
					const allowing = yield* Effect.forkChild(
						service.outcome(
							scope,
							contributors,
							"frame",
							true,
							{ pluginId, action: "allow-exact-alerts" },
							() => true,
						),
						{ startImmediately: true },
					);
					expect(
						yield* service.outcome(scope, contributors, "frame", true, schedule, () => true),
					).toEqual({ outcome: "success", value: { status: "unsupported" } });
					yield* Deferred.succeed(settingsClosed, undefined);
					expect(yield* Fiber.join(allowing)).toEqual({
						outcome: "success",
						value: { status: "done" },
					});
				}),
			testTimeout,
		);
	});

	const namings: string[] = [];
	const flakyChannelPlatform = Layer.succeed(DevicePlatform, {
		...noopDevicePlatform,
		nameAlertChannels: (names) =>
			Effect.suspend(() => {
				namings.push(names.audible);
				return namings.length === 1
					? Effect.fail(platformError(new Error("channel unavailable")))
					: Effect.void;
			}),
	});
	layer(
		DeviceService.layer.pipe(
			Layer.provide(flakyChannelPlatform),
			Layer.provide(makeClientStorage()),
		),
	)((test) => {
		test.effect(
			"names alert channels again with the latest names before scheduling after a failure",
			() =>
				Effect.gen(function* () {
					const service = yield* DeviceService;
					yield* service.setScope(scope);
					yield* service.nameAlertChannels({ silent: Text("Silent"), audible: Text("Audible") });
					yield* service.outcome(scope, contributors, "frame", true, schedule, () => true);
					yield* service.outcome(scope, contributors, "frame", true, schedule, () => true);
					expect(namings).toEqual(["Audible", "Audible"]);
				}),
			testTimeout,
		);
	});
});
