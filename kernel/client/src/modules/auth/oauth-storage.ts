import {
	PendingAuthorization,
	type PendingAuthorization as PendingAuthorizationValue,
	StoredTokenSet,
	type StoredTokenSet as StoredTokenSetValue,
} from "@ryot-io/contract/oauth";
import { Clock, Context, Effect, Layer, Schema } from "effect";

import { normalizeServerOrigin, type ServerOrigin } from "#/api/origin";
import { isNativePlatform } from "#/modules/navigation/native-navigation";

const SECURE_KEY_PREFIX = "ryot_";
const PENDING_AUTHORIZATION_TTL_MS = 24 * 60 * 60 * 1000;
const OAUTH_PENDING_PREFIX = "ryot:oauth:pending:";
const OAUTH_TOKEN_PREFIX = "ryot:oauth:tokens:";

export type OAuthStorageAdapter = {
	readonly keys: Effect.Effect<readonly string[], OAuthStorageError>;
	readonly removeItem: (key: string) => Effect.Effect<void, OAuthStorageError>;
	readonly getItem: (key: string) => Effect.Effect<null | string, OAuthStorageError>;
	readonly setItem: (key: string, value: string) => Effect.Effect<void, OAuthStorageError>;
};

export class OAuthStorageError extends Schema.TaggedError<
	OAuthStorageError,
	{ readonly brand: unique symbol }
>()("OAuthStorageError", {
	cause: Schema.optionalKey(Schema.Unknown),
	reason: Schema.Literals(["read-failed", "write-failed"]),
}) {}

export const oauthPendingKey = (origin: string, state: string) =>
	`${OAUTH_PENDING_PREFIX}${encodeURIComponent(normalizeServerOrigin(origin))}:${state}`;
export const oauthTokenKey = (origin: ServerOrigin) => `${OAUTH_TOKEN_PREFIX}${origin}`;

const attemptStorage = <A>(reason: OAuthStorageError["reason"], evaluate: () => A) =>
	Effect.try({ try: evaluate, catch: (cause) => new OAuthStorageError({ cause, reason }) });

const browserOAuthStorage = (): OAuthStorageAdapter => {
	const storage = typeof sessionStorage === "undefined" ? undefined : sessionStorage;
	if (typeof localStorage !== "undefined") {
		const oldTokens = Object.keys(localStorage).filter((key) => key.startsWith(OAUTH_TOKEN_PREFIX));
		for (const key of oldTokens) {
			localStorage.removeItem(key);
		}
	}
	return {
		removeItem: (key) => attemptStorage("write-failed", () => storage?.removeItem(key)),
		getItem: (key) => attemptStorage("read-failed", () => storage?.getItem(key) ?? null),
		setItem: (key, value) => attemptStorage("write-failed", () => storage?.setItem(key, value)),
		keys: attemptStorage("read-failed", () =>
			Array.from({ length: storage?.length ?? 0 }, (_, index) => storage?.key(index)).filter(
				(key): key is string => typeof key === "string",
			),
		),
	};
};

class SecureStorageSetupError extends Schema.TaggedError<
	SecureStorageSetupError,
	{ readonly brand: unique symbol }
>()("SecureStorageSetupError", { cause: Schema.Unknown }) {}

const attemptSetup = <A>(evaluate: () => Promise<A>) =>
	Effect.tryPromise({ try: evaluate, catch: (cause) => new SecureStorageSetupError({ cause }) });

const setupSecureStorage = Effect.gen(function* () {
	const { SecureStorage, KeychainAccess } = yield* attemptSetup(
		() => import("@aparajita/capacitor-secure-storage"),
	);
	yield* attemptSetup(() => SecureStorage.setKeyPrefix(SECURE_KEY_PREFIX));
	yield* attemptSetup(() => SecureStorage.setSynchronize(false));
	yield* attemptSetup(() =>
		SecureStorage.setDefaultKeychainAccess(KeychainAccess.afterFirstUnlockThisDeviceOnly),
	);
	return SecureStorage;
});

const secureOAuthStorage = Effect.gen(function* () {
	// Capacitor configuration must finish before any storage operation; defer it until first use.
	const ready = yield* Effect.cached(setupSecureStorage);
	const attempt = <A>(
		reason: OAuthStorageError["reason"],
		operation: (storage: Effect.Success<typeof setupSecureStorage>) => Promise<A>,
	) =>
		ready.pipe(
			Effect.mapError(({ cause }) => new OAuthStorageError({ cause, reason })),
			Effect.flatMap((storage) =>
				Effect.tryPromise({
					try: () => operation(storage),
					catch: (cause) => new OAuthStorageError({ cause, reason }),
				}),
			),
		);
	return {
		keys: attempt("read-failed", (storage) => storage.keys()),
		getItem: (key) => attempt("read-failed", (storage) => storage.getItem(key)),
		removeItem: (key) => attempt("write-failed", (storage) => storage.removeItem(key)),
		setItem: (key, value) => attempt("write-failed", (storage) => storage.setItem(key, value)),
	} satisfies OAuthStorageAdapter;
});

const isFresh = (pending: PendingAuthorizationValue, now: number) =>
	now - pending.createdAt <= PENDING_AUTHORIZATION_TTL_MS;

