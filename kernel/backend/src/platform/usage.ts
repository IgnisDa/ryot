import { USAGE_PLACE_HEADER, UsagePlace } from "@ryot-io/contract/modules/account/usage";
import type { AutomationSource } from "@ryot-io/contract/modules/automations/lifecycle";
import { type AuthorizationContext, isFirstPartyCredential } from "@ryot-io/contract/oauth";
import type { ImportRunId, UserId } from "@ryot-io/contract/schema/brands";
import { Context, Effect, Schema } from "effect";

/** What started a write: a place in the app, the assistant, or another app the person connected. */
export type UsageOrigin = UsagePlace | "assistant" | "other-app";

/** The origin of the writes a fiber makes, or `undefined` for writes nobody made by hand. */
export const CurrentUsageOrigin = Context.Reference<undefined | UsageOrigin>(
	"@ryot-io/kernel-backend/platform/usage/CurrentUsageOrigin",
	{ defaultValue: () => undefined },
);

const isPlace = Schema.is(UsagePlace);

export const requestUsageOrigin = (
	headers: Readonly<Record<string, string | undefined>>,
	authorization: AuthorizationContext,
): undefined | UsageOrigin => {
	if (authorization.accessClass !== "standard" || authorization.impersonation) {
		return undefined;
	}
	if (!isFirstPartyCredential(authorization.credential)) {
		return "other-app";
	}
	const place = headers[USAGE_PLACE_HEADER];
	return isPlace(place) ? place : "other";
};

/** One item or event a commit wrote. `pluginId` is null for the kernel's own schemas. */
export type UsageWrite = {
	readonly event?: string;
	readonly entity: string;
	readonly pluginId: null | string;
	readonly change: "added" | "changed" | "removed";
};

/** Told about finished work so that it can be counted; it never fails or changes that work. */
export const UsageObserver = Context.Reference<{
	readonly importEnded: (run: {
		readonly userId: UserId;
		readonly runId: ImportRunId;
	}) => Effect.Effect<void>;
	readonly wrote: (commit: {
		readonly userId: UserId;
		readonly source: AutomationSource;
		readonly writes: ReadonlyArray<UsageWrite>;
	}) => Effect.Effect<void>;
}>("@ryot-io/kernel-backend/platform/usage/UsageObserver", {
	defaultValue: () => ({ wrote: () => Effect.void, importEnded: () => Effect.void }),
});
