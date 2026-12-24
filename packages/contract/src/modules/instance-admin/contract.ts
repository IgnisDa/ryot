import {
	AccountAdminGroup,
	InstanceAdminInternalFailure,
	InstanceAdminNotFound,
	InstanceAdminRequestFailure,
	UserLifecycleRequestResponse,
} from "@ryot-io/instance-contract/account-admin";
import { AdminMiddleware } from "@ryot-io/instance-contract/admin-auth";
import { UserId } from "@ryot-io/instance-contract/user";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiSchema, OpenApi } from "effect/http-api";

import { ImpersonationAuthorization } from "../../oauth";

const StartUserImpersonationResponse = Schema.Struct({
	ticket: Schema.String,
	expiresAt: Schema.Finite,
});
type StartUserImpersonationResponse = typeof StartUserImpersonationResponse.Type;

export const InstanceAdminGroup = AccountAdminGroup.add(
	HttpApiEndpoint.post("startUserImpersonation", "/instance-admin/users/:userId/impersonate", {
		params: { userId: UserId },
		payload: ImpersonationAuthorization,
		success: StartUserImpersonationResponse,
		error: [InstanceAdminRequestFailure, InstanceAdminNotFound, InstanceAdminInternalFailure],
	})
		.middleware(AdminMiddleware)
		.annotate(OpenApi.Description, "Starts a user impersonation session"),
).add(
	HttpApiEndpoint.post("resetUser", "/instance-admin/users/:userId/reset", {
		params: { userId: UserId },
		success: UserLifecycleRequestResponse.pipe(HttpApiSchema.status(202)),
		error: [InstanceAdminRequestFailure, InstanceAdminNotFound, InstanceAdminInternalFailure],
	})
		.middleware(AdminMiddleware)
		.annotate(OpenApi.Description, "Resets a user account"),
);
