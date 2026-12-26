import { DbError } from "@ryot-io/contract/errors";
import { OAUTH_CLIENT_IDS } from "@ryot-io/contract/oauth";
import type { ApiKeyId, ConnectedAppId, UserId } from "@ryot-io/contract/schema/brands";
import {
	UserPreferences,
	type UserPreferencesPatch,
} from "@ryot-io/contract/schema/user-preferences";
import { and, asc, eq, gt, inArray, isNull, like, ne, or, type SQL, sql } from "drizzle-orm";
import { Context, DateTime, Effect, Layer, Schema } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as schema from "#schema/tables/combined";

export type PortableUserProfile = Pick<
	typeof schema.user.$inferSelect,
	"name" | "image" | "preferences" | "pluginPublisher"
>;

export type InternalOAuthClientResource = Pick<
	typeof schema.oauthClientResource.$inferInsert,
	"id" | "clientId" | "createdAt" | "resourceId"
>;

export type InternalOAuthResource = Pick<
	typeof schema.oauthResource.$inferInsert,
	| "id"
	| "name"
	| "disabled"
	| "createdAt"
	| "updatedAt"
	| "identifier"
	| "allowedScopes"
	| "accessTokenTtl"
	| "refreshTokenTtl"
>;

export type InternalOAuthClient = Pick<
	typeof schema.oauthClient.$inferInsert,
	| "id"
	| "name"
	| "scopes"
	| "clientId"
	| "disabled"
	| "createdAt"
	| "updatedAt"
	| "grantTypes"
	| "requirePKCE"
	| "skipConsent"
	| "redirectUris"
	| "clientSecret"
	| "responseTypes"
	| "applicationType"
	| "enableEndSession"
	| "postLogoutRedirectUris"
	| "tokenEndpointAuthMethod"
	| "clientCredentialsScopes"
>;

type OAuthTokenTable = typeof schema.oauthAccessToken | typeof schema.oauthRefreshToken;

export const PASSWORD_RESET_IDENTIFIER_PREFIX = "reset-password:";

const INVITATION_VALUE = "invitation";
const invitationIdentifier = (tokenHash: string) => `invitation:${tokenHash}`;

const liveInvitation = (tokenHash: string) =>
	and(
		eq(schema.verification.identifier, invitationIdentifier(tokenHash)),
		gt(schema.verification.expiresAt, sql`now()`),
	);

