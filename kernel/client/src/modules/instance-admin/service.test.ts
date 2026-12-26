import { describe, expect } from "bun:test";

import type { ContractSuccess } from "@ryot-io/contract/client";
import type { ImpersonationAuthorization } from "@ryot-io/contract/oauth";
import { UserId } from "@ryot-io/contract/schema/brands";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Fiber, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";

import { ServerOrigin } from "#/api/origin";
import { makeAdminApiStub } from "#/api/ports.test-layer";
import {
	InstanceAdminService,
	InstanceAdminSessionNotFound,
} from "#/modules/instance-admin/service";
import {
	InstanceAdminSessionService,
	makeInstanceAdminSessionService,
} from "#/modules/instance-admin/session";
import type { InstanceAdminUserLifecycleOperation } from "#/modules/instance-admin/user-lifecycle";

const origin = ServerOrigin.make("https://ryot.example");
const otherOrigin = ServerOrigin.make("https://other.example");

const operation = (
	kind: InstanceAdminUserLifecycleOperation["kind"],
	status: InstanceAdminUserLifecycleOperation["status"],
	overrides: Partial<InstanceAdminUserLifecycleOperation> = {},
): InstanceAdminUserLifecycleOperation => ({
	kind,
	status,
	failure: null,
	startedAt: null,
	finishedAt: null,
	resetResult: null,
	id: `${kind}-operation`,
	userId: UserId.make("user-1"),
	createdAt: "2026-09-01T00:00:00.000Z",
	...overrides,
});

const page = (items: readonly Record<string, unknown>[]) => ({
	items,
	type: "rows" as const,
	pageInfo: { limit: 50, hasMore: false, nextCursor: null },
});

type InstanceAdminCall = {
	readonly name: string;
	readonly token: string;
	readonly request?: unknown;
	readonly origin: ServerOrigin;
	readonly document?: ReturnType<typeof bindTestRequest>;
};

const resetResult = {
	email: "reader@example.com",
	userId: UserId.make("user-1"),
	resetUrl: "https://ryot.example/reset-password?token=reset-secret",
};

const authorization: ImpersonationAuthorization = {
	nonce: "nonce-1",
	state: "state-1",
	codeChallenge: "challenge-1",
	clientId: "ryot-impersonation-web",
	redirectUri: "https://ryot.example/auth/callback",
};

class FakeInstanceAdminApi extends Context.Service<
	FakeInstanceAdminApi,
	{
		readonly lifecyclePolls: Effect.Effect<number>;
		readonly calls: Effect.Effect<ReadonlyArray<InstanceAdminCall>>;
	}
>()("@ryot-io/kernel-client/modules/instance-admin/service.test/FakeInstanceAdminApi") {}

