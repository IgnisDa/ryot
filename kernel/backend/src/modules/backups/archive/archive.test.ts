import { expect } from "bun:test";

import { BunFileSystem } from "@effect/platform-bun";
import { dataJsonSource } from "@ryot-io/contract/modules/imports/data-json";
import { pluginPackageKey } from "@ryot-io/contract/modules/plugins/references";
import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { fixtureManifest, manifestCatalogs } from "@ryot-io/contract/testing";
import { clientArtifactMetadata, clientDeclarationHash } from "@ryot-io/plugin-client-contract";
import { ascending, column, document, field, rows, table } from "@ryot-io/ryotql";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Exit, FileSystem, Schema, Stream } from "effect";
import { unzipSync, Zip, ZipPassThrough, zipSync } from "fflate";

import { checkPluginSource, pluginContentHash } from "#modules/plugins/packages/pipeline";
import {
	fixtureClientArtifact,
	fixturePluginSource,
	recordedAsBuilt,
	withCatalogs,
} from "#modules/plugins/source.test-support";
import { ServerRelease } from "#platform/build-info";

import { publicationFields } from "../publications.test-support";
import {
	type CreateArchiveInput,
	createArchiveStream,
	validateArchive,
	zipChunks,
} from "./archive";
import {
	type ArchiveFixtureInput,
	archiveFixtureInput,
	collectFixtureRecords,
} from "./archive.test-support";
import { BackupArchiveError, BackupRyotUpgradeRequired } from "./error";
import {
	ArchiveEvent,
	ArchiveManifest,
	archivePluginDefinitionContract,
	ArchivePrivatePluginRecord,
	type ArchiveRecords,
} from "./schemas";
import { encodeNdjson, IncrementalSha256 } from "./streaming";

const timestamp = "2026-08-23T12:00:00.000Z";
const packageId = fixtureManifest().metadata.packageId;
const systemKey = pluginPackageKey({ packageId, scope: "system" });
const encoder = new TextEncoder();
const savedViewEntity = table("entity", "fixture");
const savedViewQuery = document({
	savedView: rows(savedViewEntity, {
		orderBy: [ascending(column(savedViewEntity, "name"))],
		fields: [
			field("id", column(savedViewEntity, "id")),
			field("name", column(savedViewEntity, "name")),
		],
	}),
});
const records: ArchiveRecords = {
	entities: [],
	reminders: [],
	foldValues: [],
	integrations: [],
	relationships: [],
	privatePlugins: [],
	entityDependencies: [],
	notificationSubscriptions: [],
	calendarSourceOverrides: [{ slug: "dates", isHidden: true, pluginKey: systemKey }],
	profile: {
		image: null,
		name: "Test User",
		pluginPublisher: null,
		preferences: {
			weekStart: null,
			ratingScale: "five",
			interfaceLocale: null,
			contentLanguage: null,
			disableIntegrations: false,
			reportingTimeZone: TimeZone.make("Asia/Tokyo"),
		},
	},
	installations: [
		{
			config: {},
			sortOrder: 0,
			userSettings: {},
			healthReason: null,
			hiddenIntent: false,
			isInitialized: true,
			createdAt: timestamp,
			updatedAt: timestamp,
			packageKey: systemKey,
			lifecycleIntent: "ready",
			configuredSecretPaths: [],
			incompatibilityReason: null,
			homeSavedView: { kind: "custom", savedViewId: "view-1" },
		},
	],
	savedViews: [
		{
			id: "view-1",
			icon: "list",
			sortOrder: 0,
			arguments: {},
			kind: "custom",
			name: "Fixture",
			slug: "fixture",
			pluginKey: null,
			isHidden: false,
			isBuiltin: false,
			createdAt: timestamp,
			updatedAt: timestamp,
			dataSources: savedViewQuery,
			settings: { heading: "Fixture" },
			renderer: { kind: "plugin", pluginKey: systemKey, exportName: "FixturePage" },
		},
	],
	publications: [
		{
			icon: "star",
			showOwnerName: true,
			createdAt: timestamp,
			title: "Shared collection",
			id: "publication-collection",
			description: "Things I like",
			...publicationFields({ kind: "collection", collectionId: "entity-1" }),
		},
		{
			icon: "list",
			description: null,
			title: "Custom view",
			createdAt: timestamp,
			showOwnerName: false,
			id: "publication-custom",
			...publicationFields({
				kind: "saved-view",
				reference: { kind: "custom", savedViewId: "view-1" },
			}),
		},
		{
			icon: "list",
			description: null,
			title: "Kernel view",
			createdAt: timestamp,
			showOwnerName: false,
			id: "publication-kernel",
			...publicationFields({
				kind: "saved-view",
				reference: { kind: "kernel", slug: "everything" },
			}),
		},
		{
			icon: "list",
			description: null,
			title: "Plugin view",
			createdAt: timestamp,
			showOwnerName: false,
			id: "publication-plugin",
			...publicationFields({
				kind: "saved-view",
				reference: { kind: "plugin", pluginId: systemKey, slug: "fixture-view" },
			}),
		},
	],
};

