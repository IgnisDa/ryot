import { Browser } from "@capacitor/browser";
import type { ContractPayload } from "@ryot-io/contract/client";
import {
	OAUTH_CONNECTION_RETURN_PATH,
	OAuthConnectionNotFoundError,
	OAuthConnectionRequestError,
	type OAuthConnectionStatus,
} from "@ryot-io/contract/modules/oauth-connections/schemas";
import type { DeclarationReference } from "@ryot-io/contract/modules/plugins/references";
import type { IntegrationId, OAuthConnectionId } from "@ryot-io/contract/schema/brands";
import { EntitlementRequired } from "@ryot-io/contract/schema/entitlement";
import { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyot } from "@ryot-io/plugin-client-sdk/react";
import type {
	SchemaOAuthConnect,
	SchemaOAuthConnectOutcome,
} from "@ryot-io/plugin-ui-sdk/schema-form";
import { oauthConnectionStatusRecipe } from "@ryot-io/ryotql-recipes/oauth-connections";
import { useRouteContext } from "@tanstack/react-router";
import {
	Context,
	Deferred,
	Duration,
	Effect,
	Exit,
	Layer,
	Match,
	Option,
	Queue,
	Result,
	Schedule,
	Schema,
} from "effect";

import {
	AuthenticatedApi,
	AuthenticatedApiError,
	bindAuthenticatedGroup,
} from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";
import { RuntimeOAuthClientService } from "#/modules/auth/runtime-client";
import { AuthService } from "#/modules/auth/service";
import { demoProtectionMessage, useIsDemoSession } from "#/modules/demo-protection";
import { decodeOAuthReturnFragment } from "#/modules/integrations/oauth-return";
import { DeepLinkClaims } from "#/modules/navigation/deep-link";
import { nativeListener } from "#/modules/navigation/native-navigation";

const ATTEMPT_TIMEOUT = Duration.minutes(10);
const NATIVE_RETURN_GRACE = Duration.seconds(5);
const POLL_SCHEDULE = Schedule.min([
	Schedule.exponential(Duration.seconds(1)),
	Schedule.spaced(Duration.seconds(5)),
]);

const MESSAGES = {
	busy: kernelMessage("client.integrations.oauth.busy"),
	failed: kernelMessage("ui.oauth-field.connect-failed"),
	browser: kernelMessage("client.integrations.oauth.browser"),
	expired: kernelMessage("client.integrations.oauth.expired"),
	missing: kernelMessage("client.integrations.oauth.missing"),
	signedOut: kernelMessage("client.integrations.oauth.signed-out"),
	unavailable: kernelMessage("client.integrations.oauth.unavailable"),
	proRequired: kernelMessage("client.integrations.oauth.pro-required"),
	popupBlocked: kernelMessage("client.integrations.oauth.popup-blocked"),
	notAuthorized: kernelMessage("client.integrations.oauth.not-authorized"),
	tokenExchange: kernelMessage("client.integrations.oauth.token-exchange"),
	notConfigured: kernelMessage("client.integrations.oauth.not-configured"),
} as const;

export type OAuthPopup = { opener: unknown; close: () => void; location: { href: string } };

export type OAuthConnectInput = {
	readonly field: string;
	readonly scope: ApiScope;
	readonly signal: AbortSignal;
	readonly integrationId?: IntegrationId;
	readonly integrationProvider: DeclarationReference;
};

type PollOutcome = OAuthConnectOutcome | { readonly kind: "pending" };

type SettledOutcome = Exclude<PollOutcome, { readonly kind: "pending" }>;

type NativeReturn =
	{ readonly kind: "failed" } | { readonly kind: "secret"; readonly secret: string };

type OAuthConnectOutcome =
	| { readonly kind: "failed"; readonly message: Message }
	| Exclude<SchemaOAuthConnectOutcome, { readonly kind: "failed" }>;

class OAuthConnectFailed extends Schema.TaggedError<
	OAuthConnectFailed,
	{ readonly brand: unique symbol }
>()("OAuthConnectFailed", { reason: Message }) {}

