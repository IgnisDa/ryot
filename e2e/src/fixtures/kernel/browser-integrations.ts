import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { Effect } from "effect";

import { getSharedHarnessTarget, type HarnessTarget } from "~/support/harness-target";

import { createAuthenticatedClient } from "./auth";
import { installFixtureClientPlugin } from "./client-plugin";
import { createIntegration } from "./integrations";

/** A person with the fixture plugin and its browser integrations, which record web pages. */
export const createBrowserIntegrationUser = Effect.fnUntraced(function* (
	kinds: ReadonlyArray<"activity" | "playback">,
	target: HarnessTarget = getSharedHarnessTarget(),
) {
	const user = yield* createAuthenticatedClient(target);
	const { pluginId } = yield* installFixtureClientPlugin(user.client);
	for (const kind of kinds) {
		yield* createIntegration(user.client, {
			providerSpecifics: {},
			provider: { slug: `browser-${kind}`, owner: definitionOwner(pluginId) },
		});
	}
	return { ...user, pluginId };
});
