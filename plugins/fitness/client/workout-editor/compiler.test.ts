import { expect } from "bun:test";

import { PluginPackageId } from "@ryot-app/contract/schema/brands";
import { compileClientPluginModule } from "@ryot-app/plugin-client-compiler";
import { CLIENT_API_VERSION, clientDeclarationHash } from "@ryot-app/plugin-client-contract";
import { CATALOG_MESSAGES_MODULE } from "@ryot-app/plugin-kit/messages-module";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { compilerPlatformLayer } from "@ryot-app/vite-compiler/platform";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, FileSystem } from "effect";

import { fitnessPlugin } from "../../manifest/plugin";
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
				const input = {
					name: "Fitness",
					kind: "plugin" as const,
					catalog: englishCatalog,
					apiVersion: CLIENT_API_VERSION,
					files: Object.fromEntries(sources),
					publicExports: fitnessPlugin.client.exports,
					packageId: PluginPackageId.make("ryot/fitness"),
					clientDeclarationHash: clientDeclarationHash(fitnessPlugin.client),
				};
				const compiled = yield* compileClientPluginModule(input);
				expect(compiled.artifact.files.some(({ name }) => name.endsWith(".js"))).toBe(true);
				expect(compiled.artifact.files.filter(({ name }) => name.endsWith(".mp3"))).toHaveLength(5);
			}),
		testTimeout,
	);
});
