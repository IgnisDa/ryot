import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import { PLUGIN_ARCHIVE_LIMITS, readPluginArchive } from "@ryot-io/plugin-archive";
import { clientDeclarationHash } from "@ryot-io/plugin-client-contract";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it, layer } from "@voila.dev/effect-bun-test";
import { Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const decoder = new TextDecoder();
const packageId = "test/cli";
const archiveName = `${packageId}.zip`;

const createPlugin = Effect.fn("createPlugin")(function* () {
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	const root = yield* fs.makeTempDirectoryScoped({ prefix: "ryot-cli-" });
	const plugin = path.join(root, "plugin");
	const fixture = yield* path.fromFileUrl(
		new URL("../tests/fixtures/build-plugin/", import.meta.url),
	);
	yield* fs.copy(fixture, plugin);
	yield* fs.makeDirectory(path.join(plugin, "node_modules"));
	yield* fs.symlink(
		yield* path.fromFileUrl(new URL("../node_modules/@ryot-io", import.meta.url)),
		path.join(plugin, "node_modules", "@ryot-io"),
	);
	return plugin;
});

const dependencyName = "@test/dependency-plugin";

const dependencyManifest = (dependencyPackageId: string, entitySchemas: string) => `export default {
	crons: [],
	savedViews: [],
	entitySchemas: ${entitySchemas},
	signalSchemas: [],
	userBootstrap: [],
	httpRateLimits: [],
	relationshipSchemas: [],
	configSchema: { fields: {}, unknownKeys: "strict" },
	metadata: {
		icon: "test",
		version: "1.0.0",
		name: { key: "plugin.name" },
		description: { key: "plugin.description" },
		packageId: "${dependencyPackageId}",
	},
};
`;

const declareDependency = Effect.fn("declareDependency")(function* (
	plugin: string,
	dependencyPackageId: string,
	options: { readonly installed: boolean; readonly entitySchemas?: string },
) {
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	const manifestEntry = '{ ".": { "types": "./manifest.ts", "default": "./manifest.ts" } }';
	yield* fs.writeFileString(
		path.join(plugin, "package.json"),
		`{ "name": "@ryot-io/cli-test-plugin", "type": "module", "exports": ${manifestEntry}, "dependencies": { "${dependencyName}": "*" } }`,
	);
	const manifestPath = path.join(plugin, "manifest.ts");
	yield* fs.writeFileString(
		manifestPath,
		(yield* fs.readFileString(manifestPath)).replace(
			"export default {",
			`export default {\n\tdependencies: { sample: { packageId: "${dependencyPackageId}", scope: "system" } },`,
		),
	);
	if (!options.installed) {
		return;
	}
	const directory = path.join(plugin, "node_modules", dependencyName);
	yield* fs.makeDirectory(directory, { recursive: true });
	yield* fs.writeFileString(
		path.join(directory, "package.json"),
		`{ "name": "${dependencyName}", "type": "module", "exports": ${manifestEntry} }`,
	);
	yield* fs.writeFileString(
		path.join(directory, "manifest.ts"),
		dependencyManifest(dependencyPackageId, options.entitySchemas ?? "[]"),
	);
});

const writeMessages = Effect.fn("writeMessages")(function* (
	plugin: string,
	messages: Readonly<Record<string, string>>,
) {
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	const catalogPath = path.join(plugin, "shared", "messages", "en.json");
	const catalog = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
	const current = yield* Schema.decodeEffect(catalog)(yield* fs.readFileString(catalogPath));
	yield* fs.writeFileString(
		catalogPath,
		yield* Schema.encodeEffect(catalog)({ ...current, ...messages }),
	);
});

const declaredQuery = (table: string) =>
	`queries: { items: { title: "Items", description: "Items", document: { queries: { items: { from: { table: "${table}", alias: "item" }, output: { type: "rows", fields: [{ key: "id", expr: { type: "column", tableAlias: "item", field: "id" } }], orderBy: [], pagination: { limit: 20, maxLimit: 100 } } } } } } },`;

const browseQuery = (slug: string) =>
	`queries: { records: { title: "Records", description: "Records", document: { controls: { filter: { kind: "browse", alias: "record", schemas: [{ slug: "${slug}", owner: { kind: "package", packageId: "test/other", scope: "system" } }] } }, queries: { records: { from: { table: "entity", alias: "record" }, output: { type: "rows", fields: [{ key: "id", expr: { type: "column", tableAlias: "record", field: "id" } }], orderBy: [], pagination: { limit: 20, maxLimit: 100 } } } } } } },`;

const recordSchema =
	'entitySchemas: [{ slug: "record", name: { key: "entity-schema.record.name" }, icon: "box", eventSchemas: [], propertiesSchema: { fields: {} } }]';

const writeProvider = Effect.fn("writeProvider")(function* (plugin: string, fields: string) {
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	const providerRoot = path.join(plugin, "backend/providers/catalog/remote");
	yield* fs.makeDirectory(providerRoot, { recursive: true });
	yield* fs.writeFileString(
		path.join(providerRoot, "provider.sandbox.ts"),
		`
import { Effect } from "@ryot-io/plugin-kit/effect";
import { defineProvider } from "@ryot-io/plugin-backend-sdk/provider";
export default defineProvider({
  slug: "catalog.remote", entitySchema: "record", name: { key: "provider.remote.name" }, information: { source: "remote" },${fields}
  operations: { details: () => Effect.succeed({ name: "Record", properties: {} }), search: () => Effect.succeed({ items: [] }) },
});
`,
	);
});

const collect = <E>(stream: Stream.Stream<Uint8Array, E>) =>
	stream.pipe(
		Stream.decodeText({ encoding: "utf-8" }),
		Stream.runFold(
			() => "",
			(output, chunk) => output + chunk,
		),
	);

const run = Effect.fn("runCli")(function* (cwd: string, args: ReadonlyArray<string>) {
	const path = yield* Path.Path;
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
	const entry = yield* path.fromFileUrl(new URL("./index.ts", import.meta.url));
	const child = yield* spawner.spawn(
		ChildProcess.make(process.execPath, [entry, ...args], { cwd, stderr: "pipe", stdout: "pipe" }),
	);
	const [exitCode, stderr, stdout] = yield* Effect.all(
		[child.exitCode, collect(child.stderr), collect(child.stdout)],
		{ concurrency: "unbounded" },
	);
	return { stdout, stderr, exitCode };
});

class CliOutputTimeout extends Schema.TaggedError<
	CliOutputTimeout,
	{ readonly brand: unique symbol }
>()("CliOutputTimeout", { message: Schema.String }) {}

const waitFor = Effect.fn("waitFor")(function* <E>(check: Effect.Effect<boolean, E>) {
	for (let attempt = 0; attempt < 150; attempt++) {
		if (yield* check) {
			return yield* Effect.void;
		}
		if (attempt < 149) {
			yield* Effect.sleep("100 millis");
		}
	}
	return yield* new CliOutputTimeout({ message: "Timed out waiting for CLI output" });
});

it.layer(BunServices.layer)("ryot plugin build", (test) => {
	test.effect(
		"derives providers from their definitions and rejects authored derived entries",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const path = yield* Path.Path;
				const plugin = yield* createPlugin();
				const manifestPath = path.join(plugin, "manifest.ts");
				const authored = (yield* fs.readFileString(manifestPath)).replace(
					"entitySchemas: []",
					recordSchema,
				);
				yield* fs.writeFileString(manifestPath, authored);
				yield* writeMessages(plugin, {
					"provider.remote.name": "Remote",
					"entity-schema.record.name": "Record",
				});
				yield* writeProvider(plugin, "");
				const result = yield* run(plugin, ["plugin", "build"]);
				expect(result.exitCode, result.stdout + result.stderr).toBe<unknown>(0);
				const archivePath = path.join(plugin, "dist", archiveName);
				const bytes = yield* fs.readFile(archivePath);
				const archive = yield* readPluginArchive(bytes, WORKSPACE_VERSION);
				expect(archive.manifest.providers).toEqual([
					{
						slug: "catalog.remote",
						rootEntitySchemaSlug: "record",
						information: { source: "remote" },
						name: { key: "provider.remote.name" },
					},
				]);
				expect(archive.manifest.scripts.filter(({ kind }) => kind === "provider")).toMatchObject([
					{
						slug: "catalog.remote",
						name: "catalog.remote",
						providerOperations: ["details", "search"],
						entry: "backend/providers/catalog/remote/provider.sandbox.ts",
					},
				]);
				yield* fs.writeFileString(
					manifestPath,
					authored.replace("export default {", "export default {\n\tproviders: [],"),
				);
				const declared = yield* run(plugin, ["plugin", "build"]);
				expect(declared.exitCode).not.toBe(0);
				expect(declared.stdout + declared.stderr).toContain(
					"The authored manifest declares providers, which plugin build derives from definitions",
				);
				expect(yield* fs.readFile(archivePath)).toEqual(bytes);
			}),
		testTimeout,
	);
	test.effect(
		"rejects a script whose slug a provider operation's script uses",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const path = yield* Path.Path;
				const plugin = yield* createPlugin();
				const manifestPath = path.join(plugin, "manifest.ts");
				yield* fs.writeFileString(
					manifestPath,
					(yield* fs.readFileString(manifestPath)).replace("entitySchemas: []", recordSchema),
				);
				yield* writeMessages(plugin, {
					"provider.remote.name": "Remote",
					"entity-schema.record.name": "Record",
				});
				yield* writeProvider(plugin, "");
				const mainPath = path.join(plugin, "backend", "main.sandbox.ts");
				yield* fs.writeFileString(
					mainPath,
					(yield* fs.readFileString(mainPath)).replace(
						'slug: "main"',
						'slug: "catalog.remote.search"',
					),
				);
				const result = yield* run(plugin, ["plugin", "build"]);
				expect(result.exitCode).not.toBe(0);
				expect(result.stdout + result.stderr).toContain(
					"Duplicate script slug: catalog.remote.search",
				);
			}),
		testTimeout,
	);
	test.effect(
		"declares public operations and fold subjects from their definitions",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const path = yield* Path.Path;
				const plugin = yield* createPlugin();
				const manifestPath = path.join(plugin, "manifest.ts");
				yield* fs.writeFileString(
					manifestPath,
					(yield* fs.readFileString(manifestPath)).replace(
						"entitySchemas: []",
						'entitySchemas: [{ slug: "record", name: { key: "entity-schema.record.name" }, icon: "box", eventSchemas: [{ slug: "logged", name: { key: "event-schema.logged.name" }, propertiesSchema: { fields: {} } }], propertiesSchema: { fields: { title: { type: "string", label: { key: "property.title" }, description: "Title" } } } }]',
					),
				);
				yield* writeMessages(plugin, {
					"property.title": "Title",
					"event-schema.logged.name": "Logged",
					"entity-schema.record.name": "Record",
				});
				yield* fs.writeFileString(
					path.join(plugin, "backend/public.sandbox.ts"),
					`
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
export default defineOperation({
  slug: "record-count", name: "Record count", input: Schema.Struct({}), output: Schema.Number,
  public: { auth: "user", demoAccess: "allowed", title: "Count records", description: "Counts records", hints: { readOnly: true, idempotent: true, destructive: false } },
  run: () => Effect.succeed({ output: 0 }),
});
`,
				);
				yield* fs.writeFileString(
					path.join(plugin, "backend/fold.sandbox.ts"),
					`
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineFold } from "@ryot-io/plugin-backend-sdk/folds";
const result = { value: 0, changes: [], relationships: [], events: [] };
export default defineFold({
  slug: "fold.records", name: "Fold records", value: Schema.Number, events: ["logged"],
  subject: { record: [{ entitySchemaSlug: "record", properties: ["title"] }] },
  load: () => Effect.void, replay: () => Effect.succeed(result), update: () => Effect.succeed(result),
});
`,
				);
				const result = yield* run(plugin, ["plugin", "build"]);
				expect(result.exitCode, result.stdout + result.stderr).toBe<unknown>(0);
				const archive = yield* readPluginArchive(
					yield* fs.readFile(path.join(plugin, "dist", archiveName)),
					WORKSPACE_VERSION,
				);
				expect(archive.manifest.operations).toMatchObject([
					{
						auth: "user",
						slug: "record-count",
						demoAccess: "allowed",
						title: "Count records",
						scriptSlug: "record-count",
						description: "Counts records",
						hints: { readOnly: true, idempotent: true, destructive: false },
					},
				]);
				expect(archive.manifest.entitySchemas[0]?.fold).toEqual({
					scriptSlug: "fold.records",
					eventSchemaSlugs: ["logged"],
					entityProperties: [{ properties: ["title"], entitySchemaSlug: "record" }],
				});
				expect(archive.manifest.scripts.map(({ kind, slug }) => `${kind}:${slug}`).sort()).toEqual([
					"fold:fold.records",
					"operation:main",
					"operation:record-count",
				]);
			}),
		testTimeout,
	);
	test.effect(
		"keeps package outputs independent",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const path = yield* Path.Path;
				const plugin = yield* createPlugin();
				const first = yield* run(plugin, ["plugin", "build"]);
				expect(first.exitCode, first.stdout + first.stderr).toBe<unknown>(0);
				const firstBytes = yield* fs.readFile(path.join(plugin, "dist", archiveName));
				const nextPackageId = "test/other";
				const manifestPath = path.join(plugin, "manifest.ts");
				const manifest = yield* fs.readFileString(manifestPath);
				yield* fs.writeFileString(manifestPath, manifest.replace(packageId, nextPackageId));
				const second = yield* run(plugin, ["plugin", "build"]);
				expect(second.exitCode, second.stdout + second.stderr).toBe<unknown>(0);
				expect(yield* fs.readFile(path.join(plugin, "dist", archiveName))).toEqual(firstBytes);
				const firstArchive = yield* readPluginArchive(firstBytes, WORKSPACE_VERSION);
				const secondArchive = yield* readPluginArchive(
					yield* fs.readFile(path.join(plugin, "dist", `${nextPackageId}.zip`)),
					WORKSPACE_VERSION,
				);
				expect(firstArchive.compiledClient?.packageId).toBe<unknown>(packageId);
				expect(secondArchive.compiledClient?.packageId).toBe<unknown>(nextPackageId);
				expect(firstArchive.compiledClient?.hash).not.toBe(secondArchive.compiledClient?.hash);
			}),
		testTimeout,
	);
	test.effect(
		"preserves generated configuration, OAuth, and executable facts in the archive",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				const manifestPath = path.join(plugin, "manifest.ts");
				const manifest = yield* fs.readFileString(manifestPath);
				yield* fs.writeFileString(
					manifestPath,
					manifest.replace(
						'configSchema: { fields: {}, unknownKeys: "strict" }',
						'configSchema: { fields: { token: { type: "string", label: { key: "config.token" }, description: "API token" }, threshold: { type: "number", label: { key: "config.threshold" }, description: "Optional threshold" } }, unknownKeys: "strict" }',
					),
				);
				yield* writeMessages(plugin, { "config.token": "Token", "config.threshold": "Threshold" });
				yield* fs.writeFileString(
					path.join(plugin, "backend/main.sandbox.ts"),
					`
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
export default defineOperation({ slug: "main", name: "Main", input: Schema.Unknown, output: Schema.String, run: (_input, host) => Effect.gen(function* () {
  yield* host.getPluginConfig({ required: ["token"], optional: ["threshold"] });
  yield* host.getOAuthAccessToken({ field: "connection" });
  return { output: "ready" };
}) });
`,
				);
				yield* fs.writeFileString(
					path.join(plugin, "backend/root.sandbox.ts"),
					`
import { defineWorkflow, defineWorkflowReference, Effect } from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";
const target = defineWorkflowReference({ workflowSlug: "kernel:process-import-chunks", input: Schema.Unknown, output: Schema.String });
export default defineWorkflow({ slug: "root", name: "Root", input: Schema.Unknown, output: Schema.String, run: (input, replay) => Effect.gen(function* () { return { output: yield* replay.child("write", target, input) }; }) });
`,
				);
				const result = yield* run(plugin, ["plugin", "build"]);
				expect(result.exitCode, result.stdout + result.stderr).toBe<unknown>(0);
				const archive = yield* readPluginArchive(
					yield* fs.readFile(path.join(plugin, "dist", archiveName)),
					WORKSPACE_VERSION,
				);
				expect(archive.manifest.scripts.find(({ slug }) => slug === "main")).toMatchObject({
					executableDependencies: [],
					requiredPluginConfigKeys: ["token"],
					oauthConnectionFields: ["connection"],
					optionalPluginConfigKeys: ["threshold"],
					capabilities: ["getOAuthAccessToken", "getPluginConfig"],
				});
				expect(archive.manifest.scripts.find(({ slug }) => slug === "root")).toMatchObject({
					capabilities: [],
					oauthConnectionFields: [],
					requiredPluginConfigKeys: [],
					optionalPluginConfigKeys: [],
					executableDependencies: [{ kind: "workflow", slug: "kernel:process-import-chunks" }],
				});
			}),
		testTimeout,
	);
	test.effect(
		"preserves policy and after automation metadata in the archive",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				const manifestPath = path.join(plugin, "manifest.ts");
				yield* fs.writeFileString(
					manifestPath,
					(yield* fs.readFileString(manifestPath)).replace("entitySchemas: []", recordSchema),
				);
				yield* writeMessages(plugin, { "entity-schema.record.name": "Record" });
				for (const automationType of ["policy", "automation"] as const) {
					const helper =
						automationType === "policy" ? "defineAutomationPolicy" : "defineAutomation";
					const projection =
						automationType === "policy"
							? "{ entity: { properties: [] } }"
							: "{ entity: { properties: [], compareProperties: [], parentEntityProperties: [] } }";
					yield* fs.writeFileString(
						path.join(plugin, "backend", `${automationType}.sandbox.ts`),
						`
import { ${helper} } from "@ryot-io/plugin-backend-sdk/automation";
import { Effect } from "@ryot-io/plugin-kit/effect";
export default ${helper}({
  slug: "${automationType}", name: "${automationType} hook",
  trigger: { targets: [{ resource: "entity", operation: "create", entitySchemaSlug: "record" }], inputProjection: ${projection} },
  run: (_input) => Effect.succeed(${automationType === "policy" ? '{ items: _input.items.map(({ itemIdentity }) => ({ itemIdentity, decision: { action: "allow" as const } })) }' : "{}"}) });
`,
					);
				}
				const result = yield* run(plugin, ["plugin", "build"]);
				expect(result.exitCode, result.stdout + result.stderr).toBe<unknown>(0);
				const archive = yield* readPluginArchive(
					yield* fs.readFile(path.join(plugin, "dist", archiveName)),
					WORKSPACE_VERSION,
				);
				const target = {
					resource: "entity",
					operation: "create",
					entitySchemaSlug: "record",
				} as const;
				expect(archive.manifest.hooks).toEqual([
					{
						stage: "after",
						targets: [target],
						slug: "automation",
						name: "automation hook",
						scriptSlug: "automation",
					},
					{
						slug: "policy",
						stage: "before",
						targets: [target],
						name: "policy hook",
						scriptSlug: "policy",
					},
				]);
				expect(archive.manifest.scripts.filter(({ kind }) => kind === "automation")).toMatchObject([
					{
						capabilities: [],
						slug: "automation",
						automationType: "automation",
						entry: "backend/automation.sandbox.ts",
						inputProjection: {
							entity: { properties: [], compareProperties: [], parentEntityProperties: [] },
						},
					},
					{
						slug: "policy",
						capabilities: [],
						automationType: "policy",
						entry: "backend/policy.sandbox.ts",
						inputProjection: { entity: { properties: [] } },
					},
				]);
				expect(
					archive.compiledScripts
						.filter(({ entry }) => entry !== "backend/main.sandbox.ts")
						.map(({ entry, javascript }) => ({ entry, javascript: javascript.length > 0 })),
				).toEqual([
					{ javascript: true, entry: "backend/automation.sandbox.ts" },
					{ javascript: true, entry: "backend/policy.sandbox.ts" },
				]);
			}),
		testTimeout,
	);

	test.effect(
		"builds a deterministic source-free archive with compiled assets and canonical manifest data",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				const assetBytes = new Uint8Array([0xff, 0x00, 0x7f]);
				const extensions = ["png", "jpg", "jpeg", "gif", "webp", "ico", "woff2", "wasm"];
				for (const extension of extensions) {
					yield* fs.writeFile(
						path.join(plugin, "client", `asset.${extension}`),
						new Uint8Array([...assetBytes, extensions.indexOf(extension)]),
					);
				}
				yield* fs.writeFileString(
					path.join(plugin, "client", "styles.css"),
					extensions
						.map(
							(extension) =>
								`.asset-${extension} { background-image: url("./asset.${extension}"); }`,
						)
						.join("\n"),
				);
				yield* fs.writeFileString(path.join(plugin, "backend", "data.json"), "{}\n");
				const homePath = path.join(plugin, "client", "entries", "home.tsx");
				yield* fs.writeFileString(
					homePath,
					`import "../styles.css";\n${yield* fs.readFileString(homePath)}`,
				);
				yield* fs.writeFileString(path.join(plugin, "shared", "data.json"), "{}\n");
				yield* fs.writeFileString(path.join(plugin, "client", "data.json"), "{}\n");
				yield* fs.writeFile(path.join(plugin, "client", "ignored.PNG"), assetBytes);
				const result = yield* run(plugin, ["plugin", "build"]);
				expect(result.exitCode, result.stdout + result.stderr).toBe<unknown>(0);
				const output = path.join(plugin, "dist", archiveName);
				const first = yield* fs.readFile(output);
				const pluginPackage = yield* readPluginArchive(first, WORKSPACE_VERSION);
				const secondResult = yield* run(plugin, ["plugin", "build"]);
				const compiledClient = pluginPackage.compiledClient;
				if (pluginPackage.manifest.client !== undefined) {
					expect(compiledClient?.clientDeclarationHash).toBe(
						clientDeclarationHash(pluginPackage.manifest.client),
					);
				}

				expect(secondResult.exitCode, secondResult.stderr).toBe<unknown>(0);
				expect(compiledClient).toBeDefined();
				expect(compiledClient?.files.map(({ name }) => name)).toContain("module.js");
				expect(compiledClient?.files.map(({ name }) => name)).toContain("module.css");
				expect(yield* fs.readDirectory(path.join(plugin, "dist", "test"))).toEqual(["cli.zip"]);
				expect(yield* fs.readFile(output)).toEqual(first);
				expect(pluginPackage.manifest).toMatchObject({
					httpRateLimits: [{ origins: ["https://example.com"] }],
				});
				expect(Object.keys(pluginPackage.catalogs).sort()).toEqual(["en", "en-XA"]);
				expect(pluginPackage.catalogs["en"]?.["plugin.name"]).toEqual([
					{ type: 0, value: "CLI test plugin" },
				]);
				expect(pluginPackage.catalogs["en-XA"]?.["plugin.name"]).not.toEqual(
					pluginPackage.catalogs["en"]?.["plugin.name"],
				);
				expect(pluginPackage.compiledScripts).toHaveLength(1);
				const cli = yield* Schema.decodeEffect(
					Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
				)(
					yield* fs.readFileString(
						yield* path.fromFileUrl(new URL("../package.json", import.meta.url)),
					),
				);
				expect(pluginPackage.manifest.ryotRelease).toBe(cli.version);
				expect(yield* Effect.flip(readPluginArchive(first, "11.4.0"))).toMatchObject({
					reason: "rebuild-required",
				});
				expect(pluginPackage.compiledScripts[0]).toMatchObject({
					entry: "backend/main.sandbox.ts",
				});
				expect(pluginPackage.compiledScripts[0]?.javascript).toContain("initial");
				expect(pluginPackage).not.toHaveProperty("files");
				expect(pluginPackage.compiledScripts[0]).not.toHaveProperty("source");
				for (const extension of extensions) {
					const asset = compiledClient?.files.find(({ name }) => name.endsWith(`.${extension}`));
					const expected = new Uint8Array([...assetBytes, extensions.indexOf(extension)]);
					expect(asset?.contents, extension).toEqual(expected);
				}
				for (const file of compiledClient?.files ?? []) {
					expect(file.name).not.toMatch(/\.(?:map|tsx?|css\.map)$/);
					if (file.contentType.startsWith("text/")) {
						expect(decoder.decode(file.contents)).not.toContain("sourceMappingURL");
					}
				}
				const inlineMap = pluginPackage.compiledScripts[0]?.javascript.match(
					/sourceMappingURL=data:application\/json;base64,([^\s]+)/,
				)?.[1];
				expect(inlineMap).toBeDefined();
				const map = yield* Schema.decodeEffect(
					Schema.fromJsonString(
						Schema.Struct({
							mappings: Schema.String,
							sources: Schema.Array(Schema.String),
							sourcesContent: Schema.optional(Schema.Array(Schema.NullOr(Schema.String))),
						}),
					),
				)(Buffer.from(inlineMap ?? "", "base64").toString("utf-8"));
				expect(map.sources).toContain("backend/main.sandbox.ts");
				expect(map.mappings.length).toBeGreaterThan(0);
				expect(map.sourcesContent).toBeUndefined();
			}),
		testTimeout,
	);

	test.effect(
		"does not include a compiled client artifact for a backend-only plugin",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				const manifestPath = path.join(plugin, "manifest.ts");
				const manifest = yield* fs.readFileString(manifestPath);
				yield* fs.writeFileString(
					manifestPath,
					manifest.replace(/\n\tclient: \{[\s\S]*?\n\t\},/, ""),
				);

				const result = yield* run(plugin, ["plugin", "build"]);
				expect(result.exitCode, result.stdout + result.stderr).toBe<unknown>(0);
				const pluginPackage = yield* readPluginArchive(
					yield* fs.readFile(path.join(plugin, "dist", archiveName)),
					WORKSPACE_VERSION,
				);

				expect(pluginPackage.compiledClient).toBeUndefined();
				expect(pluginPackage.compiledScripts).toHaveLength(1);
			}),
		testTimeout,
	);

	test.effect(
		"writes an empty compiled script list when the backend has no scripts",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				const manifestPath = path.join(plugin, "manifest.ts");
				const manifest = yield* fs.readFileString(manifestPath);
				yield* fs.writeFileString(
					manifestPath,
					manifest.replace(/\n\tclient: \{[\s\S]*?\n\t\},/, ""),
				);
				yield* fs.remove(path.join(plugin, "backend", "main.sandbox.ts"));

				const result = yield* run(plugin, ["plugin", "build"]);
				expect(result.exitCode, result.stdout + result.stderr).toBe<unknown>(0);
				const pluginPackage = yield* readPluginArchive(
					yield* fs.readFile(path.join(plugin, "dist", archiveName)),
					WORKSPACE_VERSION,
				);

				expect(pluginPackage.manifest.scripts).toEqual([]);
				expect(pluginPackage.compiledScripts).toEqual([]);
				expect(pluginPackage.compiledClient).toBeUndefined();
			}),
		testTimeout,
	);

	test.effect(
		"builds an explicit output file",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				const result = yield* run(plugin, ["plugin", "build", "--output", "artifacts/plugin.zip"]);

				expect(result.exitCode, result.stderr).toBe<unknown>(0);
				expect(
					(yield* readPluginArchive(
						yield* fs.readFile(path.join(plugin, "artifacts", "plugin.zip")),
						WORKSPACE_VERSION,
					)).manifest.metadata.packageId,
				).toBe<unknown>(packageId);
				expect(yield* fs.exists(path.join(plugin, "dist", archiveName))).toBe(false);
			}),
		testTimeout,
	);

	test.effect(
		"does not mutate an existing output when the manifest is invalid",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				const output = path.join(plugin, "dist", archiveName);
				yield* fs.makeDirectory(path.dirname(output), { recursive: true });
				yield* fs.writeFileString(output, "keep");
				yield* fs.writeFileString(
					path.join(plugin, "manifest.ts"),
					"export default { invalid: true };\n",
				);

				const result = yield* run(plugin, ["plugin", "build"]);

				expect(result.exitCode).not.toBe(0);
				expect(yield* fs.readFileString(output)).toBe("keep");
			}),
		testTimeout,
	);

	test.effect(
		"does not mutate an existing output when the archive manifest exceeds its limit",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				const output = path.join(plugin, "dist", archiveName);
				yield* fs.makeDirectory(path.dirname(output), { recursive: true });
				yield* fs.writeFileString(output, "keep");
				const manifestPath = path.join(plugin, "manifest.ts");
				const manifest = yield* fs.readFileString(manifestPath);
				const longIcon = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.String))(
					"a".repeat(PLUGIN_ARCHIVE_LIMITS.maxManifestBytes),
				);
				yield* fs.writeFileString(
					manifestPath,
					manifest.replace('icon: "test"', `icon: ${longIcon}`),
				);

				const result = yield* run(plugin, ["plugin", "build"]);

				expect(result.exitCode).not.toBe(0);
				expect(result.stdout + result.stderr).toContain("manifest-bytes-exceeded");
				expect(yield* fs.readFileString(output)).toBe("keep");
			}),
		testTimeout,
	);

	test.effect(
		"does not mutate an existing output when a script does not compile",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				const output = path.join(plugin, "dist", archiveName);
				yield* fs.makeDirectory(path.dirname(output), { recursive: true });
				yield* fs.writeFileString(output, "keep");
				const entryPath = path.join(plugin, "backend", "main.sandbox.ts");
				const entry = yield* fs.readFileString(entryPath);
				yield* fs.writeFileString(entryPath, entry.replace("Effect.succeed", "Effect.missing"));

				const result = yield* run(plugin, ["plugin", "build"]);

				expect(result.exitCode).not.toBe(0);
				expect(yield* fs.readFileString(output)).toBe("keep");
			}),
		testTimeout,
	);

	test.effect(
		"does not mutate an existing output when an advertised client export is missing",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				const output = path.join(plugin, "dist", archiveName);
				yield* fs.makeDirectory(path.dirname(output), { recursive: true });
				yield* fs.writeFileString(output, "keep");
				const manifestPath = path.join(plugin, "manifest.ts");
				const manifest = yield* fs.readFileString(manifestPath);
				yield* fs.writeFileString(
					manifestPath,
					manifest.replace("client/entries/home.tsx", "client/entries/missing.tsx"),
				);

				const result = yield* run(plugin, ["plugin", "build"]);

				expect(result.exitCode).not.toBe(0);
				expect(yield* fs.readFileString(output)).toBe("keep");
			}),
		testTimeout,
	);

	test.effect(
		"rejects a client export entry outside client/entries",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				yield* fs.rename(
					path.join(plugin, "client", "entries", "home.tsx"),
					path.join(plugin, "client", "home.tsx"),
				);
				const manifestPath = path.join(plugin, "manifest.ts");
				yield* fs.writeFileString(
					manifestPath,
					(yield* fs.readFileString(manifestPath)).replace(
						"client/entries/home.tsx",
						"client/home.tsx",
					),
				);

				const result = yield* run(plugin, ["plugin", "build"]);

				expect(result.exitCode).not.toBe(0);
				expect(result.stdout + result.stderr).toContain(
					"Client export entries must live under client/entries/: client/home.tsx",
				);
				expect(yield* fs.exists(path.join(plugin, "dist", archiveName))).toBe(false);
			}),
		testTimeout,
	);

	test.effect(
		"does not mutate an existing output when a client source does not type-check",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				const output = path.join(plugin, "dist", archiveName);
				yield* fs.makeDirectory(path.dirname(output), { recursive: true });
				yield* fs.writeFileString(output, "keep");
				const homePath = path.join(plugin, "client", "entries", "home.tsx");
				const home = yield* fs.readFileString(homePath);
				yield* fs.writeFileString(homePath, `${home}\nconst mismatch: number = "not a number";\n`);

				const result = yield* run(plugin, ["plugin", "build"]);

				expect(result.exitCode).not.toBe(0);
				expect(result.stdout).toMatch(/client\/entries\/home\.tsx:\d+:\d+ error/);
				expect(yield* fs.readFileString(output)).toBe("keep");
			}),
		testTimeout,
	);

	test.effect(
		"validates every advertised export without an authored bootstrap",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				const output = path.join(plugin, "dist", archiveName);
				yield* fs.makeDirectory(path.dirname(output), { recursive: true });
				yield* fs.writeFileString(output, "keep");
				yield* fs.writeFileString(
					path.join(plugin, "client", "entries", "home.tsx"),
					"export const Home = () => 'home';\n",
				);

				const result = yield* run(plugin, ["plugin", "build"]);

				expect(result.exitCode).not.toBe(0);
				expect(result.stdout).toContain("error TS1192:");
				expect(yield* fs.readFileString(output)).toBe("keep");
			}),
		testTimeout,
	);

	test.effect(
		"allows an advertised export to import a declared public plugin dependency",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				yield* declareDependency(plugin, "test/other", { installed: true });
				yield* fs.writeFileString(
					path.join(plugin, "client", "entries", "home.tsx"),
					'import Card from "@ryot-io/plugins/sample/item-card";\nvoid Card;\nexport default function Home() { return null; }\n',
				);

				const result = yield* run(plugin, ["plugin", "build"]);

				expect(result.exitCode).toBe<unknown>(0);
				const archive = yield* readPluginArchive(
					yield* fs.readFile(path.join(plugin, "dist", archiveName)),
					WORKSPACE_VERSION,
				);
				expect(archive.compiledClient?.imports).toEqual<unknown>([
					{ exportName: "item-card", reference: { scope: "system", packageId: "test/other" } },
				]);
				expect(yield* fs.exists(path.join(plugin, "dist", archiveName))).toBe(true);
			}),
		testTimeout,
	);

	test.effect(
		"rejects a declared dependency that is not an installed plugin package",
		() =>
			Effect.gen(function* () {
				const plugin = yield* createPlugin();
				yield* declareDependency(plugin, "test/other", { installed: false });

				const result = yield* run(plugin, ["plugin", "build"]);

				expect(result.exitCode).not.toBe(0);
				expect(result.stdout + result.stderr).toContain(
					"Dependency system package 'test/other' is not an installed plugin package",
				);
			}),
		testTimeout,
	);

	test.effect(
		"reports the manifest error of an installed dependency that declares the package",
		() =>
			Effect.gen(function* () {
				const plugin = yield* createPlugin();
				yield* declareDependency(plugin, "test/other", {
					installed: true,
					entitySchemas: '"invalid"',
				});

				const result = yield* run(plugin, ["plugin", "build"]);

				expect(result.exitCode).not.toBe(0);
				expect(result.stdout + result.stderr).toContain(
					`Invalid plugin manifest in ${dependencyName}`,
				);
			}),
		testTimeout,
	);

	test.effect(
		"validates declared queries against dependency definitions",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				yield* declareDependency(plugin, "test/other", {
					installed: true,
					entitySchemas:
						'[{ slug: "record", name: { key: "entity-schema.record.name" }, icon: "box", eventSchemas: [], propertiesSchema: { fields: {} } }]',
				});
				const manifestPath = path.join(plugin, "manifest.ts");
				const declared = yield* fs.readFileString(manifestPath);
				yield* fs.writeFileString(
					manifestPath,
					declared.replace("export default {", `export default {\n\t${browseQuery("record")}`),
				);
				expect((yield* run(plugin, ["plugin", "build"])).exitCode).toBe<unknown>(0);
				yield* fs.remove(path.join(plugin, "dist"), { recursive: true });

				yield* fs.writeFileString(
					manifestPath,
					declared.replace("export default {", `export default {\n\t${browseQuery("missing")}`),
				);
				const result = yield* run(plugin, ["plugin", "build"]);

				expect(result.exitCode).not.toBe(0);
				expect(result.stdout + result.stderr).toContain(
					"Browse schema 'missing' is unavailable or duplicated",
				);
			}),
		testTimeout,
	);

	test.effect(
		"rejects declared queries that ingestion would reject before writing the archive",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				const manifestPath = path.join(plugin, "manifest.ts");
				const original = yield* fs.readFileString(manifestPath);
				yield* fs.writeFileString(
					manifestPath,
					original.replace("export default {", `export default {\n\t${declaredQuery("entity")}`),
				);
				expect((yield* run(plugin, ["plugin", "build"])).exitCode).toBe<unknown>(0);
				yield* fs.remove(path.join(plugin, "dist"), { recursive: true });

				yield* fs.writeFileString(
					manifestPath,
					original.replace("export default {", `export default {\n\t${declaredQuery("user")}`),
				);
				const result = yield* run(plugin, ["plugin", "build"]);

				expect(result.exitCode).not.toBe(0);
				expect(result.stdout + result.stderr).toContain("Invalid plugin definitions");
				expect(yield* fs.exists(path.join(plugin, "dist", archiveName))).toBe(false);
			}),
		testTimeout,
	);

	test.effect(
		"rejects an advertised export that imports an undeclared plugin",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				yield* fs.writeFileString(
					path.join(plugin, "client", "entries", "home.tsx"),
					'import Card from "@ryot-io/plugins/sample/item-card";\nvoid Card;\nexport default function Home() { return null; }\n',
				);

				const result = yield* run(plugin, ["plugin", "build"]);

				expect(result.exitCode).not.toBe(0);
				expect(result.stdout).toContain("authorized export map");
				expect(yield* fs.exists(path.join(plugin, "dist", archiveName))).toBe(false);
			}),
		testTimeout,
	);

	test.effect(
		"fails the build when a definition runs under another slug than it declares",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				const mainPath = path.join(plugin, "backend", "main.sandbox.ts");
				const main = yield* fs.readFileString(mainPath);
				yield* fs.writeFileString(
					mainPath,
					`const tampered: { slug?: string } = { slug: "other" };\n${main.replace(
						'slug: "main",',
						'slug: "main",\n\t...tampered,',
					)}`,
				);

				const result = yield* run(plugin, ["plugin", "build"]);

				expect(result.exitCode).not.toBe(0);
				expect(result.stdout + result.stderr).toContain(
					"The definition in backend/main.sandbox.ts declares slug main but runs as other",
				);
			}),
		testTimeout,
	);

	test.effect(
		"fails the build when a definition slug is not a literal",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				const mainPath = path.join(plugin, "backend", "main.sandbox.ts");
				yield* fs.writeFileString(
					path.join(plugin, "backend", "shared.ts"),
					'export const SCRIPT_SLUG = "main" as const;\n',
				);
				const main = yield* fs.readFileString(mainPath);
				yield* fs.writeFileString(
					mainPath,
					`import { SCRIPT_SLUG } from "./shared";\n${main.replace(
						'slug: "main"',
						"slug: SCRIPT_SLUG",
					)}`,
				);

				const result = yield* run(plugin, ["plugin", "build"]);

				expect(result.exitCode).not.toBe(0);
				expect(result.stdout).toMatch(
					/backend\/main\.sandbox\.ts:\d+:\d+ error RYOT_MANIFEST: The definition's slug must be a literal or a module-level constant/,
				);
				expect(yield* fs.exists(path.join(plugin, "dist", archiveName))).toBe(false);
			}),
		testTimeout,
	);

	test.effect(
		"rejects extra commands, arguments, and options",
		() =>
			Effect.gen(function* () {
				const plugin = yield* createPlugin();
				const results = yield* Effect.forEach(
					[
						["other", "build"],
						["plugin", "other"],
						["plugin", "build", "extra"],
						["plugin", "build", "--unknown"],
						["plugin", "messages", "extra"],
					],
					(args) => run(plugin, args),
					{ concurrency: "unbounded" },
				);
				for (const result of results) {
					expect(result.exitCode).not.toBe(0);
					expect(result.stderr).toContain("ERROR");
				}
			}),
		testTimeout,
	);
});

