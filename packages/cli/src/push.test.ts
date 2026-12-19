import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import { type PluginArchive, readPluginArchive } from "@ryot-io/plugin-archive";
import { startFakeHttpServerScoped } from "@ryot-io/testing/fake-http-server";
import { anyOf } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, FileSystem, Path, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const apiKey = "push-api-key";
const uploadToken = "push-upload-token";
const uploadPath = "/api/uploads/intents/push-intent";
const pushed = {
	status: "active",
	id: "installation-id",
	pluginId: "plugin-id",
	contentHash: "content-hash",
};
const buildDiagnostic = {
	line: 3,
	column: 5,
	code: "TS2304",
	phase: "compile",
	severity: "error",
	file: "backend/main.sandbox.ts",
	message: "Cannot find name 'missing'.",
};

const createPlugin = Effect.fn("createPlugin")(function* (options: {
	readonly installed: boolean;
}) {
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	const plugin = path.join(yield* fs.makeTempDirectoryScoped({ prefix: "ryot-push-" }), "plugin");
	yield* fs.copy(
		yield* path.fromFileUrl(new URL("../tests/fixtures/build-plugin/", import.meta.url)),
		plugin,
	);
	if (options.installed) {
		yield* fs.makeDirectory(path.join(plugin, "node_modules"));
		yield* fs.symlink(
			yield* path.fromFileUrl(new URL("../node_modules/@ryot-io", import.meta.url)),
			path.join(plugin, "node_modules", "@ryot-io"),
		);
	}
	return plugin;
});

/** A server that accepts one upload and answers the push with `push`. */
const startServer = (push: () => Response) =>
	Effect.gen(function* () {
		const archives: PluginArchive[] = [];
		const server = yield* startFakeHttpServerScoped((url, request) => {
			if (url.pathname === "/api/uploads/intents") {
				return Response.json({
					method: "PUT",
					intentId: "push-intent",
					expiresAt: "2099-01-01T00:00:00.000Z",
					headers: { "content-type": "application/zip" },
					uploadUrl: `${uploadPath.slice("/api/".length)}?ticket=ticket`,
				});
			}
			if (url.pathname === uploadPath) {
				return Effect.map(
					Effect.flatMap(
						Effect.promise(() => request.clone().bytes()),
						(bytes) => readPluginArchive(bytes, WORKSPACE_VERSION),
					),
					(archive) => {
						archives.push(archive);
						return Response.json({ token: uploadToken, expiresAt: "2099-01-01T00:00:00.000Z" });
					},
				).pipe(Effect.orDie);
			}
			return push();
		});
		return { ...server, archives };
	});

const collect = <E>(stream: Stream.Stream<Uint8Array, E>) =>
	stream.pipe(
		Stream.decodeText({ encoding: "utf-8" }),
		Stream.runFold(
			() => "",
			(output, chunk) => output + chunk,
		),
	);

const inheritedEnv = () =>
	Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("RYOT_")));

const push = Effect.fn("push")(function* (
	cwd: string,
	args: ReadonlyArray<string>,
	env: Readonly<Record<string, string>>,
) {
	const path = yield* Path.Path;
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
	const entry = yield* path.fromFileUrl(new URL("./index.ts", import.meta.url));
	const child = yield* spawner.spawn(
		ChildProcess.make(process.execPath, [entry, "plugin", "push", ...args], {
			cwd,
			stderr: "pipe",
			stdout: "pipe",
			env: { ...inheritedEnv(), ...env },
		}),
	);
	const [exitCode, stderr, stdout] = yield* Effect.all(
		[child.exitCode, collect(child.stderr), collect(child.stdout)],
		{ concurrency: "unbounded" },
	);
	return { exitCode, output: stdout + stderr };
});

