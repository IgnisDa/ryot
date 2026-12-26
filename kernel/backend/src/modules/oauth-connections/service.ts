import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import {
	type CreateOAuthConnectionBody,
	OAUTH_CONNECTION_RETURN_PATH,
	type OAuthConnectionCallbackQuery,
	type OAuthConnectionClient,
	OAuthConnectionNotFoundError,
	OAuthConnectionRequestError,
} from "@ryot-io/contract/modules/oauth-connections/schemas";
import { PluginOAuthProvider } from "@ryot-io/contract/modules/plugins/manifest/integrations";
import {
	type ImportRunId,
	type IntegrationId,
	OAuthConnectionId,
	type PluginPackageId,
	pluginPackageIdFromSegments,
	pluginPackageSegments,
	UserId,
} from "@ryot-io/contract/schema/brands";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { sha256Base64Url, sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Context, DateTime, Duration, Effect, Layer, Option, Result, Schema } from "effect";

import { type IntegrationSource, SourceCatalog } from "#modules/plugins/catalog/sources";
import { resolveContextConfig } from "#modules/plugins/configuration/access";
import { PluginConfigEncryptionKey } from "#modules/plugins/configuration/encryption-key";
import { PluginConfigRevisions } from "#modules/plugins/configuration/revisions";
import type { SubkeyCiphertext } from "#platform/config/plugin-config-encryption";
import { AppConfig } from "#platform/config/service";
import { DatabaseSession } from "#platform/db/session";
import { EntitlementService } from "#platform/entitlements";
import { generateOpaqueTicket } from "#platform/http/opaque-tickets";

import { OAuthConnectionsRepository } from "./repository";
import { makeOAuthTokenClient } from "./token-client";

const TOKEN_CIPHER_INFO = "ryot/oauth-connection/token";
const PENDING_CONNECTION_TTL = Duration.minutes(10);
const UNBOUND_CONNECTION_TTL = Duration.hours(1);
const TOKEN_REQUEST_LEASE = Duration.seconds(30);
const ACCESS_TOKEN_REFRESH_WINDOW = Duration.seconds(60);
const REFRESH_POLL_INTERVAL = Duration.millis(250);
const REFRESH_POLL_ATTEMPTS = 40;

const MAX_OPEN_OAUTH_CONNECTIONS_PER_USER = 10;

export const OAUTH_ACCESS_TOKEN_MESSAGES = {
	failed: "OAuth token refresh failed",
	busy: "OAuth token refresh is in progress; retry later",
	expired: "OAuth connection expired; reconnect the integration",
	unavailable: "OAuth connection is not available to this integration run",
} as const;

type CipherOwner = { readonly id: string; readonly userId: string };

type CipherColumn = "code" | "accessToken" | "codeVerifier" | "refreshToken";

type OAuthConfigAuthority = Pick<IntegrationSource, "configContext" | "installationId">;
class OAuthConnectionBindingError extends Schema.TaggedError<
	OAuthConnectionBindingError,
	{ readonly brand: unique symbol }
>()("OAuthConnectionBindingError", { field: Schema.String }) {}

class OAuthAccessTokenError extends Schema.TaggedError<
	OAuthAccessTokenError,
	{ readonly brand: unique symbol }
>()("OAuthAccessTokenError", {
	message: Schema.Literals(Object.values(OAUTH_ACCESS_TOKEN_MESSAGES)),
}) {}

const plus = (date: Date, duration: Duration.Duration) =>
	new Date(date.getTime() + Duration.toMillis(duration));

const decodeOAuthProviders = Schema.decodeUnknownOption(Schema.Array(PluginOAuthProvider));

const oauthConnectionFieldProvider = (schema: PropertySchema<unknown>, field: string) => {
	const property = Object.hasOwn(schema.fields, field) ? schema.fields[field] : undefined;
	return property?.type === "string" && property.format?.kind === "oauth-connection"
		? property.format.provider
		: null;
};

