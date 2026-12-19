import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { makeClientCompilerSupervisor } from "./supervisor";
import { CLIENT_COMPILER_WARM_UP_INPUT } from "./warm-up";

const workerPath = Bun.fileURLToPath(new URL("./worker.ts", import.meta.url));

const kernel = (source: string) => ({
	...CLIENT_COMPILER_WARM_UP_INPUT,
	files: { "client/index.tsx": new TextEncoder().encode(source) },
});

layer(BunServices.layer, { excludeTestServices: true })((test) => {
	test.effect(
		"compiles kernel modules and reports author type errors from one warm worker",
		() =>
			Effect.gen(function* () {
				const compiler = yield* makeClientCompilerSupervisor({ workerPath });
				const valid = kernel(
					'export default function Page() { return <p className="bg-accent">Page</p>; }',
				);

				const artifact = yield* compiler.compileKernel(valid);
				const names = artifact.files.map(({ name }) => name);
				expect(names).toContain("module.js");
				expect(names).toContain("module.css");
				const failure = yield* compiler
					.compileKernel(
						kernel("const count: number = 'one';\nexport default function Page() { return null; }"),
					)
					.pipe(Effect.flip);
				expect(failure).toMatchObject({
					_tag: "PluginClientCompilerFailure",
					diagnostics: [objectContaining({ line: 1, code: "TS2322", file: "client/index.tsx" })],
				});
				expect((yield* compiler.compileKernel(valid)).hash).toBe(artifact.hash);
			}).pipe(Effect.scoped),
		testTimeout,
	);

	test.effect(
		"verifies the compiler's SDK and dependency types",
		() =>
			Effect.gen(function* () {
				const compiler = yield* makeClientCompilerSupervisor({
					workerPath,
					verifyEnvironment: true,
				});

				const artifact = yield* compiler.compileKernel(CLIENT_COMPILER_WARM_UP_INPUT);
				expect(artifact.files.map(({ name }) => name)).toContain("module.js");
			}).pipe(Effect.scoped),
		testTimeout,
	);
});
