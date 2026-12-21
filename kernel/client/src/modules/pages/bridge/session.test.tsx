import { afterEach, describe, expect } from "bun:test";

import type { EntityEditorSaveRequest } from "@ryot-io/contract/modules/entities/editor";
import {
	EntityId,
	EntitySchemaSlug,
	PluginId,
	PluginPackageId,
	PluginRevisionId,
} from "@ryot-io/contract/schema/brands";
import { emptyCatalogRegistry, registerCatalog } from "@ryot-io/i18n/catalog";
import { KERNEL_NAMESPACE } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
// eslint-disable unicorn/require-post-message-target-origin -- MessagePort takes a transfer list, not an origin
import {
	type AddToCollectionOutcome,
	type AddToCollectionRequest,
	CLIENT_API_VERSION,
	CLIENT_ARTIFACT_FORMAT,
	CLIENT_BRIDGE_MAX_PENDING_REQUESTS,
	CLIENT_BRIDGE_PROTOCOL_VERSION,
	CLIENT_COMPILER_VERSION,
	type ClientPageContext,
	type DeviceStorageOutcome,
	type DeviceStorageRequest,
	type EditCollectionOutcome,
	type EditCollectionRequest,
	type KernelShortcut,
	type ManageRemindersOutcome,
	type ManageRemindersRequest,
	type PageShortcutKey,
	type PickEntityOutcome,
	type PluginAssetOutcome,
	type PluginBridgeInit,
	type PluginBridgeNavigate,
	type PluginBridgePickEntityScreen,
	type PluginBridgeReady,
	type PluginCollectionRequest,
	type PluginIosLiveActivityOutcome,
	type PluginLogicalLocation,
	type PluginOperationOutcome,
	type PluginOperationRequest,
	type PluginRouteLocation,
	type PluginRyotQLOutcome,
	type PluginRyotQLRequest,
	type PluginThemeSnapshot,
	type PluginUploadRequest,
	type ReportEntityOutcome,
	type ReportEntityRequest,
	type ShareOutcome,
	type ShareRequest,
} from "@ryot-io/plugin-client-contract";
import { createRyotClient } from "@ryot-io/plugin-client-sdk";
import {
	createTestRyotAdapter,
	testBridgeLocale,
	testCatalog,
} from "@ryot-io/plugin-client-sdk/testing";
import { objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import {
	bridgeCatalogNamespaces,
	bridgeLocaleState,
	isDisplayTextAllowed,
	openPluginBridge,
	type PluginBridgeLocaleState,
	type PluginBridgeSession,
	servedCatalogRegistry,
} from "#/modules/pages/bridge/session";
import { receiveBridgeInit } from "#/modules/pages/bridge/session.test-support";
import type { PageScreenReadiness } from "#/modules/shell/page-presentation";

const rejection = { namespace: "fixture", key: "operation.rejected" };

const compositionHash = "composition-hash";
const home: PluginRouteLocation = { path: "/", search: "", kind: "route" };
const detail: PluginRouteLocation = { search: "", kind: "route", path: "/details/1" };
const entity: PluginLogicalLocation = {
	search: "",
	kind: "entity",
	entityId: EntityId.make("entity-1"),
	entitySchemaSlug: EntitySchemaSlug.make("show"),
};
const nav = (location: PluginLogicalLocation = home, index = 0) => ({
	index,
	location,
	compact: false,
	edgeBack: false,
	key: `k${index}`,
	leading: "none" as const,
});
const at = (location: PluginLogicalLocation = home, index = 0) => ({
	...nav(location, index),
	type: "location" as const,
});
const lightTheme: PluginThemeSnapshot = { resolvedMode: "light" };
const englishLocale = testBridgeLocale();
const portuguese = testCatalog("plugin-1", { "plugin.name": "Português" });
const brazilian = testCatalog("plugin-1", { "plugin.name": "Brasileiro" });
const darkTheme: PluginThemeSnapshot = { resolvedMode: "dark" };
const document = {
	queries: {
		items: {
			from: { alias: "item", table: "item" },
			output: { fields: [], orderBy: [], type: "rows", pagination: { limit: 10 } },
		},
	},
} as const;

const capabilityRequests = {
	asset: { type: "asset-request", assets: [{ type: "local", key: "picture.png" }] },

	ryotql: {
		action: "execute",
		type: "ryotql-request",
		request: { source: { document, kind: "inline" } },
	},

	upload: {
		action: "temporary",
		fileName: "items.csv",
		type: "upload-request",
		contentType: "text/csv",
		source: new Blob(["data"]),
	},

	"device-storage": {
		key: "order",
		action: "get",
		pluginId: "fixture",
		type: "device-storage-request",
	},

	operation: { input: null, operationSlug: "greet", type: "operation-request" },

	collection: {
		type: "collection-request",
		action: "upsert-membership",
		input: { entityId: "entity-1", collectionId: "collection-1" },
	},
};
const capabilities: ReadonlyArray<keyof typeof capabilityRequests> = [
	"asset",
	"collection",
	"operation",
	"device-storage",
	"upload",
	"ryotql",
];

const ports: MessagePort[] = [];
const sessions: PluginBridgeSession[] = [];

afterEach(() => {
	for (const session of sessions.splice(0)) {
		session.close();
	}
	for (const port of ports.splice(0)) {
		port.close();
	}
});

const delay = (ms: number) => Effect.runPromise(Effect.sleep(ms));

function deferred<T>(): PromiseWithResolvers<T> {
	return Promise.withResolvers<T>();
}

const invalidDeviceRequest = { outcome: "failure", reason: "invalid-request" } as const;

const connect = Effect.fnUntraced(function* (
	options: {
		readonly timeoutMs?: number;
		readonly page?: ClientPageContext;
		readonly onDevice?: Parameters<typeof openPluginBridge>[0]["onDevice"];
		readonly onAssets?: Parameters<typeof openPluginBridge>[0]["onAssets"];
		readonly onUpload?: Parameters<typeof openPluginBridge>[0]["onUpload"];
		readonly onRyotQL?: Parameters<typeof openPluginBridge>[0]["onRyotQL"];
		readonly onAccount?: Parameters<typeof openPluginBridge>[0]["onAccount"];
		readonly onShare?: (request: ShareRequest) => Effect.Effect<ShareOutcome>;
		readonly onOperation?: Parameters<typeof openPluginBridge>[0]["onOperation"];
		readonly scheduleOverlayDismissTimeout?: (onTimeout: () => void) => () => void;
		readonly onCollection?: Parameters<typeof openPluginBridge>[0]["onCollection"];
		readonly onEntitySave?: Parameters<typeof openPluginBridge>[0]["onEntitySave"];
		readonly onEnrichment?: Parameters<typeof openPluginBridge>[0]["onEnrichment"];
		readonly onDiagnostic?: Parameters<typeof openPluginBridge>[0]["onDiagnostic"];
		readonly watchEntities?: Parameters<typeof openPluginBridge>[0]["watchEntities"];
		readonly onExternalLink?: Parameters<typeof openPluginBridge>[0]["onExternalLink"];
		readonly onUserSettings?: Parameters<typeof openPluginBridge>[0]["onUserSettings"];
		readonly onDeviceStorage?: Parameters<typeof openPluginBridge>[0]["onDeviceStorage"];
		readonly onIosLiveActivity?: Parameters<typeof openPluginBridge>[0]["onIosLiveActivity"];
		readonly onReportEntity?: (request: ReportEntityRequest) => Effect.Effect<ReportEntityOutcome>;
		readonly onBackgroundOperation?: Parameters<
			typeof openPluginBridge
		>[0]["onBackgroundOperation"];
		readonly onPickEntity?: (
			request: PluginBridgePickEntityScreen,
		) => Effect.Effect<PickEntityOutcome>;
		readonly onEditCollection?: (
			request: EditCollectionRequest,
		) => Effect.Effect<EditCollectionOutcome>;
		readonly onAddToCollection?: (
			request: AddToCollectionRequest,
		) => Effect.Effect<AddToCollectionOutcome>;
		readonly onManageReminders?: (
			request: ManageRemindersRequest,
		) => Effect.Effect<ManageRemindersOutcome>;
		readonly onCalendarSourceVisibility?: Parameters<
			typeof openPluginBridge
		>[0]["onCalendarSourceVisibility"];
	} = {},
) {
	const backs: null[] = [];
	const readies: null[] = [];
	const failures: null[] = [];
	const received: unknown[] = [];
	const overlayStates: number[] = [];
	const shortcuts: KernelShortcut[] = [];
	const entityPicks: unknown[] = [];
	const collectionEdits: unknown[] = [];
	const collectionAdds: unknown[] = [];
	const reminderScreens: ManageRemindersRequest[] = [];
	const { port2: rawPort, port1: hostPort } = new MessageChannel();
	const navigations: PluginBridgeNavigate[] = [];
	const screenStates: PageScreenReadiness[] = [];
	const pageShortcuts: (readonly PageShortcutKey[])[] = [];
	const operationCalls: Array<{
		readonly input: unknown;
		readonly packageId: string;
		readonly operationSlug: string;
	}> = [];

	const session = openPluginBridge({
		inline: false,
		port: hostPort,
		compositionHash,
		navigation: nav(),
		theme: lightTheme,
		page: options.page,
		onHeader: () => {},
		locale: englishLocale,
		documentKey: "page-1",
		onOpenDrawer: () => {},
		onPageSearch: () => {},
		timeoutMs: options.timeoutMs,
		onReady: () => readies.push(null),
		onFailure: () => failures.push(null),
		onNavigateBack: () => backs.push(null),
		viewport: { safeAreaTop: 0, safeAreaBottom: 0 },
		onDiagnostic: options.onDiagnostic ?? (() => {}),
		onNavigate: (request) => navigations.push(request),
		onScreenState: (state) => screenStates.push(state),
		onAssets: options.onAssets ?? (() => Effect.never),
		onRyotQL: options.onRyotQL ?? (() => Effect.never),
		onUpload: options.onUpload ?? (() => Effect.never),
		onOverlayState: (count) => overlayStates.push(count),
		onAccount: options.onAccount ?? (() => Effect.never),
		onKernelShortcut: (shortcut) => shortcuts.push(shortcut),
		onCollection: options.onCollection ?? (() => Effect.never),
		onEntitySave: options.onEntitySave ?? (() => Effect.never),
		onEnrichment: options.onEnrichment ?? (() => Effect.never),
		onUserSettings: options.onUserSettings ?? (() => Effect.never),
		onExternalLink: options.onExternalLink ?? (() => Effect.never),
		onPageShortcuts: (registered) => pageShortcuts.push(registered),
		onDeviceStorage: options.onDeviceStorage ?? (() => Effect.never),
		scheduleOverlayDismissTimeout: options.scheduleOverlayDismissTimeout,
		onDevice: options.onDevice ?? (() => Effect.succeed(invalidDeviceRequest)),
		onBackgroundOperation: options.onBackgroundOperation ?? (() => Effect.never),
		onCalendarSourceVisibility: options.onCalendarSourceVisibility ?? (() => Effect.never),
		watchEntities: options.watchEntities ?? (() => ({ update: () => {}, dispose: () => {} })),
		onIosLiveActivity:
			options.onIosLiveActivity ??
			(() =>
				Effect.succeed<PluginIosLiveActivityOutcome>({
					outcome: "success",
					value: { status: "unsupported" },
				})),
		onOperation:
			options.onOperation ??
			((request) => {
				operationCalls.push({
					input: request.input,
					packageId: request.packageId,
					operationSlug: request.operationSlug,
				});
				return Effect.never;
			}),
		onHostScreen: (message) => {
			const cancelled = Effect.succeed({ kind: "cancelled" as const });
			switch (message.type) {
				case "share-screen": {
					const { type: _type, requestId: _requestId, ...request } = message;
					return options.onShare?.(request) ?? cancelled;
				}
				case "pick-entity-screen": {
					const request = message;
					entityPicks.push(request);
					return options.onPickEntity?.(request) ?? cancelled;
				}
				case "report-entity-screen": {
					const { type: _type, requestId: _requestId, ...request } = message;
					return options.onReportEntity?.(request) ?? cancelled;
				}
				case "edit-collection-screen": {
					const { type: _type, requestId: _requestId, ...request } = message;
					collectionEdits.push(request);
					return options.onEditCollection?.(request) ?? cancelled;
				}
				case "manage-reminders-screen": {
					const { type: _type, requestId: _requestId, ...request } = message;
					reminderScreens.push(request);
					return options.onManageReminders?.(request) ?? cancelled;
				}
				case "add-to-collection-screen": {
					const { type: _type, requestId: _requestId, ...request } = message;
					collectionAdds.push(request);
					return options.onAddToCollection?.(request) ?? cancelled;
				}
				case "change-collection-members-screen":
				case "manage-collection-reviews-screen":
					break;
			}
			return cancelled;
		},
	});
	sessions.push(session);
	ports.push(rawPort);

	const init = yield* receiveBridgeInit(rawPort);
	rawPort.addEventListener("message", (event) => received.push(event.data));
	rawPort.start();
	const testPort = {
		close: () => rawPort.close(),
		postMessage: (message: unknown) => {
			const value =
				typeof message === "object" &&
				message !== null &&
				"type" in message &&
				message.type === "operation-request" &&
				!("packageId" in message)
					? { ...message, packageId: PluginPackageId.make("test/fixture") }
					: message;
			rawPort.postMessage(value);
		},
	};
	return {
		init,
		backs,
		session,
		readies,
		failures,
		received,
		shortcuts,
		navigations,
		entityPicks,
		screenStates,
		pageShortcuts,
		overlayStates,
		collectionAdds,
		operationCalls,
		reminderScreens,
		collectionEdits,
		pluginPort: testPort,
	};
});

const readyFor = (init: PluginBridgeInit): PluginBridgeReady => ({
	compositionHash,
	sessionId: init.sessionId,
	format: CLIENT_ARTIFACT_FORMAT,
	apiVersion: CLIENT_API_VERSION,
	compilerVersion: CLIENT_COMPILER_VERSION,
	bridgeVersion: CLIENT_BRIDGE_PROTOCOL_VERSION,
});

describe("bridge page screens", () => {
	it.live(
		"awaits a correlated persistence flush and retains failure as a blocked transition",
		() =>
			Effect.gen(function* () {
				const { init, session, received, pluginPort, screenStates } = yield* connect();
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toContainEqual(at(home, 0))));
				pluginPort.postMessage({ enabled: true, type: "persistence-state" });
				pluginPort.postMessage({
					index: 0,
					key: "k0",
					type: "screen-state",
					hasPreviousScreen: false,
				});
				yield* Effect.promise(() => waitFor(() => expect(screenStates).toHaveLength(1)));
				const pending = yield* Effect.forkChild(session.requestFlush(), { startImmediately: true });
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toContainEqual({ requestId: "flush-1", type: "flush-request" }),
					),
				);
				pluginPort.postMessage({ flushed: true, requestId: "wrong", type: "flush-result" });
				pluginPort.postMessage({ flushed: false, type: "flush-result", requestId: "flush-1" });
				expect(yield* Fiber.join(pending)).toBe(false);
				const retry = yield* Effect.forkChild(session.requestFlush(), { startImmediately: true });
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toContainEqual({ requestId: "flush-2", type: "flush-request" }),
					),
				);
				pluginPort.postMessage({ flushed: true, type: "flush-result", requestId: "flush-2" });
				expect(yield* Fiber.join(retry)).toBe(true);
			}),
		testTimeout,
	);
	it.live(
		"correlates capture results, accepts only PNG images and keeps only kernel failure reasons",
		() =>
			Effect.gen(function* () {
				const { init, session, received, pluginPort } = yield* connect();
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toContainEqual(at(home, 0))));
				const captured = yield* Effect.forkChild(session.requestCapture(), {
					startImmediately: true,
				});
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toContainEqual({ type: "capture", requestId: "capture-1" }),
					),
				);
				pluginPort.postMessage({
					outcome: "success",
					requestId: "wrong",
					type: "capture-result",
					image: new Blob(["other"], { type: "image/png" }),
				});
				pluginPort.postMessage({
					outcome: "success",
					requestId: "capture-1",
					type: "capture-result",
					image: new Blob(["capture"], { type: "image/png" }),
				});
				const image = yield* Fiber.join(captured);
				expect(yield* Effect.promise(() => image.text())).toBe("capture");
				const notPng = yield* Effect.forkChild(Effect.flip(session.requestCapture()), {
					startImmediately: true,
				});
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toContainEqual({ type: "capture", requestId: "capture-2" }),
					),
				);
				pluginPort.postMessage({
					outcome: "success",
					requestId: "capture-2",
					type: "capture-result",
					image: new Blob(["capture"], { type: "image/svg+xml" }),
				});
				expect((yield* Fiber.join(notPng)).reason).toEqual(
					kernelMessage("error.plugins.capture-failed"),
				);
				const reason = kernelMessage("client.pages.capture.save-failed");
				for (const [requestId, sent, expected] of [
					["capture-3", reason, reason],
					[
						"capture-4",
						{ namespace: "fixture", key: "capture.failed" },
						kernelMessage("error.plugins.capture-failed"),
					],
				] as const) {
					const failed = yield* Effect.forkChild(Effect.flip(session.requestCapture()), {
						startImmediately: true,
					});
					yield* Effect.promise(() =>
						waitFor(() => expect(received).toContainEqual({ requestId, type: "capture" })),
					);
					pluginPort.postMessage({
						requestId,
						reason: sent,
						outcome: "failure",
						type: "capture-result",
					});
					expect((yield* Fiber.join(failed)).reason).toEqual(expected);
				}
			}),
		testTimeout,
	);
	it.effect(
		"fails a capture the frame never answers",
		() =>
			Effect.gen(function* () {
				const { init, session, received, pluginPort } = yield* connect();
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toContainEqual(at(home, 0))));
				const failed = yield* Effect.forkChild(Effect.flip(session.requestCapture()), {
					startImmediately: true,
				});
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toContainEqual({ type: "capture", requestId: "capture-1" }),
					),
				);
				yield* TestClock.adjust("30 seconds");
				expect((yield* Fiber.join(failed)).reason).toEqual(
					kernelMessage("error.plugins.capture-failed"),
				);
			}),
		testTimeout,
	);
	it.live(
		"validates external-link requests and correlates bounded launch outcomes",
		() =>
			Effect.gen(function* () {
				const calls: unknown[] = [];
				const { init, received, failures, pluginPort } = yield* connect({
					onExternalLink: (request) =>
						Effect.sync(() => {
							calls.push(request);
							return request.url.endsWith("/blocked")
								? { outcome: "failure" as const, reason: "link-open-failed" as const }
								: { outcome: "success" as const };
						}),
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toContainEqual(at(home, 0))));
				for (const [requestId, url, outcome] of [
					["invalid", "javascript:alert(1)", { outcome: "failure", reason: "invalid-request" }],
					["success", "https://example.test", { outcome: "success" }],
					[
						"blocked",
						"https://example.test/blocked",
						{ outcome: "failure", reason: "link-open-failed" },
					],
				] as const) {
					pluginPort.postMessage({ url, requestId, type: "external-link-request" });
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(received).toContainEqual({
								...outcome,
								requestId,
								type: "external-link-result",
							}),
						),
					);
				}
				expect(calls).toEqual([
					{ url: "https://example.test" },
					{ url: "https://example.test/blocked" },
				]);
				expect(failures).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"delivers the latest document when navigation changes before handshake completes",
		() =>
			Effect.gen(function* () {
				const { init, session, received, pluginPort } = yield* connect();
				const page = {
					view: null,
					settings: {},
					contributors: [],
					dataSources: null,
					route: { params: {} },
					renderer: { name: "fixture", kind: "kernel" as const },
					target: {
						search: "",
						path: "/records",
						kind: "plugin-route" as const,
						packageId: PluginPackageId.make("test/fixture"),
					},
				};
				session.sendDocument("records", page, nav(detail, 1));
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toContainEqual({
							page,
							type: "document",
							documentKey: "records",
							navigation: at(detail, 1),
						}),
					),
				);
				expect(received).toHaveLength(1);
			}),
		testTimeout,
	);
	it.live(
		"replaces the document on the same port and cancels old page requests",
		() =>
			Effect.gen(function* () {
				let aborted = false;
				const { init, session, received, pluginPort, overlayStates, pageShortcuts } =
					yield* connect({
						onRyotQL: () =>
							Effect.promise((signal) => {
								signal.addEventListener("abort", () => {
									aborted = true;
								});
								// @effect-diagnostics-next-line newPromise:off -- This test keeps the injected host request pending to verify cancellation or admission.
								return new Promise<never>(() => {});
							}),
					});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toEqual([at()])));
				pluginPort.postMessage({
					action: "execute",
					type: "ryotql-request",
					requestId: "old-query",
					request: { source: { document, kind: "inline" } },
				});
				pluginPort.postMessage({ count: 1, type: "overlay-state" });
				pluginPort.postMessage({ shortcuts: ["A"], type: "page-shortcuts" });
				yield* Effect.promise(() => waitFor(() => expect(pageShortcuts).toContainEqual(["A"])));
				const page = {
					view: null,
					settings: {},
					contributors: [],
					dataSources: null,
					route: { params: {} },
					renderer: { name: "fixture", kind: "kernel" as const },
					target: {
						search: "",
						path: "/records",
						kind: "plugin-route" as const,
						packageId: PluginPackageId.make("test/fixture"),
					},
				};
				session.sendDocument("records", page, nav());
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toContainEqual({
							page,
							type: "document",
							navigation: at(),
							documentKey: "records",
						}),
					),
				);
				expect(aborted).toBe(true);
				expect(overlayStates.at(-1)).toBe(0);
				expect(pageShortcuts.at(-1)).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"interrupts a pending provider search on cancel and suppresses its result",
		() =>
			Effect.gen(function* () {
				const interrupted: null[] = [];
				const { init, received, pluginPort, entityPicks } = yield* connect({
					onPickEntity: () =>
						Effect.never.pipe(
							Effect.onInterrupt(() =>
								Effect.sync(() => {
									interrupted.push(null);
								}),
							),
						),
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toEqual([at()])));
				pluginPort.postMessage({
					initialQuery: "Sample",
					type: "pick-entity-screen",
					requestId: "pick-entity-screen-1",
					schema: { slug: "record", owner: { kind: "plugin", pluginId: "fixture-installation" } },
					library: {
						entryEvent: null,
						librarySchemaSlug: "fixture-library",
						relationshipSlug: "in-fixture-library",
					},
				});
				yield* Effect.promise(() => waitFor(() => expect(entityPicks).toHaveLength(1)));
				pluginPort.postMessage({
					requestId: "pick-entity-screen-1",
					type: "pick-entity-screen-cancel",
				});
				yield* Effect.promise(() => waitFor(() => expect(interrupted).toHaveLength(1)));
				expect(received).toEqual([at()]);
			}),
		testTimeout,
	);

	it.live(
		"sanitizes a collection screen outcome that carries more than its kind",
		() =>
			Effect.gen(function* () {
				const diagnostics: unknown[] = [];
				const saved = { kind: "saved" as const, properties: { note: "x" } };
				const { init, received, failures, pluginPort } = yield* connect({
					onAddToCollection: () => Effect.succeed(saved),
					onDiagnostic: (diagnostic) => diagnostics.push(diagnostic.type),
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toEqual([at()])));
				pluginPort.postMessage({
					entityId: "entity-1",
					type: "add-to-collection-screen",
					requestId: "add-to-collection-screen-1",
				});
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(2)));
				expect(received[1]).toEqual({
					outcome: "failure",
					reason: "malformed-result",
					requestId: "add-to-collection-screen-1",
					type: "add-to-collection-screen-result",
				});
				expect(diagnostics).toEqual(["add-to-collection-screen"]);
				expect(failures).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"keeps one pending host screen per frame across screen types",
		() =>
			Effect.gen(function* () {
				const release = yield* Deferred.make<void>();
				const { init, received, pluginPort, collectionAdds, collectionEdits } = yield* connect({
					onEditCollection: () =>
						Deferred.await(release).pipe(Effect.as({ kind: "deleted" as const })),
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toEqual([at()])));
				pluginPort.postMessage({ requestId: "edit-1", type: "edit-collection-screen" });
				yield* Effect.promise(() => waitFor(() => expect(collectionEdits).toHaveLength(1)));

				pluginPort.postMessage({
					requestId: "add-1",
					entityId: "entity-1",
					type: "add-to-collection-screen",
				});
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(2)));
				expect(received[1]).toEqual({
					requestId: "add-1",
					outcome: "success",
					value: { kind: "cancelled" },
					type: "add-to-collection-screen-result",
				});
				expect(collectionEdits).toHaveLength(1);
				expect(collectionAdds).toEqual([]);

				yield* Deferred.succeed(release, undefined);
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(3)));
				expect(received[2]).toEqual({
					outcome: "success",
					requestId: "edit-1",
					value: { kind: "deleted" },
					type: "edit-collection-screen-result",
				});
				pluginPort.postMessage({
					requestId: "add-2",
					entityId: "entity-1",
					type: "add-to-collection-screen",
				});
				yield* Effect.promise(() => waitFor(() => expect(collectionAdds).toHaveLength(1)));
			}),
		testTimeout,
	);

	it.live(
		"interrupts a collection screen only on its own plugin cancel message",
		() =>
			Effect.gen(function* () {
				const interrupted: string[] = [];
				const pendingScreen = (name: string) =>
					Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => interrupted.push(name))));
				const { init, received, pluginPort, collectionAdds, collectionEdits } = yield* connect({
					onEditCollection: () => pendingScreen("edit"),
					onAddToCollection: () => pendingScreen("add"),
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toEqual([at()])));

				pluginPort.postMessage({ requestId: "edit-1", type: "edit-collection-screen" });
				yield* Effect.promise(() => waitFor(() => expect(collectionEdits).toHaveLength(1)));
				pluginPort.postMessage({ requestId: "edit-1", type: "add-to-collection-screen-cancel" });
				pluginPort.postMessage({ requestId: "edit-1", type: "pick-entity-screen-cancel" });
				yield* Effect.promise(() => delay(20));
				expect(interrupted).toEqual([]);
				pluginPort.postMessage({ requestId: "edit-1", type: "edit-collection-screen-cancel" });
				yield* Effect.promise(() => waitFor(() => expect(interrupted).toEqual(["edit"])));

				pluginPort.postMessage({
					requestId: "add-1",
					entityId: "entity-1",
					type: "add-to-collection-screen",
				});
				yield* Effect.promise(() => waitFor(() => expect(collectionAdds).toHaveLength(1)));
				pluginPort.postMessage({ requestId: "add-1", type: "add-to-collection-screen-cancel" });
				yield* Effect.promise(() => waitFor(() => expect(interrupted).toEqual(["edit", "add"])));
				yield* Effect.promise(() => delay(20));
				expect(received).toEqual([at()]);
			}),
		testTimeout,
	);

	it.live(
		"cancels collection screens on document navigation and close without stale replies",
		() =>
			Effect.gen(function* () {
				const interrupted: string[] = [];
				const release = yield* Deferred.make<void>();
				const { init, session, received, pluginPort, collectionAdds, collectionEdits } =
					yield* connect({
						onAddToCollection: () =>
							Effect.never.pipe(
								Effect.onInterrupt(() => Effect.sync(() => interrupted.push("add"))),
							),
						onEditCollection: () =>
							Effect.uninterruptible(Deferred.await(release)).pipe(
								Effect.as({ kind: "deleted" as const }),
								Effect.onInterrupt(() => Effect.sync(() => interrupted.push("edit"))),
							),
					});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toEqual([at()])));

				pluginPort.postMessage({ requestId: "edit-1", type: "edit-collection-screen" });
				yield* Effect.promise(() => waitFor(() => expect(collectionEdits).toHaveLength(1)));
				const page = {
					view: null,
					settings: {},
					contributors: [],
					dataSources: null,
					route: { params: {} },
					renderer: { name: "fixture", kind: "kernel" as const },
					target: {
						search: "",
						path: "/other",
						kind: "plugin-route" as const,
						packageId: PluginPackageId.make("test/fixture"),
					},
				};
				session.sendDocument("page-2", page, nav());
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(2)));
				yield* Deferred.succeed(release, undefined);
				yield* Effect.promise(() => waitFor(() => expect(interrupted).toEqual(["edit"])));

				pluginPort.postMessage({
					requestId: "add-1",
					entityId: "entity-1",
					type: "add-to-collection-screen",
				});
				yield* Effect.promise(() => waitFor(() => expect(collectionAdds).toHaveLength(1)));
				session.close();
				yield* Effect.promise(() => waitFor(() => expect(interrupted).toEqual(["edit", "add"])));
				yield* Effect.promise(() => delay(20));
				expect(received).toEqual([
					at(),
					{ page, type: "document", navigation: at(), documentKey: "page-2" },
					{ reason: "disposed", type: "lifecycle-close" },
				]);
			}),
		testTimeout,
	);

	it.live(
		"registers only allowlisted page shortcuts and sends presses back down",
		() =>
			Effect.gen(function* () {
				const { init, session, received, pluginPort, pageShortcuts } = yield* connect();
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toEqual([at()])));

				pluginPort.postMessage({
					type: "page-shortcuts",
					shortcuts: ["A", "/", "A", "Mod+K", "a", "Escape"],
				});
				yield* Effect.promise(() => waitFor(() => expect(pageShortcuts).toHaveLength(1)));
				expect(pageShortcuts[0]).toEqual(["/", "A"]);

				session.sendShortcut("A");
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toContainEqual({ shortcut: "A", type: "page-shortcut-press" }),
					),
				);
			}),
		testTimeout,
	);
});

