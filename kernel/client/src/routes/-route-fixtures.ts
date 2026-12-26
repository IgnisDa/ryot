import type { ApplicationArrangement } from "@ryot-io/contract/modules/applications/schemas";
import type {
	ClientCompositionDocument,
	PreparedClientPage,
} from "@ryot-io/contract/modules/pages/schemas";
import {
	EntitySchemaSlug,
	PluginId,
	PluginPackageId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import type { Entitlements } from "@ryot-io/contract/schema/entitlement";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { catalog as sourceCatalog } from "@ryot-io/kernel-messages/locales/en";
import {
	CLIENT_API_VERSION,
	CLIENT_ARTIFACT_FORMAT,
	CLIENT_BRIDGE_PROTOCOL_VERSION,
	CLIENT_COMPILER_VERSION,
	type PluginBridgeCatalog,
} from "@ryot-io/plugin-client-contract";
import { testCatalog } from "@ryot-io/plugin-client-sdk/testing";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import type { UserSettingsResult } from "@ryot-io/ryotql-recipes/user-settings";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render } from "@testing-library/react";
import { Effect, Layer, ManagedRuntime } from "effect";
import { createElement } from "react";

import { ServerOrigin } from "#/api/origin";
import {
	type AuthenticatedApiOverrides,
	KernelApiTestLayer,
	makeAdminApiStub,
	makeAuthenticatedApiStub,
} from "#/api/ports.test-layer";
import { PublicApi } from "#/api/public";
import { ManagedAssetsService } from "#/modules/assets/managed-assets";
import { HostedAuthService } from "#/modules/auth/hosted-service";
import { OAuthLauncher } from "#/modules/auth/oauth-launcher";
import { OAuthStorage } from "#/modules/auth/oauth-storage";
import { RuntimeOAuthClientService } from "#/modules/auth/runtime-client";
import { AuthService, type SettledAuthSession } from "#/modules/auth/service";
import { OAuthTokenService } from "#/modules/auth/token-service";
import { makeOAuthTokenServiceStub } from "#/modules/auth/token-service.test-layer";
import { noopDevicePlatform } from "#/modules/device/platform.test-layer";
import { DevicePlatform, DeviceService } from "#/modules/device/service";
import { createI18nStore, type I18nStore } from "#/modules/i18n/store";
import { ImportsService } from "#/modules/imports/service";
import { InstanceAdminImpersonationService } from "#/modules/instance-admin/impersonation";
import { InstanceAdminService } from "#/modules/instance-admin/service";
import {
	InstanceAdminSessionService,
	makeInstanceAdminSessionService,
} from "#/modules/instance-admin/session";
import { OAuthConnectService } from "#/modules/integrations/oauth-connect";
import { makeOAuthReturnCapture, OAuthReturnCapture } from "#/modules/integrations/oauth-return";
import { IntegrationsService } from "#/modules/integrations/service";
import { unsupportedIosLiveActivityPlatform } from "#/modules/ios-live-activities/platform.test-layer";
import { IosLiveActivitiesService } from "#/modules/ios-live-activities/service";
import { createBackInterceptors } from "#/modules/navigation/back-interceptors";
import { DeepLinkClaims } from "#/modules/navigation/deep-link";
import { NotificationChannelsService } from "#/modules/notifications/service";
import { pluginBridgeServicesTestLayer } from "#/modules/pages/bridge/services.test-layer";
import { ClientPageFreshness } from "#/modules/pages/preparation/freshness";
import { makePluginCatalogEventsTestLayer } from "#/modules/plugins/catalog/events.test-layer";
import { makePluginCatalog } from "#/modules/plugins/catalog/service.test-layer";
import { ProviderAddService } from "#/modules/provider-add/service";
import { LocalNetwork } from "#/modules/server/local-network";
import { ServerService } from "#/modules/server/service";
import { SetupChanges } from "#/modules/setup-changes/service";
import type { ThemeStore } from "#/modules/theme/store";
import { PhotoImages } from "#/modules/trackers/photo-service";
import { ClientStorage } from "#/persistence/storage";
import { makeClientStorage, makeClientStorageStub } from "#/persistence/storage.test-layer";
import { getRouter } from "#/router";

