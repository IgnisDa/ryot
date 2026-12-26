import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";

import { AuthMiddleware } from "../../auth-middleware";
import { MutationPolicy } from "../../http-annotations";
import {
	AudienceChange,
	LinkReference,
	LinkResponse,
	NewLink,
	OwnedPage,
	PageDraft,
	PageReference,
	PublicVisit,
	PublishedContent,
	PublishPage,
	PublishProgress,
	SavedPage,
	SavePage,
	SharedPageSummary,
	SharePreview,
	ShareSources,
	SharingError,
	StartPage,
	VisitorAccess,
	VisitorRows,
	VisitorRowsResult,
} from "./schemas";

const error = SharingError.pipe(HttpApiSchema.status(400));
export const PublishingGroup = HttpApiGroup.make("publishing")
	.annotate(OpenApi.Description, "Create, edit and publish shared pages")
	.add(
		HttpApiEndpoint.get("pages", "/publishing", {
			error,
			success: Schema.Array(SharedPageSummary),
		}).annotate(OpenApi.Description, "List the owner's shared pages"),
	)
	.add(
		HttpApiEndpoint.get("sources", "/publishing/sources", {
			error,
			success: ShareSources,
		}).annotate(OpenApi.Description, "List what can be added to a page"),
	)
	.add(
		HttpApiEndpoint.get("page", "/publishing/page/:page", {
			error,
			success: OwnedPage,
			params: PageReference.fields,
		}).annotate(OpenApi.Description, "Open a page for editing"),
	)
	.add(
		HttpApiEndpoint.post("start", "/publishing/start", {
			error,
			success: PageDraft,
			payload: StartPage,
		})
			.annotate(MutationPolicy, "read")
			.annotate(OpenApi.Description, "Suggest a page for something to share"),
	)
	.add(
		HttpApiEndpoint.post("preview", "/publishing/preview", {
			error,
			success: SharePreview,
			payload: Schema.Struct({ draft: PageDraft }),
		})
			.annotate(MutationPolicy, "read")
			.annotate(OpenApi.Description, "Show what visitors would see"),
	)
	.add(
		HttpApiEndpoint.post("save", "/publishing/save", {
			error,
			payload: SavePage,
			success: SavedPage,
		}).annotate(OpenApi.Description, "Save a page without publishing it"),
	)
	.add(
		HttpApiEndpoint.post("publish", "/publishing/publish", {
			error,
			payload: PublishPage,
			success: PublishProgress,
		}).annotate(OpenApi.Description, "Show the previewed page to visitors"),
	)
	.add(
		HttpApiEndpoint.post("audience", "/publishing/audience", {
			error,
			success: Schema.Void,
			payload: AudienceChange,
		}).annotate(OpenApi.Description, "Choose who can see a page"),
	)
	.add(
		HttpApiEndpoint.post("link", "/publishing/link", {
			error,
			success: LinkResponse,
			payload: LinkReference,
		})
			.annotate(MutationPolicy, "read")
			.annotate(OpenApi.Description, "Read a page's link"),
	)
	.add(
		HttpApiEndpoint.post("addLink", "/publishing/link/add", {
			error,
			payload: NewLink,
			success: LinkResponse,
		}).annotate(OpenApi.Description, "Create a labeled link"),
	)
	.add(
		HttpApiEndpoint.post("resetLink", "/publishing/link/reset", {
			error,
			success: LinkResponse,
			payload: LinkReference,
		}).annotate(OpenApi.Description, "Replace a link so the old one stops working"),
	)
	.add(
		HttpApiEndpoint.post("removeLink", "/publishing/link/remove", {
			error,
			success: Schema.Void,
			payload: LinkReference,
		}).annotate(OpenApi.Description, "Remove a labeled link"),
	)
	.add(
		HttpApiEndpoint.post("duplicate", "/publishing/duplicate", {
			error,
			success: SavedPage,
			payload: PageReference,
		}).annotate(OpenApi.Description, "Copy a page into a new draft"),
	)
	.add(
		HttpApiEndpoint.post("remove", "/publishing/remove", {
			error,
			success: Schema.Void,
			payload: PageReference,
		}).annotate(OpenApi.Description, "Delete a page"),
	)
	.middleware(AuthMiddleware);
export const VisitorsGroup = HttpApiGroup.make("visitors")
	.annotate(OpenApi.Description, "Read a shared page")
	.add(
		HttpApiEndpoint.post("publicPage", "/visitors/public", {
			error,
			payload: PublicVisit,
			success: VisitorAccess,
		}).annotate(OpenApi.Description, "Open a public page"),
	)
	.add(
		HttpApiEndpoint.post("exchange", "/visitors/exchange", {
			error,
			payload: VisitorAccess,
			success: VisitorAccess,
		}).annotate(OpenApi.Description, "Exchange a full link for temporary read access"),
	)
	.add(
		HttpApiEndpoint.post("read", "/visitors/read", {
			error,
			payload: VisitorAccess,
			success: PublishedContent,
		}).annotate(OpenApi.Description, "Read the published page"),
	)
	.add(
		HttpApiEndpoint.post("rows", "/visitors/rows", {
			error,
			payload: VisitorRows,
			success: VisitorRowsResult,
		}).annotate(OpenApi.Description, "Read more of a section"),
	);
