import { describe, expect } from "bun:test";

import { DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import type { ContractSuccess } from "@ryot-io/contract/client";
import {
	EntityEditorRefused,
	type EntityEditorSaveRequest,
} from "@ryot-io/contract/modules/entities/editor";
import type { PluginExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import {
	EntityId,
	EntitySchemaSlug,
	PluginId,
	SandboxProviderId,
} from "@ryot-io/contract/schema/brands";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createRyotClient } from "@ryot-io/plugin-client-sdk";
import { createTestRyotAdapter } from "@ryot-io/plugin-client-sdk/testing";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Ref } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { EntitiesApi } from "#/api/entities";
import { ServerOrigin } from "#/api/origin";
import { type AuthenticatedApiOverrides, makeAuthenticatedApiStub } from "#/api/ports.test-layer";
import type { ApiScope } from "#/api/scope";
import { demoProtectionMessage } from "#/modules/demo-protection";
import { ProviderAddService } from "#/modules/provider-add/service";

const ownerPluginId = PluginId.make("stable-plugin-id");
const entitySchemaSlug = EntitySchemaSlug.make("unit");
const providerId = SandboxProviderId.make("provider-1");
const relationshipSlug = "in-fixture-library";
const librarySchemaSlug = "fixture-library";
const scope: ApiScope = { userId: "user-1", serverUrl: ServerOrigin.make("https://ryot.example") };

type ContractCall = { readonly request: unknown; readonly method: EntityProvidersMethod };
type EntityProvidersMethod = keyof NonNullable<AuthenticatedApiOverrides["entityProviders"]>;

class FakeEntityProvidersApi extends Context.Service<
	FakeEntityProvidersApi,
	{ readonly calls: Effect.Effect<ReadonlyArray<ContractCall>> }
>()("@ryot-io/kernel-client/modules/provider-add/service.test/FakeEntityProvidersApi") {}

const createRequest: EntityEditorSaveRequest = {
	idempotencyKey: "create-1",
	submittedAt: "2026-10-19T00:00:00.000Z",
	submission: {
		name: "Item",
		action: "save",
		properties: {},
		relationships: [],
		target: { kind: "create" },
		entitySchema: { slug: entitySchemaSlug, owner: { kind: "plugin", pluginId: ownerPluginId } },
	},
};

const createFailures: unknown[] = [];

const entitiesApi = Layer.succeed(EntitiesApi, {
	requestEnrichment: () => Effect.die("unused"),
	saveEditor: () => {
		const failure = createFailures.shift();
		return failure === undefined
			? Effect.succeed({
					output: { kind: "saved" as const, entityId: EntityId.make("entity-created") },
				})
			: Effect.fail(new AuthenticatedApiError({ cause: failure }));
	},
});

const providerAddLayer = (offline = false) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const calls = yield* Ref.make<ReadonlyArray<ContractCall>>([]);
			const record =
				<M extends EntityProvidersMethod>(
					method: M,
					response: ContractSuccess<"entityProviders", M>,
				) =>
				(_scope: ApiScope, request: unknown) =>
					Ref.update(calls, (all) => [...all, { method, request }]).pipe(
						Effect.andThen(
							offline
								? Effect.fail(new AuthenticatedApiError({ cause: "offline" }))
								: Effect.succeed(response),
						),
					);
			return Layer.merge(
				ProviderAddService.layer.pipe(
					Layer.provide(entitiesApi),
					Layer.provide(
						makeAuthenticatedApiStub({
							entityProviders: {
								import: record("import", { jobId: "job-1" }),
								searchOptions: record("searchOptions", { schema: null }),
								getImportResult: record("getImportResult", { status: "running" }),
								search: record("search", {
									items: [],
									providerId,
									rootEntitySchemaSlug: entitySchemaSlug,
									providerName: { key: "provider.name", namespace: "plugin-1" },
								}),
							},
						}),
					),
				),
				Layer.succeed(FakeEntityProvidersApi, { calls: Ref.get(calls) }),
			);
		}),
	);

describe("ProviderAddService", () => {
	layer(providerAddLayer())((test) => {
		test.effect(
			"loads every provider selection across bounded native pages",
			() =>
				Effect.gen(function* () {
					const service = yield* ProviderAddService;
					const externalIds = [
						...Array.from({ length: 205 }, (_, index) => `ext-${index}`),
						"ext-0",
						"missing",
					];
					const rows = Array.from({ length: 207 }, (_, index) => ({
						externalId: `ext-${index % 205}`,
						entityId: EntityId.make(`entity-${index}`),
					}));
					const requests: PluginExecutionRequest[] = [];
					const client = createRyotClient(
						createTestRyotAdapter({
							query: (request) => {
								requests.push(request);
								if (request.source.kind !== "inline") {
									return Effect.die("Expected inline provider lookup");
								}
								const name = "links" in request.source.document.queries ? "links" : "materialized";
								const query = request.source.document.queries[name];
								expect(query.output).toMatchObject({ type: "rows", pagination: { limit: 100 } });
								const offset = Number(request.pages?.[name]?.after ?? 0);
								const items = rows.slice(offset, offset + 100);
								const hasMore = offset + 100 < rows.length;
								return Effect.succeed({
									data: {
										[name]: {
											items,
											type: "rows",
											pageInfo: {
												hasMore,
												limit: 100,
												nextCursor: hasMore ? String(offset + 100) : null,
											},
										},
									},
								});
							},
						}),
					);
					const links = yield* service.loadEntityLinks(client, {
						providerId,
						externalIds,
						entitySchemaSlug,
						relationshipSlug,
						librarySchemaSlug,
						reference: { kind: "local", pluginId: ownerPluginId },
					});
					const materialized = yield* service.loadMaterialized(client, {
						providerId,
						externalIds,
						schema: { slug: entitySchemaSlug, owner: { kind: "plugin", pluginId: ownerPluginId } },
					});
					expect(links).toEqual(rows);
					expect([...materialized]).toEqual(externalIds.slice(0, 205));
					expect(materialized.has("missing")).toBe(false);
					expect(requests).toHaveLength(6);
					for (const request of requests) {
						expect(request.arguments).toEqual({ providerId, externalIds });
					}
				}),
			testTimeout,
		);
	});

	layer(providerAddLayer())((test) => {
		test.effect(
			"creates through the editor endpoint and treats server refusals as final",
			() =>
				Effect.gen(function* () {
					const service = yield* ProviderAddService;
					createFailures.push(
						new DemoOperationProtected({ reason: { code: "demo-operation-protected" } }),
						new EntityEditorRefused({ reason: kernelMessage("error.internal.unexpected") }),
						"offline",
					);

					expect(yield* service.createEntity(scope, createRequest)).toEqual({
						kind: "invalid",
						reason: demoProtectionMessage,
					});
					expect(yield* service.createEntity(scope, createRequest)).toEqual({
						kind: "invalid",
						reason: kernelMessage("client.provider-add.create.refused"),
					});
					expect((yield* Effect.flip(service.createEntity(scope, createRequest))).stage).toBe(
						"create",
					);
					expect(yield* service.createEntity(scope, createRequest)).toEqual({
						kind: "saved",
						entityId: EntityId.make("entity-created"),
					});
				}),
			testTimeout,
		);
	});
});