describe("bridge entity interest", () => {
	it.live.each(["close", "crash", "invalid"])(
		"keeps one mutable owner and releases it on %s",
		(exit) =>
			Effect.gen(function* () {
				const declarations: unknown[] = [];
				let disposed = 0;
				let notify:
					undefined | Parameters<Parameters<typeof openPluginBridge>[0]["watchEntities"]>[1];
				const client = createRyotClient(
					createTestRyotAdapter({
						query: () => Effect.succeed({}),
						watchEntities: (interest, onUpdate) => {
							declarations.push(interest);
							notify = onUpdate;
							return {
								update: (next) => declarations.push(next),
								dispose: () => {
									disposed++;
								},
							};
						},
					}),
				);
				const bridge = yield* connect({ watchEntities: client.entities.watch });
				bridge.pluginPort.postMessage(readyFor(bridge.init));
				yield* Effect.promise(() => waitFor(() => expect(bridge.readies).toHaveLength(1)));
				bridge.pluginPort.postMessage({ visible: [], foreground: ["a"], type: "entity-watches" });
				yield* Effect.promise(() =>
					waitFor(() => expect(declarations).toEqual([{ visible: [], foreground: ["a"] }])),
				);
				notify?.({ entityId: "a", reason: "populated" });
				notify?.({ entityId: "other", reason: "translated" });
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(bridge.received).toContainEqual({
							entityId: "a",
							reason: "populated",
							type: "entity-updated",
						}),
					),
				);
				bridge.pluginPort.postMessage({ foreground: [], visible: ["b"], type: "entity-watches" });
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(declarations).toEqual([
							{ visible: [], foreground: ["a"] },
							{ foreground: [], visible: ["b"] },
						]),
					),
				);
				notify?.({ entityId: "a", reason: "translated" });
				notify?.({ entityId: "b", reason: "translated" });
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(bridge.received).toContainEqual({
							entityId: "b",
							reason: "translated",
							type: "entity-updated",
						}),
					),
				);
				if (exit === "close") {
					bridge.session.close();
				} else {
					bridge.pluginPort.postMessage(
						exit === "crash" ? { reason: "failed", type: "lifecycle-close" } : { type: "invalid" },
					);
				}
				yield* Effect.promise(() => waitFor(() => expect(disposed).toBe(1)));
				notify?.({ entityId: "b", reason: "populated" });
				bridge.session.close();
				yield* Effect.promise(() => delay(10));
				expect(disposed).toBe(1);
				expect(
					bridge.received.filter(
						(message) =>
							typeof message === "object" &&
							message !== null &&
							"type" in message &&
							message.type === "entity-updated",
					),
				).toEqual([
					{ entityId: "a", reason: "populated", type: "entity-updated" },
					{ entityId: "b", reason: "translated", type: "entity-updated" },
				]);
			}),
		testTimeout,
	);

	it.live(
		"does not spend request slots or fail the iframe when interest transport fails",
		() =>
			Effect.gen(function* () {
				let declarations = 0;
				const bridge = yield* connect({
					watchEntities: () => {
						declarations++;
						throw new Error("offline");
					},
				});
				bridge.pluginPort.postMessage(readyFor(bridge.init));
				yield* Effect.promise(() => waitFor(() => expect(bridge.readies).toHaveLength(1)));
				for (let i = 0; i < CLIENT_BRIDGE_MAX_PENDING_REQUESTS; i++) {
					bridge.pluginPort.postMessage({
						input: {},
						type: "operation-request",
						requestId: `request-${i}`,
						operationSlug: "operation",
					});
				}
				bridge.pluginPort.postMessage({ visible: [], foreground: ["a"], type: "entity-watches" });
				yield* Effect.promise(() => waitFor(() => expect(declarations).toBe(1)));
				expect(bridge.failures).toEqual([]);
			}),
		testTimeout,
	);
});

