import { expect } from "bun:test";

import {
	type ImpersonationAuthorization,
	OAUTH_IMPERSONATION_WEB_CLIENT_ID,
} from "@ryot-io/contract/oauth";
import { UserId } from "@ryot-io/contract/schema/brands";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { InstanceAdminRequestFailure } from "@ryot-io/instance-contract/account-admin";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Cause, Context, Effect, Exit, Layer, Option, Ref } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { TransientValues } from "#platform/transient-values";
import { transientValue } from "#schema/tables/transient-values";
import { makeAppConfigLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { ImpersonationHandoffInvalid, ImpersonationHandoffs } from "./impersonation-handoffs";
import { LifecycleWriteGuard } from "./lifecycle-write-guard";
import { AuthRepository } from "./repository";

type HandoffTarget = NonNullable<
	Effect.Success<ReturnType<AuthRepository["Service"]["findUserById"]>>
>;

const targetUser: HandoffTarget = {
	image: null,
	id: "target-1",
	name: "Target",
	disabledAt: null,
	email: "target@example.com",
	bootstrapCompletedAt: new Date("2026-09-01T00:00:00.000Z"),
	preferences: {
		weekStart: null,
		interfaceLocale: null,
		contentLanguage: null,
		reportingTimeZone: UTC,
		ratingScale: "hundred",
		disableIntegrations: false,
	},
};

const authorization = (
	overrides: Partial<ImpersonationAuthorization> = {},
): ImpersonationAuthorization => ({
	nonce: "nonce_12345678901",
	state: "state_123456789012",
	codeChallenge: "C".repeat(43),
	clientId: OAUTH_IMPERSONATION_WEB_CLIENT_ID,
	redirectUri: "https://frontend.example/auth/callback",
	...overrides,
});

class HandoffTestState extends Context.Service<
	HandoffTestState,
	{
		readonly userReads: Effect.Effect<ReadonlyArray<string>>;
		readonly setUser: (user: null | HandoffTarget) => Effect.Effect<void>;
		readonly setLifecycleActive: (active: boolean) => Effect.Effect<void>;
	}
>()(
	"@ryot-io/kernel-backend/modules/accounts/auth/impersonation-handoffs.integration.test/HandoffTestState",
) {}

const makeLayer = () =>
	Layer.unwrap(
		Effect.gen(function* () {
			const user = yield* Ref.make<null | HandoffTarget>(targetUser);
			const lifecycleActive = yield* Ref.make(false);
			const userReads = yield* Ref.make<ReadonlyArray<string>>([]);
			const repository = Layer.mock(AuthRepository)({
				findUserById: (userId) =>
					Ref.update(userReads, (reads) => [...reads, userId]).pipe(Effect.andThen(Ref.get(user))),
			});
			const lifecycle = Layer.mock(LifecycleWriteGuard)({
				isActive: () => Ref.get(lifecycleActive),
			});

			return Layer.effect(ImpersonationHandoffs, ImpersonationHandoffs.make).pipe(
				Layer.provideMerge(
					Layer.mergeAll(
						makeAppConfigLayer({ frontendUrl: "https://frontend.example" }),
						TransientValues.layer.pipe(Layer.provideMerge(isolatedDatabaseLayer("handoffs"))),
						repository,
						lifecycle,
					),
				),
				Layer.merge(
					Layer.succeed(HandoffTestState, {
						userReads: Ref.get(userReads),
						setUser: (value) => Ref.set(user, value),
						setLifecycleActive: (value) => Ref.set(lifecycleActive, value),
					}),
				),
			);
		}),
	);

const failure = <A, E>(exit: Exit.Exit<A, E>) => {
	assert(Exit.isFailure(exit));
	const error = Cause.findErrorOption(exit.cause);
	assert(Option.isSome(error));
	return error.value;
};

layer(makeLayer())((test) => {
	test.effect(
		"rejects handoffs while the target is initializing or has an active lifecycle operation",
		() =>
			Effect.gen(function* () {
				const service = yield* ImpersonationHandoffs;
				const state = yield* HandoffTestState;
				const userId = UserId.make(targetUser.id);

				yield* state.setUser({ ...targetUser, bootstrapCompletedAt: null });
				expect(failure(yield* Effect.exit(service.create(userId, authorization())))).toEqual(
					new InstanceAdminRequestFailure({ reason: { code: "user-initializing" } }),
				);

				yield* state.setUser(targetUser);
				yield* state.setLifecycleActive(true);
				expect(failure(yield* Effect.exit(service.create(userId, authorization())))).toEqual(
					new InstanceAdminRequestFailure({ reason: { code: "user-unavailable" } }),
				);
			}),
		testTimeout,
	);
});

layer(makeLayer())((test) => {
	test.effect(
		"rejects untrusted redirects and malformed authorization challenges",
		() =>
			Effect.gen(function* () {
				const service = yield* ImpersonationHandoffs;
				const userId = UserId.make(targetUser.id);
				const invalid = [
					authorization({ redirectUri: "https://attacker.example/auth/callback" }),
					authorization({ codeChallenge: "too-short" }),
					authorization({ state: "short" }),
					authorization({ nonce: "short" }),
				];

				for (const value of invalid) {
					expect(failure(yield* Effect.exit(service.create(userId, value)))).toEqual(
						new InstanceAdminRequestFailure({
							reason: { code: "invalid-impersonation-authorization" },
						}),
					);
				}
			}),
		testTimeout,
	);
});

layer(makeLayer())((test) => {
	test.effect(
		"keeps the redeemable handoff ticket out of the stored key",
		() =>
			Effect.gen(function* () {
				const service = yield* ImpersonationHandoffs;
				const userId = UserId.make(targetUser.id);
				const { ticket } = yield* service.create(userId, authorization());

				const stored = yield* (yield* DatabaseSession).run((db) =>
					db.select({ key: transientValue.key }).from(transientValue),
				);
				expect(stored).toHaveLength(1);
				expect(stored[0]?.key).not.toContain(ticket);
			}),
		testTimeout,
	);
});

layer(makeLayer())((test) => {
	test.effect(
		"rechecks the current target after consuming the handoff",
		() =>
			Effect.gen(function* () {
				const service = yield* ImpersonationHandoffs;
				const state = yield* HandoffTestState;
				const userId = UserId.make(targetUser.id);
				const { ticket } = yield* service.create(userId, authorization());
				yield* state.setUser({ ...targetUser, disabledAt: targetUser.bootstrapCompletedAt });

				expect(failure(yield* Effect.exit(service.consume(ticket)))).toEqual(
					new InstanceAdminRequestFailure({ reason: { code: "user-disabled" } }),
				);
				expect(yield* state.userReads).toEqual([targetUser.id, targetUser.id]);
				expect(
					yield* (yield* DatabaseSession).run((db) => db.select().from(transientValue)),
				).toEqual([]);
			}),
		testTimeout,
	);
});

layer(makeLayer())((test) => {
	test.effect(
		"atomically consumes each handoff once",
		() =>
			Effect.gen(function* () {
				const service = yield* ImpersonationHandoffs;
				const { ticket } = yield* service.create(UserId.make(targetUser.id), authorization());
				const exits = yield* Effect.forEach(
					[service.consume(ticket), service.consume(ticket)],
					Effect.exit,
					{ concurrency: "unbounded" },
				);

				expect(exits.filter(Exit.isSuccess)).toHaveLength(1);
				expect(exits.filter(Exit.isFailure)).toHaveLength(1);
				const failed = exits.find(Exit.isFailure);
				assert(failed !== undefined);
				expect(failure(failed)).toBeInstanceOf(ImpersonationHandoffInvalid);
			}),
		testTimeout,
	);
});
