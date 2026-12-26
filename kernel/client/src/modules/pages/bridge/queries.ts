import type { PluginDraftIdentity } from "@ryot-io/contract/modules/plugins/drafts";
import {
	type ExecutionSource,
	stampExecutionSource,
} from "@ryot-io/contract/modules/ryotql/request";
import type { PluginRyotQLOutcome, PluginRyotQLRequest } from "@ryot-io/plugin-client-contract";
import { Effect } from "effect";

import {
	type AuthenticatedApi,
	type AuthenticatedApiError,
	bindAuthenticatedGroup,
} from "#/api/authenticated";
import { classifyRyotQLFailure } from "#/api/ryotql";
import type { ApiScope } from "#/api/scope";
import { executeSendingDocumentOnce } from "#/modules/pages/bridge/document-uploads";

export const pluginQueryOutcome = Effect.fn("pluginQueryOutcome")(function* (
	api: AuthenticatedApi["Service"],
	invocation: {
		readonly scope: ApiScope;
		/** The catalog namespace of the requesting document's code, which authored its inline text. */
		readonly namespace: string;
		/** The plugin draft a preview document reads through, which binds its inline and plugin sources. */
		readonly draft?: PluginDraftIdentity;
		readonly request: PluginRyotQLRequest;
		readonly storage: Parameters<typeof executeSendingDocumentOnce>[0]["storage"];
	},
) {
	const runRyotQL = bindAuthenticatedGroup(api, "ryotql");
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
			: executeSendingDocumentOnce({
					request: payload,
					scope: invocation.scope,
					storage: invocation.storage,
					execute: (sent) =>
						runRyotQL(invocation.scope, (group) => group.executePlugin({ payload: sent })),
				});
	const outcome = yield* program.pipe(
		Effect.match({
			onSuccess: (response) => ({ response, outcome: "success" }) as const,
			onFailure: (error) => ({ outcome: "failure", reason: classifyRyotQLFailure(error) }) as const,
		}),
	);
	return outcome satisfies PluginRyotQLOutcome;
});