const pluginContributor = (pluginId: string) => ({
	revisionId: "revision",
	contentHash: "content",
	kind: "plugin" as const,
	installationId: "installation",
	pluginId: PluginId.make(pluginId),
	packageId: PluginPackageId.make("test/fixture"),
});

describe("plugin bridge", () => {
	it.live(
		"allows one acknowledged overlay dismissal at a time and preserves aggregate order",
		() =>
			Effect.gen(function* () {
				const { init, session, received, pluginPort, overlayStates } = yield* connect();
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));
				pluginPort.postMessage({ count: 2, type: "overlay-state" });
				yield* Effect.promise(() => waitFor(() => expect(overlayStates).toContain(2)));

				expect(session.requestOverlayDismiss()).toBe(true);
				expect(session.requestOverlayDismiss()).toBe(true);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(
							received.filter(
								(message) => Reflect.get(Object(message), "type") === "dismiss-overlay",
							),
						).toHaveLength(1),
					),
				);
				pluginPort.postMessage({ requestId: "overlay-1", type: "dismiss-overlay-result" });
				pluginPort.postMessage({ count: 1, type: "overlay-state" });
				yield* Effect.promise(() => waitFor(() => expect(overlayStates.at(-1)).toBe(1)));

				expect(session.requestOverlayDismiss()).toBe(true);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toContainEqual({ requestId: "overlay-2", type: "dismiss-overlay" }),
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"fails a document whose overlay dismissal is not acknowledged within the bound",
		() =>
			Effect.gen(function* () {
				let expire: undefined | (() => void);
				const { init, session, failures, pluginPort } = yield* connect({
					scheduleOverlayDismissTimeout: (onTimeout) => {
						expire = onTimeout;
						return () => {
							expire = undefined;
						};
					},
				});
				pluginPort.postMessage(readyFor(init));
				pluginPort.postMessage({ count: 1, type: "overlay-state" });
				yield* Effect.promise(() =>
					waitFor(() => expect(session.requestOverlayDismiss()).toBe(true)),
				);

				expire?.();

				expect(failures).toHaveLength(1);
				expect(session.requestOverlayDismiss()).toBe(false);
			}),
		testTimeout,
	);

	it.live(
		"routes explicit plugin Back through an owned overlay before navigation",
		() =>
			Effect.gen(function* () {
				const { init, backs, received, pluginPort } = yield* connect();
				pluginPort.postMessage(readyFor(init));
				pluginPort.postMessage({ count: 1, type: "overlay-state" });
				pluginPort.postMessage({ type: "navigate-back" });

				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toContainEqual({ requestId: "overlay-1", type: "dismiss-overlay" }),
					),
				);
				expect(backs).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"ignores screen readiness that no longer matches the latest navigation",
		() =>
			Effect.gen(function* () {
				const { init, readies, session, pluginPort, screenStates } = yield* connect();

				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(readies).toHaveLength(1)));
				session.sendLocation(nav(detail, 1));
				pluginPort.postMessage({
					index: 0,
					key: "k0",
					type: "screen-state",
					hasPreviousScreen: true,
				});
				pluginPort.postMessage({
					index: 1,
					key: "k1",
					type: "screen-state",
					hasPreviousScreen: false,
				});

				yield* Effect.promise(() =>
					waitFor(() =>
						expect(screenStates).toEqual([{ index: 1, key: "k1", hasPreviousScreen: false }]),
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"fails a ready from another session or another artifact",
		() =>
			Effect.gen(function* () {
				const other = yield* connect();
				other.pluginPort.postMessage({ ...readyFor(other.init), sessionId: "other-session" });
				yield* Effect.promise(() => waitFor(() => expect(other.failures).toHaveLength(1)));

				const mismatched = yield* connect();
				mismatched.pluginPort.postMessage({
					...readyFor(mismatched.init),
					compositionHash: "other-composition",
				});
				yield* Effect.promise(() => waitFor(() => expect(mismatched.failures).toHaveLength(1)));

				expect(other.readies).toEqual([]);
				expect(mismatched.readies).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"fails a malformed, wrong-version, or out-of-order first message",
		() =>
			Effect.gen(function* () {
				const malformed = yield* connect();
				malformed.pluginPort.postMessage({ sessionId: malformed.init.sessionId });
				yield* Effect.promise(() => waitFor(() => expect(malformed.failures).toHaveLength(1)));

				const outdated = yield* connect();
				outdated.pluginPort.postMessage({ ...readyFor(outdated.init), bridgeVersion: 0 });
				yield* Effect.promise(() => waitFor(() => expect(outdated.failures).toHaveLength(1)));

				const premature = yield* connect();
				premature.pluginPort.postMessage({ mode: "push", target: home, type: "navigate" });
				yield* Effect.promise(() => waitFor(() => expect(premature.failures).toHaveLength(1)));

				expect(premature.navigations).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"honors lifecycle closure before activation without replying with a failure",
		() =>
			Effect.gen(function* () {
				const disposed = yield* connect();
				disposed.pluginPort.postMessage({ reason: "disposed", type: "lifecycle-close" });
				yield* Effect.promise(() => waitFor(() => expect(disposed.failures).toHaveLength(1)));

				const failed = yield* connect();
				failed.pluginPort.postMessage({ reason: "failed", type: "lifecycle-close" });
				yield* Effect.promise(() => waitFor(() => expect(failed.failures).toHaveLength(1)));

				expect(disposed.received).toEqual([]);
				expect(failed.received).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"stops the handshake timeout once the plugin is ready",
		() =>
			Effect.gen(function* () {
				const { init, readies, failures, pluginPort } = yield* connect({ timeoutMs: 10 });

				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(readies).toHaveLength(1)));
				yield* Effect.promise(() => delay(40));

				expect(failures).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"delivers only the latest pre-ready location, then every later location",
		() =>
			Effect.gen(function* () {
				const { init, session, readies, received, pluginPort } = yield* connect();
				const latest = { kind: "route", path: "/details/2", search: "tab=stats" } as const;

				session.sendLocation(nav(detail, 1));
				session.sendLocation(nav(latest, 2));
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toEqual([at(latest, 2)])));
				expect(readies).toHaveLength(1);

				session.sendLocation(nav(entity, 3));
				session.sendLocation(nav(home, 4));
				yield* Effect.promise(() =>
					waitFor(() => expect(received).toEqual([at(latest, 2), at(entity, 3), at(home, 4)])),
				);
			}),
		testTimeout,
	);

	it.live(
		"latches a pre-ready theme change and sends later themes on the active channel",
		() =>
			Effect.gen(function* () {
				const { init, readies, session, received, pluginPort } = yield* connect();

				session.sendTheme(darkTheme);
				pluginPort.postMessage(readyFor(init));

				yield* Effect.promise(() => waitFor(() => expect(readies).toHaveLength(1)));
				expect(received).toEqual([at(), { mode: "dark", type: "theme" }]);

				session.sendTheme(lightTheme);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toEqual([
							at(),
							{ mode: "dark", type: "theme" },
							{ mode: "light", type: "theme" },
						]),
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"latches a pre-ready locale change and sends later locales on the active channel",
		() =>
			Effect.gen(function* () {
				const { init, readies, session, received, pluginPort } = yield* connect();
				const pt = { ...englishLocale, locale: "pt" };
				const ar: PluginBridgeLocaleState = { ...englishLocale, dir: "rtl", locale: "ar" };

				session.sendLocale(pt);
				pluginPort.postMessage(readyFor(init));

				yield* Effect.promise(() => waitFor(() => expect(readies).toHaveLength(1)));
				expect(received).toEqual([at(), { ...pt, type: "locale" }]);

				session.sendLocale(ar);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toEqual([at(), { ...pt, type: "locale" }, { ...ar, type: "locale" }]),
					),
				);
			}),
		testTimeout,
	);

	it("sends every registered catalog in the locale's fallback chain", () => {
		const registry = registerCatalog(
			registerCatalog(
				registerCatalog(emptyCatalogRegistry, "plugin-1", "pt-BR", brazilian.catalog),
				"plugin-1",
				"pt",
				portuguese.catalog,
			),
			"plugin-1",
			"de",
			portuguese.catalog,
		);
		expect(bridgeLocaleState("pt-BR", registry, undefined, false)).toEqual({
			dir: "ltr",
			locale: "pt-BR",
			pendingNamespaces: [],
			catalogs: [
				{ locale: "pt-BR", namespace: "plugin-1", catalog: brazilian.catalog },
				{ locale: "pt", namespace: "plugin-1", catalog: portuguese.catalog },
			],
		});
	});

	it("sends a plugin draft preview the draft's catalogs in place of its installed ones", () => {
		const registry = registerCatalog(
			registerCatalog(emptyCatalogRegistry, "plugin-1", "pt", portuguese.catalog),
			"plugin-2",
			"pt",
			portuguese.catalog,
		);
		const draft = servedCatalogRegistry(registry, { "plugin-1": { "pt-BR": brazilian.catalog } });
		expect(bridgeLocaleState("pt-BR", draft, undefined, false).catalogs).toEqual([
			{ locale: "pt-BR", namespace: "plugin-1", catalog: brazilian.catalog },
			{ locale: "pt", namespace: "plugin-2", catalog: portuguese.catalog },
		]);
	});

	it("shows display text only from namespaces the document receives catalogs for", () => {
		const own = { key: "screen.title", namespace: "plugin-1" };
		const nested = { ...own, params: { name: { key: "item.name", namespace: "plugin-2" } } };
		const namespaces = new Set(["plugin-1", KERNEL_NAMESPACE]);
		expect(isDisplayTextAllowed("Example item", namespaces)).toBe(true);
		expect(isDisplayTextAllowed(own, namespaces)).toBe(true);
		expect(isDisplayTextAllowed(nested, namespaces)).toBe(false);
		expect(isDisplayTextAllowed(nested, undefined)).toBe(true);
	});

	it("marks the document's plugin namespaces pending while plugin catalogs load", () => {
		const registry = [KERNEL_NAMESPACE, "plugin-1", "plugin-2"].reduce(
			(current, namespace) => registerCatalog(current, namespace, "en", portuguese.catalog),
			emptyCatalogRegistry,
		);
		const pending = (namespaces: undefined | ReadonlySet<string>) =>
			bridgeLocaleState("en", registry, namespaces, true).pendingNamespaces;
		expect(pending(new Set(["plugin-3", KERNEL_NAMESPACE]))).toEqual(["plugin-3"]);
		expect(pending(undefined)).toEqual(["plugin-1", "plugin-2"]);
	});

	it("sends a plugin document only the kernel and its contributors' catalogs", () => {
		const registry = [KERNEL_NAMESPACE, "plugin-1", "plugin-2"].reduce(
			(current, namespace) => registerCatalog(current, namespace, "en", portuguese.catalog),
			emptyCatalogRegistry,
		);
		const namespaces = (contributors: Parameters<typeof bridgeCatalogNamespaces>[0]) =>
			bridgeLocaleState("en", registry, bridgeCatalogNamespaces(contributors), false).catalogs.map(
				({ namespace }) => namespace,
			);
		expect(namespaces([pluginContributor("plugin-1")])).toEqual([KERNEL_NAMESPACE, "plugin-1"]);
		expect(
			namespaces([
				pluginContributor("plugin-1"),
				{ sourceHash: "source", name: "entity-browser", kind: "kernel-renderer" },
			]),
		).toEqual([KERNEL_NAMESPACE, "plugin-1", "plugin-2"]);
	});

	it.live(
		"cancels only matching asset work, releases admission, and ignores late results",
		() =>
			Effect.gen(function* () {
				const signals: AbortSignal[] = [];
				const calls: Array<ReturnType<typeof deferred<PluginAssetOutcome>>> = [];
				const { init, received, failures, pluginPort } = yield* connect({
					onAssets: () =>
						Effect.promise((signal) => {
							signals.push(signal);
							const call = deferred<PluginAssetOutcome>();
							calls.push(call);
							return call.promise;
						}),
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));

				for (let index = 0; index < CLIENT_BRIDGE_MAX_PENDING_REQUESTS; index += 1) {
					pluginPort.postMessage({
						type: "asset-request",
						requestId: `asset-${index}`,
						assets: [{ type: "local", key: `permanent/asset-${index}.png` }],
					});
				}
				yield* Effect.promise(() =>
					waitFor(() => expect(signals).toHaveLength(CLIENT_BRIDGE_MAX_PENDING_REQUESTS)),
				);

				pluginPort.postMessage({ requestId: "unknown", type: "asset-cancel" });
				pluginPort.postMessage({ requestId: "asset-0", type: "asset-cancel" });
				pluginPort.postMessage({ requestId: "asset-0", type: "asset-cancel" });
				yield* Effect.promise(() => waitFor(() => expect(signals[0]?.aborted).toBe(true)));

				pluginPort.postMessage({
					type: "asset-request",
					requestId: "replacement",
					assets: [{ type: "s3", key: "permanent/replacement.png" }],
				});
				yield* Effect.promise(() =>
					waitFor(() => expect(signals).toHaveLength(CLIENT_BRIDGE_MAX_PENDING_REQUESTS + 1)),
				);

				calls[0]?.resolve({ resolutions: [], outcome: "success" });
				calls.at(-1)?.resolve({ resolutions: [], outcome: "success" });
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toContainEqual({
							resolutions: [],
							outcome: "success",
							type: "asset-result",
							requestId: "replacement",
						}),
					),
				);

				expect(received).not.toContainEqual(objectContaining({ requestId: "asset-0" }));
				expect(failures).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"sends only lifecycle close after teardown or a failed handshake",
		() =>
			Effect.gen(function* () {
				const torndown = yield* connect();
				torndown.session.close();
				torndown.session.sendLocation(nav(detail, 1));
				torndown.pluginPort.postMessage(readyFor(torndown.init));

				const failed = yield* connect({ timeoutMs: 10 });
				yield* Effect.promise(() => waitFor(() => expect(failed.failures).toHaveLength(1)));
				failed.session.sendLocation(nav(detail, 1));

				yield* Effect.promise(() => delay(10));

				expect(torndown.received).toEqual([{ reason: "disposed", type: "lifecycle-close" }]);
				expect(torndown.readies).toEqual([]);
				expect(torndown.failures).toEqual([]);
				expect(failed.received).toEqual([{ reason: "failed", type: "lifecycle-close" }]);
				expect(failed.readies).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"honors peer disposal, aborts work, and ignores late admissions",
		() =>
			Effect.gen(function* () {
				let signal: undefined | AbortSignal;
				const call = deferred<PluginOperationOutcome>();
				const { init, received, pluginPort, navigations } = yield* connect({
					onOperation: () =>
						Effect.promise((requestSignal) => {
							signal = requestSignal;
							return call.promise;
						}),
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));
				pluginPort.postMessage({
					input: null,
					requestId: "request-1",
					operationSlug: "greet",
					type: "operation-request",
				});
				yield* Effect.promise(() => waitFor(() => expect(signal).toBeDefined()));

				pluginPort.postMessage({ reason: "disposed", type: "lifecycle-close" });
				yield* Effect.promise(() => waitFor(() => expect(signal?.aborted).toBe(true)));
				pluginPort.postMessage({ mode: "push", target: home, type: "navigate" });
				call.resolve({ value: "late", outcome: "success", committed: { events: [] } });
				yield* Effect.promise(() => delay(10));

				expect(navigations).toEqual([]);
				expect(received).toEqual([at()]);
			}),
		testTimeout,
	);

	it.live(
		"forwards collection reorder requests and preserves stale outcomes",
		() =>
			Effect.gen(function* () {
				const calls: PluginCollectionRequest[] = [];
				const { init, received, pluginPort } = yield* connect({
					onCollection: (request) => {
						calls.push(request);
						return Effect.succeed({ outcome: "failure", reason: "collection-stale" });
					},
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toContainEqual(at(home, 0))));

				const input = {
					expectedRevision: 4,
					entityId: "entity-1",
					collectionId: "collection-1",
					destination: { entityId: "entity-2", kind: "before" as const },
				};
				pluginPort.postMessage({
					input,
					requestId: "reorder-1",
					type: "collection-request",
					action: "reorder-membership",
				});
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toContainEqual({
							outcome: "failure",
							requestId: "reorder-1",
							type: "collection-result",
							reason: "collection-stale",
						}),
					),
				);
				expect(calls).toEqual<unknown>([{ input, action: "reorder-membership" }]);
			}),
		testTimeout,
	);

	it.live(
		"round-trips an entity editor save without the transport fields",
		() =>
			Effect.gen(function* () {
				const calls: EntityEditorSaveRequest[] = [];
				const { init, received, failures, pluginPort } = yield* connect({
					onEntitySave: (request) => {
						calls.push(request);
						return Effect.succeed({
							outcome: "success",
							output: { kind: "saved", entityId: EntityId.make("entity-1") },
						});
					},
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));

				const save = {
					idempotencyKey: "form-1",
					submittedAt: "2026-10-19T00:00:00.000Z",
					submission: {
						name: "Item",
						properties: {},
						relationships: [],
						action: "save" as const,
						target: { kind: "create" as const },
						entitySchema: { slug: "item", owner: { pluginId: "fixture", kind: "plugin" as const } },
					},
				};
				pluginPort.postMessage({
					...save,
					requestId: "save-1",
					type: "entity-editor-save-request",
				});
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(2)));
				expect(received[1]).toEqual({
					outcome: "success",
					requestId: "save-1",
					type: "entity-editor-save-result",
					output: { kind: "saved", entityId: "entity-1" },
				});
				expect(calls).toEqual<unknown>([save]);
				expect(failures).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"round-trips storage requests and sanitizes invalid outcomes",
		() =>
			Effect.gen(function* () {
				const calls: DeviceStorageRequest[] = [];
				const outcomes: DeviceStorageOutcome[] = [
					{ outcome: "success", value: { order: "aired" } },
					{ reason: "quota", outcome: "failure" },
					// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- verifies runtime detail redaction
					{ reason: "private", outcome: "failure" } as unknown as DeviceStorageOutcome,
				];
				const { init, received, failures, pluginPort } = yield* connect({
					onDeviceStorage: (request) => {
						calls.push(request);
						const outcome = outcomes.shift();
						return outcome === undefined ? Effect.die("unexpected") : Effect.succeed(outcome);
					},
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));

				const request = {
					key: "order",
					pluginId: "fixture",
					type: "device-storage-request" as const,
				};
				pluginPort.postMessage({ ...request, action: "get", requestId: "storage-1" });
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(2)));
				expect(received[1]).toEqual({
					outcome: "success",
					requestId: "storage-1",
					value: { order: "aired" },
					type: "device-storage-result",
				});

				pluginPort.postMessage({ ...request, value: 1, action: "set", requestId: "storage-2" });
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(3)));
				expect(received[2]).toEqual({
					reason: "quota",
					outcome: "failure",
					requestId: "storage-2",
					type: "device-storage-result",
				});

				pluginPort.postMessage({ ...request, action: "remove", requestId: "storage-3" });
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(4)));
				expect(received[3]).toEqual({
					outcome: "failure",
					reason: "transport",
					requestId: "storage-3",
					type: "device-storage-result",
				});
				expect(calls).toEqual<unknown>([
					{ key: "order", action: "get", pluginId: "fixture" },
					{ value: 1, key: "order", action: "set", pluginId: "fixture" },
					{ key: "order", action: "remove", pluginId: "fixture" },
				]);
				expect(failures).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"round-trips an upload and hands the source to the host untouched",
		() =>
			Effect.gen(function* () {
				const calls: PluginUploadRequest[] = [];
				const token = { token: "upload-token", expiresAt: "2026-01-01T00:15:00.000Z" };
				const { init, received, pluginPort } = yield* connect({
					onUpload: (request) => {
						calls.push(request);
						return Effect.succeed({ token, outcome: "success", action: "temporary" });
					},
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));

				pluginPort.postMessage({
					action: "temporary",
					fileName: "items.csv",
					requestId: "upload-1",
					type: "upload-request",
					contentType: "text/csv",
					source: new Blob(["id,title"], { type: "text/csv" }),
				});

				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toContainEqual({
							token,
							outcome: "success",
							action: "temporary",
							requestId: "upload-1",
							type: "upload-result",
						}),
					),
				);
				expect(calls).toHaveLength(1);
				const uploaded = calls[0];
				if (uploaded.action !== "temporary") {
					throw new Error("Expected a temporary upload");
				}
				expect(uploaded).toMatchObject({ fileName: "items.csv", contentType: "text/csv" });
				expect(uploaded.source).toBeInstanceOf(Blob);
				expect(yield* Effect.promise(() => uploaded.source.text())).toBe("id,title");
			}),
		testTimeout,
	);

	it.live(
		"rejects a malformed device-storage success without sending private fields",
		() =>
			Effect.gen(function* () {
				const diagnostics: unknown[] = [];
				const storage: DeviceStorageOutcome = { value: null, outcome: "success" };
				Reflect.set(storage, "value", { credential: "private", invalid: () => undefined });
				const { init, received, failures, pluginPort } = yield* connect({
					onDeviceStorage: () => Effect.succeed(storage),
					onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));
				pluginPort.postMessage({ ...capabilityRequests["device-storage"], requestId: "bad" });
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(2)));
				expect(received[1]).toEqual({
					requestId: "bad",
					outcome: "failure",
					reason: "transport",
					type: "device-storage-result",
				});
				expect(failures).toEqual([]);
				expect(diagnostics).toHaveLength(1);
			}),
		testTimeout,
	);

	it.live(
		"preserves a classified operation failure and diagnoses an unexpected defect",
		() =>
			Effect.gen(function* () {
				const diagnostics: unknown[] = [];
				let defects = false;
				const { init, received, failures, pluginPort } = yield* connect({
					onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
					onOperation: () =>
						defects
							? Effect.die(new Error("private defect"))
							: Effect.succeed({ outcome: "failure", reason: "operation-failed" }),
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));
				pluginPort.postMessage({ ...capabilityRequests.operation, requestId: "classified" });
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(2)));
				expect(received[1]).toEqual({
					outcome: "failure",
					requestId: "classified",
					type: "operation-result",
					reason: "operation-failed",
				});
				expect(diagnostics).toEqual([]);
				defects = true;
				pluginPort.postMessage({ ...capabilityRequests.operation, requestId: "defect" });
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(3)));
				expect(received[2]).toEqual({
					outcome: "failure",
					requestId: "defect",
					reason: "transport",
					type: "operation-result",
				});
				expect(diagnostics).toHaveLength(1);
				expect(failures).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"interrupts every pending capability when the bridge closes",
		() =>
			Effect.gen(function* () {
				const diagnostics: unknown[] = [];
				const started: string[] = [];
				const interrupted: string[] = [];
				const pendingWork = (capability: (typeof capabilities)[number]) => () =>
					Effect.sync(() => {
						started.push(capability);
					}).pipe(
						Effect.andThen(Effect.never),
						Effect.ensuring(
							Effect.sync(() => {
								interrupted.push(capability);
							}),
						),
					);
				const { init, session, received, pluginPort } = yield* connect({
					onAssets: pendingWork("asset"),
					onRyotQL: pendingWork("ryotql"),
					onUpload: pendingWork("upload"),
					onOperation: pendingWork("operation"),
					onCollection: pendingWork("collection"),
					onDeviceStorage: pendingWork("device-storage"),
					onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toEqual([at()])));
				for (const capability of capabilities) {
					pluginPort.postMessage({ ...capabilityRequests[capability], requestId: capability });
				}
				const expected = [...capabilities].sort();
				yield* Effect.promise(() => waitFor(() => expect([...started].sort()).toEqual(expected)));
				session.close();
				yield* Effect.promise(() =>
					waitFor(() => {
						expect([...interrupted].sort()).toEqual(expected);
						expect(received).toEqual([at(), { reason: "disposed", type: "lifecycle-close" }]);
					}),
				);
				expect(diagnostics).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"maps synchronous operation and query failures to transport results",
		() =>
			Effect.gen(function* () {
				const { init, received, pluginPort } = yield* connect({
					onRyotQL: () => {
						throw new Error("query failed synchronously");
					},
					onOperation: () => {
						throw new Error("operation failed synchronously");
					},
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));

				pluginPort.postMessage({
					input: null,
					operationSlug: "greet",
					requestId: "operation-1",
					type: "operation-request",
				});
				pluginPort.postMessage({
					action: "execute",
					requestId: "query-1",
					type: "ryotql-request",
					request: { source: { document, kind: "inline" } },
				});

				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(3)));
				expect(received).toContainEqual({
					outcome: "failure",
					reason: "transport",
					requestId: "operation-1",
					type: "operation-result",
				});
				expect(received).toContainEqual({
					outcome: "failure",
					reason: "transport",
					requestId: "query-1",
					type: "ryotql-result",
				});
			}),
		testTimeout,
	);

	it.live(
		"maps an invalid operation success to malformed-result and keeps the session alive",
		() =>
			Effect.gen(function* () {
				let calls = 0;
				const malformedOutcome: PluginOperationOutcome = {
					value: null,
					outcome: "success",
					committed: { events: [] },
				};
				// Model an untyped callback violating its declared return type at runtime.
				Reflect.set(malformedOutcome, "value", () => undefined);
				const { init, received, failures, pluginPort } = yield* connect({
					onOperation: () => {
						calls += 1;
						return Effect.succeed(
							calls === 1
								? malformedOutcome
								: { value: "ok", outcome: "success", committed: { events: [] } },
						);
					},
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));

				pluginPort.postMessage({
					input: null,
					requestId: "request-1",
					operationSlug: "greet",
					type: "operation-request",
				});

				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toContainEqual({
							outcome: "failure",
							requestId: "request-1",
							type: "operation-result",
							reason: "malformed-result",
						}),
					),
				);
				pluginPort.postMessage({
					input: null,
					requestId: "request-2",
					operationSlug: "greet",
					type: "operation-request",
				});
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toContainEqual({
							value: "ok",
							outcome: "success",
							requestId: "request-2",
							type: "operation-result",
							committed: { events: [] },
						}),
					),
				);
				expect(failures).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"maps an invalid callback failure reason to transport",
		() =>
			Effect.gen(function* () {
				const { init, received, pluginPort } = yield* connect({
					onOperation: () =>
						Effect.succeed(
							// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- injects an invalid runtime boundary value
							{
								outcome: "failure",
								reason: "private-failure",
							} as unknown as PluginOperationOutcome,
						),
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));

				pluginPort.postMessage({
					input: null,
					requestId: "request-1",
					operationSlug: "greet",
					type: "operation-request",
				});

				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(2)));
				expect(received[1]).toEqual({
					outcome: "failure",
					reason: "transport",
					requestId: "request-1",
					type: "operation-result",
				});
			}),
		testTimeout,
	);

	it.live(
		"settles two concurrent calls out of order, each exactly once",
		() =>
			Effect.gen(function* () {
				const calls: Array<ReturnType<typeof deferred<PluginOperationOutcome>>> = [];
				const { init, received, pluginPort } = yield* connect({
					onOperation: () => {
						const call = deferred<PluginOperationOutcome>();
						calls.push(call);
						return Effect.promise(() => call.promise);
					},
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));

				pluginPort.postMessage({
					input: "a",
					requestId: "request-a",
					operationSlug: "greet",
					type: "operation-request",
				});
				pluginPort.postMessage({
					input: "b",
					requestId: "request-b",
					operationSlug: "greet",
					type: "operation-request",
				});
				yield* Effect.promise(() => waitFor(() => expect(calls).toHaveLength(2)));

				calls[1]?.resolve({ value: "b-value", outcome: "success", committed: { events: [] } });
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toContainEqual({
							value: "b-value",
							outcome: "success",
							requestId: "request-b",
							type: "operation-result",
							committed: { events: [] },
						}),
					),
				);

				calls[0]?.resolve({ value: "a-value", outcome: "success", committed: { events: [] } });
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toContainEqual({
							value: "a-value",
							outcome: "success",
							requestId: "request-a",
							type: "operation-result",
							committed: { events: [] },
						}),
					),
				);

				expect(received).toHaveLength(3);
			}),
		testTimeout,
	);

	it.live(
		"fails the session when aggregate pending requests exceed the admission limit",
		() =>
			Effect.gen(function* () {
				const signals: AbortSignal[] = [];
				const { init, received, failures, pluginPort } = yield* connect({
					onRyotQL: () =>
						Effect.promise((signal) => {
							signals.push(signal);
							// @effect-diagnostics-next-line newPromise:off -- This test keeps the injected host request pending to verify cancellation or admission.
							return new Promise<never>(() => {});
						}),
					onOperation: () =>
						Effect.promise((signal) => {
							signals.push(signal);
							// @effect-diagnostics-next-line newPromise:off -- This test keeps the injected host request pending to verify cancellation or admission.
							return new Promise<never>(() => {});
						}),
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));

				for (let index = 0; index < CLIENT_BRIDGE_MAX_PENDING_REQUESTS; index += 1) {
					if (index % 2 === 0) {
						pluginPort.postMessage({
							input: null,
							operationSlug: "greet",
							type: "operation-request",
							requestId: `request-${index}`,
						});
					} else {
						pluginPort.postMessage({
							action: "execute",
							type: "ryotql-request",
							requestId: `request-${index}`,
							request: { source: { document, kind: "inline" } },
						});
					}
				}
				yield* Effect.promise(() =>
					waitFor(() => expect(signals).toHaveLength(CLIENT_BRIDGE_MAX_PENDING_REQUESTS)),
				);

				pluginPort.postMessage({
					action: "execute",
					requestId: "overflow",
					type: "ryotql-request",
					request: { source: { document, kind: "inline" } },
				});
				yield* Effect.promise(() => waitFor(() => expect(failures).toHaveLength(1)));

				expect(signals).toHaveLength(CLIENT_BRIDGE_MAX_PENDING_REQUESTS);
				expect(signals.every((signal) => signal.aborted)).toBe(true);
				expect(received).toEqual([at(), { reason: "failed", type: "lifecycle-close" }]);
			}),
		testTimeout,
	);

	it.live(
		"aborts pending operation and RyotQL work on failure and suppresses both late results",
		() =>
			Effect.gen(function* () {
				let operationSignal: undefined | AbortSignal;
				let querySignal: undefined | AbortSignal;
				const operationCall = deferred<PluginOperationOutcome>();
				const queryCall = deferred<PluginRyotQLOutcome>();
				const { init, received, failures, pluginPort } = yield* connect({
					onRyotQL: () =>
						Effect.promise((signal) => {
							querySignal = signal;
							return queryCall.promise;
						}),
					onOperation: () =>
						Effect.promise((signal) => {
							operationSignal = signal;
							return operationCall.promise;
						}),
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));

				pluginPort.postMessage({
					input: null,
					operationSlug: "greet",
					requestId: "operation-1",
					type: "operation-request",
				});
				pluginPort.postMessage({
					action: "execute",
					requestId: "query-1",
					type: "ryotql-request",
					request: { source: { document, kind: "inline" } },
				});
				yield* Effect.promise(() =>
					waitFor(() => {
						expect(querySignal).toBeDefined();
						expect(operationSignal).toBeDefined();
					}),
				);

				pluginPort.postMessage({ type: "unknown-message" });
				yield* Effect.promise(() => waitFor(() => expect(failures).toHaveLength(1)));
				expect(operationSignal?.aborted).toBe(true);
				expect(querySignal?.aborted).toBe(true);

				operationCall.resolve({
					outcome: "success",
					value: "late-operation",
					committed: { events: [] },
				});
				queryCall.resolve({ outcome: "success", response: { data: {} } });
				yield* Effect.promise(() => delay(10));

				expect(received).toEqual([at(), { reason: "failed", type: "lifecycle-close" }]);
			}),
		testTimeout,
	);

	it.live(
		"fails the session before invoking an operation with extra identity fields",
		() =>
			Effect.gen(function* () {
				const { init, received, failures, pluginPort, operationCalls } = yield* connect();
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));

				pluginPort.postMessage({
					input: null,
					requestId: "request-1",
					operationSlug: "greet",
					type: "operation-request",
					installationId: "installation-2",
				});
				yield* Effect.promise(() => waitFor(() => expect(failures).toHaveLength(1)));

				expect(operationCalls).toEqual([]);
				expect(received).toEqual([at(), { reason: "failed", type: "lifecycle-close" }]);
			}),
		testTimeout,
	);

	it.live(
		"aborts pending signals on close and posts nothing after a late resolution",
		() =>
			Effect.gen(function* () {
				let signal: undefined | AbortSignal;
				const call = deferred<PluginOperationOutcome>();
				const { init, session, received, pluginPort } = yield* connect({
					onOperation: () =>
						Effect.promise((requestSignal) => {
							signal = requestSignal;
							return call.promise;
						}),
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));

				pluginPort.postMessage({
					input: null,
					requestId: "request-1",
					operationSlug: "greet",
					type: "operation-request",
				});
				yield* Effect.promise(() => waitFor(() => expect(signal).toBeDefined()));

				session.close();
				expect(signal?.aborted).toBe(true);

				call.resolve({ value: "too-late", outcome: "success", committed: { events: [] } });
				yield* Effect.promise(() => delay(10));

				expect(received).toEqual([at(), { reason: "disposed", type: "lifecycle-close" }]);
			}),
		testTimeout,
	);

	it.live(
		"rejects duplicate in-flight IDs across query and operation requests",
		() =>
			Effect.gen(function* () {
				const query = deferred<PluginRyotQLOutcome>();
				const operationCalls: PluginOperationRequest[] = [];
				const { init, received, pluginPort } = yield* connect({
					onRyotQL: () => Effect.promise(() => query.promise),
					onOperation: (request) => {
						operationCalls.push(request);
						return Effect.succeed({ value: null, outcome: "success", committed: { events: [] } });
					},
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));

				pluginPort.postMessage({
					action: "execute",
					requestId: "shared-id",
					type: "ryotql-request",
					request: { source: { document, kind: "inline" } },
				});
				pluginPort.postMessage({
					input: null,
					requestId: "shared-id",
					operationSlug: "greet",
					type: "operation-request",
				});
				yield* Effect.promise(() => delay(10));

				expect(operationCalls).toEqual([]);
				query.resolve({ outcome: "success", response: { data: {} } });
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(2)));
			}),
		testTimeout,
	);

	it.live(
		"cancels matching RyotQL work, releases admission, and ignores cancellation races",
		() =>
			Effect.gen(function* () {
				const signals: AbortSignal[] = [];
				const calls: Array<ReturnType<typeof deferred<PluginRyotQLOutcome>>> = [];
				const { init, received, failures, pluginPort } = yield* connect({
					onRyotQL: () =>
						Effect.promise((signal) => {
							signals.push(signal);
							const call = deferred<PluginRyotQLOutcome>();
							calls.push(call);
							return call.promise;
						}),
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));

				for (let index = 0; index < CLIENT_BRIDGE_MAX_PENDING_REQUESTS; index += 1) {
					pluginPort.postMessage({
						action: "execute",
						type: "ryotql-request",
						requestId: `query-${index}`,
						request: { source: { document, kind: "inline" } },
					});
				}
				yield* Effect.promise(() =>
					waitFor(() => expect(signals).toHaveLength(CLIENT_BRIDGE_MAX_PENDING_REQUESTS)),
				);

				pluginPort.postMessage({ requestId: "unknown", type: "ryotql-cancel" });
				pluginPort.postMessage({ requestId: "query-0", type: "ryotql-cancel" });
				pluginPort.postMessage({ requestId: "query-0", type: "ryotql-cancel" });
				yield* Effect.promise(() => waitFor(() => expect(signals[0]?.aborted).toBe(true)));
				pluginPort.postMessage({
					action: "execute",
					type: "ryotql-request",
					requestId: "replacement",
					request: { source: { document, kind: "inline" } },
				});
				yield* Effect.promise(() =>
					waitFor(() => expect(signals).toHaveLength(CLIENT_BRIDGE_MAX_PENDING_REQUESTS + 1)),
				);

				calls[0]?.resolve({ outcome: "success", response: { data: {} } });
				calls.at(-1)?.resolve({ outcome: "success", response: { data: {} } });
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(received).toContainEqual({
							outcome: "success",
							type: "ryotql-result",
							response: { data: {} },
							requestId: "replacement",
						}),
					),
				);

				expect(received).not.toContainEqual(objectContaining({ requestId: "query-0" }));
				expect(failures).toEqual([]);
			}),
		testTimeout,
	);
});

