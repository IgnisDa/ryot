import { describe, expect, test } from "bun:test";

import { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import {
	clientArtifactMetadata,
	clientDeclarationHash,
	type PluginClientArtifact,
} from "@ryot-io/plugin-client-contract";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";
import { unzipSync, Zip, ZipDeflate, zipSync } from "fflate";

import type {
	PluginArchiveErrorReason,
	PluginArchiveInput,
	PluginArchivePackage,
	PluginArchivePackageInput,
} from "./index";
import {
	PLUGIN_ARCHIVE_LIMITS,
	PluginArchiveError,
	PluginArchiveRyotUpgradeRequired,
	readPluginArchive,
	writePluginArchive,
} from "./index";
import { PLUGIN_SOURCE_LIMITS, pluginSourceHash } from "./source";

type ArchiveInput = Omit<PluginArchivePackage, "recordedManifest">;

const encoder = new TextEncoder();
const packageId = PluginPackageId.make("test/archive");

const compareNames = (left: string, right: string) => {
	if (left < right) {
		return -1;
	}
	if (left > right) {
		return 1;
	}
	return 0;
};

const catalogs = {
	en: { "test.fixture": [{ type: 0, value: "Fixture" }] },
} satisfies PluginArchivePackage["catalogs"];

const serverRelease = "11.2.0";
const release = "11.1.0";

const manifestSource = "export default {};\n";
const manifestSourceBytes = encoder.encode(manifestSource);
const source = { "manifest/plugin.ts": manifestSourceBytes };
const sourceHash = pluginSourceHash(source);

const fixture = {
	catalogs,
	compiledScripts: [],
	manifest: {
		hooks: [],
		folds: [],
		crons: [],
		scripts: [],
		providers: [],
		workflows: [],
		operations: [],
		savedViews: [],
		importSources: [],
		userBootstrap: [],
		signalSchemas: [],
		entitySchemas: [],
		httpRateLimits: [],
		ryotRelease: release,
		relationshipSchemas: [],
		integrationProviders: [],
		configSchema: { fields: {}, unknownKeys: "strict" },
		metadata: {
			packageId,
			icon: "fixture",
			version: "1.0.0",
			name: { key: "test.fixture" },
			description: { key: "test.fixture" },
		},
		client: {
			homeView: null,
			exports: {
				home: { kind: "component", entry: "client/home.tsx", automaticEntityPresentations: false },
			},
		},
		queries: {
			entities: {
				kind: "document",
				title: "Fixture query",
				description: "List entities",
				document: {
					queries: {
						entities: {
							from: { alias: "entity", table: "entity" },
							output: {
								orderBy: [],
								type: "rows",
								pagination: { limit: 20 },
								fields: [
									{ key: "id", expr: { field: "id", type: "column", tableAlias: "entity" } },
								],
							},
						},
					},
				},
			},
		},
	},
} satisfies ArchiveInput;

const scriptEntry = "backend/main.sandbox.ts";
const scriptJavascript = 'const manifest = "fixture";\n';
const scriptManifest: ArchiveInput["manifest"] = {
	...fixture.manifest,
	scripts: [
		{
			slug: "fixture",
			capabilities: [],
			kind: "operation",
			entry: scriptEntry,
			runtimeImports: [],
			name: "Fixture script",
			oauthConnectionFields: [],
			executableDependencies: [],
			requiredPluginConfigKeys: [],
			optionalPluginConfigKeys: [],
		},
	],
};
const compiledScriptFixture = { entry: scriptEntry, javascript: scriptJavascript };
const scriptFixture = {
	...fixture,
	manifest: scriptManifest,
	compiledScripts: [compiledScriptFixture],
} satisfies ArchiveInput;

const clientFixture = (files: PluginClientArtifact["files"]): PluginClientArtifact => ({
	...clientArtifactMetadata(packageId, files, {
		imports: [],
		clientDeclarationHash: clientDeclarationHash(fixture.manifest.client),
	}),
	files,
});
const compiledClientFixture = clientFixture([
	{
		name: "plugin.js",
		staticImports: ["react"],
		contentType: "text/javascript; charset=utf-8",
		contents: encoder.encode('export { createElement } from "react";\n'),
	},
	{
		staticImports: [],
		name: "assets/icon.svg",
		contentType: "image/svg+xml",
		contents: new Uint8Array([0xff, 0x00, 0x7f]),
	},
	{
		staticImports: [],
		name: "index.html",
		contentType: "text/html; charset=utf-8",
		contents: encoder.encode("<html></html>\n"),
	},
]);

const compiledClientMetadata = (artifact: PluginClientArtifact) =>
	encoder.encode(
		`${JSON.stringify(
			{
				hash: artifact.hash,
				imports: artifact.imports,
				packageId: artifact.packageId,
				clientDeclarationHash: artifact.clientDeclarationHash,
				files: artifact.files
					.map(({ contents: _contents, ...file }) => file)
					.sort((left, right) => compareNames(left.name, right.name)),
			},
			null,
			"\t",
		)}\n`,
	);

const rawManifest = encoder.encode(`${JSON.stringify(fixture.manifest, null, "\t")}\n`);
const rawCatalog = ["messages/en.json", encoder.encode(JSON.stringify(catalogs.en))] as const;
const scriptRawManifest = encoder.encode(`${JSON.stringify(scriptManifest, null, "\t")}\n`);
const scriptJavascriptBytes = encoder.encode(scriptJavascript);
const scriptJavascriptHash = sha256Hex(scriptJavascriptBytes);
const scriptArchiveMetadata = encoder.encode(
	`${JSON.stringify(
		{
			scripts: [compiledScriptFixture].map(({ entry }) => ({ entry, hash: scriptJavascriptHash })),
		},
		null,
		"\t",
	)}\n`,
);

const pathAtBytes = (bytes: number) =>
	`compiled-client/files/${"a".repeat(bytes - encoder.encode("cache/compiled-client/files/.svg").byteLength)}.svg`;

const metadataWithTotalBytes = (totalBytes: number) => {
	const entries: Array<readonly [string, Uint8Array]> = [];
	let remaining = totalBytes;
	while (remaining > 0) {
		const size = Math.min(remaining, PLUGIN_ARCHIVE_LIMITS.maxCompiledBackendMetadataBytes);
		entries.push(["compiled-backend/metadata.json", new Uint8Array(size)]);
		remaining -= size;
	}
	return entries;
};

const manifestWithBytes = (bytes: number): PluginArchivePackage["manifest"] => {
	const manifest = { ...fixture.manifest, metadata: { ...fixture.manifest.metadata, icon: "" } };
	const emptyBytes = encoder.encode(`${JSON.stringify(manifest)}\n`).byteLength;
	return { ...manifest, metadata: { ...manifest.metadata, icon: "a".repeat(bytes - emptyBytes) } };
};

const noiseBytes = (size: number, seed: number) => {
	const bytes = new Uint8Array(size);
	let state = seed;
	for (let index = 0; index < bytes.length; index += 1) {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;
		bytes[index] = state & 0xff;
	}
	return bytes;
};

const artifactFile = (artifact: PluginClientArtifact, name: string) => {
	const file = artifact.files.find((candidate) => candidate.name === name);
	if (file === undefined) {
		throw new Error(`Missing test artifact file: ${name}`);
	}
	return file;
};

const writeArchiveInTimezone = (timezone: string) => {
	const entry = new URL("./index.ts", import.meta.url).href;
	const serialized = JSON.stringify({
		catalogs,
		manifest: scriptFixture.manifest,
		compiledScripts: scriptFixture.compiledScripts,
	});
	const sourceText = JSON.stringify(manifestSource);
	const script = `import { writePluginArchive } from ${JSON.stringify(entry)}; process.stdout.write(writePluginArchive({ ryotRelease: ${JSON.stringify(release)}, source: { "manifest/plugin.ts": new TextEncoder().encode(${sourceText}) }, cache: ${serialized} }));`;
	const result = Bun.spawnSync([process.execPath, "--eval", script], {
		stderr: "pipe",
		stdout: "pipe",
		env: { ...process.env, TZ: timezone },
	});
	expect(new TextDecoder().decode(result.stderr)).toBe("");
	expect(result.exitCode).toBe(0);
	return result.stdout;
};

const zip = (entries: ReadonlyArray<readonly [string, Uint8Array]>) => {
	const chunks: Uint8Array[] = [];
	const zipper = new Zip((error, chunk) => {
		if (error !== null) {
			throw new Error(error.message, { cause: error });
		} else {
			chunks.push(chunk.slice());
		}
	});
	for (const [path, bytes] of entries) {
		const file = new ZipDeflate(path, { level: 6 });
		zipper.add(file);
		file.push(bytes, true);
	}
	zipper.end();
	const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
	const output = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		output.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return output;
};

const record = (value: unknown) => encoder.encode(JSON.stringify(value));

/** An archive of the fixture source whose cache holds `entries`, named relative to `cache/`. */
const archive = (entries: ReadonlyArray<readonly [string, Uint8Array]>, ryotRelease = release) =>
	zip([
		["plugin.json", record({ ryotRelease })],
		...Object.entries(source).map(([path, bytes]) => [`source/${path}`, bytes] as const),
		["cache/source.json", record({ sourceHash })],
		...entries.map(([path, bytes]) => [`cache/${path}`, bytes] as const),
	]);

const builtBy = (pluginRecord: unknown, manifest: unknown) =>
	zip([
		["plugin.json", record(pluginRecord)],
		["source/manifest/plugin.ts", manifestSourceBytes],
		["cache/source.json", record({ sourceHash })],
		["cache/manifest.json", record(manifest)],
		["cache/messages/en.json", rawCatalog[1]],
	]);

const cached = (cache: PluginArchivePackageInput): PluginArchiveInput => ({
	cache,
	source,
	ryotRelease: cache.manifest.ryotRelease,
});

/** The cache entries of an archive, named relative to `cache/`, without its source record. */
const cacheEntries = (bytes: Uint8Array) =>
	Object.fromEntries(
		Object.entries(unzipSync(bytes))
			.filter(([path]) => path.startsWith("cache/") && path !== "cache/source.json")
			.map(([path, contents]) => [path.slice("cache/".length), contents] as const),
	);

const readCache = (input: Uint8Array | AsyncIterable<Uint8Array>) =>
	readPluginArchive(input, serverRelease).pipe(
		Effect.flatMap(({ cache }) =>
			cache === undefined
				? Effect.die(new Error("The archive has no cache"))
				: Effect.succeed(cache),
		),
	);

const expectReason = (bytes: Uint8Array, reason: PluginArchiveErrorReason) =>
	Effect.runPromise(
		Effect.flip(readPluginArchive(bytes, serverRelease)).pipe(
			Effect.map((error) => {
				expect(error).toMatchObject({ reason });
			}),
		),
	);

const expectArchiveWriteReason = (input: PluginArchiveInput, reason: PluginArchiveErrorReason) => {
	let error: unknown;
	try {
		writePluginArchive(input);
	} catch (caught) {
		error = caught;
	}
	expect(error).toMatchObject({ reason, _tag: "PluginArchiveError" });
};

const expectWriteReason = (cache: PluginArchivePackageInput, reason: PluginArchiveErrorReason) =>
	expectArchiveWriteReason(cached(cache), reason);

const mutateHeaders = (
	input: Uint8Array,
	local: (view: DataView, offset: number) => void,
	central: (view: DataView, offset: number) => void,
) => {
	const bytes = input.slice();
	const view = new DataView(bytes.buffer);
	for (let offset = 0; offset <= bytes.byteLength - 4; offset += 1) {
		const signature = view.getUint32(offset, true);
		if (signature === 0x04034b50) {
			local(view, offset);
		}
		if (signature === 0x02014b50) {
			central(view, offset);
		}
	}
	return bytes;
};

describe("plugin archive", () => {
	it.live(
		"rejects stale client declarations for the same package despite an intact artifact hash",
		() =>
			Effect.gen(function* () {
				const { client, ...withoutClient } = fixture.manifest;
				const manifests = [
					withoutClient,
					{ ...fixture.manifest, client: { ...client, entities: {} } },
					{
						...fixture.manifest,
						client: {
							...client,
							exports: {
								card: {
									entry: "client/card.tsx",
									kind: "component" as const,
									automaticEntityPresentations: false,
								},
							},
						},
					},
				];
				for (const manifest of manifests) {
					const manifestJson = yield* Schema.encodeEffect(Schema.fromJsonString(PluginManifest))(
						manifest,
					);
					expectWriteReason(
						{ manifest, catalogs, compiledClient: compiledClientFixture },
						"compiled-client-invalid",
					);
					yield* Effect.promise(() =>
						expectReason(
							archive([
								["manifest.json", encoder.encode(manifestJson)],
								["compiled-client/metadata.json", compiledClientMetadata(compiledClientFixture)],
								...compiledClientFixture.files.map(
									({ name, contents }) => [`compiled-client/files/${name}`, contents] as const,
								),
							]),
							"compiled-client-invalid",
						),
					);
				}
			}),
		testTimeout,
	);
	it.live(
		"rejects mismatched manifest/client identities and tampered client hashes",
		() =>
			Effect.gen(function* () {
				const otherPackageId = PluginPackageId.make("test/other");
				for (const compiledClient of [
					{ ...compiledClientFixture, packageId: otherPackageId },
					{ ...compiledClientFixture, hash: "wrong-hash" },
					{
						...compiledClientFixture,
						files: compiledClientFixture.files.map((file) =>
							file.name === "plugin.js"
								? { ...file, contents: encoder.encode("export const changed = true;") }
								: file,
						),
					},
				]) {
					expectWriteReason({ ...fixture, compiledClient }, "compiled-client-invalid");
					yield* Effect.promise(() =>
						expectReason(
							archive([
								["manifest.json", rawManifest],
								["compiled-client/metadata.json", compiledClientMetadata(compiledClient)],
								...compiledClient.files.map(
									({ name, contents }) => [`compiled-client/files/${name}`, contents] as const,
								),
							]),
							"compiled-client-invalid",
						),
					);
				}
			}),
		testTimeout,
	);
	it("writes byte-identical deterministic archives in canonical order", () => {
		const first = writePluginArchive(cached(fixture));
		const second = writePluginArchive(cached({ catalogs, manifest: fixture.manifest }));
		expect(first).toEqual(second);
		const entries = unzipSync(first);
		expect(Object.keys(entries)).toEqual([
			"plugin.json",
			"source/manifest/plugin.ts",
			"cache/source.json",
			"cache/manifest.json",
			"cache/messages/en.json",
		]);
		expect(new TextDecoder().decode(entries["plugin.json"])).toBe(`{"ryotRelease":"${release}"}\n`);
		expect(new TextDecoder().decode(entries["cache/source.json"])).toBe(
			`{"sourceHash":"${sourceHash}"}\n`,
		);
		const files = cacheEntries(first);
		expect(files["manifest.json"]?.byteLength).toBeLessThan(rawManifest.byteLength);
		expect(new TextDecoder().decode(files["manifest.json"])).toBe(
			`${JSON.stringify(fixture.manifest)}\n`,
		);
	});

	it.live(
		"round trips deterministic compiled sandbox scripts and canonical metadata",
		() =>
			Effect.gen(function* () {
				const first = writePluginArchive(cached(scriptFixture));
				const second = writePluginArchive(
					cached({ ...scriptFixture, compiledScripts: scriptFixture.compiledScripts.toReversed() }),
				);
				expect(first).toEqual(second);

				const entries = cacheEntries(first);
				expect(Object.keys(entries)).toEqual([
					"manifest.json",
					`compiled-backend/files/${scriptJavascriptHash}.js`,
					"compiled-backend/metadata.json",
					"messages/en.json",
				]);
				expect(entries[`compiled-backend/files/${scriptJavascriptHash}.js`]).toEqual(
					scriptJavascriptBytes,
				);
				expect(entries["compiled-backend/metadata.json"]).toEqual(scriptArchiveMetadata);
				expect(
					yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(
						new TextDecoder().decode(entries["compiled-backend/metadata.json"]),
					),
				).toEqual({ scripts: [{ entry: scriptEntry, hash: scriptJavascriptHash }] });

				const result = yield* readCache(first);
				expect(result.compiledScripts).toEqual(scriptFixture.compiledScripts);
			}),
		testTimeout,
	);

	it.live(
		"keeps a compiled JavaScript BOM in the archive and decoded script",
		() =>
			Effect.gen(function* () {
				const javascript = `\ufeff${scriptJavascript}`;
				const bytes = encoder.encode(javascript);
				const result = writePluginArchive(
					cached({ ...scriptFixture, compiledScripts: [{ ...compiledScriptFixture, javascript }] }),
				);
				expect(cacheEntries(result)[`compiled-backend/files/${sha256Hex(bytes)}.js`]).toEqual(
					bytes,
				);
				expect((yield* readCache(result)).compiledScripts[0]?.javascript).toBe(javascript);
			}),
		testTimeout,
	);

	it("rejects invalid UTF-8 in compiled JavaScript despite a matching byte hash", () => {
		const bytes = new Uint8Array([0xff]);
		const hash = sha256Hex(bytes);
		const metadata = encoder.encode(
			`${JSON.stringify({ scripts: [{ hash, entry: scriptEntry }] })}\n`,
		);
		return expectReason(
			archive([
				["manifest.json", scriptRawManifest],
				["compiled-backend/metadata.json", metadata],
				[`compiled-backend/files/${hash}.js`, bytes],
			]),
			"compiled-script-invalid",
		);
	});

	it("includes the BOM in the compiled script hash", () => {
		const hash = sha256Hex(encoder.encode(`\ufeff${scriptJavascript}`));
		return expectReason(
			archive([
				["manifest.json", scriptRawManifest],
				[
					"compiled-backend/metadata.json",
					encoder.encode(JSON.stringify({ scripts: [{ hash, entry: scriptEntry }] })),
				],
				[`compiled-backend/files/${hash}.js`, scriptJavascriptBytes],
			]),
			"compiled-script-invalid",
		);
	});

	it.live(
		"preserves a compiled client JavaScript BOM",
		() =>
			Effect.gen(function* () {
				const contents = encoder.encode("\ufeffexport const plugin = true;\n");
				const compiledClient = clientFixture(
					compiledClientFixture.files.map((file) =>
						file.name === "plugin.js" ? { ...file, contents } : file,
					),
				);
				const bytes = writePluginArchive(cached({ ...fixture, compiledClient }));
				expect(cacheEntries(bytes)["compiled-client/files/plugin.js"]).toEqual(contents);
				expect(
					artifactFile(
						(yield* readCache(bytes)).compiledClient ?? compiledClientFixture,
						"plugin.js",
					).contents,
				).toEqual(contents);
			}),
		testTimeout,
	);

	it.live(
		"sorts backend and shared script labels and deduplicates identical executable bytes",
		() =>
			Effect.gen(function* () {
				const entries = ["shared/main.sandbox.ts", "backend/a.sandbox.ts", "backend/B.sandbox.ts"];
				const pluginPackage = {
					catalogs,
					compiledScripts: entries.map((entry) => ({ ...compiledScriptFixture, entry })),
					manifest: {
						...scriptManifest,
						scripts: scriptManifest.scripts.flatMap((script) =>
							entries.map((entry, index) =>
								Object.assign({}, script, { entry, slug: `script-${index}` }),
							),
						),
					},
				};
				const bytes = writePluginArchive(cached(pluginPackage));
				expect(
					writePluginArchive(
						cached({
							...pluginPackage,
							compiledScripts: pluginPackage.compiledScripts.toReversed(),
						}),
					),
				).toEqual(bytes);
				expect(Object.keys(cacheEntries(bytes))).toEqual([
					"manifest.json",
					`compiled-backend/files/${scriptJavascriptHash}.js`,
					"compiled-backend/metadata.json",
					"messages/en.json",
				]);
				expect((yield* readCache(bytes)).compiledScripts.map(({ entry }) => entry)).toEqual([
					"backend/B.sandbox.ts",
					"backend/a.sandbox.ts",
					"shared/main.sandbox.ts",
				]);
			}),
		testTimeout,
	);

	test.each([
		"client/main.sandbox.ts",
		"backend/main.ts",
		"backend/main.test.sandbox.ts",
		"shared/main.sandbox.tsx",
	])("rejects unsupported compiled script label %s", (entry) =>
		expectWriteReason(
			{
				catalogs,
				compiledScripts: [{ ...compiledScriptFixture, entry }],
				manifest: {
					...scriptManifest,
					scripts: scriptManifest.scripts.map((script) => Object.assign({}, script, { entry })),
				},
			},
			"compiled-script-invalid",
		),
	);

	it.live(
		"requires every manifest script and rejects duplicate, extra, and missing outputs",
		() =>
			Effect.gen(function* () {
				expectWriteReason({ ...scriptFixture, compiledScripts: [] }, "compiled-script-invalid");
				expectWriteReason(
					{
						...scriptFixture,
						compiledScripts: [...scriptFixture.compiledScripts, ...scriptFixture.compiledScripts],
					},
					"compiled-script-invalid",
				);
				expectWriteReason(
					{
						...scriptFixture,
						compiledScripts: [{ ...compiledScriptFixture, entry: "backend/extra.sandbox.ts" }],
					},
					"compiled-script-invalid",
				);
				yield* Effect.promise(() =>
					expectReason(archive([["manifest.json", scriptRawManifest]]), "compiled-script-invalid"),
				);
			}),
		testTimeout,
	);

	it.live(
		"stores one module per provider operation and rejects any other provider module set",
		() =>
			Effect.gen(function* () {
				const providerEntry = "backend/providers/fixture/provider.sandbox.ts";
				const providerPackage: ArchiveInput = {
					...scriptFixture,
					compiledScripts: [
						compiledScriptFixture,
						{
							...compiledScriptFixture,
							operation: "search",
							entry: providerEntry,
							javascript: "search();\n",
						},
						{
							...compiledScriptFixture,
							entry: providerEntry,
							operation: "details",
							javascript: "details();\n",
						},
					],
					manifest: {
						...scriptManifest,
						entitySchemas: [
							{
								icon: "box",
								slug: "fixture",
								eventSchemas: [],
								name: { key: "test.fixture" },
								propertiesSchema: { fields: {} },
							},
						],
						providers: [
							{
								slug: "fixture.provider",
								name: { key: "test.fixture" },
								rootEntitySchemaSlug: "fixture",
								information: { source: "fixture" },
							},
						],
						scripts: [
							...scriptManifest.scripts,
							...scriptManifest.scripts.map((script) =>
								Object.assign({}, script, {
									kind: "provider",
									entry: providerEntry,
									slug: "fixture.provider",
									name: "fixture.provider",
									providerOperations: ["details", "search"],
								}),
							),
						],
					},
				};
				const read = yield* readCache(writePluginArchive(cached(providerPackage)));
				expect(read.compiledScripts.map(({ entry, operation }) => [entry, operation])).toEqual([
					[scriptEntry, undefined],
					[providerEntry, "details"],
					[providerEntry, "search"],
				]);
				for (const compiledScripts of [
					providerPackage.compiledScripts.slice(0, 2),
					[compiledScriptFixture, { ...compiledScriptFixture, entry: providerEntry }],
					[
						...providerPackage.compiledScripts,
						{ ...compiledScriptFixture, entry: providerEntry, operation: "assets" as const },
					],
				]) {
					expectWriteReason({ ...providerPackage, compiledScripts }, "compiled-script-invalid");
				}
			}),
		testTimeout,
	);

	it("rejects non-canonical entries and invalid UTF-8 JavaScript", () => {
		expectWriteReason(
			{
				...scriptFixture,
				compiledScripts: [{ ...compiledScriptFixture, entry: "backend/../main.sandbox.ts" }],
			},
			"path-noncanonical",
		);
		expectWriteReason(
			{ ...scriptFixture, compiledScripts: [{ ...compiledScriptFixture, javascript: "\ud800" }] },
			"compiled-script-invalid",
		);
	});

	it("rejects compiled JavaScript over its per-file bound", () =>
		expectWriteReason(
			{
				...scriptFixture,
				compiledScripts: [
					{
						...compiledScriptFixture,
						javascript: "a".repeat(PLUGIN_ARCHIVE_LIMITS.maxCompiledBackendJavascriptBytes + 1),
					},
				],
			},
			"compiled-script-bytes-exceeded",
		));

	it("rejects compiled script metadata whose JavaScript hash was tampered", () => {
		const tamperedJavascript = encoder.encode(scriptJavascript.replace("fixture", "tampered"));
		return expectReason(
			archive([
				["manifest.json", scriptRawManifest],
				["compiled-backend/metadata.json", scriptArchiveMetadata],
				[`compiled-backend/files/${scriptJavascriptHash}.js`, tamperedJavascript],
			]),
			"compiled-script-invalid",
		);
	});

	it.live(
		"writes and reads deterministic compiled client entries with canonical metadata",
		() =>
			Effect.gen(function* () {
				const compiledClient = { ...compiledClientFixture, files: compiledClientFixture.files };
				const first = writePluginArchive(cached({ ...fixture, compiledClient }));
				const second = writePluginArchive(
					cached({
						...fixture,
						compiledClient: { ...compiledClient, files: compiledClient.files.toReversed() },
					}),
				);
				expect(first).toEqual(second);

				const entries = cacheEntries(first);
				expect(Object.keys(entries)).toEqual([
					"manifest.json",
					"compiled-client/files/assets/icon.svg",
					"compiled-client/files/index.html",
					"compiled-client/files/plugin.js",
					"compiled-client/metadata.json",
					"messages/en.json",
				]);
				expect(
					yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(
						new TextDecoder().decode(entries["compiled-client/metadata.json"]),
					),
				).toEqual({
					packageId,
					hash: compiledClient.hash,
					imports: compiledClient.imports,
					clientDeclarationHash: compiledClient.clientDeclarationHash,
					files: [
						{ staticImports: [], name: "assets/icon.svg", contentType: "image/svg+xml" },
						{ staticImports: [], name: "index.html", contentType: "text/html; charset=utf-8" },
						{
							name: "plugin.js",
							staticImports: ["react"],
							contentType: "text/javascript; charset=utf-8",
						},
					],
				});
				expect(entries["compiled-client/files/assets/icon.svg"]).toEqual(
					new Uint8Array([0xff, 0x00, 0x7f]),
				);

				const result = yield* readCache(first);
				expect(result.compiledClient).toEqual({
					...compiledClient,
					files: compiledClient.files
						.slice()
						.sort((left, right) => compareNames(left.name, right.name)),
				});
			}),
		testTimeout,
	);

	it.live(
		"round trips binary audio/mpeg client assets",
		() =>
			Effect.gen(function* () {
				const contents = new Uint8Array([0xff, 0x00, 0x49, 0x44, 0x33, 0x80]);
				const audio = clientFixture([
					{ contents, staticImports: [], contentType: "audio/mpeg", name: "assets/add-set.mp3" },
				]);
				const bytes = writePluginArchive(cached({ ...fixture, compiledClient: audio }));
				const entries = cacheEntries(bytes);
				const result = yield* readCache(bytes);

				expect(entries["compiled-client/files/assets/add-set.mp3"]).toEqual(contents);
				expect(result.compiledClient?.files).toEqual(audio.files);
			}),
		testTimeout,
	);

	it.live("round trips byte-identical archives across processes and timezones", () =>
		Effect.gen(function* () {
			const utc = writeArchiveInTimezone("UTC");
			expect(writeArchiveInTimezone("America/Los_Angeles")).toEqual(utc);
			expect(writeArchiveInTimezone("Asia/Kolkata")).toEqual(utc);
			expect(new Uint8Array(utc)).toEqual(writePluginArchive(cached(scriptFixture)));
			const result = yield* readCache(utc);
			expect(result.manifest).toEqual(scriptFixture.manifest);
			expect(result.compiledScripts).toEqual(scriptFixture.compiledScripts);
		}),
	);

	it("orders compiled client paths by code units", () => {
		const names = ["a.svg", "B.svg", "_x.svg", "index.html"];
		const bytes = writePluginArchive(
			cached({
				...fixture,
				compiledClient: clientFixture(
					names.map((name) => ({
						name,
						staticImports: [],
						contents: new Uint8Array(0),
						contentType: name.endsWith(".html") ? "text/html; charset=utf-8" : "image/svg+xml",
					})),
				),
			}),
		);
		expect(Object.keys(cacheEntries(bytes))).toEqual([
			"manifest.json",
			"compiled-client/files/B.svg",
			"compiled-client/files/_x.svg",
			"compiled-client/files/a.svg",
			"compiled-client/files/index.html",
			"compiled-client/metadata.json",
			"messages/en.json",
		]);
	});

	it.live(
		"streams exact compiled scripts and client asset bytes",
		() =>
			Effect.gen(function* () {
				const pluginPackage = { ...scriptFixture, compiledClient: compiledClientFixture };
				const pluginBytes = writePluginArchive(cached(pluginPackage));
				const chunks: AsyncIterable<Uint8Array> = {
					[Symbol.asyncIterator]() {
						let offset = 0;
						return {
							next: (): Promise<IteratorResult<Uint8Array>> => {
								if (offset >= pluginBytes.byteLength) {
									return Promise.resolve(
										Object.assign({ done: true as const }, { value: undefined }),
									);
								}
								const value = pluginBytes.subarray(offset, offset + 7);
								offset += 7;
								return Promise.resolve(Object.assign({ done: false as const }, { value }));
							},
						};
					},
				};
				const result = yield* readCache(chunks);
				expect(result.manifest).toEqual(scriptFixture.manifest);
				expect(result.compiledScripts).toEqual(scriptFixture.compiledScripts);
				expect(result.compiledClient?.files).toEqual(
					compiledClientFixture.files
						.slice()
						.sort((left, right) => compareNames(left.name, right.name)),
				);
				const rewrittenEntries = unzipSync(writePluginArchive(cached(result)));
				for (const [path, bytes] of Object.entries(unzipSync(pluginBytes))) {
					if (path !== "cache/manifest.json") {
						expect(rewrittenEntries[path]).toEqual(bytes);
					}
				}
			}),
		testTimeout,
	);

	it("maps a failed external async iterable to the archive error", () => {
		let first = true;
		const input: AsyncIterable<Uint8Array> = {
			// The input models a Promise-based transport failing after its first chunk.
			[Symbol.asyncIterator]() {
				return {
					next: (): Promise<IteratorResult<Uint8Array>> => {
						if (first) {
							first = false;
							return Promise.resolve({ done: false, value: rawManifest });
						}
						return Promise.reject(new Error("transport closed"));
					},
				};
			},
		};
		return Effect.runPromise(
			Effect.gen(function* () {
				const error = yield* Effect.flip(readPluginArchive(input, serverRelease));
				expect(error).toMatchObject({ reason: "malformed-zip" });
			}),
		);
	});

	it.live(
		"returns a boundary archive accepted by its reader",
		() =>
			Effect.gen(function* () {
				const path = pathAtBytes(PLUGIN_ARCHIVE_LIMITS.maxPathBytes);
				const bytes = new Uint8Array(PLUGIN_ARCHIVE_LIMITS.maxCompiledClientBytes);
				const pluginBytes = writePluginArchive(
					cached({
						catalogs,
						manifest: fixture.manifest,
						compiledClient: clientFixture([
							{
								contents: bytes,
								staticImports: [],
								contentType: "image/svg+xml",
								name: path.slice("compiled-client/files/".length),
							},
						]),
					}),
				);
				const result = yield* readCache(pluginBytes);

				expect(sha256Hex(result.compiledClient?.files[0]?.contents ?? new Uint8Array(0))).toBe(
					sha256Hex(bytes),
				);
			}),
		testTimeout,
	);

	it("rejects a writer path one byte over the limit", () =>
		expectWriteReason(
			{
				catalogs,
				manifest: fixture.manifest,
				compiledClient: {
					...compiledClientFixture,
					files: [
						{
							staticImports: [],
							contents: new Uint8Array(0),
							contentType: "image/svg+xml",
							name: pathAtBytes(PLUGIN_ARCHIVE_LIMITS.maxPathBytes + 1).slice(
								"compiled-client/files/".length,
							),
						},
					],
				},
			},
			"path-bytes-exceeded",
		));

	it.live("accepts and round trips a compact manifest exactly at the byte limit", () =>
		Effect.gen(function* () {
			const manifest = manifestWithBytes(PLUGIN_ARCHIVE_LIMITS.maxManifestBytes);
			const bytes = writePluginArchive(cached({ catalogs, manifest }));
			expect(cacheEntries(bytes)["manifest.json"]?.byteLength).toBe(
				PLUGIN_ARCHIVE_LIMITS.maxManifestBytes,
			);
			expect((yield* readCache(bytes)).manifest).toEqual(manifest);
		}),
	);

	it.live("reads indented JSON manifests with surrounding whitespace", () =>
		Effect.gen(function* () {
			const bytes = archive([
				["manifest.json", encoder.encode(` \r\n\t${new TextDecoder().decode(rawManifest)} \r\n`)],
				rawCatalog,
			]);
			expect((yield* readCache(bytes)).manifest).toEqual(fixture.manifest);
		}),
	);

	describe("the release that built the archive", () => {
		it.live("accepts an earlier release of the same major", () =>
			Effect.gen(function* () {
				for (const ryotRelease of ["11.0.0", "11.2.0", "11.2.0-beta.1"]) {
					const manifest = { ...fixture.manifest, ryotRelease };
					const read = yield* readPluginArchive(builtBy({ ryotRelease }, manifest), serverRelease);
					expect(read.ryotRelease).toBe(ryotRelease);
					expect(read.cache?.manifest).toEqual(manifest);
					expect(read.cache?.recordedManifest).toEqual(manifest);
				}
			}),
		);

		it.live("reads a checkout build only on a server running as a checkout", () =>
			Effect.gen(function* () {
				const manifest = { ...fixture.manifest, ryotRelease: WORKSPACE_VERSION };
				const bytes = builtBy({ ryotRelease: WORKSPACE_VERSION }, manifest);
				expect((yield* readPluginArchive(bytes, WORKSPACE_VERSION)).cache?.manifest).toEqual(
					manifest,
				);
				expect(yield* Effect.flip(readPluginArchive(bytes, serverRelease))).toMatchObject({
					reason: "rebuild-required",
				});
			}),
		);

		it.live("names the release a newer archive needs before reading the rest of it", () =>
			Effect.gen(function* () {
				const error = yield* Effect.flip(
					readPluginArchive(
						builtBy(
							{ addedLater: true, ryotRelease: "11.3.0" },
							{ ...fixture.manifest, addedLater: true, ryotRelease: "11.3.0" },
						),
						serverRelease,
					),
				);
				expect(error).toEqual(new PluginArchiveRyotUpgradeRequired({ release: "11.3.0" }));
			}),
		);

		it.live("asks for a rebuild of an earlier major or an archive that records no release", () =>
			Effect.gen(function* () {
				for (const pluginRecord of [{ ryotRelease: "10.6.3" }, {}]) {
					const error = yield* Effect.flip(
						readPluginArchive(builtBy(pluginRecord, fixture.manifest), serverRelease),
					);
					expect(error).toMatchObject({ reason: "rebuild-required" });
				}
			}),
		);

		it("rejects a cache that a different release built", () =>
			expectReason(builtBy({ ryotRelease: "11.0.0" }, fixture.manifest), "cache-invalid"));
	});

	it("rejects a writer manifest one byte over the limit", () =>
		expectWriteReason(
			{ catalogs, manifest: manifestWithBytes(PLUGIN_ARCHIVE_LIMITS.maxManifestBytes + 1) },
			"manifest-bytes-exceeded",
		));

	test.each([Number.NaN, Infinity, -Infinity])(
		"rejects a serialized invalid manifest number %s",
		(requests) =>
			expectWriteReason(
				{
					catalogs,
					manifest: {
						...fixture.manifest,
						httpRateLimits: [
							{ requests, key: "fixture", intervalMs: 1_000, origins: ["https://example.com"] },
						],
					},
				},
				"manifest-invalid",
			),
	);

	it("validates compiled artifacts against the exact serialized manifest", () => {
		const manifest = { ...scriptManifest, toJSON: () => fixture.manifest };
		expectWriteReason({ ...scriptFixture, manifest }, "compiled-script-invalid");
	});

	test.each([
		"backend/main.sandbox.ts",
		"backend/a.ts",
		"shared/a.ts",
		"shared/main.sandbox.ts",
		"client/home.tsx",
		"client/styles.css",
		"client/logo.svg",
		"client/data.wasm",
		"backend/data.json",
		"backend/ignored.test.ts",
		"shared/unsupported.tsx",
		"shared/ignored.test.ts",
		"client/unsupported.js",
		"client/ignored.test.tsx",
	])("rejects raw source and asset entry %s", (path) =>
		expectReason(
			archive([
				["manifest.json", rawManifest],
				[path, new Uint8Array([0xff])],
			]),
			"unexpected-entry",
		),
	);

	it.live(
		"rejects a compiled client with a non-canonical file path",
		() =>
			Effect.gen(function* () {
				const file = artifactFile(compiledClientFixture, "plugin.js");
				const compiledClient = {
					...compiledClientFixture,
					files: [{ ...file, name: "../plugin.js" }],
				};
				expectWriteReason({ ...fixture, compiledClient }, "path-noncanonical");
				yield* Effect.promise(() =>
					expectReason(
						archive([
							["manifest.json", rawManifest],
							["compiled-client/metadata.json", compiledClientMetadata(compiledClient)],
							["compiled-client/files/../plugin.js", file.contents],
						]),
						"path-noncanonical",
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"rejects compiled client bytes over the artifact limit in the writer and reader",
		() =>
			Effect.gen(function* () {
				const contents = new Uint8Array(PLUGIN_ARCHIVE_LIMITS.maxCompiledClientBytes + 1);
				const file = {
					contents,
					staticImports: [],
					name: "index.html",
					contentType: "text/html; charset=utf-8",
				};
				const compiledClient = { ...compiledClientFixture, files: [file] };
				expectWriteReason({ ...fixture, compiledClient }, "compiled-client-bytes-exceeded");
				yield* Effect.promise(() =>
					expectReason(
						archive([
							["manifest.json", rawManifest],
							["compiled-client/metadata.json", compiledClientMetadata(compiledClient)],
							["compiled-client/files/index.html", contents],
						]),
						"compiled-client-bytes-exceeded",
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"rejects compiled client file counts over the artifact limit in the writer and reader",
		() =>
			Effect.gen(function* () {
				const files = Array.from(
					{ length: PLUGIN_ARCHIVE_LIMITS.maxCompiledClientFiles + 1 },
					(_, index) => ({
						staticImports: [],
						name: `assets/${index}.js`,
						contents: new Uint8Array(0),
						contentType: "text/javascript; charset=utf-8",
					}),
				);
				const compiledClient = { ...compiledClientFixture, files };
				expectWriteReason({ ...fixture, compiledClient }, "compiled-client-file-count-exceeded");
				yield* Effect.promise(() =>
					expectReason(
						archive([
							["manifest.json", rawManifest],
							["compiled-client/metadata.json", compiledClientMetadata(compiledClient)],
							...files.map(
								({ name, contents }) => [`compiled-client/files/${name}`, contents] as const,
							),
						]),
						"compiled-client-file-count-exceeded",
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"rejects incomplete and malformed compiled client metadata",
		() =>
			Effect.gen(function* () {
				yield* Effect.promise(() =>
					expectReason(
						archive([
							["manifest.json", rawManifest],
							["compiled-client/metadata.json", compiledClientMetadata(compiledClientFixture)],
							[
								"compiled-client/files/index.html",
								artifactFile(compiledClientFixture, "index.html").contents,
							],
						]),
						"compiled-client-invalid",
					),
				);
				yield* Effect.promise(() =>
					expectReason(
						archive([
							["manifest.json", rawManifest],
							["compiled-client/metadata.json", encoder.encode('{"format":"wrong"}')],
						]),
						"compiled-client-invalid",
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"rejects unsupported compiled client output content types",
		() =>
			Effect.gen(function* () {
				const originalFile = artifactFile(compiledClientFixture, "plugin.js");
				const file = {
					staticImports: [],
					name: originalFile.name,
					contents: originalFile.contents,
					contentType: "application/json",
				};
				const compiledClient = { ...compiledClientFixture, files: [file] };
				expectWriteReason({ ...fixture, compiledClient }, "compiled-client-invalid");
				yield* Effect.promise(() =>
					expectReason(
						archive([
							["manifest.json", rawManifest],
							["compiled-client/metadata.json", compiledClientMetadata(compiledClient)],
							["compiled-client/files/plugin.js", file.contents],
						]),
						"compiled-client-invalid",
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"rejects invalid UTF-8 compiled client JavaScript in writer and reader",
		() =>
			Effect.gen(function* () {
				const file = {
					...artifactFile(compiledClientFixture, "plugin.js"),
					contents: new Uint8Array([0xff]),
				};
				const compiledClient = { ...compiledClientFixture, files: [file] };
				expectWriteReason({ ...fixture, compiledClient }, "compiled-client-invalid");
				yield* Effect.promise(() =>
					expectReason(
						archive([
							["manifest.json", rawManifest],
							["compiled-client/metadata.json", compiledClientMetadata(compiledClient)],
							["compiled-client/files/plugin.js", file.contents],
						]),
						"compiled-client-invalid",
					),
				);
			}),
		testTimeout,
	);

	it("rejects the compressed byte limit", () =>
		expectReason(
			new Uint8Array(PLUGIN_ARCHIVE_LIMITS.maxCompressedBytes + 1),
			"compressed-bytes-exceeded",
		));

	it("rejects writer compressed output independently of all uncompressed limits", () => {
		const compiledScripts = Array.from(
			{
				length:
					PLUGIN_ARCHIVE_LIMITS.maxCompiledBackendBytes /
					PLUGIN_ARCHIVE_LIMITS.maxCompiledBackendJavascriptBytes,
			},
			(_, index) => ({
				entry: `backend/script-${index}.sandbox.ts`,
				javascript: new TextDecoder().decode(
					noiseBytes(PLUGIN_ARCHIVE_LIMITS.maxCompiledBackendJavascriptBytes, index + 1).map(
						(byte) => 32 + (byte % 95),
					),
				),
			}),
		);
		const manifest = {
			...scriptManifest,
			scripts: scriptManifest.scripts.flatMap((script) =>
				compiledScripts.map(({ entry }, index) => ({ ...script, entry, slug: `script-${index}` })),
			),
		};
		const compiledClient = clientFixture([
			{
				staticImports: [],
				name: "assets/noise.svg",
				contentType: "image/svg+xml",
				contents: noiseBytes(PLUGIN_ARCHIVE_LIMITS.maxCompiledClientBytes, 33),
			},
		]);
		expectWriteReason(
			{ manifest, catalogs, compiledClient, compiledScripts },
			"compressed-bytes-exceeded",
		);
	}, 120_000);

	it("rejects the entry count limit", () => {
		const entries: Array<readonly [string, Uint8Array]> = [["manifest.json", rawManifest]];
		for (let index = 0; index < PLUGIN_ARCHIVE_LIMITS.maxEntryCount; index += 1) {
			entries.push([
				`compiled-backend/files/${index.toString(16).padStart(64, "0")}.js`,
				new Uint8Array(0),
			]);
		}
		return expectReason(archive(entries), "entry-count-exceeded");
	});

	it("rejects the path byte limit", () =>
		expectReason(
			archive([
				["manifest.json", rawManifest],
				[pathAtBytes(PLUGIN_ARCHIVE_LIMITS.maxPathBytes + 1), new Uint8Array(0)],
			]),
			"path-bytes-exceeded",
		));

	it("rejects the manifest byte limit", () =>
		expectReason(
			archive([["manifest.json", new Uint8Array(PLUGIN_ARCHIVE_LIMITS.maxManifestBytes + 1)]]),
			"manifest-bytes-exceeded",
		));

	it("rejects the compiled backend byte limit while streaming", () =>
		expectReason(
			archive([
				["manifest.json", rawManifest],
				[
					`compiled-backend/files/${scriptJavascriptHash}.js`,
					new Uint8Array(PLUGIN_ARCHIVE_LIMITS.maxCompiledBackendJavascriptBytes + 1),
				],
			]),
			"compiled-script-bytes-exceeded",
		));

	test.each([
		[
			"compiled-backend/metadata.json",
			PLUGIN_ARCHIVE_LIMITS.maxCompiledBackendMetadataBytes,
			"compiled-script-metadata-bytes-exceeded",
		],
		[
			"compiled-client/metadata.json",
			PLUGIN_ARCHIVE_LIMITS.maxCompiledClientMetadataBytes,
			"compiled-client-metadata-bytes-exceeded",
		],
	] as const)("rejects oversized metadata %s while streaming", (path, limit, reason) =>
		expectReason(
			archive([
				["manifest.json", rawManifest],
				[path, new Uint8Array(limit + 1)],
			]),
			reason,
		),
	);

	it("rejects aggregate compiled backend bytes while streaming", () => {
		const entries: Array<readonly [string, Uint8Array]> = [["manifest.json", rawManifest]];
		for (let index = 0; index < 33; index++) {
			entries.push([
				`compiled-backend/files/${index.toString(16).padStart(64, "0")}.js`,
				new Uint8Array(PLUGIN_ARCHIVE_LIMITS.maxCompiledBackendJavascriptBytes),
			]);
		}
		return expectReason(archive(entries), "compiled-script-bytes-exceeded");
	});

	it("rejects the total uncompressed byte limit", () => {
		const entries: Array<readonly [string, Uint8Array]> = [
			["manifest.json", rawManifest],
			...metadataWithTotalBytes(
				PLUGIN_ARCHIVE_LIMITS.maxTotalUncompressedBytes - rawManifest.byteLength + 1,
			),
		];
		return expectReason(archive(entries), "total-uncompressed-bytes-exceeded");
	});

	test.each([
		[
			"directory-entry",
			[
				["manifest.json", rawManifest],
				["backend/", new Uint8Array(0)],
			],
		],
		[
			"unexpected-entry",
			[
				["manifest.json", rawManifest],
				["frontend/a.ts", new Uint8Array(0)],
			],
		],
		[
			"path-noncanonical",
			[
				["manifest.json", rawManifest],
				["backend\\a.ts", new Uint8Array(0)],
			],
		],
		["manifest-invalid", [["manifest.json", encoder.encode('{"ryotRelease":"11.1.0"}')]]],
	] as const)("rejects %s", (reason, entries) => expectReason(archive(entries), reason));

	it("rejects an archive without its record", () =>
		expectReason(zip([["source/manifest/plugin.ts", manifestSourceBytes]]), "missing-manifest"));

	it("rejects duplicate compiled entries", () =>
		expectReason(
			archive([
				["manifest.json", rawManifest],
				[`compiled-backend/files/${scriptJavascriptHash}.js`, new Uint8Array(0)],
				[`compiled-backend/files/${scriptJavascriptHash}.js`, new Uint8Array(0)],
			]),
			"duplicate-entry",
		));

	it("rejects duplicate records", () =>
		expectReason(
			zip([
				["plugin.json", record({ ryotRelease: release })],
				["plugin.json", record({ ryotRelease: release })],
				["source/manifest/plugin.ts", manifestSourceBytes],
			]),
			"duplicate-manifest",
		));

	it("rejects non-UTF-8 paths", () => {
		const bytes = mutateHeaders(
			archive([["manifest.json", rawManifest]]),
			(view, offset) => view.setUint8(offset + 30, 0xff),
			(view, offset) => view.setUint8(offset + 46, 0xff),
		);
		return expectReason(bytes, "path-non-utf8");
	});

	it("rejects encrypted entries", () => {
		const bytes = mutateHeaders(
			archive([["manifest.json", rawManifest]]),
			(view, offset) => view.setUint16(offset + 6, view.getUint16(offset + 6, true) | 1, true),
			(view, offset) => view.setUint16(offset + 8, view.getUint16(offset + 8, true) | 1, true),
		);
		return expectReason(bytes, "encrypted-entry");
	});

	it("rejects unsupported compression", () => {
		const bytes = mutateHeaders(
			archive([["manifest.json", rawManifest]]),
			(view, offset) => view.setUint16(offset + 8, 12, true),
			(view, offset) => view.setUint16(offset + 10, 12, true),
		);
		return expectReason(bytes, "unsupported-compression");
	});

	it("rejects malformed ZIP data", () =>
		expectReason(zipSync({ "plugin.json": rawManifest }).subarray(0, 20), "malformed-zip"));
});

const french = {
	"test.fixture": [{ type: 0, value: "Appareil" }],
} satisfies PluginArchivePackage["catalogs"][string];

const catalogEntry = (locale: string, catalog: unknown) =>
	[`messages/${locale}.json`, encoder.encode(JSON.stringify(catalog))] as const;

const catalogLocales = ["en", "fr", "de", "es", "it", "pt", "nl", "sv", "da", "fi", "nb"].concat(
	["pl", "cs", "sk", "sl", "hr", "hu", "ro", "bg", "el", "tr", "ru", "uk", "ja", "ko", "zh"],
	["ar", "he", "hi", "th", "vi", "id", "ms"],
);

const largeCatalog = (bytes: number): PluginArchivePackage["catalogs"][string] => ({
	"test.fixture": [{ type: 0, value: "a".repeat(bytes) }],
});

describe("plugin archive message catalogs", () => {
	it.live("round trips catalogs in locale order with deterministic bytes", () =>
		Effect.gen(function* () {
			const first = writePluginArchive(
				cached({ ...fixture, catalogs: { fr: french, en: catalogs.en } }),
			);
			const second = writePluginArchive(
				cached({ ...fixture, catalogs: { fr: french, en: catalogs.en } }),
			);
			expect(first).toEqual(second);
			expect(Object.keys(cacheEntries(first))).toEqual([
				"manifest.json",
				"messages/en.json",
				"messages/fr.json",
			]);
			expect((yield* readCache(first)).catalogs).toEqual({ fr: french, en: catalogs.en });
		}),
	);

	it("rejects a writer package without the source locale", () =>
		expectWriteReason({ ...fixture, catalogs: { fr: french } }, "messages-invalid"));

	it.live("rejects an archive without the source locale", () =>
		Effect.gen(function* () {
			yield* Effect.promise(() =>
				expectReason(archive([["manifest.json", rawManifest]]), "messages-invalid"),
			);
			yield* Effect.promise(() =>
				expectReason(
					archive([["manifest.json", rawManifest], catalogEntry("fr", french)]),
					"messages-invalid",
				),
			);
		}),
	);

	test.each(["messages/EN.json", "messages/en_US.json", "messages/en.txt", "messages/.json"])(
		"rejects the non-canonical catalog path %s",
		(path) =>
			expectReason(
				archive([["manifest.json", rawManifest], rawCatalog, [path, rawCatalog[1]]]),
				"messages-invalid",
			),
	);

	it("rejects a catalog that defines a kernel common message key", () =>
		expectWriteReason(
			{
				...fixture,
				catalogs: { en: { ...catalogs.en, "common.action.cancel": [{ type: 0, value: "x" }] } },
			},
			"messages-invalid",
		));

	it("rejects a writer catalog with a non-canonical locale", () =>
		expectWriteReason(
			{ ...fixture, catalogs: { ...catalogs, en_US: french } },
			"messages-invalid",
		));

	it.live("rejects undecodable catalogs", () =>
		Effect.gen(function* () {
			expectWriteReason(
				{ ...fixture, catalogs: { en: { "Not A Key": [{ type: 0, value: "x" }] } } },
				"messages-invalid",
			);
			yield* Effect.promise(() =>
				expectReason(
					archive([
						["manifest.json", rawManifest],
						["messages/en.json", encoder.encode("not json")],
					]),
					"messages-invalid",
				),
			);
			yield* Effect.promise(() =>
				expectReason(
					archive([
						["manifest.json", rawManifest],
						catalogEntry("en", { "test.fixture": [{ type: 9 }] }),
					]),
					"messages-invalid",
				),
			);
		}),
	);

	it.live("rejects more catalogs than the limit", () =>
		Effect.gen(function* () {
			expect(catalogLocales).toHaveLength(PLUGIN_ARCHIVE_LIMITS.maxMessageCatalogs + 1);
			expectWriteReason(
				{
					...fixture,
					catalogs: Object.fromEntries(catalogLocales.map((locale) => [locale, catalogs.en])),
				},
				"messages-count-exceeded",
			);
			yield* Effect.promise(() =>
				expectReason(
					archive([
						["manifest.json", rawManifest],
						...catalogLocales.map((locale) => catalogEntry(locale, catalogs.en)),
					]),
					"messages-count-exceeded",
				),
			);
		}),
	);

	it.live(
		"rejects catalogs over the per-file and total byte limits",
		() =>
			Effect.gen(function* () {
				expectWriteReason(
					{
						...fixture,
						catalogs: { en: largeCatalog(PLUGIN_ARCHIVE_LIMITS.maxMessageCatalogBytes) },
					},
					"messages-bytes-exceeded",
				);
				yield* Effect.promise(() =>
					expectReason(
						archive([
							["manifest.json", rawManifest],
							[
								"messages/en.json",
								new Uint8Array(PLUGIN_ARCHIVE_LIMITS.maxMessageCatalogBytes + 1),
							],
						]),
						"messages-bytes-exceeded",
					),
				);
				const nearLimit = largeCatalog(PLUGIN_ARCHIVE_LIMITS.maxMessageCatalogBytes - 1024);
				const overTotal = catalogLocales.slice(
					0,
					PLUGIN_ARCHIVE_LIMITS.maxMessageCatalogsBytes /
						PLUGIN_ARCHIVE_LIMITS.maxMessageCatalogBytes +
						1,
				);
				expectWriteReason(
					{
						...fixture,
						catalogs: Object.fromEntries(overTotal.map((locale) => [locale, nearLimit])),
					},
					"messages-bytes-exceeded",
				);
				yield* Effect.promise(() =>
					expectReason(
						archive([
							["manifest.json", rawManifest],
							...overTotal.map((locale) => catalogEntry(locale, nearLimit)),
						]),
						"messages-bytes-exceeded",
					),
				);
			}),
		60_000,
	);
});

const sourceArchive = (entries: ReadonlyArray<readonly [string, Uint8Array]>) =>
	zip([["plugin.json", record({ ryotRelease: release })], ...entries]);

describe("plugin archive sources", () => {
	const tree = {
		...source,
		"backend/main.sandbox.ts": encoder.encode("export default 1;\n"),
		"shared/messages/en.json": encoder.encode('{"test.fixture":"Fixture"}\n'),
	};

	it.live("writes and reads a source-only archive in canonical order", () =>
		Effect.gen(function* () {
			const bytes = writePluginArchive({ source: tree, ryotRelease: release });
			expect(Object.keys(unzipSync(bytes))).toEqual([
				"plugin.json",
				"source/backend/main.sandbox.ts",
				"source/manifest/plugin.ts",
				"source/shared/messages/en.json",
			]);
			expect(yield* readPluginArchive(bytes, serverRelease)).toEqual({
				source: tree,
				ryotRelease: release,
				sourceHash: pluginSourceHash(tree),
			});
		}),
	);

	it.live("reads the cache with the source it was built from", () =>
		Effect.gen(function* () {
			const read = yield* readPluginArchive(
				writePluginArchive(cached(scriptFixture)),
				serverRelease,
			);
			expect(read.source).toEqual(source);
			expect(read.sourceHash).toBe(sourceHash);
			expect(read.cache?.compiledScripts).toEqual(scriptFixture.compiledScripts);
		}),
	);

	test.each(["backend/main.test.ts", "package.json", "shared/messages.generated.ts"])(
		"rejects the source path %s",
		(path) => {
			expectArchiveWriteReason(
				{ ryotRelease: release, source: { ...source, [path]: new Uint8Array(0) } },
				"source-invalid",
			);
			return expectReason(
				sourceArchive([
					["source/manifest/plugin.ts", manifestSourceBytes],
					[`source/${path}`, new Uint8Array(0)],
				]),
				"source-invalid",
			);
		},
	);

	it("rejects a source without its manifest entry", () => {
		expectArchiveWriteReason(
			{ ryotRelease: release, source: { "backend/main.sandbox.ts": new Uint8Array(0) } },
			"source-invalid",
		);
		return expectReason(
			sourceArchive([["source/backend/main.sandbox.ts", new Uint8Array(0)]]),
			"source-invalid",
		);
	});

	it("rejects a source file over its byte limit in the writer and reader", () => {
		const oversized = new Uint8Array(PLUGIN_SOURCE_LIMITS.maxFileBytes + 1);
		expectArchiveWriteReason(
			{ ryotRelease: release, source: { ...source, "shared/large.ts": oversized } },
			"source-bytes-exceeded",
		);
		return expectReason(
			sourceArchive([
				["source/manifest/plugin.ts", manifestSourceBytes],
				["source/shared/large.ts", oversized],
			]),
			"source-bytes-exceeded",
		);
	});

	it("rejects source files over the total byte limit while streaming", () => {
		const fileBytes = PLUGIN_SOURCE_LIMITS.maxFileBytes;
		const files = Array.from(
			{ length: PLUGIN_SOURCE_LIMITS.maxTotalBytes / fileBytes + 1 },
			(_, index) => [`source/shared/file-${index}.ts`, new Uint8Array(fileBytes)] as const,
		);
		return expectReason(
			sourceArchive([["source/manifest/plugin.ts", manifestSourceBytes], ...files]),
			"source-bytes-exceeded",
		);
	});

	it("rejects a cache built from a different source", () =>
		expectReason(
			zip([
				["plugin.json", record({ ryotRelease: release })],
				["source/manifest/plugin.ts", encoder.encode("export default { changed: true };\n")],
				["cache/source.json", record({ sourceHash })],
				["cache/manifest.json", rawManifest],
				["cache/messages/en.json", rawCatalog[1]],
			]),
			"cache-invalid",
		));

	test.each([
		["without its source record", ["cache/manifest.json", "cache/messages/en.json"]],
		["without its manifest", ["cache/source.json", "cache/messages/en.json"]],
	] as const)("rejects a cache %s", (_, paths) => {
		const cacheFiles: Record<string, Uint8Array> = {
			"cache/manifest.json": rawManifest,
			"cache/messages/en.json": rawCatalog[1],
			"cache/source.json": record({ sourceHash }),
		};
		return expectReason(
			sourceArchive([
				["source/manifest/plugin.ts", manifestSourceBytes],
				...paths.map((path) => [path, cacheFiles[path] ?? new Uint8Array(0)] as const),
			]),
			"cache-invalid",
		);
	});

	it("rejects writing a cache that records a different release", () =>
		expectArchiveWriteReason({ ...cached(fixture), ryotRelease: "11.0.0" }, "cache-invalid"));

	it.live("skips every cache entry without checking it when reading with ignoreCache", () =>
		Effect.gen(function* () {
			const valid = writePluginArchive(cached(fixture));
			const invalid = sourceArchive([
				["source/manifest/plugin.ts", manifestSourceBytes],
				["cache/source.json", record({ sourceHash: "0".repeat(64) })],
				["cache/compiled-backend/files/not-a-hash.js", encoder.encode("{")],
				["cache/unknown.bin", new Uint8Array([0xff])],
			]);
			for (const bytes of [valid, invalid]) {
				expect(yield* readPluginArchive(bytes, serverRelease, { ignoreCache: true })).toEqual({
					source,
					sourceHash,
					ryotRelease: release,
				});
			}
			expect(yield* Effect.flip(readPluginArchive(invalid, serverRelease))).toBeInstanceOf(
				PluginArchiveError,
			);
		}),
	);
});
