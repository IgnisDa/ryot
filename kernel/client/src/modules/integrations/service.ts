import { integrationWebhookUrl } from "@ryot-io/contract/modules/integrations/schemas";
import type {
	CreateIntegrationBody,
	UpdateIntegrationBody,
} from "@ryot-io/contract/modules/integrations/schemas";
import { IntegrationId } from "@ryot-io/contract/schema/brands";
import { isEntitled } from "@ryot-io/contract/schema/entitlement";
import { integrationImportRunsRecipe } from "@ryot-io/ryotql-recipes/import-runs";
import {
	type IntegrationProvidersPage,
	integrationProvidersRecipe,
} from "@ryot-io/ryotql-recipes/integration-providers";
import {
	type IntegrationDetail,
	integrationRecipe,
	integrationsRecipe,
	selfPausedIntegrationsRecipe,
} from "@ryot-io/ryotql-recipes/integrations";
import { readAllPages } from "@ryot-io/ryotql/paging";
import { Context, Effect, Layer, Option, Schema } from "effect";

import { PublicApi } from "#/api/public";
import type { KernelRyotClient } from "#/api/ryot-client";
import type { ApiScope } from "#/api/scope";
import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
	runHostGroup,
} from "#/host-services";
import { loadEntitlements } from "#/modules/entitlements/service";

const INTEGRATIONS_PAGE_SIZE = 20;
const INTEGRATION_RUNS_PAGE_SIZE = 10;

export type IntegrationProviderItem = { readonly isCreatable: boolean } & Omit<
	IntegrationProvidersPage["items"][number],
	"id"
>;

export type IntegrationClientDetail = {
	readonly webhookUrl?: string;
	readonly serverAddress?: string;
} & Omit<IntegrationDetail extends Option.Option<infer Row> ? Row : never, "webhookToken">;

type IntegrationsClient = Pick<KernelRyotClient, "data">;

class IntegrationsLoadError extends Schema.TaggedError<
	IntegrationsLoadError,
	{ readonly brand: unique symbol }
>()("IntegrationsLoadError", { cause: Schema.Unknown, stage: Schema.Literals(["list", "runs"]) }) {}

