import { expect } from "bun:test";

import { BunCrypto } from "@effect/platform-bun";
import { DbError } from "@ryot-io/contract/errors";
import { UserId } from "@ryot-io/contract/schema/brands";
import { InstanceAdminRequestFailure } from "@ryot-io/instance-contract/account-admin";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { partialFake } from "@ryot-io/testing/fakes";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Ref } from "effect";

import { AuthService } from "#modules/accounts/auth/service";
import { UserLifecycleService } from "#modules/accounts/lifecycle/service";
import { PluginUserBootstrapDispatcher } from "#modules/accounts/provisioning/plugin-dispatch";
import { NotificationSubscriptionsService } from "#modules/automations/notification-subscriptions-service";
import { DefinitionRepository } from "#modules/definitions/repository";
import { FoldMarks } from "#modules/derived-values/marks";
import { fakeDatabaseSession, makeAppConfigLayer } from "#testing/effect";

import { InstanceAdminRepository } from "./repository";
import { InstanceAdminService } from "./service";

type DisabledUpdate = { updatedAt: Date; disabledAt: Date | null };

class FakeInstanceAdminAuth extends Context.Service<
	FakeInstanceAdminAuth,
	{
		readonly sessionsDeleted: Effect.Effect<boolean>;
		readonly rebuilds: Effect.Effect<readonly UserId[]>;
		readonly createdUser: Effect.Effect<null | Record<string, unknown>>;
		readonly lastDisabledUpdate: Effect.Effect<undefined | DisabledUpdate>;
		readonly createdAccount: Effect.Effect<null | Record<string, unknown>>;
	}
>()("@ryot-io/kernel-backend/modules/instance-admin/service.test/FakeInstanceAdminAuth") {}

const failWith = (message: string | undefined) =>
	message === undefined ? Effect.void : Effect.fail(new DbError({ message }));

const fakeAuthLayer = (
	errors: {
		readonly createUser?: string;
		readonly createAccount?: string;
		readonly updateAuthUserDisabled?: string;
	},
	emailExists: boolean,
) =>
	Layer.effectContext(
		Effect.gen(function* () {
			const sessionsDeleted = yield* Ref.make(false);
			const rebuilds = yield* Ref.make<readonly UserId[]>([]);
			const lastDisabledUpdate = yield* Ref.make<undefined | DisabledUpdate>(undefined);
			const createdUser = yield* Ref.make<null | Record<string, unknown>>(null);
			const createdAccount = yield* Ref.make<null | Record<string, unknown>>(null);
			return Context.make(
				AuthService,
				partialFake<AuthService["Service"]>({
					currentUser: () => Effect.die("unused"),
					deleteUserSessions: () => Ref.set(sessionsDeleted, true),
					auth: { api: { requestPasswordReset: () => Promise.resolve(undefined) } },
					updateAuthUserDisabled: (_userId: UserId, input: DisabledUpdate) =>
						Ref.set(lastDisabledUpdate, input).pipe(
							Effect.andThen(failWith(errors.updateAuthUserDisabled)),
						),
					createProvisionedUser: (
						...[user, oidc]: Parameters<AuthService["Service"]["createProvisionedUser"]>
					) =>
						Effect.gen(function* () {
							if (emailExists) {
								return "user-already-exists" as const;
							}
							yield* Ref.set(createdUser, user);
							yield* failWith(errors.createUser);
							if (oidc) {
								yield* Ref.set(createdAccount, { ...oidc, userId: user.id });
								yield* failWith(errors.createAccount);
							}
							return null;
						}),
				}),
			).pipe(
				Context.add(
					FoldMarks,
					partialFake<FoldMarks["Service"]>({
						queueUserRebuilds: (userId: UserId) => Ref.update(rebuilds, (ids) => [...ids, userId]),
					}),
				),
				Context.add(FakeInstanceAdminAuth, {
					rebuilds: Ref.get(rebuilds),
					createdUser: Ref.get(createdUser),
					createdAccount: Ref.get(createdAccount),
					sessionsDeleted: Ref.get(sessionsDeleted),
					lastDisabledUpdate: Ref.get(lastDisabledUpdate),
				}),
			);
		}),
	);

const selectingDatabaseLayer = (rows: ReadonlyArray<object>) =>
	fakeDatabaseSession({
		select: () => ({
			from: () => ({
				where: () =>
					Object.assign(Effect.succeed(rows), {
						limit: () => Object.assign(Effect.succeed(rows), { for: () => Effect.succeed(rows) }),
					}),
			}),
		}),
	});

