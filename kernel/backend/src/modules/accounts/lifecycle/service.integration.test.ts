import { expect } from "bun:test";

import { DbError } from "@ryot-io/contract/errors";
import { OAUTH_WEB_CLIENT_ID } from "@ryot-io/contract/oauth";
import { UserId } from "@ryot-io/contract/schema/brands";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { anyOf } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { layer } from "@voila.dev/effect-bun-test";
import { eq, isNotNull } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { AuthService } from "#modules/accounts/auth/service";
import { DatabaseSession } from "#platform/db/session";
import { JobQueue } from "#platform/jobs/queue";
import { HmacSigner } from "#platform/storage/hmac-signer";
import { TransientValues } from "#platform/transient-values";
import { oauthClient, oauthRefreshToken, session, user, verification } from "#schema/tables/auth";
import { job } from "#schema/tables/jobs";
import { userLifecycleOperation } from "#schema/tables/user-lifecycle";
import { makeAppConfigLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { UserLifecycleRepository } from "./repository";
import { UserLifecycleJob, UserLifecycleService } from "./service";

const owner = UserId.make("owner");
const other = UserId.make("other");
const expiresAt = new Date("2100-01-01T00:00:00.000Z");
const issuedAt = new Date("2026-08-24T00:00:00.000Z");
const earlierDisabledAt = new Date("2026-08-24T00:00:00.000Z");

const ids = (rows: ReadonlyArray<{ readonly id: string }>) => sortBy(rows.map(({ id }) => id));

const authLayer = Layer.unwrap(
	Effect.gen(function* () {
		const repository = yield* AuthRepository;
		return Layer.mock(AuthService)({
			handler: () => Promise.reject(new Error("unused")),
			updateAuthUserDisabled: repository.updateUserDisabled,
			revokeUserOAuthTokens: repository.revokeUserOAuthTokens,
			revokePasswordResetLinks: repository.revokeUserPasswordResetLinks,
			deleteUserSessions: (userId) => Effect.asVoid(repository.deleteUserSessions(userId)),
		});
	}),
).pipe(Layer.provide(AuthRepository.layer));

const lifecycleLayer = (
	jobs: Layer.Layer<JobQueue, never, DatabaseSession>,
	deployment: "cloud" | "self-hosted" = "self-hosted",
) =>
	UserLifecycleService.layer.pipe(
		Layer.provide(HmacSigner.layer),
		Layer.provideMerge(
			Layer.mergeAll(
				TransientValues.layer,
				makeAppConfigLayer({ server: { deployment } }),
				UserLifecycleRepository.layer,
				authLayer,
				jobs,
			),
		),
		Layer.provideMerge(isolatedDatabaseLayer("lifecycle_revocation")),
	);

const seedAccess = Effect.fnUntraced(function* (disabledAt: Date | null) {
	const database = yield* DatabaseSession;
	yield* database.run((db) =>
		db.insert(user).values([
			{ id: owner, disabledAt, name: "Owner", email: "owner@example.test" },
			{ id: other, name: "Other", email: "other@example.test" },
		]),
	);
	yield* database.run((db) =>
		db
			.insert(oauthClient)
			.values({
				id: "client",
				clientId: "client",
				redirectUris: ["https://client.example/callback"],
			}),
	);
	yield* database.run((db) =>
		db
			.insert(session)
			.values(
				[owner, other].map((userId) => ({
					userId,
					expiresAt,
					id: `${userId}-session`,
					token: `${userId}-session`,
				})),
			),
	);
	yield* database.run((db) =>
		db
			.insert(oauthRefreshToken)
			.values(
				[owner, other].map((userId) => ({
					userId,
					expiresAt,
					scopes: [],
					clientId: "client",
					createdAt: issuedAt,
					id: `${userId}-refresh`,
					token: `${userId}-refresh`,
				})),
			),
	);
	yield* database.run((db) =>
		db
			.insert(verification)
			.values(
				[owner, other].map((userId) => ({
					expiresAt,
					value: userId,
					id: `${userId}-reset`,
					identifier: `reset-password:${userId}`,
				})),
			),
	);
});

const accessState = Effect.gen(function* () {
	const database = yield* DatabaseSession;
	const [account] = yield* database.run((db) =>
		db
			.select({ disabledAt: user.disabledAt, retiringAt: user.retiringAt })
			.from(user)
			.where(eq(user.id, owner)),
	);
	return {
		retiring: account?.retiringAt !== null,
		disabledAt: account?.disabledAt ?? null,
		sessions: ids(yield* database.run((db) => db.select({ id: session.id }).from(session))),
		resetLinks: ids(
			yield* database.run((db) => db.select({ id: verification.id }).from(verification)),
		),
		jobs: yield* database.run((db) =>
			db.select({ key: job.key }).from(job).where(eq(job.kind, UserLifecycleJob.name)),
		),
		operations: yield* database.run((db) =>
			db
				.select({ id: userLifecycleOperation.id, status: userLifecycleOperation.status })
				.from(userLifecycleOperation),
		),
		revokedTokens: ids(
			yield* database.run((db) =>
				db
					.select({ id: oauthRefreshToken.id })
					.from(oauthRefreshToken)
					.where(isNotNull(oauthRefreshToken.revoked)),
			),
		),
	};
});

const authorization = {
	userId: owner,
	accessClass: "standard",
	writeAccess: "unattended",
	credential: { kind: "oauth", sessionId: "owner-session", clientId: OAUTH_WEB_CLIENT_ID },
} as const;
layer(lifecycleLayer(JobQueue.layer, "cloud"))((test) => {
	test.effect(
		"matches the Cloud handoff to the signed-in user without accepting direct deletion",
		() =>
			Effect.gen(function* () {
				yield* seedAccess(null);
				const service = yield* UserLifecycleService;
				expect(yield* service.selfDeletion(owner, authorization, true)).toEqual({
					state: "denied",
				});
				const handoff = yield* service.selfDeletion(owner, authorization, false);
				if (handoff.state !== "cloud") {
					throw new Error("Missing handoff");
				}
				expect(yield* service.resolveDeletionTicket(handoff.ticket)).toEqual({ userId: owner });
				expect(yield* service.resolveDeletionTicket("unknown")).toEqual({ userId: null });
				expect((yield* accessState).operations).toEqual([]);
			}),
		testTimeout,
	);
});
layer(lifecycleLayer(JobQueue.layer))((test) => {
	test.effect(
		"revokes access in the transaction that creates the operation and queues its job",
		() =>
			Effect.gen(function* () {
				yield* seedAccess(null);
				const service = yield* UserLifecycleService;
				expect(
					yield* service.selfDeletion(owner, { ...authorization, accessClass: "demo" }, true),
				).toEqual({ state: "denied" });
				expect(
					yield* service.selfDeletion(
						owner,
						{
							...authorization,
							credential: { ...authorization.credential, sessionId: "other-session" },
						},
						true,
					),
				).toEqual({ state: "reauthenticate" });
				const { operationId } = yield* service.deleteUser(owner);
				const revoked = yield* accessState;
				expect(revoked).toEqual<unknown>({
					retiring: true,
					disabledAt: anyOf(Date),
					resetLinks: ["other-reset"],
					sessions: ["other-session"],
					jobs: [{ key: operationId }],
					revokedTokens: ["owner-refresh"],
					operations: [{ id: operationId, status: "pending" }],
				});
				expect(yield* service.deleteUser(owner)).toEqual({ operationId });
				expect(yield* accessState).toEqual(revoked);
				expect(yield* service.deletionStatus(operationId)).toEqual({ status: "pending" });
				const repository = yield* UserLifecycleRepository;
				const database = yield* DatabaseSession;
				yield* database.run((db) =>
					db
						.insert(userLifecycleOperation)
						.values({
							userId: owner,
							kind: "reset",
							id: "prior-reset",
							status: "completed",
							metadata: { email: "owner@example.test" },
							resetResult: {
								userId: owner,
								email: "owner@example.test",
								resetUrl: "https://example.test/reset",
							},
						}),
				);
				expect(yield* service.deletionStatus("prior-reset")).toEqual({ status: null });
				yield* repository.markRunning(operationId);
				yield* database.transaction(repository.markCompleted(operationId, null));
				expect(yield* service.deletionStatus(operationId)).toEqual({ status: "completed" });
				expect(yield* repository.markRunning(operationId)).toBeNull();
				expect(
					yield* database.run((db) =>
						db
							.select({
								metadata: userLifecycleOperation.metadata,
								resetResult: userLifecycleOperation.resetResult,
							})
							.from(userLifecycleOperation),
					),
				).toEqual([
					{ metadata: {}, resetResult: null },
					{ metadata: {}, resetResult: null },
				]);
			}),
		testTimeout,
	);
});

layer(
	lifecycleLayer(
		Layer.mock(JobQueue)({
			enqueue: () => Effect.fail(new DbError({ message: "queue unavailable" })),
		}),
	),
)((test) => {
	test.effect(
		"keeps every access when the operation's transaction rolls back",
		() =>
			Effect.gen(function* () {
				yield* seedAccess(null);
				const service = yield* UserLifecycleService;
				assertExitFails(
					yield* Effect.exit(service.deleteUser(owner)),
					new DbError({ message: "queue unavailable" }),
				);
				expect(yield* accessState).toEqual({
					jobs: [],
					operations: [],
					retiring: false,
					disabledAt: null,
					revokedTokens: [],
					resetLinks: ["other-reset", "owner-reset"],
					sessions: ["other-session", "owner-session"],
				});
			}),
		testTimeout,
	);
});

layer(lifecycleLayer(JobQueue.layer))((test) => {
	test.effect(
		"revokes access again when it reactivates a failed operation, keeping an earlier disable time",
		() =>
			Effect.gen(function* () {
				yield* seedAccess(earlierDisabledAt);
				const database = yield* DatabaseSession;
				yield* database.run((db) =>
					db
						.insert(userLifecycleOperation)
						.values({
							userId: owner,
							kind: "reset",
							status: "failed",
							id: "failed-operation",
							failure: { code: "object-cleanup-failed" },
							metadata: {
								locators: [],
								accounts: [],
								usesLocalAuth: true,
								recreatedAccountId: "account",
								user: {
									id: owner,
									name: "Owner",
									emailVerified: true,
									email: "owner@example.test",
									disabledAt: earlierDisabledAt.toISOString(),
								},
							},
						}),
				);
				const service = yield* UserLifecycleService;
				expect(yield* service.resetUser(owner)).toEqual({ operationId: "failed-operation" });
				expect(yield* accessState).toEqual({
					retiring: false,
					resetLinks: ["other-reset"],
					sessions: ["other-session"],
					disabledAt: earlierDisabledAt,
					revokedTokens: ["owner-refresh"],
					jobs: [{ key: "failed-operation" }],
					operations: [{ status: "pending", id: "failed-operation" }],
				});
			}),
		testTimeout,
	);
});