const instanceAdminLayer = () =>
	Layer.unwrap(
		Effect.gen(function* () {
			const calls = yield* Ref.make<ReadonlyArray<InstanceAdminCall>>([]);
			const lifecyclePolls = yield* Ref.make(0);
			let nextSession = 0;
			const session = Layer.succeed(
				InstanceAdminSessionService,
				makeInstanceAdminSessionService(() => `session-${++nextSession}`),
			);
			const recordCall = (call: InstanceAdminCall) => Ref.update(calls, (all) => [...all, call]);
			const record =
				<
					M extends
						| "resetUser"
						| "deleteUser"
						| "setUserDisabled"
						| "resetUserPassword"
						| "startUserImpersonation",
				>(
					name: M,
					respond: () => ContractSuccess<"instanceAdmin", M>,
				) =>
				(
					{ token, origin: requestedOrigin }: { token: string; origin: ServerOrigin },
					request?: unknown,
				) =>
					recordCall({ name, token, request, origin: requestedOrigin }).pipe(Effect.map(respond));
			const instanceAdmin = makeAdminApiStub({
				serverLogs: {
					list: ({ token, origin: requestedOrigin }, { query: { after, limit } }) =>
						recordCall({
							token,
							name: "listLogs",
							origin: requestedOrigin,
							request: { after, limit },
						}).pipe(
							Effect.map(() => ({
								files: [],
								pageInfo: { limit, hasMore: false, nextCursor: null },
							})),
						),
				},
				instanceAdmin: {
					resetUser: record("resetUser", () => ({ operationId: "reset-operation" })),
					deleteUser: record("deleteUser", () => ({ operationId: "delete-operation" })),
					setUserDisabled: record("setUserDisabled", () => ({ id: UserId.make("user-1") })),
					resetUserPassword: record("resetUserPassword", () => ({
						email: resetResult.email,
						resetUrl: resetResult.resetUrl,
					})),
					startUserImpersonation: record("startUserImpersonation", () => ({
						ticket: "handoff-ticket",
						expiresAt: 1_800_000_000_000,
					})),
				},
				adminRyotql: {
					execute: ({ token, origin: requestedOrigin }, { payload }) =>
						Effect.gen(function* (): Effect.fn.Return<ContractSuccess<"adminRyotql", "execute">> {
							const document = bindTestRequest(payload);
							yield* recordCall({ token, document, name: "query", origin: requestedOrigin });
							const { queries } = document;

							if (Object.hasOwn(queries, "users")) {
								return {
									data: {
										total: { type: "aggregate", items: [{ count: 1 }] },
										users: page([
											{
												id: "user-1",
												name: "Reader",
												disabledAt: null,
												authState: "credential",
												twoFactorEnabled: false,
												email: "reader@example.com",
												createdAt: "2026-09-01T00:00:00.000Z",
											},
										]),
									},
								};
							} else if (Object.hasOwn(queries, "entries")) {
								return { data: { entries: page([]) } };
							} else if (Object.hasOwn(queries, "operation")) {
								yield* Ref.update(lifecyclePolls, (count) => count + 1);
								const deleted = (yield* Ref.get(calls)).some(({ name }) => name === "deleteUser");
								return {
									data: {
										operation: page([
											deleted
												? operation("delete", "completed")
												: operation("reset", "completed", { resetResult }),
										]),
									},
								};
							}
							return yield* Effect.die(new Error("Unexpected admin query"));
						}),
				},
			});
			return Layer.mergeAll(
				InstanceAdminService.layer.pipe(Layer.provide(instanceAdmin), Layer.provide(session)),
				session,
				Layer.succeed(FakeInstanceAdminApi, {
					calls: Ref.get(calls),
					lifecyclePolls: Ref.get(lifecyclePolls),
				}),
			);
		}),
	);

