import { ClientPageCodeContributor } from "@ryot-io/contract/modules/pages/schemas";
import { identityTupleKey } from "@ryot-io/contract/modules/plugins/references";
import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import type { QueryExecution } from "@ryot-io/contract/modules/ryotql/language";
import {
	EntityId,
	EntitySchemaSlug,
	PluginId,
	type PluginPackageId,
} from "@ryot-io/contract/schema/brands";
import type { Entitlements } from "@ryot-io/contract/schema/entitlement";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import type { CatalogShape, LocalMessageBuilder } from "@ryot-io/i18n/builder";
import { catalogRegistry, type CompiledCatalog, type CompiledMessage } from "@ryot-io/i18n/catalog";
import { format } from "@ryot-io/i18n/format";
import { KERNEL_NAMESPACE } from "@ryot-io/i18n/message";
import { I18nProvider } from "@ryot-io/i18n/react";
import { catalog as kernelSourceCatalog } from "@ryot-io/kernel-messages/locales/en";
import { testKernelRegistry } from "@ryot-io/kernel-messages/testing";
import {
	type BackgroundSubmissionOutcome,
	CLIENT_API_VERSION,
	CLIENT_ARTIFACT_FORMAT,
	CLIENT_BRIDGE_NONCE_ELEMENT_ID,
	CLIENT_BRIDGE_PROTOCOL_VERSION,
	CLIENT_COMPILER_VERSION,
	CLIENT_COMPOSITION_METADATA_ELEMENT_ID,
	CLIENT_PAGE_ROOT_ELEMENT_ID,
	type ClientCompositionMetadata,
	ClientPageContext,
	type PluginAssetOutcome,
	PluginBridgeBootstrapProof,
	type PluginBridgeCatalog,
	PluginBridgeClientMessage,
	type PluginBridgeHostMessage,
	type PluginBridgeLocale,
	type PluginBridgeLocation,
	type PluginCalendarSourceVisibilityOutcome,
	PluginEntityLocation,
	type PluginLogicalLocation,
	type PluginRouteLocation,
	type PluginRyotQLOutcome,
	type PluginUserPreferences,
} from "@ryot-io/plugin-client-contract";
import { createListeners } from "@ryot-io/ts-utils/listeners";
import * as Clock from "effect/Clock";
import { SecureRandom } from "effect/crypto";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { act, type ComponentType, createElement, Fragment, type ReactNode } from "react";

import type { AnalyticsSectionRegistration } from "./analytics/sections";
import { createClientBootstrap } from "./bootstrap/application";
import type { BackgroundOperationAdapterRequest, RyotClientAdapter } from "./client/adapter";
import { createRyotClient } from "./client/client";
import type { RyotClientError } from "./client/errors";
import { pluginText } from "./i18n/messages";
import { createPluginNavigationStore, type PluginRouterNavigation } from "./navigation/store";
import type { EntityPresentationRegistration } from "./presentations/entity-results";
import { makeRyotPluginLayer, makeRyotPluginRuntime } from "./runtime/runtime";
import { RyotScheduleService } from "./schedule";

// Fills only the required capabilities, so tests of a missing optional one still see
// `unsupported-capability`.
export const createTestRyotAdapter = (
	overrides: Partial<RyotClientAdapter> = {},
): RyotClientAdapter => ({
	query: () => Effect.succeed({}),
	upload: (request) => {
		if (request.action === "temporary") {
			return Effect.succeed({
				action: "temporary",
				token: { token: "test-upload-token", expiresAt: "2026-01-01T00:00:00.000Z" },
			});
		}
		return Effect.succeed({
			action: "permanent",
			asset: { type: "local", key: "permanent/test-upload" },
		});
	},
	...overrides,
});

/**
 * A recording background-submission capability. `accept` decides each acceptance (default: a
 * sequential submission ID); `settle` delivers a kernel settlement to subscribed hooks.
 */
export const createTestBackgroundSubmissions = (
	accept?: (request: BackgroundOperationAdapterRequest) => Effect.Effect<string, RyotClientError>,
) => {
	const requests: BackgroundOperationAdapterRequest[] = [];
	const listeners = createListeners<[unknown]>();
	const adapter = {
		subscribeBackgroundSettled: listeners.subscribe,
		submitBackground: (request) => {
			requests.push(request);
			return accept?.(request) ?? Effect.succeed(`submission-${requests.length}`);
		},
	} satisfies Pick<RyotClientAdapter, "submitBackground" | "subscribeBackgroundSettled">;
	return {
		adapter,
		requests,
		settle: (submissionId: string, outcome: BackgroundSubmissionOutcome) =>
			act(() => {
				listeners.notify({ outcome, submissionId });
			}),
	};
};

