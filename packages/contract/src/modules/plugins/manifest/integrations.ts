import { Result, Schema } from "effect";

import { Entitlement } from "../../../schema/entitlement";
import { strictStruct } from "../../../schema/utils";
import { browserSourceFields } from "../../browser-sources/schemas";
import { SourcePlan } from "../execution";
import { ManifestText } from "../manifest-text";
import { pluginManifestSlug, safePositiveInteger, sandboxManifestString } from "./primitives";
import { IntegrationSettingsSchema } from "./property-schemas";

const PluginIntegrationProviderFields = {
	name: ManifestText,
	slug: pluginManifestSlug,
	description: ManifestText,
	settingsSchema: IntegrationSettingsSchema,
};

const PluginBrowserSourceFields = {
	...browserSourceFields,
	/** The page recognition that says what a page shows. */
	recognize: Schema.optional(pluginManifestSlug),
};

/** What a browser provider receives from the browsers a person connects. */
export const PluginBrowserSource = strictStruct(PluginBrowserSourceFields);

export type PluginBrowserSource = Schema.Schema.Type<typeof PluginBrowserSource>;

export const PluginIntegrationProvider = Schema.Union([
	strictStruct({
		...PluginIntegrationProviderFields,
		scriptSlug: pluginManifestSlug,
		plan: Schema.optional(SourcePlan),
		lot: Schema.Literals(["yank", "sink"]),
		entitlement: Schema.optional(Entitlement),
	}),
	strictStruct({
		...PluginIntegrationProviderFields,
		...PluginBrowserSourceFields,
		lot: Schema.Literal("browser"),
		scriptSlug: pluginManifestSlug,
		plan: Schema.optional(SourcePlan),
	}),
	strictStruct({
		...PluginIntegrationProviderFields,
		lot: Schema.Literal("push"),
		entitlement: Schema.optional(Entitlement),
	}),
]);

export type PluginIntegrationProvider = Schema.Schema.Type<typeof PluginIntegrationProvider>;

/** What an instance needs to run a provider. Every browser provider needs Pro. */
export const integrationProviderEntitlement = (provider: {
	readonly entitlement?: undefined | Entitlement;
	readonly lot: PluginIntegrationProvider["lot"];
}): undefined | Entitlement => (provider.lot === "browser" ? "pro" : provider.entitlement);

const reservedOAuthAuthorizeParameters = [
	"scope",
	"state",
	"client_id",
	"redirect_uri",
	"response_type",
	"code_challenge",
	"code_challenge_method",
];

const httpsUrlIssue = (value: string, reservedParameters: ReadonlyArray<string>) => {
	const parsed = Result.try(() => new URL(value));
	if (Result.isFailure(parsed)) {
		return "Expected an HTTPS URL";
	}
	const url = parsed.success;
	if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.hash !== "") {
		return "Expected an HTTPS URL without credentials or fragment";
	}
	return reservedParameters.some((parameter) => url.searchParams.has(parameter))
		? "Expected a URL without reserved OAuth parameters"
		: true;
};

const httpsUrl = (reservedParameters: ReadonlyArray<string> = []) =>
	Schema.String.pipe(
		Schema.check(Schema.makeFilter((value) => httpsUrlIssue(value, reservedParameters))),
	);

const oauthScope = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter((value) =>
			/^[\x21\x23-\x5B\x5D-\x7E]+$/.test(value) ? true : "Expected an OAuth scope",
		),
	),
);

export const PluginOAuthProvider = strictStruct({
	name: ManifestText,
	tokenUrl: httpsUrl(),
	slug: pluginManifestSlug,
	scopes: Schema.Array(oauthScope),
	issuer: Schema.optional(httpsUrl()),
	pkce: Schema.Literals(["S256", "none"]),
	clientIdConfigKey: sandboxManifestString,
	clientSecretConfigKey: sandboxManifestString,
	authorizeUrl: httpsUrl(reservedOAuthAuthorizeParameters),
	accessTokenLifetimeSeconds: Schema.optional(safePositiveInteger),
	tokenEndpointAuth: Schema.Literals(["client_secret_basic", "client_secret_post"]),
});

export type PluginOAuthProvider = Schema.Schema.Type<typeof PluginOAuthProvider>;
