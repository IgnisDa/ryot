import type { PluginSourceTree } from "@ryot-io/plugin-archive/source";
import { pluginPendingActivationsRecipe } from "@ryot-io/ryotql-recipes/plugin-pending-activations";
import { assert } from "@ryot-io/testing/assert";
import { stableStringify } from "@ryot-io/ts-utils/json";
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
import { callMcpTool, connectMcp, mcpToolValue } from "~/fixtures/kernel/mcp";
import { privatePluginPackage, pushedPluginPackageId } from "~/fixtures/kernel/private-plugin";
import { executeRyotQLRecipe } from "~/fixtures/kernel/ryotql";
import { operationSandboxSource } from "~/fixtures/kernel/sandbox-source";
import { describe, expect, it } from "~/support/effect-test";

const entry = "backend/scripts/operation.sandbox.ts";
const screen = "client/entries/screen.tsx";
const encoder = new TextEncoder();

const echoManifest = () =>
	testPluginManifest({
		packageId: pushedPluginPackageId(),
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
			...(manifest.client
				? { [screen]: encoder.encode("export default function Screen() { return null; }") }
				: {}),
			[entry]: encoder.encode(
				operationSandboxSource({
					slug: "echo",
					name: "E2E Push Operation",
					packageId: manifest.metadata.packageId,
					public: {
						description,
						auth: "user",
						demoAccess: "allowed",
						title: "Fixture operation",
						hints: { idempotent: true, destructive: false },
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

const pushApproved = Effect.fn("pushApproved")(function* (
	client: Client,
	apiKey: string,
	directory: string,
) {
	const pushed = yield* push(client, apiKey, directory);
	expect(pushed.exitCode, pushed.output).toBe<unknown>(0);
	expect(pushed.output).toContain("waiting for approval in Ryot");
	const [pending] = (yield* executeRyotQLRecipe(client, pluginPendingActivationsRecipe, {})).items;
	assert(pending);
	expect(pending.review.changes).toEqual([
		{ auth: "user", reason: "added", kind: "operation", title: "Fixture operation" },
	]);
	return yield* client.call((c) =>
		c.plugins.approveActivation({
			params: { pendingActivationId: pending.id },
			payload: { reviewRevision: pending.reviewRevision },
		}),
	);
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
				const manifest = {
					...echoManifest(),
					userSettingsSchema: {
						fields: {
							theme: {
								type: "enum",
								description: "Theme",
								label: { key: "test.theme" },
								choices: { kind: "static", values: [{ value: "light" }, { value: "dark" }] },
							},
						},
					},
				} satisfies ReturnType<typeof echoManifest>;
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
				const installed = yield* pushApproved(client, key, directory);
				const ready = yield* settledPrivateInstallation(client, installed.id);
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

				const { userSettingsSchema: _settings, ...withoutSettings } = manifest;
				yield* writeSource(
					directory,
					echoSource(withoutSettings, "Uppercases every title it receives"),
				);
				const incompatible = yield* push(client, key, directory);
				expect(incompatible.exitCode).not.toBe(0);
				expect(incompatible.output).toContain("schema-evolution-failed");
				expect((yield* userInstallation(client, packageId))?.contentHash).toBe(next?.contentHash);
				expect(
					(yield* executeRyotQLRecipe(client, pluginPendingActivationsRecipe, {})).items,
				).toEqual([]);

				yield* fs.writeFileString(`${directory}/${entry}`, "export default missingDefinition;\n");
				const failed = yield* push(client, key, directory);
				expect(failed.exitCode).not.toBe(0);
				expect(failed.output).toContain("build-failed");
				expect(failed.output).toContain(entry);
				expect((yield* userInstallation(client, packageId))?.contentHash).toBe(next?.contentHash);
			}),
	);

	it.live("waits for approval when a push adds a site and device access", () =>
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
						installation ? releasePrivatePlugin(client, installation.installationId) : Effect.void,
					),
					Effect.ignore,
				),
			);
			yield* writeSource(directory, echoSource(manifest, "Uppercases every requested title"));
			const installed = yield* pushApproved(client, key, directory);
			const ready = yield* settledPrivateInstallation(client, installed.id);

			yield* writeSource(
				directory,
				echoSource(
					{
						...manifest,
						httpOrigins: ["https://api.example.com"],
						client: {
							homeView: null,
							capabilities: ["file-sharing"],
							exports: {
								screen: { entry: screen, kind: "component", automaticEntityPresentations: false },
							},
						},
					},
					"Uppercases every requested title",
				),
			);
			const pushed = yield* push(client, key, directory);
			expect(pushed.exitCode, pushed.output).toBe<unknown>(0);
			expect(pushed.output).toContain("waiting for approval in Ryot");
			expect((yield* userInstallation(client, packageId))?.contentHash).toBe(ready.contentHash);
			const [pending] = (yield* executeRyotQLRecipe(client, pluginPendingActivationsRecipe, {}))
				.items;
			assert(pending);
			expect(pending.pluginId).toBe(ready.pluginId);
			expect(pending.source).toBe("push");
			expect(pending.review.changes).toEqual([
				{ kind: "site", origin: "https://api.example.com" },
				{ kind: "client-capability", capability: "file-sharing" },
			]);

			const approved = yield* client.call((c) =>
				c.plugins.approveActivation({
					params: { pendingActivationId: pending.id },
					payload: { reviewRevision: pending.reviewRevision },
				}),
			);
			expect(approved).toEqual({ id: ready.installationId, pluginId: ready.pluginId });
			const active = yield* userInstallation(client, packageId);
			expect(active?.installationId).toBe(ready.installationId);
			expect(active?.contentHash).not.toBe(ready.contentHash);
			expect(
				(yield* executeRyotQLRecipe(client, pluginPendingActivationsRecipe, {})).items,
			).toEqual([]);
		}),
	);

	it.live("edits the pushed source with plugin_edit", () =>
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
						installation ? releasePrivatePlugin(client, installation.installationId) : Effect.void,
					),
					Effect.ignore,
				),
			);
			yield* writeSource(directory, echoSource(manifest, "Uppercases every requested title"));
			const installed = yield* pushApproved(client, key, directory);

			const headers = { "x-api-key": key };
			const session = yield* connectMcp(headers);
			const tool = (name: string, args: unknown) =>
				callMcpTool(headers, session, name, args).pipe(
					Effect.tap(({ text, isError }) => Effect.sync(() => expect(isError, text).toBe(false))),
					Effect.flatMap(({ text }) => mcpToolValue(text)),
				);
			const draft = yield* tool("plugin_read", { pluginId: installed.pluginId });
			expect(draft).toMatchObject({ packageId, draftRevision: 1 });
			const edited = yield* tool("plugin_edit", {
				expectedDraftRevision: 1,
				pluginId: installed.pluginId,
				edits: [
					{
						path: entry,
						oldText: "Uppercases every requested title",
						newText: "Uppercases every title an agent edited",
					},
				],
			});
			expect(edited).toMatchObject({ draftRevision: 2, build: { status: "built" } });
			const file = yield* tool("plugin_read", { path: entry, pluginId: installed.pluginId });
			expect(stableStringify(file)).toContain("Uppercases every title an agent edited");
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
			const configured = privatePluginPackage({ packageId: pushedPluginPackageId() });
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