export const createTestDeviceStorage = (initial: Iterable<readonly [string, JsonValue]> = []) => {
	const entries = new Map<string, JsonValue>(initial);
	const accessDeviceStorage: NonNullable<RyotClientAdapter["accessDeviceStorage"]> = (request) => {
		const entry = identityTupleKey(request.pluginId, request.key);
		if (request.action === "set") {
			entries.set(entry, request.value);
		} else if (request.action === "remove") {
			entries.delete(entry);
		} else {
			return Effect.succeed(entries.get(entry) ?? null);
		}
		return Effect.succeed(null);
	};
	return { entries, accessDeviceStorage };
};

// MessagePort delivery is a real macrotask, so it also drains promise chains queued by prior work.
export const waitForMessagePortMacrotask = Effect.callback<void>((resume) => {
	const channel = new MessageChannel();
	channel.port1.addEventListener("message", () => resume(Effect.void), { once: true });
	channel.port1.start();
	channel.port2.postMessage(undefined);
	return Effect.sync(() => {
		channel.port1.close();
		channel.port2.close();
	});
});

export const advanceRyotSchedule = (millis: Duration.Input): Effect.Effect<void> =>
	Effect.andThen(TestClock.adjust(millis), waitForMessagePortMacrotask);

/** Used by runtimes whose test never mounts a `PluginRouter`. */
const inertNavigation = (): PluginRouterNavigation => {
	const store = createPluginNavigationStore(() => ({
		params: {},
		element: createElement(Fragment),
	}));
	return {
		views: store.views,
		back: () => undefined,
		subscribe: store.subscribe,
		openDrawer: () => undefined,
		publishTitle: () => undefined,
		getSnapshot: store.getSnapshot,
		registerShortcut: () => () => undefined,
		completeTransition: store.completeTransition,
	};
};

export const testHttpClientLayer = Layer.succeed(
	HttpClient.HttpClient,
	HttpClient.make((request) =>
		Effect.fail(
			new HttpClientError.HttpClientError({
				reason: new HttpClientError.TransportError({
					request,
					description: "Tests have no network",
				}),
			}),
		),
	),
);

const testRuntimeServices = Layer.mergeAll(SecureRandom.layerWebCrypto, testHttpClientLayer);

/**
 * A `RyotSchedule` backed by a `TestClock`, plus the runtime `RyotProvider` needs. Pass `navigation`
 * to drive a mounted `PluginRouter`. Pass `bootstrap` explicitly to bootstrapped pages that
 * should use this clock; the page owns its runtime, while this harness owns the schedule.
 */
export const createTestRyotClock = (
	overrides: Partial<RyotClientAdapter> = {},
	navigation: PluginRouterNavigation = inertNavigation(),
) => {
	const client = createRyotClient(createTestRyotAdapter(overrides));
	const runtime = ManagedRuntime.make(
		// Keep the test clock in the output so clock adjustments reach the same harness-owned instance.
		Layer.provideMerge(
			makeRyotPluginLayer(client, navigation, RyotScheduleService.layer),
			Layer.merge(TestClock.layer({ warningDelay: "1 hour" }), testRuntimeServices),
		),
	);
	const clock = runtime.runSync(Clock.Clock);
	const bootstrap = createClientBootstrap((bootstrapClient, bootstrapNavigation) =>
		ManagedRuntime.make(
			makeRyotPluginLayer(
				bootstrapClient,
				bootstrapNavigation,
				Layer.provide(RyotScheduleService.layer, Layer.succeed(Clock.Clock, clock)),
			).pipe(Layer.provide(testRuntimeServices)),
		),
	);
	return {
		client,
		runtime,
		bootstrap,
		dispose: () => runtime.dispose(),
		now: () => runtime.runSync(Clock.currentTimeMillis),
		advance: (millis: Duration.Input) => act(() => runtime.runPromise(advanceRyotSchedule(millis))),
		setTime: (timestamp: number) =>
			act(() =>
				runtime.runPromise(
					Effect.andThen(TestClock.setTime(timestamp), waitForMessagePortMacrotask),
				),
			),
	};
};

