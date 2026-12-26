import type { Entitlements } from "@ryot-io/contract/schema/entitlement";
import { resolveWeekStart } from "@ryot-io/contract/schema/user-preferences";
import type { PluginAccount } from "@ryot-io/plugin-client-contract";
import { userSettingsRecipe } from "@ryot-io/ryotql-recipes/user-settings";
import { Effect } from "effect";

import { type AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";

/** What plugin and shared components need to know about the signed-in person. */
export const loadAccount = (input: {
	readonly scope: ApiScope;
	readonly api: AuthenticatedApi["Service"];
	readonly entitlements: Effect.Effect<Entitlements>;
}) =>
	Effect.all(
		[
			bindAuthenticatedGroup(input.api, "ryotql")(input.scope, (group) =>
				group.execute({
					payload: { source: { kind: "inline", document: userSettingsRecipe.document } },
				}),
			).pipe(Effect.flatMap((response) => Effect.fromResult(userSettingsRecipe.decode(response)))),
			input.entitlements,
		],
		{ concurrency: "unbounded" },
	).pipe(
		Effect.map(([{ preferences }, entitlements]): PluginAccount => ({
			entitlements,
			preferences: {
				ratingScale: preferences.ratingScale,
				timeZone: preferences.reportingTimeZone,
				weekStart: resolveWeekStart(preferences),
			},
		})),
	);