export class OAuthConnectPlatform extends Context.Service<
	OAuthConnectPlatform,
	{
		readonly openPopup: () => null | OAuthPopup;
		readonly onWake: (handler: () => void) => () => void;
		readonly browser: {
			readonly close: Effect.Effect<void>;
			readonly open: (url: string) => Effect.Effect<void, OAuthConnectFailed>;
			readonly onFinished: (handler: () => void) => Effect.Effect<() => void, OAuthConnectFailed>;
		};
	}
>()("@ryot-io/kernel-client/modules/integrations/oauth-connect/OAuthConnectPlatform") {
	static readonly layer = Layer.succeed(this, {
		openPopup: () => window.open("about:blank", "_blank", "popup,width=520,height=720"),
		onWake: (handler) => {
			document.addEventListener("visibilitychange", handler);
			window.addEventListener("focus", handler);
			return () => {
				document.removeEventListener("visibilitychange", handler);
				window.removeEventListener("focus", handler);
			};
		},
		browser: {
			close: Effect.promise(() => Browser.close()).pipe(Effect.ignoreCause),
			open: (url) =>
				Effect.tryPromise({
					try: () => Browser.open({ url }),
					catch: () => new OAuthConnectFailed({ reason: MESSAGES.browser }),
				}),
			onFinished: (handler) =>
				nativeListener(
					Effect.tryPromise({
						try: () => Browser.addListener("browserFinished", handler),
						catch: () => new OAuthConnectFailed({ reason: MESSAGES.browser }),
					}),
				),
		},
	});
}

const failed = (message: Message) =>
	({ message, kind: "failed" }) as const satisfies OAuthConnectOutcome;

const cancelled = { kind: "cancelled" } as const satisfies OAuthConnectOutcome;

const isSettled = (outcome: PollOutcome): outcome is SettledOutcome => outcome.kind !== "pending";

const isHttpsUrl = (value: string) => URL.parse(value)?.protocol === "https:";

const apiCause = (error: unknown) => (error instanceof AuthenticatedApiError ? error.cause : error);

const requestFailureMessage = (error: unknown): Message => {
	const cause = apiCause(error);
	if (error instanceof OAuthConnectFailed) {
		return error.reason;
	}
	if (cause instanceof OAuthConnectionNotFoundError) {
		return MESSAGES.missing;
	}
	if (cause instanceof AuthUnauthorized) {
		return MESSAGES.signedOut;
	}
	if (cause instanceof EntitlementRequired) {
		return MESSAGES.proRequired;
	}
	if (!(cause instanceof OAuthConnectionRequestError)) {
		return MESSAGES.failed;
	}
	return Match.value(cause.reason).pipe(
		Match.when({ code: "oauth-client-not-configured" }, () => MESSAGES.notConfigured),
		Match.when({ code: "oauth-token-exchange-failed" }, () => MESSAGES.tokenExchange),
		Match.when({ code: "too-many-pending-oauth-connections" }, () => MESSAGES.busy),
		Match.when({ code: "oauth-field-not-found" }, () => MESSAGES.unavailable),
		Match.when({ code: "provider-not-found" }, () => MESSAGES.unavailable),
		Match.when({ code: "integration-not-found" }, () => MESSAGES.unavailable),
		Match.exhaustive,
	);
};

const statusOutcome = (status: OAuthConnectionStatus, connectionId: OAuthConnectionId) =>
	Match.value(status).pipe(
		Match.when("connected", (): PollOutcome => ({ connectionId, kind: "connected" })),
		Match.when("failed", () => failed(MESSAGES.notAuthorized)),
		Match.when("expired", () => failed(MESSAGES.expired)),
		Match.orElse((): PollOutcome => ({ kind: "pending" })),
	);

const statusErrorOutcome = (error: unknown): PollOutcome => {
	const cause = apiCause(error);
	return cause instanceof AuthUnauthorized ? failed(MESSAGES.signedOut) : { kind: "pending" };
};

const matchNativeReturn = (
	rawUrl: string,
	applicationId: string,
	connectionId: OAuthConnectionId,
): undefined | NativeReturn => {
	const url = URL.parse(rawUrl);
	if (url === null || url.protocol !== `${applicationId}:`) {
		return undefined;
	}
	const fragment = Option.getOrUndefined(decodeOAuthReturnFragment(url.hash));
	if (fragment?.connection !== connectionId) {
		return undefined;
	}
	if (fragment.secret !== undefined) {
		return { kind: "secret", secret: fragment.secret };
	}
	return fragment.status === "failed" ? { kind: "failed" } : undefined;
};

