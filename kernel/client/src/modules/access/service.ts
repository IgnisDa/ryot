import type { ContractRequest } from "@ryot-io/contract/client";
import type { ApiKeyId, ConnectedAppId } from "@ryot-io/contract/schema/brands";
import { createRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { type ApiKeysPage, apiKeysRecipe } from "@ryot-io/ryotql-recipes/api-keys";
import {
	type ConnectedAppsPage,
	connectedAppsRecipe,
} from "@ryot-io/ryotql-recipes/connected-apps";
import { Effect } from "effect";

import { defineKernelMutation, type KernelOperationContext, runHostGroup } from "#/host-services";

const CREDENTIALS_PAGE_SIZE = 50;

export const apiKeysQuery = createRyotQuery<string | undefined, ApiKeysPage>(
	({ client, input: after }) =>
		client.data.query(
			apiKeysRecipe,
			{},
			{ pages: { keys: { after, limit: CREDENTIALS_PAGE_SIZE } } },
		),
	{ cancelOnUnmount: true },
);

export const connectedAppsQuery = createRyotQuery<string | undefined, ConnectedAppsPage>(
	({ client, input: after }) =>
		client.data.query(
			connectedAppsRecipe,
			{},
			{ pages: { apps: { after, limit: CREDENTIALS_PAGE_SIZE } } },
		),
	{ cancelOnUnmount: true },
);

export const createApiKeyMutation = defineKernelMutation(
	({
		input,
		client,
		hostServices,
	}: KernelOperationContext<ContractRequest<"account", "createApiKey">["payload"]>) =>
		runHostGroup(hostServices, "account", (group) => group.createApiKey({ payload: input })).pipe(
			Effect.tap(() => client.mutationCompleted.refresh),
		),
);

export const revokeApiKeyMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<ApiKeyId>) =>
		runHostGroup(hostServices, "account", (group) =>
			group.revokeApiKey({ params: { apiKeyId: input } }),
		).pipe(Effect.tap(() => client.mutationCompleted.refresh)),
);

export const revokeConnectedAppMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<ConnectedAppId>) =>
		runHostGroup(hostServices, "account", (group) =>
			group.revokeConnectedApp({ params: { connectedAppId: input } }),
		).pipe(Effect.tap(() => client.mutationCompleted.refresh)),
);
