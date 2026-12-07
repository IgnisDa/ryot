import { type BrowserSessionProfile, StoredTokenSet } from "@ryot-app/contract/oauth";
import { createListeners } from "@ryot-app/ts-utils/listeners";
import { Schema, Semaphore } from "effect";

import type { ServerOrigin } from "#/api/origin";
import type { AuthSessionSnapshot, SettledAuthSession } from "#/modules/auth/service";
import { makeSingleFlight } from "#/modules/auth/single-flight";
import type { OAuthTokenError } from "#/modules/auth/token-service";

const equivalentTokens = Schema.toEquivalence(Schema.NullOr(StoredTokenSet));
const makeAuthorization = (
	tokens: null | StoredTokenSet,
	browser: null | BrowserSessionProfile = null,
) => ({
	tokens,
	browser,
	resolution: makeSingleFlight<SettledAuthSession, OAuthTokenError>(),
	refresh: makeSingleFlight<null | StoredTokenSet, OAuthTokenError>(),
});

export type Authorization = ReturnType<typeof makeAuthorization>;

const makeServerAuthorization = () => {
	let current = makeAuthorization(null);
	let restoreAllowed = true;
	let snapshot: AuthSessionSnapshot = { status: "pending" };
	const listeners = createListeners();
	const mutex = Semaphore.makeUnsafe(1);
	const publish = (authorization: Authorization, next: AuthSessionSnapshot) => {
		if (
			current !== authorization ||
			(snapshot.status === next.status && next.status !== "authenticated")
		) {
			return;
		}
		snapshot = next;
		listeners.notify();
	};
	const adopt = (tokens: null | StoredTokenSet, browser: null | BrowserSessionProfile = null) => {
		current = makeAuthorization(tokens, browser);
		publish(current, { status: tokens === null && browser === null ? "missing" : "pending" });
		return current;
	};
	return {
		mutex,
		publish,
		get current() {
			return current;
		},
		isCurrent: (authorization: Authorization) => authorization === current,
		store: { getSnapshot: () => snapshot, subscribe: listeners.subscribe },
		replace: (tokens: null | StoredTokenSet) => {
			restoreAllowed = tokens !== null;
			return adopt(tokens);
		},
		replaceBrowser: (profile: BrowserSessionProfile) => {
			restoreAllowed = true;
			return adopt(null, profile);
		},
		observe: (tokens: null | StoredTokenSet) =>
			!restoreAllowed || equivalentTokens(tokens, current.tokens) ? current : adopt(tokens),
		observeBrowser: (profile: null | BrowserSessionProfile) => {
			if (!restoreAllowed) {
				return current;
			}
			if (profile?.session !== current.browser?.session) {
				return adopt(null, profile);
			}
			current.browser = profile;
			return current;
		},
	};
};

export const makeAuthorizationState = () => {
	const servers = new Map<ServerOrigin, ReturnType<typeof makeServerAuthorization>>();
	return {
		forServer: (origin: ServerOrigin) => {
			const existing = servers.get(origin);
			if (existing) {
				return existing;
			}
			const created = makeServerAuthorization();
			servers.set(origin, created);
			return created;
		},
	};
};