const input = (overrides: Partial<ArchiveFixtureInput> = {}): CreateArchiveInput => {
	const events = new IncrementalSha256().digest();
	return archiveFixtureInput({
		records,
		assets: [],
		redactions: [],
		createdAt: timestamp,
		archiveId: "archive-1",
		appVersion: "backend-v1",
		events: { ...events, count: 0, chunks: [] },
		requiredPlugins: [
			{
				packageId,
				version: "1.0.0",
				contentHash: "a".repeat(64),
				definitionContract: archivePluginDefinitionContract(fixtureManifest()),
			},
		],
		...overrides,
	});
};

const bytes = (chunks: Iterable<Uint8Array>) => {
	const values = [...chunks];
	const result = new Uint8Array(values.reduce((total, value) => total + value.byteLength, 0));
	let offset = 0;
	for (const value of values) {
		result.set(value, offset);
		offset += value.byteLength;
	}
	return result;
};

const archiveBytes = Effect.fn(function* (
	archiveInput: CreateArchiveInput = input(),
	overrides: Parameters<typeof createArchiveStream>[1] = {},
) {
	return bytes(yield* Stream.runCollect(createArchiveStream(archiveInput, overrides)));
});

const asChunks = (value: Uint8Array) => Stream.toAsyncIterable(Stream.make(value));

const decodeManifest = (value: Uint8Array) =>
	Schema.decodeEffect(Schema.fromJsonString(ArchiveManifest))(new TextDecoder().decode(value)).pipe(
		Effect.orDie,
	);

const updateManifest = Effect.fnUntraced(function* (
	files: Record<string, Uint8Array>,
	update: (manifest: ArchiveManifest) => ArchiveManifest,
) {
	const manifestFile = files["manifest.json"];
	assert(manifestFile !== undefined);
	const manifest = yield* Schema.encodeEffect(ArchiveManifest)(
		update(yield* decodeManifest(manifestFile)),
	).pipe(Effect.orDie);
	files["manifest.json"] = encoder.encode(`${stableStringify(manifest)}\n`);
});

const mutateArchive = Effect.fn(function* (
	archiveInput: CreateArchiveInput,
	mutate: (files: Record<string, Uint8Array>) => Effect.Effect<void>,
) {
	const files = unzipSync(yield* archiveBytes(archiveInput)) as Record<string, Uint8Array>;
	yield* mutate(files);
	return zipSync(files);
});

const replaceSection = (
	files: Record<string, Uint8Array>,
	path: string,
	payload: Uint8Array,
	count?: number,
) => {
	const hash = new IncrementalSha256();
	hash.update(payload);
	const sha256 = hash.digest().sha256;
	files[path] = payload;
	return updateManifest(files, (manifest) => ({
		...manifest,
		sections: manifest.sections.map((section) =>
			section.path === path
				? Object.assign({}, section, { sha256, count: count ?? section.count })
				: section,
		),
	}));
};

const validationError = Effect.fn(function* (
	value: Uint8Array,
	options: Parameters<typeof validateArchive>[1] = {},
) {
	return yield* validateArchive(asChunks(value), options).pipe(
		Effect.tap((validated) =>
			collectFixtureRecords(validated).pipe(
				Effect.andThen(Stream.runDrain(validated.sections["events.ndjson"].read())),
			),
		),
		Effect.scoped,
		Effect.flip,
		Effect.map((error) => {
			assert(error instanceof BackupArchiveError);
			return error;
		}),
	);
});

const restoreOn = (running: string, archive: Uint8Array) =>
	validateArchive(asChunks(archive)).pipe(
		Effect.map(({ manifest }) => manifest.appVersion),
		Effect.scoped,
		Effect.provideService(ServerRelease, running),
		Effect.exit,
	);

const event = (id = "event-1"): ArchiveEvent => ({
	id,
	orderKey: id,
	properties: {},
	entityId: "entity-1",
	createdAt: timestamp,
	updatedAt: timestamp,
	occurredAt: timestamp,
	sessionEntityId: null,
	orderCreatedAt: timestamp,
	eventSchemaSlug: "changed",
	eventSchemaPluginKey: null,
});

const eventsInput = (events: ReadonlyArray<ArchiveEvent>) => {
	const chunks = [...encodeNdjson(events, ArchiveEvent)];
	const hash = new IncrementalSha256();
	for (const chunk of chunks) {
		hash.update(chunk);
	}
	return { chunks, count: events.length, ...hash.digest() };
};

const entity = (): ArchiveRecords["entities"][number] => ({
	id: "entity-1",
	name: "Entity",
	properties: {},
	provider: null,
	externalId: null,
	populatedAt: null,
	createdAt: timestamp,
	updatedAt: timestamp,
	entitySchemaSlug: "entity",
	entitySchemaPluginKey: null,
});

