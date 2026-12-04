import { expect } from "bun:test";

import type { PluginManifest } from "@ryot-app/contract/modules/plugins/manifest";
import { PluginRequestError } from "@ryot-app/contract/modules/plugins/schemas";
import {
	emptySandboxExecutionMetadata,
	fixtureManifest,
	manifestCatalogs,
} from "@ryot-app/contract/testing";
import {
	CLIENT_API_VERSION,
	CLIENT_ARTIFACT_FORMAT,
	CLIENT_BRIDGE_PROTOCOL_VERSION,
	CLIENT_COMPILER_VERSION,
	type PluginClientArtifact,
} from "@ryot-app/plugin-client-contract";
import { assert } from "@ryot-app/testing/assert";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { ManagedAssetReferenceRejected } from "#lib/domain/managed-asset-writes";
import { withCatalogs } from "#modules/plugins/source.test-support";

import {
	normalizePluginSource,
	pluginContentHash,
	storedPluginScripts,
	structurePluginFailure,
} from "./pipeline";
import type { PluginSource } from "./types";

const encoder = new TextEncoder();

it.effect(
	"rejects lossy compiled JavaScript before package identity is accepted",
	() =>
		Effect.gen(function* () {
			const manifest = fixtureManifest();
			const entry = manifest.scripts[0]?.entry;
			assert(entry);
			for (const javascript of ['export default "\ud800";', 'export default "\udfff";']) {
				const error = yield* normalizePluginSource(
					withCatalogs({ manifest, compiledScripts: [{ entry, format: 1, javascript }] }),
				).pipe(Effect.flip);
				expect(error.issues).toEqual([
					`Plugin compiled script JavaScript is not valid UTF-8: ${entry}`,
				]);
			}
		}),
	testTimeout,
);

it("stores asset inputs only on a provider's assets operation script", () => {
	expect(
		storedPluginScripts({
			...emptySandboxExecutionMetadata,
			slug: "record",
			name: "Record",
			kind: "provider",
			assetInputs: { record: ["externalId"] },
			providerOperations: ["details", "assets"],
			entry: "backend/providers/record/provider.sandbox.ts",
		}).map(({ slug, metadata }) => ({
			slug,
			assetInputs: "assetInputs" in metadata ? metadata.assetInputs : undefined,
		})),
	).toEqual([
		{ slug: "record.details", assetInputs: undefined },
		{ slug: "record.assets", assetInputs: { record: ["externalId"] } },
	]);
});

it("hashes compiled scripts in canonical entry order", () => {
	const manifest = fixtureManifest();
	const first = [
		{ format: 1, entry: "backend/z.ts", javascript: "export const z = 1;" },
		{ format: 1, entry: "backend/a.ts", javascript: "export const a = 1;" },
	];
	const reordered = first.toReversed();

	expect(pluginContentHash(manifest, manifestCatalogs(manifest), first)).toBe(
		pluginContentHash(manifest, manifestCatalogs(manifest), reordered),
	);
});

it("hashes manifest metadata, compiled JavaScript, entries, and format into package identity", () => {
	const manifest = fixtureManifest();
	const entry = manifest.scripts[0]?.entry;
	assert(entry);
	const script = { entry, format: 1, javascript: "export {};" };
	const scripts = [script];
	const contentHash = pluginContentHash(manifest, manifestCatalogs(manifest), scripts);

	expect(
		pluginContentHash(manifest, manifestCatalogs(manifest), [
			{ ...script, javascript: "export const value = 1;" },
		]),
	).not.toBe(contentHash);
	expect(
		pluginContentHash(manifest, manifestCatalogs(manifest), [
			{ ...script, entry: "backend/other.sandbox.ts" },
		]),
	).not.toBe(contentHash);
	expect(
		pluginContentHash(manifest, manifestCatalogs(manifest), [{ ...script, format: 2 }]),
	).not.toBe(contentHash);
	expect(
		pluginContentHash(
			{ ...manifest, metadata: { ...manifest.metadata, version: "changed" } },
			manifestCatalogs(manifest),
			scripts,
		),
	).not.toBe(contentHash);
});