export const server = ServerOrigin.make("https://ryot.example");

export const theme: ThemeStore = {
	destroy: () => undefined,
	setOverride: () => undefined,
	getPreference: () => "system",
	setPreference: () => undefined,
	subscribe: () => () => undefined,
	getSnapshot: () => ({ resolvedMode: "light" }),
};

const i18n: I18nStore = createI18nStore({
	sourceCatalog,
	deviceLocales: [],
	run: (effect) => Effect.runSync(effect),
	load: () => Effect.succeed(sourceCatalog),
});

export const pluginMessages = (...extra: readonly PluginBridgeCatalog[]) => ({
	messages: () =>
		Effect.succeed({
			catalogs: [
				testCatalog("plugin-1", { "plugin.name": "Fixture", "entry.logged": "Logged entry 1" }),
				...extra,
			].map(({ catalog, namespace }) => ({ catalog, namespace })),
		}),
});

export const catalog: PluginClientCatalog = [
	{
		sortOrder: 0,
		icon: "puzzle",
		scope: "system",
		health: "ready",
		isHidden: false,
		dataAllowed: true,
		gettingStarted: [],
		createRoutes: null,
		hasRootRoute: false,
		assistantStarters: null,
		contentHash: "source-hash",
		activationId: "activation-1",
		installationId: "installation-1",
		pluginId: PluginId.make("plugin-1"),
		packageId: PluginPackageId.make("test/plugin-1"),
		name: { key: "plugin.name", namespace: "plugin-1" },
	},
];

export const DeviceRouteStubs = Layer.mergeAll(
	Layer.succeed(LocalNetwork, {
		request: Effect.succeed(true),
		needsPermission: () => Effect.succeed(false),
	}),
	PhotoImages.layer,
	IosLiveActivitiesService.layer.pipe(Layer.provide(unsupportedIosLiveActivityPlatform)),
	DeviceService.layer.pipe(
		Layer.provide(makeClientStorage()),
		Layer.provide(Layer.succeed(DevicePlatform, noopDevicePlatform)),
	),
);

export const arrangement: typeof ApplicationArrangement.Type = {
	revision: 3,
	selection: null,
	applicationId: "application-1",
	active: ["overview:installation-1", "view:fixture-view", "collection:collection-1"],
	catalog: [
		{
			search: [],
			icon: "puzzle",
			kind: "overview",
			slug: "plugin-1",
			href: "/p/test/plugin-1",
			key: "overview:installation-1",
			installationId: "installation-1",
			packageId: PluginPackageId.make("test/plugin-1"),
			name: { key: "plugin.name", namespace: "plugin-1" },
		},
		{
			search: [],
			icon: "list",
			kind: "view",
			name: "Fixture View",
			slug: "fixture-view",
			key: "view:fixture-view",
			installationId: "installation-1",
			href: "/v/p/test/plugin-1/fixture-view",
			packageId: PluginPackageId.make("test/plugin-1"),
		},
		{
			search: [],
			packageId: null,
			icon: "layers-3",
			kind: "collection",
			installationId: null,
			slug: "collection-1",
			href: "/e/collection-1",
			name: "Fixture Collection",
			key: "collection:collection-1",
		},
		{
			search: [],
			kind: "view",
			packageId: null,
			icon: "bookmark",
			slug: "global-view",
			name: "Global View",
			installationId: null,
			key: "view:global-view",
			href: "/v/k/global-view",
		},
	],
};

export const authenticated = {
	status: "authenticated",
	accessClass: "standard",
	user: { image: null, id: "user-1", name: "Test User", email: "user@ryot.example" },
} as const satisfies SettledAuthSession;

export const unauthenticated = { status: "missing" } as const;

export const userSettings: UserSettingsResult = {
	image: null,
	name: "Test User",
	timeZoneAssumed: false,
	id: UserId.make("user-1"),
	email: "user@ryot.example",
	gettingStartedDismissed: true,
	preferences: {
		weekStart: null,
		interfaceLocale: "en",
		contentLanguage: null,
		reportingTimeZone: UTC,
		ratingScale: "hundred",
		disableIntegrations: false,
	},
};

