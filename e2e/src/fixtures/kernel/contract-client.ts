import {
	type ContractProgram,
	makeContractClient,
	type RequestHeaders,
} from "@ryot-io/contract/client";
import { TestSupportApi } from "@ryot-io/contract/modules/test-support/contract";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { Effect } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";

import { getSharedHarnessTarget, type HarnessTarget } from "~/support/harness-target";

const makeAdminClient = Effect.fnUntraced(function* (baseUrl: string, headers: RequestHeaders) {
	const testSupport = yield* HttpApiClient.make(TestSupportApi, {
		baseUrl,
		transformClient: HttpClient.mapRequest(HttpClientRequest.setHeaders(headers)),
	});
	return { ...(yield* makeContractClient(baseUrl, headers)), ...testSupport };
});

export type ContractSession = {
	readonly userId?: UserId;
	readonly target: HarnessTarget;
	adminCall: <A, E>(
		program: (client: AdminClient) => Effect.Effect<A, E>,
	) => Effect.Effect<A, E, HttpClient.HttpClient>;
	call: <A, E>(
		program: ContractProgram<A, E>,
		headers?: RequestHeaders,
	) => Effect.Effect<A, E, HttpClient.HttpClient>;
};

type AdminClient = Effect.Success<ReturnType<typeof makeAdminClient>>;

export const makeSession = (
	target = getSharedHarnessTarget(),
	defaultHeaders: RequestHeaders = {},
	userId?: UserId,
): ContractSession => {
	const sessionHeaders = { ...defaultHeaders };
	return Object.freeze({
		userId,
		target,
		call: (program, headers = {}) =>
			makeContractClient(target.apiUrl, { ...sessionHeaders, ...headers }).pipe(
				Effect.flatMap(program),
			),
		adminCall: (program) =>
			makeAdminClient(target.apiUrl, {
				...sessionHeaders,
				"Admin-Access-Token": target.adminAccessToken,
			}).pipe(Effect.flatMap(program)),
	});
};

export const getApiClient = (target?: HarnessTarget): ContractSession => makeSession(target);
