import { DisplayText } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { PublicationId, PublicationLinkId } from "../../schema/brands";
import { JsonValue } from "../../schema/json";
import { PropertyValidationIssue } from "../../schema/property-schema";
import { IsoUtcString, strictStruct } from "../../schema/utils";
import { ClientPageCodeContributor } from "../pages/schemas";
import { PluginPackageReference } from "../plugins/references";
import { PluginMessageCatalogs } from "../plugins/schemas";

export const PUBLICATION_SESSION_HEADER = "x-ryot-publication-session";

const KernelPublicationPageReference = strictStruct({
	kind: Schema.Literal("kernel"),
	name: Schema.Literal("publication"),
});
export const PublicationPluginRoute = strictStruct({
	path: Schema.String,
	...PluginPackageReference.fields,
});
export type PublicationPluginRoute = typeof PublicationPluginRoute.Type;

export const PublicationPageReference = Schema.Union([
	KernelPublicationPageReference,
	strictStruct({ kind: Schema.Literal("plugin-route"), ...PublicationPluginRoute.fields }),
]);
export type PublicationPageReference = typeof PublicationPageReference.Type;

export const PublicationMode = Schema.Literals(["live", "snapshot"]);
export type PublicationMode = typeof PublicationMode.Type;

export const PublicationDefinition = strictStruct({
	mode: PublicationMode,
	page: PublicationPageReference,
	visitorParameters: Schema.Array(Schema.String),
	arguments: Schema.Record(Schema.String, JsonValue),
});
export type PublicationDefinition = typeof PublicationDefinition.Type;

const PublicationDetailsFields = {
	title: Schema.String,
	...PublicationDefinition.fields,
	icon: Schema.NonEmptyString,
	showOwnerName: Schema.Boolean,
	description: Schema.NullOr(Schema.String),
};

export const CreatePublicationBody = strictStruct(PublicationDetailsFields);
export type CreatePublicationBody = typeof CreatePublicationBody.Type;

export const RepublishPublicationBody = strictStruct({
	...PublicationDetailsFields,
	publicationId: PublicationId,
});
export type RepublishPublicationBody = typeof RepublishPublicationBody.Type;

export const PublicationResponse = strictStruct({
	revision: Schema.Int,
	publicationId: PublicationId,
});

export const PublicationIdBody = strictStruct({ publicationId: PublicationId });

const PublicationReadinessIssue = Schema.Union([
	strictStruct({ code: Schema.Literal("page-unavailable") }),
	strictStruct({
		reference: PluginPackageReference,
		code: Schema.Literal("dependency-unavailable"),
	}),
	strictStruct({ code: Schema.Literal("source-unavailable") }),
	strictStruct({
		code: Schema.Literal("bindings-invalid"),
		issues: Schema.Array(PropertyValidationIssue),
	}),
	strictStruct({ limitBytes: Schema.Int, code: Schema.Literal("snapshot-too-large") }),
	strictStruct({ code: Schema.Literal("snapshot-needs-refresh") }),
]);
type PublicationReadinessIssue = typeof PublicationReadinessIssue.Type;

export const PublicationStatusResponse = Schema.Union([
	strictStruct({ status: Schema.Literal("ready"), itemCount: Schema.optional(Schema.Int) }),
	strictStruct({ reason: PublicationReadinessIssue, status: Schema.Literal("needs-attention") }),
]);
export type PublicationStatusResponse = typeof PublicationStatusResponse.Type;

export const CreatePublicationLinkBody = strictStruct({
	label: Schema.String,
	publicationId: PublicationId,
	expiresAt: Schema.NullOr(IsoUtcString),
});
export type CreatePublicationLinkBody = typeof CreatePublicationLinkBody.Type;

export const PublicationLinkResponse = strictStruct({
	secret: Schema.String,
	linkId: PublicationLinkId,
});

export const PublicationLinkIdBody = strictStruct({ linkId: PublicationLinkId });

export const PublicationSessionResponse = strictStruct({
	expiresAt: IsoUtcString,
	sessionToken: Schema.String,
});

export const ExchangePublicationLinkBody = strictStruct({
	secret: Schema.String,
	publicationId: PublicationId,
});

