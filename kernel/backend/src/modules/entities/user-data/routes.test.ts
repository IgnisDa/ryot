import { expect } from "bun:test";

import { AuthMiddleware, DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import { AppContract } from "@ryot-io/contract/contract";
import { PolicyRejected, PolicyUnavailable } from "@ryot-io/contract/modules/changes/policies";
import { EntityUserDataBadRequest } from "@ryot-io/contract/modules/entity-user-data/schemas";
import { RelationshipBadRequest } from "@ryot-io/contract/modules/relationships/schemas";
import type { AccessClass } from "@ryot-io/contract/oauth";
import { EntityId, EventId, UserId } from "@ryot-io/contract/schema/brands";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Ref } from "effect";
import { HttpClientRequest, HttpRouter, HttpServer } from "effect/http";
import { HttpApiMiddleware, HttpApiTest } from "effect/http-api";

import { makeAuthMiddleware } from "#modules/accounts/auth/service";
import { fakeCommit } from "#modules/changes/change-sets.test-support";
import type { Changes, ChangesWriter } from "#modules/changes/changes";
import { CommitConflict } from "#modules/changes/conflict";
import { ChangeSets } from "#modules/changes/service";
import type { DomainLifecycleCommand } from "#modules/entities/write-context";
import { rejectingAdminAndPublicationMiddleware } from "#testing/route-middleware";

import { EntityUserDataRoutesLive } from "./routes";

const owner = UserId.make("owner");
const recipient = UserId.make("recipient");
const rejection = { namespace: "kernel", key: "policy.locked" };
const client = HttpApiTest.groups(AppContract, ["entityUserData"]);
type RecordedCommand = { changes: Changes; writer: ChangesWriter; command: DomainLifecycleCommand };

class RouteCaller extends Context.Service<
	RouteCaller,
	{
		readonly recordedCommands: Effect.Effect<ReadonlyArray<RecordedCommand>>;
		readonly sendAs: (userId: UserId, accessClass: AccessClass) => Effect.Effect<void>;
	}
>()("@ryot-io/kernel-backend/modules/entities/user-data/routes.test/RouteCaller") {}

const credential = (userId: UserId, accessClass: AccessClass) => ({
	authorization: {
		userId,
		accessClass,
		writeAccess: "unattended" as const,
		credential: { clientId: "ryot-web", kind: "oauth" as const },
	},
	user: {
		id: userId,
		image: null,
		name: userId,
		accountUserId: userId,
		email: `${userId}@example.test`,
		preferences: {
			weekStart: null,
			interfaceLocale: null,
			contentLanguage: null,
			reportingTimeZone: UTC,
			disableIntegrations: false,
			ratingScale: "hundred" as const,
		},
	},
});

const routesLayer = Layer.unwrap(
	Effect.gen(function* () {
		const caller = yield* Ref.make<{ userId: UserId; accessClass: AccessClass }>({
			userId: owner,
			accessClass: "standard",
		});
		const commands = yield* Ref.make<ReadonlyArray<RecordedCommand>>([]);
		const serviceLayer = Layer.mock(ChangeSets)({
			commit: fakeCommit(({ changes, command, options }) => {
				const clearedId = changes.entities?.clears?.[0]?.entityId;
				if (clearedId === "edited") {
					return Effect.fail(
						new CommitConflict({
							reason: { code: "event-stale", eventId: EventId.make("edited") },
						}),
					);
				}
				if (clearedId === "unavailable") {
					return Effect.fail(new PolicyUnavailable({ reason: { code: "policy-unavailable" } }));
				}
				if (clearedId === "failing") {
					return Effect.fail(new PolicyRejected({ reason: { code: "policy-execution-failed" } }));
				}
				if (clearedId === "refused") {
					return Effect.fail(
						new PolicyRejected({ reason: { message: rejection, code: "policy-rejected" } }),
					);
				}
				if (clearedId === "related") {
					return Effect.fail(
						new RelationshipBadRequest({ reason: { code: "concurrent-relationship-change" } }),
					);
				}
				return Ref.update(commands, (all) => [
					...all,
					{ changes, command, writer: options.writer },
				]).pipe(
					Effect.as({
						deleted: [],
						signals: [],
						entities: [],
						outcomes: [],
						relationships: [],
						committed: { events: [] },
						cleared: (changes.entities?.clears ?? []).map(({ entityId }) => ({
							entityId,
							deletedEventsCount: 0,
							deletedRelationshipsCount: 0,
						})),
						merged: (changes.entities?.merges ?? []).map(({ mergeFrom, mergeInto }) => ({
							mergeFrom,
							mergeInto,
							movedEventsCount: 0,
							movedRelationshipsCount: 0,
						})),
					}),
				);
			}),
		});
		const auth = makeAuthMiddleware(
			{
				apiKeyUser: () =>
					Effect.fail(new AuthUnauthorized({ reason: { code: "authentication-required" } })),
				oauthUser: (token) => {
					const [userId = "", accessClass] = token.split("|");
					return Effect.succeed(
						credential(UserId.make(userId), accessClass === "demo" ? "demo" : "standard"),
					);
				},
			},
			{ isActive: () => Effect.succeed(false) },
		);
		return Layer.mergeAll(
			EntityUserDataRoutesLive,
			HttpServer.layerServices,
			rejectingAdminAndPublicationMiddleware,
			HttpApiMiddleware.layerClient(AuthMiddleware, ({ next, request }) =>
				Effect.flatMap(Ref.get(caller), ({ userId, accessClass }) =>
					next(HttpClientRequest.bearerToken(request, `${userId}|${accessClass}`)),
				),
			),
			Layer.succeed(RouteCaller, {
				recordedCommands: Ref.get(commands),
				sendAs: (userId, accessClass) => Ref.set(caller, { userId, accessClass }),
			}),
		).pipe(
			Layer.provideMerge(serviceLayer),
			HttpRouter.provideRequest(serviceLayer),
			Layer.provideMerge(Layer.succeed(AuthMiddleware, auth)),
		);
	}),
);

