#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { SANDBOX_RUNTIME_REGISTRY } from "@ryot-io/plugin-backend-sdk/runtime-registry";
import { sandboxRuntimeInputs } from "@ryot-io/plugin-build/backend/runtime-build/inputs";
import { buildSandboxRuntimePayload } from "@ryot-io/plugin-build/backend/runtime-build/payload";
import { walkSourceFiles } from "@ryot-io/plugin-build/backend/runtime-build/source-tree";
import { buildSandboxEsm } from "@ryot-io/plugin-build/vite/sandbox";
import { ViteBuildService } from "@ryot-io/plugin-build/vite/vite";
import { canonicalFileRecordHash } from "@ryot-io/ts-utils/crypto";
import { encodeJsonOrDie } from "@ryot-io/ts-utils/json";
import { Effect, FileSystem, Layer, Path, Ref, Schema } from "effect";

import { snapshotTierAdditions } from "../src/host/snapshot-tier";

class RunnerGenerationError extends Schema.TaggedError<
	RunnerGenerationError,
	{ readonly brand: unique symbol }
>()("RunnerGenerationError", { message: Schema.String }) {}

const GUEST_SOURCE_FILES = [
	"guest/invocation.ts",
	"guest/bootstrap.ts",
	"guest/primordials.ts",
	"guest/utilities.ts",
	"protocol/limits.ts",
	"protocol/messages.ts",
];
const RUNTIME_SOURCE_FILES = [...GUEST_SOURCE_FILES, "host/snapshot-tier.ts"];

const compileTrustedRunner = (sandboxDirectory: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const sourceDirectory = path.join(sandboxDirectory, "src");
		const sources = yield* walkSourceFiles(sourceDirectory, sourceDirectory, (file) =>
			GUEST_SOURCE_FILES.some((name) => file.endsWith(`/src/${name}`)),
		);
		const externalSpecifiers = new Set(
			SANDBOX_RUNTIME_REGISTRY.filter(({ runner }) => runner).flatMap(({ aliases, sdkImport }) =>
				Array.of<string>(sdkImport).concat(aliases),
			),
		);
		const { javascript } = yield* buildSandboxEsm({
			outputFile: "runner.mjs",
			entry: "guest/invocation.ts",
			approvedExternalSpecifiers: externalSpecifiers,
			approvedDynamicImportExpressions: new Set(["specifier"]),
			sources: Object.entries(sources).map(([sourcePath, contents]) => ({
				contents,
				path: sourcePath,
			})),
			aliases: [
				{
					find: "@ryot-io/plugin-backend-sdk/core",
					replacement: Bun.resolveSync("@ryot-io/plugin-backend-sdk/core", import.meta.dir),
				},
				{
					find: "@ryot-io/plugin-backend-sdk/declaration",
					replacement: Bun.resolveSync("@ryot-io/plugin-backend-sdk/declaration", import.meta.dir),
				},
				{
					find: "@ryot-io/plugin-kit/operations",
					replacement: Bun.resolveSync("@ryot-io/plugin-kit/operations", import.meta.dir),
				},
				{
					find: "@ryot-io/plugin-backend-sdk/provider",
					replacement: Bun.resolveSync("@ryot-io/plugin-backend-sdk/provider", import.meta.dir),
				},
				{
					find: "@ryot-io/plugin-backend-sdk/workflow/protocol",
					replacement: Bun.resolveSync(
						"@ryot-io/plugin-backend-sdk/workflow/protocol",
						import.meta.dir,
					),
				},
				{
					find: "@ryot-io/plugin-build/backend/limits",
					replacement: Bun.resolveSync("@ryot-io/plugin-build/backend/limits", import.meta.dir),
				},
				{
					find: "@ryot-io/ts-utils/bytes",
					replacement: Bun.resolveSync("@ryot-io/ts-utils/bytes", import.meta.dir),
				},
				{
					find: "@ryot-io/ts-utils/json",
					replacement: Bun.resolveSync("@ryot-io/ts-utils/json", import.meta.dir),
				},
				{
					find: /^@ryot-io\/contract\/(.+)$/,
					replacement: `${path.resolve(sandboxDirectory, "../..", "packages/contract/src")}/$1`,
				},
			],
		}).pipe(
			Effect.mapError(
				(error) =>
					new RunnerGenerationError({
						message: `Trusted sandbox runner build failed: ${error.message}`,
					}),
			),
		);
		yield* fs.writeFileString(path.join(sandboxDirectory, "native/payload/runner.mjs"), javascript);
		yield* Effect.logInfo("Compiled trusted native sandbox runner");
	});

const compileRuntimePayload = (sandboxDirectory: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const payload = yield* buildSandboxRuntimePayload(sandboxDirectory).pipe(
			Effect.mapError(
				(error) =>
					new RunnerGenerationError({
						message: `Trusted sandbox runtime build failed: ${error.message}`,
					}),
			),
		);
		const payloadDirectory = path.join(sandboxDirectory, "native/payload");
		yield* fs.remove(payloadDirectory, { force: true, recursive: true });
		yield* fs.makeDirectory(payloadDirectory, { recursive: true });
		yield* Effect.forEach(
			payload.files,
			(file) => fs.writeFileString(path.join(payloadDirectory, file.path), file.contents),
			{ discard: true },
		);
		yield* fs.writeFileString(
			path.join(payloadDirectory, "snapshot-tiers.json"),
			`${yield* encodeJsonOrDie(snapshotTierAdditions)}\n`,
		);
		yield* Effect.logInfo("Compiled trusted sandbox runtime payload");
	});

const generateRuntime = (sandboxDirectory: string) =>
	compileRuntimePayload(sandboxDirectory).pipe(
		Effect.andThen(compileTrustedRunner(sandboxDirectory)),
	);

const program = Effect.gen(function* () {
	const path = yield* Path.Path;
	const scriptPath = yield* path.fromFileUrl(new URL(import.meta.url));
	const sandboxDirectory = path.resolve(path.dirname(scriptPath), "..");
	if (!process.argv.includes("--skip-initial")) {
		yield* generateRuntime(sandboxDirectory);
	}
	if (!process.argv.includes("--watch")) {
		return yield* Effect.void;
	}

	const sources = yield* sandboxRuntimeInputs(sandboxDirectory, RUNTIME_SOURCE_FILES);
	const currentFingerprint = yield* Ref.make(canonicalFileRecordHash(sources));
	return yield* Effect.gen(function* () {
		yield* Effect.sleep("250 millis");
		const nextSources = yield* sandboxRuntimeInputs(sandboxDirectory, RUNTIME_SOURCE_FILES);
		const nextFingerprint = canonicalFileRecordHash(nextSources);
		if (nextFingerprint !== (yield* Ref.get(currentFingerprint))) {
			const compiled = yield* Effect.result(generateRuntime(sandboxDirectory));
			if (compiled._tag === "Success") {
				yield* Ref.set(currentFingerprint, nextFingerprint);
			} else {
				yield* Effect.sleep("2 seconds");
			}
		}
	}).pipe(Effect.forever);
}).pipe(Effect.tapError((error) => Effect.logError(JSON.stringify(error, null, 2))));

BunRuntime.runMain(
	program.pipe(Effect.provide(Layer.mergeAll(BunServices.layer, ViteBuildService.layer))),
);