const accessTokenError = (message: OAuthAccessTokenError["message"]) =>
	new OAuthAccessTokenError({ message });

const cipherAttribution = (owner: CipherOwner, column: CipherColumn) => ({
	column,
	userId: owner.userId,
	connectionId: owner.id,
	kind: "oauth-connection",
});

const oauthConnectionFields = (schema: PropertySchema<unknown>) =>
	Object.keys(schema.fields).filter(
		(field) => oauthConnectionFieldProvider(schema, field) !== null,
	);

export class OAuthConnectionsService extends Context.Service<OAuthConnectionsService>()(
	"@ryot-io/kernel-backend/modules/oauth-connections/service/OAuthConnectionsService",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const entitlements = yield* EntitlementService;
			const repository = yield* OAuthConnectionsRepository;
			const catalog = yield* SourceCatalog;
			const configs = yield* PluginConfigRevisions;
			const encryptionKey = yield* PluginConfigEncryptionKey;
			const tokenClient = yield* makeOAuthTokenClient;
			const { frontendUrl } = yield* AppConfig;

			const now = DateTime.nowAsDate;
			const requireNoTransaction = Effect.flatMap(database.isTransactionActive, (active) =>
				active ? Effect.die("OAuth token requests cannot run inside a transaction") : Effect.void,
			);
			const notFound = new OAuthConnectionNotFoundError({
				reason: { code: "oauth-connection-not-found" },
			});
			const seal = (owner: CipherOwner, column: CipherColumn, plaintext: string) =>
				Effect.flatMap(encryptionKey.load, (encryption) =>
					encryption.encryptWithSubkey(
						TOKEN_CIPHER_INFO,
						plaintext,
						cipherAttribution(owner, column),
					),
				);
			const unseal = (owner: CipherOwner, column: CipherColumn, ciphertext: SubkeyCiphertext) =>
				Effect.flatMap(encryptionKey.load, (encryption) =>
					encryption.decryptWithSubkey(
						TOKEN_CIPHER_INFO,
						ciphertext,
						cipherAttribution(owner, column),
					),
				);

			const redirectUri = (packageId: PluginPackageId, oauthProviderSlug: string) => {
				const { name, publisher } = pluginPackageSegments(packageId);
				return new URL(
					`/api/oauth-connections/providers/${encodeURIComponent(publisher)}/${encodeURIComponent(name)}/${encodeURIComponent(oauthProviderSlug)}/callback`,
					frontendUrl,
				).toString();
			};

			const returnLocation = (
				client: OAuthConnectionClient,
				parameters: Readonly<Record<string, string>>,
			) => {
				const fragment = new URLSearchParams(parameters).toString();
				return client.kind === "web"
					? `${new URL(OAUTH_CONNECTION_RETURN_PATH, frontendUrl).toString()}#${fragment}`
					: `${client.applicationId}:${OAUTH_CONNECTION_RETURN_PATH}#${fragment}`;
			};

			const findOAuthProvider = Effect.fn("OAuthConnectionsService.findOAuthProvider")(function* (
				registered: OAuthConfigAuthority,
				oauthProviderSlug: string,
			) {
				const declared = yield* repository.findOAuthProviders(
					registered.configContext.pluginRevisionId,
				);
				return (
					Option.getOrUndefined(decodeOAuthProviders(declared ?? []))?.find(
						({ slug }) => slug === oauthProviderSlug,
					) ?? null
				);
			});

			const resolveCredentials = Effect.fn("OAuthConnectionsService.resolveCredentials")(
				function* (registered: OAuthConfigAuthority, provider: PluginOAuthProvider) {
					const { configContext } = registered;
					const config =
						configContext.pluginConfigRevisionId === null
							? {}
							: yield* configs.read({
									ownerUserId: configContext.ownerUserId,
									id: configContext.pluginConfigRevisionId,
									pluginRevisionId: configContext.pluginRevisionId,
									pluginInstallationId:
										configContext.ownerUserId === null ? null : registered.installationId,
								});
					const parsed = yield* resolveContextConfig(
						{ config, configSchema: configContext.configSchema },
						[provider.clientIdConfigKey, provider.clientSecretConfigKey],
					);
					const clientId = parsed[provider.clientIdConfigKey];
					const clientSecret = parsed[provider.clientSecretConfigKey];
					return typeof clientId === "string" &&
						clientId.length > 0 &&
						typeof clientSecret === "string" &&
						clientSecret.length > 0
						? { clientId, clientSecret }
						: null;
				},
				(effect) => effect.pipe(Effect.orElseSucceed(() => null)),
			);

			const create = Effect.fn("OAuthConnectionsService.create")(function* (
				user: CurrentUserValue,
				body: CreateOAuthConnectionBody,
			) {
				const providerNotFound = new OAuthConnectionRequestError({
					reason: { code: "provider-not-found", provider: body.integrationProvider.slug },
				});
				const reference = body.integrationProvider;
				let registered: null | IntegrationSource;
				if (body.integrationId === undefined) {
					registered = (yield* catalog.resolveIntegration(user.id, reference))?.source ?? null;
				} else {
					const integration = yield* repository.findIntegrationForUser(body.integrationId, user.id);
					if (!integration) {
						return yield* new OAuthConnectionRequestError({
							reason: { code: "integration-not-found", integrationId: body.integrationId },
						});
					}
					if (
						integration.provider !== reference.slug ||
						integration.pluginInstallationId === null
					) {
						return yield* providerNotFound;
					}
					registered =
						(yield* catalog.resolveOwnedIntegration(
							user.id,
							integration.provider,
							integration.pluginInstallationId,
						))?.source ?? null;
					if (
						reference.owner.kind !== "plugin" ||
						registered?.pluginId !== reference.owner.pluginId
					) {
						return yield* providerNotFound;
					}
				}
				if (!registered) {
					return yield* providerNotFound;
				}
				yield* entitlements.require(registered.entitlement);
				const oauthProviderSlug = oauthConnectionFieldProvider(
					registered.settingsSchema,
					body.field,
				);
				const provider =
					oauthProviderSlug === null
						? null
						: yield* findOAuthProvider(registered, oauthProviderSlug);
				if (!provider) {
					return yield* new OAuthConnectionRequestError({
						reason: { field: body.field, code: "oauth-field-not-found" },
					});
				}
				const credentials = yield* resolveCredentials(registered, provider);
				if (!credentials) {
					return yield* new OAuthConnectionRequestError({
						reason: { code: "oauth-client-not-configured" },
					});
				}
				const createdAt = yield* now;
				const id = OAuthConnectionId.make(generateOpaqueTicket());
				const state = generateOpaqueTicket();
				const verifier = provider.pkce === "S256" ? generateOpaqueTicket() : null;
				const codeVerifier =
					verifier === null
						? null
						: yield* seal({ id, userId: user.id }, "codeVerifier", verifier).pipe(Effect.orDie);
				yield* database.transaction(
					Effect.gen(function* () {
						yield* database.acquireUserWriteLock(user.id);
						if (
							(yield* repository.countOpenForUser(user.id, createdAt)) >=
							MAX_OPEN_OAUTH_CONNECTIONS_PER_USER
						) {
							return yield* new OAuthConnectionRequestError({
								reason: { code: "too-many-pending-oauth-connections" },
							});
						}
						return yield* repository.insertPending({
							id,
							userId: user.id,
							field: body.field,
							client: body.client,
							stateHash: sha256Hex(state),
							oauthProviderSlug: provider.slug,
							integrationProviderSlug: registered.slug,
							pluginInstallationId: registered.installationId,
							tokenUrlOrigin: new URL(provider.tokenUrl).origin,
							expiresAt: plus(createdAt, PENDING_CONNECTION_TTL),
							...(codeVerifier === null ? {} : { codeVerifier }),
						});
					}),
				);
				const authorizeUrl = new URL(provider.authorizeUrl);
				const parameters: Record<string, string> = {
					state,
					response_type: "code",
					client_id: credentials.clientId,
					redirect_uri: redirectUri(registered.packageId, provider.slug),
				};
				if (verifier !== null) {
					parameters["code_challenge_method"] = "S256";
					parameters["code_challenge"] = sha256Base64Url(verifier);
				}
				if (provider.scopes.length > 0) {
					parameters["scope"] = provider.scopes.join(" ");
				}
				for (const [key, value] of Object.entries(parameters)) {
					authorizeUrl.searchParams.set(key, value);
				}
				return { connectionId: id, authorizeUrl: authorizeUrl.toString() };
			});

			const callback = Effect.fn("OAuthConnectionsService.callback")(
				function* (
					path: {
						readonly name: string;
						readonly publisher: string;
						readonly oauthProviderSlug: string;
					},
					query: OAuthConnectionCallbackQuery,
				) {
					const packageId = pluginPackageIdFromSegments(path);
					const receivedAt = yield* now;
					const stateHash = query.state === undefined ? null : sha256Hex(query.state);
					const pending =
						stateHash === null
							? null
							: yield* repository.findPendingByStateHash(stateHash, receivedAt);
					if (!pending || stateHash === null) {
						return returnLocation({ kind: "web" }, { status: "failed" });
					}
					const id = OAuthConnectionId.make(pending.id);
					const failed = returnLocation(pending.client, { connection: id, status: "failed" });
					const fail = repository.markFailed({ id, from: "pending" }).pipe(Effect.as(failed));
					if (
						pending.packageId !== packageId ||
						pending.oauthProviderSlug !== path.oauthProviderSlug ||
						query.error !== undefined ||
						query.code === undefined ||
						query.code.length === 0
					) {
						return yield* fail;
					}
					const registered =
						(yield* catalog.resolveOwnedIntegration(
							UserId.make(pending.userId),
							pending.integrationProviderSlug,
							pending.pluginInstallationId,
						))?.source ?? null;
					const provider =
						registered?.packageId === packageId &&
						oauthConnectionFieldProvider(registered.settingsSchema, pending.field) ===
							pending.oauthProviderSlug
							? yield* findOAuthProvider(registered, pending.oauthProviderSlug)
							: null;
					if (!provider || (provider.issuer !== undefined && query.iss !== provider.issuer)) {
						return yield* fail;
					}
					const secret = generateOpaqueTicket();
					const authorized = yield* repository.authorize({
						id,
						stateHash,
						now: receivedAt,
						completionSecretHash: sha256Hex(secret),
						code: yield* seal(pending, "code", query.code),
					});
					return authorized ? returnLocation(pending.client, { secret, connection: id }) : failed;
				},
				(effect) =>
					effect.pipe(
						Effect.catchCause((cause) =>
							Effect.logError("OAuth connection callback failed", cause).pipe(
								Effect.as(returnLocation({ kind: "web" }, { status: "failed" })),
							),
						),
					),
			);

			const complete = Effect.fn("OAuthConnectionsService.complete")(function* (
				user: CurrentUserValue,
				id: OAuthConnectionId,
				secret: string,
			) {
				yield* requireNoTransaction;
				const startedAt = yield* now;
				const claimed = yield* repository.claimCompletion({
					id,
					now: startedAt,
					userId: user.id,
					completionSecretHash: sha256Hex(secret),
					leaseUntil: plus(startedAt, TOKEN_REQUEST_LEASE),
				});
				if (!claimed) {
					return yield* notFound;
				}
				const exchangeFailed = repository
					.markFailed({ id, from: "authorized" })
					.pipe(
						Effect.andThen(
							Effect.fail(
								new OAuthConnectionRequestError({
									reason: { code: "oauth-token-exchange-failed" },
								}),
							),
						),
					);
				const registered =
					(yield* catalog.resolveOwnedIntegration(
						user.id,
						claimed.integrationProviderSlug,
						claimed.pluginInstallationId,
					))?.source ?? null;
				const provider =
					registered?.pluginId === claimed.pluginId &&
					oauthConnectionFieldProvider(registered.settingsSchema, claimed.field) ===
						claimed.oauthProviderSlug
						? yield* findOAuthProvider(registered, claimed.oauthProviderSlug)
						: null;
				if (
					!registered ||
					!provider ||
					claimed.code === null ||
					new URL(provider.tokenUrl).origin !== claimed.tokenUrlOrigin
				) {
					return yield* exchangeFailed;
				}
				const credentials = yield* resolveCredentials(registered, provider);
				if (!credentials) {
					return yield* exchangeFailed;
				}
				const code = yield* unseal(claimed, "code", claimed.code).pipe(Effect.orDie);
				let codeVerifier: string | undefined;
				if (provider.pkce === "S256") {
					if (claimed.codeVerifier === null) {
						return yield* exchangeFailed;
					}
					codeVerifier = yield* unseal(claimed, "codeVerifier", claimed.codeVerifier).pipe(
						Effect.orDie,
					);
				}
				const token = yield* tokenClient
					.requestToken(provider, credentials, {
						code,
						...(codeVerifier === undefined ? {} : { codeVerifier }),
						grantType: "authorization_code",
						redirectUri: redirectUri(registered.packageId, claimed.oauthProviderSlug),
					})
					.pipe(Effect.catchTag("OAuthTokenEndpointError", () => exchangeFailed));
				const connectedAt = yield* now;
				const stored = yield* repository.markConnected({
					id,
					expiresAt: plus(connectedAt, UNBOUND_CONNECTION_TTL),
					accessTokenExpiresAt: plus(connectedAt, Duration.seconds(token.expiresInSeconds)),
					accessToken: yield* seal(claimed, "accessToken", token.accessToken).pipe(Effect.orDie),
					refreshToken:
						token.refreshToken === null
							? null
							: yield* seal(claimed, "refreshToken", token.refreshToken).pipe(Effect.orDie),
				});
				if (!stored) {
					return yield* exchangeFailed;
				}
				return { id };
			});

			const bindIntegrationSettings = Effect.fn("OAuthConnectionsService.bindIntegrationSettings")(
				function* (input: {
					readonly userId: UserId;
					readonly integrationProvider: string;
					readonly integrationId: IntegrationId;
					readonly pluginInstallationId: string;
					readonly settingsSchema: PropertySchema<unknown>;
					readonly settings: Readonly<Record<string, unknown>>;
				}) {
					yield* database.requireTransaction.pipe(Effect.orDie);
					const boundAt = yield* now;
					const bindField = (field: string) => {
						const value = input.settings[field];
						if (value === undefined) {
							return Effect.void;
						}
						const unbound = new OAuthConnectionBindingError({ field });
						if (typeof value !== "string") {
							return Effect.fail(unbound);
						}
						return repository
							.bindToIntegration({
								field,
								now: boundAt,
								userId: input.userId,
								id: OAuthConnectionId.make(value),
								integrationId: input.integrationId,
								pluginInstallationId: input.pluginInstallationId,
								integrationProviderSlug: input.integrationProvider,
							})
							.pipe(Effect.flatMap((bound) => (bound ? Effect.void : Effect.fail(unbound))));
					};
					yield* Effect.forEach(oauthConnectionFields(input.settingsSchema), bindField, {
						discard: true,
					});
				},
			);

			type ConnectionRow = NonNullable<Effect.Success<ReturnType<typeof repository.findById>>>;
			type IntegrationRunInput = {
				readonly field: string;
				readonly userId: UserId;
				readonly pluginId: string;
				readonly integrationId: IntegrationId;
				readonly integrationRunId: ImportRunId;
				readonly connectionId: OAuthConnectionId;
			};
			const unavailable = accessTokenError(OAUTH_ACCESS_TOKEN_MESSAGES.unavailable);

			const findIntegrationRunBinding = Effect.fn(
				"OAuthConnectionsService.findIntegrationRunBinding",
			)(function* (input: IntegrationRunInput) {
				yield* requireNoTransaction;
				const bound = yield* repository.findForIntegrationRun(input);
				if (
					!bound?.pins ||
					bound.id !== input.connectionId ||
					bound.pins.pluginRevisionId === null ||
					bound.pluginId !== input.pluginId ||
					(bound.pluginOwnerId !== null && bound.pluginOwnerId !== input.userId)
				) {
					return yield* unavailable;
				}
				const provider = bound.integrationProviders.find(
					({ slug }) => slug === bound.integrationProviderSlug,
				);
				if (
					!provider ||
					oauthConnectionFieldProvider(provider.settingsSchema, input.field) !==
						bound.oauthProviderSlug
				) {
					return yield* unavailable;
				}
				const registered: OAuthConfigAuthority = {
					installationId: bound.pluginInstallationId,
					configContext: {
						kind: "revision",
						configSchema: bound.configSchema,
						pluginRevisionId: bound.pins.pluginRevisionId,
						pluginConfigRevisionId: bound.pins.pluginConfigRevisionId,
						ownerUserId: bound.pluginOwnerId === null ? null : UserId.make(bound.pluginOwnerId),
					},
				};
				return { bound, registered };
			});

			const refreshAccessToken = Effect.fn("OAuthConnectionsService.refreshAccessToken")(function* (
				connection: ConnectionRow,
				registered: OAuthConfigAuthority,
				integrationId: IntegrationId,
			) {
				const lease = {
					tokenVersion: connection.tokenVersion,
					id: OAuthConnectionId.make(connection.id),
				};
				const release = (message: OAuthAccessTokenError["message"]) =>
					repository
						.releaseRefreshLease(lease)
						.pipe(Effect.andThen(Effect.fail(accessTokenError(message))));
				const expire = repository
					.markExpired({ ...lease, integrationId })
					.pipe(
						Effect.flatMap((expired) =>
							expired
								? Effect.fail(accessTokenError(OAUTH_ACCESS_TOKEN_MESSAGES.expired))
								: Effect.succeed(null),
						),
					);
				if (connection.refreshToken === null) {
					return yield* expire;
				}
				const provider = yield* findOAuthProvider(registered, connection.oauthProviderSlug);
				if (!provider || new URL(provider.tokenUrl).origin !== connection.tokenUrlOrigin) {
					return yield* release(OAUTH_ACCESS_TOKEN_MESSAGES.failed);
				}
				const credentials = yield* resolveCredentials(registered, provider);
				if (!credentials) {
					return yield* release(OAUTH_ACCESS_TOKEN_MESSAGES.failed);
				}
				const refreshToken = yield* unseal(connection, "refreshToken", connection.refreshToken);
				const response = yield* tokenClient
					.requestToken(provider, credentials, { refreshToken, grantType: "refresh_token" })
					.pipe(Effect.result);
				if (Result.isFailure(response)) {
					if (response.failure.reason !== "invalid-grant") {
						return yield* release(OAUTH_ACCESS_TOKEN_MESSAGES.failed);
					}
					return yield* expire;
				}
				const token = response.success;
				const refreshedAt = yield* now;
				const accessTokenExpiresAt = plus(refreshedAt, Duration.seconds(token.expiresInSeconds));
				const stored = yield* repository.storeRefreshedTokens({
					...lease,
					accessTokenExpiresAt,
					accessToken: yield* seal(connection, "accessToken", token.accessToken),
					refreshToken:
						token.refreshToken === null
							? connection.refreshToken
							: yield* seal(connection, "refreshToken", token.refreshToken),
				});
				return stored
					? { accessToken: token.accessToken, expiresAt: accessTokenExpiresAt.toISOString() }
					: null;
			});

			const accessTokenForIntegrationRun = Effect.fn(
				"OAuthConnectionsService.accessTokenForIntegrationRun",
			)(
				function* (input: IntegrationRunInput) {
					const { bound, registered } = yield* findIntegrationRunBinding(input);
					let connection: ConnectionRow = bound;
					for (let attempt = 0; attempt <= REFRESH_POLL_ATTEMPTS; attempt += 1) {
						if (attempt > 0) {
							yield* Effect.sleep(REFRESH_POLL_INTERVAL);
							const current = yield* repository.findById(OAuthConnectionId.make(connection.id));
							if (!current) {
								return yield* unavailable;
							}
							connection = current;
						}
						if (connection.status === "expired") {
							return yield* accessTokenError(OAUTH_ACCESS_TOKEN_MESSAGES.expired);
						}
						if (
							connection.status !== "connected" ||
							connection.integrationId !== input.integrationId
						) {
							return yield* unavailable;
						}
						const checkedAt = yield* now;
						if (
							connection.accessToken !== null &&
							connection.accessTokenExpiresAt !== null &&
							connection.accessTokenExpiresAt.getTime() - checkedAt.getTime() >
								Duration.toMillis(ACCESS_TOKEN_REFRESH_WINDOW)
						) {
							return {
								expiresAt: connection.accessTokenExpiresAt.toISOString(),
								accessToken: yield* unseal(connection, "accessToken", connection.accessToken),
							};
						}
						const leased = yield* repository.acquireRefreshLease({
							now: checkedAt,
							tokenVersion: connection.tokenVersion,
							id: OAuthConnectionId.make(connection.id),
							leaseUntil: plus(checkedAt, TOKEN_REQUEST_LEASE),
						});
						if (leased) {
							const refreshed = yield* refreshAccessToken(
								connection,
								registered,
								input.integrationId,
							);
							if (refreshed) {
								return refreshed;
							}
						}
					}
					return yield* accessTokenError(OAUTH_ACCESS_TOKEN_MESSAGES.busy);
				},
				(effect) =>
					effect.pipe(
						Effect.catchIf(
							(error) => !(error instanceof OAuthAccessTokenError),
							(error) =>
								Effect.logError("OAuth access token resolution failed", error).pipe(
									Effect.andThen(Effect.fail(accessTokenError(OAUTH_ACCESS_TOKEN_MESSAGES.failed))),
								),
						),
					),
			);

			const invalidateAccessTokenForIntegrationRun = Effect.fn(
				"OAuthConnectionsService.invalidateAccessTokenForIntegrationRun",
			)(
				function* (input: IntegrationRunInput & { readonly accessToken: string }) {
					const { bound } = yield* findIntegrationRunBinding(input);
					if (
						bound.status !== "connected" ||
						bound.integrationId !== input.integrationId ||
						bound.accessToken === null
					) {
						return null;
					}
					const currentAccessToken = yield* unseal(bound, "accessToken", bound.accessToken);
					if (currentAccessToken !== input.accessToken) {
						return null;
					}
					yield* repository.markExpired({
						tokenVersion: bound.tokenVersion,
						integrationId: input.integrationId,
						id: OAuthConnectionId.make(bound.id),
					});
					return null;
				},
				(effect) =>
					effect.pipe(
						Effect.catchIf(
							(error) => !(error instanceof OAuthAccessTokenError),
							() =>
								Effect.logError("OAuth access token invalidation failed").pipe(
									Effect.andThen(Effect.fail(accessTokenError(OAUTH_ACCESS_TOKEN_MESSAGES.failed))),
								),
						),
					),
			);

			const deleteExpired = Effect.fn("OAuthConnectionsService.deleteExpired")(function* (
				limit: number,
			) {
				return yield* repository.deleteExpired(yield* now, limit);
			});

			return {
				create,
				callback,
				complete,
				deleteExpired,
				bindIntegrationSettings,
				accessTokenForIntegrationRun,
				invalidateAccessTokenForIntegrationRun,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
