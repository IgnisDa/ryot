import {
	pluginLoadLayer,
	verifyPluginSandboxScriptsLoad,
} from "@ryot-app/kernel-backend/modules/scripts/plugin-load.test-support";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { readShippedPlugins } from "./shipped-plugins";

layer(pluginLoadLayer, { excludeTestServices: true })((test) => {
	test.effect(
		"compiles and loads every shipped plugin's declared sandbox scripts",
		() =>
			readShippedPlugins.pipe(
				Effect.flatMap((plugins) =>
					Effect.forEach(plugins, ({ root }) => verifyPluginSandboxScriptsLoad(root), {
						discard: true,
					}),
				),
			),
		testTimeout,
	);
});
