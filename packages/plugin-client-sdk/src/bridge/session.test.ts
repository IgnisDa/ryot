import { afterEach, describe, expect } from "bun:test";

import { EntityId, EventId, PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	CLIENT_API_VERSION,
	CLIENT_ARTIFACT_FORMAT,
	CLIENT_BRIDGE_MAX_PENDING_REQUESTS,
	CLIENT_BRIDGE_PROTOCOL_VERSION,
	CLIENT_COMPILER_VERSION,
	type ClientCompositionMetadata,
	type ClientPageContext,
	PluginBridgeCaptureResult,
	type PluginBridgeInit,
} from "@ryot-io/plugin-client-contract";
import { defineOperationContract } from "@ryot-io/plugin-kit/operations";
import { CanvasImageError } from "@ryot-io/plugin-ui-sdk/canvas";
import { assert } from "@ryot-io/testing/assert";
import { objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Deferred, Effect, Fiber, Result, Schema } from "effect";
import { createElement, Fragment } from "react";

import { ChangesConflict, OperationRejected, RyotClientError } from "../client/errors";
import { createPluginNavigationStore } from "../navigation/store";
import { testBridgeLocale, waitForMessagePortMacrotask } from "../testing";
import type { RenderCapture } from "./capture";
import { createPluginRuntime } from "./session";

const rejection = { namespace: "fixture", key: "operation.rejected" };

const metadata: ClientCompositionMetadata = {
	hash: "composition-hash",
	format: CLIENT_ARTIFACT_FORMAT,
	apiVersion: CLIENT_API_VERSION,
	compilerVersion: CLIENT_COMPILER_VERSION,
	bridgeVersion: CLIENT_BRIDGE_PROTOCOL_VERSION,
};
const init: PluginBridgeInit = {
	...testBridgeLocale(),
	mode: "light",
	inline: false,
	safeAreaTop: 0,
	safeAreaBottom: 0,
	documentKey: "page-1",
	sessionId: "session-id",
	compositionHash: metadata.hash,
	...metadata,
};
const document = { queries: {} };
const asset = { type: "local", key: "permanent/image.png" } as const;
const resolution = {
	asset,
	expiresAt: "2026-01-01T00:15:00.000Z",
	url: "https://ryot.test/api/uploads/local/download?key=permanent%2Fimage.png",
};
const channels: MessageChannel[] = [];
const runtimePage: ClientPageContext = {
	view: null,
	settings: {},
	dataSources: null,
	route: { params: {} },
	renderer: { kind: "plugin", exportName: "main", pluginId: "fixture" },
	target: {
		path: "/",
		search: "",
		kind: "plugin-route",
		packageId: PluginPackageId.make("test/fixture"),
	},
	contributors: [
		{
			kind: "plugin",
			contentHash: "source",
			revisionId: "revision",
			installationId: "installation",
			pluginId: PluginId.make("fixture"),
			packageId: PluginPackageId.make("test/fixture"),
		},
	],
};
const openRuntime = (page: ClientPageContext = runtimePage, renderCapture?: RenderCapture) =>
	Effect.gen(function* () {
		const channel = new MessageChannel();
		channels.push(channel);
		const messages: unknown[] = [];
		channel.port1.addEventListener("message", ({ data }) => messages.push(data));
		channel.port1.start();
		const navigation = createPluginNavigationStore(() => ({
			params: {},
			element: createElement(Fragment),
		}));
		const runtime = createPluginRuntime(
			channel.port2,
			{ ...init, page },
			metadata,
			{ setAttribute: () => {} },
			navigation,
			undefined,
			undefined,
			() => navigation.replaceDocument(() => ({ params: {}, element: createElement(Fragment) })),
			renderCapture,
		);
		channel.port1.postMessage({
			index: 0,
			key: "k0",
			compact: false,
			edgeBack: false,
			type: "location",
			leading: "drawer",
			location: { path: "/", search: "", kind: "route" },
		});
		yield* waitForMessagePortMacrotask;
		return { channel, runtime, messages };
	});
const query = (runtime: ReturnType<typeof createPluginRuntime>) =>
	runtime.client.data.query(
		{
			document,
			queries: {},
			parameters: { fields: {} },
			decode: (response): Result.Result<unknown, RyotClientError> => Result.succeed(response),
		},
		{},
	);
const providerSearch = (runtime: ReturnType<typeof createPluginRuntime>) =>
	runtime.client.screens.pickEntity({
		schema: { slug: "entry", owner: { kind: "plugin", pluginId: "fixture" } },
		library: {
			entryEvent: null,
			librarySchemaSlug: "fixture-library",
			relationshipSlug: "in-fixture-library",
		},
	});
const entitySave = (pluginId: string) => ({
	idempotencyKey: "form-1",
	submittedAt: "2026-10-19T00:00:00.000Z",
	submission: {
		name: "Item",
		properties: {},
		relationships: [],
		action: "save" as const,
		target: { kind: "create" as const },
		entitySchema: { slug: "item", owner: { pluginId, kind: "plugin" as const } },
	},
});
const sent = (messages: unknown[], type: string) =>
	messages.filter(
		(message) =>
			typeof message === "object" && message !== null && "type" in message && message.type === type,
	);

afterEach(() => {
	for (const channel of channels.splice(0)) {
		channel.port1.close();
		channel.port2.close();
	}
});

