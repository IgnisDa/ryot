import { describe, expect } from "bun:test";

import type { ClientCompositionDocument } from "@ryot-io/contract/modules/pages/schemas";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { testText } from "@ryot-io/kernel-messages/testing";
// eslint-disable unicorn/require-post-message-target-origin -- MessagePort has no target origin
import {
	CLIENT_API_VERSION,
	CLIENT_ARTIFACT_FORMAT,
	CLIENT_BRIDGE_PROTOCOL_VERSION,
	CLIENT_COMPILER_VERSION,
	type ClientPageContext,
	type EditCollectionOutcome,
	type EditCollectionRequest,
	type HostScreenOutcome,
	type HostScreenRequest,
	type ManageRemindersOutcome,
	type ManageRemindersRequest,
	type PickEntityOutcome,
	type PluginBridgePickEntityScreen,
	type PluginIosLiveActivityOutcome,
	type PluginLogicalLocation,
	type PluginOperationRequest,
	type PluginRyotQLRequest,
} from "@ryot-io/plugin-client-contract";
import { RyotProvider } from "@ryot-io/plugin-client-sdk/react";
import {
	createTestRyotClock,
	waitForMessagePortMacrotask,
} from "@ryot-io/plugin-client-sdk/testing";
import { assert } from "@ryot-io/testing/assert";
import { objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Deferred, Effect, Fiber, Layer, ManagedRuntime } from "effect";
import type { ReactNode } from "react";

import { AuthenticatedApiError } from "#/api/authenticated";
import { ServerOrigin } from "#/api/origin";
import type { ApiScope } from "#/api/scope";
import { testHostServices } from "#/host-services.test-support";
import { TestKernelI18nProvider } from "#/modules/i18n/provider.test-support";
import { createBackInterceptors } from "#/modules/navigation/back-interceptors";
import type { PluginOperationDispatchOutcome } from "#/modules/pages/bridge/operations";
import {
	connectFrame,
	frameBootstrapProof,
	offerFramePort,
} from "#/modules/pages/bridge/session.test-support";
import type { PreviewCapture } from "#/modules/pages/capture/service";
import { PageIframeHost } from "#/modules/pages/runtime/iframe-host";
import { makePluginCatalogEventsTestLayer } from "#/modules/plugins/catalog/events.test-layer";
import { PluginCatalogProvider } from "#/modules/plugins/catalog/provider";
import {
	loadedPluginCatalog,
	makePluginCatalog,
} from "#/modules/plugins/catalog/service.test-layer";
import type { ThemeStore } from "#/modules/theme/store";

const theme: ThemeStore = {
	destroy: () => undefined,
	getPreference: () => "light",
	setOverride: () => undefined,
	setPreference: () => undefined,
	subscribe: () => () => undefined,
	getSnapshot: () => ({ resolvedMode: "light" }),
};
const scope: ApiScope = { userId: "user-1", serverUrl: ServerOrigin.make("https://ryot.example") };
const ryot = createTestRyotClock();
const home: PluginLogicalLocation = { path: "/", kind: "route", search: "keep=1" };
const composition: ClientCompositionDocument = {
	preloads: [],
	stylesheets: [],
	title: "Fixture",
	modulepreloads: [],
	bootstrap: "/bootstrap.js",
	importMap: { imports: {} },
	descriptor: {
		sections: null,
		application: "page",
		automaticRegistry: [],
		entry: { binding: "Fixture", specifier: "fixture" },
	},
	metadata: {
		hash: "composition-hash",
		format: CLIENT_ARTIFACT_FORMAT,
		apiVersion: CLIENT_API_VERSION,
		compilerVersion: CLIENT_COMPILER_VERSION,
		bridgeVersion: CLIENT_BRIDGE_PROTOCOL_VERSION,
	},
};

