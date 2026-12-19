import type { ContractPayload } from "@ryot-io/contract/client";
import { Context, Effect, Layer } from "effect";
import { HttpClient } from "effect/http";

import { AuthenticatedApi } from "./authenticated";
import { browserServerOrigin } from "./origin";
import { readSharedPage, visitPage } from "./public";
import type { ApiScope } from "./scope";

export class PublishingApi extends Context.Service<PublishingApi>()(
	"@ryot-io/kernel-client/api/publishing/PublishingApi",
	{
		make: Effect.gen(function* () {
			const api = yield* AuthenticatedApi;
			const http = yield* HttpClient.HttpClient;
			return {
				pages: (scope: ApiScope) => api.run(scope, (c) => c.publishing.pages()),
				dataset: (scope: ApiScope) => api.run(scope, (c) => c.publishing.dataset()),
				copy: (scope: ApiScope, payload: ContractPayload<"publishing", "copy">) =>
					api.run(scope, (c) => c.publishing.copy({ payload })),
				review: (scope: ApiScope, payload: ContractPayload<"publishing", "review">) =>
					api.run(scope, (c) => c.publishing.review({ payload })),
				records: (scope: ApiScope, payload: ContractPayload<"publishing", "records">) =>
					api.run(scope, (c) => c.publishing.records({ payload })),
				address: (scope: ApiScope, payload: ContractPayload<"publishing", "address">) =>
					api.run(scope, (c) => c.publishing.address({ payload })),
				addLink: (scope: ApiScope, payload: ContractPayload<"publishing", "addLink">) =>
					api.run(scope, (c) => c.publishing.addLink({ payload })),
				prepare: (scope: ApiScope, payload: ContractPayload<"publishing", "prepare">) =>
					api.run(scope, (c) => c.publishing.prepare({ payload })),
				publish: (scope: ApiScope, payload: ContractPayload<"publishing", "publish">) =>
					api.run(scope, (c) => c.publishing.publish({ payload })),
				read: (input: ContractPayload<"visitors", "read">) =>
					Effect.flatMap(browserServerOrigin, (origin) => readSharedPage(http, origin, input)),
				withdraw: (scope: ApiScope, payload: ContractPayload<"publishing", "withdraw">) =>
					api.run(scope, (c) => c.publishing.withdraw({ payload })),
				updateNow: (scope: ApiScope, payload: ContractPayload<"publishing", "updateNow">) =>
					api.run(scope, (c) => c.publishing.updateNow({ payload })),
				entryOptions: (scope: ApiScope, payload: ContractPayload<"publishing", "entryOptions">) =>
					api.run(scope, (c) => c.publishing.entryOptions({ payload })),
				visit: (
					input:
						ContractPayload<"visitors", "exchange"> | ContractPayload<"visitors", "publicPage">,
					initial?: string,
				) =>
					Effect.flatMap(browserServerOrigin, (origin) => visitPage(http, origin, input, initial)),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
