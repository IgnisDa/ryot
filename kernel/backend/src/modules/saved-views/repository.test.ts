import { expect } from "bun:test";

import { PluginId, PluginPackageId, UserId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { userSavedViewEffective } from "#schema/user-catalog";
import { fakeDatabaseSession } from "#testing/effect";

import { SavedViewsRepository } from "./repository";

const builtinView = (pluginId: null | string) => ({
	pluginId,
	sort: null,
	icon: "box",
	revision: 1,
	slug: "same",
	sortOrder: 0,
	settings: {},
	filter: null,
	arguments: {},
	isHidden: false,
	isBuiltin: true,
	createdAt: null,
	updatedAt: null,
	userId: "user-1",
	dataSources: null,
	defaultSortOrder: 0,
	id: `builtin-${pluginId ?? "kernel"}`,
	pluginInstallationId: pluginId && "installation-1",
	renderer: { kind: "kernel", name: "entity-browser" },
	name: { key: "test.view", namespace: pluginId ?? "kernel" },
	packageId: pluginId === null ? null : PluginPackageId.make("test/owner"),
});

const fakeQuery = (selected: ReadonlyArray<object>) => {
	const statement: object = Object.assign(Effect.succeed(selected), { where: () => statement });
	return statement;
};

const fakeDatabase = (rows: ReadonlyArray<object>) => ({
	select: () => ({
		from: (table: unknown) => fakeQuery(table === userSavedViewEffective ? rows : []),
	}),
});

const repositoryLayer = (rows: ReadonlyArray<object>) =>
	Layer.effect(SavedViewsRepository, SavedViewsRepository.make).pipe(
		Layer.provide(fakeDatabaseSession(fakeDatabase(rows))),
	);

layer(repositoryLayer([builtinView(null), builtinView("owner-1")]))((test) => {
	test.effect(
		"finds exact kernel and plugin definition owners",
		() =>
			Effect.gen(function* () {
				const repository = yield* SavedViewsRepository;
				const userId = UserId.make("user-1");
				const kernel = yield* repository.findByReference(userId, { slug: "same", kind: "kernel" });
				const plugin = yield* repository.findByReference(userId, {
					slug: "same",
					kind: "plugin",
					pluginId: PluginId.make("owner-1"),
				});
				expect([kernel?.isBuiltin, kernel?.pluginId, kernel?.name]).toEqual([
					true,
					null,
					{ key: "test.view", namespace: "kernel" },
				]);
				expect([plugin?.isBuiltin, plugin?.pluginId]).toEqual([true, "owner-1"]);
			}),
		testTimeout,
	);
});