export const makeAuthStub = (
	overrides: Partial<AuthService["Service"]> = {},
	session: SettledAuthSession = authenticated,
) =>
	Layer.succeed(AuthService, {
		changeServer: () => Effect.void,
		clearSession: () => Effect.void,
		signOut: () => Effect.succeed(false),
		settledSession: () => Effect.succeed(session),
		session: () => ({ getSnapshot: () => session, subscribe: () => () => undefined }),
		...overrides,
	});

export const ServerStub = Layer.succeed(ServerService, {
	connect: () => Effect.void,
	selected: Effect.succeed(server),
	forgetCompatibility: Effect.void,
	compatibility: () => Effect.succeed({ code: "compatible" }),
});

const OAuthConnectionRouteStubs = Layer.mergeAll(
	DeepLinkClaims.layer,
	Layer.succeed(OAuthConnectService, { connect: () => Effect.die("not used") }),
	Layer.sync(OAuthReturnCapture, () => makeOAuthReturnCapture(() => undefined)),
);

export const makeOAuthRouteStubs = (
	tokenOverrides: Partial<OAuthTokenService["Service"]> = {},
	hostedOverrides: Partial<HostedAuthService["Service"]> = {},
	runtimeOverrides: Partial<RuntimeOAuthClientService["Service"]> = {},
	launcherOverrides: Partial<OAuthLauncher["Service"]> = {},
) =>
	Layer.mergeAll(
		OAuthConnectionRouteStubs,
		Layer.succeed(HostedAuthService, {
			signOutHosted: Effect.void,
			resetPassword: () => Effect.void,
			signInWithOidc: () => Effect.void,
			verifyTwoFactor: () => Effect.void,
			addPasskey: Effect.die("not used"),
			cancelPasskeyAutofill: Effect.void,
			acceptInvitation: () => Effect.void,
			listPasskeys: Effect.die("not used"),
			twoFactorSession: Effect.die("not used"),
			submitConsent: () => Effect.die("not used"),
			deletePasskey: () => Effect.die("not used"),
			renamePasskey: () => Effect.die("not used"),
			hostedSessionExists: Effect.die("not used"),
			consentDetails: () => Effect.die("not used"),
			enableTwoFactor: () => Effect.die("not used"),
			continueAfterInitialization: () => Effect.void,
			disableTwoFactor: () => Effect.die("not used"),
			confirmTwoFactor: () => Effect.die("not used"),
			signInWithPasskey: () => Effect.die("not used"),
			redeemImpersonation: () => Effect.die("not used"),
			openHostedManagement: () => Effect.die("not used"),
			regenerateBackupCodes: () => Effect.die("not used"),
			signInDemo: Effect.succeed({ mode: "demo" } as const),
			freshOAuthQuery: (oauthQuery) => Effect.succeed(oauthQuery),
			initializationStatus: Effect.succeed({ status: "ready" } as const),
			submitCredentials: () => Effect.succeed({ _tag: "Authenticated" } as const),
			...hostedOverrides,
		}),
		Layer.succeed(OAuthStorage, {
			setPending: () => Effect.void,
			setTokenSet: () => Effect.void,
			clearPending: () => Effect.void,
			removePending: () => Effect.void,
			removeTokenSet: () => Effect.void,
			getPending: () => Effect.succeed(null),
			takePending: () => Effect.succeed(null),
			getTokenSet: () => Effect.succeed(null),
		}),
		Layer.succeed(RuntimeOAuthClientService, {
			isNative: false,
			forServer: (origin) =>
				Effect.succeed({
					clientId: "ryot-web",
					nativeApplicationId: null,
					callbackUri: `${origin}/auth/callback`,
					logoutUri: `${origin}/auth/logout/callback`,
				}),
			forImpersonation: (origin) =>
				Effect.succeed({
					nativeApplicationId: null,
					clientId: "ryot-impersonation-web",
					callbackUri: `${origin}/auth/callback`,
					logoutUri: `${origin}/auth/logout/callback`,
				}),
			...runtimeOverrides,
		}),
		Layer.succeed(OAuthTokenService, makeOAuthTokenServiceStub(tokenOverrides)),
		Layer.succeed(OAuthLauncher, {
			launch: () => Effect.void,
			prepareImpersonation: () =>
				Effect.succeed({
					codeChallenge: "challenge",
					authorizationUrl: `${server}/api/auth/oauth2/authorize`,
					client: {
						nativeApplicationId: null,
						clientId: "ryot-impersonation-web",
						callbackUri: `${server}/auth/callback`,
						logoutUri: `${server}/auth/logout/callback`,
					},
					pending: {
						createdAt: 1,
						state: "state",
						nonce: "nonce",
						destination: "/",
						serverOrigin: server,
						codeVerifier: "verifier",
						clientId: "ryot-impersonation-web",
						redirectUri: `${server}/auth/callback`,
					},
				}),
			prepare: () =>
				Effect.succeed({
					_tag: "Ready",
					plan: {
						codeChallenge: "challenge",
						authorizationUrl: `${server}/api/auth/oauth2/authorize`,
						client: {
							clientId: "ryot-web",
							nativeApplicationId: null,
							callbackUri: `${server}/auth/callback`,
							logoutUri: `${server}/auth/logout/callback`,
						},
						pending: {
							createdAt: 1,
							state: "state",
							nonce: "nonce",
							destination: "/",
							clientId: "ryot-web",
							serverOrigin: server,
							codeVerifier: "verifier",
							redirectUri: `${server}/auth/callback`,
						},
					},
				} as const),
			...launcherOverrides,
		}),
	);