const makeStorage = (adapter: OAuthStorageAdapter): OAuthStorage["Service"] => {
	const pendingJson = Schema.fromJsonString(PendingAuthorization);
	const tokenJson = Schema.fromJsonString(StoredTokenSet);
	const evict = (key: string) => adapter.removeItem(key).pipe(Effect.ignore);
	const readUnverified = (key: string) =>
		adapter.getItem(key).pipe(Effect.orElseSucceed(() => undefined));
	const decodeOrEvict = <A>(schema: Schema.Codec<A, string>, key: string, value: string) =>
		Schema.decodeEffect(schema)(value).pipe(Effect.catch(() => Effect.as(evict(key), null)));
	const readPending = (key: string) =>
		Effect.gen(function* () {
			const value = yield* readUnverified(key);
			if (value === undefined || value === null) {
				return value;
			}
			return yield* decodeOrEvict(pendingJson, key, value);
		});
	const getPending = (origin: ServerOrigin, state: string) =>
		Effect.gen(function* () {
			const key = oauthPendingKey(origin, state);
			const pending = yield* readPending(key);
			if (pending === undefined || pending === null) {
				return null;
			}
			if (!isFresh(pending, yield* Clock.currentTimeMillis)) {
				yield* evict(key);
				return null;
			}
			return pending;
		});
	const prunePending = (origin: string) =>
		Effect.gen(function* () {
			const prefix = `${OAUTH_PENDING_PREFIX}${encodeURIComponent(normalizeServerOrigin(origin))}:`;
			const keys = yield* adapter.keys.pipe(Effect.orElseSucceed((): readonly string[] => []));
			const now = yield* Clock.currentTimeMillis;
			yield* Effect.forEach(
				keys.filter((key) => key.startsWith(prefix)),
				(key) =>
					Effect.gen(function* () {
						const pending = yield* readPending(key);
						if (pending !== undefined && pending !== null && !isFresh(pending, now)) {
							yield* evict(key);
						}
					}),
				{ discard: true },
			);
		});
	return {
		getPending,
		removeTokenSet: (origin) => adapter.removeItem(oauthTokenKey(origin)),
		removePending: (origin, state) => evict(oauthPendingKey(origin, state)),
		takePending: (origin, state) =>
			Effect.gen(function* () {
				const pending = yield* getPending(origin, state);
				if (pending === null) {
					return null;
				}
				yield* evict(oauthPendingKey(origin, state));
				return pending;
			}),
		setTokenSet: (origin, tokenSet) =>
			Schema.encodeEffect(tokenJson)(tokenSet).pipe(
				Effect.mapError((cause) => new OAuthStorageError({ cause, reason: "write-failed" })),
				Effect.flatMap((value) => adapter.setItem(oauthTokenKey(origin), value)),
			),
		getTokenSet: (origin) =>
			Effect.gen(function* () {
				const key = oauthTokenKey(origin);
				const value = yield* readUnverified(key);
				if (value === undefined || value === null) {
					return null;
				}
				return yield* decodeOrEvict(tokenJson, key, value);
			}),
		clearPending: (origin) =>
			Effect.gen(function* () {
				const prefix = `${OAUTH_PENDING_PREFIX}${encodeURIComponent(origin)}:`;
				const keys = yield* adapter.keys.pipe(Effect.orElseSucceed((): readonly string[] => []));
				yield* Effect.forEach(
					keys.filter((key) => key.startsWith(prefix)),
					evict,
					{ discard: true },
				);
			}),
		setPending: (pending) =>
			Effect.gen(function* () {
				yield* prunePending(pending.serverOrigin);
				const value = yield* Schema.encodeEffect(pendingJson)(pending).pipe(
					Effect.mapError((cause) => new OAuthStorageError({ cause, reason: "write-failed" })),
				);
				yield* adapter.setItem(oauthPendingKey(pending.serverOrigin, pending.state), value);
			}),
	};
};

export class OAuthStorage extends Context.Service<
	OAuthStorage,
	{
		readonly clearPending: (origin: ServerOrigin) => Effect.Effect<void>;
		readonly removePending: (origin: ServerOrigin, state: string) => Effect.Effect<void>;
		readonly removeTokenSet: (origin: ServerOrigin) => Effect.Effect<void, OAuthStorageError>;
		readonly getTokenSet: (origin: ServerOrigin) => Effect.Effect<null | StoredTokenSetValue>;
		readonly setPending: (
			pending: PendingAuthorizationValue,
		) => Effect.Effect<void, OAuthStorageError>;
		readonly getPending: (
			origin: ServerOrigin,
			state: string,
		) => Effect.Effect<null | PendingAuthorizationValue>;
		readonly takePending: (
			origin: ServerOrigin,
			state: string,
		) => Effect.Effect<null | PendingAuthorizationValue>;
		readonly setTokenSet: (
			origin: ServerOrigin,
			tokenSet: StoredTokenSetValue,
		) => Effect.Effect<void, OAuthStorageError>;
	}
>()("@ryot-io/kernel-client/modules/auth/oauth-storage/OAuthStorage") {
	static readonly layer = Layer.effect(
		this,
		Effect.suspend(() =>
			isNativePlatform() ? secureOAuthStorage : Effect.sync(browserOAuthStorage),
		).pipe(Effect.map(makeStorage)),
	);
}

export const oauthStorageLayer = (adapter: OAuthStorageAdapter) =>
	Layer.succeed(OAuthStorage, makeStorage(adapter));
