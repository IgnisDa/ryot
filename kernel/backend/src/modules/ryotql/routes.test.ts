import { expect } from "bun:test";

import { AuthMiddleware, DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
import type { AccessClass } from "@ryot-io/contract/oauth";
import { PluginId, PluginPackageId, UserId } from "@ryot-io/contract/schema/brands";
import { entitlementRequired, type Entitlements } from "@ryot-io/contract/schema/entitlement";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { column, field, rows, table } from "@ryot-io/ryotql";
import { reportingParameterFields } from "@ryot-io/ryotql-recipes/reporting-parameters";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Ref } from "effect";
import { HttpClientRequest, HttpRouter, HttpServer } from "effect/http";
import { HttpApiMiddleware, HttpApiTest } from "effect/http-api";

import { makeAuthMiddleware } from "#modules/accounts/auth/service";
import { CollectionsRepository } from "#modules/collections/repository";
import { DefinitionCatalog } from "#modules/definitions/catalog";
import { DefinitionRepository } from "#modules/definitions/repository";
import { SavedViewsRepository } from "#modules/saved-views/repository";
import { mapDatabaseErrors } from "#platform/db/errors";
import { dieOnSessionState } from "#platform/db/session";
import { entitlementsLayer } from "#platform/entitlements.test-support";
import { HmacSigner } from "#platform/storage/hmac-signer";
import { fakeDatabaseSession, makeAppConfigLayer } from "#testing/effect";
import { rejectingOtherMiddleware } from "#testing/route-middleware";

import { unavailableComputedQueriesLayer } from "./computed.test-support";
import { RyotQLEngine } from "./engine";
import { RyotQLRoutesLive } from "./routes";
import { RyotQLService } from "./service";
import { RyotQLSources } from "./sources";

const user = {
	image: null,
	name: "User",
	id: UserId.make("user-1"),
	email: "user@example.com",
	accountUserId: UserId.make("user-1"),
	preferences: {
		weekStart: null,
		interfaceLocale: null,
		contentLanguage: null,
		reportingTimeZone: UTC,
		disableIntegrations: false,
		ratingScale: "hundred" as const,
	},
};

type CredentialKind = "oauth" | "api-key";

const client = HttpApiTest.groups(RyotHttpApi, ["ryotql"]);

const credential = (accessClass: AccessClass, kind: CredentialKind) => ({
	user,
	authorization: {
		accessClass,
		userId: user.id,
		writeAccess: "unattended" as const,
		credential:
			kind === "oauth"
				? { clientId: "ryot-web", kind: "oauth" as const }
				: { keyId: "key-1", kind: "api-key" as const },
	},
});

class RouteCredentials extends Context.Service<
	RouteCredentials,
	{
		readonly authenticated: Effect.Effect<ReadonlyArray<string>>;
		readonly sendAs: (kind: CredentialKind, accessClass: AccessClass) => Effect.Effect<void>;
	}
>()("@ryot-io/kernel-backend/modules/ryotql/routes.test/RouteCredentials") {}

