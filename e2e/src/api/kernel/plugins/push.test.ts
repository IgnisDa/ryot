import type { PluginSourceTree } from "@ryot-io/plugin-archive/source";
import { Effect, FileSystem, Path, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
	type Client,
	createAuthenticatedClient,
	listInstalledPlugins,
	releasePrivatePlugin,
	settledPrivateInstallation,
	testPluginManifest,
} from "~/fixtures/kernel";
import { pluginSourceTree } from "~/fixtures/kernel/compiled-package";
import { privatePluginPackage } from "~/fixtures/kernel/private-plugin";
import { operationSandboxSource } from "~/fixtures/kernel/sandbox-source";
import { describe, expect, it } from "~/support/effect-test";

const entry = "backend/scripts/operation.sandbox.ts";
const encoder = new TextEncoder();

const echoManifest = () =>
	testPluginManifest({
		pluginSlug: `e2e-push-${crypto.randomUUID()}`,
		scripts: [
			{
				entry,
				slug: "echo",
				capabilities: [],
				kind: "operation",
				name: "E2E Push Operation",
				requiredPluginConfigKeys: [],
			},
		],
	});

const echoSource = (
	manifest: ReturnType<typeof echoManifest>,
	description: string,
): PluginSourceTree =>
	pluginSourceTree({
		manifest,
		files: {
			[entry]: encoder.encode(
				operationSandboxSource({
					slug: "echo",
					name: "E2E Push Operation",
					public: {
						description,
						auth: "user",
						demoAccess: "allowed",
						title: "Fixture operation",
						hints: { readOnly: true, idempotent: true, destructive: false },
					},
				}),
			),
		},
	});

const writeSource = Effect.fn("writeSource")(function* (directory: string, tree: PluginSourceTree) {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	for (const root of ["manifest", "backend", "shared", "client"]) {
		yield* fs.remove(path.join(directory, root), { force: true, recursive: true });
	}
	for (const [file, contents] of Object.entries(tree)) {
		yield* fs.makeDirectory(path.dirname(path.join(directory, file)), { recursive: true });
		yield* fs.writeFile(path.join(directory, file), contents);
	}
});

const collect = <E>(stream: Stream.Stream<Uint8Array, E>) =>
	stream.pipe(
		Stream.decodeText({ encoding: "utf-8" }),
		Stream.runFold(
			() => "",
			(output, chunk) => output + chunk,
		),
	);

/** Runs `ryot plugin push` from `directory` against the caller's server with an API key. */
const push = Effect.fn("push")(function* (client: Client, apiKey: string, directory: string) {
	const path = yield* Path.Path;
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
	const cli = yield* path.fromFileUrl(
		new URL("../../../../../packages/cli/src/index.ts", import.meta.url),
	);
	const child = yield* spawner.spawn(
		ChildProcess.make(
			process.execPath,
			[cli, "plugin", "push", "--server", new URL(client.target.apiUrl).origin],
			{
				cwd: directory,
				stderr: "pipe",
				stdout: "pipe",
				extendEnv: true,
				env: { RYOT_API_KEY: apiKey },
			},
		),
	);
	const [exitCode, stderr, stdout] = yield* Effect.all(
		[child.exitCode, collect(child.stderr), collect(child.stdout)],
		{ concurrency: "unbounded" },
	);
	return { exitCode, output: stdout + stderr };
});

const userInstallation = (client: Client, packageId: string) =>
	listInstalledPlugins(client, { includeHidden: true }).pipe(
		Effect.map((installations) =>
			installations.find(
				(installation) => installation.packageId === packageId && installation.scope === "user",
			),
		),
	);

describe("ryot plugin push", () => {
	it.live(
		"installs, updates and keeps a pushed source, and prints a failed build's diagnostics",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const { client } = yield* createAuthenticatedClient();
				const { key } = yield* client.call((c) =>
					c.account.createApiKey({
						payload: { name: "Push", expiresInDays: null, writeAccess: "unattended" },
					}),
				);
				const directory = yield* fs.makeTempDirectoryScoped({ prefix: "ryot-e2e-push-" });
				const manifest = echoManifest();
				const packageId = manifest.metadata.packageId;
				yield* Effect.addFinalizer(() =>
					userInstallation(client, packageId).pipe(
						Effect.flatMap((installation) =>
							installation
								? releasePrivatePlugin(client, installation.installationId)
								: Effect.void,
						),
						Effect.ignore,
					),
				);

				yield* writeSource(directory, echoSource(manifest, "Uppercases every requested title"));
				const installed = yield* push(client, key, directory);
				expect(installed.exitCode, installed.output).toBe<unknown>(0);
				const first = yield* userInstallation(client, packageId);
				expect(first).toBeDefined();
				const ready = yield* settledPrivateInstallation(client, first?.installationId ?? "");
				expect(ready.health).toBe("ready");

				const repeated = yield* push(client, key, directory);
				expect(repeated.exitCode, repeated.output).toBe<unknown>(0);
				const unchanged = yield* userInstallation(client, packageId);
				expect(unchanged?.installationId).toBe(ready.installationId);
				expect(unchanged?.contentHash).toBe(ready.contentHash);

				yield* writeSource(directory, echoSource(manifest, "Uppercases every title it receives"));
				const updated = yield* push(client, key, directory);
				expect(updated.exitCode, updated.output).toBe<unknown>(0);
				const next = yield* userInstallation(client, packageId);
				expect(next?.pluginId).toBe(ready.pluginId);
				expect(next?.installationId).toBe(ready.installationId);
				expect(next?.contentHash).not.toBe(ready.contentHash);

				yield* fs.writeFileString(`${directory}/${entry}`, "export default missingDefinition;\n");
				const failed = yield* push(client, key, directory);
				expect(failed.exitCode).not.toBe(0);
				expect(failed.output).toContain("build-failed");
				expect(failed.output).toContain(entry);
				expect((yield* userInstallation(client, packageId))?.contentHash).toBe(next?.contentHash);
			}),
	);

	it.live("refuses a new pushed plugin whose configuration requires values", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const { client } = yield* createAuthenticatedClient();
			const { key } = yield* client.call((c) =>
				c.account.createApiKey({
					payload: { name: "Push", expiresInDays: null, writeAccess: "unattended" },
				}),
			);
			const directory = yield* fs.makeTempDirectoryScoped({ prefix: "ryot-e2e-push-" });
			const configured = privatePluginPackage();
			const tree = pluginSourceTree(configured);
			yield* writeSource(directory, tree);
			const result = yield* push(client, key, directory);
			expect(result.exitCode).not.toBe(0);
			expect(result.output).toContain("validation-failed");
			expect(
				yield* userInstallation(client, configured.manifest.metadata.packageId),
			).toBeUndefined();
		}),
	);
});