it("hashes client artifact identity and file contents into package identity", () => {
	const manifest = fixtureManifest();
	const artifact: PluginClientArtifact = {
		imports: [],
		hash: "artifact-hash",
		format: CLIENT_ARTIFACT_FORMAT,
		apiVersion: CLIENT_API_VERSION,
		packageId: manifest.metadata.packageId,
		compilerVersion: CLIENT_COMPILER_VERSION,
		clientDeclarationHash: "client-declaration",
		bridgeVersion: CLIENT_BRIDGE_PROTOCOL_VERSION,
		files: [
			{
				name: "image.png",
				staticImports: [],
				contentType: "image/png",
				contents: new Uint8Array([0, 255, 1]),
			},
			{
				name: "plugin.js",
				staticImports: [],
				contents: encoder.encode("export {};"),
				contentType: "text/javascript; charset=utf-8",
			},
		],
	};
	const packageHash = pluginContentHash(manifest, manifestCatalogs(manifest), [], artifact);
	expect(
		pluginContentHash(manifest, manifestCatalogs(manifest), [], {
			...artifact,
			files: artifact.files.toReversed(),
		}),
	).toBe(packageHash);

	expect(
		pluginContentHash(manifest, manifestCatalogs(manifest), [], {
			...artifact,
			hash: "other-artifact",
		}),
	).not.toBe(packageHash);
	const firstArtifactFile = artifact.files[0];
	assert(firstArtifactFile);
	expect(
		pluginContentHash(manifest, manifestCatalogs(manifest), [], {
			...artifact,
			files: artifact.files.map((file) =>
				file.name === firstArtifactFile.name
					? { ...file, contents: new Uint8Array([0, 254, 1]) }
					: file,
			),
		}),
	).not.toBe(packageHash);
	expect(
		pluginContentHash(manifest, manifestCatalogs(manifest), [], {
			...artifact,
			files: artifact.files.map((file) =>
				Object.assign({}, file, { contentType: "application/octet-stream" }),
			),
		}),
	).not.toBe(packageHash);
});

it.effect(
	"requires compiled scripts to exactly match manifest entries",
	() =>
		Effect.gen(function* () {
			const manifest = fixtureManifest();
			const entry = manifest.scripts[0]?.entry;
			expect(entry).toBeDefined();
			if (!entry) {
				return;
			}
			const compiled = { entry, format: 1, javascript: "export {};" };
			for (const compiledScripts of [
				[],
				[compiled, compiled],
				[compiled, { ...compiled, entry: "backend/extra.sandbox.ts" }],
			]) {
				const error = yield* Effect.flip(
					normalizePluginSource(withCatalogs({ manifest, compiledScripts })),
				);
				expect(error.issues).toEqual([
					"Plugin compiled scripts must exactly match manifest script entries",
				]);
			}
		}),
	testTimeout,
);

it.effect(
	"accepts format 1 output when audited imports match canonical facts",
	() =>
		Effect.gen(function* () {
			const fixture = fixtureManifest();
			const script = fixture.scripts[0];
			assert(script);
			const entry = script.entry;
			const manifest = { ...fixture, scripts: [{ ...script, runtimeImports: ["effect"] }] };
			const normalized = yield* normalizePluginSource(
				withCatalogs({
					manifest,
					compiledScripts: [{ entry, format: 1, javascript: 'import "effect"; export {};' }],
				}),
			);
			expect(normalized.manifest.scripts[0]?.runtimeImports).toEqual(["effect"]);
		}),
	testTimeout,
);

it.effect(
	"rejects non-format-1, unknown, and nonliteral archive output",
	() =>
		Effect.gen(function* () {
			const manifest = fixtureManifest();
			const script = manifest.scripts[0];
			assert(script);
			for (const archive of [
				{ format: 2, javascript: "export {};" },
				{ format: 1, javascript: 'import "unknown"; export {};' },
				{ format: 1, javascript: "await import(specifier); export {};" },
			]) {
				const error = yield* normalizePluginSource(
					withCatalogs({ manifest, compiledScripts: [{ entry: script.entry, ...archive }] }),
				).pipe(Effect.flip);
				let expectedIssue = "non-literal dynamic import";
				if (archive.format !== 1) {
					expectedIssue = "Plugin compiled script is invalid";
				} else if (archive.javascript.includes("unknown")) {
					expectedIssue = "unapproved external import";
				}
				expect(error.issues[0]).toContain(expectedIssue);
			}
		}),
	testTimeout,
);

it.effect(
	"rejects forged and missing archive runtime import facts",
	() =>
		Effect.gen(function* () {
			const manifest = fixtureManifest();
			const script = manifest.scripts[0];
			assert(script);
			const forged = yield* normalizePluginSource(
				withCatalogs({
					manifest,
					compiledScripts: [
						{ format: 1, entry: script.entry, javascript: 'import "effect"; export {};' },
					],
				}),
			).pipe(Effect.flip);
			expect(forged.issues).toEqual([
				`Plugin compiled script runtime imports do not match its manifest: ${script.entry}`,
			]);

			const { runtimeImports, ...scriptWithoutRuntimeImports } = script;
			expect(runtimeImports).toEqual([]);
			const missing = yield* normalizePluginSource({
				catalogs: manifestCatalogs(manifest),
				manifest: { ...manifest, scripts: [scriptWithoutRuntimeImports] },
				compiledScripts: [{ format: 1, entry: script.entry, javascript: "export {};" }],
			}).pipe(Effect.flip);
			expect(missing.issues.join("\n")).toContain("runtimeImports");
		}),
	testTimeout,
);