const routesLayer = (entitlements: Entitlements) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const authenticated = yield* Ref.make<ReadonlyArray<string>>([]);
			const sent = yield* Ref.make<{ kind: CredentialKind; accessClass: AccessClass }>({
				kind: "oauth",
				accessClass: "standard",
			});
			const record = (entry: string) => Ref.update(authenticated, (all) => [...all, entry]);
			const emptySelection = Object.assign(Effect.succeed([]), { limit: () => Effect.succeed([]) });
			const db = {
				execute: () => Effect.succeed([]),
				select: () => ({ from: () => ({ where: () => emptySelection }) }),
			};
			const database = fakeDatabaseSession(db, {
				transaction: (work) => mapDatabaseErrors(dieOnSessionState(work)),
			});
			const auth = makeAuthMiddleware(
				{
					apiKeyUser: (key) =>
						record(`api-key:${key}`).pipe(
							Effect.andThen(
								key === ""
									? Effect.fail(
											new AuthUnauthorized({ reason: { code: "authentication-required" } }),
										)
									: Effect.succeed(credential(key === "demo" ? "demo" : "standard", "api-key")),
							),
						),
					oauthUser: (token) =>
						record(`oauth:${token}`).pipe(
							Effect.andThen(
								token === ""
									? Effect.fail(
											new AuthUnauthorized({ reason: { code: "authentication-required" } }),
										)
									: Effect.succeed(credential(token === "demo" ? "demo" : "standard", "oauth")),
							),
						),
				},
				{ isActive: () => Effect.succeed(false) },
			);
			const serviceLayer: Layer.Layer<RyotQLService> = Layer.effect(
				RyotQLService,
				RyotQLService.make,
			).pipe(
				Layer.provide(unavailableComputedQueriesLayer),
				Layer.provide(Layer.effect(RyotQLEngine, RyotQLEngine.make)),
				Layer.provide(entitlementsLayer(entitlements)),
				Layer.provide(HmacSigner.layer),
				Layer.provide(
					Layer.effect(RyotQLSources, RyotQLSources.make).pipe(
						Layer.provide(SavedViewsRepository.layer),
						Layer.provide(CollectionsRepository.layer),
						Layer.provide(DefinitionRepository.layer),
					),
				),
				Layer.provide(
					Layer.mock(DefinitionCatalog)({
						userPlugins: () => Effect.succeed([]),
						queryRevision: () =>
							Effect.succeed({ revisionId: "changed", pluginId: PluginId.make("plugin") }),
						forUser: (userId) =>
							Effect.succeed({
								userId,
								folds: [],
								plugins: [],
								savedViews: [],
								eventSchemas: [],
								entitySchemas: [],
								signalSchemas: [],
								importSources: [],
								calendarSources: [],
								relationshipSchemas: [],
								integrationProviders: [],
							}),
						declaredQuery: (_userId, _reference, query) =>
							Effect.succeed(
								query === "missing"
									? null
									: {
											revisionId: "revision",
											pluginId: PluginId.make("plugin"),
											query: {
												kind: "document",
												entitlement: "pro",
												document: {
													queries: { items: rows(table("entity", "entity"), { fields: [] }) },
												},
											},
										},
							),
					}),
				),
				Layer.provide(database),
				Layer.provide(makeAppConfigLayer()),
			);
			return Layer.mergeAll(
				RyotQLRoutesLive,
				HttpServer.layerServices,
				rejectingOtherMiddleware,
				HttpApiMiddleware.layerClient(AuthMiddleware, ({ next, request }) =>
					Effect.flatMap(Ref.get(sent), ({ kind, accessClass }) =>
						next(
							kind === "oauth"
								? HttpClientRequest.bearerToken(request, accessClass)
								: HttpClientRequest.setHeader(request, "x-api-key", accessClass),
						),
					),
				),
				Layer.succeed(RouteCredentials, {
					authenticated: Ref.get(authenticated),
					sendAs: (kind, accessClass) => Ref.set(sent, { kind, accessClass }),
				}),
			).pipe(
				Layer.provideMerge(serviceLayer),
				HttpRouter.provideRequest(serviceLayer),
				Layer.provideMerge(Layer.succeed(AuthMiddleware, auth)),
			);
		}),
	);

layer(routesLayer(["pro"]).pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect(
		"returns a typed 403 for protected demo RyotQL reads over OAuth and API key",
		() => {
			const backup = table("backupRun", "backup");
			const integration = table("integration", "integration");
			const accountTable = table("user", "user");
			const connection = table("oauthConnection", "connection");
			return Effect.gen(function* () {
				const credentials = yield* RouteCredentials;
				for (const kind of ["oauth", "api-key"] as const) {
					yield* credentials.sendAs(kind, "demo");
					const api = yield* client;
					for (const document of [
						{
							queries: {
								status: rows(accountTable, {
									fields: [field("status", column(accountTable, "twoFactorStatus"))],
								}),
							},
						},
						{
							queries: {
								status: rows(connection, {
									fields: [field("status", column(connection, "status"))],
								}),
							},
						},
						{ queries: { runs: rows(backup, { fields: [field("id", column(backup, "id"))] }) } },
						{
							queries: {
								integrations: rows(integration, {
									fields: [field("token", column(integration, "webhookToken"))],
								}),
							},
						},
					]) {
						const error = yield* Effect.flip(
							api.ryotql.execute({ payload: { source: { document, kind: "inline" } } }),
						);
						expect((yield* credentials.authenticated).at(-1)).toBe(
							kind === "oauth" ? "oauth:demo" : "api-key:demo",
						);
						expect(error).toBeInstanceOf(DemoOperationProtected);
						expect(error).toMatchObject({ reason: { code: "demo-operation-protected" } });
					}
				}
			});
		},
		testTimeout,
	);
});

layer(routesLayer(["pro"]).pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect(
		"allows safe demo reads while preserving plugin-audience denial and standard reads",
		() => {
			const backup = table("backupRun", "backup");
			const integration = table("integration", "integration");
			return Effect.gen(function* () {
				const credentials = yield* RouteCredentials;
				const summary = {
					queries: {
						integrations: rows(integration, {
							fields: [field("name", column(integration, "name"))],
						}),
					},
				};
				for (const accessClass of ["standard", "demo"] as const) {
					yield* credentials.sendAs("oauth", accessClass);
					const api = yield* client;
					const result = yield* api.ryotql.execute({
						payload: { source: { kind: "inline", document: summary } },
					});
					expect(result.data["integrations"]).toMatchObject({ items: [], type: "rows" });
					const error = yield* Effect.flip(
						api.ryotql.executePlugin({
							payload: {
								source: {
									kind: "inline",
									document: { queries: { runs: rows(backup, { fields: [] }) } },
								},
							},
						}),
					);
					expect(error).toBeInstanceOf(RyotQLBadRequest);
				}
				yield* credentials.sendAs("api-key", "standard");
				const standardApi = yield* client;
				const standard = yield* standardApi.ryotql.execute({
					payload: {
						source: {
							kind: "inline",
							document: {
								queries: { runs: rows(backup, { fields: [field("id", column(backup, "id"))] }) },
							},
						},
					},
				});
				expect(standard.data["runs"]).toMatchObject({ items: [], type: "rows" });
			});
		},
		testTimeout,
	);
});

