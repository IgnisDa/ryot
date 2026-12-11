import type { ContractRequest } from "@ryot-io/contract/client";
import { RyotClientError } from "@ryot-io/plugin-client-sdk";
import { createRyotHostMutation, createRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	type PluginUserSettingsPage,
	pluginUserSettingsRecipe,
} from "@ryot-io/ryotql-recipes/plugin-user-settings";
import { readAllPages } from "@ryot-io/ryotql/paging";
import { Effect } from "effect";

import type { AuthenticatedApiError } from "#/api/authenticated";
import { PluginsApi } from "#/api/plugins";
import type { KernelRyotClient } from "#/api/ryot-client";
import { KernelHostServices } from "#/host-services";

const PLUGIN_USER_SETTINGS_PAGE_SIZE = 100;

type PluginUserSetting = PluginUserSettingsPage["items"][number];
type SavePluginUserSettingsInput = {
	readonly installationId: string;
	readonly payload: ContractRequest<"plugins", "saveUserSettings">["payload"];
};

const loadPluginUserSettings = (client: Pick<KernelRyotClient, "data">) =>
	readAllPages((after) =>
		client.data.query(
			pluginUserSettingsRecipe,
			{},
			{ pages: { installations: { after, limit: PLUGIN_USER_SETTINGS_PAGE_SIZE } } },
		),
	).pipe(
		Effect.mapBoth({
			onSuccess: ({ items }) => items,
			onFailure: () => new RyotClientError({ reason: "transport" }),
		}),
	);

export const pluginUserSettingsQuery = createRyotQuery<void, readonly PluginUserSetting[]>(
	({ client }) => loadPluginUserSettings(client),
);

export const pluginUserSettingQuery = createRyotQuery<
	{ readonly installationId: string },
	undefined | PluginUserSetting
>(({ input, client }) =>
	Effect.map(loadPluginUserSettings(client), (settings) =>
		settings.find((setting) => setting.id === input.installationId),
	),
);

export const savePluginUserSettingsMutation = createRyotHostMutation<
	SavePluginUserSettingsInput,
	void,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(PluginsApi)
			.saveUserSettings(hostServices.scope, {
				payload: input.payload,
				params: { installationId: input.installationId },
			})
			.pipe(Effect.tap(() => client.mutationCompleted.refresh)),
	{ hostServices: KernelHostServices },
);

export const resetPluginUserSettingsMutation = createRyotHostMutation<
	string,
	void,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(PluginsApi)
			.resetUserSettings(hostServices.scope, { params: { installationId: input } })
			.pipe(Effect.tap(() => client.mutationCompleted.refresh)),
	{ hostServices: KernelHostServices },
);