export const OAuthRouteStubs = makeOAuthRouteStubs();

const InstanceAdminSessionStub = Layer.succeed(
	InstanceAdminSessionService,
	makeInstanceAdminSessionService(() => "session-fixture"),
);
const adminApiStub = makeAdminApiStub();

export const InstanceAdminRouteStubs = Layer.mergeAll(
	InstanceAdminSessionStub,
	adminApiStub,
	InstanceAdminService.layer.pipe(
		Layer.provide(InstanceAdminSessionStub),
		Layer.provide(adminApiStub),
	),
	Layer.succeed(InstanceAdminImpersonationService, {
		start: () =>
			Effect.succeed({ native: false, url: "https://ryot.example/oauth/impersonate#ticket=test" }),
	}),
);

export const ManagedAssetRouteStubs = Layer.succeed(ManagedAssetsService, {
	read: () => Effect.succeed([]),
	outcome: () => Effect.die("not used"),
});

export const makeImportsStub = (overrides: Partial<ImportsService["Service"]> = {}) =>
	Layer.succeed(ImportsService, {
		loadRun: () => Effect.die("not used"),
		loadRuns: () => Effect.die("not used"),
		...overrides,
	});

export const ImportsRouteStubs = makeImportsStub();

const makeIntegrationsStub = (overrides: Partial<IntegrationsService["Service"]> = {}) =>
	Layer.succeed(IntegrationsService, {
		loadRuns: () => Effect.die("not used"),
		loadProviders: () => Effect.die("not used"),
		loadIntegration: () => Effect.die("not used"),
		loadIntegrations: () => Effect.die("not used"),
		...overrides,
	});

export const IntegrationRouteStubs = makeIntegrationsStub();

const makeNotificationChannelsStub = (
	overrides: Partial<NotificationChannelsService["Service"]> = {},
) =>
	Layer.succeed(NotificationChannelsService, {
		loadChannels: () => Effect.die("not used"),
		...overrides,
	});

export const NotificationChannelRouteStubs = makeNotificationChannelsStub();

export const makeProviderAddStub = (overrides: Partial<ProviderAddService["Service"]> = {}) =>
	Layer.succeed(ProviderAddService, {
		search: () => Effect.die("not used"),
		loadSchema: () => Effect.succeed(null),
		pollImport: () => Effect.die("not used"),
		startImport: () => Effect.die("not used"),
		createEntity: () => Effect.die("not used"),
		loadEntities: () => Effect.die("not used"),
		loadProviders: () => Effect.die("not used"),
		loadEntityLinks: () => Effect.die("not used"),
		loadMaterialized: () => Effect.die("not used"),
		loadSearchOptions: () => Effect.die("not used"),
		...overrides,
	});

export const ProviderAddRouteStubs = makeProviderAddStub();