describe("Server administration service", () => {
	layer(instanceAdminLayer())((test) => {
		test.effect(
			"uses each session's admin origin and token for cursor reads and writes",
			() => {
				return Effect.gen(function* () {
					const sessions = yield* InstanceAdminSessionService;
					const api = yield* FakeInstanceAdminApi;
					const sessionId = yield* sessions.create(origin, "admin-secret");
					const service = yield* InstanceAdminService;

					const users = yield* service.listUsers(sessionId, "reader", undefined, 25);
					expect(users).toMatchObject({ total: 1, items: [{ email: "reader@example.com" }] });
					expect((yield* service.listUsers(sessionId, "reader", "cursor-2", 25)).total).toBe(1);
					expect(yield* service.getMigrationReport(sessionId, "report-cursor")).toMatchObject({
						items: [],
						pageInfo: { nextCursor: null },
					});
					expect(yield* service.resetUserPassword(sessionId, "user-1")).toEqual({
						email: resetResult.email,
						resetUrl: resetResult.resetUrl,
					});
					expect(yield* service.setUserDisabled(sessionId, "user-1", true)).toMatchObject({
						id: "user-1",
					});
					expect((yield* service.deleteUser(sessionId, "user-1")).status).toBe("completed");

					expect((yield* api.calls)[6]?.document?.queries.operation).toMatchObject({
						from: { table: "userLifecycleOperation" },
					});
					const otherSessionId = yield* sessions.create(otherOrigin, "other-secret");
					expect((yield* service.listUsers(otherSessionId, "", undefined, 50)).total).toBe(1);
					const calls = yield* api.calls;
					expect(
						calls.map(({ token, origin: requestedOrigin }) => ({ token, origin: requestedOrigin })),
					).toEqual([
						...Array.from({ length: 7 }, () => ({ origin, token: "admin-secret" })),
						{ origin: otherOrigin, token: "other-secret" },
					]);
					expect(calls[0]?.document?.queries.users).toMatchObject({
						output: { pagination: { limit: 25 } },
					});
					expect(calls[1]?.document?.queries.users).toMatchObject({
						output: { pagination: { limit: 25, after: "cursor-2" } },
					});
					expect(calls[2]?.document?.queries.entries).toMatchObject({
						output: { pagination: { limit: 50, after: "report-cursor" } },
					});
					expect(calls.slice(3, 7).map(({ name, request }) => ({ name, request }))).toEqual([
						{ name: "resetUserPassword", request: { params: { userId: "user-1" } } },
						{
							name: "setUserDisabled",
							request: { payload: { disabled: true }, params: { userId: "user-1" } },
						},
						{ name: "deleteUser", request: { params: { userId: "user-1" } } },
						{ name: "query", request: undefined },
					]);
				});
			},
			testTimeout,
		);
	});

	layer(instanceAdminLayer())((test) => {
		test.effect(
			"passes server log cursors and limits through the session API",
			() =>
				Effect.gen(function* () {
					const sessions = yield* InstanceAdminSessionService;
					const sessionId = yield* sessions.create(origin, "admin-secret");
					const service = yield* InstanceAdminService;
					const api = yield* FakeInstanceAdminApi;

					expect((yield* service.listLogs(sessionId, undefined, 25)).files).toEqual([]);
					expect((yield* service.listLogs(sessionId, "log-cursor", 25)).pageInfo.nextCursor).toBe(
						null,
					);
					expect((yield* api.calls).map(({ name, request }) => ({ name, request }))).toEqual([
						{ name: "listLogs", request: { limit: 25, after: undefined } },
						{ name: "listLogs", request: { limit: 25, after: "log-cursor" } },
					]);
				}),
			testTimeout,
		);
	});

	layer(instanceAdminLayer())((test) => {
		test.effect(
			"polls reset operations through the admin recipe and returns the result",
			() => {
				return Effect.gen(function* () {
					const api = yield* FakeInstanceAdminApi;
					const sessionId = yield* (yield* InstanceAdminSessionService).create(
						origin,
						"admin-secret",
					);
					const service = yield* InstanceAdminService;
					const fiber = yield* Effect.forkChild(service.resetUser(sessionId, "user-1"));

					yield* TestClock.adjust("2 seconds");

					expect(yield* Fiber.join(fiber)).toEqual(resetResult);
					expect(yield* api.lifecyclePolls).toBe(1);
					const calls = yield* api.calls;
					expect(calls.map(({ name }) => name)).toEqual(["resetUser", "query"]);
					expect(calls[1]?.document?.queries.operation).toMatchObject({
						from: { table: "userLifecycleOperation" },
					});
				});
			},
			testTimeout,
		);
	});

	layer(instanceAdminLayer())((test) => {
		test.effect(
			"fails before impersonation transport when the session is missing",
			() => {
				return Effect.gen(function* () {
					const service = yield* InstanceAdminService;
					const error = yield* Effect.flip(
						service.startUserImpersonation("missing-session", "user-1", authorization),
					);

					expect(error).toEqual(new InstanceAdminSessionNotFound({ sessionId: "missing-session" }));
					expect(yield* (yield* FakeInstanceAdminApi).calls).toEqual([]);
				});
			},
			testTimeout,
		);
	});
});