const integration = (packageKey: null | string): ArchiveRecords["integrations"][number] => ({
	packageKey,
	name: null,
	lot: "sink",
	isDisabled: false,
	id: "integration-1",
	minimumProgress: "0",
	createdAt: timestamp,
	updatedAt: timestamp,
	lastFinishedAt: null,
	providerSpecifics: {},
	maximumProgress: "100",
	configuredSecretPaths: [],
	sourceKey: "integration-source",
	extraSettings: { disableOnContinuousErrors: false },
	provider: packageKey === null ? dataJsonSource : "import",
});

const assetInput = () => {
	const payload = encoder.encode("asset payload");
	const hash = new IncrementalSha256();
	hash.update(payload);
	const measured = hash.digest();
	return {
		payload,
		asset: {
			chunks: [payload],
			metadata: {
				size: measured.bytes,
				sha256: measured.sha256,
				contentType: "text/plain",
				path: `assets/${measured.sha256}`,
			},
		},
	};
};

const rawZip = (paths: ReadonlyArray<string>) => {
	const chunks: Uint8Array[] = [];
	const zip = new Zip((error, chunk) => {
		if (error !== null) {
			throw error;
		}
		chunks.push(chunk.slice());
	});
	for (const path of paths) {
		const file = new ZipPassThrough(path);
		zip.add(file);
		file.push(encoder.encode("value"), true);
	}
	zip.end();
	return bytes(chunks);
};

const excludedAccountArchiveSections = [
	"automation-triggers.ndjson",
	"automation-trigger-recipients.ndjson",
	"automation-runs.ndjson",
	"automation-run-attempts.ndjson",
	"automation-artifacts.ndjson",
	"automation-retry-state.ndjson",
	"plugin-config-revisions.ndjson",
	"plugin-environment-config.ndjson",
	"plugin-config-encryption-key.json",
] as const;