export class AuthRepository extends Context.Service<AuthRepository>()(
	"@ryot-io/kernel-backend/modules/accounts/auth/repository/AuthRepository",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const createProvisionedUser = Effect.fn("AuthRepository.createProvisionedUser")(function* (
				user: Pick<typeof schema.user.$inferInsert, "id" | "name" | "email">,
				oidc: null | { readonly id: string; readonly accountId: string },
			) {
				const [created] = yield* database.run((db) =>
					db
						.insert(schema.user)
						.values({ ...user, emailVerified: true })
						.onConflictDoNothing({ target: schema.user.email })
						.returning({ id: schema.user.id }),
				);
				if (!created) {
					return "user-already-exists" as const;
				}
				if (oidc) {
					const [linked] = yield* database.run((db) =>
						db
							.insert(schema.account)
							.values({ ...oidc, userId: user.id, providerId: "oidc" })
							.onConflictDoNothing({
								target: schema.account.accountId,
								where: sql`${schema.account.providerId} = 'oidc'`,
							})
							.returning({ id: schema.account.id }),
					);
					if (!linked) {
						return "identity-already-exists" as const;
					}
				}
				return null;
			});
			const getUserPreferences = Effect.fn("AuthRepository.getUserPreferences")(function* (
				userId: UserId,
			) {
				const [row] = yield* database.run((db) =>
					db
						.select({ preferences: schema.user.preferences })
						.from(schema.user)
						.where(eq(schema.user.id, userId))
						.limit(1),
				);
				return row
					? yield* Schema.decodeEffect(UserPreferences)(row.preferences).pipe(
							Effect.mapError(
								(error) =>
									new DbError({ message: `Invalid stored user preferences: ${error.message}` }),
							),
						)
					: null;
			});
			const upsertInternalOAuthClient = Effect.fn("AuthRepository.upsertInternalOAuthClient")(
				function* (client: InternalOAuthClient) {
					yield* database.run((db) =>
						db
							.insert(schema.oauthClient)
							.values(client)
							.onConflictDoUpdate({
								target: schema.oauthClient.clientId,
								set: {
									name: client.name,
									scopes: client.scopes,
									disabled: client.disabled,
									updatedAt: client.updatedAt,
									grantTypes: client.grantTypes,
									requirePKCE: client.requirePKCE,
									skipConsent: client.skipConsent,
									redirectUris: client.redirectUris,
									clientSecret: client.clientSecret,
									responseTypes: client.responseTypes,
									applicationType: client.applicationType,
									enableEndSession: client.enableEndSession,
									postLogoutRedirectUris: client.postLogoutRedirectUris,
									tokenEndpointAuthMethod: client.tokenEndpointAuthMethod,
									clientCredentialsScopes: client.clientCredentialsScopes,
								},
							}),
					);
				},
			);

			const upsertInternalOAuthResource = Effect.fn("AuthRepository.upsertInternalOAuthResource")(
				function* (resource: InternalOAuthResource) {
					yield* database.run((db) =>
						db
							.insert(schema.oauthResource)
							.values(resource)
							.onConflictDoUpdate({
								target: schema.oauthResource.id,
								set: {
									name: resource.name,
									disabled: resource.disabled,
									updatedAt: resource.updatedAt,
									identifier: resource.identifier,
									allowedScopes: resource.allowedScopes,
									accessTokenTtl: resource.accessTokenTtl,
									refreshTokenTtl: resource.refreshTokenTtl,
								},
							}),
					);
				},
			);

			const upsertInternalOAuthClientResource = Effect.fn(
				"AuthRepository.upsertInternalOAuthClientResource",
			)(function* (link: InternalOAuthClientResource) {
				yield* database.run((db) =>
					db
						.insert(schema.oauthClientResource)
						.values(link)
						.onConflictDoUpdate({
							set: { id: link.id },
							target: [schema.oauthClientResource.clientId, schema.oauthClientResource.resourceId],
						}),
				);
			});

			const deleteInternalOAuthClientResources = Effect.fn(
				"AuthRepository.deleteInternalOAuthClientResources",
			)(function* (clientIds: readonly string[]) {
				yield* database.run((db) =>
					db
						.delete(schema.oauthClientResource)
						.where(inArray(schema.oauthClientResource.clientId, [...clientIds])),
				);
			});

			const getPortableProfile = Effect.fn("AuthRepository.getPortableProfile")(function* (
				userId: UserId,
			) {
				const [row] = yield* database.run((db) =>
					db
						.select({
							name: schema.user.name,
							image: schema.user.image,
							preferences: schema.user.preferences,
							pluginPublisher: schema.user.pluginPublisher,
						})
						.from(schema.user)
						.where(eq(schema.user.id, userId))
						.limit(1),
				);
				return row
					? {
							...row,
							preferences: yield* Schema.decodeEffect(UserPreferences)(row.preferences).pipe(
								Effect.mapError(
									(error) =>
										new DbError({ message: `Invalid stored user preferences: ${error.message}` }),
								),
							),
						}
					: null;
			});
			const setPortableProfile = Effect.fn("AuthRepository.setPortableProfile")(function* (
				userId: UserId,
				profile: PortableUserProfile,
			) {
				const preferences = yield* Schema.decodeEffect(UserPreferences)(profile.preferences).pipe(
					Effect.mapError(
						(error) => new DbError({ message: `Invalid backup preferences: ${error.message}` }),
					),
				);
				const [row] = yield* database.run((db) =>
					db
						.update(schema.user)
						.set({ ...profile, preferences })
						.where(eq(schema.user.id, userId))
						.returning({ id: schema.user.id }),
				);
				return row !== undefined;
			});
			const writeUserPreferences = (userId: UserId, patch: UserPreferencesPatch, condition?: SQL) =>
				database.run((db) =>
					db
						.update(schema.user)
						.set({
							updatedAt: sql`CURRENT_TIMESTAMP`,
							...(patch.reportingTimeZone === undefined ? {} : { timeZoneAssumed: false }),
							preferences: sql`${schema.user.preferences} || ${JSON.stringify(patch)}::jsonb`,
						})
						.where(and(eq(schema.user.id, userId), condition))
						.returning({ preferences: schema.user.preferences }),
				);
			const releaseNotesState = Effect.fn("AuthRepository.releaseNotesState")(function* (
				userId: UserId,
			) {
				const [row] = yield* database.run((db) =>
					db
						.select({
							createdAt: schema.user.createdAt,
							seenVersion: schema.user.releaseNotesSeenVersion,
						})
						.from(schema.user)
						.where(eq(schema.user.id, userId))
						.limit(1),
				);
				if (!row) {
					return yield* new DbError({ message: "User not found while reading release notes" });
				}
				return row;
			});
			const setReleaseNotesSeenVersion = (userId: UserId, version: string) =>
				database
					.run((db) =>
						db
							.update(schema.user)
							.set({ releaseNotesSeenVersion: version })
							.where(eq(schema.user.id, userId)),
					)
					.pipe(Effect.asVoid);
			const dismissGettingStarted = (userId: UserId) =>
				database
					.run((db) =>
						db
							.update(schema.user)
							.set({ gettingStartedDismissed: true })
							.where(eq(schema.user.id, userId)),
					)
					.pipe(Effect.asVoid);
			const findPluginPublisher = Effect.fn("AuthRepository.findPluginPublisher")(function* (
				userId: UserId,
			) {
				const [row] = yield* database.run((db) =>
					db
						.select({ name: schema.user.name, publisher: schema.user.pluginPublisher })
						.from(schema.user)
						.where(eq(schema.user.id, userId))
						.limit(1),
				);
				if (!row) {
					return yield* new DbError({
						message: "User not found while reading the plugin publisher",
					});
				}
				return row;
			});
			const setPluginPublisher = (userId: UserId, publisher: string) =>
				database
					.run((db) =>
						db
							.update(schema.user)
							.set({ pluginPublisher: publisher })
							.where(eq(schema.user.id, userId)),
					)
					.pipe(Effect.asVoid);
			const initializeInterfaceLocale = (userId: UserId, locale: string) =>
				writeUserPreferences(
					userId,
					{ interfaceLocale: locale },
					isNull(sql`${schema.user.preferences}->>'interfaceLocale'`),
				).pipe(Effect.asVoid);
			const patchUserPreferences = Effect.fn("AuthRepository.patchUserPreferences")(function* (
				userId: UserId,
				patch: UserPreferencesPatch,
			) {
				const [row] = yield* Object.keys(patch).length === 0
					? database.run((db) =>
							db
								.select({ preferences: schema.user.preferences })
								.from(schema.user)
								.where(eq(schema.user.id, userId))
								.limit(1),
						)
					: writeUserPreferences(userId, patch);
				if (!row) {
					return yield* new DbError({ message: "User not found while patching preferences" });
				}
				return yield* Schema.decodeEffect(UserPreferences)(row.preferences).pipe(
					Effect.mapError(
						(error) =>
							new DbError({ message: `Invalid stored user preferences: ${error.message}` }),
					),
				);
			});
			const revokeOAuthTokens = Effect.fn("AuthRepository.revokeOAuthTokens")(function* (
				matches: (token: OAuthTokenTable) => SQL | undefined,
			) {
				const revoked = yield* DateTime.nowAsDate;
				const tokens = [schema.oauthRefreshToken, schema.oauthAccessToken] as const;
				yield* database.run((db) =>
					Effect.all(
						tokens.map((token) =>
							db
								.update(token)
								.set({ revoked })
								.where(and(matches(token), isNull(token.revoked))),
						),
						{ discard: true },
					),
				);
			});

			const revokeUserOAuthTokens = Effect.fn("AuthRepository.revokeUserOAuthTokens")(function* (
				userId: UserId,
			) {
				yield* revokeOAuthTokens((token) => eq(token.userId, userId));
			});

			const revokeUserPasswordResetLinks = Effect.fn("AuthRepository.revokeUserPasswordResetLinks")(
				function* (userId: UserId) {
					yield* database.run((db) =>
						db
							.delete(schema.verification)
							.where(
								and(
									eq(schema.verification.value, userId),
									like(schema.verification.identifier, `${PASSWORD_RESET_IDENTIFIER_PREFIX}%`),
								),
							),
					);
				},
			);

			const createInvitation = Effect.fn("AuthRepository.createInvitation")(function* (
				tokenHash: string,
				expiresAt: Date,
			) {
				const identifier = invitationIdentifier(tokenHash);
				yield* database.run((db) =>
					db
						.insert(schema.verification)
						.values({ expiresAt, identifier, id: identifier, value: INVITATION_VALUE }),
				);
			});

			const invitationExists = Effect.fn("AuthRepository.invitationExists")(function* (
				tokenHash: string,
			) {
				const rows = yield* database.run((db) =>
					db
						.select({ id: schema.verification.id })
						.from(schema.verification)
						.where(liveInvitation(tokenHash)),
				);
				return rows.length > 0;
			});

			const consumeInvitation = Effect.fn("AuthRepository.consumeInvitation")(function* (
				tokenHash: string,
			) {
				const rows = yield* database.run((db) =>
					db
						.delete(schema.verification)
						.where(liveInvitation(tokenHash))
						.returning({ id: schema.verification.id }),
				);
				return rows.length > 0;
			});

			// Returns the ids of the impersonation sessions it ended.
			const deleteSessions = Effect.fnUntraced(function* (matches: SQL | undefined) {
				const sessions = yield* database.run((db) =>
					db
						.delete(schema.session)
						.where(matches)
						.returning({
							id: schema.session.id,
							impersonationExpiresAt: schema.session.impersonationExpiresAt,
						}),
				);
				return sessions
					.filter(({ impersonationExpiresAt }) => impersonationExpiresAt !== null)
					.map(({ id }) => id);
			});

			const revokeUserAccess = Effect.fn("AuthRepository.revokeUserAccess")(function* (
				userId: UserId,
			) {
				yield* revokeUserOAuthTokens(userId);
				yield* revokeUserPasswordResetLinks(userId);
				return yield* deleteSessions(eq(schema.session.userId, userId));
			});

			const findCredential = Effect.fn("AuthRepository.findCredential")(function* (userId: UserId) {
				const [row] = yield* database.run((db) =>
					db
						.select({ id: schema.account.id, password: schema.account.password })
						.from(schema.account)
						.where(
							and(eq(schema.account.userId, userId), eq(schema.account.providerId, "credential")),
						)
						.limit(1),
				);
				return row?.password ? { id: row.id, password: row.password } : null;
			});

			// Approved apps, passkeys and API keys keep working: each has its own list to revoke it from.
			const replacePassword = Effect.fn("AuthRepository.replacePassword")(function* (input: {
				readonly userId: UserId;
				readonly password: string;
				readonly accountId: string;
				readonly keepSessionId: string;
			}) {
				const { userId, password, accountId, keepSessionId } = input;
				yield* database.run((db) =>
					db.update(schema.account).set({ password }).where(eq(schema.account.id, accountId)),
				);
				// Deleted rather than revoked: Better Auth answers a revoked refresh token by ending every
				// grant of its client, which would also sign out the device that is kept.
				for (const token of [schema.oauthAccessToken, schema.oauthRefreshToken]) {
					yield* database.run((db) =>
						db
							.delete(token)
							.where(
								and(
									eq(token.userId, userId),
									inArray(token.clientId, OAUTH_CLIENT_IDS),
									or(isNull(token.sessionId), ne(token.sessionId, keepSessionId)),
								),
							),
					);
				}
				yield* revokeUserPasswordResetLinks(userId);
				return yield* deleteSessions(
					and(eq(schema.session.userId, userId), ne(schema.session.id, keepSessionId)),
				);
			});

			const revokeUserOAuthConsent = Effect.fn("AuthRepository.revokeUserOAuthConsent")(function* (
				userId: UserId,
				consentId: ConnectedAppId,
			) {
				const [consent] = yield* database.run((db) =>
					db
						.delete(schema.oauthConsent)
						.where(
							and(eq(schema.oauthConsent.id, consentId), eq(schema.oauthConsent.userId, userId)),
						)
						.returning({ clientId: schema.oauthConsent.clientId }),
				);
				if (consent) {
					yield* revokeOAuthTokens((token) =>
						and(eq(token.userId, userId), eq(token.clientId, consent.clientId)),
					);
				}
			});

			const listUserApiKeys = Effect.fn("AuthRepository.listUserApiKeys")(function* (
				userId: UserId,
			) {
				return yield* database.run((db) =>
					db
						.select({ id: schema.apikey.id, key: schema.apikey.key })
						.from(schema.apikey)
						.where(eq(schema.apikey.referenceId, userId)),
				);
			});

			const deleteUserApiKeys = Effect.fn("AuthRepository.deleteUserApiKeys")(function* (
				userId: UserId,
			) {
				return yield* database.run((db) =>
					db
						.delete(schema.apikey)
						.where(eq(schema.apikey.referenceId, userId))
						.returning({ id: schema.apikey.id, key: schema.apikey.key }),
				);
			});

			const deleteUserPasskeys = Effect.fn("AuthRepository.deleteUserPasskeys")(function* (
				userId: UserId,
			) {
				yield* database.run((db) =>
					db.delete(schema.passkey).where(eq(schema.passkey.userId, userId)),
				);
			});

			const deleteUserApiKey = Effect.fn("AuthRepository.deleteUserApiKey")(function* (
				userId: UserId,
				apiKeyId: ApiKeyId,
			) {
				return yield* database.run((db) =>
					db
						.delete(schema.apikey)
						.where(and(eq(schema.apikey.id, apiKeyId), eq(schema.apikey.referenceId, userId)))
						.returning({ id: schema.apikey.id, key: schema.apikey.key }),
				);
			});

			const findSession = Effect.fn("AuthRepository.findSession")(function* (sessionId: string) {
				const [row] = yield* database.run((db) =>
					db
						.select({
							id: schema.session.id,
							userId: schema.session.userId,
							disabledAt: schema.user.disabledAt,
							expiresAt: schema.session.expiresAt,
							bootstrapCompletedAt: schema.user.bootstrapCompletedAt,
							impersonationExpiresAt: schema.session.impersonationExpiresAt,
						})
						.from(schema.session)
						.innerJoin(schema.user, eq(schema.user.id, schema.session.userId))
						.where(eq(schema.session.id, sessionId))
						.limit(1),
				);
				return row ?? null;
			});

			const findUserById = Effect.fn("AuthRepository.findUserById")(function* (userId: string) {
				const [user] = yield* database.run((db) =>
					db
						.select({
							id: schema.user.id,
							name: schema.user.name,
							email: schema.user.email,
							image: schema.user.image,
							disabledAt: schema.user.disabledAt,
							preferences: schema.user.preferences,
							bootstrapCompletedAt: schema.user.bootstrapCompletedAt,
						})
						.from(schema.user)
						.where(eq(schema.user.id, userId))
						.limit(1),
				);
				return user ?? null;
			});

			const revokeSessionOAuthTokens = Effect.fn("AuthRepository.revokeSessionOAuthTokens")(
				function* (sessionId: string) {
					yield* revokeOAuthTokens((token) => eq(token.sessionId, sessionId));
				},
			);

			const lockBootstrapState = Effect.fn("AuthRepository.lockBootstrapState")(function* (
				userId: string,
			) {
				yield* database.run((db) =>
					db.execute(sql`select pg_advisory_xact_lock(hashtext(${`user:bootstrap:${userId}`}))`),
				);
				const [row] = yield* database.run((db) =>
					db
						.select({
							image: schema.user.image,
							bootstrapCompletedAt: schema.user.bootstrapCompletedAt,
						})
						.from(schema.user)
						.where(eq(schema.user.id, userId))
						.for("update"),
				);
				return row ? { image: row.image, bootstrapCompletedAt: row.bootstrapCompletedAt } : null;
			});
			const listIncompleteBootstraps = Effect.fn("AuthRepository.listIncompleteBootstraps")(
				function* (limit: number) {
					return yield* database.run((db) =>
						db
							.select({ id: schema.user.id })
							.from(schema.user)
							.where(isNull(schema.user.bootstrapCompletedAt))
							.orderBy(asc(schema.user.createdAt))
							.limit(limit),
					);
				},
			);
			const markBootstrapComplete = Effect.fn("AuthRepository.markBootstrapComplete")(function* (
				userId: string,
				image: null | string,
			) {
				const completedAt = yield* DateTime.nowAsDate;
				yield* database.run((db) =>
					db
						.update(schema.user)
						.set(
							image === null
								? { bootstrapCompletedAt: completedAt }
								: { image, bootstrapCompletedAt: completedAt },
						)
						.where(eq(schema.user.id, userId)),
				);
			});

			const updateUserDisabled = Effect.fn("AuthRepository.updateUserDisabled")(function* (
				userId: UserId,
				data: { updatedAt: Date; disabledAt: Date | null },
			) {
				yield* database.run((db) =>
					db.update(schema.user).set(data).where(eq(schema.user.id, userId)),
				);
			});

			return {
				findSession,
				findUserById,
				findCredential,
				listUserApiKeys,
				replacePassword,
				deleteUserApiKey,
				revokeUserAccess,
				createInvitation,
				invitationExists,
				deleteUserApiKeys,
				releaseNotesState,
				consumeInvitation,
				deleteUserPasskeys,
				updateUserDisabled,
				getUserPreferences,
				getPortableProfile,
				setPortableProfile,
				setPluginPublisher,
				lockBootstrapState,
				findPluginPublisher,
				patchUserPreferences,
				dismissGettingStarted,
				createProvisionedUser,
				markBootstrapComplete,
				revokeUserOAuthTokens,
				revokeUserOAuthConsent,
				listIncompleteBootstraps,
				revokeSessionOAuthTokens,
				initializeInterfaceLocale,
				upsertInternalOAuthClient,
				setReleaseNotesSeenVersion,
				upsertInternalOAuthResource,
				revokeUserPasswordResetLinks,
				upsertInternalOAuthClientResource,
				deleteInternalOAuthClientResources,
				writableApp: (userId: UserId, id: string) =>
					Effect.map(
						database.run((db) =>
							db
								.select({ settings: schema.application.settings })
								.from(schema.application)
								.where(and(eq(schema.application.userId, userId), eq(schema.application.id, id))),
						),
						([row]) => row?.settings?.readOnly === false,
					),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
