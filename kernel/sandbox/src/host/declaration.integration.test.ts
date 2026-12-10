import { expect } from "bun:test";

import { BunCrypto, BunServices } from "@effect/platform-bun";
import { SandboxRunError } from "@ryot-io/contract/errors";
import type { SandboxExecutionSubject } from "@ryot-io/contract/modules/scripts/schemas";
import { SandboxScriptId, UserId } from "@ryot-io/contract/schema/brands";
import { PLUGIN_SOURCE_ROOTS, pluginSourcePathIssue } from "@ryot-io/plugin-archive/source";
import { compilePluginPackage } from "@ryot-io/plugin-backend-compiler/plugin-manifest";
import { declarationFragment } from "@ryot-io/plugin-backend-sdk/declaration";
import { compilePluginCatalogs } from "@ryot-io/plugin-build/catalogs";
import { assert } from "@ryot-io/testing/assert";
import { objectContaining, stringContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { compilerPlatformLayer } from "@ryot-io/vite-compiler/platform";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, FileSystem, Layer, Path } from "effect";

import { MiB, SANDBOX_LIMITS } from "../protocol/limits";
import { SandboxExecutionAuthority } from "./authority";
import { SandboxExecutor } from "./executor";
import { SandboxHostFunctions } from "./host-functions";
import {
	makeSandboxHostConfigLayer,
	testExecutionId,
	unusedSandboxHostFunctions,
} from "./host.test-support";
import type { SandboxRunInput } from "./invocation";
import { makeUserSubject } from "./run-input.test-support";
import { SandboxStateStore } from "./state-store";

const owner = UserId.make("declaration-owner");
const buildSubject = { userId: owner, type: "plugin-build" } as const;
const fullTierImports = ["@ryot-io/plugin-backend-sdk/youtubei"];
const hostCalls: Array<string> = [];

const declarationLayer = Layer.unwrap(
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const root = yield* fs.realPath(
			yield* fs.makeTempDirectoryScoped({ prefix: "ryot-sandbox-declaration-" }),
		);
		return SandboxExecutor.layer.pipe(
			Layer.provideMerge(compilerPlatformLayer),
			Layer.provideMerge(SandboxStateStore.memoryLayer),
			Layer.provideMerge(
				Layer.mergeAll(
					makeSandboxHostConfigLayer({ tempDirectory: root, runId: "declaration-test-run" }),
					Layer.succeed(SandboxExecutionAuthority, { resolve: () => Effect.succeed("user") }),
					Layer.succeed(
						SandboxHostFunctions,
						unusedSandboxHostFunctions({
							httpCall: () =>
								Effect.suspend(() => {
									hostCalls.push("httpCall");
									return Effect.fail({ message: "unreachable" });
								}),
						}),
					),
				),
			),
		);
	}),
).pipe(Layer.provideMerge(BunServices.layer), Layer.provideMerge(BunCrypto.layerSecureRandom));

const declarationInput = (
	javascript: string,
	runtimeImports: ReadonlyArray<string> = [],
	subject: SandboxExecutionSubject = buildSubject,
): SandboxRunInput => {
	const executionId = testExecutionId("declaration");
	return {
		executionId,
		context: null,
		compiledFormat: 1,
		mode: "declaration",
		lane: "interactive",
		compiledCode: javascript,
		startedAt: "2026-01-01T00:00:00.000Z",
		principal: {
			subject,
			pluginRevision: null,
			contentHash: sha256Hex(javascript),
			scriptId: SandboxScriptId.make(executionId),
			metadata: { runtimeImports: [...runtimeImports] },
		},
	};
};

const paddedInput = (bytes: number) =>
	declarationInput(`export default { padding: "x".repeat(${bytes}) };\n`);

const fixtureRoot = Effect.gen(function* () {
	const path = yield* Path.Path;
	return path.resolve(import.meta.dir, "../../../../plugins/fixture");
});

const compileFixture = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const root = yield* fixtureRoot;
	const paths = [
		...new Bun.Glob(`{${PLUGIN_SOURCE_ROOTS.join(",")}}/**/*`).scanSync({
			cwd: root,
			onlyFiles: true,
		}),
	].filter((sourcePath) => pluginSourcePathIssue(sourcePath) === null);
	const tree = Object.fromEntries(
		yield* Effect.forEach(paths, (sourcePath) =>
			Effect.map(fs.readFile(path.join(root, sourcePath)), (bytes) => [sourcePath, bytes] as const),
		),
	);
	const messages = yield* compilePluginCatalogs(tree);
	const decoder = new TextDecoder();
	return yield* compilePluginPackage(
		Object.fromEntries(
			Object.entries(tree)
				.filter(([sourcePath]) => !sourcePath.startsWith("client/") && sourcePath.endsWith(".ts"))
				.map(([sourcePath, bytes]) => [sourcePath, decoder.decode(bytes)]),
		),
		messages.source,
	);
});

const authoredFragment = Effect.fnUntraced(function* (entry: string) {
	const path = yield* Path.Path;
	const root = yield* fixtureRoot;
	const module: unknown = yield* Effect.promise(() => import(path.join(root, entry)));
	assert(typeof module === "object" && module !== null && "default" in module);
	return declarationFragment(module.default);
});

