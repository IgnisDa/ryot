import { expect } from "bun:test";

import { UserId } from "@ryot-io/contract/schema/brands";
import { writePluginArchive } from "@ryot-io/plugin-archive";
import { PluginBuildFailure } from "@ryot-io/plugin-build/diagnostics";
import { assert } from "@ryot-io/testing/assert";
import { anyOf, stringContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { PluginSourceBuilder } from "./builder";
import {
	pluginPackageContentHash,
	pluginSourceBuilderTestLayer,
	readBuiltArchive,
	readPluginSourceTree,
} from "./builder.test-support";

const fixtureRoot = Bun.fileURLToPath(
	new URL("../../../../../../plugins/fixture", import.meta.url),
);
const owner = UserId.make("plugin-build-owner");

layer(pluginSourceBuilderTestLayer, { excludeTestServices: true })((test) => {
	test.effect(
		"builds the fixture's source into the package ryot plugin build writes",
		() =>
			Effect.gen(function* () {
				const cli = yield* readBuiltArchive(`${fixtureRoot}/dist/example/fixture.zip`);
				const tree = yield* readPluginSourceTree(fixtureRoot);
				const { pluginPackage } = yield* (yield* PluginSourceBuilder).build({
					tree,
					owner,
					lane: "interactive",
					ryotRelease: cli.archive.ryotRelease,
				});

				expect(
					sha256Hex(
						writePluginArchive({
							source: tree,
							cache: pluginPackage,
							ryotRelease: cli.archive.ryotRelease,
						}),
					),
				).toBe(sha256Hex(cli.bytes));
				expect(yield* pluginPackageContentHash(pluginPackage, tree)).toBe(
					yield* pluginPackageContentHash(cli.pluginPackage, cli.archive.source),
				);
			}),
		testTimeout,
	);

	test.effect(
		"reports a definition that reads the clock while loading as a declaration diagnostic at its line",
		() =>
			Effect.gen(function* () {
				const entry = "backend/operations/greet.sandbox.ts";
				const tree = yield* readPluginSourceTree(fixtureRoot);
				const source = new TextDecoder().decode(tree[entry]);
				const failure = yield* (yield* PluginSourceBuilder)
					.build({
						owner,
						lane: "interactive",
						ryotRelease: "0.0.0",
						tree: {
							...tree,
							[entry]: new TextEncoder().encode(
								`${source}\nif (Date.now() < 0) {\n\tthrow new Error("Unreachable");\n}\n`,
							),
						},
					})
					.pipe(Effect.flip);

				assert(failure instanceof PluginBuildFailure);
				expect(failure.diagnostics).toEqual<unknown>([
					{
						file: entry,
						phase: "declare",
						severity: "error",
						column: anyOf(Number),
						code: "declaration-failed",
						line: source.split("\n").length + 1,
						message: stringContaining(
							"Declaration code cannot use ambient nondeterminism: Date.now",
						),
					},
				]);
			}),
		testTimeout,
	);
});