layer(routesLayer(["pro"]).pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect("runs a remembered document by fingerprint and refuses one it never received", () =>
		Effect.gen(function* () {
			const entity = table("entity", "entity");
			const credentials = yield* RouteCredentials;
			yield* credentials.sendAs("oauth", "standard");
			const api = yield* client;
			const document = {
				queries: { items: rows(entity, { fields: [field("name", column(entity, "name"))] }) },
			};
			const run = (payload: Parameters<typeof api.ryotql.executePlugin>[0]["payload"]) =>
				api.ryotql.executePlugin({ payload });
			const remembered = (fingerprint: string) =>
				run({ source: { fingerprint, kind: "remembered" } });
			const fingerprint = "0123456789abcdef".repeat(2);
			yield* run({ remember: fingerprint, source: { document, kind: "inline" } });
			expect((yield* remembered(fingerprint)).data["items"]).toMatchObject({ type: "rows" });
			expect(yield* Effect.flip(remembered("f".repeat(32)))).toEqual(
				new RyotQLBadRequest({ reason: { code: "document-not-remembered" } }),
			);
		}),
	);
});

layer(routesLayer(["pro"]).pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect("rejects a revision change after admitting a declared query", () =>
		Effect.gen(function* () {
			const api = yield* client;
			const source = {
				kind: "plugin",
				scope: "system",
				query: "recommendations",
				packageId: PluginPackageId.make("test/example"),
			} as const;
			for (const failure of [
				yield* Effect.flip(api.ryotql.execute({ payload: { source } })),
				yield* Effect.flip(api.ryotql.describe({ payload: { source } })),
			]) {
				expect(failure).toEqual(
					new RyotQLBadRequest({ reason: { kind: "plugin", code: "source-unavailable" } }),
				);
			}
		}),
	);
});

layer(routesLayer([]).pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect(
		"requires Pro for programmable inline documents, declared Pro queries, filters and ranges",
		() => {
			const integration = table("integration", "integration");
			const document = {
				queries: {
					integrations: rows(integration, { fields: [field("name", column(integration, "name"))] }),
				},
			};
			const reporting = { fields: reportingParameterFields };
			return Effect.gen(function* () {
				const credentials = yield* RouteCredentials;
				yield* credentials.sendAs("oauth", "standard");
				const firstParty = yield* client;
				const result = yield* firstParty.ryotql.execute({
					payload: { source: { document, kind: "inline" } },
				});
				expect(result.data["integrations"]).toMatchObject({ items: [], type: "rows" });
				const freeRange = yield* firstParty.ryotql.execute({
					payload: {
						arguments: { range: "rolling-30" },
						source: { kind: "inline", document: { ...document, parameters: reporting } },
					},
				});
				expect(freeRange.data["integrations"]).toMatchObject({ items: [], type: "rows" });

				yield* credentials.sendAs("api-key", "standard");
				const programmable = yield* client;
				const payload = { source: { document, kind: "inline" as const } };
				const declared = {
					source: {
						kind: "plugin" as const,
						scope: "system" as const,
						query: "recommendations",
						packageId: PluginPackageId.make("test/example"),
					},
				};
				for (const failure of [
					yield* Effect.flip(programmable.ryotql.execute({ payload })),
					yield* Effect.flip(programmable.ryotql.executePlugin({ payload })),
					yield* Effect.flip(programmable.ryotql.describe({ payload })),
					yield* Effect.flip(firstParty.ryotql.executePlugin({ payload: declared })),
					yield* Effect.flip(
						firstParty.ryotql.execute({
							payload: {
								...payload,
								filter: {
									type: "and",
									filters: [
										{ value: "a", field: "name", operator: "contains" },
										{ value: "b", field: "name", operator: "contains" },
									],
								},
							},
						}),
					),
					yield* Effect.flip(
						firstParty.ryotql.execute({
							payload: {
								arguments: { range: "rolling-90" },
								source: { kind: "inline", document: { ...document, parameters: reporting } },
							},
						}),
					),
				]) {
					expect(failure).toEqual(entitlementRequired("pro"));
				}
			});
		},
		testTimeout,
	);
});