it.effect(
	"rejects a package with no compiled script collection",
	() =>
		Effect.gen(function* () {
			const manifest = {
				...fixtureManifest(),
				hooks: [],
				scripts: [],
				entitySchemas: [],
				signalSchemas: [],
				relationshipSchemas: [],
			};
			const error = yield* Effect.flip(normalizePluginSource(withCatalogs({ manifest })));

			expect(error.issues).toEqual(["Plugin compiled scripts are missing"]);
		}),
	testTimeout,
);

it.effect(
	"validates integration and import schemas before normalizing a package",
	() =>
		Effect.gen(function* () {
			const fixture = fixtureManifest();
			const script = fixture.scripts[0];
			assert(script);
			const normalizeFixture = (manifest: PluginManifest) =>
				normalizePluginSource(
					withCatalogs({
						manifest,
						compiledScripts: [{ format: 1, entry: script.entry, javascript: "export {};" }],
					}),
				);
			const integrationProvider = {
				slug: "fixture",
				lot: "push" as const,
				name: { key: "test.fixture" },
				description: { key: "test.fixture-integration" },
				settingsSchema: { fields: {}, unknownKeys: "strict" as const },
			};
			const emptySettings = yield* Effect.flip(
				normalizeFixture({ ...fixture, integrationProviders: [integrationProvider] }),
			);
			expect(emptySettings.issues.join("; ")).toContain("has an invalid settingsSchema");

			const noStrictInputSchema = yield* Effect.flip(
				normalizeFixture({
					...fixture,
					importSources: [
						{
							slug: "fixture",
							name: { key: "test.fixture" },
							workflowSlug: "fixture-workflow",
							description: { key: "test.fixture-import" },
							inputSchema: {
								unknownKeys: "strip",
								fields: {
									marker: {
										type: "string",
										label: { key: "test.marker" },
										description: "Fixture marker",
									},
								},
							},
						},
					],
				}),
			);
			expect(noStrictInputSchema.issues.join("; ")).toContain(
				"Expected a strict import input schema",
			);

			const normalized = yield* normalizeFixture({
				...fixture,
				integrationProviders: [
					{
						...integrationProvider,
						settingsSchema: {
							unknownKeys: "strict" as const,
							fields: {
								marker: {
									type: "string" as const,
									label: { key: "test.marker" },
									description: "Fixture marker",
								},
							},
						},
					},
				],
			});
			expect(normalized.manifest.integrationProviders[0]?.settingsSchema.fields).toHaveProperty(
				"marker",
			);
		}),
	testTimeout,
);

it.effect(
	"maps a rejected managed-asset reference to the asset-forbidden request error",
	() =>
		Effect.gen(function* () {
			expect(
				yield* Effect.fail(new ManagedAssetReferenceRejected()).pipe(
					structurePluginFailure,
					Effect.flip,
				),
			).toEqual(new PluginRequestError({ reason: { code: "asset-forbidden" } }));
		}),
	testTimeout,
);

it.effect(
	"requires English catalogs that name every manifest text as a plain message",
	() =>
		Effect.gen(function* () {
			const manifest = fixtureManifest();
			const en = manifestCatalogs(manifest)["en"];
			assert(en);
			const compiledScripts = manifest.scripts.map(({ entry }) => ({
				entry,
				format: 1,
				javascript: "export {};",
			}));
			const issues = (catalogs: PluginSource["catalogs"]) =>
				Effect.map(
					Effect.flip(normalizePluginSource({ manifest, catalogs, compiledScripts })),
					(error) => error.issues,
				);
			expect(yield* issues({ fr: en })).toEqual(["Plugin message catalog is missing: en"]);
			expect(yield* issues({ en, "not a locale": en })).toEqual([
				"Plugin message catalog is invalid: not a locale",
			]);
			expect(
				yield* issues({
					en: {
						...en,
						"test.fixture-plugin": [
							{ type: 0, value: "Hello " },
							{ type: 1, value: "name" },
						],
					},
				}),
			).toEqual([
				"manifest: test.fixture-plugin: error argument-mismatch: metadata.description names a message with arguments",
			]);
			const { "test.changed": _changed, ...withoutEvent } = en;
			expect(yield* issues({ en: withoutEvent })).toEqual([
				"manifest: test.changed: error unknown-key: entitySchemas.fixture-entity.eventSchemas.changed.name names a key that has no source-locale message",
			]);
			expect(
				(yield* normalizePluginSource(withCatalogs({ manifest, compiledScripts }))).catalogs,
			).toEqual({ en });
		}),
	testTimeout,
);
