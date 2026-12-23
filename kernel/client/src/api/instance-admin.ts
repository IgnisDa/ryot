import type { ContractSuccess } from "@ryot-io/contract/client";
import type { ExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import type { Recipe } from "@ryot-io/ryotql";
import { Effect, Result, Schema } from "effect";

import type { AdminApiService } from "#/api/admin";
import { resolveApiUrl, type ServerOrigin } from "#/api/origin";

export class InstanceAdminQueryError extends Schema.TaggedError<
	InstanceAdminQueryError,
	{ readonly brand: unique symbol }
>()("InstanceAdminQueryError", { cause: Schema.Unknown }) {}

export const downloadAdminLogs = (
	api: AdminApiService,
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
};

export const queryAdmin = <A, Parameters extends PropertySchema>(
	api: AdminApiService,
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
		);