layer(routesLayer)((test) => {
	test.effect(
		"writes clear and merge commands for the caller and refuses demo access",
		() =>
			Effect.gen(function* () {
				const api = yield* client;
				const caller = yield* RouteCaller;
				const clearRequest = { params: { entityId: EntityId.make("entity") } };
				expect(yield* api.entityUserData.clearEntityUserData(clearRequest)).toEqual({
					deletedEventsCount: 0,
					deletedRelationshipsCount: 0,
					entityId: EntityId.make("entity"),
				});
				expect(
					yield* api.entityUserData.mergeEntityUserData({
						payload: { mergeFrom: EntityId.make("source"), mergeInto: EntityId.make("target") },
					}),
				).toEqual({
					movedEventsCount: 0,
					movedRelationshipsCount: 0,
					mergeFrom: EntityId.make("source"),
					mergeInto: EntityId.make("target"),
				});
				yield* caller.sendAs(recipient, "standard");
				yield* api.entityUserData.clearEntityUserData(clearRequest);
				const failure = yield* Effect.flip(
					caller
						.sendAs(recipient, "demo")
						.pipe(Effect.andThen(api.entityUserData.clearEntityUserData(clearRequest))),
				);
				expect(failure).toBeInstanceOf(DemoOperationProtected);
				const commands = yield* caller.recordedCommands;
				expect(commands.map(({ writer, changes }) => ({ writer, changes }))).toEqual([
					{
						writer: { kind: "kernel", actorUserId: owner, scopeUserId: owner },
						changes: {
							entities: { clears: [{ entitySchemaSlug: null, entityId: EntityId.make("entity") }] },
						},
					},
					{
						writer: { kind: "kernel", actorUserId: owner, scopeUserId: owner },
						changes: {
							entities: {
								merges: [
									{
										entitySchemaSlug: null,
										mergeFrom: EntityId.make("source"),
										mergeInto: EntityId.make("target"),
									},
								],
							},
						},
					},
					{
						writer: { kind: "kernel", actorUserId: recipient, scopeUserId: recipient },
						changes: {
							entities: { clears: [{ entitySchemaSlug: null, entityId: EntityId.make("entity") }] },
						},
					},
				]);
				expect(commands.map(({ command }) => command.writeContext)).toEqual([null, null, null]);
				expect(commands.map(({ command }) => command.itemIdentity)).toEqual([
					"entity-user-data:clear",
					"entity-user-data:merge",
					"entity-user-data:clear",
				]);
				expect(commands.map(({ command }) => command.causation.initiator)).toEqual([
					{ id: owner, kind: "user" },
					{ id: owner, kind: "user" },
					{ kind: "user", id: recipient },
				]);
			}),
		testTimeout,
	);

	test.effect(
		"reports a concurrent event change as an actionable user-data conflict",
		() =>
			Effect.gen(function* () {
				const api = yield* client;
				yield* (yield* RouteCaller).sendAs(owner, "standard");
				expect(
					yield* Effect.flip(
						api.entityUserData.clearEntityUserData({
							params: { entityId: EntityId.make("edited") },
						}),
					),
				).toEqual(new EntityUserDataBadRequest({ reason: { code: "state-conflict" } }));
			}),
		testTimeout,
	);

	test.effect(
		"reports a rejected relationship change as a failed relationship merge",
		() =>
			Effect.gen(function* () {
				const api = yield* client;
				yield* (yield* RouteCaller).sendAs(owner, "standard");
				expect(
					yield* Effect.flip(
						api.entityUserData.clearEntityUserData({
							params: { entityId: EntityId.make("related") },
						}),
					),
				).toEqual(new EntityUserDataBadRequest({ reason: { code: "relationship-merge-failed" } }));
			}),
		testTimeout,
	);

	test.effect(
		"passes a policy's failure through as rejected or unavailable",
		() =>
			Effect.gen(function* () {
				const api = yield* client;
				yield* (yield* RouteCaller).sendAs(owner, "standard");
				const failure = (entityId: string) =>
					Effect.flip(
						api.entityUserData.clearEntityUserData({
							params: { entityId: EntityId.make(entityId) },
						}),
					);
				expect(yield* failure("unavailable")).toEqual(
					new PolicyUnavailable({ reason: { code: "policy-unavailable" } }),
				);
				expect(yield* failure("failing")).toEqual(
					new PolicyRejected({ reason: { code: "policy-execution-failed" } }),
				);
				expect(yield* failure("refused")).toEqual(
					new PolicyRejected({ reason: { message: rejection, code: "policy-rejected" } }),
				);
			}),
		testTimeout,
	);
});
