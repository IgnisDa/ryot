import type { ContractRequest, ContractSuccess } from "@ryot-io/contract/client";
import type { ExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import type { Recipe } from "@ryot-io/ryotql";
import { Context, Effect, Layer, Result, Schema } from "effect";

import { AdminApi } from "#/api/admin";
import { resolveApiUrl, type ServerOrigin } from "#/api/origin";

export class InstanceAdminQueryError extends Schema.TaggedError<
	InstanceAdminQueryError,
	{ readonly brand: unique symbol }
>()("InstanceAdminQueryError", { cause: Schema.Unknown }) {}

export class InstanceAdminApi extends Context.Service<InstanceAdminApi>()(
	"@ryot-io/kernel-client/api/instance-admin/InstanceAdminApi",
	{
		make: Effect.gen(function* () {
			const api = yield* AdminApi;
			return {
				listLogs: (origin: ServerOrigin, token: string, after: string | undefined, limit: number) =>
					api.run(origin, token, (client) => client.serverLogs.list({ query: { limit, after } })),
				resetUser: (
					origin: ServerOrigin,
					token: string,
					request: ContractRequest<"instanceAdmin", "resetUser">,
				) => api.run(origin, token, (client) => client.instanceAdmin.resetUser(request)),
				deleteUser: (
					origin: ServerOrigin,
					token: string,
					request: ContractRequest<"instanceAdmin", "deleteUser">,
				) => api.run(origin, token, (client) => client.instanceAdmin.deleteUser(request)),
				reviewContentReport: (
					origin: ServerOrigin,
					token: string,
					request: ContractRequest<"contentReportsAdmin", "review">,
				) => api.run(origin, token, (client) => client.contentReportsAdmin.review(request)),
				setUserDisabled: (
					origin: ServerOrigin,
					token: string,
					request: ContractRequest<"instanceAdmin", "setUserDisabled">,
				) => api.run(origin, token, (client) => client.instanceAdmin.setUserDisabled(request)),
				resetUserPassword: (
					origin: ServerOrigin,
					token: string,
					request: ContractRequest<"instanceAdmin", "resetUserPassword">,
				) => api.run(origin, token, (client) => client.instanceAdmin.resetUserPassword(request)),
				startUserImpersonation: (
					origin: ServerOrigin,
					token: string,
					request: ContractRequest<"instanceAdmin", "startUserImpersonation">,
				) =>
					api.run(origin, token, (client) => client.instanceAdmin.startUserImpersonation(request)),
				downloadLogs: (
					origin: ServerOrigin,
					token: string,
					file?: ContractSuccess<"serverLogs", "list">["files"][number],
				) => {
					const fileName =
						file?.name ?? `ryot-server-logs-${new Date().toISOString().replaceAll(":", "-")}.zip`;
					const request =
						file === undefined
							? api.run(origin, token, (client) => client.serverLogs.createAllDownloadTicket())
							: api.run(origin, token, (client) =>
									client.serverLogs.createFileDownloadTicket({ params: { id: file.id } }),
								);
					return request.pipe(
						Effect.flatMap(({ url }) => api.download(resolveApiUrl(origin, url), fileName)),
					);
				},
				query: <A, Parameters extends PropertySchema>(
					origin: ServerOrigin,
					token: string,
					recipe: Recipe<A, Parameters>,
					argumentsValue: NoInfer<Recipe.Arguments<Recipe<A, Parameters>>>,
					options: Omit<ExecutionRequest, "source" | "arguments"> = {},
				) =>
					api
						.run(origin, token, (client) =>
							client.adminRyotql.execute({
								payload: {
									...options,
									arguments: argumentsValue,
									source: {
										kind: "inline",
										document: recipe.document,
										...(recipe.query === undefined ? {} : { query: recipe.query }),
									},
								},
							}),
						)
						.pipe(
							Effect.flatMap((response) => {
								const decoded = recipe.decode(response);
								return Result.isSuccess(decoded)
									? Effect.succeed(decoded.success)
									: Effect.fail(new InstanceAdminQueryError({ cause: decoded.failure }));
							}),
						),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
