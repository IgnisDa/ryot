import type { ContractRequest } from "@ryot-io/contract/client";
import { Context, Effect, Layer } from "effect";

import { AuthenticatedApi } from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";

export class ContentReportsApi extends Context.Service<ContentReportsApi>()(
	"@ryot-io/kernel-client/api/content-reports/ContentReportsApi",
	{
		make: Effect.gen(function* () {
			const api = yield* AuthenticatedApi;
			return {
				flagEntity: (scope: ApiScope, request: ContractRequest<"contentReports", "flagEntity">) =>
					api.run(scope, (client) => client.contentReports.flagEntity(request)),
				showEntity: (scope: ApiScope, request: ContractRequest<"contentReports", "showEntity">) =>
					api.run(scope, (client) => client.contentReports.showEntity(request)),
				reportPlugin: (
					scope: ApiScope,
					request: ContractRequest<"contentReports", "reportPlugin">,
				) => api.run(scope, (client) => client.contentReports.reportPlugin(request)),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