layer(BunFileSystem.layer)((test) => {
	test.effect(
		"reads ZIP input on demand and closes it when the consumer stops early",
		() =>
			Effect.gen(function* () {
				let closed = false;
				let reads = 0;
				function* chunks() {
					try {
						reads += 1;
						yield new Uint8Array([1]);
						reads += 1;
						yield new Uint8Array([2]);
					} finally {
						closed = true;
					}
				}
				const archive = zipChunks([{ path: "fixture", chunks: chunks(), compression: "store" }]);
				yield* Effect.promise(() => archive.next());
				yield* Effect.promise(() => archive.next());
				expect(reads).toBe(1);
				yield* Effect.promise(() => archive.return());
				expect(reads).toBe(1);
				expect(closed).toBe(true);
			}),
		testTimeout,
	);

	test.effect(
		"round-trips source-free compiled packages and binary client assets",
		() =>
			Effect.gen(function* () {
				const manifest = {
					...fixtureManifest(),
					client: {
						homeView: null,
						exports: {
							card: {
								entry: "client/card.tsx",
								kind: "component" as const,
								automaticEntityPresentations: false,
							},
						},
					},
				};
				const files = [
					...fixtureClientArtifact(manifest.metadata.packageId, manifest.client).files,
					{
						name: "asset.png",
						staticImports: [],
						contentType: "image/png",
						contents: new Uint8Array([0x00, 0xff, 0x80, 0x41]),
					},
				];
				const compiledClient = {
					...clientArtifactMetadata(manifest.metadata.packageId, files, {
						imports: [],
						clientDeclarationHash: clientDeclarationHash(manifest.client),
					}),
					files,
				};
				const compiledScripts = manifest.scripts.map(({ entry }) => ({
					entry,
					javascript: "export {};",
				}));
				const contentHash = yield* checkPluginSource(manifest, {
					manifest,
					compiledClient,
					compiledScripts,
					sourceHash: fixturePluginSource.hash,
					catalogs: manifestCatalogs(manifest),
				});
				const privatePlugin = {
					manifest,
					contentHash,
					compiledClient,
					compiledScripts,
					recordedManifest: manifest,
					source: fixturePluginSource.files,
					version: manifest.metadata.version,
					catalogs: manifestCatalogs(manifest),
					packageId: manifest.metadata.packageId,
					key: pluginPackageKey({ scope: "user", packageId: manifest.metadata.packageId }),
				};
				const archive = yield* archiveBytes(
					input({ records: { ...records, privatePlugins: [privatePlugin] } }),
				);
				const section = unzipSync(archive)["private-plugins.ndjson"];
				assert(section);
				const text = new TextDecoder().decode(section);
				const decoded = yield* Schema.decodeEffect(
					Schema.fromJsonString(ArchivePrivatePluginRecord),
				)(text);
				expect(decoded).not.toHaveProperty("files");
				expect(decoded.compiledScripts).toEqual(compiledScripts);
				expect(decoded.source).toEqual(fixturePluginSource.files);
				expect(text).toContain('"contents":"AP+AQQ=="');
				const validated = yield* validateArchive(asChunks(archive));
				expect(validated.records.privatePlugins).toEqual([privatePlugin]);
			}).pipe(Effect.scoped),
		testTimeout,
	);

	test.effect(
		"creates deterministic V1 archives and validates the round trip",
		() =>
			Effect.gen(function* () {
				const first = yield* archiveBytes();
				const second = yield* archiveBytes();
				expect(first).toEqual(second);
				const validated = yield* validateArchive(asChunks(first));
				expect(validated.manifest.version).toBe(1);
				expect(yield* collectFixtureRecords(validated)).toEqual<unknown>(records);
			}).pipe(Effect.scoped),
		testTimeout,
	);

	test.effect(
		"round-trips shared installation keys across scopes without source installation IDs",
		() =>
			Effect.gen(function* () {
				const installation = records.installations[0];
				const view = records.savedViews[0];
				assert(installation && view?.kind === "custom");
				const manifest = fixtureManifest();
				const privateKey = pluginPackageKey({ packageId, scope: "user" });
				const archiveRecords: ArchiveRecords = {
					...records,
					installations: [{ ...installation, packageKey: privateKey }, installation],
					integrations: [null, systemKey, systemKey, privateKey, privateKey].map((key, index) =>
						Object.assign(integration(key), { id: `integration-${index}` }),
					),
					savedViews: [
						view,
						...[systemKey, privateKey].flatMap((pluginKey, index) =>
							[1, 2].map((number) =>
								Object.assign({}, view, {
									pluginKey,
									id: `view-${index}-${number}`,
									slug: `view-${index}-${number}`,
								}),
							),
						),
					],
					privatePlugins: [
						{
							manifest,
							packageId,
							key: privateKey,
							compiledScripts: [],
							recordedManifest: manifest,
							source: fixturePluginSource.files,
							version: manifest.metadata.version,
							catalogs: manifestCatalogs(manifest),
							contentHash: pluginContentHash(
								fixturePluginSource.hash,
								manifest,
								manifestCatalogs(manifest),
								[],
							),
						},
					],
				};
				const first = yield* archiveBytes(input({ records: archiveRecords }));
				const second = yield* archiveBytes(
					input({
						records: {
							...archiveRecords,
							installations: archiveRecords.installations.toReversed(),
						},
					}),
				);
				expect(first).toEqual(second);
				const validated = yield* validateArchive(asChunks(first));
				expect(validated.records.installations.map(({ packageKey }) => packageKey)).toEqual([
					systemKey,
					privateKey,
				]);
				const collected = yield* collectFixtureRecords(validated);
				expect(collected.savedViews).toEqual<unknown>(archiveRecords.savedViews);
				expect(collected.integrations).toEqual<unknown>(archiveRecords.integrations);
				for (const state of validated.records.installations) {
					expect(state).not.toHaveProperty("id");
				}
				for (const record of [...collected.savedViews, ...collected.integrations]) {
					expect(record).not.toHaveProperty("installationId");
				}
			}).pipe(Effect.scoped),
		testTimeout,
	);

	test.effect(
		"rejects duplicate installation keys and missing installation plugin keys",
		() =>
			Effect.gen(function* () {
				const installation = records.installations[0];
				assert(installation);
				for (const { path, values, reason } of [
					{
						path: "installations.ndjson",
						reason: "duplicate_record_id",
						values: [installation, installation],
					},
					{
						path: "installations.ndjson",
						reason: "missing_reference_mapping",
						values: [{ ...installation, packageKey: "undeclared" }],
					},
				] as const) {
					const archive = yield* mutateArchive(input(), (files) => {
						return replaceSection(
							files,
							path,
							encoder.encode(values.map((value) => `${JSON.stringify(value)}\n`).join("")),
							values.length,
						);
					});
					expect((yield* validationError(archive)).reason).toBe(reason);
				}
			}),
		testTimeout,
	);

	test.effect(
		"rejects source installation IDs and invalid null integration ownership",
		() =>
			Effect.gen(function* () {
				const installation = records.installations[0];
				const view = records.savedViews[0];
				assert(installation && view);
				for (const { path, value } of [
					{ path: "installations.ndjson", value: { ...installation, id: "source-installation" } },
					{ path: "saved-views.ndjson", value: { ...view, installationId: "source-installation" } },
					{
						path: "integrations.ndjson",
						value: { ...integration(systemKey), installationId: "source-installation" },
					},
					{
						path: "integrations.ndjson",
						value: { ...integration(null), provider: "plugin-provider" },
					},
				] as const) {
					const archive = yield* mutateArchive(input(), (files) => {
						return replaceSection(files, path, encoder.encode(`${JSON.stringify(value)}\n`), 1);
					});
					expect(yield* validationError(archive)).toMatchObject({ path, reason: "invalid_entry" });
				}
			}),
		testTimeout,
	);

	test.effect(
		"retains incomplete quarantine initialization and rejects archives without the completion marker",
		() =>
			Effect.gen(function* () {
				const manifest = fixtureManifest();
				const compiledScripts = manifest.scripts.map(({ entry }) => ({
					entry,
					javascript: "export {};",
				}));
				const contentHash = yield* checkPluginSource(manifest, {
					manifest,
					compiledScripts,
					sourceHash: fixturePluginSource.hash,
					catalogs: manifestCatalogs(manifest),
				});
				const key = pluginPackageKey({ scope: "user", packageId: manifest.metadata.packageId });
				const installation = records.installations[0];
				assert(installation);
				const incomplete = {
					...installation,
					packageKey: key,
					isInitialized: false,
					lifecycleIntent: "incompatible" as const,
					healthReason: "Initialization interrupted",
					incompatibilityReason: "package-identity-conflict" as const,
				};
				const archiveInput = input({
					records: {
						...records,
						installations: [incomplete],
						privatePlugins: [
							{
								key,
								manifest,
								contentHash,
								compiledScripts,
								recordedManifest: manifest,
								source: fixturePluginSource.files,
								version: manifest.metadata.version,
								catalogs: manifestCatalogs(manifest),
								packageId: manifest.metadata.packageId,
							},
						],
					},
				});
				const archive = yield* archiveBytes(archiveInput);
				const validated = yield* validateArchive(asChunks(archive));
				expect(validated.records.installations[0]).toMatchObject({
					hiddenIntent: false,
					isInitialized: false,
					lifecycleIntent: "incompatible",
					incompatibilityReason: "package-identity-conflict",
				});
				const invalid = yield* mutateArchive(archiveInput, (files) => {
					const missing = { ...incomplete };
					Reflect.deleteProperty(missing, "isInitialized");
					return replaceSection(
						files,
						"installations.ndjson",
						encoder.encode(`${JSON.stringify(missing)}\n`),
					);
				});
				expect(yield* validationError(invalid)).toMatchObject({
					reason: "invalid_entry",
					path: "installations.ndjson",
				});
			}).pipe(Effect.scoped),
		testTimeout,
	);

	test.effect(
		"round-trips dependency translations by entity and language",
		() =>
			Effect.gen(function* () {
				const dependency = {
					...entity(),
					kind: "snapshot" as const,
					identity: { kind: "unmanaged" as const },
					translations: [
						{
							language: "es",
							name: "Entidad",
							createdAt: timestamp,
							updatedAt: timestamp,
							populatedAt: timestamp,
							properties: { description: "Traducida" },
						},
					],
				};
				const validated = yield* validateArchive(
					asChunks(
						yield* archiveBytes(
							input({ records: { ...records, entityDependencies: [dependency] } }),
						),
					),
				);
				expect((yield* collectFixtureRecords(validated)).entityDependencies).toEqual([dependency]);
			}).pipe(Effect.scoped),
		testTimeout,
	);

	test.effect(
		"excludes automation history and configuration revision sections",
		() =>
			Effect.gen(function* () {
				const files = unzipSync(yield* archiveBytes());
				const manifestFile = files["manifest.json"];
				assert(manifestFile);
				const sectionPaths = (yield* decodeManifest(manifestFile)).sections.map(({ path }) => path);
				for (const path of excludedAccountArchiveSections) {
					expect(files).not.toHaveProperty(path);
					expect(sectionPaths).not.toContain(path);
				}
			}),
		testTimeout,
	);

	test.effect(
		"rejects a non-V1 manifest",
		() =>
			Effect.gen(function* () {
				const files = unzipSync(yield* archiveBytes());
				const manifest = yield* Schema.decodeEffect(Schema.fromJsonString(ArchiveManifest))(
					new TextDecoder().decode(files["manifest.json"]),
				);
				files["manifest.json"] = new TextEncoder().encode(
					stableStringify({ ...manifest, version: 2 }),
				);
				const error = yield* validateArchive(asChunks(zipSync(files))).pipe(
					Effect.scoped,
					Effect.flip,
				);
				assert(error instanceof BackupArchiveError);
				expect(error.reason).toBe("unsupported_format");
			}),
		testTimeout,
	);

	test.effect(
		"restores backups from this or an earlier release and asks for a newer Ryot otherwise",
		() =>
			Effect.gen(function* () {
				const written = (appVersion: string) => archiveBytes(input({ appVersion }));
				for (const [appVersion, running] of [
					["11.2.0", "11.2.0"],
					["11.0.0", "11.2.0"],
					["10.6.3", "11.2.0"],
					["11.1.0-beta.1", "11.1.0"],
					["11.0.1-develop.5.gabc", "v11.0.0-5-gdef"],
					["0.0.0", "11.2.0"],
					["11.3.0", "0.0.0"],
					["11.3.0", "unknown"],
					["unknown", "11.2.0"],
				] as const) {
					expect(yield* restoreOn(running, yield* written(appVersion))).toEqual(
						Exit.succeed(appVersion),
					);
				}
				for (const [appVersion, running, release] of [
					["11.3.0", "11.2.0", "11.3.0"],
					["12.0.0", "11.2.0", "12.0.0"],
					["11.1.0", "11.1.0-beta.1", "11.1.0"],
					["v11.2.0-4-gabc", "11.2.0", "11.2.1-develop.4.gabc"],
				] as const) {
					assertExitFails(
						yield* restoreOn(running, yield* written(appVersion)),
						new BackupRyotUpgradeRequired({ release }),
					);
				}
				const unknownFormat = yield* mutateArchive(input({ appVersion: "12.0.0" }), (files) =>
					Effect.gen(function* () {
						const manifestFile = files["manifest.json"];
						assert(manifestFile !== undefined);
						const manifest = yield* decodeManifest(manifestFile);
						files["manifest.json"] = encoder.encode(
							stableStringify({ ...manifest, version: 2, sections: [] }),
						);
					}),
				);
				assertExitFails(
					yield* restoreOn("11.2.0", unknownFormat),
					new BackupRyotUpgradeRequired({ release: "12.0.0" }),
				);
				const withEntry = (appVersion: string) =>
					mutateArchive(input({ appVersion }), (files) =>
						Effect.sync(() => {
							files["tags.ndjson"] = encoder.encode("{}\n");
						}),
					);
				assertExitFails(
					yield* restoreOn("11.2.0", yield* withEntry("11.3.0")),
					new BackupRyotUpgradeRequired({ release: "11.3.0" }),
				);
				expect((yield* validationError(yield* withEntry("11.2.0"))).reason).toBe("unexpected_path");
			}),
		testTimeout,
	);

	test.effect(
		"asks for the release that built a private plugin only when its manifest no longer decodes",
		() =>
			Effect.gen(function* () {
				const manifest = fixtureManifest();
				const key = pluginPackageKey({ packageId, scope: "user" });
				const installation = records.installations[0];
				assert(installation);
				const withPlugin = (ryotRelease: string, extra: string) =>
					mutateArchive(
						input({
							appVersion: "unknown",
							records: {
								...records,
								installations: [{ ...installation, packageKey: key }, installation],
								privatePlugins: [
									recordedAsBuilt(
										withCatalogs({
											key,
											manifest,
											packageId,
											compiledScripts: [],
											source: fixturePluginSource.files,
											version: manifest.metadata.version,
											contentHash: pluginContentHash(
												fixturePluginSource.hash,
												manifest,
												manifestCatalogs(manifest),
												[],
											),
										}),
									),
								],
							},
						}),
						(files) => {
							const section = files["private-plugins.ndjson"];
							assert(section);
							const text = new TextDecoder().decode(section);
							assert(text.split('"ryotRelease":"0.0.0"').length === 2);
							return replaceSection(
								files,
								"private-plugins.ndjson",
								encoder.encode(
									text.replace('"ryotRelease":"0.0.0"', `"ryotRelease":"${ryotRelease}"${extra}`),
								),
							);
						},
					);
				assertExitFails(
					yield* restoreOn("11.2.0", yield* withPlugin("11.5.0", ',"futureField":true')),
					new BackupRyotUpgradeRequired({ release: "11.5.0" }),
				);
				expect(yield* restoreOn("11.2.0", yield* withPlugin("11.5.0", ""))).toEqual(
					Exit.succeed("unknown"),
				);
				expect(
					(yield* validationError(yield* withPlugin("11.0.0", ',"futureField":true'))).reason,
				).toBe("invalid_entry");
			}),
		testTimeout,
	);

	test.effect(
		"rejects unsafe ZIP paths",
		() =>
			Effect.gen(function* () {
				const error = yield* validateArchive(
					asChunks(zipSync({ "../manifest.json": new Uint8Array() })),
				).pipe(Effect.scoped, Effect.flip);
				assert(error instanceof BackupArchiveError);
				expect(error.reason).toBe("invalid_path");
			}),
		testTimeout,
	);

	test.effect(
		"enforces record, entry, and total archive limits",
		() =>
			Effect.gen(function* () {
				const { asset } = assetInput();
				const archive = yield* archiveBytes(
					input({ assets: [asset], records: { ...records, entities: [entity()] } }),
				);
				const cases = [
					{ reason: "count_mismatch", limits: { maxRecordsPerSection: 0 } },
					{ limits: { maxEntryCount: 1 }, reason: "entry_count_exceeded" },
					{ reason: "entry_too_large", limits: { maxEntryBytes: 1 } },
					{ reason: "entry_too_large", limits: { maxMetadataEntryBytes: 1 } },
					{ reason: "total_size_exceeded", limits: { maxTotalUncompressedBytes: 1 } },
				] as const;
				for (const testCase of cases) {
					const error = yield* validationError(archive, { limits: testCase.limits });
					expect(error.reason).toBe(testCase.reason);
				}
			}),
		testTimeout,
	);

	test.effect(
		"reports the path and byte limit for an oversized export entry",
		() =>
			Effect.gen(function* () {
				const { asset } = assetInput();
				const error = yield* Stream.runCollect(
					createArchiveStream(
						input({
							assets: [asset],
							records: {
								...records,
								savedViews: [],
								publications: [],
								calendarSourceOverrides: [],
							},
						}),
						{ maxEntryBytes: 1 },
					),
				).pipe(Effect.flip);

				expect(error).toBeInstanceOf(BackupArchiveError);
				expect(error).toMatchObject({
					maxBytes: 1,
					path: asset.metadata.path,
					reason: "entry_too_large",
					actualBytes: asset.metadata.size,
				});
			}),
		testTimeout,
	);

	test.effect(
		"rejects section digest and count mismatches including streamed events",
		() =>
			Effect.gen(function* () {
				const populated = input({
					events: eventsInput([event()]),
					records: { ...records, entities: [entity()] },
				});
				const boundedDigest = yield* mutateArchive(populated, (files) =>
					Effect.sync(() => {
						files["entities.ndjson"] = encoder.encode("\n");
					}),
				);
				expect((yield* validationError(boundedDigest)).reason).toBe("checksum_mismatch");

				const eventDigest = yield* mutateArchive(populated, (files) =>
					Effect.sync(() => {
						files["events.ndjson"] = encoder.encode("\n");
					}),
				);
				expect((yield* validationError(eventDigest)).reason).toBe("checksum_mismatch");

				const boundedCount = yield* mutateArchive(populated, (files) => {
					return updateManifest(files, (manifest) => ({
						...manifest,
						sections: manifest.sections.map((section) =>
							section.path === "entities.ndjson"
								? Object.assign({}, section, { count: 2 })
								: section,
						),
					}));
				});
				expect((yield* validationError(boundedCount)).reason).toBe("count_mismatch");

				const eventCount = yield* mutateArchive(populated, (files) => {
					return updateManifest(files, (manifest) => ({
						...manifest,
						sections: manifest.sections.map((section) =>
							section.path === "events.ndjson" ? Object.assign({}, section, { count: 2 }) : section,
						),
					}));
				});
				yield* Effect.gen(function* () {
					const validated = yield* validateArchive(asChunks(eventCount));
					const error = yield* Stream.runDrain(validated.sections["events.ndjson"].read()).pipe(
						Effect.flip,
					);
					expect(error).toMatchObject({ path: "events.ndjson", reason: "count_mismatch" });
				}).pipe(Effect.scoped);
			}),
		testTimeout,
	);

	test.effect(
		"rejects duplicate and missing paths and unsupported compression",
		() =>
			Effect.gen(function* () {
				expect((yield* validationError(rawZip(["manifest.json", "manifest.json"]))).reason).toBe(
					"duplicate_path",
				);
				const missing = yield* mutateArchive(input(), (files) =>
					Effect.sync(() => {
						Reflect.deleteProperty(files, "entities.ndjson");
					}),
				);
				expect((yield* validationError(missing)).reason).toBe("missing_entry");

				const unsupported = (yield* archiveBytes()).slice();
				const view = new DataView(
					unsupported.buffer,
					unsupported.byteOffset,
					unsupported.byteLength,
				);
				for (let offset = 0; offset <= unsupported.byteLength - 12; offset += 1) {
					const signature = view.getUint32(offset, true);
					if (signature === 0x04034b50) {
						view.setUint16(offset + 8, 99, true);
					} else if (signature === 0x02014b50) {
						view.setUint16(offset + 10, 99, true);
					}
				}
				expect((yield* validationError(unsupported)).reason).toBe("unsupported_compression");
			}),
		testTimeout,
	);

	test.effect(
		"rejects malformed and truncated bounded and streamed NDJSON",
		() =>
			Effect.gen(function* () {
				for (const { reason, payload } of [
					{ payload: "not-json\n", reason: "invalid_entry" },
					{ payload: '{"id":', reason: "truncated_ndjson" },
				] as const) {
					const bounded = yield* mutateArchive(input(), (files) => {
						return replaceSection(files, "entities.ndjson", encoder.encode(payload));
					});
					expect((yield* validationError(bounded)).reason).toBe(reason);

					const streamed = yield* mutateArchive(input(), (files) => {
						return replaceSection(files, "events.ndjson", encoder.encode(payload));
					});
					yield* Effect.gen(function* () {
						const validated = yield* validateArchive(asChunks(streamed));
						const error = yield* Stream.runDrain(validated.sections["events.ndjson"].read()).pipe(
							Effect.flip,
						);
						expect(error).toMatchObject({ reason, path: "events.ndjson" });
					}).pipe(Effect.scoped);
				}
			}),
		testTimeout,
	);

	test.effect(
		"rejects undeclared, missing, and mismatched assets",
		() =>
			Effect.gen(function* () {
				const { asset } = assetInput();
				const archiveInput = input({ assets: [asset] });
				const undeclared = yield* mutateArchive(archiveInput, (files) =>
					Effect.sync(() => {
						files[`assets/${"a".repeat(64)}`] = encoder.encode("undeclared");
					}),
				);
				expect((yield* validationError(undeclared)).reason).toBe("undeclared_asset");

				const missing = yield* mutateArchive(archiveInput, (files) =>
					Effect.sync(() => {
						Reflect.deleteProperty(files, asset.metadata.path);
					}),
				);
				expect((yield* validationError(missing)).reason).toBe("missing_entry");

				const digest = yield* mutateArchive(archiveInput, (files) =>
					Effect.sync(() => {
						files[asset.metadata.path] = encoder.encode("changed asset");
					}),
				);
				expect((yield* validationError(digest)).reason).toBe("checksum_mismatch");

				const size = yield* mutateArchive(archiveInput, (files) => {
					return updateManifest(files, (manifest) => ({
						...manifest,
						assets: manifest.assets.map((item) => Object.assign({}, item, { size: item.size + 1 })),
					}));
				});
				expect((yield* validationError(size)).reason).toBe("checksum_mismatch");
			}),
		testTimeout,
	);

	test.effect(
		"releases the spool directory on success, failure, and interruption",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const root = yield* fs.makeTempDirectory({ prefix: "ryot-backup-spool-test-" });
				const spooled = yield* archiveBytes(
					input({ records: { ...records, entities: [entity()] } }),
				);
				const spoolEntries = () => fs.readDirectory(root).pipe(Effect.map((paths) => paths.length));

				const held = yield* Effect.gen(function* () {
					const validated = yield* validateArchive(asChunks(spooled), { directory: root });
					expect(yield* spoolEntries()).toBe(1);
					return validated.assets.length;
				}).pipe(Effect.scoped);
				expect(held).toBe(0);
				expect(yield* spoolEntries()).toBe(0);

				const truncated = yield* mutateArchive(input(), (files) => {
					return replaceSection(files, "events.ndjson", encoder.encode('{"id":'));
				});
				yield* Effect.gen(function* () {
					const validated = yield* validateArchive(asChunks(truncated), { directory: root });
					return yield* Stream.runDrain(validated.sections["events.ndjson"].read());
				}).pipe(Effect.scoped, Effect.flip);
				expect(yield* spoolEntries()).toBe(0);

				expect(
					(yield* validationError(rawZip(["manifest.json", "manifest.json"]), { directory: root }))
						.reason,
				).toBe("duplicate_path");
				expect(yield* spoolEntries()).toBe(0);

				const exit = yield* Effect.exit(
					Effect.gen(function* () {
						yield* validateArchive(asChunks(spooled), { directory: root });
						return yield* Effect.interrupt;
					}).pipe(Effect.scoped),
				);
				expect(exit._tag).toBe("Failure");
				expect(yield* spoolEntries()).toBe(0);

				yield* fs.remove(root, { force: true, recursive: true });
			}),
		testTimeout,
	);

	test.effect(
		"rejects invalid private plugin archive records",
		() =>
			Effect.gen(function* () {
				const archive = yield* mutateArchive(input(), (files) => {
					return replaceSection(
						files,
						"private-plugins.ndjson",
						encoder.encode(
							`${JSON.stringify({
								packageId,
								manifest: {},
								version: "1.0.0",
								compiledScripts: [],
								contentHash: "a".repeat(64),
								key: pluginPackageKey({ packageId, scope: "user" }),
							})}\n`,
						),
					);
				});
				const error = yield* validationError(archive);
				expect(error).toMatchObject({ reason: "invalid_entry", path: "private-plugins.ndjson" });
			}),
		testTimeout,
	);

	test.effect(
		"rejects malformed publication page references",
		() =>
			Effect.gen(function* () {
				const archive = yield* mutateArchive(input(), (files) => {
					const publication = {
						...records.publications[0],
						definition: {
							mode: "live",
							arguments: {},
							page: { kind: "page", pluginId: "source-plugin-id" },
						},
					};
					return replaceSection(
						files,
						"publications.ndjson",
						encoder.encode(`${JSON.stringify(publication)}\n`),
						1,
					);
				});
				const error = yield* validationError(archive);
				expect(error).toMatchObject({
					reason: "invalid_entry",
					_tag: "BackupArchiveError",
					path: "publications.ndjson",
				});
			}),
		testTimeout,
	);

	test.effect(
		"rejects invalid reminder time zones in archive records",
		() =>
			Effect.gen(function* () {
				const archive = yield* mutateArchive(input(), (files) => {
					const reminder = {
						reason: null,
						entityId: null,
						state: "settled",
						dueAt: timestamp,
						message: "Message",
						processingAt: null,
						id: "reminder-zone",
						outcome: "accepted",
						replacementId: null,
						parentEntityId: null,
						createdAt: timestamp,
						updatedAt: timestamp,
						settledAt: timestamp,
						entityTitle: "Target",
						timezone: "Not/A_Zone",
						originalSchedule: null,
					};
					return replaceSection(
						files,
						"reminders.ndjson",
						encoder.encode(`${JSON.stringify(reminder)}\n`),
						1,
					);
				});
				const error = yield* validationError(archive);
				expect(error).toBeInstanceOf(BackupArchiveError);
				expect(error).toMatchObject({
					reason: "invalid_entry",
					path: "reminders.ndjson",
					_tag: "BackupArchiveError",
				});
			}),
		testTimeout,
	);
});
