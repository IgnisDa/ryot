import {
	type ContractClient,
	type ContractRequest,
	type ContractSuccess,
	makeContractClient,
} from "@ryot-io/contract/client";
import { Effect, Layer, Stream } from "effect";
import { HttpClient } from "effect/http";

import { AdminApi, AdminApiError } from "#/api/admin";
import { AuthenticatedApi, AuthenticatedApiError } from "#/api/authenticated";
import { LiveUpdatesApi } from "#/api/live-updates";
import type { ServerOrigin } from "#/api/origin";
import { PublicApi } from "#/api/public";
import type { ApiScope } from "#/api/scope";
import { makeUploads, Uploads } from "#/modules/assets/uploads";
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
	plugins: { messages: () => Effect.succeed({ catalogs: [] }) },
	releaseNotes: { unseen: () => Effect.succeed({ releases: [] }) },
	account: { usage: () => Effect.succeed(null), deletionProof: () => Effect.succeed(null) },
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

export const uploadsTestLayer = ({
	createIntent,
	putBytes = unused,
}: {
	readonly putBytes?: Parameters<typeof makeUploads>[1];
	readonly createIntent?: NonNullable<AuthenticatedApiOverrides["uploads"]>["createIntent"];
} = {}) =>
	Layer.effect(
		Uploads,
		Effect.map(AuthenticatedApi, (api) => makeUploads(api, putBytes)),
	).pipe(Layer.provide(makeAuthenticatedApiStub({ uploads: { createIntent } })));

export const KernelApiTestLayer = Layer.mergeAll(
	stubHttp,
	makeAuthenticatedApiStub(),
	uploadsTestLayer(),
	Layer.succeed(FileDownloads, { download: unused }),
	Layer.succeed(PluginManagementService, { load: unused, inspect: unused, execute: unused }),
	Layer.succeed(ExternalLinks, {
		open: () => Effect.die("Unused external link"),
		outcome: () => Effect.die("Unused external link"),
	}),
	makeLiveUpdatesApi(),
	makeEntityWatchService(),
);