function mount(
	options: {
		readonly page?: ClientPageContext;
		readonly onReloadCurrent?: () => void;
		readonly embedded?: "inline" | "preview";
		readonly onQuery?: (request: PluginRyotQLRequest) => void;
		readonly subscribeResume?: (resumed: () => void) => () => void;
		readonly onCheckFreshness?: () => Effect.Effect<boolean, Error>;
		readonly onCaptureReady?: (capture: undefined | PreviewCapture) => void;
		readonly onLoadDocument?: () => Effect.Effect<ClientCompositionDocument, Error>;
		readonly onPickEntity?: (
			request: PluginBridgePickEntityScreen,
		) => Effect.Effect<PickEntityOutcome>;
		readonly onInvokeOperation?: (
			request: PluginOperationRequest,
		) => Effect.Effect<PluginOperationDispatchOutcome>;
	} = {},
) {
	const backInterceptors = createBackInterceptors();
	const catalogRuntime = ManagedRuntime.make(
		Layer.mergeAll(makePluginCatalogEventsTestLayer().layer, makePluginCatalog([])),
	);
	const withCatalog = (children: ReactNode) => (
		<RyotProvider runtime={ryot.runtime} hostServices={testHostServices(scope, catalogRuntime)}>
			<PluginCatalogProvider
				scope={scope}
				runtime={catalogRuntime}
				initialCatalog={loadedPluginCatalog([])}
			>
				<TestKernelI18nProvider>{children}</TestKernelI18nProvider>
			</PluginCatalogProvider>
		</RyotProvider>
	);
	let documentLoads = 0;
	const onLoadDocument = () => {
		documentLoads += 1;
		return options.onLoadDocument?.() ?? Effect.succeed(composition);
	};
	const states: unknown[] = [];
	const searches: unknown[] = [];
	const navigations: unknown[] = [];
	const entityPicks: unknown[] = [];
	let screens: {
		readonly inert?: boolean;
		readonly onEditCollection?: (
			request: EditCollectionRequest,
		) => Effect.Effect<EditCollectionOutcome>;
		readonly onManageReminders?: (
			request: ManageRemindersRequest,
		) => Effect.Effect<ManageRemindersOutcome>;
	} = {};
	let onCaptureReady = options.onCaptureReady;
	const operations: PluginOperationRequest[] = [];
	const backgroundRequests: string[] = [];
	const onPickEntity =
		options.onPickEntity ??
		((request: PluginBridgePickEntityScreen) => {
			entityPicks.push(request);
			return Effect.succeed({ kind: "cancelled" as const });
		});
	const subscribers = new Set<{
		readonly hint: () => void;
		readonly refresh: () => Effect.Effect<void>;
	}>();
	const mutationCompleted = {
		hint: () => {
			for (const subscriber of subscribers) {
				subscriber.hint();
			}
		},
		refresh: Effect.suspend(() =>
			Effect.forEach([...subscribers], (subscriber) => subscriber.refresh(), { discard: true }),
		),
		subscribe: (subscriber: {
			readonly hint: () => void;
			readonly refresh: () => Effect.Effect<void>;
		}) => {
			subscribers.add(subscriber);
			return () => {
				subscribers.delete(subscriber);
			};
		},
	};
	const props = (
		location: PluginLogicalLocation,
		index: number,
		freshnessCheckRevision = 0,
		active = true,
		pageKey = "page-1",
		pickEntityHandler = onPickEntity,
	) => ({
		theme,
		active,
		location,
		onLoadDocument,
		onCaptureReady,
		backInterceptors,
		mutationCompleted,
		chromeLeading: null,
		documentKey: pageKey,
		inert: screens.inert,
		freshnessCheckRevision,
		onHeader: () => undefined,
		serverUrl: scope.serverUrl,
		title: testText("Fixture"),
		onFlushReady: () => undefined,
		onOpenDrawer: () => undefined,
		recovery: <p>Recovery paths</p>,
		onNavigateBack: () => undefined,
		onOverlayState: () => undefined,
		onKernelShortcut: () => undefined,
		onReleaseResources: () => undefined,
		chromeTriggerRef: { current: null },
		compositionHash: "composition-hash",
		subscribeResume: options.subscribeResume,
		viewport: { safeAreaTop: 7, safeAreaBottom: 11 },
		onScreenState: (state: unknown) => states.push(state),
		onPageSearch: (request: unknown) => searches.push(request),
		onNavigate: (request: unknown) => navigations.push(request),
		onReloadCurrent: options.onReloadCurrent ?? (() => undefined),
		onCheckFreshness: options.onCheckFreshness ?? (() => Effect.succeed(true)),
		watchEntities: () => ({ update: () => undefined, dispose: () => undefined }),
		onAssets: () => Effect.succeed({ outcome: "failure" as const, reason: "transport" as const }),
		onUpload: () => Effect.succeed({ outcome: "failure" as const, reason: "transport" as const }),
		onAccount: () => Effect.succeed({ outcome: "failure" as const, reason: "transport" as const }),
		onCollection: () =>
			Effect.succeed({ outcome: "failure" as const, reason: "transport" as const }),
		onEntitySave: () =>
			Effect.succeed({ outcome: "failure" as const, reason: "transport" as const }),
		onEnrichment: () =>
			Effect.succeed({ outcome: "failure" as const, reason: "transport" as const }),
		onUserSettings: () =>
			Effect.succeed({ outcome: "failure" as const, reason: "transport" as const }),
		onDevice: () =>
			Effect.succeed({ outcome: "failure" as const, reason: "invalid-request" as const }),
		onDeviceStorage: () =>
			Effect.succeed({ outcome: "failure" as const, reason: "transport" as const }),
		onExternalLink: () =>
			Effect.succeed({ outcome: "failure" as const, reason: "link-open-failed" as const }),
		onCalendarSourceVisibility: () =>
			Effect.succeed({ outcome: "failure" as const, reason: "transport" as const }),
		onIosLiveActivity: () =>
			Effect.succeed({
				outcome: "success",
				value: { status: "unsupported" },
			} satisfies PluginIosLiveActivityOutcome),
		onQuery: (request: PluginRyotQLRequest) => {
			options.onQuery?.(request);
			return Effect.succeed({ outcome: "failure" as const, reason: "transport" as const });
		},
		navigation: {
			index,
			location,
			compact: true,
			key: `k${index}`,
			edgeBack: index > 0,
			leading: index > 0 ? ("back" as const) : ("drawer" as const),
		},
		onInvokeOperation: (request: PluginOperationRequest) => {
			operations.push(request);
			return (
				options.onInvokeOperation?.(request) ??
				Effect.succeed({ value: null, committed: { events: [] }, outcome: "success" as const })
			);
		},
		page: options.page ?? {
			view: null,
			settings: {},
			contributors: [],
			dataSources: null,
			route: { params: {} },
			renderer: { name: "fixture", kind: "kernel" as const },
			target: {
				search: "",
				path: pageKey,
				kind: "plugin-route" as const,
				packageId: PluginPackageId.make("test/fixture"),
			},
		},
		onBackgroundOperation: (request: { readonly idempotencyKey: string }) => {
			backgroundRequests.push(request.idempotencyKey);
			return Effect.succeed({
				outcome: "success" as const,
				reservation: {
					start: () => undefined,
					cancel: () => undefined,
					submissionId: `submission-${request.idempotencyKey}`,
				},
			});
		},
		onHostScreen: (message: HostScreenRequest): Effect.Effect<HostScreenOutcome> => {
			const cancelled = Effect.succeed({ kind: "cancelled" as const });
			switch (message.type) {
				case "share-screen":
				case "report-entity-screen":
				case "add-to-collection-screen":
				case "change-collection-members-screen":
				case "manage-collection-reviews-screen":
					break;
				case "pick-entity-screen":
					return pickEntityHandler(message);
				case "edit-collection-screen": {
					const { type: _type, requestId: _requestId, ...request } = message;
					return screens.onEditCollection?.(request) ?? cancelled;
				}
				case "manage-reminders-screen": {
					const { type: _type, requestId: _requestId, ...request } = message;
					return screens.onManageReminders?.(request) ?? cancelled;
				}
			}
			return cancelled;
		},
	});
	const view = render(
		withCatalog(<PageIframeHost {...props(home, 0)} embedded={options.embedded} />),
	);
	return {
		...view,
		states,
		searches,
		operations,
		navigations,
		entityPicks,
		backInterceptors,
		backgroundRequests,
		documentLoads: () => documentLoads,
		refresh: () => Effect.runSync(mutationCompleted.refresh),
		setActive: (active: boolean) =>
			view.rerender(withCatalog(<PageIframeHost {...props(home, 0, 0, active)} />)),
		replace: (pageKey: string) =>
			view.rerender(withCatalog(<PageIframeHost {...props(home, 0, 0, true, pageKey)} />)),
		setScreens: (next: typeof screens) => {
			screens = next;
			view.rerender(withCatalog(<PageIframeHost {...props(home, 0)} />));
		},
		setPickEntityHandler: (handler: typeof onPickEntity) =>
			view.rerender(
				withCatalog(<PageIframeHost {...props(home, 0, 0, true, "page-1", handler)} />),
			),
		setCaptureReady: (next: (capture: undefined | PreviewCapture) => void) => {
			onCaptureReady = next;
			view.rerender(withCatalog(<PageIframeHost {...props(home, 0)} />));
		},
		move: (location: PluginLogicalLocation, index: number, freshnessCheckRevision = 0) =>
			view.rerender(
				withCatalog(<PageIframeHost {...props(location, index, freshnessCheckRevision)} />),
			),
	};
}

