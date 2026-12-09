import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";

import { AuthMiddleware } from "../../auth-middleware";
import { MutationPolicy } from "../../http-annotations";
import { EventId } from "../../schema/brands";
import { PolicyRejected, PolicyUnavailable } from "../changes/policies";
import {
	CreateEventItem,
	CreateEventsResponse,
	EventBadRequest,
	EventMutationResponse,
	EventNotFound,
	EventsInternalError,
	EventStale,
	EventUpdateRequest,
} from "./schemas";

export const EventsGroup = HttpApiGroup.make("events")
	.annotate(OpenApi.Description, "Create and mutate entity events.")
	.add(
		HttpApiEndpoint.post("create", "/events", {
			payload: Schema.Array(CreateEventItem),
			error: [EventsInternalError.pipe(HttpApiSchema.status(500))],
			success: CreateEventsResponse.pipe(HttpApiSchema.status(201)),
		})
			.annotate(MutationPolicy, "demo-write")
			.annotate(
				OpenApi.Description,
				"Create events and return each item's outcome. Policy failures stop the batch.",
			),
	)
	.add(
		HttpApiEndpoint.patch("update", "/events/:eventId", {
			payload: EventUpdateRequest,
			params: { eventId: EventId },
			success: EventMutationResponse,
			error: [
				EventBadRequest.pipe(HttpApiSchema.status(400)),
				EventNotFound.pipe(HttpApiSchema.status(404)),
				EventStale.pipe(HttpApiSchema.status(409)),
				PolicyRejected.pipe(HttpApiSchema.status(400)),
				PolicyUnavailable.pipe(HttpApiSchema.status(503)),
				EventsInternalError.pipe(HttpApiSchema.status(500)),
			],
		})
			.annotate(MutationPolicy, "demo-write")
			.annotate(OpenApi.Description, "Update an event owned by the authenticated user."),
	)
	.add(
		HttpApiEndpoint.delete("delete", "/events/:eventId", {
			params: { eventId: EventId },
			success: EventMutationResponse,
			error: [
				EventBadRequest.pipe(HttpApiSchema.status(400)),
				EventNotFound.pipe(HttpApiSchema.status(404)),
				EventStale.pipe(HttpApiSchema.status(409)),
				PolicyRejected.pipe(HttpApiSchema.status(400)),
				PolicyUnavailable.pipe(HttpApiSchema.status(503)),
				EventsInternalError.pipe(HttpApiSchema.status(500)),
			],
		})
			.annotate(MutationPolicy, "demo-write")
			.annotate(OpenApi.Description, "Delete an event owned by the authenticated user."),
	)
	.middleware(AuthMiddleware);
