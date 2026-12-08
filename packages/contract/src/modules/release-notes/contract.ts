import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";

import { AuthMiddleware } from "../../auth-middleware";
import { AuthenticatedMutationEndpoint } from "../../authenticated-mutation-endpoint";
import { ReleaseNotesResponse } from "./schemas";

export const ReleaseNotesGroup = HttpApiGroup.make("releaseNotes")
	.annotate(
		OpenApi.Description,
		"Show the current user what changed in Ryot since they last looked.",
	)
	.add(
		HttpApiEndpoint.get("list", "/release-notes", { success: ReleaseNotesResponse }).annotate(
			OpenApi.Description,
			"List every release, newest first. Their text is English Markdown.",
		),
	)
	.add(
		HttpApiEndpoint.get("unseen", "/release-notes/unseen", {
			success: ReleaseNotesResponse,
		}).annotate(
			OpenApi.Description,
			"List the releases the current user has not seen, newest first. Their text is English Markdown.",
		),
	)
	.add(
		AuthenticatedMutationEndpoint.put("demo-write")("markSeen", "/release-notes/seen", {
			payload: Schema.Struct({ version: Schema.String }),
			success: Schema.Void.pipe(HttpApiSchema.status(204)),
		}).annotate(OpenApi.Description, "Record that the current user has seen a release's notes."),
	)
	.middleware(AuthMiddleware);
