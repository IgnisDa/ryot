import { AuthRateLimited } from "@ryot-io/contract/auth-middleware";
import { RyotQLBadRequest, RyotQLInternalError } from "@ryot-io/contract/modules/ryotql/contract";
import { EntitlementRequired } from "@ryot-io/contract/schema/entitlement";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { Schema } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";

const isQueryFailure = Schema.is(Schema.Union([RyotQLBadRequest, RyotQLInternalError]));

const isAuthenticationFailure = Schema.is(Schema.Union([AuthRateLimited, AuthUnauthorized]));

const classifyRyotQLCause = (cause: unknown, isAccessFailure: (cause: unknown) => boolean) => {
	if (cause instanceof EntitlementRequired) {
		return "entitlement-required";
	}
	return isQueryFailure(cause) || isAccessFailure(cause) ? "query-failed" : "transport";
};

export const classifyRyotQLFailure = (error: unknown) =>
	error instanceof AuthenticatedApiError
		? classifyRyotQLCause(error.cause, isAuthenticationFailure)
		: "transport";
