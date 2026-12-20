import { type BrowserSessionProfile, StoredTokenSet } from "@ryot-io/contract/oauth";
import { createListeners } from "@ryot-io/ts-utils/listeners";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Schema, Semaphore } from "effect";

import type { ServerOrigin } from "#/api/origin";
import type { AuthSessionSnapshot, SettledAuthSession } from "#/modules/auth/service";
import { makeSingleFlight } from "#/modules/auth/single-flight";
import { oauthTokenSessionKey } from "#/modules/auth/token-identity";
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
	let login = { id: createUuid() };
	const loginListeners = createListeners();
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
	const adopt = (
		tokens: null | StoredTokenSet,
		browser: null | BrowserSessionProfile = null,
		sameLogin = false,
	) => {
		current = makeAuthorization(tokens, browser);
		if (sameLogin) {
			return current;
		}
		login = { id: createUuid() };
		publish(current, { status: tokens === null && browser === null ? "missing" : "pending" });
		loginListeners.notify();
		return current;
	};
	return {
		mutex,
		publish,
		get login() {
			return login;
		},
		get current() {
			return current;
		},
		subscribeLogin: loginListeners.subscribe,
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
		observe: (tokens: null | StoredTokenSet) => {
			if (!restoreAllowed || equivalentTokens(tokens, current.tokens)) {
				return current;
			}
			const key = oauthTokenSessionKey(tokens);
			return adopt(tokens, null, key !== null && key === oauthTokenSessionKey(current.tokens));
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
