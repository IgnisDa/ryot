import type { PluginDraftIdentity } from "@ryot-io/contract/modules/plugins/drafts";
import {
	type ExecutionSource,
	stampExecutionSource,
} from "@ryot-io/contract/modules/ryotql/request";
import type { PluginRyotQLOutcome, PluginRyotQLRequest } from "@ryot-io/plugin-client-contract";
import { Context, Effect, Layer } from "effect";

import {
	AuthenticatedApi,
	type AuthenticatedApiError,
	bindAuthenticatedGroup,
} from "#/api/authenticated";
import { classifyRyotQLFailure } from "#/api/ryotql";
import type { ApiScope } from "#/api/scope";

export class PluginQueriesService extends Context.Service<PluginQueriesService>()(
	"@ryot-io/kernel-client/modules/pages/bridge/queries/PluginQueriesService",
	{
		make: Effect.gen(function* () {
			const runRyotQL = bindAuthenticatedGroup(yield* AuthenticatedApi, "ryotql");
			const query = Effect.fn("PluginQueriesService.query")(function* (invocation: {
				readonly scope: ApiScope;
				/** The catalog namespace of the requesting document's code, which authored its inline text. */
				readonly namespace: string;
				/** The plugin draft a preview document reads through, which binds its inline and plugin sources. */
				readonly draft?: PluginDraftIdentity;
				readonly request: PluginRyotQLRequest;
			}) {
				const { draft, request } = invocation;
				const stamped = stampExecutionSource(invocation.namespace, request.request.source);
				let source: ExecutionSource = stamped;
				if (draft !== undefined) {
					if (stamped.kind !== "inline" && stamped.kind !== "plugin") {
						return { outcome: "failure", reason: "query-failed" } as const;
					}
					source = {
						source: stamped,
						kind: "plugin-draft",
						pluginId: draft.pluginId,
						revisionId: draft.revisionId,
						draftRevision: draft.draftRevision,
					};
				}
				const payload = { ...request.request, source };
				const program: Effect.Effect<
					Extract<PluginRyotQLOutcome, { readonly outcome: "success" }>["response"],
					AuthenticatedApiError
				> =
					request.action === "describe"
						? runRyotQL(invocation.scope, (group) => group.describePlugin({ payload }))
						: runRyotQL(invocation.scope, (group) => group.executePlugin({ payload }));
				const outcome = yield* program.pipe(
					Effect.match({
						onSuccess: (response) => ({ response, outcome: "success" }) as const,
						onFailure: (error) =>
							({ outcome: "failure", reason: classifyRyotQLFailure(error) }) as const,
					}),
				);
				return outcome satisfies PluginRyotQLOutcome;
			});

			return { query };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
