import type { ContractRequest } from "@ryot-io/contract/client";
import { Context, Effect, Layer } from "effect";

import { AuthenticatedApi } from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";

export class UpgradeReportApi extends Context.Service<UpgradeReportApi>()(
	"@ryot-io/kernel-client/api/upgrade-report/UpgradeReportApi",
	{
		make: Effect.gen(function* () {
			const api = yield* AuthenticatedApi;
			return {
				list: (scope: ApiScope, request: ContractRequest<"upgradeReport", "list">) =>
					api.run(scope, (client) => client.upgradeReport.list(request)),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
