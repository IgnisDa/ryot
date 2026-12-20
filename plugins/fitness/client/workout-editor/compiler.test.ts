import { expect } from "bun:test";

import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { compileClientPluginModule } from "@ryot-io/plugin-build/client/module";
import { compilerPlatformLayer } from "@ryot-io/plugin-build/vite/platform";
import { clientDeclarationHash } from "@ryot-io/plugin-client-contract";
import { CATALOG_MESSAGES_MODULE } from "@ryot-io/plugin-kit/messages-module";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, FileSystem } from "effect";

import { declaredManifest } from "../../tests/declared-manifest";
import { englishCatalog } from "../../tests/english-catalog";

layer(compilerPlatformLayer)((test) => {
	test.effect(
		"packages the shared editor and its audio through the real client compiler",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const paths = [
					...new Bun.Glob("{client,shared}/**/*.{ts,tsx,mp3}").scanSync({ cwd: "." }),
				].filter((path) => !path.includes(".test.") && path !== CATALOG_MESSAGES_MODULE);
				const sources = yield* Effect.forEach(paths, (path) =>
					fs.readFile(path).pipe(Effect.map((bytes) => [path, bytes] as const)),
				);
				const client = declaredManifest.client;
				assert(client?.exports);
				const input = {
					name: "Fitness",
					kind: "plugin" as const,
					catalog: englishCatalog,
					publicExports: client.exports,
					files: Object.fromEntries(sources),
					packageId: PluginPackageId.make("ryot/fitness"),
					clientDeclarationHash: clientDeclarationHash(client),
				};
				const compiled = yield* compileClientPluginModule(input);
				expect(compiled.artifact.files.some(({ name }) => name.endsWith(".js"))).toBe(true);
				expect(compiled.artifact.files.filter(({ name }) => name.endsWith(".mp3"))).toHaveLength(5);
			}),
		testTimeout,
	);
});
