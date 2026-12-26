import { PluginId, type UserId } from "@ryot-io/contract/schema/brands";
import { Effect } from "effect";

import { makeAccountAdmission } from "#modules/mutations/account-admission";
import {
	findRevisionScriptForSession,
	PluginRuntimeResolver,
} from "#modules/plugins/catalog/runtime-resolver";
import { DatabaseSession } from "#platform/db/session";

import { SandboxRepository } from "../registry/repository";

export const makeFoldScripts = Effect.gen(function* () {
	const runtime = yield* PluginRuntimeResolver;
	const scripts = yield* SandboxRepository;
	const session = yield* DatabaseSession;
	const admission = yield* makeAccountAdmission;
	const findScript = findRevisionScriptForSession(session);
	const resolve = Effect.fn("FoldScripts.resolve")(function* (input: {
		userId: UserId;
		pluginId: string;
		scriptSlug: string;
	}) {
		const plugin = yield* runtime.findPluginAvailableToUser(input.userId, input.pluginId);
		if (!plugin) {
			return null;
		}
		const script = yield* findScript(plugin.pluginRevisionId, input.scriptSlug);
		if (script?.metadata.kind !== "fold") {
			return null;
		}
		const accountUserId = yield* admission.currentAccount(input.userId);
		const principal = yield* scripts
			.pinnedPrincipal(script.id, { type: "projection", userId: input.userId })
			.pipe(Effect.catchTag("SandboxRunError", () => Effect.succeed(null)));
		if (
			!principal?.pluginRevision ||
			principal.pluginRevision.id !== PluginId.make(input.pluginId)
		) {
			return null;
		}
		return { principal, accountUserId, pluginPin: principal.pluginRevision };
	});
	return { resolve };
});
