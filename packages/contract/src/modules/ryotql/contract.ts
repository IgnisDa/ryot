import { AdminMiddleware } from "@ryot-io/instance-contract/admin-auth";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";

import { AuthMiddleware } from "../../auth-middleware";
import { MutationPolicy } from "../../http-annotations";
import { PluginIdentityReference } from "../plugins/references";
import { RyotQLResponse } from "./language";
import {
	DescribeRequest,
	DescribeResponse,
	ExecutionRequest,
	FrameExecutionRequest,
} from "./request";

const RyotQLBadRequestReason = Schema.Union([
	Schema.Struct({
		code: Schema.Literal("source-unavailable"),
		kind: Schema.Literals(["inline", "savedView", "plugin", "plugin-draft"]),
	}),
	Schema.Struct({ message: Schema.NonEmptyString, code: Schema.Literal("invalid-query") }),
	Schema.Struct({
		reference: PluginIdentityReference,
		code: Schema.Literal("unresolved-query-owner"),
		issue: Schema.Literals([
			"missing",
			"unavailable",
			"wrong-scope",
			"self-unbound",
			"unauthorized",
		]),
	}),
	Schema.Struct({ code: Schema.Literal("invalid-cursor") }),
	Schema.Struct({ code: Schema.Literal("document-not-remembered") }),
	Schema.Struct({ limitMs: Schema.Finite, code: Schema.Literal("query-timeout") }),
	Schema.Struct({
		query: Schema.String,
		limitBytes: Schema.Finite,
		code: Schema.Literal("row-too-large"),
	}),
	Schema.Struct({
		query: Schema.String,
		limit: Schema.Finite,
		code: Schema.Literal("too-many-groups"),
	}),
]);

export class RyotQLBadRequest extends Schema.TaggedError<
	RyotQLBadRequest,
	{ readonly brand: unique symbol }
>()("RyotQLBadRequest", { reason: RyotQLBadRequestReason }) {}

/** A query that failed to run; a computed query of a draft build its owner ran carries its script's `logs`. */
export class RyotQLInternalError extends Schema.TaggedError<
	RyotQLInternalError,
	{ readonly brand: unique symbol }
>()("RyotQLInternalError", {
	logs: Schema.optionalKey(Schema.Array(Schema.String)),
	reason: Schema.Struct({ code: Schema.Literals(["execution-failed", "computed-output-invalid"]) }),
}) {}

const execution = {
	success: RyotQLResponse,
	payload: ExecutionRequest,
	error: [
		RyotQLBadRequest.pipe(HttpApiSchema.status(400)),
		RyotQLInternalError.pipe(HttpApiSchema.status(500)),
	],
};

export const RyotQLGroup = HttpApiGroup.make("ryotql")
	.annotate(OpenApi.Description, "Execute focused relational reads against application data.")
	.add(
		HttpApiEndpoint.post("execute", "/ryotql/execute", execution)
			.annotate(MutationPolicy, "read")
			.annotate(OpenApi.Description, "Execute a RyotQL document and return its named results."),
	)
	.add(
		HttpApiEndpoint.post("executePlugin", "/ryotql/plugin/execute", {
			...execution,
			payload: FrameExecutionRequest,
		})
			.annotate(MutationPolicy, "read")
			.annotate(
				OpenApi.Description,
				"Execute a RyotQL document on behalf of a client plugin, limited to plugin-readable tables and fields.",
			),
	)
	.add(
		HttpApiEndpoint.post("describe", "/ryotql/describe", {
			...execution,
			payload: DescribeRequest,
			success: DescribeResponse,
		})
			.annotate(MutationPolicy, "read")
			.annotate(
				OpenApi.Description,
				"Describe query parameters and controls under the caller’s read visibility.",
			),
	)
	.add(
		HttpApiEndpoint.post("describePlugin", "/ryotql/plugin/describe", {
			...execution,
			payload: DescribeRequest,
			success: DescribeResponse,
		})
			.annotate(MutationPolicy, "read")
			.annotate(
				OpenApi.Description,
				"Describe query parameters and controls under the caller’s read visibility.",
			),
	)
	.middleware(AuthMiddleware);

export const AdminRyotQLGroup = HttpApiGroup.make("adminRyotql")
	.add(
		HttpApiEndpoint.post("describe", "/instance-admin/ryotql/describe", {
			...execution,
			payload: DescribeRequest,
			success: DescribeResponse,
		})
			.middleware(AdminMiddleware)
			.annotate(
				OpenApi.Description,
				"Describe query parameters and controls with administrative visibility.",
			),
	)
	.annotate(OpenApi.Description, "Execute administrative relational reads across all users.")
	.add(
		HttpApiEndpoint.post("execute", "/instance-admin/ryotql/execute", execution)
			.middleware(AdminMiddleware)
			.annotate(
				OpenApi.Description,
				"Execute a RyotQL document with administrative visibility and return its named results.",
			),
	);