const defaultUserLifecycleServiceLayer = Layer.mock(UserLifecycleService)({
	resetUser: () => Effect.die("unused"),
	deleteUser: () => Effect.die("unused"),
});

const instanceAdminLayer = (options: {
	readonly emailExists?: boolean;
	readonly disableLocalAuth?: boolean;
	readonly rows: ReadonlyArray<object>;
	readonly errors?: Parameters<typeof fakeAuthLayer>[0];
	readonly lifecycle?: Layer.Layer<UserLifecycleService>;
}) =>
	Layer.provideMerge(
		InstanceAdminService.layer.pipe(
			Layer.provideMerge(
				Layer.mergeAll(
					InstanceAdminRepository.layer,
					makeAppConfigLayer({ users: { disableLocalAuth: options.disableLocalAuth ?? false } }),
					fakeAuthLayer(options.errors ?? {}, options.emailExists ?? false),
					Layer.mock(DefinitionRepository)({}),
					Layer.mock(NotificationSubscriptionsService)({ ensureDefaultRules: () => Effect.void }),
					Layer.mock(PluginUserBootstrapDispatcher)({ dispatchAll: () => Effect.void }),
					options.lifecycle ?? defaultUserLifecycleServiceLayer,
				).pipe(Layer.provideMerge(selectingDatabaseLayer(options.rows))),
			),
		),
		BunCrypto.layerSecureRandom,
	);

layer(instanceAdminLayer({ rows: [], disableLocalAuth: true }))((test) => {
	test.effect(
		"blocks password reset when local auth is disabled",
		() =>
			Effect.gen(function* () {
				const service = yield* InstanceAdminService;
				const exit = yield* Effect.exit(service.resetUserPassword(UserId.make("user_1")));
				assertExitFails(
					exit,
					new InstanceAdminRequestFailure({ reason: { code: "local-auth-disabled" } }),
				);
			}),
		testTimeout,
	);
});

layer(instanceAdminLayer({ rows: [{ id: "user_1", disabledAt: null }] }))((test) => {
	test.effect(
		"disables an enabled user and deletes sessions",
		() =>
			Effect.gen(function* () {
				const service = yield* InstanceAdminService;
				const result = yield* service.setUserDisabled(UserId.make("user_1"), true);

				const auth = yield* FakeInstanceAdminAuth;
				const updateInput = yield* auth.lastDisabledUpdate;
				expect(result).toEqual({ id: UserId.make("user_1") });
				expect(yield* auth.sessionsDeleted).toBe(true);
				expect(updateInput?.disabledAt).toBeInstanceOf(Date);
				expect(updateInput?.updatedAt).toEqual<unknown>(updateInput?.disabledAt);
			}),
		testTimeout,
	);
});

const existingDisabledAt = new Date("2024-01-02T00:00:00Z");

layer(instanceAdminLayer({ rows: [{ id: "user_1", disabledAt: existingDisabledAt }] }))((test) => {
	test.effect(
		"preserves an existing disabledAt when disabling an already-disabled user",
		() =>
			Effect.gen(function* () {
				const service = yield* InstanceAdminService;
				const result = yield* service.setUserDisabled(UserId.make("user_1"), true);

				const auth = yield* FakeInstanceAdminAuth;
				expect(result).toEqual({ id: UserId.make("user_1") });
				expect(yield* auth.sessionsDeleted).toBe(true);
				expect((yield* auth.lastDisabledUpdate)?.disabledAt).toBe(existingDisabledAt);
			}),
		testTimeout,
	);
});

layer(instanceAdminLayer({ rows: [{ id: "user_1", disabledAt: null }] }))((test) => {
	test.effect(
		"enabling an already-enabled user does not delete sessions",
		() =>
			Effect.gen(function* () {
				const service = yield* InstanceAdminService;
				const result = yield* service.setUserDisabled(UserId.make("user_1"), false);

				expect(result).toEqual({ id: UserId.make("user_1") });
				expect(yield* (yield* FakeInstanceAdminAuth).sessionsDeleted).toBe(false);
				expect(yield* (yield* FakeInstanceAdminAuth).rebuilds).toEqual([]);
			}),
		testTimeout,
	);
});