export class IntegrationsService extends Context.Service<IntegrationsService>()(
	"@ryot-io/kernel-client/modules/integrations/service/IntegrationsService",
	{
		make: Effect.gen(function* () {
			const publicApi = yield* PublicApi;
			const loadIntegrations = Effect.fn("IntegrationsService.loadIntegrations")(function* (
				client: IntegrationsClient,
				after: string | undefined,
			) {
				return yield* client.data
					.query(
						integrationsRecipe,
						{},
						{ pages: { integrations: { after, limit: INTEGRATIONS_PAGE_SIZE } } },
					)
					.pipe(Effect.mapError((cause) => new IntegrationsLoadError({ cause, stage: "list" })));
			});
			const loadRuns = Effect.fn("IntegrationsService.loadRuns")(function* (
				client: IntegrationsClient,
				input: { readonly integrationId: string; readonly after: string | undefined },
			) {
				return yield* client.data
					.query(
						integrationImportRunsRecipe,
						{ integrationId: input.integrationId },
						{ pages: { importRuns: { after: input.after, limit: INTEGRATION_RUNS_PAGE_SIZE } } },
					)
					.pipe(Effect.mapError((cause) => new IntegrationsLoadError({ cause, stage: "runs" })));
			});

			const loadProviders = Effect.fn("IntegrationsService.loadProviders")(function* (
				client: IntegrationsClient,
				serverUrl: ApiScope["serverUrl"],
			) {
				const entitlements = yield* loadEntitlements(serverUrl).pipe(
					Effect.provideService(PublicApi, publicApi),
				);
				const { items } = yield* readAllPages((after) =>
					client.data.query(integrationProvidersRecipe, {}, { pages: { providers: { after } } }),
				).pipe(Effect.mapError((cause) => new IntegrationsLoadError({ cause, stage: "list" })));
				return items.map(({ id: _id, ...provider }): IntegrationProviderItem =>
					Object.assign(provider, {
						isCreatable: provider.hasScript && isEntitled(entitlements, provider.entitlement),
					}),
				);
			});
			const loadIntegration = Effect.fn("IntegrationsService.loadIntegration")(function* (
				client: IntegrationsClient,
				serverUrl: ApiScope["serverUrl"],
				id: string,
			) {
				const result = yield* client.data
					.query(integrationRecipe, { id })
					.pipe(Effect.mapError((cause) => new IntegrationsLoadError({ cause, stage: "list" })));
				if (Option.isNone(result)) {
					return Option.none();
				}
				const { webhookToken, ...integration } = result.value;
				if (webhookToken === null && integration.lot !== "browser") {
					return Option.some(integration);
				}
				const config = yield* publicApi.getSystemConfig(serverUrl);
				if (webhookToken === null) {
					return Option.some({ ...integration, serverAddress: config.frontendOrigin });
				}
				return Option.some({
					...integration,
					webhookUrl: integrationWebhookUrl(config.frontendOrigin, webhookToken),
				});
			});

			return { loadRuns, loadProviders, loadIntegration, loadIntegrations };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}

export const getIntegration = Effect.fnUntraced(function* (
	client: IntegrationsClient,
	serverUrl: ApiScope["serverUrl"],
	integrationId: string,
) {
	const service = yield* IntegrationsService;
	return yield* service.loadIntegration(client, serverUrl, integrationId);
});

export const integrationsQuery = defineKernelQuery(
	({ input, client, hostServices }: KernelOperationContext<string | undefined>) =>
		hostServices.runtime.runSync(IntegrationsService).loadIntegrations(client, input),
);

export const integrationRunsQuery = defineKernelQuery(
	({
		input,
		client,
		hostServices,
	}: KernelOperationContext<{
		readonly integrationId: string;
		readonly after: string | undefined;
	}>) => hostServices.runtime.runSync(IntegrationsService).loadRuns(client, input),
);

export const integrationProvidersQuery = defineKernelQuery(({ client, hostServices }) =>
	hostServices.runtime
		.runSync(IntegrationsService)
		.loadProviders(client, hostServices.scope.serverUrl)
		.pipe(
			Effect.mapError((cause) =>
				cause instanceof IntegrationsLoadError
					? cause
					: new IntegrationsLoadError({ cause, stage: "list" }),
			),
		),
);

export const integrationDetailQuery = defineKernelQuery(
	({ input, client, hostServices }: KernelOperationContext<string>) =>
		hostServices.runtime
			.runSync(IntegrationsService)
			.loadIntegration(client, hostServices.scope.serverUrl, input)
			.pipe(
				Effect.mapBoth({
					onSuccess: Option.getOrUndefined,
					onFailure: (cause) =>
						cause instanceof IntegrationsLoadError
							? cause
							: new IntegrationsLoadError({ cause, stage: "list" }),
				}),
			),
);

export const selfPausedIntegrationsQuery = defineKernelQuery(
	({ client }) => client.data.query(selfPausedIntegrationsRecipe, {}),
	{ cancelOnUnmount: true },
);

/** Saving restarts the failure count, so these stop counting as paused by Ryot. */
export const keepIntegrationsPausedMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<readonly IntegrationId[]>) =>
		runHostGroup(hostServices, "integrations", (group) =>
			Effect.forEach(
				input,
				(integrationId) =>
					group.update({ params: { integrationId }, payload: { isDisabled: true } }),
				{ discard: true },
			),
		).pipe(Effect.tap(() => client.mutationCompleted.refresh)),
);

export const syncIntegrationsMutation = defineKernelMutation(({ client, hostServices }) =>
	runHostGroup(hostServices, "integrations", (group) => group.sync()).pipe(
		Effect.tap(() => client.mutationCompleted.refresh),
	),
);

export const createIntegrationMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<CreateIntegrationBody>) =>
		runHostGroup(hostServices, "integrations", (group) => group.create({ payload: input })).pipe(
			Effect.tap(() => client.mutationCompleted.refresh),
		),
);

export const updateIntegrationMutation = defineKernelMutation(
	({
		input,
		client,
		hostServices,
	}: KernelOperationContext<{ readonly id: string; readonly payload: UpdateIntegrationBody }>) =>
		runHostGroup(hostServices, "integrations", (group) =>
			group.update({
				payload: input.payload,
				params: { integrationId: IntegrationId.make(input.id) },
			}),
		).pipe(Effect.tap(() => client.mutationCompleted.refresh)),
);

export const deleteIntegrationMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<string>) =>
		runHostGroup(hostServices, "integrations", (group) =>
			group.delete({ params: { integrationId: IntegrationId.make(input) } }),
		).pipe(Effect.tap(() => client.mutationCompleted.refresh)),
);