describe("bridge background submissions", () => {
	const backgroundRequest = {
		input: { n: 1 },
		operationSlug: "log",
		idempotencyKey: "key-1",
		requestId: "background-1",
		packageId: "test/fixture",
		label: { key: "entry.logged" },
		type: "background-operation-request",
		submittedAt: "2026-10-19T00:00:00.000Z",
	};
	const backgroundPage = {
		view: null,
		settings: {},
		contributors: [],
		dataSources: null,
		route: { params: {} },
		renderer: { name: "fixture", kind: "kernel" as const },
		target: {
			search: "",
			path: "/other",
			kind: "plugin-route" as const,
			packageId: PluginPackageId.make("test/fixture"),
		},
	};
	type BackgroundHandler = Parameters<typeof openPluginBridge>[0]["onBackgroundOperation"];
	const recordingReservation = (events: string[]) => {
		const bindings: Array<Parameters<BackgroundHandler>[1]> = [];
		const handler: BackgroundHandler = (request, binding) => {
			events.push(`request:${request.idempotencyKey}:${request.label.key}`);
			bindings.push(binding);
			const index = bindings.length;
			return Effect.succeed({
				outcome: "success" as const,
				reservation: {
					submissionId: `submission-${index}`,
					start: () => events.push(`start:${index}`),
					cancel: () => events.push(`cancel:${index}`),
				},
			});
		};
		return { handler, bindings };
	};

	it.live(
		"posts acceptance before starting and settles only the accepting document",
		() =>
			Effect.gen(function* () {
				const events: string[] = [];
				const recorder = recordingReservation(events);
				const { init, session, received, pluginPort } = yield* connect({
					onBackgroundOperation: recorder.handler,
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));

				pluginPort.postMessage(backgroundRequest);
				yield* Effect.promise(() => waitFor(() => expect(events).toContain("start:1")));
				expect(events).toEqual(["request:key-1:entry.logged", "start:1"]);
				expect(received[1]).toEqual({
					outcome: "success",
					requestId: "background-1",
					submissionId: "submission-1",
					type: "background-operation-accepted",
				});

				recorder.bindings[0]?.settle("submission-1", { status: "succeeded" });
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(3)));
				expect(received[2]).toEqual({
					submissionId: "submission-1",
					outcome: { status: "succeeded" },
					type: "background-operation-settled",
				});

				session.sendDocument("page-1", backgroundPage, nav());
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(4)));
				recorder.bindings[0]?.settle("submission-1", {
					status: "failed",
					message: rejection,
					reason: "operation-rejected",
				});
				pluginPort.postMessage({ ...backgroundRequest, requestId: "background-2" });
				yield* Effect.promise(() => waitFor(() => expect(events).toContain("start:2")));
				expect(recorder.bindings[1]?.session).toBe(recorder.bindings[0]?.session);
				recorder.bindings[1]?.settle("submission-2", {
					status: "failed",
					message: rejection,
					reason: "operation-rejected",
				});
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(6)));
				expect(received.slice(4)).toEqual([
					{
						outcome: "success",
						requestId: "background-2",
						submissionId: "submission-2",
						type: "background-operation-accepted",
					},
					{
						submissionId: "submission-2",
						type: "background-operation-settled",
						outcome: { status: "failed", message: rejection, reason: "operation-rejected" },
					},
				]);

				session.close();
				recorder.bindings[1]?.settle("submission-2", { status: "succeeded" });
				yield* Effect.promise(() => delay(20));
				expect(received).toHaveLength(7);
				expect(received.at(-1)).toEqual({ reason: "disposed", type: "lifecycle-close" });
			}),
		testTimeout,
	);

	it.live(
		"cancels a reservation whose acceptance reply was suppressed by a document swap",
		() =>
			Effect.gen(function* () {
				const events: string[] = [];
				const release = yield* Deferred.make<void>();
				const { init, session, received, pluginPort } = yield* connect({
					onBackgroundOperation: (request) =>
						Deferred.await(release).pipe(
							Effect.as({
								outcome: "success" as const,
								reservation: {
									submissionId: "submission-1",
									start: () => events.push(`start:${request.idempotencyKey}`),
									cancel: () => events.push(`cancel:${request.idempotencyKey}`),
								},
							}),
						),
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));

				pluginPort.postMessage(backgroundRequest);
				yield* Effect.promise(() => delay(10));
				session.sendDocument("page-2", backgroundPage, nav());
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(2)));
				yield* Deferred.succeed(release, undefined);
				yield* Effect.promise(() => delay(20));

				expect(events).toEqual([]);
				expect(received).toHaveLength(2);
			}),
		testTimeout,
	);

	it.live(
		"keeps the message of a foreground operation rejection",
		() =>
			Effect.gen(function* () {
				const { init, received, pluginPort } = yield* connect({
					onOperation: () =>
						Effect.succeed({
							message: rejection,
							outcome: "failure" as const,
							reason: "operation-rejected" as const,
						}),
				});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));
				pluginPort.postMessage({
					input: null,
					operationSlug: "greet",
					requestId: "operation-1",
					type: "operation-request",
				});
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(2)));
				expect(received[1]).toEqual({
					outcome: "failure",
					message: rejection,
					requestId: "operation-1",
					type: "operation-result",
					reason: "operation-rejected",
				});
			}),
		testTimeout,
	);
});