it.layer(BunServices.layer)("ryot plugin push", (test) => {
	test.effect(
		"uploads the source archive with the API key and pushes it to --server",
		() =>
			Effect.gen(function* () {
				const plugin = yield* createPlugin({ installed: false });
				const server = yield* startServer(() => Response.json(pushed));
				const result = yield* push(plugin, ["--server", server.url], { RYOT_API_KEY: apiKey });
				expect(result.exitCode, result.output).toBe<unknown>(0);
				expect(result.output).toContain("Pushed plugin plugin-id at revision content-hash\n");
				expect(
					server.requests.map(({ path, body, headers }) => ({
						path,
						body,
						apiKey: headers["x-api-key"],
					})),
				).toEqual([
					{
						apiKey,
						path: "/api/uploads/intents",
						body: {
							kind: "temporary",
							size: anyOf(Number),
							fileName: "plugin.zip",
							contentType: "application/zip",
						},
					},
					{ body: null, path: uploadPath, apiKey: undefined },
					{ apiKey, body: { uploadToken }, path: "/api/plugins/push" },
				]);
				const [archive] = server.archives;
				expect(archive?.cache).toBeUndefined();
				expect(Object.keys(archive?.source ?? {})).toContain("manifest/plugin.ts");
				expect(Object.keys(archive?.source ?? {})).not.toContain("backend/ignored.test.ts");
			}),
		testTimeout,
	);

	test.effect(
		"says a push that needs approval waits for it in Ryot",
		() =>
			Effect.gen(function* () {
				const plugin = yield* createPlugin({ installed: false });
				const server = yield* startServer(() =>
					Response.json({ status: "pending", pluginId: "plugin-id", contentHash: "content-hash" }),
				);
				const result = yield* push(plugin, ["--server", server.url], { RYOT_API_KEY: apiKey });
				expect(result.exitCode, result.output).toBe<unknown>(0);
				expect(result.output).toContain(
					"Pushed plugin plugin-id at revision content-hash, waiting for approval in Ryot",
				);
			}),
		testTimeout,
	);

	test.effect(
		"reads the server from RYOT_SERVER_URL without --server",
		() =>
			Effect.gen(function* () {
				const plugin = yield* createPlugin({ installed: false });
				const server = yield* startServer(() => Response.json(pushed));
				const result = yield* push(plugin, [], {
					RYOT_API_KEY: apiKey,
					RYOT_SERVER_URL: `${server.url}/`,
				});
				expect(result.exitCode, result.output).toBe<unknown>(0);
				expect(server.requests.map(({ path }) => path)).toEqual([
					"/api/uploads/intents",
					uploadPath,
					"/api/plugins/push",
				]);
			}),
		testTimeout,
	);

	test.effect(
		"fails before contacting the server without an API key",
		() =>
			Effect.gen(function* () {
				const plugin = yield* createPlugin({ installed: false });
				const server = yield* startServer(() => Response.json(pushed));
				const result = yield* push(plugin, ["--server", server.url], {});
				expect(result.exitCode).not.toBe(0);
				expect(result.output).toContain("RYOT_API_KEY");
				expect(server.requests).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"prints the diagnostics of a push the server fails to build",
		() =>
			Effect.gen(function* () {
				const plugin = yield* createPlugin({ installed: false });
				const server = yield* startServer(() =>
					Response.json(
						{
							_tag: "PluginRequestError",
							reason: { code: "build-failed", diagnostics: [buildDiagnostic] },
						},
						{ status: 400 },
					),
				);
				const result = yield* push(plugin, ["--server", server.url], { RYOT_API_KEY: apiKey });
				expect(result.exitCode).not.toBe(0);
				expect(result.output).toContain(
					"backend/main.sandbox.ts:3:5 error TS2304: Cannot find name 'missing'.",
				);
			}),
		testTimeout,
	);

	test.effect(
		"warns about files the source policy leaves out of the pushed archive",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const path = yield* Path.Path;
				const plugin = yield* createPlugin({ installed: false });
				yield* fs.writeFileString(path.join(plugin, "backend", "query.graphql"), "{ id }\n");
				const server = yield* startServer(() => Response.json(pushed));
				const result = yield* push(plugin, ["--server", server.url], { RYOT_API_KEY: apiKey });
				expect(result.exitCode, result.output).toBe<unknown>(0);
				expect(result.output).toContain("Warning: backend/query.graphql");
				expect(result.output).not.toContain("backend/ignored.test.ts");
				expect(Object.keys(server.archives[0]?.source ?? {})).not.toContain(
					"backend/query.graphql",
				);
			}),
		testTimeout,
	);

	test.effect(
		"fails before contacting the server without manifest/plugin.ts",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const path = yield* Path.Path;
				const plugin = yield* createPlugin({ installed: false });
				yield* fs.remove(path.join(plugin, "manifest", "plugin.ts"));
				const server = yield* startServer(() => Response.json(pushed));
				const result = yield* push(plugin, ["--server", server.url], { RYOT_API_KEY: apiKey });
				expect(result.exitCode).not.toBe(0);
				expect(result.output).toContain("No manifest/plugin.ts in");
				expect(server.requests).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"fails before contacting the server with an invalid --server URL",
		() =>
			Effect.gen(function* () {
				const plugin = yield* createPlugin({ installed: false });
				const result = yield* push(plugin, ["--server", "not a url"], { RYOT_API_KEY: apiKey });
				expect(result.exitCode).not.toBe(0);
				expect(result.output).toContain("Invalid server URL: not a url");
			}),
		testTimeout,
	);

	test.effect(
		"prints the reason of a push the server refuses without diagnostics",
		() =>
			Effect.gen(function* () {
				const plugin = yield* createPlugin({ installed: false });
				const server = yield* startServer(() =>
					Response.json(
						{ _tag: "PluginRequestError", reason: { code: "build-unavailable" } },
						{ status: 400 },
					),
				);
				const result = yield* push(plugin, ["--server", server.url], { RYOT_API_KEY: apiKey });
				expect(result.exitCode).not.toBe(0);
				expect(result.output).toContain("Push failed with build-unavailable");
			}),
		testTimeout,
	);

	test.effect(
		"builds locally with --check and pushes the checked source",
		() =>
			Effect.gen(function* () {
				const plugin = yield* createPlugin({ installed: true });
				const server = yield* startServer(() => Response.json(pushed));
				const result = yield* push(plugin, ["--check", "--server", server.url], {
					RYOT_API_KEY: apiKey,
				});
				expect(result.exitCode, result.output).toBe<unknown>(0);
				expect(server.requests.map(({ path }) => path)).toEqual([
					"/api/uploads/intents",
					uploadPath,
					"/api/plugins/push",
				]);
				const [archive] = server.archives;
				expect(archive?.cache).toBeUndefined();
				expect(Object.keys(archive?.source ?? {})).toContain("manifest/plugin.ts");
			}),
		testTimeout,
	);

	test.effect(
		"stops on local build diagnostics with --check before contacting the server",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const path = yield* Path.Path;
				const plugin = yield* createPlugin({ installed: true });
				yield* fs.writeFileString(
					path.join(plugin, "backend", "main.sandbox.ts"),
					"export default missingDefinition;\n",
				);
				const server = yield* startServer(() => Response.json(pushed));
				const result = yield* push(plugin, ["--check", "--server", server.url], {
					RYOT_API_KEY: apiKey,
				});
				expect(result.exitCode).not.toBe(0);
				expect(result.output).toContain("backend/main.sandbox.ts");
				expect(server.requests).toEqual([]);
			}),
		testTimeout,
	);
});