const PublicationPresentation = strictStruct({
	icon: Schema.String,
	title: Schema.String,
	revision: Schema.Int,
	mode: PublicationMode,
	publicationId: PublicationId,
	itemCount: Schema.optional(Schema.Int),
	ownerName: Schema.NullOr(Schema.String),
	description: Schema.NullOr(Schema.String),
});

const PublicationPageContext = strictStruct({
	dataSources: Schema.Null,
	settings: Schema.Record(Schema.String, JsonValue),
	contributors: Schema.Array(ClientPageCodeContributor),
	route: strictStruct({ params: Schema.Record(Schema.String, Schema.String) }),
	view: Schema.NullOr(strictStruct({ name: DisplayText, icon: Schema.String })),
	target: strictStruct({
		publicationId: PublicationId,
		kind: Schema.Literal("publication"),
		route: Schema.NullOr(PublicationPluginRoute),
	}),
	renderer: Schema.Union([
		KernelPublicationPageReference,
		strictStruct({
			pluginId: Schema.String,
			exportName: Schema.String,
			kind: Schema.Literal("plugin"),
		}),
	]),
});

export const PublicationVisitorPage = strictStruct({
	context: PublicationPageContext,
	publication: PublicationPresentation,
	/** The catalogs of the composition's plugins at their composed revisions, by plugin, then locale. */
	catalogs: Schema.Record(Schema.String, PluginMessageCatalogs),
	composition: strictStruct({
		format: Schema.Int,
		hash: Schema.String,
		apiVersion: Schema.Int,
		bridgeVersion: Schema.Int,
		compilerVersion: Schema.Int,
	}),
});
export type PublicationVisitorPage = typeof PublicationVisitorPage.Type;

export const PublicationDocumentBody = strictStruct({ compositionHash: Schema.String });

const PublicationBadRequestReason = Schema.Union([
	PublicationReadinessIssue,
	Schema.Struct({
		code: Schema.Literal("required-field"),
		field: Schema.Literals(["title", "icon", "label"]),
	}),
	Schema.Struct({ code: Schema.Literal("expiry-in-past") }),
	Schema.Struct({ code: Schema.Literal("publication-revoked") }),
]);

export class PublicationBadRequest extends Schema.TaggedError<
	PublicationBadRequest,
	{ readonly brand: unique symbol }
>()("PublicationBadRequest", { reason: PublicationBadRequestReason }) {}

const PublicationNotFoundReason = Schema.Union([
	Schema.Struct({ publicationId: PublicationId, code: Schema.Literal("publication-not-found") }),
	Schema.Struct({ linkId: PublicationLinkId, code: Schema.Literal("link-not-found") }),
]);

export class PublicationNotFound extends Schema.TaggedError<
	PublicationNotFound,
	{ readonly brand: unique symbol }
>()("PublicationNotFound", { reason: PublicationNotFoundReason }) {}

export class PublicationsDisabled extends Schema.TaggedError<
	PublicationsDisabled,
	{ readonly brand: unique symbol }
>()("PublicationsDisabled", {
	reason: Schema.Struct({ code: Schema.Literal("publications-disabled") }),
}) {}

export const PublicationUnavailableCode = Schema.Literals([
	"disabled",
	"expired",
	"revoked",
	"not-found",
	"page-unavailable",
	"dependency-unavailable",
	"source-unavailable",
	"bindings-invalid",
	"snapshot-too-large",
	"snapshot-needs-refresh",
	"session-expired",
]);
export type PublicationUnavailableCode = typeof PublicationUnavailableCode.Type;

export class PublicationUnavailable extends Schema.TaggedError<
	PublicationUnavailable,
	{ readonly brand: unique symbol }
>()("PublicationUnavailable", { reason: Schema.Struct({ code: PublicationUnavailableCode }) }) {}

export class PublicationRateLimited extends Schema.TaggedError<
	PublicationRateLimited,
	{ readonly brand: unique symbol }
>()("PublicationRateLimited", {
	reason: Schema.Struct({ code: Schema.Literal("publication-rate-limited") }),
}) {}

export class PublicationDocumentStale extends Schema.TaggedError<
	PublicationDocumentStale,
	{ readonly brand: unique symbol }
>()("PublicationDocumentStale", {
	reason: Schema.Struct({ code: Schema.Literal("publication-document-stale") }),
}) {}
