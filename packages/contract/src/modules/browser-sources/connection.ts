import { DisplayText, Message } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { IntegrationId } from "../../schema/brands";
import { JsonValue } from "../../schema/json";
import { strictStruct } from "../../schema/utils";
import { browserSourceFields } from "./schemas";
import { ExcludedBrowserSites } from "./sites";

/** One integration a connected browser can observe for, with everything its person needs to agree. */
export const BrowserIntegration = strictStruct({
	...browserSourceFields,
	id: IntegrationId,
	plugin: DisplayText,
	provider: DisplayText,
	description: DisplayText,
	recognizes: Schema.Boolean,
	name: Schema.NullOr(Schema.String),
	excludedSites: ExcludedBrowserSites,
	/** Why the integration takes no observations now, or null when it does. */
	blocked: Schema.NullOr(
		Schema.Literals(["integration-disabled", "integrations-disabled", "entitlement-required"]),
	),
});
export type BrowserIntegration = typeof BrowserIntegration.Type;

export const BrowserConfiguration = strictStruct({
	integrations: Schema.Array(BrowserIntegration),
	account: strictStruct({ name: Schema.String }),
});
export type BrowserConfiguration = typeof BrowserConfiguration.Type;

/** What a page shows, or null when the plugin does not recognize it. `subject` is only the plugin's. */
export const RecognizedPage = Schema.NullOr(
	strictStruct({ label: DisplayText, subject: JsonValue }),
);
export type RecognizedPage = typeof RecognizedPage.Type;

export class ExcludedSitesFull extends Schema.TaggedError<
	ExcludedSitesFull,
	{ readonly brand: unique symbol }
>()("ExcludedSitesFull", { reason: Message }) {}

export class PageRecognitionFailed extends Schema.TaggedError<
	PageRecognitionFailed,
	{ readonly brand: unique symbol }
>()("PageRecognitionFailed", { reason: Message }) {}
