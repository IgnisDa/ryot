import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";

import { AuthMiddleware } from "../../auth-middleware";
import { SubmissionExpired } from "../../errors";
import {
	PluginConflictError,
	PluginInvocationError,
	PluginInvokeResult,
	PluginNotFoundError,
	PluginOperationRejected,
	PluginRequestError,
} from "../plugins/schemas";
import {
	ApplicationActionOptions,
	ApplicationActionReference,
	ApplicationActionUnavailable,
	ApplicationConflict,
	ApplicationHome,
	ApplicationHomeState,
	InvokeApplicationAction,
	ReplaceApplicationHome,
	UndoApplicationHome,
} from "./schemas";

const editErrors = [
	ApplicationConflict.pipe(HttpApiSchema.status(409)),
	ApplicationActionUnavailable.pipe(HttpApiSchema.status(404)),
	SubmissionExpired.pipe(HttpApiSchema.status(410)),
];

export const ApplicationsGroup = HttpApiGroup.make("applications")
	.annotate(OpenApi.Description, "Arrange and use the account's application.")
	.add(
		HttpApiEndpoint.get("get", "/application", { success: ApplicationHome }).annotate(
			OpenApi.Description,
			"Read Home shortcuts and the actions available to this account.",
		),
	)
	.add(
		HttpApiEndpoint.put("replaceHome", "/application/home", {
			error: editErrors,
			success: ApplicationHomeState,
			payload: ReplaceApplicationHome,
		}).annotate(
			OpenApi.Description,
			"Replace the shortcuts on Home if the expected revision is current.",
		),
	)
	.add(
		HttpApiEndpoint.post("undoHome", "/application/home/undo", {
			error: editErrors,
			payload: UndoApplicationHome,
			success: ApplicationHomeState,
		}).annotate(
			OpenApi.Description,
			"Restore the previous Home arrangement without changing recorded entries.",
		),
	)
	.add(
		HttpApiEndpoint.get("actionOptions", "/application/action-options", {
			query: ApplicationActionReference,
			success: ApplicationActionOptions,
			error: ApplicationActionUnavailable.pipe(HttpApiSchema.status(404)),
		}).annotate(OpenApi.Description, "List the available choices and units for a numeric action."),
	)
	.add(
		HttpApiEndpoint.post("invokeAction", "/application/actions", {
			success: PluginInvokeResult,
			payload: InvokeApplicationAction,
			error: [
				...editErrors,
				PluginConflictError.pipe(HttpApiSchema.status(409)),
				PluginNotFoundError.pipe(HttpApiSchema.status(404)),
				PluginRequestError.pipe(HttpApiSchema.status(400)),
				PluginOperationRejected.pipe(HttpApiSchema.status(422)),
				PluginInvocationError.pipe(HttpApiSchema.status(502)),
			],
		}).annotate(
			OpenApi.Description,
			"Submit a numeric entry through the owning plugin. Use the same submission ID when retrying an unconfirmed save.",
		),
	)
	.middleware(AuthMiddleware);
