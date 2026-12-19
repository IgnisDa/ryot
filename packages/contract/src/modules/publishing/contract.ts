import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";

import { AuthMiddleware } from "../../auth-middleware";
import { MutationPolicy } from "../../http-annotations";
import {
	AccessChange,
	Dataset,
	DatasetOption,
	EntryOptions,
	LinkReference,
	LinkResponse,
	NewLink,
	PageReference,
	PublicVisit,
	RecordOption,
	SharedPageSummary,
	SharePreview,
	ShareRequest,
	ShareSource,
	SharingError,
	VisitorAccess,
	VisitorRead,
	VisitorResults,
} from "./schemas";

const error = SharingError.pipe(HttpApiSchema.status(400));
export const PublishingGroup = HttpApiGroup.make("publishing")
	.annotate(OpenApi.Description, "Prepare and manage unlisted pages")
	.add(
		HttpApiEndpoint.post("prepare", "/publishing/prepare", {
			error,
			payload: ShareRequest,
			success: SharePreview,
		}).annotate(OpenApi.Description, "Prepare a private copy for review"),
	)
	.add(
		HttpApiEndpoint.post("publish", "/publishing/publish", {
			error,
			success: LinkResponse,
			payload: Schema.Struct({ preparation: SharePreview.fields.preparation }),
		}).annotate(OpenApi.Description, "Approve the prepared copy"),
	)
	.add(
		HttpApiEndpoint.post("entryOptions", "/publishing/entry-options", {
			error,
			payload: ShareSource,
			success: EntryOptions,
		}).annotate(OpenApi.Description, "Choose answers to share"),
	)
	.add(
		HttpApiEndpoint.post("records", "/publishing/records", {
			error,
			payload: Dataset,
			success: Schema.Array(RecordOption),
		})
			.annotate(MutationPolicy, "read")
			.annotate(OpenApi.Description, "Choose a record to share"),
	)
	.add(
		HttpApiEndpoint.get("dataset", "/publishing/dataset", {
			error,
			success: Schema.Array(DatasetOption),
		}).annotate(OpenApi.Description, "List available publishing sources"),
	)
	.add(
		HttpApiEndpoint.get("pages", "/publishing", {
			error,
			success: Schema.Array(SharedPageSummary),
		}).annotate(OpenApi.Description, "List the owner's shared pages"),
	)
	.add(
		HttpApiEndpoint.post("addLink", "/publishing/link", {
			error,
			payload: NewLink,
			success: LinkResponse,
		}).annotate(OpenApi.Description, "Create a labeled link"),
	)
	.add(
		HttpApiEndpoint.post("address", "/publishing/address", {
			error,
			success: Schema.Void,
			payload: AccessChange,
		}).annotate(OpenApi.Description, "Set or withdraw the public address"),
	)
	.add(
		HttpApiEndpoint.post("updateNow", "/publishing/update-now", {
			error,
			success: Schema.Void,
			payload: PageReference,
		}).annotate(OpenApi.Description, "Update automatic collections"),
	)
	.add(
		HttpApiEndpoint.post("review", "/publishing/review", {
			error,
			success: SharePreview,
			payload: Schema.Struct({
				...PageReference.fields,
				section: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 15 }))),
			}),
		}).annotate(OpenApi.Description, "Review a stored copy"),
	)
	.add(
		HttpApiEndpoint.post("copy", "/publishing/copy", {
			error,
			success: LinkResponse,
			payload: LinkReference,
		})
			.annotate(MutationPolicy, "read")
			.annotate(OpenApi.Description, "Recover an active sharing link"),
	)
	.add(
		HttpApiEndpoint.post("withdraw", "/publishing/withdraw", {
			error,
			success: Schema.Void,
			payload: Schema.Struct({
				...LinkReference.fields,
				item: VisitorRead.fields.item,
				action: Schema.Literals(["revoke", "stop", "delete", "remove"]),
			}),
		}).annotate(OpenApi.Description, "Revoke a link, withdraw a page or delete it"),
	)
	.middleware(AuthMiddleware);
export const VisitorsGroup = HttpApiGroup.make("visitors")
	.annotate(OpenApi.Description, "Read an unlisted page")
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
			payload: VisitorRead,
			success: VisitorResults,
		}).annotate(OpenApi.Description, "Read the approved copy"),
	);
