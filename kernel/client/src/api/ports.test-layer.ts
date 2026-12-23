import {
	type ContractClient,
	type ContractRequest,
	type ContractSuccess,
	makeContractClient,
} from "@ryot-io/contract/client";
import { Effect, Layer, Stream } from "effect";
import { HttpClient } from "effect/http";

import { AccountApi } from "#/api/account";
import { AdminApi, AdminApiError } from "#/api/admin";
import { AuthenticatedApi, AuthenticatedApiError } from "#/api/authenticated";
import { BackupsApi } from "#/api/backups";
import { CollectionsApi } from "#/api/collections";
import { ImportsApi } from "#/api/imports";
import { LiveUpdatesApi } from "#/api/live-updates";
import type { ServerOrigin } from "#/api/origin";
import { PluginsApi } from "#/api/plugins";
import { PublicApi } from "#/api/public";
import { RyotQLApi } from "#/api/ryotql";
import type { ApiScope } from "#/api/scope";
import { UploadsApi } from "#/api/uploads";
import { Uploads } from "#/modules/assets/uploads";
import { FileDownloads } from "#/modules/downloads/file";
import { EntityWatchService } from "#/modules/entity-watches/service";
import { ExternalLinks } from "#/modules/external-links/service";
import { PluginManagementService } from "#/modules/plugins/management/service";

// @effect-diagnostics-next-line lazyEffect:off -- Fills service method slots of any arity
export const unused = () => Effect.die("not used");

export type AuthenticatedApiOverrides = EndpointOverrides<ApiScope, AuthenticatedApiError>;

type EndpointOverrides<Scope, Error> = {
	[Group in keyof ContractClient]?: {
		[Endpoint in keyof ContractClient[Group]]?: (
			scope: Scope,
			request: ContractRequest<Group, Endpoint>,
		) => Effect.Effect<ContractSuccess<Group, Endpoint>, Error>;
	};
};

const defaultEndpoints = {
	assistant: { providerMetadata: () => Effect.succeed(null) },
	releaseNotes: { unseen: () => Effect.succeed({ releases: [] }) },
	applications: {
		pagePreference: () => Effect.succeed(null),
		journal: () => Effect.succeed({ recent: [] }),
		appDirectory: () =>
			Effect.succeed({
				apps: [
					{
						revision: 0,
						start: "home",
						id: "personal",
						isDefault: true,
						readOnly: false,
						name: "Personal",
						theme: "inherit",
					},
				],
			}),
	},
} satisfies AuthenticatedApiOverrides;

const readProperty = (target: unknown, key: PropertyKey): unknown =>
	typeof target === "object" && target !== null
		? Object.getOwnPropertyDescriptor(target, key)?.value
		: undefined;

const bindTestEndpoints = <Scope, Error>(
	client: ContractClient,
	scope: Scope,
	overrides: EndpointOverrides<Scope, Error>,
	defaults?: AuthenticatedApiOverrides,
): ContractClient =>
	new Proxy(client, {
		get: (target, group) => {
			const endpoints = readProperty(target, group);
			if (typeof endpoints !== "object" || endpoints === null) {
				return endpoints;
			}
			const groupOverrides = readProperty(overrides, group);
			const groupDefaults = readProperty(defaults, group);
			return new Proxy(endpoints, {
				get: (_endpoints, endpoint) => {
					const handler =
						readProperty(groupOverrides, endpoint) ?? readProperty(groupDefaults, endpoint);
					if (typeof handler === "function") {
						return (request: unknown): unknown =>
							Reflect.apply(handler, undefined, [scope, request]);
					}
					return () => Effect.die(`Unexpected test endpoint ${String(group)}.${String(endpoint)}`);
				},
			});
		},
	});

const stubHttp = Layer.succeed(
	HttpClient.HttpClient,
	HttpClient.make((request) => Effect.die(`Unexpected test HTTP request ${request.url}`)),
);

export const makeAuthenticatedApiStub = (overrides: AuthenticatedApiOverrides = {}) =>
	Layer.effect(
		AuthenticatedApi,
		Effect.map(makeContractClient("https://unused.example"), (client) => ({
			authorization: unused,
			run: (scope, program) =>
				Effect.suspend(() =>
					program(bindTestEndpoints(client, scope, overrides, defaultEndpoints)),
				).pipe(
					Effect.mapError((cause) =>
						cause instanceof AuthenticatedApiError ? cause : new AuthenticatedApiError({ cause }),
					),
				),
		})),
	).pipe(Layer.provide(stubHttp));