describe("plugin draft frames", () => {
	const draft = {
		draftRevision: 3,
		pluginId: PluginId.make("drafted"),
		revisionId: PluginRevisionId.make("draft-revision"),
	};
	const draftPage: ClientPageContext = {
		view: null,
		settings: {},
		dataSources: null,
		route: { params: {} },
		target: { ...draft, path: "/", kind: "plugin-draft" },
		renderer: { kind: "plugin", exportName: "home", pluginId: draft.pluginId },
		contributors: [
			{
				kind: "plugin",
				contentHash: "draft",
				installationId: null,
				pluginId: draft.pluginId,
				revisionId: draft.revisionId,
				packageId: PluginPackageId.make("test/drafted"),
			},
		],
	};

	it.live(
		"reads through the draft and opens no kernel screens",
		() =>
			Effect.gen(function* () {
				const calls: PluginRyotQLRequest[] = [];
				const { init, received, failures, pluginPort, entityPicks, collectionAdds } =
					yield* connect({
						page: draftPage,
						onRyotQL: (request) => {
							calls.push(request);
							return Effect.succeed({ outcome: "success", response: { data: {} } });
						},
					});
				pluginPort.postMessage(readyFor(init));
				yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));
				const inline = { document, kind: "inline" } as const;
				const plugin = {
					scope: "user",
					query: "items",
					kind: "plugin",
					packageId: PluginPackageId.make("test/drafted"),
				} as const;
				const refused = [
					{ query: "items", kind: "savedView", reference: { slug: "all", kind: "kernel" } },
				];
				const requests = [
					{ action: "execute", request: { source: inline } },
					{ action: "describe", request: { source: plugin } },
					...refused.map((source) => ({ action: "execute", request: { source } })),
					{ type: "pick-entity-screen", schema: { slug: "item", owner: { kind: "kernel" } } },
					{ entityId: "entity-1", type: "add-to-collection-screen" },
				];
				for (const [index, request] of requests.entries()) {
					pluginPort.postMessage({ type: "ryotql-request", ...request, requestId: `${index}` });
				}
				yield* Effect.promise(() =>
					waitFor(() => expect(received).toHaveLength(requests.length + 1)),
				);
				expect(failures).toEqual([]);
				expect(calls).toEqual<unknown>([
					{ action: "execute", request: { source: inline } },
					{ action: "describe", request: { source: plugin } },
				]);
				for (const index of refused.keys()) {
					expect(received).toContainEqual({
						outcome: "failure",
						type: "ryotql-result",
						reason: "query-failed",
						requestId: `${index + 2}`,
					});
				}
				expect(entityPicks).toEqual([]);
				expect(collectionAdds).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"fails a frame that sends a draft source itself",
		() =>
			Effect.gen(function* () {
				for (const frame of [{}, { page: draftPage }]) {
					const calls: PluginRyotQLRequest[] = [];
					const { init, received, failures, pluginPort } = yield* connect({
						...frame,
						onRyotQL: (request) => {
							calls.push(request);
							return Effect.succeed({ outcome: "success", response: { data: {} } });
						},
					});
					pluginPort.postMessage(readyFor(init));
					yield* Effect.promise(() => waitFor(() => expect(received).toHaveLength(1)));
					pluginPort.postMessage({
						action: "execute",
						requestId: "draft",
						type: "ryotql-request",
						request: {
							source: { ...draft, kind: "plugin-draft", source: { document, kind: "inline" } },
						},
					});
					yield* Effect.promise(() => waitFor(() => expect(failures).toHaveLength(1)));
					expect(calls).toEqual([]);
				}
			}),
		testTimeout,
	);
});
