import { LocaleTag } from "@ryot-io/i18n/locale";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { Schema } from "effect";
import {
	HttpApiEndpoint,
	HttpApiGroup,
	HttpApiMiddleware,
	HttpApiSchema,
	HttpApiSecurity,
	OpenApi,
} from "effect/http-api";

import { type CurrentUser, DemoOperationProtected, UserInitializing } from "../../auth-middleware";
import { ImportRunId, IntegrationId } from "../../schema/brands";
import { EntitlementRequired } from "../../schema/entitlement";
import { ImportConflictError } from "../imports/schemas";
import { IntegrationNotFoundError, IntegrationRequestError } from "../integrations/schemas";
import { PluginLocaleCatalogs } from "../plugins/schemas";
import {
	BrowserConfiguration,
	ExcludedSitesFull,
	PageRecognitionFailed,
	RecognizedPage,
} from "./connection";
import { BrowserDelivery, BrowserRecognitionInput } from "./schemas";
import { BrowserSite, ExcludedBrowserSites } from "./sites";

/**
 * Accepts only the browser extension's own tokens, which no other endpoint accepts.
 *
 * @effect-expect-leaking HttpServerRequest
 * @effect-expect-leaking ParsedSearchParams
 * @effect-expect-leaking RouteContext
 */
export class BrowserAccess extends HttpApiMiddleware.Service<
	BrowserAccess,
	{ provides: CurrentUser }
>()("BrowserAccess", {
	security: { oauth: HttpApiSecurity.bearer },
	error: [
		AuthUnauthorized.pipe(HttpApiSchema.status(401)),
		DemoOperationProtected.pipe(HttpApiSchema.status(403)),
		UserInitializing.pipe(HttpApiSchema.status(503)),
	],
}) {}

const integrationParams = { integrationId: IntegrationId };
const notFound = IntegrationNotFoundError.pipe(HttpApiSchema.status(404));
const badRequest = IntegrationRequestError.pipe(HttpApiSchema.status(400));

export const BrowserSourcesGroup = HttpApiGroup.make("browserSources")
	.annotate(OpenApi.Description, "Connect a browser to the integrations that observe it.")
	.add(
		HttpApiEndpoint.get("configuration", "/browser/configuration", {
			success: BrowserConfiguration,
		}).annotate(
			OpenApi.Description,
			"Returns the caller's browser integrations and what each one observes.",
		),
	)
	.add(
		HttpApiEndpoint.get("messages", "/browser/messages/:locale", {
			params: { locale: LocaleTag },
			success: PluginLocaleCatalogs,
		}).annotate(
			OpenApi.Description,
			"Returns the message catalogs of the caller's plugins for one locale, without fallbacks.",
		),
	)
	.add(
		HttpApiEndpoint.post("recognize", "/browser/integrations/:integrationId/recognize", {
			success: RecognizedPage,
			params: integrationParams,
			payload: BrowserRecognitionInput,
			error: [
				notFound,
				PageRecognitionFailed.pipe(HttpApiSchema.status(502)),
				EntitlementRequired.pipe(HttpApiSchema.status(402)),
			],
		}).annotate(OpenApi.Description, "Asks an integration's plugin what a page shows."),
	)
	.add(
		HttpApiEndpoint.post("deliver", "/browser/integrations/:integrationId/deliveries", {
			payload: BrowserDelivery,
			params: integrationParams,
			headers: { "idempotency-key": Schema.NonEmptyString },
			success: Schema.Struct({ runId: ImportRunId }).pipe(HttpApiSchema.status(202)),
			error: [notFound, badRequest, ImportConflictError.pipe(HttpApiSchema.status(409))],
		}).annotate(
			OpenApi.Description,
			"Delivers observations to an integration. A repeat with the same key and body answers the first run.",
		),
	)
	.add(
		HttpApiEndpoint.post("excludeSite", "/browser/integrations/:integrationId/excluded-sites", {
			params: integrationParams,
			success: Schema.Struct({ excludedSites: ExcludedBrowserSites }),
			error: [notFound, ExcludedSitesFull.pipe(HttpApiSchema.status(409))],
			payload: Schema.Struct({ site: BrowserSite, excluded: Schema.Boolean }),
		}).annotate(OpenApi.Description, "Stops or resumes observing one site for an integration."),
	)
	.middleware(BrowserAccess);
