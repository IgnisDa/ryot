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

import type { PluginArchiveErrorReason, PluginArchivePackage } from "./index";
import {
	PLUGIN_ARCHIVE_LIMITS,
	PluginArchiveRyotUpgradeRequired,
	readPluginArchive,
	writePluginArchive,
} from "./index";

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

const fixture = {
	catalogs,
	compiledScripts: [],
	manifest: {
		hooks: [],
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
		ryotRelease: "11.1.0",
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
				title: "Fixture query",
				description: "List entities",
				document: {
					queries: {
						entities: {
							from: { alias: "entity", table: "entity" },
							output: {
								orderBy: [],
								type: "rows",
								pagination: { limit: 20, maxLimit: 100 },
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
	`compiled-client/files/${"a".repeat(bytes - encoder.encode("compiled-client/files/.svg").byteLength)}.svg`;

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
	const script = `import { writePluginArchive } from ${JSON.stringify(entry)}; process.stdout.write(writePluginArchive(${serialized}));`;
	const result = Bun.spawnSync([process.execPath, "--eval", script], {
		stderr: "pipe",
		stdout: "pipe",
		env: { ...process.env, TZ: timezone },
	});
	expect(new TextDecoder().decode(result.stderr)).toBe("");
	expect(result.exitCode).toBe(0);
	return result.stdout;
};

const archive = (entries: ReadonlyArray<readonly [string, Uint8Array]>) => {
	const chunks: Uint8Array[] = [];
	const zip = new Zip((error, chunk) => {
		if (error !== null) {
			throw new Error(error.message, { cause: error });
		} else {
			chunks.push(chunk.slice());
		}
	});
	for (const [path, bytes] of entries) {
		const file = new ZipDeflate(path, { level: 6 });
		zip.add(file);
		file.push(bytes, true);
	}
	zip.end();
	const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
	const output = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		output.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return output;
};

const builtBy = (manifest: unknown) =>
	archive([["manifest.json", encoder.encode(JSON.stringify(manifest))], rawCatalog]);

const expectReason = (bytes: Uint8Array, reason: PluginArchiveErrorReason) =>
	Effect.runPromise(
		Effect.flip(readPluginArchive(bytes, serverRelease)).pipe(
			Effect.map((error) => {
				expect(error).toMatchObject({ reason });
			}),
		),
	);

const expectWriteReason = (
	pluginPackage: Parameters<typeof writePluginArchive>[0],
	reason: PluginArchiveErrorReason,
) => {
	let error: unknown;
	try {
		writePluginArchive(pluginPackage);
	} catch (caught) {
		error = caught;
	}
	expect(error).toMatchObject({ reason, _tag: "PluginArchiveError" });
};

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
		const first = writePluginArchive(fixture);
		const second = writePluginArchive({ catalogs, manifest: fixture.manifest });
		expect(first).toEqual(second);
		const files = unzipSync(first);
		expect(Object.keys(files)).toEqual(["manifest.json", "messages/en.json"]);
		expect(files["manifest.json"]?.byteLength).toBeLessThan(rawManifest.byteLength);
		expect(new TextDecoder().decode(files["manifest.json"])).toBe(
			`${JSON.stringify(fixture.manifest)}\n`,
		);
	});

	it.live(
		"round trips deterministic compiled sandbox scripts and canonical metadata",
		() =>
			Effect.gen(function* () {
				const first = writePluginArchive(scriptFixture);
				const second = writePluginArchive({
					...scriptFixture,
					compiledScripts: scriptFixture.compiledScripts.toReversed(),
				});
				expect(first).toEqual(second);

				const entries = unzipSync(first);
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

				const result = yield* readPluginArchive(first, serverRelease);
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
				const result = writePluginArchive({
					...scriptFixture,
					compiledScripts: [{ ...compiledScriptFixture, javascript }],
				});
				expect(unzipSync(result)[`compiled-backend/files/${sha256Hex(bytes)}.js`]).toEqual(bytes);
				expect(
					(yield* readPluginArchive(result, serverRelease)).compiledScripts[0]?.javascript,
				).toBe(javascript);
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
				const bytes = writePluginArchive({ ...fixture, compiledClient });
				expect(unzipSync(bytes)["compiled-client/files/plugin.js"]).toEqual(contents);
				expect(
					artifactFile(
						(yield* readPluginArchive(bytes, serverRelease)).compiledClient ??
							compiledClientFixture,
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
				const bytes = writePluginArchive(pluginPackage);
				expect(
					writePluginArchive({
						...pluginPackage,
						compiledScripts: pluginPackage.compiledScripts.toReversed(),
					}),
				).toEqual(bytes);
				expect(Object.keys(unzipSync(bytes))).toEqual([
					"manifest.json",
					`compiled-backend/files/${scriptJavascriptHash}.js`,
					"compiled-backend/metadata.json",
					"messages/en.json",
				]);
				expect(
					(yield* readPluginArchive(bytes, serverRelease)).compiledScripts.map(
						({ entry }) => entry,
					),
				).toEqual(["backend/B.sandbox.ts", "backend/a.sandbox.ts", "shared/main.sandbox.ts"]);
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
				const read = yield* readPluginArchive(writePluginArchive(providerPackage), serverRelease);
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
				const first = writePluginArchive({ ...fixture, compiledClient });
				const second = writePluginArchive({
					...fixture,
					compiledClient: { ...compiledClient, files: compiledClient.files.toReversed() },
				});
				expect(first).toEqual(second);

				const entries = unzipSync(first);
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

				const result = yield* readPluginArchive(first, serverRelease);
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
				const bytes = writePluginArchive({ ...fixture, compiledClient: audio });
				const entries = unzipSync(bytes);
				const result = yield* readPluginArchive(bytes, serverRelease);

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
			expect(new Uint8Array(utc)).toEqual(writePluginArchive(scriptFixture));
			const result = yield* readPluginArchive(utc, serverRelease);
			expect(result.manifest).toEqual(scriptFixture.manifest);
			expect(result.compiledScripts).toEqual(scriptFixture.compiledScripts);
		}),
	);

	it("orders compiled client paths by code units", () => {
		const names = ["a.svg", "B.svg", "_x.svg", "index.html"];
		const bytes = writePluginArchive({
			...fixture,
			compiledClient: clientFixture(
				names.map((name) => ({
					name,
					staticImports: [],
					contents: new Uint8Array(0),
					contentType: name.endsWith(".html") ? "text/html; charset=utf-8" : "image/svg+xml",
				})),
			),
		});
		expect(Object.keys(unzipSync(bytes))).toEqual([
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
				const pluginBytes = writePluginArchive(pluginPackage);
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
				const result = yield* readPluginArchive(chunks, serverRelease);
				expect(result.manifest).toEqual(scriptFixture.manifest);
				expect(result.compiledScripts).toEqual(scriptFixture.compiledScripts);
				expect(result.compiledClient?.files).toEqual(
					compiledClientFixture.files
						.slice()
						.sort((left, right) => compareNames(left.name, right.name)),
				);
				const rewrittenEntries = unzipSync(writePluginArchive(result));
				for (const [path, bytes] of Object.entries(unzipSync(pluginBytes))) {
					if (path !== "manifest.json") {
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
				const pluginBytes = writePluginArchive({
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
				});
				const result = yield* readPluginArchive(pluginBytes, serverRelease);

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
			const bytes = writePluginArchive({ catalogs, manifest });
			expect(unzipSync(bytes)["manifest.json"]?.byteLength).toBe(
				PLUGIN_ARCHIVE_LIMITS.maxManifestBytes,
			);
			expect((yield* readPluginArchive(bytes, serverRelease)).manifest).toEqual(manifest);
		}),
	);

	it.live("reads indented JSON manifests with surrounding whitespace", () =>
		Effect.gen(function* () {
			const bytes = archive([
				["manifest.json", encoder.encode(` \r\n\t${new TextDecoder().decode(rawManifest)} \r\n`)],
				rawCatalog,
			]);
			expect((yield* readPluginArchive(bytes, serverRelease)).manifest).toEqual(fixture.manifest);
		}),
	);

	describe("the release that built the archive", () => {
		it.live("accepts an earlier release of the same major", () =>
			Effect.gen(function* () {
				for (const ryotRelease of ["11.0.0", "11.2.0", "11.2.0-beta.1"]) {
					const manifest = { ...fixture.manifest, ryotRelease };
					const read = yield* readPluginArchive(builtBy(manifest), serverRelease);
					expect(read.manifest).toEqual(manifest);
					expect(read.recordedManifest).toEqual(manifest);
				}
			}),
		);

		it.live("reads a checkout build only on a server running as a checkout", () =>
			Effect.gen(function* () {
				const manifest = { ...fixture.manifest, ryotRelease: WORKSPACE_VERSION };
				expect((yield* readPluginArchive(builtBy(manifest), WORKSPACE_VERSION)).manifest).toEqual(
					manifest,
				);
				expect(
					yield* Effect.flip(readPluginArchive(builtBy(manifest), serverRelease)),
				).toMatchObject({ reason: "rebuild-required" });
			}),
		);

		it.live("names the release a newer archive needs before reading its manifest", () =>
			Effect.gen(function* () {
				const error = yield* Effect.flip(
					readPluginArchive(
						builtBy({ ...fixture.manifest, addedLater: true, ryotRelease: "11.3.0" }),
						serverRelease,
					),
				);
				expect(error).toEqual(new PluginArchiveRyotUpgradeRequired({ release: "11.3.0" }));
			}),
		);

		it.live("asks for a rebuild of an earlier major or an archive that records no release", () =>
			Effect.gen(function* () {
				const { ryotRelease: _ryotRelease, ...unrecorded } = fixture.manifest;
				for (const manifest of [{ ...fixture.manifest, ryotRelease: "10.6.3" }, unrecorded]) {
					const error = yield* Effect.flip(readPluginArchive(builtBy(manifest), serverRelease));
					expect(error).toMatchObject({ reason: "rebuild-required" });
				}
			}),
		);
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
		["missing-manifest", []],
		["manifest-invalid", [["manifest.json", encoder.encode('{"ryotRelease":"11.1.0"}')]]],
	] as const)("rejects %s", (reason, entries) => expectReason(archive(entries), reason));

	it("rejects duplicate compiled entries", () =>
		expectReason(
			archive([
				["manifest.json", rawManifest],
				[`compiled-backend/files/${scriptJavascriptHash}.js`, new Uint8Array(0)],
				[`compiled-backend/files/${scriptJavascriptHash}.js`, new Uint8Array(0)],
			]),
			"duplicate-entry",
		));

	it("rejects duplicate manifests", () =>
		expectReason(
			archive([
				["manifest.json", rawManifest],
				["manifest.json", rawManifest],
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
		expectReason(zipSync({ "manifest.json": rawManifest }).subarray(0, 20), "malformed-zip"));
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
			const first = writePluginArchive({ ...fixture, catalogs: { fr: french, en: catalogs.en } });
			const second = writePluginArchive({ ...fixture, catalogs: { fr: french, en: catalogs.en } });
			expect(first).toEqual(second);
			expect(Object.keys(unzipSync(first))).toEqual([
				"manifest.json",
				"messages/en.json",
				"messages/fr.json",
			]);
			expect((yield* readPluginArchive(first, serverRelease)).catalogs).toEqual({
				fr: french,
				en: catalogs.en,
			});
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
