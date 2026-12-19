import { expect } from "bun:test";

import { UserId } from "@ryot-io/contract/schema/brands";
import { PluginSourceBuilder } from "@ryot-io/kernel-backend/modules/plugins/builds/builder";
import {
	pluginPackageContentHash,
	pluginSourceBuilderTestLayer,
	readBuiltArchive,
	readPluginSourceTree,
} from "@ryot-io/kernel-backend/modules/plugins/builds/builder.test-support";
import { writePluginArchive } from "@ryot-io/plugin-archive";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { readShippedPlugins } from "./shipped-plugins";

layer(pluginSourceBuilderTestLayer, { excludeTestServices: true })((test) => {
	test.effect(
		"builds every shipped plugin's source into the archive ryot plugin build writes",
		() =>
			Effect.gen(function* () {
				const builder = yield* PluginSourceBuilder;
				for (const { root, archive } of yield* readShippedPlugins) {
					const cli = yield* readBuiltArchive(archive);
					const tree = yield* readPluginSourceTree(root);
					const { pluginPackage } = yield* builder.build({
						tree,
						lane: "background",
						ryotRelease: cli.archive.ryotRelease,
						owner: UserId.make("shipped-plugin-build-owner"),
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
				}
			}),
		testTimeout,
	);
});