export const preparePluginPage = (
	target: Extract<
		PreparedClientPage["identity"]["target"],
		{ readonly kind: "entity" | "plugin-route" }
	>,
): PreparedClientPage => {
	const pluginId = PluginId.make("plugin-1");
	const packageId = PluginPackageId.make("test/plugin-1");
	const contributors: PreparedClientPage["identity"]["contributors"] = [
		{
			pluginId,
			packageId,
			kind: "plugin",
			revisionId: "revision",
			contentHash: "source-hash",
			installationId: "installation-1",
		},
	];
	const operationTargets = [
		{ pluginId, packageId, contentHash: "source-hash", installationId: "installation-1" },
	];
	return {
		composition: {
			hash: "composition-hash",
			format: CLIENT_ARTIFACT_FORMAT,
			apiVersion: CLIENT_API_VERSION,
			compilerVersion: CLIENT_COMPILER_VERSION,
			bridgeVersion: CLIENT_BRIDGE_PROTOCOL_VERSION,
		},
		identity: {
			target,
			pluginId,
			contributors,
			operationTargets,
			exportName: "page",
			kind: "plugin-page",
			contentHash: "source-hash",
			installationId: "installation-1",
			compositionKey: "composition-key-1",
			compositionHash: "composition-hash",
		},
		context: {
			view: null,
			contributors,
			settings: {},
			route: { params: {} },
			target:
				target.kind === "entity"
					? {
							...target,
							entitySchemaPluginId: "plugin-1",
							entitySchemaSlug: EntitySchemaSlug.make("item"),
						}
					: target,
			renderer: {
				kind: "plugin",
				exportName: "page",
				pluginId:
					target.kind === "plugin-route"
						? PluginId.make(target.packageId.replace("test/", ""))
						: pluginId,
			},
		},
	};
};

export const clientCompositionDocument = (
	hash: string,
	title = "Fixture",
): ClientCompositionDocument => ({
	title,
	preloads: [],
	stylesheets: [],
	modulepreloads: [],
	importMap: { imports: {} },
	bootstrap: `/api/page-bundles/${"a".repeat(64)}/public/bootstrap.js`,
	descriptor: {
		sections: null,
		application: "page",
		automaticRegistry: [],
		entry: { binding: "default", specifier: "@ryot-io/kernel-renderers/fixture" },
	},
	metadata: {
		hash,
		format: CLIENT_ARTIFACT_FORMAT,
		apiVersion: CLIENT_API_VERSION,
		compilerVersion: CLIENT_COMPILER_VERSION,
		bridgeVersion: CLIENT_BRIDGE_PROTOCOL_VERSION,
	},
});

const pageEndpoints = {
	checkFreshness: () => Effect.succeed({ current: true }),
	document: (_scope, request) =>
		Effect.succeed(clientCompositionDocument(request.payload.identity.compositionHash)),
	prepare: (_scope, { payload: { target } }) => {
		if (target.kind === "home") {
			return Effect.never;
		}
		return target.kind === "saved-view" || target.kind === "plugin-draft"
			? Effect.die("not used")
			: Effect.succeed(preparePluginPage(target));
	},
} satisfies AuthenticatedApiOverrides["pages"];

export const makeRouteApiStubs = (overrides: AuthenticatedApiOverrides = {}) =>
	Layer.merge(
		makeAuthenticatedApiStub({
			...overrides,
			pages: { ...pageEndpoints, ...overrides.pages },
			applications: { arrangement: () => Effect.succeed(arrangement), ...overrides.applications },
		}),
		SetupChanges.layer,
	);

export const RouteApiStubs = makeRouteApiStubs();

export const ClientPageSessionsRouteStubs = Layer.succeed(ClientPageFreshness, {
	check: () => Effect.succeed(true),
});

export const makeStorageStub = (): ClientStorage["Service"] =>
	makeClientStorageStub({ getServerSelection: Effect.succeed(server) });

export const StorageStubLayer = Layer.sync(ClientStorage, makeStorageStub);