const refusedBackground = (key: string) => ({
	outcome: "failure",
	reason: "operation-failed",
	requestId: `request-${key}`,
	type: "background-operation-accepted",
});

function flush() {
	return act(() =>
		Effect.runPromise(
			Effect.gen(function* () {
				yield* Effect.promise(() => Promise.resolve());
				yield* Effect.promise(() => Promise.resolve());
			}),
		),
	);
}

describe("PageIframeHost", () => {
	it.live(
		"binds the bridge to the current opaque document and accepts its proof once",
		() =>
			Effect.gen(function* () {
				const previous = mount();
				const oldFrame = yield* Effect.promise(() =>
					screen.findByTitle<HTMLIFrameElement>("Fixture plugin"),
				);
				const staleProof = frameBootstrapProof(oldFrame);
				previous.unmount();

				const current = mount();
				const frame = yield* Effect.promise(() =>
					screen.findByTitle<HTMLIFrameElement>("Fixture plugin"),
				);
				const proof = frameBootstrapProof(frame);
				expect(frame.hasAttribute("src")).toBe(false);
				expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
				expect(proof.nonce).not.toBe(staleProof.nonce);
				const unexpected: unknown[] = [];
				const stale = offerFramePort(frame, staleProof);
				const otherOrigin = offerFramePort(frame, proof, "https://ryot.example");
				for (const port of [stale, otherOrigin]) {
					port.addEventListener("message", (event) => unexpected.push(event.data));
					port.start();
				}
				try {
					const bridge = yield* connectFrame(frame);
					bridge.port.postMessage(bridge.ready);
					yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(1)));

					const duplicate = offerFramePort(frame, proof);
					duplicate.addEventListener("message", (event) => unexpected.push(event.data));
					duplicate.start();
					try {
						current.move({ search: "", kind: "route", path: "/detail" }, 1);
						yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(2)));
						yield* waitForMessagePortMacrotask;
						expect(unexpected).toEqual([]);
					} finally {
						duplicate.close();
					}
				} finally {
					stale.close();
					otherOrigin.close();
				}
			}),
		testTimeout,
	);

	it.live(
		"hands the open bridge's capture to a replaced capture receiver",
		() =>
			Effect.gen(function* () {
				const first: (undefined | PreviewCapture)[] = [];
				const second: (undefined | PreviewCapture)[] = [];
				const view = mount({ onCaptureReady: (capture) => first.push(capture) });
				const frame = yield* Effect.promise(() =>
					screen.findByTitle<HTMLIFrameElement>("Fixture plugin"),
				);
				const bridge = yield* connectFrame(frame);
				bridge.port.postMessage(bridge.ready);
				yield* Effect.promise(() => waitFor(() => expect(first).toHaveLength(1)));
				const [capture] = first;
				expect(capture).toBeDefined();

				view.setCaptureReady((next) => second.push(next));
				expect(second).toHaveLength(1);
				const [replacementCapture] = second;
				assert(replacementCapture !== undefined);
				const pending = yield* Effect.forkChild(replacementCapture());
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(bridge.messages).toContainEqual({ type: "capture", requestId: "capture-1" }),
					),
				);
				bridge.port.postMessage({
					outcome: "success",
					requestId: "capture-1",
					type: "capture-result",
					image: new Blob(["preview"], { type: "image/png" }),
				});
				const image = yield* Fiber.join(pending);
				expect(yield* Effect.promise(() => image.text())).toBe("preview");

				view.unmount();
				expect(first).toEqual([capture]);
				expect(second).toEqual([replacementCapture, undefined]);
			}),
		testTimeout,
	);

	it.live(
		"uses one document and bridge while location and global history change",
		() =>
			Effect.gen(function* () {
				const host = mount();
				yield* Effect.promise(() => flush());
				const frame = yield* Effect.promise(() =>
					screen.findByTitle<HTMLIFrameElement>("Fixture plugin"),
				);
				const bridge = yield* connectFrame(frame);
				bridge.port.postMessage(bridge.ready);
				yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(1)));

				host.move({ kind: "route", path: "/details", search: "keep=1&tab=stats" }, 1);
				yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(2)));

				expect(screen.getByTitle("Fixture plugin")).toBe(frame);
				expect(bridge.init).toMatchObject({ safeAreaTop: 7, safeAreaBottom: 11 });
				expect(bridge.messages[1]).toMatchObject({
					index: 1,
					key: "k1",
					compact: true,
					edgeBack: true,
					location: { kind: "route", path: "/details", search: "keep=1&tab=stats" },
				});
			}),
		testTimeout,
	);

	it.live(
		"uses the current collection editor callback and cancels requests while inert",
		() =>
			Effect.gen(function* () {
				const host = mount();
				yield* Effect.promise(() => flush());
				const frame = yield* Effect.promise(() =>
					screen.findByTitle<HTMLIFrameElement>("Fixture plugin"),
				);
				const bridge = yield* connectFrame(frame);
				bridge.port.postMessage(bridge.ready);
				yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(1)));

				const edits: EditCollectionRequest[] = [];
				const screens: Parameters<typeof host.setScreens>[0] = {
					onEditCollection: (request) =>
						Effect.sync(() => edits.push(request)).pipe(
							Effect.as<EditCollectionOutcome>({ kind: "deleted" }),
						),
				};
				host.setScreens(screens);
				bridge.port.postMessage({
					requestId: "edit-1",
					collectionId: "collection-1",
					type: "edit-collection-screen",
				});
				yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(2)));
				expect(bridge.messages[1]).toEqual({
					outcome: "success",
					requestId: "edit-1",
					value: { kind: "deleted" },
					type: "edit-collection-screen-result",
				});

				host.setScreens({ ...screens, inert: true });
				expect(frame.hasAttribute("inert")).toBe(true);
				bridge.port.postMessage({
					requestId: "edit-2",
					collectionId: "collection-2",
					type: "edit-collection-screen",
				});
				yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(3)));
				expect(bridge.messages[2]).toEqual({
					outcome: "success",
					requestId: "edit-2",
					value: { kind: "cancelled" },
					type: "edit-collection-screen-result",
				});
				expect(edits).toEqual<unknown>([{ collectionId: "collection-1" }]);
				host.setScreens(screens);
				expect(frame.hasAttribute("inert")).toBe(false);
				expect(screen.getByTitle("Fixture plugin")).toBe(frame);
			}),
		testTimeout,
	);

	it.live(
		"refreshes the plugin after changed reminders, but not after cancellation",
		() =>
			Effect.gen(function* () {
				const host = mount();
				yield* Effect.promise(() => flush());
				const frame = yield* Effect.promise(() =>
					screen.findByTitle<HTMLIFrameElement>("Fixture plugin"),
				);
				const bridge = yield* connectFrame(frame);
				bridge.port.postMessage(bridge.ready);
				yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(1)));

				const changedRequests: ManageRemindersRequest[] = [];
				host.setScreens({
					onManageReminders: (request) =>
						Effect.sync(() => changedRequests.push(request)).pipe(
							Effect.map((): ManageRemindersOutcome => ({ kind: "changed" })),
						),
				});
				bridge.port.postMessage({
					entityId: "entity-1",
					parentEntityId: "parent-1",
					requestId: "reminders-changed",
					type: "manage-reminders-screen",
				});
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(bridge.messages).toContainEqual(
							objectContaining({
								requestId: "reminders-changed",
								type: "manage-reminders-screen-result",
							}),
						),
					),
				);
				expect(bridge.messages).toContainEqual({ type: "page-refresh" });
				expect(changedRequests).toEqual<unknown>([
					{ entityId: "entity-1", parentEntityId: "parent-1" },
				]);

				host.setScreens({
					onManageReminders: () => Effect.succeed<ManageRemindersOutcome>({ kind: "cancelled" }),
				});
				bridge.port.postMessage({
					entityId: "entity-2",
					type: "manage-reminders-screen",
					requestId: "reminders-cancelled",
				});
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(bridge.messages).toContainEqual(
							objectContaining({
								requestId: "reminders-cancelled",
								type: "manage-reminders-screen-result",
							}),
						),
					),
				);
				expect(
					bridge.messages.filter(
						(message) =>
							typeof message === "object" &&
							message !== null &&
							"type" in message &&
							message.type === "page-refresh",
					),
				).toHaveLength(1);
			}),
		testTimeout,
	);

	it.live(
		"cancels reminders on document replacement and suppresses the late result",
		() =>
			Effect.gen(function* () {
				const release = yield* Deferred.make<ManageRemindersOutcome>();
				const host = mount();
				yield* Effect.promise(() => flush());
				const frame = yield* Effect.promise(() =>
					screen.findByTitle<HTMLIFrameElement>("Fixture plugin"),
				);
				const bridge = yield* connectFrame(frame);
				bridge.port.postMessage(bridge.ready);
				yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(1)));
				const requests: ManageRemindersRequest[] = [];
				host.setScreens({
					onManageReminders: (request) =>
						Effect.sync(() => requests.push(request)).pipe(
							Effect.flatMap(() => Effect.uninterruptible(Deferred.await(release))),
						),
				});
				bridge.port.postMessage({
					entityId: "entity-1",
					requestId: "reminders-stale",
					type: "manage-reminders-screen",
				});
				yield* Effect.promise(() => waitFor(() => expect(requests).toHaveLength(1)));
				host.replace("page-2");
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(bridge.messages).toContainEqual(
							objectContaining({ type: "document", documentKey: "page-2" }),
						),
					),
				);
				const changed: ManageRemindersOutcome = { kind: "changed" };
				yield* Deferred.succeed(release, changed);
				yield* Effect.promise(() => flush());

				expect(
					bridge.messages.filter(
						(message) =>
							typeof message === "object" &&
							message !== null &&
							"requestId" in message &&
							message.requestId === "reminders-stale",
					),
				).toEqual([
					{
						outcome: "success",
						requestId: "reminders-stale",
						value: { kind: "cancelled" },
						type: "manage-reminders-screen-result",
					},
				]);
				expect(bridge.messages).not.toContainEqual({ type: "page-refresh" });
			}),
		testTimeout,
	);

	it.live(
		"replaces a document without reloading the iframe and clears page-owned state",
		() =>
			Effect.gen(function* () {
				const host = mount();
				const frame = yield* Effect.promise(() =>
					screen.findByTitle<HTMLIFrameElement>("Fixture plugin"),
				);
				const srcDoc = frame.srcdoc;
				const bridge = yield* connectFrame(frame);
				bridge.port.postMessage(bridge.ready);
				yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(1)));
				bridge.port.postMessage({ count: 1, guarded: false, type: "overlay-state" });
				bridge.port.postMessage({ shortcuts: ["A"], type: "page-shortcuts" });
				yield* Effect.promise(() => waitFor(() => expect(host.backInterceptors.run()).toBe(true)));
				host.replace("page-2");
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(bridge.messages).toContainEqual(
							objectContaining({
								type: "document",
								documentKey: "page-2",
								page: objectContaining({ target: objectContaining({ path: "page-2" }) }),
							}),
						),
					),
				);
				expect(screen.getByTitle("Fixture plugin")).toBe(frame);
				expect(frame.srcdoc).toBe(srcDoc);
				expect(host.documentLoads()).toBe(1);
				expect(host.backInterceptors.run()).toBe(false);
			}),
		testTimeout,
	);

	it.live(
		"sizes an inline frame to the content height its document reports",
		() =>
			Effect.gen(function* () {
				mount({ embedded: "inline" });
				const frame = yield* Effect.promise(() =>
					screen.findByTitle<HTMLIFrameElement>("Fixture plugin"),
				);
				expect(frame.style.height).toBe("0px");
				const bridge = yield* connectFrame(frame);
				bridge.port.postMessage(bridge.ready);
				yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(1)));
				bridge.port.postMessage({ height: 480, type: "content-height" });
				yield* Effect.promise(() => waitFor(() => expect(frame.style.height).toBe("480px")));
			}),
		testTimeout,
	);

	it.live(
		"lends an inline frame the window while an overlay is open, holding its space in the page",
		() =>
			Effect.gen(function* () {
				mount({ embedded: "inline" });
				const frame = yield* Effect.promise(() =>
					screen.findByTitle<HTMLIFrameElement>("Fixture plugin"),
				);
				const bridge = yield* connectFrame(frame);
				bridge.port.postMessage(bridge.ready);
				yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(1)));
				bridge.port.postMessage({ height: 480, type: "content-height" });
				yield* Effect.promise(() => waitFor(() => expect(frame.style.height).toBe("480px")));

				bridge.port.postMessage({ count: 1, guarded: false, type: "overlay-state" });
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(bridge.messages.at(-1)).toMatchObject({
							type: "viewport",
							inlineBox: { height: 480 },
						}),
					),
				);
				expect(frame.getAttribute("popover")).toBe("manual");
				expect(frame.style.height).toBe("");
				expect(frame.parentElement?.style.height).toBe("480px");

				bridge.port.postMessage({ count: 0, guarded: false, type: "overlay-state" });
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(bridge.messages.at(-1)).toEqual({
							safeAreaTop: 7,
							type: "viewport",
							safeAreaBottom: 11,
						}),
					),
				);
				expect(frame.hasAttribute("popover")).toBe(false);
				expect(frame.style.height).toBe("480px");
			}),
		testTimeout,
	);

	it.live(
		"suppresses retained frame effects and refreshes once after a missed mutation",
		() =>
			Effect.gen(function* () {
				const host = mount();
				yield* Effect.promise(() => flush());
				const bridge = yield* connectFrame(
					yield* Effect.promise(() => screen.findByTitle<HTMLIFrameElement>("Fixture plugin")),
				);
				bridge.port.postMessage(bridge.ready);
				yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(1)));
				bridge.port.postMessage({ count: 1, guarded: false, type: "overlay-state" });
				yield* Effect.promise(() => waitFor(() => expect(host.backInterceptors.run()).toBe(true)));

				host.setActive(false);
				host.refresh();
				expect(host.backInterceptors.run()).toBe(false);
				expect(bridge.messages).not.toContainEqual({ type: "page-refresh" });

				host.setActive(true);
				yield* Effect.promise(() =>
					waitFor(() => expect(bridge.messages).toContainEqual({ type: "page-refresh" })),
				);
				expect(
					bridge.messages.filter(
						(message) =>
							typeof message === "object" &&
							message !== null &&
							Reflect.get(message, "type") === "page-refresh",
					),
				).toHaveLength(1);
			}),
		testTimeout,
	);

	it.live(
		"sends one lifecycle page refresh only when the application becomes visible",
		() => {
			const visibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
			return Effect.gen(function* () {
				mount();
				yield* Effect.promise(() => flush());
				const bridge = yield* connectFrame(
					yield* Effect.promise(() => screen.findByTitle<HTMLIFrameElement>("Fixture plugin")),
				);
				bridge.port.postMessage(bridge.ready);
				yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(1)));

				act(() => {
					Object.defineProperty(document, "visibilityState", {
						value: "hidden",
						configurable: true,
					});
					document.dispatchEvent(new Event("visibilitychange"));
				});
				expect(bridge.messages).not.toContainEqual({ type: "page-refresh" });

				act(() => {
					Object.defineProperty(document, "visibilityState", {
						value: "visible",
						configurable: true,
					});
					document.dispatchEvent(new Event("visibilitychange"));
				});
				yield* Effect.promise(() =>
					waitFor(() => expect(bridge.messages).toContainEqual({ type: "page-refresh" })),
				);
				expect(
					bridge.messages.filter(
						(message) =>
							typeof message === "object" &&
							message !== null &&
							Reflect.get(message, "type") === "page-refresh",
					),
				).toHaveLength(1);
			}).pipe(
				Effect.ensuring(
					Effect.sync(() => {
						if (visibility) {
							Object.defineProperty(document, "visibilityState", visibility);
						} else {
							Reflect.deleteProperty(document, "visibilityState");
						}
					}),
				),
			);
		},
		testTimeout,
	);

	it.live(
		"sends the same page refresh on native resume and releases the listener",
		() =>
			Effect.gen(function* () {
				let resume: undefined | (() => void);
				let released = false;
				const host = mount({
					subscribeResume: (resumed) => {
						resume = resumed;
						return () => {
							released = true;
						};
					},
				});
				yield* Effect.promise(() => flush());
				const bridge = yield* connectFrame(
					yield* Effect.promise(() => screen.findByTitle<HTMLIFrameElement>("Fixture plugin")),
				);
				bridge.port.postMessage(bridge.ready);
				yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(1)));

				act(() => resume?.());
				yield* Effect.promise(() =>
					waitFor(() => expect(bridge.messages).toContainEqual({ type: "page-refresh" })),
				);
				expect(
					bridge.messages.filter(
						(message) =>
							typeof message === "object" &&
							message !== null &&
							Reflect.get(message, "type") === "page-refresh",
					),
				).toHaveLength(1);

				host.unmount();
				expect(released).toBe(true);
			}),
		testTimeout,
	);

	it.live(
		"registers iframe Back ownership until the frame reports no overlays",
		() =>
			Effect.gen(function* () {
				const host = mount();
				yield* Effect.promise(() => flush());
				const bridge = yield* connectFrame(
					yield* Effect.promise(() => screen.findByTitle<HTMLIFrameElement>("Fixture plugin")),
				);
				bridge.port.postMessage(bridge.ready);
				yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(1)));
				bridge.port.postMessage({ count: 1, guarded: false, type: "overlay-state" });
				yield* Effect.promise(() => waitFor(() => expect(host.backInterceptors.run()).toBe(true)));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(bridge.messages).toContainEqual({
							requestId: "overlay-1",
							type: "dismiss-overlay",
						}),
					),
				);

				bridge.port.postMessage({ requestId: "overlay-1", type: "dismiss-overlay-result" });
				expect(host.backInterceptors.run()).toBe(true);
				bridge.port.postMessage({ count: 0, guarded: false, type: "overlay-state" });
				yield* Effect.promise(() => waitFor(() => expect(host.backInterceptors.run()).toBe(false)));
			}),
		testTimeout,
	);

	it.live(
		"keeps the current frame mounted when an invalidation reports an update",
		() =>
			Effect.gen(function* () {
				let reloads = 0;
				let checks = 0;
				const host = mount({
					onReloadCurrent: () => {
						reloads += 1;
					},
					onCheckFreshness: () => {
						checks += 1;
						return Effect.succeed(false);
					},
				});
				yield* Effect.promise(() => flush());
				const frame = yield* Effect.promise(() =>
					screen.findByTitle<HTMLIFrameElement>("Fixture plugin"),
				);
				const bridge = yield* connectFrame(frame);
				bridge.port.postMessage(bridge.ready);
				yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(1)));

				host.move(home, 0, 1);

				const notice = yield* Effect.promise(() =>
					screen.findByText("Reload to get the latest version. Unsaved changes will be lost."),
				);
				expect(notice.getAttribute("role")).toBe("status");
				expect(checks).toBe(1);
				expect(screen.getByTitle("Fixture plugin")).toBe(frame);
				expect(reloads).toBe(0);
				fireEvent.click(screen.getByRole("button", { name: "Reload" }));
				expect(reloads).toBe(1);
			}),
		testTimeout,
	);

	it.live(
		"accepts background submissions only from an active, interactive, current frame",
		() =>
			Effect.gen(function* () {
				const host = mount({ onCheckFreshness: () => Effect.succeed(false) });
				yield* Effect.promise(() => flush());
				const frame = yield* Effect.promise(() =>
					screen.findByTitle<HTMLIFrameElement>("Fixture plugin"),
				);
				const bridge = yield* connectFrame(frame);
				bridge.port.postMessage(bridge.ready);
				yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(1)));
				const submit = (key: string) =>
					bridge.port.postMessage({
						input: null,
						idempotencyKey: key,
						operationSlug: "log",
						packageId: "test/fixture",
						requestId: `request-${key}`,
						label: { key: "entry.logged" },
						type: "background-operation-request",
						submittedAt: "2026-10-19T00:00:00.000Z",
					});
				const reply = (key: string) =>
					bridge.messages.find(
						(message) =>
							typeof message === "object" &&
							message !== null &&
							"requestId" in message &&
							message.requestId === `request-${key}`,
					);

				submit("active");
				yield* Effect.promise(() => waitFor(() => expect(reply("active")).toBeDefined()));
				expect(reply("active")).toEqual({
					outcome: "success",
					requestId: "request-active",
					submissionId: "submission-active",
					type: "background-operation-accepted",
				});

				host.setActive(false);
				submit("inactive");
				yield* Effect.promise(() => waitFor(() => expect(reply("inactive")).toBeDefined()));
				expect(reply("inactive")).toEqual(refusedBackground("inactive"));

				host.setScreens({ inert: true });
				submit("inert");
				yield* Effect.promise(() => waitFor(() => expect(reply("inert")).toBeDefined()));
				expect(reply("inert")).toEqual(refusedBackground("inert"));

				host.setScreens({});
				host.move(home, 0, 1);
				yield* Effect.promise(() =>
					screen.findByText("Reload to get the latest version. Unsaved changes will be lost."),
				);
				submit("update-pending");
				yield* Effect.promise(() => waitFor(() => expect(reply("update-pending")).toBeDefined()));
				expect(reply("update-pending")).toEqual(refusedBackground("update-pending"));
				expect(host.backgroundRequests).toEqual(["active"]);
			}),
		testTimeout,
	);

	it.live(
		"keeps the bridge mounted and reports a clear failure when an operation is stale",
		() =>
			Effect.gen(function* () {
				let reloads = 0;
				mount({
					onReloadCurrent: () => {
						reloads += 1;
					},
					onInvokeOperation: () => Effect.succeed({ outcome: "stale-session" }),
				});
				yield* Effect.promise(() => flush());
				const frame = yield* Effect.promise(() =>
					screen.findByTitle<HTMLIFrameElement>("Fixture plugin"),
				);
				const bridge = yield* connectFrame(frame);
				bridge.port.postMessage(bridge.ready);
				yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(1)));

				bridge.port.postMessage({
					input: null,
					operationSlug: "mutate",
					packageId: "test/fixture",
					type: "operation-request",
					requestId: "stale-operation",
				});

				yield* Effect.promise(() =>
					screen.findByText("Reload to get the latest version. Unsaved changes will be lost."),
				);
				expect(screen.getByTitle("Fixture plugin")).toBe(frame);
				expect(reloads).toBe(0);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(bridge.messages).toContainEqual({
							outcome: "failure",
							type: "operation-result",
							reason: "operation-failed",
							requestId: "stale-operation",
						}),
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"reprepares the page when the bridge fails",
		() =>
			Effect.gen(function* () {
				let parentReloads = 0;
				const host = mount({
					onReloadCurrent: () => {
						parentReloads += 1;
					},
				});
				yield* Effect.promise(() => flush());
				const frame = yield* Effect.promise(() =>
					screen.findByTitle<HTMLIFrameElement>("Fixture plugin"),
				);
				const bridge = yield* connectFrame(frame);
				bridge.port.postMessage(bridge.ready);
				yield* Effect.promise(() => waitFor(() => expect(bridge.messages).toHaveLength(1)));

				bridge.port.postMessage({ reason: "failed", type: "lifecycle-close" });

				yield* Effect.promise(() => screen.findByText("This plugin stopped working."));
				expect(screen.getByText("Recovery paths")).toBeTruthy();
				expect(screen.queryByTitle("Fixture plugin")).toBeNull();
				fireEvent.click(screen.getByRole("button", { name: "Try again" }));
				expect(screen.queryByTitle("Fixture plugin")).toBeNull();
				expect(parentReloads).toBe(1);
				host.unmount();
			}),
		testTimeout,
	);

	it.live(
		"offers a retry without rendering a frame when the document cannot load",
		() =>
			Effect.gen(function* () {
				let reloads = 0;
				mount({
					onReloadCurrent: () => {
						reloads++;
					},
					onLoadDocument: () =>
						Effect.fail(new AuthenticatedApiError({ cause: new Error("stale document") })),
				});
				yield* Effect.promise(() => screen.findByText("This plugin stopped working."));
				expect(screen.getByText("Recovery paths")).toBeTruthy();
				expect(screen.queryByTitle("Fixture plugin")).toBeNull();
				fireEvent.click(screen.getByRole("button", { name: "Try again" }));
				expect(reloads).toBe(1);
			}),
		testTimeout,
	);
});
