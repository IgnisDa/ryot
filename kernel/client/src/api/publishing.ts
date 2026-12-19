import type { ContractPayload } from "@ryot-io/contract/client";
import { Context, Effect, Layer } from "effect";
import { HttpClient } from "effect/http";

import { AuthenticatedApi } from "./authenticated";
import { browserServerOrigin } from "./origin";
import { readSharedRows, visitPage } from "./public";
import type { ApiScope } from "./scope";

export class PublishingApi extends Context.Service<PublishingApi>()(
	"@ryot-io/kernel-client/api/publishing/PublishingApi",
	{
		make: Effect.gen(function* () {
			const api = yield* AuthenticatedApi;
			const http = yield* HttpClient.HttpClient;
			return {
				pages: (scope: ApiScope) => api.run(scope, (c) => c.publishing.pages()),
				sources: (scope: ApiScope) => api.run(scope, (c) => c.publishing.sources()),
				page: (scope: ApiScope, page: string) =>
					api.run(scope, (c) => c.publishing.page({ params: { page } })),
				save: (scope: ApiScope, payload: ContractPayload<"publishing", "save">) =>
					api.run(scope, (c) => c.publishing.save({ payload })),
				link: (scope: ApiScope, payload: ContractPayload<"publishing", "link">) =>
					api.run(scope, (c) => c.publishing.link({ payload })),
				start: (scope: ApiScope, payload: ContractPayload<"publishing", "start">) =>
					api.run(scope, (c) => c.publishing.start({ payload })),
				remove: (scope: ApiScope, payload: ContractPayload<"publishing", "remove">) =>
					api.run(scope, (c) => c.publishing.remove({ payload })),
				addLink: (scope: ApiScope, payload: ContractPayload<"publishing", "addLink">) =>
					api.run(scope, (c) => c.publishing.addLink({ payload })),
				preview: (scope: ApiScope, payload: ContractPayload<"publishing", "preview">) =>
					api.run(scope, (c) => c.publishing.preview({ payload })),
				publish: (scope: ApiScope, payload: ContractPayload<"publishing", "publish">) =>
					api.run(scope, (c) => c.publishing.publish({ payload })),
				rows: (input: ContractPayload<"visitors", "rows">) =>
					Effect.flatMap(browserServerOrigin, (origin) => readSharedRows(http, origin, input)),
				audience: (scope: ApiScope, payload: ContractPayload<"publishing", "audience">) =>
					api.run(scope, (c) => c.publishing.audience({ payload })),
				duplicate: (scope: ApiScope, payload: ContractPayload<"publishing", "duplicate">) =>
					api.run(scope, (c) => c.publishing.duplicate({ payload })),
				resetLink: (scope: ApiScope, payload: ContractPayload<"publishing", "resetLink">) =>
					api.run(scope, (c) => c.publishing.resetLink({ payload })),
				removeLink: (scope: ApiScope, payload: ContractPayload<"publishing", "removeLink">) =>
					api.run(scope, (c) => c.publishing.removeLink({ payload })),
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