export const systemConfig = (
	frontendOrigin: string,
	auth: { readonly oidcEnabled: boolean; readonly localAuthDisabled: boolean },
	entitlements: Entitlements = [],
) => ({
	entitlements,
	frontendOrigin,
	version: "v1.0.0",
	minimumClientVersion: "1.0.0-0",
	deployment: "self-hosted" as const,
	notifications: { smtpEnabled: false },
	auth: { ...auth, signupAllowed: true },
	fileStorage: {
		temporaryUploadProvider: "local" as const,
		preferredPermanentUploadProvider: "local" as const,
	},
});

export const makePublicApiStub = (entitlements: Entitlements = [], localAuthDisabled = false) =>
	Layer.succeed(PublicApi, {
		checkHealth: () => Effect.void,
		getServerCompatibility: () => Effect.die("not used"),
		getSystemConfig: () =>
			Effect.succeed(
				systemConfig(
					window.location.origin,
					{ localAuthDisabled, oidcEnabled: false },
					entitlements,
				),
			),
	});

const stubMatchMedia = (isDesktop: boolean) => {
	const original = Object.getOwnPropertyDescriptor(window, "matchMedia");
	const legacyListeners = { addListener: () => undefined, removeListener: () => undefined };
	window.matchMedia = (query: string) => ({
		...legacyListeners,
		media: query,
		onchange: null,
		dispatchEvent: () => false,
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
		matches: isDesktop && query === "(min-width: 768px)",
	});
	return () => {
		if (original) {
			Object.defineProperty(window, "matchMedia", original);
		} else {
			Reflect.deleteProperty(window, "matchMedia");
		}
	};
};

export const stubDesktopMatchMedia = () => stubMatchMedia(true);

export const stubCompactMatchMedia = () => stubMatchMedia(false);

export const desktop = <A, E, R>(test: () => Effect.Effect<A, E, R>) => {
	const restore = stubDesktopMatchMedia();
	return Effect.suspend(test).pipe(Effect.ensuring(Effect.sync(restore)));
};

export const compact = <A, E, R>(test: () => Effect.Effect<A, E, R>) => {
	const restore = stubCompactMatchMedia();
	return Effect.suspend(test).pipe(Effect.ensuring(Effect.sync(restore)));
};

export const signedOAuthQuery =
	"client_id=registered-app&scope=ryot%3Aapi&redirect_uri=https%3A%2F%2Fclient.example%2Fcallback&ba_param=scope&ba_param=client_id&ba_param=redirect_uri&state=two%20words%2fpath%2Bplus+space&ba_param=state&ba_param=ba_param&sig=signed%2bvalue&exp=123";

export const mountRoute = <Services>(
	entry: string | readonly string[],
	options: {
		readonly pendingMs?: number;
		readonly oauth?: typeof OAuthRouteStubs;
		readonly overrides?: Layer.Layer<Services>;
		readonly storage?: ClientStorage["Service"];
	} = {},
) => {
	const events = makePluginCatalogEventsTestLayer();
	const runtime = ManagedRuntime.make(
		Layer.mergeAll(
			ProviderAddRouteStubs,
			ImportsRouteStubs,
			IntegrationRouteStubs,
			NotificationChannelRouteStubs,
			makeAuthStub(),
			InstanceAdminRouteStubs,
			ServerStub,
			ManagedAssetRouteStubs,
			makePublicApiStub(),
			makePluginCatalog(catalog),
			DeviceRouteStubs,
			pluginBridgeServicesTestLayer,
			events.layer,
			KernelApiTestLayer,
			RouteApiStubs,
			ClientPageSessionsRouteStubs,
			options.overrides ?? Layer.empty,
		).pipe(
			Layer.provideMerge(options.oauth ?? OAuthRouteStubs),
			Layer.provideMerge(
				options.storage ? Layer.succeed(ClientStorage, options.storage) : StorageStubLayer,
			),
		),
	);
	const router = getRouter(
		{ i18n, theme, runtime, backInterceptors: createBackInterceptors() },
		createMemoryHistory({ initialEntries: typeof entry === "string" ? [entry] : [...entry] }),
	);
	if (options.pendingMs !== undefined) {
		router.update({
			...router.options,
			defaultPendingMinMs: 0,
			defaultPendingMs: options.pendingMs,
		});
	}
	return { ...render(createElement(RouterProvider, { router })), router, events, runtime };
};
