import type { ContractPayload } from "@ryot-app/contract/client";
import { apiKeysRecipe } from "@ryot-app/ryotql-recipes/api-keys";
import { connectedAppsRecipe } from "@ryot-app/ryotql-recipes/connected-apps";
import {
	passkeyCountRecipe,
	twoFactorStatusRecipe,
	userSettingsRecipe,
} from "@ryot-app/ryotql-recipes/user-settings";

import type { Client } from "./auth";
import { executeRyotQLRecipe } from "./ryotql";

type UpdateAccountPreferencesBody = ContractPayload<"account", "updatePreferences">;

export const getUserSettings = (client: Client) =>
	executeRyotQLRecipe(client, userSettingsRecipe, {});

export const refreshUserAvatar = (client: Client) => client.call((c) => c.account.refreshAvatar());

export const getTwoFactorStatus = (client: Client) =>
	executeRyotQLRecipe(client, twoFactorStatusRecipe, {});

export const getPasskeyCount = (client: Client) =>
	executeRyotQLRecipe(client, passkeyCountRecipe, {});

export const getApiKeys = (client: Client) => executeRyotQLRecipe(client, apiKeysRecipe, {});

export const getConnectedApps = (client: Client) =>
	executeRyotQLRecipe(client, connectedAppsRecipe, {});

export const updateUserSettingsPreferences = (
	client: Client,
	payload: UpdateAccountPreferencesBody,
) => client.call((c) => c.account.updatePreferences({ payload }));

export const setUserContentLanguage = (client: Client, contentLanguage: string) =>
	updateUserSettingsPreferences(client, { contentLanguage });