export const makeAdminApiStub = (
	overrides: EndpointOverrides<{ token: string; origin: ServerOrigin }, AdminApiError> = {},
) =>
	Layer.effect(
		AdminApi,
		Effect.map(makeContractClient("https://unused.example"), (client) => ({
			download: unused,
			run: (origin, token, program) =>
				Effect.suspend(() => program(bindTestEndpoints(client, { token, origin }, overrides))).pipe(
					Effect.mapError((cause) =>
						cause instanceof AdminApiError ? cause : new AdminApiError({ cause }),
					),
				),
		})),
	).pipe(Layer.provide(stubHttp));

export const makeLiveUpdatesApi = (overrides: Partial<LiveUpdatesApi["Service"]> = {}) =>
	Layer.succeed(LiveUpdatesApi, { events: unused, populate: unused, ...overrides });

export const makePublicApi = (overrides: Partial<PublicApi["Service"]> = {}) =>
	Layer.succeed(PublicApi, {
		checkHealth: unused,
		getSystemConfig: unused,
		getServerCompatibility: unused,
		...overrides,
	});

export const makeEntityWatchService = (overrides: Partial<EntityWatchService["Service"]> = {}) =>
	Layer.succeed(EntityWatchService, {
		refresh: () => {},
		reconnect: () => {},
		acquire: () => () => {},
		derivedDataUpdates: () => Stream.empty,
		watch: () => ({ update: () => {}, dispose: () => {} }),
		...overrides,
	});

export const makeRyotQLApi = (overrides: Partial<RyotQLApi["Service"]> = {}) =>
	Layer.succeed(RyotQLApi, {
		execute: unused,
		describe: unused,
		executePlugin: unused,
		describePlugin: unused,
		...overrides,
	});

export const makeCollectionsApi = (overrides: Partial<CollectionsApi["Service"]> = {}) =>
	Layer.succeed(CollectionsApi, {
		create: unused,
		update: unused,
		delete: unused,
		createMembership: unused,
		deleteMembership: unused,
		reorderMembership: unused,
		...overrides,
	});

export const makeUploadsApi = (overrides: Partial<UploadsApi["Service"]> = {}) =>
	Layer.fresh(Uploads.layer).pipe(
		Layer.provideMerge(
			Layer.succeed(UploadsApi, {
				putBytes: unused,
				createIntent: unused,
				resolveDownloads: unused,
				...overrides,
			}),
		),
	);

export const makePluginsApi = (overrides: Partial<PluginsApi["Service"]> = {}) =>
	Layer.succeed(PluginsApi, {
		invoke: unused,
		capture: unused,
		saveCapture: unused,
		revisionClient: unused,
		saveUserSettings: unused,
		resetUserSettings: unused,
		messages: () => Effect.succeed({ catalogs: [] }),
		...overrides,
	});

export const makeImportsApi = (overrides: Partial<ImportsApi["Service"]> = {}) =>
	Layer.succeed(ImportsApi, {
		createRun: unused,
		cancelRun: unused,
		deleteRun: unused,
		downloadIssues: unused,
		...overrides,
	});

export const makeBackupsApi = (overrides: Partial<BackupsApi["Service"]> = {}) =>
	Layer.succeed(BackupsApi, {
		deleteRun: unused,
		createExport: unused,
		createRestore: unused,
		downloadArchive: unused,
		...overrides,
	});

export const makeAccountApi = (overrides: Partial<AccountApi["Service"]> = {}) =>
	Layer.succeed(AccountApi, {
		rename: unused,
		selfDeletion: unused,
		createApiKey: unused,
		revokeApiKey: unused,
		checkDeletion: unused,
		refreshAvatar: unused,
		updatePreferences: unused,
		revokeConnectedApp: unused,
		usage: () => Effect.succeed(null),
		initializeInterfaceLocale: unused,
		deletionProof: () => Effect.succeed(null),
		...overrides,
	});

export const KernelApiTestLayer = Layer.mergeAll(
	stubHttp,
	makeAuthenticatedApiStub(),
	Layer.succeed(FileDownloads, { download: unused }),
	Layer.succeed(PluginManagementService, { load: unused, inspect: unused, execute: unused }),
	Layer.succeed(ExternalLinks, {
		open: () => Effect.die("Unused external link"),
		outcome: () => Effect.die("Unused external link"),
	}),
	makeRyotQLApi(),
	makeCollectionsApi(),
	makeImportsApi(),
	makeBackupsApi(),
	makeUploadsApi(),
	makePluginsApi(),
	makeAccountApi(),
	makeLiveUpdatesApi(),
	makeEntityWatchService(),
);
