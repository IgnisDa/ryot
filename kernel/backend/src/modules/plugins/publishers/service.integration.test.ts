import { expect } from "bun:test";

import {
	PluginConflictError,
	PluginFirstPartyAppRequired,
	PluginRequestError,
} from "@ryot-io/contract/modules/plugins/schemas";
import { PluginPackageId, UserId } from "@ryot-io/contract/schema/brands";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { revisionDatabaseLayer } from "../packages/revision.test-support";
import { PluginPublishers } from "./service";

const userNamed = (name: string) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const id = UserId.make(yield* randomUuid);
		yield* session.run((db) =>
			db.insert(tables.user).values({ id, name, email: `${id}@example.test` }),
		);
		return id;
	});

const insertPlugin = (packageId: string, ownerId: null | UserId, status: string) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.insert(tables.plugin)
				.values({ status, ownerId, packageId: PluginPackageId.make(packageId) }),
		),
	);

const systemPublisher = Effect.gen(function* () {
	const publisher = `system-${yield* randomUuid}`;
	yield* insertPlugin(`${publisher}/tool`, null, "inactive");
	return publisher;
});

const publisherOf = (userId: UserId) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({ publisher: tables.user.pluginPublisher })
				.from(tables.user)
				.where(eq(tables.user.id, userId)),
		),
	).pipe(Effect.map(([row]) => row?.publisher));

const locked = <A, E>(
	work: (publishers: PluginPublishers["Service"]) => Effect.Effect<A, E, DatabaseSession>,
) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const publishers = yield* PluginPublishers;
		return yield* session.transaction(work(publishers));
	});

const claim = (userId: UserId) => locked((publishers) => publishers.claim(userId));

const adopt = (userId: UserId, packageId: string) =>
	locked((publishers) => publishers.adopt(userId, PluginPackageId.make(packageId)));

const set = (userId: UserId, publisher: string, firstParty = true) =>
	Effect.flatMap(PluginPublishers, (publishers) =>
		publishers.set({ userId, publisher, firstParty }),
	);

const reserved = new PluginRequestError({ reason: { code: "publisher-reserved" } });

layer(
	PluginPublishers.layer.pipe(
		Layer.provide(AuthRepository.layer),
		Layer.provideMerge(revisionDatabaseLayer),
	),
)("plugin publishers", (it) => {
	it.effect(
		"defaults to the slug of the account name once",
		() =>
			Effect.gen(function* () {
				const userId = yield* userNamed("  José Núñez_Dev  ");
				expect(yield* claim(userId)).toBe("jose-nunez-dev");
				const session = yield* DatabaseSession;
				yield* session.run((db) =>
					db.update(tables.user).set({ name: "Renamed" }).where(eq(tables.user.id, userId)),
				);
				expect(yield* claim(userId)).toBe("jose-nunez-dev");
				expect(yield* publisherOf(userId)).toBe("jose-nunez-dev");
			}),
		testTimeout,
	);

	it.effect(
		"falls back to a publisher of the account when its name has no usable slug",
		() =>
			Effect.gen(function* () {
				const system = yield* systemPublisher;
				for (const name of ["李雷", "Admin", system.toUpperCase()]) {
					const userId = yield* userNamed(name);
					expect(yield* claim(userId)).toBe(`user-${sha256Hex(userId).slice(0, 8)}`);
				}
			}),
		testTimeout,
	);

	it.effect(
		"refuses to claim a publisher that a system plugin took after it was set",
		() =>
			Effect.gen(function* () {
				const userId = yield* userNamed("Owner");
				const publisher = `taken-${yield* randomUuid}`;
				yield* set(userId, publisher);
				yield* insertPlugin(`${publisher}/tool`, null, "inactive");
				expect(yield* Effect.flip(claim(userId))).toEqual(reserved);
			}),
		testTimeout,
	);

	it.effect(
		"refuses reserved publishers and callers other than Ryot's own apps",
		() =>
			Effect.gen(function* () {
				const userId = yield* userNamed("Owner");
				expect(yield* Effect.flip(set(userId, "ryot"))).toEqual(reserved);
				expect(yield* Effect.flip(set(userId, yield* systemPublisher))).toEqual(reserved);
				expect(yield* Effect.flip(set(userId, "mine", false))).toEqual(
					new PluginFirstPartyAppRequired({ reason: { code: "first-party-app-required" } }),
				);
				expect(yield* publisherOf(userId)).toBeNull();
			}),
		testTimeout,
	);

	it.effect(
		"changes the publisher only while the user has no active or pending private plugins under it",
		() =>
			Effect.gen(function* () {
				const userId = yield* userNamed("Owner");
				yield* set(userId, "first");
				yield* insertPlugin("first/plugin", userId, "inactive");
				yield* insertPlugin("other/plugin", userId, "pending");
				yield* set(userId, "second");
				yield* insertPlugin("second/plugin", userId, "pending");
				expect(yield* Effect.flip(set(userId, "third"))).toEqual(
					new PluginConflictError({ reason: { code: "publisher-locked" } }),
				);
				yield* set(userId, "second");
				expect(yield* publisherOf(userId)).toBe("second");
			}),
		testTimeout,
	);

	it.effect(
		"adopts the first pushed publisher and refuses another or a reserved one",
		() =>
			Effect.gen(function* () {
				const userId = yield* userNamed("Owner");
				yield* adopt(userId, "mine/first");
				yield* adopt(userId, "mine/second");
				expect(yield* Effect.flip(adopt(userId, "theirs/plugin"))).toEqual(
					new PluginConflictError({ reason: { publisher: "mine", code: "publisher-mismatch" } }),
				);
				expect(yield* publisherOf(userId)).toBe("mine");
				const newcomer = yield* userNamed("Newcomer");
				expect(yield* Effect.flip(adopt(newcomer, `${yield* systemPublisher}/plugin`))).toEqual(
					reserved,
				);
				expect(yield* publisherOf(newcomer)).toBeNull();
			}),
		testTimeout,
	);
});