const compositionMetadata = {
	hash: "test-composition-hash",
	format: CLIENT_ARTIFACT_FORMAT,
	apiVersion: CLIENT_API_VERSION,
	compilerVersion: CLIENT_COMPILER_VERSION,
	bridgeVersion: CLIENT_BRIDGE_PROTOCOL_VERSION,
};
const decodeBootstrapProof = Schema.decodeUnknownResult(PluginBridgeBootstrapProof);

const decodeClientMessage = Schema.decodeUnknownResult(PluginBridgeClientMessage);

/** An `I18nProvider` for components rendered without the bridge, as `testBridgeLocale` sets up. */
export const TestI18nProvider = (props: {
	readonly children: ReactNode;
	readonly catalogs?: readonly PluginBridgeCatalog[];
}) => (
	<I18nProvider locale="en" registry={catalogRegistry(props.catalogs ?? [], testKernelRegistry)}>
		{props.children}
	</I18nProvider>
);

/**
 * Renders `builder`'s messages from the English `catalog` of `pluginId`, and the kernel's common
 * messages, as `useMessages` does in a component.
 */
export const testPluginText = <Catalog extends CatalogShape>(
	pluginId: string,
	builder: LocalMessageBuilder<Catalog>,
	catalog: CompiledCatalog,
) => {
	const registry = catalogRegistry(
		[{ catalog, locale: "en", namespace: pluginId }],
		testKernelRegistry,
	);
	return pluginText((message) => format(registry, "en", message), pluginId, builder);
};

/** An English catalog for `namespace` whose messages are the given plain texts. */
export const testCatalog = (
	namespace: string,
	texts: Readonly<Record<string, string>>,
): PluginBridgeCatalog => ({
	namespace,
	locale: "en",
	catalog: Object.fromEntries(
		Object.entries(texts).map(([key, value]): [string, CompiledMessage] => [
			key,
			[{ value, type: 0 }],
		]),
	),
});

/** The bridge locale fields of an English host with only the kernel catalog, plus `catalogs`. */
export const testBridgeLocale = (
	catalogs: readonly PluginBridgeCatalog[] = [],
): Omit<PluginBridgeLocale, "type"> => ({
	dir: "ltr",
	locale: "en",
	pendingNamespaces: [],
	catalogs: [
		{ locale: "en", namespace: KERNEL_NAMESPACE, catalog: kernelSourceCatalog },
		...catalogs,
	],
});

export const routeLocation = (path: string, search = ""): PluginRouteLocation => ({
	path,
	search,
	kind: "route",
});

export const entityLocation = (
	entityId: string,
	entitySchemaSlug: string,
	search = "",
): PluginEntityLocation =>
	PluginEntityLocation.make({
		search,
		kind: "entity",
		entityId: EntityId.make(entityId),
		entitySchemaSlug: EntitySchemaSlug.make(entitySchemaSlug),
	});

export const pluginContributor = (options: {
	readonly name: string;
	readonly pluginId: string;
	readonly packageId: PluginPackageId;
}) =>
	ClientPageCodeContributor.make({
		kind: "plugin",
		packageId: options.packageId,
		contentHash: `${options.name}-source`,
		revisionId: `${options.name}-revision`,
		pluginId: PluginId.make(options.pluginId),
		installationId: `${options.name}-installation`,
	});

export const entityPageContext = (options: {
	readonly pluginId: string;
	readonly entityId: string;
	readonly exportName: string;
	readonly entitySchemaSlug: string;
	readonly params?: undefined | Record<string, string>;
	readonly settings?: undefined | Record<string, JsonValue>;
}): ClientPageContext =>
	ClientPageContext.make({
		view: null,
		contributors: [],
		dataSources: null,
		settings: options.settings ?? {},
		route: { params: options.params ?? {} },
		renderer: { kind: "plugin", pluginId: options.pluginId, exportName: options.exportName },
		target: {
			kind: "entity",
			entitySchemaPluginId: options.pluginId,
			entityId: EntityId.make(options.entityId),
			entitySchemaSlug: EntitySchemaSlug.make(options.entitySchemaSlug),
		},
	});

export const savedViewPageContext = (options: {
	readonly savedViewId: string;
	readonly rendererName: string;
	readonly dataSources: RyotQLDocument;
	readonly settings: Record<string, JsonValue>;
	readonly view?: undefined | { readonly name: string; readonly icon: string };
}): ClientPageContext =>
	ClientPageContext.make({
		contributors: [],
		route: { params: {} },
		settings: options.settings,
		dataSources: options.dataSources,
		renderer: { kind: "kernel", name: options.rendererName },
		view: options.view ?? { icon: "library", name: "All Records" },
		target: { kind: "saved-view", reference: { kind: "kernel", slug: options.savedViewId } },
	});

