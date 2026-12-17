import { type ContractProgram, makeContractClient } from "@ryot-io/contract/client";
import { ADMIN_ACCESS_TOKEN_HEADER, AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { Context, Effect, Layer, Schema } from "effect";
import { HttpClient } from "effect/http";

import { serverApiUrl, type ServerOrigin } from "#/api/origin";
import { FileDownloads } from "#/modules/downloads/file";

import { contentRestrictionHeaders } from "./content-restriction";

export type AdminApiService = {
	readonly download: (url: string, fileName: string) => Effect.Effect<void, AdminApiError>;
	readonly run: <A, E>(
		origin: ServerOrigin,
		token: string,
		program: ContractProgram<A, E>,
	) => Effect.Effect<A, AdminApiError>;
};

export class AdminApiError extends Schema.TaggedError<
	AdminApiError,
	{ readonly brand: unique symbol }
>()("AdminApiError", { cause: Schema.Unknown }) {}

export const makeAdminApi = (
	http: HttpClient.HttpClient,
	downloads: FileDownloads["Service"],
): AdminApiService => ({
	download: (url, fileName) =>
		downloads
			.download({ url, fileName })
			.pipe(
				Effect.mapError(
					(error) =>
						new AdminApiError({
							cause:
								error.status === 401
									? new AuthUnauthorized({ reason: { code: "admin-access-required" } })
									: error,
						}),
				),
			),
	run: <A, E>(origin: ServerOrigin, token: string, program: ContractProgram<A, E>) =>
		makeContractClient(serverApiUrl(origin), {
			...contentRestrictionHeaders(),
			[ADMIN_ACCESS_TOKEN_HEADER]: token,
		}).pipe(
			Effect.flatMap(program),
			Effect.provideService(HttpClient.HttpClient, http),
			Effect.mapError((cause) => new AdminApiError({ cause })),
		),
});

export class AdminApi extends Context.Service<AdminApi, AdminApiService>()(
	"@ryot-io/kernel-client/api/admin/AdminApi",
	{
		make: Effect.gen(function* () {
			return makeAdminApi(yield* HttpClient.HttpClient, yield* FileDownloads);
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