const greetingSource = (name: string) =>
	`import { catalogMessage } from "../shared/messages.generated";\n\nexport const greeting = catalogMessage("home.greeting", { name: ${name} });\n`;

it.layer(BunServices.layer)("ryot plugin messages", (test) => {
	test.effect(
		"writes a typed builder module and leaves an unchanged module untouched",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				yield* writeMessages(plugin, {
					"home.count": "{count, plural, one {# item} other {# items}}",
				});
				yield* fs.writeFileString(
					path.join(plugin, "shared", "count.ts"),
					'import { catalogMessage } from "./messages.generated";\n\nexport const count = catalogMessage("home.count", { count: 2 });\n',
				);
				const modulePath = path.join(plugin, "shared", "messages.generated.ts");

				const first = yield* run(plugin, ["plugin", "messages"]);
				expect(first.exitCode, first.stdout + first.stderr).toBe<unknown>(0);
				const module = yield* fs.readFileString(modulePath);
				expect(module).toContain('\treadonly "home.count": { readonly count: NumberArgument; };');
				expect(module).toContain("export const catalogMessage = localMessageBuilder<Catalog>();");
				const written = (yield* fs.stat(modulePath)).mtime;

				const second = yield* run(plugin, ["plugin", "messages"]);
				expect(second.exitCode, second.stdout + second.stderr).toBe<unknown>(0);
				expect((yield* fs.stat(modulePath)).mtime).toEqual(written);
			}),
		testTimeout,
	);

	test.effect(
		"builds backend and client builder calls against the catalog, not the module on disk",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				yield* writeMessages(plugin, { "home.greeting": "Hello {name}" });
				yield* fs.writeFileString(
					path.join(plugin, "backend", "greeting.ts"),
					greetingSource('"Ada"'),
				);
				const mainPath = path.join(plugin, "backend", "main.sandbox.ts");
				yield* fs.writeFileString(
					mainPath,
					`import { greeting } from "./greeting";\n${(yield* fs.readFileString(mainPath)).replace('output: "initial"', "output: greeting.key")}`,
				);
				yield* fs.writeFileString(
					path.join(plugin, "client", "greeting.ts"),
					greetingSource('"Ada"'),
				);
				yield* fs.writeFileString(
					path.join(plugin, "shared", "messages.generated.ts"),
					"export const catalogMessage = (..._: ReadonlyArray<unknown>) => null;\n",
				);

				const built = yield* run(plugin, ["plugin", "build"]);
				expect(built.exitCode, built.stdout + built.stderr).toBe<unknown>(0);

				for (const area of ["backend", "client"]) {
					yield* fs.writeFileString(path.join(plugin, area, "greeting.ts"), greetingSource("1"));
					const mistyped = yield* run(plugin, ["plugin", "build"]);
					expect(mistyped.exitCode).not.toBe(0);
					expect(mistyped.stdout + mistyped.stderr).toContain(`${area}/greeting.ts`);
					yield* fs.writeFileString(
						path.join(plugin, area, "greeting.ts"),
						greetingSource('"Ada"'),
					);
				}
			}),
		testTimeout,
	);

	test.effect(
		"fails on unknown builder keys and unused catalog keys",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				const usagePath = path.join(plugin, "shared", "usage.ts");
				yield* fs.writeFileString(
					usagePath,
					'import { catalogMessage } from "./messages.generated";\n\nexport const missing = catalogMessage("home.missing");\n',
				);
				const unknown = yield* run(plugin, ["plugin", "messages"]);
				expect(unknown.exitCode).not.toBe(0);
				expect(unknown.stdout + unknown.stderr).toContain("home.missing: error unknown-key");

				yield* fs.remove(usagePath);
				yield* writeMessages(plugin, { "home.unused": "Unused" });
				const unused = yield* run(plugin, ["plugin", "messages"]);
				expect(unused.exitCode).not.toBe(0);
				expect(unused.stdout + unused.stderr).toContain("home.unused: error unused-key");
			}),
		testTimeout,
	);

	test.effect(
		"fails on invalid ICU syntax and markup",
		() =>
			Effect.gen(function* () {
				const plugin = yield* createPlugin();
				for (const [message, code] of [
					["{broken", "invalid-syntax"],
					["<b>CLI</b> test plugin", "markup"],
				] as const) {
					yield* writeMessages(plugin, { "plugin.name": message });
					const result = yield* run(plugin, ["plugin", "messages"]);
					expect(result.exitCode).not.toBe(0);
					expect(result.stdout + result.stderr).toContain(`plugin.name: error ${code}`);
				}
			}),
		testTimeout,
	);

	test.effect(
		"rejects provider search option labels that name a missing key",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const path = yield* Path.Path;
				const plugin = yield* createPlugin();
				const manifestPath = path.join(plugin, "manifest.ts");
				yield* fs.writeFileString(
					manifestPath,
					(yield* fs.readFileString(manifestPath)).replace("entitySchemas: []", recordSchema),
				);
				yield* writeMessages(plugin, {
					"provider.remote.name": "Remote",
					"entity-schema.record.name": "Record",
				});
				yield* writeProvider(
					plugin,
					' searchOptionsSchema: { unknownKeys: "strict", fields: { category: { type: "string", label: { key: "search-option.category" }, description: "Category" } } },',
				);
				const result = yield* run(plugin, ["plugin", "build"]);
				expect(result.exitCode).not.toBe(0);
				expect(result.stdout + result.stderr).toContain(
					"scripts.catalog.remote.searchOptionsSchema.fields.category.label names a key that has no source-locale message",
				);
				expect(yield* fs.exists(path.join(plugin, "dist", archiveName))).toBe(false);
			}),
		testTimeout,
	);

	test.effect(
		"rejects manifest text that names a missing key or a key with arguments",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const plugin = yield* createPlugin();
				const manifestPath = path.join(plugin, "manifest.ts");
				const manifest = yield* fs.readFileString(manifestPath);
				yield* fs.writeFileString(
					manifestPath,
					manifest.replace('{ key: "plugin.description" }', '{ key: "plugin.summary" }'),
				);
				yield* fs.writeFileString(
					path.join(plugin, "shared", "description.ts"),
					'export const descriptionKey = "plugin.description";\n',
				);
				const missing = yield* run(plugin, ["plugin", "build"]);
				expect(missing.exitCode).not.toBe(0);
				expect(missing.stdout + missing.stderr).toContain(
					"metadata.description names a key that has no source-locale message",
				);

				yield* fs.writeFileString(manifestPath, manifest);
				yield* fs.writeFileString(
					path.join(plugin, "shared", "messages", "en.json"),
					'{ "plugin.name": "CLI {version}", "plugin.description": "A fixture for the CLI tests." }',
				);
				const withArguments = yield* run(plugin, ["plugin", "build"]);
				expect(withArguments.exitCode).not.toBe(0);
				expect(withArguments.stdout + withArguments.stderr).toContain(
					"metadata.name names a message with arguments",
				);
				expect(yield* fs.exists(path.join(plugin, "dist", archiveName))).toBe(false);
			}),
		testTimeout,
	);
});