export const kernelEntityPageContext = (options: {
	readonly entityId: string;
	readonly rendererName: string;
	readonly entitySchemaSlug: string;
	readonly settings?: undefined | Record<string, JsonValue>;
}): ClientPageContext =>
	ClientPageContext.make({
		view: null,
		contributors: [],
		dataSources: null,
		route: { params: {} },
		settings: options.settings ?? {},
		renderer: { kind: "kernel", name: options.rendererName },
		target: {
			kind: "entity",
			entitySchemaPluginId: null,
			entityId: EntityId.make(options.entityId),
			entitySchemaSlug: EntitySchemaSlug.make(options.entitySchemaSlug),
		},
	});

const mounted: Array<{ dispose: () => void }> = [];

export const disposePluginBridges = () => {
	while (mounted.length > 0) {
		mounted.pop()?.dispose();
	}
};

export const startTestPluginBridge = (
	start: (offer: (port: MessagePort) => void) => { readonly dispose: () => void },
	metadata: ClientCompositionMetadata = compositionMetadata,
) => {
	for (const [id, value] of [
		[CLIENT_COMPOSITION_METADATA_ELEMENT_ID, metadata],
		[CLIENT_BRIDGE_NONCE_ELEMENT_ID, "test-frame-nonce"],
	] as const) {
		const element = document.createElement("script");
		element.type = "application/json";
		element.id = id;
		element.textContent = JSON.stringify(value);
		const previous = document.getElementById(id);
		if (previous) {
			previous.replaceWith(element);
		} else {
			document.head.append(element);
		}
	}
	let port: undefined | MessagePort;
	const bootstrap = start((offered) => {
		port = offered;
	});
	if (!port) {
		bootstrap.dispose();
		throw new Error("The SDK did not offer a bridge port");
	}
	const hostPort = port;
	hostPort.addEventListener(
		"message",
		(event) => {
			event.stopImmediatePropagation();
			const proof = decodeBootstrapProof(event.data);
			if (
				Result.isFailure(proof) ||
				proof.success.nonce !== "test-frame-nonce" ||
				proof.success.composition.hash !== metadata.hash
			) {
				bootstrap.dispose();
				hostPort.close();
				throw new Error("The SDK offered a port for a different document");
			}
		},
		{ once: true },
	);
	return {
		port: hostPort,
		dispose: () => {
			bootstrap.dispose();
			hostPort.close();
		},
	};
};

/**
 * Boots `component` the way the kernel does: embedded composition metadata, a `MessagePort` bridge
 * handshake, and an optional first location. Everything below the bridge — the route resolver,
 * `PluginRouter`, `usePluginLocation`, `useRyotQuery`, `PluginScreenFrame` — stays real, so tests
 * assert on the messages the page actually puts on the port.
 */
