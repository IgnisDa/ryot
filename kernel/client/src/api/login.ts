import { makeRyotRuntime } from "@ryot-io/plugin-client-sdk/runtime";
import { Context, Effect, Stream } from "effect";

import { createKernelRyotClient } from "#/api/ryot-client";
import type { ApiScope } from "#/api/scope";
import { KernelHostServices } from "#/host-services";
import { openUsage } from "#/modules/analytics/usage";
import { OAuthTokenService } from "#/modules/auth/token-service";
import { BackgroundSubmissionService } from "#/modules/background-submissions/service";
import { EntityWatchService } from "#/modules/entity-watches/service";
import { ExternalLinks } from "#/modules/external-links/service";
import type { ThemeStore } from "#/modules/theme/store";
import type { ClientRuntime } from "#/runtime";

const createLogin = (
	runtime: ClientRuntime,
	theme: ThemeStore,
	scope: ApiScope & { readonly loginId: string },
	authorization: ReturnType<OAuthTokenService["Service"]["authorization"]["forServer"]>,
	onExpired: () => void,
) => {
	const id = scope.loginId;
	const client = createKernelRyotClient(runtime, scope, theme, runtime.runSync(ExternalLinks).open);
	const ryotRuntime = makeRyotRuntime(client);
	const hostServices = { scope, runtime };
	const isCurrent = () => scope.loginId === authorization.login.id;
	const usage = openUsage(runtime, scope, client.mutationCompleted);
	const tray = runtime.runSync(
		Effect.flatMap(BackgroundSubmissionService, (service) =>
			service.open({
				scope,
				onSucceeded: () => ryotRuntime.runFork(client.mutationCompleted.refresh),
				onOffersClosed: (used) =>
					usage.track({ action: used ? "follow-up-used" : "follow-up-ignored" }),
			}),
		),
	);

	let closed = false;
	let mounts = 0;
	let lifetime: undefined | AbortController;
	const close = () => {
		closed = true;
		tray.dispose();
		usage.dispose();
		lifetime?.abort();
	};
	const mount = () => {
		mounts += 1;
		if (!isCurrent()) {
			close();
			onExpired();
		} else if (!lifetime && !closed) {
			lifetime = new AbortController();
			runtime.runFork(
				Effect.acquireUseRelease(
					Effect.gen(function* () {
						const watches = yield* EntityWatchService;
						const release = watches.acquire(scope);
						const unsubscribe = authorization.subscribeLogin(() => {
							if (!isCurrent()) {
								close();
								onExpired();
							}
						});
						return { watches, release, unsubscribe };
					}),
					({ watches }) =>
						Stream.runForEach(watches.derivedDataUpdates(scope), () =>
							Effect.sync(client.mutationCompleted.hint),
						).pipe(Effect.andThen(Effect.never)),
					({ release, unsubscribe }) =>
						Effect.sync(() => {
							unsubscribe();
							release();
							close();
						}).pipe(Effect.andThen(ryotRuntime.disposeEffect)),
				),
				{ signal: lifetime.signal },
			);
		}
		return () => {
			mounts -= 1;
			if (closed) {
				return;
			}
			runtime.runFork(
				Effect.yieldNow.pipe(
					Effect.andThen(
						Effect.sync(() => {
							if (mounts === 0) {
								close();
							}
						}),
					),
				),
			);
		};
	};

	return {
		id,
		tray,
		mount,
		usage,
		scope,
		client,
		isCurrent,
		ryotRuntime,
		hostServices,
		isClosed: () => closed,
		subscribe: authorization.subscribeLogin,
		providerServices: Context.make(KernelHostServices, hostServices),
	};
};

export type ClientLogin = ReturnType<typeof createLogin>;

export const clientLoginFor = (
	runtime: ClientRuntime,
	theme: ThemeStore,
	onExpired: () => void,
) => {
	const logins = new WeakMap<object, ClientLogin>();
	return ({ userId, serverUrl }: ApiScope) => {
		const authorization = runtime.runSync(OAuthTokenService).authorization.forServer(serverUrl);
		const identity = authorization.login;
		const current = logins.get(identity);
		if (current?.scope.userId === userId && !current.isClosed()) {
			return current;
		}
		const login = createLogin(
			runtime,
			theme,
			{ userId, serverUrl, loginId: identity.id },
			authorization,
			onExpired,
		);
		logins.set(identity, login);
		return login;
	};
};
