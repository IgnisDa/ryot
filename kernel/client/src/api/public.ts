import {
	type ContractProgram,
	type ContractRequest,
	makeContractClient,
} from "@ryot-io/contract/client";
import {
	readServerCompatibility,
	type ServerCompatibility,
} from "@ryot-io/contract/modules/system/client-compatibility";
import type { SystemConfigResponse } from "@ryot-io/contract/modules/system/contract";
import { Context, Effect, Layer, Schema } from "effect";
import { HttpClient } from "effect/http";

import { serverApiUrl, type ServerOrigin } from "#/api/origin";

export class PublicApiError extends Schema.TaggedError<
	PublicApiError,
	{ readonly brand: unique symbol }
>()("PublicApiError", { cause: Schema.Unknown }) {}

const runServerContract = <A, E>(
	http: HttpClient.HttpClient,
	origin: ServerOrigin,
	program: ContractProgram<A, E>,
) =>
	makeContractClient(serverApiUrl(origin), {}).pipe(
		Effect.flatMap(program),
		Effect.provideService(HttpClient.HttpClient, http),
		Effect.mapError((cause) => new PublicApiError({ cause })),
	);

export const checkAccountDeletion = (
	http: HttpClient.HttpClient,
	origin: ServerOrigin,
	payload: ContractRequest<"accountDeletion", "check">["payload"],
) => runServerContract(http, origin, (client) => client.accountDeletion.check({ payload }));

const makePublicApi = (http: HttpClient.HttpClient) => {
	return {
		getSystemConfig: (origin: ServerOrigin) =>
			runServerContract(http, origin, (client) => client.system.config()),
		checkHealth: Effect.fn("PublicApi.checkHealth")(function* (origin: ServerOrigin) {
			yield* runServerContract(http, origin, (client) => client.system.health());
		}),
		getServerCompatibility: (origin: ServerOrigin) =>
			readServerCompatibility(serverApiUrl(origin)).pipe(
				Effect.provideService(HttpClient.HttpClient, http),
				Effect.mapError((cause) => new PublicApiError({ cause })),
			),
	};
};

export class PublicApi extends Context.Service<
	PublicApi,
	{
		readonly checkHealth: (origin: ServerOrigin) => Effect.Effect<void, PublicApiError>;
		readonly getSystemConfig: (
			origin: ServerOrigin,
		) => Effect.Effect<SystemConfigResponse, PublicApiError>;
		readonly getServerCompatibility: (
			origin: ServerOrigin,
		) => Effect.Effect<ServerCompatibility, PublicApiError>;
	}
>()("@ryot-io/kernel-client/api/public/PublicApi", {
	make: Effect.map(HttpClient.HttpClient, makePublicApi),
}) {
	static readonly layer = Layer.effect(this, this.make);
}

export const readSharedRows = (
	http: HttpClient.HttpClient,
	origin: ServerOrigin,
	payload: ContractRequest<"visitors", "rows">["payload"],
) => runServerContract(http, origin, (client) => client.visitors.rows({ payload }));

/** Opens a page, and the item its link points to. A link to a removed item still opens the page. */
export const visitPage = (
	http: HttpClient.HttpClient,
	origin: ServerOrigin,
	link:
		| ContractRequest<"visitors", "exchange">["payload"]
		| ContractRequest<"visitors", "publicPage">["payload"],
	initial?: string,
) =>
	Effect.gen(function* () {
		const grant = yield* runServerContract(http, origin, (client) =>
			"path" in link
				? client.visitors.publicPage({ payload: link })
				: client.visitors.exchange({ payload: link }),
		);
		const content = yield* runServerContract(http, origin, (client) =>
			client.visitors.read({ payload: grant }),
		);
		const opened = initial
			? yield* readSharedRows(http, origin, { ...grant, item: initial }).pipe(
					Effect.map(({ items, section }) => {
						const item = items.at(0);
						return item ? { item, section } : null;
					}),
					Effect.orElseSucceed(() => null),
				)
			: null;
		return { grant, opened, content };
	});