export const mountPluginPage = (
	component: ComponentType,
	options: {
		readonly page?: undefined | ClientPageContext;
		readonly entitlements?: undefined | Entitlements;
		readonly location?: undefined | PluginLogicalLocation;
		/** Answers every account request once either part of the account is given. */
		readonly userPreferences?: undefined | PluginUserPreferences;
		readonly queryExecution?: undefined | (() => QueryExecution);
		readonly catalogs?: undefined | readonly PluginBridgeCatalog[];
		readonly bootstrap?: undefined | ReturnType<typeof createClientBootstrap>;
		readonly analyticsSections?: undefined | readonly AnalyticsSectionRegistration[];
		readonly entityPresentations?: undefined | readonly EntityPresentationRegistration[];
		readonly onClientMessage?: undefined | ((message: PluginBridgeClientMessage) => void);
	} = {},
) => {
	document.body.innerHTML = `<div id="${CLIENT_PAGE_ROOT_ELEMENT_ID}"></div>`;
	const runtime = options.bootstrap ?? createClientBootstrap(makeRyotPluginRuntime);
	const { port, dispose } = startTestPluginBridge((offer) =>
		runtime.bootstrapClientPage(
			component,
			{
				...(options.entityPresentations === undefined
					? {}
					: { entityPresentations: options.entityPresentations }),
				...(options.analyticsSections === undefined
					? {}
					: { analyticsSections: options.analyticsSections }),
			},
			offer,
		),
	);
	const messages: unknown[] = [];
	port.addEventListener("message", ({ data }) => {
		messages.push(data);
		const decoded = decodeClientMessage(data);
		if (Result.isSuccess(decoded)) {
			if (
				decoded.success.type === "account-request" &&
				(options.userPreferences !== undefined || options.entitlements !== undefined)
			) {
				port.postMessage({
					outcome: "success",
					type: "account-result",
					requestId: decoded.success.requestId,
					account: {
						entitlements: options.entitlements ?? ["pro"],
						preferences: options.userPreferences ?? {
							weekStart: 1,
							timeZone: UTC,
							ratingScale: "hundred",
						},
					},
				} satisfies PluginBridgeHostMessage);
			}
			options.onClientMessage?.(decoded.success);
		}
	});
	port.start();
	port.postMessage({
		...testBridgeLocale(options.catalogs),
		mode: "light",
		safeAreaTop: 0,
		safeAreaBottom: 0,
		page: options.page,
		sessionId: "test-session",
		documentKey: "test-document",
		format: compositionMetadata.format,
		compositionHash: compositionMetadata.hash,
		apiVersion: compositionMetadata.apiVersion,
		bridgeVersion: compositionMetadata.bridgeVersion,
		compilerVersion: compositionMetadata.compilerVersion,
	});

	const send = (message: PluginBridgeHostMessage) => port.postMessage(message);
	const navigate = (
		location: PluginLogicalLocation,
		overrides: Partial<Omit<PluginBridgeLocation, "type" | "location">> = {},
	) =>
		send({
			index: 0,
			key: "k0",
			compact: false,
			edgeBack: false,
			type: "location",
			leading: "drawer",
			...overrides,
			location,
		});
	// `PluginBridgeReady` is not a member of the client union, so the handshake message drops out
	// here by design; `messages` keeps every raw payload for tests that need it.
	const clientMessages = () =>
		messages
			.map((message) => decodeClientMessage(message))
			.filter(Result.isSuccess)
			.map((decoded) => decoded.success);
	const clientMessagesOfType = <TType extends PluginBridgeClientMessage["type"]>(type: TType) =>
		clientMessages().filter(
			(message): message is Extract<PluginBridgeClientMessage, { readonly type: TType }> =>
				message.type === type,
		);

	const page = {
		send,
		messages,
		navigate,
		clientMessages,
		assetCancels: () => clientMessagesOfType("asset-cancel"),
		assetRequests: () => clientMessagesOfType("asset-request"),
		container: document.getElementById(CLIENT_PAGE_ROOT_ELEMENT_ID),
		calendarSourceVisibilityRequests: () =>
			clientMessagesOfType("calendar-source-visibility-request"),
		replyAssets: (requestId: string, outcome: PluginAssetOutcome) =>
			send({ ...outcome, requestId, type: "asset-result" }),
		replyCalendarSourceVisibility: (
			requestId: string,
			outcome: PluginCalendarSourceVisibilityOutcome,
		) => send({ ...outcome, requestId, type: "calendar-source-visibility-result" }),
		dispose: () => {
			const index = mounted.indexOf(page);
			if (index >= 0) {
				mounted.splice(index, 1);
			}
			dispose();
			document.head.innerHTML = "";
			document.body.innerHTML = "";
		},
		replyQuery: (requestId: string, outcome: PluginRyotQLOutcome) => {
			const execution = options.queryExecution?.();
			if (outcome.outcome === "success" && "data" in outcome.response && execution !== undefined) {
				send({
					...outcome,
					requestId,
					type: "ryotql-result",
					response: { execution, ...outcome.response },
				});
			} else {
				send({ ...outcome, requestId, type: "ryotql-result" });
			}
		},
		queryRequests: (queryKey?: string) =>
			clientMessagesOfType("ryotql-request").filter(
				(
					request,
				): request is Extract<
					PluginBridgeClientMessage,
					{ readonly action: "execute"; readonly type: "ryotql-request" }
				> => {
					if (request.action !== "execute") {
						return false;
					}
					if (queryKey === undefined) {
						return true;
					}
					const source = request.request.source;
					if (source.kind === "inline" && source.query === undefined) {
						return queryKey in source.document.queries;
					}
					return source.query === queryKey;
				},
			),
	};
	mounted.push(page);
	if (options.location !== undefined) {
		navigate(options.location);
	}
	return page;
};