layer(BunServices.layer, { excludeTestServices: true })("ryot plugin build --watch", (test) => {
	test.effect(
		"rebuilds after watched catalog and backend changes",
		() =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
				const plugin = yield* createPlugin();
				const output = path.join(plugin, "watch-output.zip");
				const entry = yield* path.fromFileUrl(new URL("./index.ts", import.meta.url));
				const child = yield* spawner.spawn(
					ChildProcess.make(
						process.execPath,
						[entry, "plugin", "build", "--output", output, "--watch"],
						{ cwd: plugin, stderr: "ignore", stdout: "ignore" },
					),
				);
				yield* Effect.addFinalizer(() => child.kill().pipe(Effect.ignore));

				yield* waitFor(fs.exists(output));
				yield* writeMessages(plugin, { "plugin.name": "Renamed plugin" });
				yield* waitFor(
					Effect.gen(function* () {
						const pluginPackage = yield* readPluginArchive(
							yield* fs.readFile(output),
							WORKSPACE_VERSION,
						).pipe(Effect.option);
						return (
							pluginPackage._tag === "Some" &&
							(pluginPackage.value.catalogs["en"]?.["plugin.name"] ?? []).some(
								(element) => element.type === 0 && element.value === "Renamed plugin",
							)
						);
					}),
				);
				const mainPath = path.join(plugin, "backend", "main.sandbox.ts");
				const main = yield* fs.readFileString(mainPath);
				yield* fs.writeFileString(mainPath, main.replace('"initial"', '"updated"'));
				yield* waitFor(
					Effect.gen(function* () {
						if (!(yield* fs.exists(output))) {
							return false;
						}
						const pluginPackage = yield* readPluginArchive(
							yield* fs.readFile(output),
							WORKSPACE_VERSION,
						);
						return pluginPackage.compiledScripts.some(({ javascript }) =>
							javascript.includes('"updated"'),
						);
					}),
				);
			}),
		testTimeout,
	);
});
