import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";

import { AuthMiddleware } from "../../auth-middleware";
import { MutationPolicy } from "../../http-annotations";
import {
	CollectionBadRequest,
	CollectionConflict,
	CollectionNotFound,
	CollectionResponse,
	CreateCollectionBody,
	CreateMembershipBody,
	DeleteCollectionBody,
	DeleteCollectionResponse,
	DeleteMembershipBody,
	MembershipResponse,
	ReorderMembershipBody,
	ReorderMembershipResponse,
	UpdateCollectionBody,
} from "./schemas";

export const CollectionsGroup = HttpApiGroup.make("collections")
	.annotate(OpenApi.Description, "Manages collections and their memberships")
	.add(
		HttpApiEndpoint.post("create", "/collections", {
			payload: CreateCollectionBody,
			success: CollectionResponse.pipe(HttpApiSchema.status(201)),
			error: [CollectionBadRequest.pipe(HttpApiSchema.status(400))],
		})
			.annotate(MutationPolicy, "demo-write")
			.annotate(OpenApi.Description, "Creates a collection"),
	)
	.add(
		HttpApiEndpoint.patch("update", "/collections", {
			success: CollectionResponse,
			payload: UpdateCollectionBody,
			error: [
				CollectionBadRequest.pipe(HttpApiSchema.status(400)),
				CollectionNotFound.pipe(HttpApiSchema.status(404)),
			],
		})
			.annotate(MutationPolicy, "demo-write")
			.annotate(
				OpenApi.Description,
				"Replaces a collection's name, description, and member fields",
			),
	)
	.add(
		HttpApiEndpoint.delete("delete", "/collections", {
			payload: DeleteCollectionBody,
			success: DeleteCollectionResponse,
			error: [
				CollectionBadRequest.pipe(HttpApiSchema.status(400)),
				CollectionNotFound.pipe(HttpApiSchema.status(404)),
			],
		})
			.annotate(MutationPolicy, "demo-write")
			.annotate(OpenApi.Description, "Deletes a collection and its memberships"),
	)
	.add(
		HttpApiEndpoint.post("createMembership", "/collections/memberships", {
			payload: CreateMembershipBody,
			success: MembershipResponse.pipe(HttpApiSchema.status(201)),
			error: [
				CollectionBadRequest.pipe(HttpApiSchema.status(400)),
				CollectionNotFound.pipe(HttpApiSchema.status(404)),
			],
		})
			.annotate(MutationPolicy, "demo-write")
			.annotate(OpenApi.Description, "Adds an entity to a collection"),
	)
	.add(
		HttpApiEndpoint.post("reorderMembership", "/collections/memberships/reorder", {
			payload: ReorderMembershipBody,
			success: ReorderMembershipResponse,
			error: [
				CollectionNotFound.pipe(HttpApiSchema.status(404)),
				CollectionConflict.pipe(HttpApiSchema.status(409)),
			],
		})
			.annotate(MutationPolicy, "demo-write")
			.annotate(OpenApi.Description, "Moves a member in the collection's manual order"),
	)
	.add(
		HttpApiEndpoint.delete("deleteMembership", "/collections/memberships", {
			success: MembershipResponse,
			payload: DeleteMembershipBody,
			error: [
				CollectionBadRequest.pipe(HttpApiSchema.status(400)),
				CollectionNotFound.pipe(HttpApiSchema.status(404)),
			],
		})
			.annotate(MutationPolicy, "demo-write")
			.annotate(OpenApi.Description, "Removes an entity from a collection"),
	)
	.middleware(AuthMiddleware);