layer(declarationLayer, { excludeTestServices: true })((test) => {
	test.effect(
		"declares the fixture's manifest and definitions as the authored modules do",
		() =>
			Effect.gen(function* () {
				const executor = yield* SandboxExecutor;
				const compiled = yield* compileFixture;
				const manifest = yield* executor.run(
					declarationInput(
						compiled.manifestModule.javascript,
						compiled.manifestModule.runtimeImports,
					),
				);
				expect(manifest.error).toBeNull();
				expect(manifest.value).toEqual(yield* authoredFragment("manifest/plugin.ts"));
				const entry = "backend/operations/greet.sandbox.ts";
				const greet = compiled.compiledScripts.find((script) => script.entry === entry);
				const script = compiled.scripts.find((candidate) => candidate.entry === entry);
				assert(greet !== undefined && script !== undefined);
				const operation = yield* executor.run(
					declarationInput(greet.javascript, script.runtimeImports),
				);
				expect(operation.error).toBeNull();
				expect(operation.value).toEqual(
					yield* authoredFragment("backend/operations/greet.sandbox.ts"),
				);
				expect(operation.value).toEqual<unknown>(
					objectContaining({
						slug: "greet",
						kind: "operation",
						public: objectContaining({ title: "Greet" }),
					}),
				);
			}),
		testTimeout,
	);

	test.effect(
		"binds no host API, so top-level host access fails or reaches no host function",
		() =>
			Effect.gen(function* () {
				const executor = yield* SandboxExecutor;
				const artifact = yield* executor.run(
					declarationInput(
						[
							'import { Effect } from "@ryot-io/plugin-kit/effect";',
							'import { readArtifact } from "@ryot-io/plugin-backend-sdk/filesystem";',
							"await Effect.runPromise(readArtifact);",
							"export default { metadata: {} };",
						].join("\n"),
						["@ryot-io/plugin-kit/effect", "@ryot-io/plugin-backend-sdk/filesystem"],
					),
				);
				expect(artifact.error).toEqual<unknown>(
					objectContaining({ message: stringContaining("Sandbox artifact grant is unavailable") }),
				);
				const fetched = yield* executor.run(
					declarationInput(
						'const response = await fetch("https://example.com/");\nexport default { body: await response.text() };\n',
						fullTierImports,
					),
				);
				expect(fetched.error).toBeNull();
				expect(fetched.value).toEqual({ kind: "manifest", manifest: { body: "" } });
				expect(hostCalls).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"fails ambient time and randomness at top level, however the module reaches them",
		() =>
			Effect.gen(function* () {
				const executor = yield* SandboxExecutor;
				const nondeterminism = "Declaration code cannot use ambient nondeterminism: ";
				const currentDate =
					"Declaration code cannot construct an ambient current date with new Date()";
				for (const [expression, message] of [
					["Date.now()", `${nondeterminism}Date.now`],
					["Math.random()", `${nondeterminism}Math.random`],
					["new Date()", currentDate],
					["new (Object.getPrototypeOf(Date.prototype).constructor)()", currentDate],
					["new Date.prototype.constructor()", currentDate],
					["new (new Date(0).constructor)()", currentDate],
					["Object.getPrototypeOf(Date.prototype).constructor.now()", `${nondeterminism}Date.now`],
					[
						'new Intl.DateTimeFormat("en-US").format()',
						`${nondeterminism}Intl.DateTimeFormat#format()`,
					],
					[
						'new Intl.DateTimeFormat("en-US").formatToParts()',
						`${nondeterminism}Intl.DateTimeFormat#formatToParts()`,
					],
				] as const) {
					const result = yield* executor.run(
						declarationInput(`export default { value: ${expression} };\n`),
					);
					expect(result.error).toEqual<unknown>(
						objectContaining({ message: stringContaining(message) }),
					);
				}
				const formatted = yield* executor.run(
					declarationInput(
						'const format = new Intl.DateTimeFormat("en-US", { timeZone: "UTC" });\nexport default { value: [format.format(0), format.formatToParts(0).length > 0, new Date(0).toISOString()] };\n',
					),
				);
				expect(formatted.error).toBeNull();
				expect(formatted.value).toEqual({
					kind: "manifest",
					manifest: { value: ["1/1/1970", true, "1970-01-01T00:00:00.000Z"] },
				});
			}),
		testTimeout,
	);

	test.effect(
		"fails a default export that is not JSON",
		() =>
			Effect.gen(function* () {
				const result = yield* (yield* SandboxExecutor).run(
					declarationInput("export default { metadata: { at: new Map() } };\n"),
				);
				expect(result.error).toEqual<unknown>(
					objectContaining({
						message: stringContaining("The default export.metadata.at is not JSON"),
					}),
				);
			}),
		testTimeout,
	);

	test.effect(
		"bounds the result by the declaration limit rather than the definition limit",
		() =>
			Effect.gen(function* () {
				const executor = yield* SandboxExecutor;
				const fits = yield* executor.run(
					paddedInput(SANDBOX_LIMITS.execution.resultBytes + MiB / 2),
				);
				expect(fits.error).toBeNull();
				const oversized = yield* executor.run(
					paddedInput(SANDBOX_LIMITS.execution.declarationResultBytes),
				);
				expect(oversized.error).toEqual<unknown>(
					objectContaining({
						message: stringContaining(
							`Sandbox declaration result exceeds ${SANDBOX_LIMITS.execution.declarationResultBytes} UTF-8 bytes`,
						),
					}),
				);
			}),
		testTimeout,
	);

	test.effect(
		"runs declarations only for plugin builds and plugin builds only as declarations",
		() =>
			Effect.gen(function* () {
				const executor = yield* SandboxExecutor;
				const javascript = "export default {};\n";
				const { mode: _mode, ...definition } = declarationInput(javascript);
				for (const input of [
					declarationInput(javascript, [], makeUserSubject(owner)),
					definition,
				]) {
					expect(yield* Effect.flip(executor.run(input))).toEqual(
						new SandboxRunError({
							kind: "invalid-input",
							message: "Sandbox declarations run only for a plugin build",
						}),
					);
				}
			}),
		testTimeout,
	);
});
