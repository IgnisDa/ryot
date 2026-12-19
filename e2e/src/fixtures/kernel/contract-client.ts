import {
	type ContractProgram,
	makeContractClient,
	type RequestHeaders,
} from "@ryot-io/contract/client";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { Effect } from "effect";
import type { HttpClient } from "effect/http";

import { getSharedHarnessTarget, type HarnessTarget } from "~/support/harness-target";

export type ContractSession = {
	readonly userId?: UserId;
	readonly target: HarnessTarget;
	adminCall: <A, E>(program: ContractProgram<A, E>) => Effect.Effect<A, E, HttpClient.HttpClient>;
	call: <A, E>(
		program: ContractProgram<A, E>,
		headers?: RequestHeaders,
	) => Effect.Effect<A, E, HttpClient.HttpClient>;
};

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
			makeContractClient(target.apiUrl, {
				...sessionHeaders,
				"Admin-Access-Token": target.adminAccessToken,
			}).pipe(Effect.flatMap(program)),
	});
};

export const getApiClient = (target?: HarnessTarget): ContractSession => makeSession(target);