describe("plugin Effect request engine", () => {
	it.live(
		"sends plugin declared queries and descriptions and cancels them",
		() =>
			Effect.gen(function* () {
				const { runtime, channel, messages } = yield* openRuntime({
					...runtimePage,
					renderer: { kind: "kernel", name: "entity-browser" },
				});
				const source = {
					kind: "plugin",
					query: "items",
					scope: "system",
					packageId: PluginPackageId.make("test/fixture"),
				} as const;
				const contract = { decode: Result.succeed, parameters: { fields: {} } };
				const pages = { items: { limit: 5 } };
				const call = yield* Effect.forkChild(
					runtime.client.data.queryDeclared(contract, source, {}, { pages }),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "ryotql-request")).toEqual([
					{
						action: "execute",
						requestId: "ryotql-1",
						type: "ryotql-request",
						request: { pages, source, arguments: {} },
					},
				]);
				channel.port1.postMessage({
					outcome: "success",
					requestId: "ryotql-1",
					type: "ryotql-result",
					response: { data: {} },
				});
				expect(yield* Fiber.join(call)).toEqual({ data: {} });
				const description = yield* Effect.forkChild(
					runtime.client.data.describe(source, { search: "selected" }),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "ryotql-request").at(-1)).toEqual({
					action: "describe",
					requestId: "ryotql-2",
					type: "ryotql-request",
					request: { source, arguments: { search: "selected" } },
				});
				channel.port1.postMessage({
					outcome: "success",
					requestId: "ryotql-2",
					type: "ryotql-result",
					response: { sort: [], filter: [], parameters: { fields: {} } },
				});
				expect(yield* Fiber.join(description)).toEqual({
					sort: [],
					filter: [],
					parameters: { fields: {} },
				});

				const pending = yield* Effect.forkChild(
					runtime.client.data.queryDeclared(contract, source, {}),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				yield* Fiber.interrupt(pending);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "ryotql-cancel")).toEqual([
					{ requestId: "ryotql-3", type: "ryotql-cancel" },
				]);
				runtime.dispose();
			}),
		testTimeout,
	);

	it.live(
		"sends plugin preferences targets through the bridge for push and replace",
		() =>
			Effect.gen(function* () {
				const { runtime, messages } = yield* openRuntime();
				const target = { packageId: "test/fixture", kind: "plugin-preferences" as const };
				runtime.client.navigation.push(target);
				runtime.client.navigation.replace(target);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "navigate")).toEqual([
					{ target, mode: "push", type: "navigate" },
					{ target, mode: "replace", type: "navigate" },
				]);
			}),
		testTimeout,
	);

	it.live(
		"correlates device availability and preserves disposal failures",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				const call = yield* Effect.forkChild(
					runtime.client.device({ kind: "impact", action: "haptic" }),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "device-request")).toEqual([
					{ kind: "impact", action: "haptic", requestId: "device-1", type: "device-request" },
				]);
				channel.port1.postMessage({
					outcome: "success",
					type: "device-result",
					requestId: "device-1",
					value: { status: "unsupported" },
				});
				expect(yield* Fiber.join(call)).toEqual({ status: "unsupported" });
				const disposed = yield* Effect.forkChild(
					Effect.result(runtime.client.device({ kind: "impact", action: "haptic" })),
					{ startImmediately: true },
				);
				runtime.dispose();
				expect(yield* Fiber.join(disposed)).toMatchObject({
					_tag: "Failure",
					failure: { reason: "disposed" },
				});
			}),
		testTimeout,
	);

	it.live(
		"correlates iOS live activity results and fails pending calls on disposal",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				const request = { pluginId: PluginId.make("fixture") };
				const call = yield* Effect.forkChild(
					runtime.client.iosLiveActivities.availability(request),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "ios-live-activity-request")).toEqual([
					{
						pluginId: "fixture",
						action: "availability",
						requestId: "ios-live-activity-1",
						type: "ios-live-activity-request",
					},
				]);
				channel.port1.postMessage({
					outcome: "success",
					value: { status: "available" },
					type: "ios-live-activity-result",
					requestId: "ios-live-activity-stale",
				});
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					outcome: "success",
					value: { status: "available" },
					requestId: "ios-live-activity-1",
					type: "ios-live-activity-result",
				});
				expect(yield* Fiber.join(call)).toEqual({ status: "available" });
				const failed = yield* Effect.forkChild(
					Effect.result(runtime.client.iosLiveActivities.list(request)),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					outcome: "failure",
					reason: "transport",
					requestId: "ios-live-activity-2",
					type: "ios-live-activity-result",
				});
				expect(yield* Fiber.join(failed)).toMatchObject({
					_tag: "Failure",
					failure: { reason: "transport" },
				});

				const disposed = yield* Effect.forkChild(
					Effect.result(runtime.client.iosLiveActivities.list(request)),
					{ startImmediately: true },
				);
				runtime.dispose();
				expect(yield* Fiber.join(disposed)).toMatchObject({
					_tag: "Failure",
					failure: { reason: "disposed" },
				});
			}),
		testTimeout,
	);

	it.live(
		"correlates provider-search success and ignores stale results",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				const pending = yield* Effect.forkChild(providerSearch(runtime), {
					startImmediately: true,
				});
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "pick-entity-screen")).toEqual([
					{
						type: "pick-entity-screen",
						requestId: "pick-entity-screen-1",
						schema: { slug: "entry", owner: { kind: "plugin", pluginId: "fixture" } },
						library: {
							entryEvent: null,
							librarySchemaSlug: "fixture-library",
							relationshipSlug: "in-fixture-library",
						},
					},
				]);
				channel.port1.postMessage({
					outcome: "success",
					type: "pick-entity-screen-result",
					requestId: "pick-entity-screen-stale",
					value: { kind: "selected", entityIds: ["late-entity"] },
				});
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					outcome: "success",
					requestId: "pick-entity-screen-1",
					type: "pick-entity-screen-result",
					value: { kind: "selected", entityIds: ["entity-1"] },
				});
				expect(yield* Fiber.join(pending)).toEqual<unknown>({
					kind: "selected",
					entityIds: ["entity-1"],
				});
			}),
		testTimeout,
	);

	it.live(
		"returns provider-search cancellation as a semantic outcome",
		() =>
			Effect.gen(function* () {
				const { channel, runtime } = yield* openRuntime();
				const pending = yield* Effect.forkChild(providerSearch(runtime), {
					startImmediately: true,
				});
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					outcome: "success",
					value: { kind: "cancelled" },
					requestId: "pick-entity-screen-1",
					type: "pick-entity-screen-result",
				});
				expect(yield* Fiber.join(pending)).toEqual({ kind: "cancelled" });
			}),
		testTimeout,
	);

	it.live(
		"cancels interrupted provider-search requests and fails pending requests on disposal",
		() =>
			Effect.gen(function* () {
				const { runtime, messages } = yield* openRuntime();
				const interrupted = yield* Effect.forkChild(providerSearch(runtime), {
					startImmediately: true,
				});
				yield* waitForMessagePortMacrotask;
				yield* Fiber.interrupt(interrupted);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "pick-entity-screen-cancel")).toEqual([
					{ requestId: "pick-entity-screen-1", type: "pick-entity-screen-cancel" },
				]);

				const pending = yield* Effect.forkChild(Effect.result(providerSearch(runtime)), {
					startImmediately: true,
				});
				yield* waitForMessagePortMacrotask;
				runtime.dispose();
				expect(yield* Fiber.join(pending)).toMatchObject({ failure: { reason: "disposed" } });
			}),
		testTimeout,
	);

	it.live(
		"sends calendar source visibility changes and hints a refresh only on success",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				const hints: null[] = [];
				runtime.client.mutationCompleted.subscribe({
					hint: () => undefined,
					refresh: () => Effect.sync(() => hints.push(null)),
				});
				const hide = yield* Effect.forkChild(
					runtime.client.calendarSources.setVisibility({
						isHidden: true,
						slug: "reminders",
						pluginId: "fixture",
					}),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "calendar-source-visibility-request")).toEqual([
					{
						isHidden: true,
						slug: "reminders",
						pluginId: "fixture",
						requestId: "calendar-source-visibility-1",
						type: "calendar-source-visibility-request",
					},
				]);
				channel.port1.postMessage({
					outcome: "success",
					requestId: "calendar-source-visibility-1",
					type: "calendar-source-visibility-result",
				});
				yield* Fiber.join(hide);
				expect(hints).toHaveLength(1);

				const show = yield* Effect.forkChild(
					runtime.client.calendarSources.setVisibility({
						isHidden: false,
						slug: "reminders",
						pluginId: "fixture",
					}),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					outcome: "failure",
					reason: "invalid-request",
					requestId: "calendar-source-visibility-2",
					type: "calendar-source-visibility-result",
				});
				expect(yield* Effect.flip(Fiber.join(show))).toMatchObject({ reason: "invalid-request" });
				expect(hints).toHaveLength(1);
			}),
		testTimeout,
	);

	it.live(
		"correlates collection screen outcomes and ignores stale or mistyped results",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				const edit = yield* Effect.forkChild(
					runtime.client.screens.editCollection({ collectionId: "collection-1" }),
					{ startImmediately: true },
				);
				const add = yield* Effect.forkChild(
					runtime.client.screens.addToCollection({ entityId: "entity-1" }),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "edit-collection-screen")).toEqual([
					{
						collectionId: "collection-1",
						type: "edit-collection-screen",
						requestId: "edit-collection-screen-1",
					},
				]);
				expect(sent(messages, "add-to-collection-screen")).toEqual([
					{
						entityId: "entity-1",
						type: "add-to-collection-screen",
						requestId: "add-to-collection-screen-2",
					},
				]);
				channel.port1.postMessage({
					outcome: "success",
					value: { kind: "removed" },
					requestId: "edit-collection-screen-1",
					type: "add-to-collection-screen-result",
				});
				channel.port1.postMessage({
					outcome: "success",
					value: { kind: "deleted" },
					type: "edit-collection-screen-result",
					requestId: "edit-collection-screen-stale",
				});
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					outcome: "success",
					value: { kind: "deleted" },
					requestId: "edit-collection-screen-1",
					type: "edit-collection-screen-result",
				});
				channel.port1.postMessage({
					outcome: "failure",
					reason: "collection-failed",
					requestId: "add-to-collection-screen-2",
					type: "add-to-collection-screen-result",
				});
				expect(yield* Fiber.join(edit)).toEqual({ kind: "deleted" });
				expect(yield* Effect.flip(Fiber.join(add))).toMatchObject({ reason: "collection-failed" });
			}),
		testTimeout,
	);

	it.live(
		"cancels reminder screens and ignores stale replies",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				const interrupted = yield* Effect.forkChild(
					runtime.client.screens.manageReminders({
						entityId: "entity-1",
						parentEntityId: "parent-1",
					}),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "manage-reminders-screen")).toEqual([
					{
						entityId: "entity-1",
						parentEntityId: "parent-1",
						type: "manage-reminders-screen",
						requestId: "manage-reminders-screen-1",
					},
				]);
				yield* Fiber.interrupt(interrupted);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "manage-reminders-screen-cancel")).toEqual([
					{ requestId: "manage-reminders-screen-1", type: "manage-reminders-screen-cancel" },
				]);

				const pending = yield* Effect.forkChild(
					runtime.client.screens.manageReminders({ entityId: "entity-2" }),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					outcome: "success",
					value: { kind: "cancelled" },
					requestId: "manage-reminders-screen-1",
					type: "manage-reminders-screen-result",
				});
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					outcome: "success",
					value: { kind: "changed" },
					requestId: "manage-reminders-screen-2",
					type: "manage-reminders-screen-result",
				});
				expect(yield* Fiber.join(pending)).toEqual({ kind: "changed" });
				expect(sent(messages, "lifecycle-close")).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"cancels interrupted collection screens and rejects them on document change",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				const edit = yield* Effect.forkChild(runtime.client.screens.editCollection({}), {
					startImmediately: true,
				});
				const add = yield* Effect.forkChild(
					runtime.client.screens.addToCollection({ entityId: "entity-1" }),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				yield* Fiber.interrupt(edit);
				yield* Fiber.interrupt(add);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "edit-collection-screen-cancel")).toEqual([
					{ requestId: "edit-collection-screen-1", type: "edit-collection-screen-cancel" },
				]);
				expect(sent(messages, "add-to-collection-screen-cancel")).toEqual([
					{ requestId: "add-to-collection-screen-2", type: "add-to-collection-screen-cancel" },
				]);

				const pending = yield* Effect.forkChild(
					Effect.result(runtime.client.screens.addToCollection({ entityId: "entity-1" })),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					type: "document",
					page: runtimePage,
					documentKey: "page-2",
					navigation: {
						index: 1,
						key: "k1",
						compact: false,
						edgeBack: false,
						type: "location",
						leading: "drawer",
						location: { path: "/", search: "", kind: "route" },
					},
				});
				expect(yield* Fiber.join(pending)).toMatchObject({ failure: { reason: "disposed" } });
				channel.port1.postMessage({
					outcome: "success",
					value: { kind: "saved" },
					requestId: "add-to-collection-screen-3",
					type: "add-to-collection-screen-result",
				});
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "lifecycle-close")).toEqual([]);

				const disposed = yield* Effect.forkChild(
					Effect.result(runtime.client.screens.editCollection({})),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				runtime.dispose();
				expect(yield* Fiber.join(disposed)).toMatchObject({ failure: { reason: "disposed" } });
			}),
		testTimeout,
	);

	it.live(
		"answers capture requests with the rendered image or the failure reason",
		() =>
			Effect.gen(function* () {
				const renders: Effect.Effect<Blob, CanvasImageError>[] = [
					Effect.succeed(new Blob(["capture"], { type: "image/png" })),
					Effect.fail(new CanvasImageError({ cause: "unavailable" })),
				];
				const { channel } = yield* openRuntime(
					runtimePage,
					Effect.suspend(() => renders.shift() ?? Effect.never),
				);
				const nextResult = Effect.callback<PluginBridgeCaptureResult>((resume) => {
					const receive = ({ data }: MessageEvent<unknown>) => {
						const result = Schema.decodeUnknownResult(PluginBridgeCaptureResult)(data);
						if (Result.isSuccess(result)) {
							resume(Effect.succeed(result.success));
						}
					};
					channel.port1.addEventListener("message", receive);
					return Effect.sync(() => channel.port1.removeEventListener("message", receive));
				});
				const captured = yield* Effect.forkChild(nextResult, { startImmediately: true });
				channel.port1.postMessage({ type: "capture", requestId: "capture-1" });
				const success = yield* Fiber.join(captured);
				assert(success.outcome === "success");
				expect(success.requestId).toBe("capture-1");
				expect(yield* Effect.promise(() => success.image.text())).toBe("capture");
				const failed = yield* Effect.forkChild(nextResult, { startImmediately: true });
				channel.port1.postMessage({ type: "capture", requestId: "capture-2" });
				expect(yield* Fiber.join(failed)).toEqual({
					outcome: "failure",
					requestId: "capture-2",
					type: "capture-result",
					reason: kernelMessage("error.plugins.capture-failed"),
				});
			}),
		testTimeout,
	);

	it.live(
		"acknowledges a flush only after registered persistence completes",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				const waitForFlush = (requestId: string) =>
					Effect.callback<boolean>((resume) => {
						const receive = ({ data }: MessageEvent<unknown>) => {
							if (
								typeof data === "object" &&
								data !== null &&
								"type" in data &&
								data.type === "flush-result" &&
								"requestId" in data &&
								data.requestId === requestId &&
								"flushed" in data &&
								typeof data.flushed === "boolean"
							) {
								resume(Effect.succeed(data.flushed));
							}
						};
						channel.port1.addEventListener("message", receive);
						return Effect.sync(() => channel.port1.removeEventListener("message", receive));
					});
				const gate = yield* Deferred.make<void, RyotClientError>();
				const remove = runtime.client.persistence.registerFlush(() => Deferred.await(gate));
				const first = yield* Effect.forkChild(waitForFlush("leave-1"), { startImmediately: true });
				channel.port1.postMessage({ requestId: "leave-1", type: "flush-request" });
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "flush-result")).toEqual([]);
				yield* Deferred.fail(gate, new RyotClientError({ reason: "quota" }));
				expect(yield* Fiber.join(first)).toBe(false);
				expect(sent(messages, "flush-result")).toEqual([
					{ flushed: false, type: "flush-result", requestId: "leave-1" },
				]);
				remove();
				const second = yield* Effect.forkChild(waitForFlush("leave-2"), { startImmediately: true });
				channel.port1.postMessage({ requestId: "leave-2", type: "flush-request" });
				expect(yield* Fiber.join(second)).toBe(true);
				expect(sent(messages, "flush-result")).toContainEqual({
					flushed: true,
					type: "flush-result",
					requestId: "leave-2",
				});
			}),
		testTimeout,
	);
	it.live(
		"binds only the exact prepared contributors and rejects foreign storage ownership",
		() =>
			Effect.gen(function* () {
				const packageId = PluginPackageId.make("test/fixture");
				const otherPackageId = PluginPackageId.make("test/other");
				const pluginId = PluginId.make("private-owner");
				const page: ClientPageContext = {
					view: null,
					settings: {},
					dataSources: null,
					route: { params: {} },
					renderer: { pluginId, kind: "plugin", exportName: "main" },
					target: { packageId, path: "/", search: "", kind: "plugin-route" },
					contributors: [
						{
							pluginId,
							packageId,
							kind: "plugin",
							contentHash: "source",
							revisionId: "revision",
							installationId: "installation",
						},
					],
				};
				const { runtime, messages } = yield* openRuntime(page);
				expect(runtime.client.pluginIdentity(packageId)).toEqual({ pluginId, kind: "local" });
				expect(() => runtime.client.pluginIdentity(otherPackageId)).toThrow(RyotClientError);
				expect(
					(yield* Effect.flip(
						runtime.client.deviceStorage.get(PluginId.make("foreign-owner"), "key"),
					)).reason,
				).toBe("invalid-request");
				expect(sent(messages, "device-storage-request")).toEqual([]);
				runtime.dispose();
				expect(() => runtime.client.pluginIdentity(packageId)).toThrow(RyotClientError);
			}),
		testTimeout,
	);
	it.live(
		"correlates external links and clears interrupted and disposed calls without cancellation",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				const first = yield* Effect.forkChild(
					runtime.client.links.open({ url: "https://example.test" }),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "external-link-request")).toEqual([
					{
						url: "https://example.test",
						requestId: "external-link-1",
						type: "external-link-request",
					},
				]);
				channel.port1.postMessage({
					outcome: "success",
					requestId: "external-link-1",
					type: "external-link-result",
				});
				expect(yield* Fiber.join(first)).toEqual({ outcome: "success" });
				const interrupted = yield* Effect.forkChild(
					runtime.client.links.open({ url: "http://example.test" }),
					{ startImmediately: true },
				);
				yield* Fiber.interrupt(interrupted);
				channel.port1.postMessage({
					outcome: "success",
					requestId: "external-link-2",
					type: "external-link-result",
				});
				const failure = yield* Effect.forkChild(
					Effect.result(runtime.client.links.open({ url: "https://example.test" })),
					{ startImmediately: true },
				);
				channel.port1.postMessage({
					outcome: "failure",
					requestId: "external-link-3",
					type: "external-link-result",
					reason: "activation-required",
				});
				expect(yield* Fiber.join(failure)).toMatchObject({
					failure: { reason: "activation-required" },
				});
				const disposed = yield* Effect.forkChild(
					Effect.result(runtime.client.links.open({ url: "https://example.test" })),
					{ startImmediately: true },
				);
				runtime.dispose();
				expect(yield* Fiber.join(disposed)).toMatchObject({ failure: { reason: "disposed" } });
				channel.port1.postMessage({
					outcome: "success",
					requestId: "external-link-4",
					type: "external-link-result",
				});
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "external-link-cancel")).toEqual([]);
			}),
		testTimeout,
	);
	it.live(
		"reports embedded metadata and correlates successful and failed queries",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				expect(messages[0]).toEqual({
					format: metadata.format,
					sessionId: init.sessionId,
					compositionHash: metadata.hash,
					apiVersion: metadata.apiVersion,
					bridgeVersion: metadata.bridgeVersion,
					compilerVersion: metadata.compilerVersion,
				});
				const first = yield* Effect.forkChild(query(runtime), { startImmediately: true });
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "ryotql-request")).toContainEqual({
					action: "execute",
					requestId: "ryotql-1",
					type: "ryotql-request",
					request: { arguments: {}, source: { document, kind: "inline" } },
				});
				channel.port1.postMessage({
					outcome: "success",
					type: "ryotql-result",
					requestId: "ryotql-1",
					response: { data: {} },
				});
				expect(yield* Fiber.join(first)).toEqual({ data: {} });
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "ryotql-cancel")).toEqual([]);
				const second = yield* Effect.forkChild(Effect.result(query(runtime)), {
					startImmediately: true,
				});
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					outcome: "failure",
					type: "ryotql-result",
					requestId: "ryotql-2",
					reason: "query-failed",
				});
				expect(yield* Fiber.join(second)).toMatchObject({ failure: { reason: "query-failed" } });
			}),
		testTimeout,
	);

	it.live(
		"cancels an interrupted query exactly once and ignores its late result",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				const fiber = yield* Effect.forkChild(query(runtime), { startImmediately: true });
				yield* waitForMessagePortMacrotask;
				yield* Fiber.interrupt(fiber);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "ryotql-cancel")).toEqual([
					{ requestId: "ryotql-1", type: "ryotql-cancel" },
				]);
				channel.port1.postMessage({
					outcome: "success",
					type: "ryotql-result",
					requestId: "ryotql-1",
					response: { data: {} },
				});
				const next = yield* Effect.forkChild(query(runtime), { startImmediately: true });
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "ryotql-request")).toContainEqual({
					action: "execute",
					requestId: "ryotql-2",
					type: "ryotql-request",
					request: { arguments: {}, source: { document, kind: "inline" } },
				});
				channel.port1.postMessage({
					outcome: "success",
					type: "ryotql-result",
					requestId: "ryotql-2",
					response: { data: {} },
				});
				expect(yield* Fiber.join(next)).toEqual({ data: {} });
			}),
		testTimeout,
	);

	it.live(
		"cancels interrupted asset resolution and retains its correlation",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				const fiber = yield* Effect.forkChild(runtime.client.assets.resolve([asset]), {
					startImmediately: true,
				});
				yield* waitForMessagePortMacrotask;
				yield* Fiber.interrupt(fiber);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "asset-cancel")).toEqual([
					{ requestId: "asset-1", type: "asset-cancel" },
				]);
				channel.port1.postMessage({
					outcome: "success",
					type: "asset-result",
					requestId: "asset-1",
					resolutions: [resolution],
				});
				const next = yield* Effect.forkChild(runtime.client.assets.resolve([asset]), {
					startImmediately: true,
				});
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					outcome: "success",
					type: "asset-result",
					requestId: "asset-2",
					resolutions: [resolution],
				});
				expect(yield* Fiber.join(next)).toEqual([resolution]);
			}),
		testTimeout,
	);

	it.live(
		"does not introduce a cancel wire message for operations, storage, or uploads",
		() =>
			Effect.gen(function* () {
				const { runtime, messages } = yield* openRuntime();
				const operation = yield* Effect.forkChild(
					runtime.client.operations.invoke({
						input: {},
						contract: defineOperationContract({
							output: Schema.String,
							operationSlug: "greet",
							input: Schema.Struct({}),
							packageId: PluginPackageId.make("test/fixture"),
						}),
					}),
					{ startImmediately: true },
				);
				const storage = yield* Effect.forkChild(
					runtime.client.deviceStorage.get(PluginId.make("fixture"), "key"),
					{ startImmediately: true },
				);
				const upload = yield* Effect.forkChild(
					runtime.client.uploads.uploadTemporary({
						fileName: "data.txt",
						contentType: "text/plain",
						source: new Blob(["data"]),
					}),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				yield* Fiber.interrupt(operation);
				yield* Fiber.interrupt(storage);
				yield* Fiber.interrupt(upload);
				expect(sent(messages, "operation-request")).toHaveLength(1);
				expect(sent(messages, "device-storage-request")).toHaveLength(1);
				expect(sent(messages, "upload-request")).toHaveLength(1);
				expect(sent(messages, "operation-cancel")).toHaveLength(0);
				expect(sent(messages, "storage-cancel")).toHaveLength(0);
				expect(sent(messages, "upload-cancel")).toHaveLength(0);
			}),
		testTimeout,
	);

	it.live(
		"sends temporary and permanent uploads and accepts storage results",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				const source = new Blob(["id,title"], { type: "text/csv" });
				const upload = yield* Effect.forkChild(
					runtime.client.uploads.uploadTemporary({
						source,
						fileName: "items.csv",
						contentType: "text/csv",
					}),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				const request = sent(messages, "upload-request")[0];
				expect(request).toMatchObject({
					action: "temporary",
					requestId: "upload-1",
					fileName: "items.csv",
					contentType: "text/csv",
				});
				const uploadSource =
					request && typeof request === "object" && "source" in request
						? request.source
						: undefined;
				if (!(uploadSource instanceof Blob)) {
					throw new Error("Expected Blob upload");
				}
				expect(yield* Effect.promise(() => uploadSource.text())).toBe("id,title");
				channel.port1.postMessage({
					outcome: "success",
					action: "temporary",
					type: "upload-result",
					requestId: "upload-1",
					token: { token: "upload-token", expiresAt: "2026-01-01T00:15:00.000Z" },
				});
				expect(yield* Fiber.join(upload)).toMatchObject({ token: "upload-token" });
				const permanentUpload = yield* Effect.forkChild(
					runtime.client.uploads.uploadPermanent({
						source,
						fileName: "items.csv",
						contentType: "text/csv",
					}),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "upload-request")[1]).toMatchObject({
					source,
					action: "permanent",
					requestId: "upload-2",
				});
				channel.port1.postMessage({
					asset,
					outcome: "success",
					action: "permanent",
					type: "upload-result",
					requestId: "upload-2",
				});
				expect(yield* Fiber.join(permanentUpload)).toEqual(asset);
				const storage = yield* Effect.forkChild(
					Effect.result(runtime.client.deviceStorage.get(PluginId.make("fixture"), "key")),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					reason: "quota",
					outcome: "failure",
					requestId: "device-storage-3",
					type: "device-storage-result",
				});
				expect(yield* Fiber.join(storage)).toMatchObject({ failure: { reason: "quota" } });
			}),
		testTimeout,
	);

	it.live(
		"requests enrichment for the package's own plugin and refreshes after the result",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				let refreshes = 0;
				runtime.client.mutationCompleted.subscribe({
					hint: () => undefined,
					refresh: () =>
						Effect.sync(() => {
							refreshes++;
						}),
				});
				expect(
					(yield* Effect.flip(
						runtime.client.entities.requestEnrichment({
							action: "retry",
							entityId: "entity-1",
							operation: "population",
							packageId: PluginPackageId.make("test/foreign"),
						}),
					)).reason,
				).toBe("invalid-request");
				expect(sent(messages, "enrichment-request")).toEqual([]);

				const request = yield* Effect.forkChild(
					runtime.client.entities.requestEnrichment({
						action: "retry",
						entityId: "entity-1",
						operation: "translation",
						packageId: PluginPackageId.make("test/fixture"),
					}),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "enrichment-request")).toEqual([
					{
						action: "retry",
						pluginId: "fixture",
						entityId: "entity-1",
						operation: "translation",
						requestId: "enrichment-1",
						type: "enrichment-request",
					},
				]);
				channel.port1.postMessage({
					outcome: "success",
					type: "enrichment-result",
					requestId: "enrichment-1",
					enrichmentRequestId: "enrichment-job",
				});
				expect(yield* Fiber.join(request)).toEqual({ enrichmentRequestId: "enrichment-job" });
				expect(refreshes).toBe(1);

				const refused = yield* Effect.forkChild(
					Effect.flip(
						runtime.client.entities.requestEnrichment({
							action: "retry",
							entityId: "entity-1",
							operation: "population",
							packageId: PluginPackageId.make("test/fixture"),
						}),
					),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					outcome: "failure",
					reason: "invalid-request",
					type: "enrichment-result",
					requestId: "enrichment-2",
				});
				expect((yield* Fiber.join(refused)).reason).toBe("invalid-request");
				expect(refreshes).toBe(1);
			}),
		testTimeout,
	);

	it.live(
		"reads the account without a plugin identity",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				const read = yield* Effect.forkChild(runtime.client.account, { startImmediately: true });
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "account-request")).toEqual([
					{ requestId: "account-1", type: "account-request" },
				]);
				const account = {
					entitlements: ["pro"],
					preferences: { weekStart: 1, ratingScale: "ten", timeZone: "America/New_York" },
				};
				channel.port1.postMessage({
					account,
					outcome: "success",
					type: "account-result",
					requestId: "account-1",
				});
				expect(yield* Fiber.join(read)).toEqual<unknown>(account);
				const failed = yield* Effect.forkChild(Effect.flip(runtime.client.account), {
					startImmediately: true,
				});
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					outcome: "failure",
					reason: "transport",
					type: "account-result",
					requestId: "account-2",
				});
				expect((yield* Fiber.join(failed)).reason).toBe("transport");
			}),
		testTimeout,
	);

	it.live(
		"reads user settings only for contributing plugins and decodes the record",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				expect(
					(yield* Effect.flip(runtime.client.userSettings(PluginId.make("foreign-owner")))).reason,
				).toBe("invalid-request");
				expect(sent(messages, "user-settings-request")).toEqual([]);

				const read = yield* Effect.forkChild(
					runtime.client.userSettings(PluginId.make("fixture")),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "user-settings-request")).toEqual([
					{ pluginId: "fixture", requestId: "user-settings-1", type: "user-settings-request" },
				]);
				channel.port1.postMessage({
					outcome: "success",
					settings: { limit: 3 },
					type: "user-settings-result",
					requestId: "user-settings-1",
				});
				expect(yield* Fiber.join(read)).toEqual({ limit: 3 });

				const refused = yield* Effect.forkChild(
					Effect.flip(runtime.client.userSettings(PluginId.make("fixture"))),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					outcome: "failure",
					reason: "invalid-request",
					type: "user-settings-result",
					requestId: "user-settings-2",
				});
				expect((yield* Fiber.join(refused)).reason).toBe("invalid-request");
			}),
		testTimeout,
	);

	it.live(
		"sends entity saves only for contributing owners and settles their output",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				const refreshes: number[] = [];
				runtime.client.mutationCompleted.subscribe({
					hint: () => undefined,
					refresh: () => Effect.sync(() => refreshes.push(1)),
				});
				expect(
					(yield* Effect.flip(runtime.client.entities.save(entitySave("foreign-owner")))).reason,
				).toBe("invalid-request");
				expect(sent(messages, "entity-editor-save-request")).toEqual([]);

				const save = yield* Effect.forkChild(runtime.client.entities.save(entitySave("fixture")), {
					startImmediately: true,
				});
				yield* waitForMessagePortMacrotask;
				const [sentRequest] = sent(messages, "entity-editor-save-request");
				expect(sentRequest).toEqual({
					...entitySave("fixture"),
					requestId: "entity-editor-save-1",
					type: "entity-editor-save-request",
				});
				channel.port1.postMessage({
					outcome: "success",
					requestId: "entity-editor-save-1",
					type: "entity-editor-save-result",
					output: { kind: "saved", entityId: "entity-1" },
				});
				expect(yield* Fiber.join(save)).toEqual<unknown>({ kind: "saved", entityId: "entity-1" });
				expect(refreshes).toHaveLength(1);

				const refused = yield* Effect.forkChild(
					Effect.result(runtime.client.entities.save(entitySave("fixture"))),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					outcome: "failure",
					reason: "entity-save-failed",
					requestId: "entity-editor-save-2",
					type: "entity-editor-save-result",
				});
				expect(yield* Fiber.join(refused)).toMatchObject({
					failure: { reason: "entity-save-failed" },
				});
			}),
		testTimeout,
	);

	it.live(
		"fails all pending requests on replacement and disposal, ignoring late responses",
		() =>
			Effect.gen(function* () {
				const { channel, runtime } = yield* openRuntime();
				const pending = yield* Effect.forkChild(Effect.result(query(runtime)), {
					startImmediately: true,
				});
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					type: "document",
					documentKey: "page-2",
					navigation: {
						index: 1,
						key: "k1",
						compact: false,
						edgeBack: false,
						leading: "none",
						type: "location",
						location: { search: "", path: "/new", kind: "route" },
					},
				});
				expect(yield* Fiber.join(pending)).toMatchObject({ failure: { reason: "disposed" } });
				const next = yield* Effect.forkChild(Effect.result(query(runtime)), {
					startImmediately: true,
				});
				yield* waitForMessagePortMacrotask;
				runtime.dispose();
				channel.port1.postMessage({
					outcome: "success",
					type: "ryotql-result",
					requestId: "ryotql-2",
					response: { data: {} },
				});
				expect(yield* Fiber.join(next)).toMatchObject({ failure: { reason: "disposed" } });
				expect(yield* Effect.result(query(runtime))).toMatchObject({
					failure: { reason: "disposed" },
				});
			}),
		testTimeout,
	);

	it.live(
		"fails the session at the aggregate pending limit",
		() =>
			Effect.gen(function* () {
				const { runtime, messages } = yield* openRuntime();
				const fibers = yield* Effect.forEach(
					Array.from({ length: CLIENT_BRIDGE_MAX_PENDING_REQUESTS }),
					() => Effect.forkChild(Effect.result(query(runtime)), { startImmediately: true }),
				);
				const overflow = yield* Effect.forkChild(Effect.result(query(runtime)), {
					startImmediately: true,
				});
				expect(yield* Fiber.join(overflow)).toMatchObject({ failure: { reason: "protocol" } });
				const results = yield* Effect.forEach(fibers, Fiber.join);
				yield* waitForMessagePortMacrotask;
				expect(results).toHaveLength(CLIENT_BRIDGE_MAX_PENDING_REQUESTS);
				expect(sent(messages, "ryotql-request")).toHaveLength(CLIENT_BRIDGE_MAX_PENDING_REQUESTS);
				expect(sent(messages, "lifecycle-close")).toEqual([
					{ reason: "failed", type: "lifecycle-close" },
				]);
			}),
		testTimeout,
	);

	it.live(
		"classifies malformed host results as protocol failures",
		() =>
			Effect.gen(function* () {
				const { channel, runtime } = yield* openRuntime();
				const pending = yield* Effect.forkChild(
					Effect.result(
						runtime.client.operations.invoke({
							input: null,
							contract: defineOperationContract({
								input: Schema.Null,
								output: Schema.String,
								operationSlug: "greet",
								packageId: PluginPackageId.make("test/fixture"),
							}),
						}),
					),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					outcome: "success",
					type: "operation-result",
					requestId: "operation-1",
					committed: { events: [] },
					value: { invalid: undefined },
				});
				expect(yield* Fiber.join(pending)).toMatchObject({
					failure: new RyotClientError({ reason: "protocol" }),
				});
			}),
		testTimeout,
	);

	it.live(
		"accepts fields and message types a newer host adds and still rejects malformed known fields",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				channel.port1.postMessage({ mode: "dark", type: "theme", contrast: "high" });
				channel.port1.postMessage({ value: 1, type: "future-message" });
				channel.port1.postMessage({
					index: 1,
					key: "k1",
					compact: true,
					edgeBack: false,
					type: "location",
					leading: "drawer",
					transition: "slide",
					location: { path: "/", search: "", kind: "route", anchor: "top" },
				});
				yield* waitForMessagePortMacrotask;
				expect(runtime.client.theme.getSnapshot()).toEqual({ resolvedMode: "dark" });
				expect(sent(messages, "lifecycle-close")).toEqual([]);

				channel.port1.postMessage({ mode: "sepia", type: "theme" });
				yield* waitForMessagePortMacrotask;
				expect(() => runtime.client.theme.getSnapshot()).toThrow(
					new RyotClientError({ reason: "protocol" }),
				);
			}),
		testTimeout,
	);

	it.live(
		"accepts host results with fields a newer host adds",
		() =>
			Effect.gen(function* () {
				const { channel, runtime } = yield* openRuntime();
				const pending = yield* Effect.forkChild(
					Effect.result(
						runtime.client.operations.invoke({
							input: null,
							contract: defineOperationContract({
								input: Schema.Null,
								output: Schema.String,
								operationSlug: "greet",
								packageId: PluginPackageId.make("test/fixture"),
							}),
						}),
					),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					elapsed: 12,
					value: "hello",
					outcome: "success",
					type: "operation-result",
					requestId: "operation-1",
					committed: { events: [], hint: "future" },
				});
				expect(yield* Fiber.join(pending)).toMatchObject({ success: "hello" });
			}),
		testTimeout,
	);

	it.live(
		"surfaces an operation rejection with its message",
		() =>
			Effect.gen(function* () {
				const { channel, runtime } = yield* openRuntime();
				const pending = yield* Effect.forkChild(
					Effect.result(
						runtime.client.operations.invoke({
							input: null,
							contract: defineOperationContract({
								input: Schema.Null,
								output: Schema.String,
								operationSlug: "greet",
								packageId: PluginPackageId.make("test/fixture"),
							}),
						}),
					),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					outcome: "failure",
					message: rejection,
					type: "operation-result",
					requestId: "operation-1",
					reason: "operation-rejected",
				});
				expect(yield* Fiber.join(pending)).toMatchObject({
					failure: new OperationRejected({ rejection }),
				});
			}),
		testTimeout,
	);

	it.live(
		"delivers the committed identifiers of an operation to the plugin",
		() =>
			Effect.gen(function* () {
				const { channel, runtime } = yield* openRuntime();
				const committed = {
					entityId: EntityId.make("entity-1"),
					events: [{ itemIdentity: "item-1", eventId: EventId.make("event-1") }],
				};
				const pending = yield* Effect.forkChild(
					runtime.client.operations.invokeCommitted({
						input: null,
						contract: defineOperationContract({
							input: Schema.Null,
							output: Schema.String,
							operationSlug: "greet",
							packageId: PluginPackageId.make("test/fixture"),
						}),
					}),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					committed,
					value: "hello",
					outcome: "success",
					type: "operation-result",
					requestId: "operation-1",
				});
				expect(yield* Fiber.join(pending)).toEqual({ committed, output: "hello" });
			}),
		testTimeout,
	);

	it.live(
		"surfaces a changes conflict as a client error",
		() =>
			Effect.gen(function* () {
				const { channel, runtime } = yield* openRuntime();
				const pending = yield* Effect.forkChild(
					Effect.result(
						runtime.client.operations.invoke({
							input: null,
							contract: defineOperationContract({
								input: Schema.Null,
								output: Schema.String,
								operationSlug: "greet",
								packageId: PluginPackageId.make("test/fixture"),
							}),
						}),
					),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					outcome: "failure",
					type: "operation-result",
					requestId: "operation-1",
					reason: "changes-conflict",
					conflict: "state-conflict",
				});
				expect(yield* Fiber.join(pending)).toMatchObject({
					failure: new ChangesConflict({ conflict: "state-conflict" }),
				});
			}),
		testTimeout,
	);

	it.live(
		"dispatches operation and collection results with semantic mutation hints",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				let hints = 0;
				runtime.client.mutationCompleted.subscribe({
					hint: () => undefined,
					refresh: () => Effect.sync(() => hints++),
				});
				const operation = yield* Effect.forkChild(
					runtime.client.operations.invoke({
						input: {},
						idempotencyKey: "submission-1",
						contract: defineOperationContract({
							output: Schema.String,
							operationSlug: "greet",
							input: Schema.Struct({}),
							packageId: PluginPackageId.make("test/fixture"),
						}),
					}),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "operation-request")).toEqual([
					{
						input: {},
						operationSlug: "greet",
						requestId: "operation-1",
						packageId: "test/fixture",
						type: "operation-request",
						idempotencyKey: "submission-1",
					},
				]);
				channel.port1.postMessage({
					value: "hello",
					outcome: "success",
					type: "operation-result",
					requestId: "operation-1",
					committed: { events: [] },
				});
				expect(yield* Fiber.join(operation)).toBe("hello");
				const membership = yield* Effect.forkChild(
					Effect.result(
						runtime.client.collections.removeMembership({
							entityId: "entity-1",
							collectionId: "collection-1",
						}),
					),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "collection-request")).toContainEqual({
					requestId: "collection-2",
					type: "collection-request",
					action: "remove-membership",
					input: { entityId: "entity-1", collectionId: "collection-1" },
				});
				channel.port1.postMessage({
					outcome: "failure",
					type: "collection-result",
					requestId: "collection-2",
					reason: "collection-failed",
				});
				expect(yield* Fiber.join(membership)).toMatchObject({
					failure: { reason: "collection-failed" },
				});
				expect(hints).toBe(1);
			}),
		testTimeout,
	);

	it.live(
		"sends collection reorder commands and preserves stale failures",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				const input = {
					expectedRevision: 4,
					entityId: "entity-1",
					collectionId: "collection-1",
					destination: { entityId: "entity-2", kind: "before" as const },
				};
				const reordered = yield* Effect.forkChild(
					Effect.result(runtime.client.collections.reorderMembership(input)),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "collection-request")).toEqual([
					{
						input,
						requestId: "collection-1",
						type: "collection-request",
						action: "reorder-membership",
					},
				]);
				channel.port1.postMessage({
					outcome: "success",
					requestId: "collection-1",
					type: "collection-result",
					response: { orderRevision: 5, collectionId: "collection-1" },
				});
				expect(yield* Fiber.join(reordered)).toEqual<unknown>({
					success: { orderRevision: 5, collectionId: "collection-1" },
				});

				const stale = yield* Effect.forkChild(
					Effect.result(runtime.client.collections.reorderMembership(input)),
					{ startImmediately: true },
				);
				yield* waitForMessagePortMacrotask;
				channel.port1.postMessage({
					outcome: "failure",
					requestId: "collection-2",
					type: "collection-result",
					reason: "collection-stale",
				});
				expect(yield* Fiber.join(stale)).toMatchObject({ failure: { reason: "collection-stale" } });
			}),
		testTimeout,
	);

	it.live(
		"sends background submissions with their local message label and relays their settlement",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				let hints = 0;
				runtime.client.mutationCompleted.subscribe({
					hint: () => undefined,
					refresh: () => Effect.sync(() => hints++),
				});
				const settlements: unknown[] = [];
				const unsubscribe = runtime.client.operations.backgroundSettled((settlement) =>
					settlements.push(settlement),
				);
				const label = { key: "entry.logged", params: { entry: 3 } };
				const submit = (idempotencyKey: string) =>
					Effect.forkChild(
						Effect.result(
							runtime.client.operations.submitBackground({
								label,
								idempotencyKey,
								input: { n: 1 },
								submittedAt: "2026-10-25T08:00:00.000Z",
								contract: defineOperationContract({
									output: Schema.Null,
									operationSlug: "log",
									input: Schema.Struct({ n: Schema.Finite }),
									packageId: PluginPackageId.make("test/fixture"),
								}),
							}),
						),
						{ startImmediately: true },
					);
				const accepted = yield* submit("key-1");
				const declined = yield* submit("key-2");
				const oversized = yield* submit("k".repeat(129));
				yield* waitForMessagePortMacrotask;

				const requests = sent(messages, "background-operation-request");
				expect(requests).toEqual([
					{
						label,
						input: { n: 1 },
						operationSlug: "log",
						idempotencyKey: "key-1",
						packageId: "test/fixture",
						requestId: "background-operation-1",
						type: "background-operation-request",
						submittedAt: "2026-10-25T08:00:00.000Z",
					},
					objectContaining({ idempotencyKey: "key-2", requestId: "background-operation-2" }),
				]);
				expect(yield* Fiber.join(oversized)).toMatchObject({
					failure: { reason: "invalid-input" },
				});

				channel.port1.postMessage({
					outcome: "success",
					submissionId: "submission-1",
					requestId: "background-operation-1",
					type: "background-operation-accepted",
				});
				channel.port1.postMessage({
					outcome: "failure",
					reason: "operation-failed",
					requestId: "background-operation-2",
					type: "background-operation-accepted",
				});
				expect(yield* Fiber.join(accepted)).toMatchObject({ success: "submission-1" });
				expect(yield* Fiber.join(declined)).toMatchObject({
					failure: { reason: "operation-failed" },
				});

				channel.port1.postMessage({
					submissionId: "submission-1",
					type: "background-operation-settled",
					outcome: { status: "failed", message: rejection, reason: "operation-rejected" },
				});
				yield* waitForMessagePortMacrotask;
				expect(settlements).toEqual([
					{
						submissionId: "submission-1",
						outcome: { status: "failed", message: rejection, reason: "operation-rejected" },
					},
				]);
				unsubscribe();
				channel.port1.postMessage({
					submissionId: "submission-1",
					outcome: { status: "succeeded" },
					type: "background-operation-settled",
				});
				yield* waitForMessagePortMacrotask;
				expect(settlements).toHaveLength(1);
				expect(hints).toBe(0);
			}),
		testTimeout,
	);

	it.live(
		"keeps theme, page refresh, and entity-watches subscriptions synchronous",
		() =>
			Effect.gen(function* () {
				const { channel, runtime, messages } = yield* openRuntime();
				let themes = 0;
				let hints = 0;
				const updates: unknown[] = [];
				const unsubscribe = runtime.client.theme.subscribe(() => themes++);
				runtime.client.mutationCompleted.subscribe({
					refresh: () => Effect.void,
					hint: () => {
						hints++;
					},
				});
				const subscription = runtime.client.entities.watch(
					{ visible: [], foreground: ["entity-1"] },
					(update) => updates.push(update),
				);
				channel.port1.postMessage({ mode: "dark", type: "theme" });
				channel.port1.postMessage({ type: "page-refresh" });
				channel.port1.postMessage({
					entityId: "entity-1",
					reason: "translated",
					type: "entity-updated",
				});
				yield* waitForMessagePortMacrotask;
				expect(runtime.client.theme.getSnapshot()).toEqual({ resolvedMode: "dark" });
				expect(themes).toBe(1);
				expect(hints).toBe(1);
				expect(updates).toEqual([{ entityId: "entity-1", reason: "translated" }]);
				expect(sent(messages, "entity-watches")).toContainEqual({
					visible: [],
					type: "entity-watches",
					foreground: ["entity-1"],
				});
				subscription.dispose();
				unsubscribe();
				yield* waitForMessagePortMacrotask;
				expect(sent(messages, "entity-watches").at(-1)).toEqual({
					visible: [],
					foreground: [],
					type: "entity-watches",
				});
			}),
		testTimeout,
	);
});

const markedInline = (inline: boolean) => {
	const channel = new MessageChannel();
	channels.push(channel);
	const attributes = new Map<string, string>();
	createPluginRuntime(
		channel.port2,
		{ ...init, inline, page: runtimePage },
		metadata,
		{ setAttribute: (name, value) => attributes.set(name, value) },
		createPluginNavigationStore(() => ({ params: {}, element: createElement(Fragment) })),
	);
	return attributes.has("data-inline");
};

describe("plugin document", () => {
	it.live("marks only an inline frame so its scrolling continues into the host page", () =>
		Effect.sync(() => {
			expect([markedInline(true), markedInline(false)]).toEqual([true, false]);
		}),
	);
});
