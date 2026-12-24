import { httpFailureResponse } from "@ryot-io/plugin-backend-sdk/core";
import { HttpJsonError } from "@ryot-io/plugin-backend-sdk/http";
import { OperationRejectedError } from "@ryot-io/plugin-backend-sdk/operation";
import { Schema } from "@ryot-io/plugin-kit/effect";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";

import { catalogMessage } from "../../shared/messages.generated";
import { toMediaSandboxError } from "./failures";

const isUnansweredRequest = Schema.is(
	Schema.Struct({
		data: Schema.Struct({
			code: Schema.Literals(["destination-unresolved", "external-uncertain"]),
		}),
	}),
);

const isBlockedRequest = Schema.is(
	Schema.Struct({ data: Schema.Struct({ code: Schema.Literal("destination-denied") }) }),
);

const isUnusableAnswer = (error: unknown) =>
	error instanceof HttpJsonError || Schema.isSchemaError(error);

const refusal = (reason: LocalMessage) => new OperationRejectedError({ reason });

/** Says what to do about a request to a service that people run at an address they entered. */
export const ownServiceFailure = (service: string, error: unknown) => {
	if (error instanceof OperationRejectedError) {
		return error;
	}
	const status = httpFailureResponse(error)?.status;
	if (status === 401 || status === 403) {
		return refusal(catalogMessage("service-failure.refused-key", { service }));
	}
	if (status === 404 || isUnusableAnswer(error)) {
		return refusal(catalogMessage("service-failure.wrong-address", { service }));
	}
	if (status !== undefined) {
		return refusal(catalogMessage("service-failure.trouble", { service }));
	}
	if (isBlockedRequest(error)) {
		return refusal(catalogMessage("service-failure.blocked", { service }));
	}
	return isUnansweredRequest(error)
		? refusal(catalogMessage("service-failure.unreachable", { service }))
		: toMediaSandboxError(error);
};

export const signedOutFailure = (service: string) =>
	refusal(catalogMessage("service-failure.signed-out", { service }));

/** Says what to do about a request to a service that people sign in to. */
export const accountServiceFailure = (service: string, status: number | undefined) =>
	status === 401
		? signedOutFailure(service)
		: refusal(catalogMessage("service-failure.trouble", { service }));
