import { LocaleTag } from "@ryot-io/i18n/locale";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";

import { AuthMiddleware } from "../../auth-middleware";
import { BadRequest } from "../../errors";
import { MutationPolicy } from "../../http-annotations";
import { ApiKeyId, ConnectedAppId } from "../../schema/brands";
import { UserPreferencesPatch } from "../../schema/user-preferences";
import { AccountName, CreateApiKeyBody, CreatedApiKey } from "./schemas";

export const AccountGroup = HttpApiGroup.make("account")
	.annotate(OpenApi.Description, "Manage the current user's settings.")
	.add(
		HttpApiEndpoint.patch("rename", "/account/name", {
			payload: Schema.Struct({ name: AccountName }),
			success: Schema.Void.pipe(HttpApiSchema.status(204)),
		}).annotate(OpenApi.Description, "Change the current user's display name."),
	)
	.add(
		HttpApiEndpoint.patch("updatePreferences", "/account/preferences", {
			payload: UserPreferencesPatch,
			error: BadRequest.pipe(HttpApiSchema.status(400)),
			success: Schema.Void.pipe(HttpApiSchema.status(204)),
		}).annotate(OpenApi.Description, "Update the current user's preferences."),
	)
	.add(
		HttpApiEndpoint.put("initializeInterfaceLocale", "/account/interface-locale", {
			payload: Schema.Struct({ locale: LocaleTag }),
			success: Schema.Void.pipe(HttpApiSchema.status(204)),
		}).annotate(OpenApi.Description, "Set the current user's interface locale if it is unset."),
	)
	.add(
		HttpApiEndpoint.post("refreshAvatar", "/account/avatar", {
			success: Schema.Void.pipe(HttpApiSchema.status(204)),
		})
			.annotate(MutationPolicy, "demo-write")
			.annotate(OpenApi.Description, "Generate a new profile avatar for the current user."),
	)
	.add(
		HttpApiEndpoint.post("createApiKey", "/account/api-keys", {
			payload: CreateApiKeyBody,
			success: CreatedApiKey.pipe(HttpApiSchema.status(201)),
		}).annotate(
			OpenApi.Description,
			"Create an API key for the current user. The key is returned only in this response.",
		),
	)
	.add(
		HttpApiEndpoint.delete("revokeApiKey", "/account/api-keys/:apiKeyId", {
			params: { apiKeyId: ApiKeyId },
			success: Schema.Void.pipe(HttpApiSchema.status(204)),
		}).annotate(OpenApi.Description, "Revoke one of the current user's API keys."),
	)
	.add(
		HttpApiEndpoint.delete("revokeConnectedApp", "/account/connected-apps/:connectedAppId", {
			params: { connectedAppId: ConnectedAppId },
			success: Schema.Void.pipe(HttpApiSchema.status(204)),
		}).annotate(
			OpenApi.Description,
			"Revoke an app's OAuth access to the current user's account, including its refresh tokens.",
		),
	)
	.add(
		HttpApiEndpoint.post("selfDeletion", "/account/deletion", {
			payload: Schema.Struct({ confirm: Schema.Boolean }),
			success: Schema.Union([
				Schema.Struct({
					state: Schema.Literals(["denied", "reauthenticate", "ready", "accepted"]),
				}),
				Schema.Struct({ ticket: Schema.String, state: Schema.Literal("cloud") }),
			]),
		}).annotate(OpenApi.Description, "Prepare or confirm deletion of the signed-in account."),
	)
	.middleware(AuthMiddleware);
