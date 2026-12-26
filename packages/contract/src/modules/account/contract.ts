import { LocaleTag } from "@ryot-io/i18n/locale";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";

import { AuthMiddleware } from "../../auth-middleware";
import { BadRequest } from "../../errors";
import { LogRouteTemplate, MutationPolicy } from "../../http-annotations";
import { ApiKeyId, ConnectedAppId, UserId } from "../../schema/brands";
import { UserPreferencesPatch } from "../../schema/user-preferences";
import {
	AccountName,
	ChangePasswordBody,
	ChangePasswordState,
	CreateApiKeyBody,
	CreatedApiKey,
} from "./schemas";
import { UsageKind, UsageScreen } from "./usage";

export const avatarPath = (seed: string) => `/api/avatars/${seed}`;

export const AvatarsGroup = HttpApiGroup.make("avatars")
	.annotate(OpenApi.Description, "Serves generated profile pictures.")
	.add(
		HttpApiEndpoint.get("image", "/avatars/:seed", {
			params: { seed: Schema.String.check(Schema.isUUID()) },
		})
			.annotate(LogRouteTemplate, true)
			.annotate(OpenApi.Description, "Serves the picture drawn from one seed. It never changes."),
	);

export const usageCountries =
	"AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(
		" ",
	);
const country = Schema.NullOr(
	Schema.String.check(Schema.makeFilter((value) => usageCountries.includes(value))),
);
const dimension = Schema.String.check(Schema.isMaxLength(160));
const usageSignal = Schema.Union([
	Schema.Struct({
		action: Schema.Literals([
			"active",
			"backup",
			"search-empty",
			"follow-up-used",
			"follow-up-ignored",
			"first-steps-finished",
			"first-steps-dismissed",
		]),
	}),
	Schema.Struct({
		screen: UsageScreen,
		action: Schema.Literal("screen"),
		packageId: Schema.optional(dimension),
	}),
	Schema.Struct({
		service: dimension,
		action: Schema.Literals(["import", "integration-create", "integration-update"]),
	}),
]);
const usageCommand = Schema.Union([
	Schema.Struct({ kind: Schema.Literal("status") }),
	Schema.Struct({
		country,
		allowed: Schema.Boolean,
		destination: Schema.String,
		kind: Schema.Literal("choose"),
	}),
	Schema.Struct({
		release: dimension,
		signal: usageSignal,
		destination: Schema.String,
		kind: Schema.Literal("signal"),
		platform: Schema.Literals(["web", "ios", "android"]),
	}),
]);
export const AccountDeletionGroup = HttpApiGroup.make("accountDeletion")
	.annotate(OpenApi.Description, "Confirm remote account deletion after sign-out.")
	.add(
		HttpApiEndpoint.post("check", "/account/deletion/check", {
			success: Schema.Boolean,
			payload: Schema.Struct({
				userId: UserId,
				proof: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{43}$/)),
			}),
		}).annotate(OpenApi.Description, "Check a device proof for completed account deletion."),
	);

export const AccountGroup = HttpApiGroup.make("account")
	.annotate(OpenApi.Description, "Manage the current user's settings.")
	.add(
		HttpApiEndpoint.post("usage", "/account/usage", {
			payload: usageCommand,
			success: Schema.NullOr(
				Schema.Struct({
					country,
					/** Whether the account has used the app enough to be asked about sharing. */
					ask: Schema.Boolean,
					recipient: Schema.String,
					destination: Schema.String,
					kinds: Schema.Array(UsageKind),
					allowed: Schema.NullOr(Schema.Boolean),
				}),
			),
		}).annotate(
			OpenApi.Description,
			"Check or change analytics consent and contribute approved counts.",
		),
	)
	.add(
		HttpApiEndpoint.patch("rename", "/account/name", {
			payload: Schema.Struct({ name: AccountName }),
			success: Schema.Void.pipe(HttpApiSchema.status(204)),
		}).annotate(OpenApi.Description, "Change the current user's display name."),
	)
	.add(
		HttpApiEndpoint.post("changePassword", "/account/password", {
			payload: ChangePasswordBody,
			success: Schema.Struct({ state: ChangePasswordState }),
		}).annotate(
			OpenApi.Description,
			"Change the current user's password and sign out their other devices.",
		),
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
		HttpApiEndpoint.post("dismissGettingStarted", "/account/getting-started/dismiss", {
			success: Schema.Void.pipe(HttpApiSchema.status(204)),
		})
			.annotate(MutationPolicy, "demo-write")
			.annotate(OpenApi.Description, "Stop showing the current user the first steps on Home."),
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
		HttpApiEndpoint.get("deletionProof", "/account/deletion/proof", {
			success: Schema.NullOr(Schema.String),
		}).annotate(OpenApi.Description, "Allow this device to check for deletion after sign-out."),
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
