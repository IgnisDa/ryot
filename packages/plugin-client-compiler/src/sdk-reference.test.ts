import { expect } from "bun:test";

import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { clientDeclarationHash } from "@ryot-io/plugin-client-contract";
import { compilerPlatformLayer } from "@ryot-io/vite-compiler/platform";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, FileSystem } from "effect";

import { resolveClientPluginCompilerDependencies } from "./dependencies";
import { compileClientPluginModule } from "./module";
import { generateClientSdkReference } from "./sdk-reference";

it.layer(compilerPlatformLayer)("SDK authoring reference", (test) => {
	test.effect(
		"generates deterministic public exports, type-only exports and props without internal paths",
		() =>
			Effect.gen(function* () {
				const topics = yield* generateClientSdkReference();
				const names = topics.map(({ topic }) => topic);
				const reference = topics.map(({ content }) => content).join("\n");
				expect(names[0]).toBe("client-sdk");
				expect(topics[0]?.content).toContain("## Screen presentation guidance");
				expect(topics[0]?.content).toContain("## Supported author imports");
				expect(names).toContain("@ryot-io/plugin-client-sdk/react");
				expect(reference).toContain("createRyotQuery:");
				const ratingScale = reference.split("\n").find((line) => line.startsWith("RatingScale:"));
				for (const value of ["hundred", "ten", "five", "three-point"]) {
					expect(ratingScale).toContain(`"${value}"`);
				}
				expect(ratingScale).not.toContain("Literals<");
				expect(reference).toContain("publication: {");
				expect(reference).toContain("query: <Success>");
				expect(names).toContain("@ryot-io/plugin-ui-sdk/charts");
				expect(reference).toContain("MetricGrid:");
				expect(reference).toContain('variant: "tiles" | "panel" | "plain"');
				expect(reference).toContain("QueryStatusProps:");
				expect(reference).toContain("\nonRetry: () => void;");
				expect(reference).not.toContain("__@queryTypeId@");
				for (const path of ["bootstrap", "runtime", "testing", "schedule"]) {
					expect(names).not.toContain(`@ryot-io/plugin-client-sdk/${path}`);
				}
				expect(names).not.toContain("motion/react");
				expect(reference).not.toContain("/__ryot_sdk_reference__");
				expect(reference).not.toContain(Bun.fileURLToPath(new URL("../../..", import.meta.url)));
				expect(reference).not.toContain("../Users/");
				expect(reference).not.toContain("../home/");
				expect(yield* generateClientSdkReference()).toEqual(topics);
			}),
		{ timeout: 180_000 },
	);

	test.effect(
		"compiles the source-owned screen presentation examples",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const dependencies = yield* resolveClientPluginCompilerDependencies;
				const guidance = yield* fs.readFileString(
					`${dependencies.uiSdkRoot}/../assistant-reference.md`,
				);
				let count = 0;
				for (const match of guidance.matchAll(/```tsx\n([\s\S]*?)\n```/g)) {
					const source = match[1];
					if (source === undefined) {
						continue;
					}
					const entry = "client/page.tsx";
					const result = yield* compileClientPluginModule({
						catalog: {},
						kind: "plugin",
						publicExports: { page: { entry, kind: "page" } },
						files: { [entry]: new TextEncoder().encode(source) },
						packageId: PluginPackageId.make("reference/examples"),
						clientDeclarationHash: clientDeclarationHash({ homeView: null }),
					});
					expect(result.artifact.files.some(({ name }) => name === "module.js")).toBe(true);
					count++;
				}
				expect(count).toBeGreaterThan(0);
			}),
		{ timeout: 180_000 },
	);
});
