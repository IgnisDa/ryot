import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";
import type { Entitlements } from "@ryot-io/contract/schema/entitlement";
import { isJsonValue, type JsonValue } from "@ryot-io/contract/schema/json";
import type {
	PluginAccountOutcome,
	PluginUserSettingsOutcome,
	PluginUserSettingsRequest,
} from "@ryot-io/plugin-client-contract";
import { initialSchemaFormValues } from "@ryot-io/plugin-ui-sdk/schema-form";
import { pluginInstallationUserSettingsRecipe } from "@ryot-io/ryotql-recipes/plugin-user-settings";
import { Effect, Result } from "effect";

import { type AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import { type ApiScope, apiScopeKey } from "#/api/scope";
import { loadAccount } from "#/modules/settings/account";

import { hasPluginContributor, invalidRequest } from "./plugin-contributor";

const transport = { outcome: "failure", reason: "transport" } as const;

const isCurrentScope = (scope: ApiScope, currentScope: () => ApiScope | undefined) => {
	const current = currentScope();
	return current !== undefined && apiScopeKey(current) === apiScopeKey(scope);
};

export const accountOutcome = (input: {
	readonly scope: ApiScope;
	readonly api: AuthenticatedApi["Service"];
	readonly currentScope: () => ApiScope | undefined;
	readonly entitlements: Effect.Effect<Entitlements>;
}): Effect.Effect<PluginAccountOutcome> =>
	Effect.gen(function* () {
		if (!isCurrentScope(input.scope, input.currentScope)) {
			return invalidRequest;
		}
		const account = yield* Effect.result(loadAccount(input));
		if (!isCurrentScope(input.scope, input.currentScope)) {
			return invalidRequest;
		}
		return Result.isFailure(account)
			? transport
			: ({ outcome: "success", account: account.success } as const);
	});

export const pluginUserSettingsOutcome = (input: {
	readonly scope: ApiScope;
	readonly api: AuthenticatedApi["Service"];
	readonly request: PluginUserSettingsRequest;
	readonly currentScope: () => ApiScope | undefined;
	readonly contributors: PreparedClientPage["identity"]["contributors"];
}): Effect.Effect<PluginUserSettingsOutcome> =>
	Effect.gen(function* () {
		const isCurrent = () => isCurrentScope(input.scope, input.currentScope);
		if (!isCurrent()) {
			return invalidRequest;
		}
		if (!hasPluginContributor(input.contributors, input.request.pluginId)) {
			return invalidRequest;
		}
		const recipe = pluginInstallationUserSettingsRecipe;
		const response = yield* Effect.result(
			bindAuthenticatedGroup(input.api, "ryotql")(input.scope, (group) =>
				group.execute({
					payload: {
						arguments: { pluginId: input.request.pluginId },
						source: { kind: "inline", document: recipe.document },
					},
				}),
			),
		);
		if (!isCurrent()) {
			return invalidRequest;
		}
		if (Result.isFailure(response)) {
			return transport;
		}
		const decoded = recipe.decode(response.success);
		if (Result.isFailure(decoded)) {
			return transport;
		}
		const row = decoded.success;
		if (!row?.settingsSchema) {
			return { settings: {}, outcome: "success" } as const;
		}
		const settings: Record<string, JsonValue> = Object.fromEntries(
			Object.entries(initialSchemaFormValues(row.settingsSchema, undefined, row.settings)).filter(
				(entry): entry is [string, JsonValue] => isJsonValue(entry[1]),
			),
		);
		return { settings, outcome: "success" } as const;
	});