const awaitAbort = (signal: AbortSignal) =>
	Effect.callback<void>((resume) => {
		const onAbort = () => resume(Effect.void);
		if (signal.aborted) {
			onAbort();
		} else {
			signal.addEventListener("abort", onAbort, { once: true });
		}
		return Effect.sync(() => signal.removeEventListener("abort", onAbort));
	});

export class OAuthConnectService extends Context.Service<OAuthConnectService>()(
	"@ryot-io/kernel-client/modules/integrations/oauth-connect/OAuthConnectService",
	{
		make: Effect.gen(function* () {
			const runOAuthConnections = bindAuthenticatedGroup(
				yield* AuthenticatedApi,
				"oauthConnections",
			);
			const runRyotQL = bindAuthenticatedGroup(yield* AuthenticatedApi, "ryotql");
			const claims = yield* DeepLinkClaims;
			const platform = yield* OAuthConnectPlatform;
			const runtimeClient = yield* RuntimeOAuthClientService;

			const createConnection = (
				input: OAuthConnectInput,
				client: ContractPayload<"oauthConnections", "create">["client"],
			) =>
				runOAuthConnections(input.scope, (group) =>
					group.create({
						payload: {
							client,
							field: input.field,
							integrationProvider: input.integrationProvider,
							...(input.integrationId === undefined ? {} : { integrationId: input.integrationId }),
						},
					}),
				).pipe(
					Effect.filterOrFail(
						(created) => isHttpsUrl(created.authorizeUrl),
						() => new OAuthConnectFailed({ reason: MESSAGES.failed }),
					),
				);

			const pollStatus = (scope: ApiScope, connectionId: OAuthConnectionId) => {
				const recipe = oauthConnectionStatusRecipe;
				const readOutcome = runRyotQL(scope, (group) =>
					group.execute({
						payload: {
							arguments: { id: connectionId },
							source: { kind: "inline", document: recipe.document },
						},
					}),
				).pipe(
					Effect.flatMap((response) => {
						const decoded = recipe.decode(response);
						return Result.isSuccess(decoded)
							? Effect.succeed(
									Option.match(decoded.success, {
										onNone: () => failed(MESSAGES.missing),
										onSome: (status) => statusOutcome(status, connectionId),
									}),
								)
							: Effect.fail(new OAuthConnectFailed({ reason: MESSAGES.failed }));
					}),
					Effect.catch((error) => Effect.succeed(statusErrorOutcome(error))),
				);
				return Effect.acquireUseRelease(
					Effect.gen(function* () {
						const wakes = yield* Queue.sliding<void>(1);
						const remove = platform.onWake(() => Queue.offerUnsafe(wakes, undefined));
						return { wakes, remove };
					}),
					({ wakes }) =>
						Effect.raceFirst(
							Effect.repeat(readOutcome, { until: isSettled, schedule: POLL_SCHEDULE }),
							Queue.take(wakes).pipe(
								Effect.andThen(readOutcome),
								Effect.repeat({ until: isSettled }),
							),
						),
					({ remove }) => Effect.sync(remove),
				);
			};

			const connectWeb = (input: OAuthConnectInput, popup: OAuthPopup) =>
				Effect.gen(function* () {
					const created = yield* createConnection(input, { kind: "web" });
					popup.location.href = created.authorizeUrl;
					return yield* pollStatus(input.scope, created.connectionId);
				}).pipe(
					Effect.catch((error) => Effect.succeed(failed(requestFailureMessage(error)))),
					Effect.onExit((exit) =>
						Exit.isSuccess(exit) && exit.value.kind === "connected"
							? Effect.void
							: Effect.sync(() => popup.close()),
					),
				);

			const awaitNativeReturn = (
				authorizeUrl: string,
				applicationId: string,
				connectionId: OAuthConnectionId,
			) =>
				Effect.scoped(
					Effect.gen(function* () {
						const returned = yield* Deferred.make<NativeReturn>();
						const finished = yield* Deferred.make<void>();
						yield* Effect.acquireRelease(
							Effect.sync(() =>
								claims.claim(OAUTH_CONNECTION_RETURN_PATH, (rawUrl) => {
									const match = matchNativeReturn(rawUrl, applicationId, connectionId);
									if (match !== undefined) {
										Deferred.doneUnsafe(returned, Effect.succeed(match));
									}
								}),
							),
							(release) => Effect.sync(release),
						);
						yield* Effect.acquireRelease(
							platform.browser.onFinished(() => Deferred.doneUnsafe(finished, Effect.void)),
							(remove) => Effect.sync(remove),
						);
						yield* platform.browser.open(authorizeUrl);
						return yield* Effect.raceFirst(
							Deferred.await(returned),
							Deferred.await(finished).pipe(
								Effect.andThen(Effect.sleep(NATIVE_RETURN_GRACE)),
								Effect.as(undefined),
							),
						);
					}),
				);

			const connectNative = (input: OAuthConnectInput) =>
				Effect.gen(function* () {
					const { nativeApplicationId } = yield* runtimeClient.forServer(input.scope.serverUrl);
					if (nativeApplicationId === null) {
						return failed(MESSAGES.failed);
					}
					const created = yield* createConnection(input, {
						kind: "native",
						applicationId: nativeApplicationId,
					});
					const returned = yield* awaitNativeReturn(
						created.authorizeUrl,
						nativeApplicationId,
						created.connectionId,
					);
					if (returned === undefined) {
						return cancelled;
					}
					if (returned.kind === "failed") {
						return failed(MESSAGES.notAuthorized);
					}
					yield* platform.browser.close;
					yield* runOAuthConnections(input.scope, (group) =>
						group.complete({
							payload: { secret: returned.secret },
							params: { connectionId: created.connectionId },
						}),
					);
					return { kind: "connected", connectionId: created.connectionId } as const;
				}).pipe(Effect.catch((error) => Effect.succeed(failed(requestFailureMessage(error)))));

			const startWeb = (input: OAuthConnectInput) => {
				const popup = platform.openPopup();
				if (popup === null) {
					return Effect.succeed(failed(MESSAGES.popupBlocked));
				}
				popup.opener = null;
				return connectWeb(input, popup);
			};

			const connect = (input: OAuthConnectInput): Effect.Effect<OAuthConnectOutcome> => {
				const attempt = runtimeClient.isNative ? connectNative(input) : startWeb(input);
				return Effect.raceFirst(
					attempt.pipe(
						Effect.map((outcome) =>
							outcome.kind === "pending" ? failed(MESSAGES.expired) : outcome,
						),
						Effect.timeoutOption(ATTEMPT_TIMEOUT),
						Effect.map(Option.getOrElse(() => failed(MESSAGES.expired))),
					),
					awaitAbort(input.signal).pipe(Effect.as(cancelled)),
				);
			};

			return { connect };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}

export const useOAuthConnect = (input: {
	readonly integrationId?: IntegrationId;
	readonly integrationProvider: DeclarationReference;
}): { readonly connect: SchemaOAuthConnect; readonly disabledReason: Text | undefined } => {
	const t = useT();
	const { scope, server, runtime } = useRouteContext({ from: "/_authenticated" });
	const client = useRyot();
	const isDemo = useIsDemoSession(runtime.runSync(AuthService).session(server));
	const connect: SchemaOAuthConnect = (request) => {
		if (isDemo) {
			return Promise.resolve({ kind: "failed", message: t(MESSAGES.failed) });
		}
		const service = runtime.runSync(OAuthConnectService);
		return Effect.runPromise(
			service.connect({ ...input, scope, field: request.field, signal: request.signal }).pipe(
				Effect.tap((outcome) =>
					outcome.kind === "connected" ? client.mutationCompleted.refresh : Effect.void,
				),
				Effect.map((outcome): SchemaOAuthConnectOutcome =>
					outcome.kind === "failed" ? { kind: "failed", message: t(outcome.message) } : outcome,
				),
			),
		);
	};
	return { connect, disabledReason: isDemo ? t(demoProtectionMessage) : undefined };
};
