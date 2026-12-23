import { expect } from "bun:test";

import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import {
	PluginConflictError,
	PluginNotFoundError,
	PluginRequestError,
} from "@ryot-io/contract/modules/plugins/schemas";
import { entitlementRequired } from "@ryot-io/contract/schema/entitlement";
import {
	emptySandboxExecutionMetadata,
	fixtureManifest,
	manifestCatalogs,
	testPluginPackageId,
} from "@ryot-io/contract/testing";
import {
	PLUGIN_ARCHIVE_LIMITS,
	type PluginArchivePackage,
	writePluginArchive,
} from "@ryot-io/plugin-archive";
import { PluginBuildFailure, PluginBuildUnavailable } from "@ryot-io/plugin-build/diagnostics";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { stringContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import {
	fixturePluginSource,
	recordedAsBuilt,
	withCatalogs,
} from "#modules/plugins/source.test-support";
import { ServerRelease } from "#platform/build-info";
import { fakeDatabaseSession } from "#testing/effect";

import {
	exampleSystemInstallation,
	exampleSystemPlugin,
	failureOf,
	FakeInstallationDependencies,
	type FakeInstallationOptions,
	installationLayer,
	installationRow,
	privateInstallation,
	privateManifest,
	privatePlugin,
	releasedPlugin,
	storedPrivatePlugin,
	unreadableInstallation,
	unreadableManifests,
	unreadableOptions,
	unreadablePlugin,
	userId,
} from "./harness.test-support";
import { PluginInstallationService } from "./service";

const makeLayer = (options: FakeInstallationOptions = {}) =>
	installationLayer(options).pipe(Layer.provideMerge(fakeDatabaseSession({})));

const bytes = (value: string) => new TextEncoder().encode(value);
const compiledScriptsFor = (
	manifest: PluginManifest,
	files: Readonly<Record<string, Uint8Array>>,
) =>
	manifest.scripts.map(({ entry }) => ({
		entry,
		javascript: `export const fixture = ${JSON.stringify(files[entry] ? new TextDecoder("utf-8", { fatal: true }).decode(files[entry]) : "")};`,
	}));

const builtPackage = (
	manifest: PluginManifest,
	compiledScripts: ReturnType<typeof compiledScriptsFor> = [],
): PluginArchivePackage => recordedAsBuilt(withCatalogs({ manifest, compiledScripts }));

const buildDiagnostics = [
	{
		line: 2,
		code: "TS2304",
		phase: "compile" as const,
		severity: "error" as const,
		file: "manifest/plugin.ts",
		message: "Cannot find name 'definePlugin'.",
	},
];

/** An uploaded source archive and the package the server builds from it. */
const privateUpload = (
	manifest: PluginManifest,
	compiledScripts: ReturnType<typeof compiledScriptsFor> = [],
) => ({
	built: builtPackage(manifest, compiledScripts),
	archiveBytes: writePluginArchive({
		ryotRelease: manifest.ryotRelease,
		source: fixturePluginSource.files,
	}),
});

const bootstrapScript = {
	...emptySandboxExecutionMetadata,
	name: "Fixture Bootstrap",
	kind: "operation" as const,
	slug: "script.fixture-bootstrap",
	entry: "backend/bootstrap/bootstrap.sandbox.ts",
};

const bootstrapScriptSource = `import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";

export default defineOperation({
	name: "Fixture Bootstrap",
	slug: "script.fixture-bootstrap",
	output: Schema.Null,
	input: Schema.Unknown,
	run: () => Effect.succeed({ output: null }),
});
`;

const requireFixtureScript = () => {
	const script = fixtureManifest().scripts[0];
	assert(script);
	return script;
};

const userBootstrapEntry = {
	slug: "seed",
	description: "Seed owner data",
	scriptSlug: bootstrapScript.slug,
};

layer(makeLayer({ deleteUploadFails: true, ...privateUpload(privateManifest()) }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"claims, reads, and best-effort deletes an uploaded plugin archive",
			() => {
				const token = "plugin-upload-token";
				return Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					const installed = yield* service.installPrivatePlugin({
						userId,
						config: {},
						approver: false,
						uploadToken: token,
					});
					expect(installed.status).toBe("active");
					expect(yield* fake.claimedUploads).toMatchObject([{ token, userId }]);
					expect(yield* fake.deletedUploads).toEqual(["plugin-upload-intent"]);
				});
			},
			testTimeout,
		);
	},
);

const cachedManifest = privateManifest({
	metadata: { ...privateManifest().metadata, version: "9.9.9" },
});

layer(
	makeLayer({
		built: builtPackage(privateManifest()),
		archiveBytes: writePluginArchive({
			source: fixturePluginSource.files,
			ryotRelease: cachedManifest.ryotRelease,
			cache: withCatalogs({ compiledScripts: [], manifest: cachedManifest }),
		}),
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"builds an uploaded archive's source as its owner and ignores the archive's cache",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				yield* service.installPrivatePlugin({
					userId,
					config: {},
					approver: false,
					uploadToken: "upload",
				});
				expect(yield* fake.builds).toEqual([
					{
						owner: userId,
						lane: "interactive",
						ryotRelease: yield* ServerRelease,
						sourceHash: fixturePluginSource.hash,
					},
				]);
				expect((yield* fake.persisted).map(({ plugin }) => plugin.metadata.version)).toEqual([
					privateManifest().metadata.version,
				]);
			}),
		testTimeout,
	);
});

for (const { built, reason } of [
	{
		built: new PluginBuildFailure({ diagnostics: buildDiagnostics }),
		reason: { code: "build-failed" as const, diagnostics: buildDiagnostics },
	},
	{
		reason: { code: "build-unavailable" as const },
		built: new PluginBuildUnavailable({ message: "No compiler worker is available" }),
	},
]) {
	layer(makeLayer({ ...privateUpload(privateManifest()), built }))(
		"plugin installation harness",
		(test) => {
			test.effect(
				`answers an upload whose build fails with ${reason.code} and deletes the claimed upload`,
				() =>
					Effect.gen(function* () {
						const fake = yield* FakeInstallationDependencies;
						const service = yield* PluginInstallationService;
						const failure = yield* Effect.flip(
							service.installPrivatePlugin({
								userId,
								config: {},
								approver: false,
								uploadToken: "upload",
							}),
						);
						expect(failure).toEqual(new PluginRequestError({ reason }));
						expect(yield* fake.persisted).toEqual([]);
						expect(yield* fake.deletedUploads).toEqual(["plugin-upload-intent"]);
					}),
				testTimeout,
			);
		},
	);
}

const inspectedManifest = privateManifest({ httpOrigins: ["https://example.com"] });

layer(makeLayer(privateUpload(inspectedManifest)))("plugin installation harness", (test) => {
	test.effect(
		"inspects an uploaded archive without claiming, deleting, or installing it",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const inspection = yield* service.inspectPrivatePlugin({
					userId,
					uploadToken: "plugin-upload-token",
				});
				expect(inspection.review.changes).toEqual([
					{ kind: "site", origin: "https://example.com" },
				]);
				expect(yield* fake.claimedUploads).toEqual([]);
				expect(yield* fake.deletedUploads).toEqual([]);
				expect(yield* fake.persisted).toEqual([]);
				expect(yield* fake.created).toEqual([]);
			}),
		testTimeout,
	);
});

const inspectedPlugin = storedPrivatePlugin(inspectedManifest);
const inspectedInstallation = installationRow({ pluginId: inspectedPlugin.id });
const widenedManifest = privateManifest({
	httpOrigins: ["https://example.com", "https://api.example.org"],
});

layer(
	makeLayer({
		privatePlugins: [inspectedPlugin],
		installations: [inspectedInstallation],
		...privateUpload(widenedManifest),
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"reviews only what an update candidate adds to the active revision",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const inspection = yield* service.inspectPrivatePlugin({
					userId,
					uploadToken: "plugin-upload-token",
					installationId: inspectedInstallation.id,
				});
				expect(inspection.review.changes).toEqual([
					{ kind: "site", origin: "https://api.example.org" },
				]);
			}),
		testTimeout,
	);
});

const entitySchema = (
	slug: string,
	fields: PluginManifest["entitySchemas"][number]["propertiesSchema"]["fields"],
) => ({
	slug,
	icon: "box",
	eventSchemas: [],
	propertiesSchema: { fields },
	name: { key: `test.${slug}` },
});
const kindProperty = (values: ReadonlyArray<string>) =>
	({
		type: "enum",
		description: "Kind",
		label: { key: "test.kind" },
		choices: { kind: "static", values: values.map((value) => ({ value })) },
	}) as const;
const breakingBase = privateManifest({
	httpOrigins: ["https://example.com"],
	entitySchemas: [
		entitySchema("notes", {
			kind: kindProperty(["one", "two"]),
			rating: { type: "number", description: "Rating", label: { key: "test.rating" } },
		}),
		entitySchema("old", {}),
	],
});
const breakingCandidate = privateManifest({
	httpOrigins: ["https://example.com"],
	entitySchemas: [entitySchema("notes", { kind: kindProperty(["one"]) })],
});
const breakingPlugin = storedPrivatePlugin(breakingBase);
const breakingInstallation = installationRow({ pluginId: breakingPlugin.id });
layer(
	makeLayer({
		privatePlugins: [breakingPlugin],
		installations: [breakingInstallation],
		...privateUpload(breakingCandidate),
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"refuses a candidate that narrows an enum and removes a property and schema",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				assertExitFails(
					yield* Effect.exit(
						service.inspectPrivatePlugin({
							userId,
							uploadToken: "plugin-upload-token",
							installationId: breakingInstallation.id,
						}),
					),
					new PluginRequestError({
						reason: {
							code: "schema-evolution-failed",
							issues: [
								{ code: "enum-narrowed", path: "entity:notes.kind" },
								{ code: "property-removed", path: "entity:notes.rating" },
								{ path: "entity:old", code: "schema-removed" },
							],
						},
					}),
				);
			}),
		testTimeout,
	);
});

layer(makeLayer({ entitlements: [] }))("plugin installation without Pro", (test) => {
	test.effect(
		"requires Pro before reading a private plugin upload",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				for (const failure of [
					yield* Effect.flip(
						service.installPrivatePlugin({
							userId,
							config: {},
							approver: false,
							uploadToken: "upload",
						}),
					),
					yield* Effect.flip(
						service.updatePrivatePlugin({
							userId,
							config: {},
							approver: false,
							contentHash: "hash",
							uploadToken: "upload",
							installationId: "installation",
						}),
					),
				]) {
					expect(failure).toEqual(entitlementRequired("pro"));
				}
				expect(yield* fake.deletedUploads).toEqual([]);
			}),
		testTimeout,
	);
});

layer(makeLayer({ archiveBytes: new Uint8Array(PLUGIN_ARCHIVE_LIMITS.maxCompressedBytes + 1) }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"rejects a private upload beyond archive container limits before persistence",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					const exit = yield* Effect.exit(
						service.installPrivatePlugin({
							userId,
							config: {},
							approver: false,
							uploadToken: "oversized",
						}),
					);
					const failure = failureOf(exit);
					assert(failure instanceof PluginRequestError);
					expect(failure.reason).toEqual({
						code: "package-archive-invalid",
						issue: "compressed-bytes-exceeded",
					});
					expect(yield* fake.persisted).toEqual([]);
					expect(yield* fake.deletedUploads).toEqual(["plugin-upload-intent"]);
				}),
			testTimeout,
		);
	},
);

layer(makeLayer({ openUploadFails: true }))("plugin installation harness", (test) => {
	test.effect(
		"maps an unavailable archive object and deletes the claimed upload",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const exit = yield* Effect.exit(
					service.installPrivatePlugin({
						userId,
						config: {},
						approver: false,
						uploadToken: "missing-object",
					}),
				);
				const failure = failureOf(exit);
				assert(failure instanceof PluginRequestError);
				expect(failure.reason).toEqual({ code: "upload-unavailable" });
				expect(yield* fake.deletedUploads).toEqual(["plugin-upload-intent"]);
			}),
		testTimeout,
	);
});

layer(makeLayer())("plugin installation harness", (test) => {
	test.effect(
		"checks update ownership before claiming the upload",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const exit = yield* Effect.exit(
					service.updatePrivatePlugin({
						userId,
						config: {},
						approver: false,
						uploadToken: "unused",
						contentHash: "unknown",
						installationId: "not-installed",
					}),
				);
				const failure = failureOf(exit);
				assert(failure instanceof PluginNotFoundError);
				expect(yield* fake.claimedUploads).toEqual([]);
			}),
		testTimeout,
	);
});

layer(makeLayer())("plugin installation harness", (test) => {
	test.effect(
		"rejects only the private manifest surfaces that cannot carry user subject",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const fixture = fixtureManifest();
				const script = requireFixtureScript();
				const manifest = privateManifest({
					hooks: fixture.hooks,
					userBootstrap: [userBootstrapEntry],
					entitySchemas: fixture.entitySchemas,
					signalSchemas: fixture.signalSchemas,
					httpOrigins: ["https://example.com"],
					scripts: [...fixture.scripts, bootstrapScript],
					relationshipSchemas: fixture.relationshipSchemas,
					httpRateLimits: [
						{ requests: 1, key: "outbound", intervalMs: 1_000, origins: ["https://example.com"] },
					],
					crons: [
						{
							slug: "hourly",
							description: "Hourly",
							scriptSlug: script.slug,
							schedule: { cron: "0 * * * *" },
						},
					],
				});
				const files = Object.fromEntries(
					manifest.scripts.map(({ entry }) => [entry, bytes("source")]),
				);
				const exit = yield* Effect.exit(
					service.installPrivatePlugin(
						recordedAsBuilt(
							withCatalogs({
								userId,
								manifest,
								config: {},
								approver: false,
								source: fixturePluginSource,
								compiledScripts: compiledScriptsFor(manifest, files),
							}),
						),
					),
				);
				const failure = failureOf(exit);
				assert(failure instanceof PluginRequestError);
				assert(failure.reason.code === "unsupported-manifest-surface");
				expect([...failure.reason.surfaces].sort(compareCodeUnits)).toEqual(["httpRateLimits"]);
			}),
		testTimeout,
	);
});

layer(makeLayer({ systemPackageIdAddedOnLock: privateManifest().metadata.packageId }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"rechecks system package UUID claims after install preparation",
			() => {
				const manifest = privateManifest();
				return Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					const failure = failureOf(
						yield* Effect.exit(
							service.installPrivatePlugin(
								recordedAsBuilt(
									withCatalogs({
										userId,
										manifest,
										config: {},
										approver: false,
										compiledScripts: [],
										source: fixturePluginSource,
									}),
								),
							),
						),
					);
					assert(failure instanceof PluginRequestError);
					expect(failure.reason).toEqual({
						code: "reserved-system-identity",
						packageId: manifest.metadata.packageId,
					});
					expect(yield* fake.persisted).toEqual([]);
				});
			},
			testTimeout,
		);
	},
);

const configuredManifest = privateManifest({
	configSchema: {
		unknownKeys: "strict",
		fields: {
			region: {
				type: "string",
				defaultValue: "eu",
				description: "Region",
				label: { key: "test.region" },
			},
			token: {
				secret: true,
				type: "string",
				description: "Token",
				label: { key: "test.token" },
				validation: { required: true },
			},
		},
	},
});

layer(makeLayer())("plugin installation harness", (test) => {
	test.effect(
		"applies config defaults and persists validated config",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				yield* service.installPrivatePlugin(
					recordedAsBuilt(
						withCatalogs({
							userId,
							approver: false,
							compiledScripts: [],
							source: fixturePluginSource,
							manifest: configuredManifest,
							config: { token: "secret-value" },
						}),
					),
				);
				expect((yield* fake.created)[0]).toMatchObject({
					config: { region: "eu", token: "secret-value" },
				});
			}),
		testTimeout,
	);
});

layer(makeLayer())("plugin installation harness", (test) => {
	test.effect(
		"rejects config missing a required value before persisting",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const exit = yield* Effect.exit(
					service.installPrivatePlugin(
						recordedAsBuilt(
							withCatalogs({
								userId,
								config: {},
								approver: false,
								compiledScripts: [],
								source: fixturePluginSource,
								manifest: configuredManifest,
							}),
						),
					),
				);
				const failure = failureOf(exit);
				assert(failure instanceof PluginRequestError);
				expect(failure.reason.code).toBe("validation-failed");
				expect(yield* fake.created).toEqual([]);
			}),
		testTimeout,
	);
});

layer(makeLayer({ privatePlugins: [privatePlugin] }))("plugin installation harness", (test) => {
	test.effect(
		"refuses a second private plugin with the same slug",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const exit = yield* Effect.exit(
					service.installPrivatePlugin(
						recordedAsBuilt(
							withCatalogs({
								userId,
								config: {},
								approver: false,
								compiledScripts: [],
								source: fixturePluginSource,
								manifest: privateManifest(),
							}),
						),
					),
				);
				const failure = failureOf(exit);
				assert(failure instanceof PluginConflictError);
				expect(failure.reason).toEqual({
					code: "already-installed",
					packageId: privatePlugin.packageId,
				});
			}),
		testTimeout,
	);
});

const configuredPlugin = storedPrivatePlugin(configuredManifest);
const configuredInstallation = installationRow({
	pluginId: configuredPlugin.id,
	config: { region: "us", token: "stored-secret" },
});

layer(makeLayer({ privatePlugins: [configuredPlugin], installations: [configuredInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"replaces config while preserving omitted secrets and returning a safe response",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					const result = yield* service.updateInstallation(userId, configuredInstallation.id, {
						sortOrder: 7,
						config: { region: "ca" },
					});

					expect((yield* fake.updated)[0]).toMatchObject({
						sortOrder: 7,
						config: { region: "ca", token: "stored-secret" },
					});
					expect(result).toEqual<unknown>({
						pluginId: configuredPlugin.id,
						id: "test/private-fixture-plugin-id-installation",
					});
				}),
			testTimeout,
		);
	},
);

layer(
	makeLayer({
		missingUpdateState: true,
		privatePlugins: [privatePlugin],
		installations: [privateInstallation],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"rejects an update when the installation write affects no row",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				for (const update of [
					Effect.asVoid(
						service.updateInstallation(userId, privateInstallation.id, { sortOrder: 1 }),
					),
					Effect.asVoid(
						service.updatePrivatePlugin(
							recordedAsBuilt(
								withCatalogs({
									userId,
									approver: false,
									compiledScripts: [],
									source: fixturePluginSource,
									manifest: privateManifest(),
									contentHash: privatePlugin.contentHash,
									installationId: privateInstallation.id,
								}),
							),
						),
					),
				]) {
					const failure = failureOf(yield* Effect.exit(update));
					assert(failure instanceof PluginNotFoundError);
					expect(failure.reason).toEqual<unknown>({
						code: "plugin-not-found",
						pluginId: privatePlugin.id,
					});
				}
				expect(yield* fake.invalidatedUsers).toEqual([]);
			}),
		testTimeout,
	);
});

layer(makeLayer({ privatePlugins: [configuredPlugin], installations: [configuredInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"applies defaults to omitted config fields and rejects invalid replacements",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					yield* service.updateInstallation(userId, configuredInstallation.id, { config: {} });
					expect((yield* fake.updated)[0]).toMatchObject({ config: { region: "eu" } });

					const failure = failureOf(
						yield* Effect.exit(
							service.updateInstallation(userId, configuredInstallation.id, {
								config: { region: 42 },
							}),
						),
					);
					expect(failure).toMatchObject({
						_tag: "PluginRequestError",
						reason: { code: "validation-failed" },
					});
					expect(yield* fake.updated).toHaveLength(1);
				}),
			testTimeout,
		);
	},
);

layer(makeLayer({ installations: [exampleSystemInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"allows system controls but rejects system config changes",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					yield* fake.loadSystemPlugin(exampleSystemPlugin);

					yield* service.updateInstallation(userId, exampleSystemInstallation.id, {
						sortOrder: 4,
						isHidden: true,
					});
					expect(
						failureOf(
							yield* Effect.exit(
								service.updateInstallation(userId, exampleSystemInstallation.id, { config: {} }),
							),
						),
					).toMatchObject({
						_tag: "PluginConflictError",
						reason: { code: "system-plugin", pluginId: exampleSystemPlugin.id },
					});
					expect(yield* fake.foldChecks).toEqual([`${userId}:${exampleSystemPlugin.id}`]);
				}),
			testTimeout,
		);
	},
);

layer(
	makeLayer({
		privatePlugins: [configuredPlugin],
		installations: [
			installationRow({
				isHidden: true,
				health: "installing",
				pluginId: configuredPlugin.id,
				config: { region: "eu", token: "stored-secret" },
			}),
		],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"rejects enabling an unready installation",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				expect(
					failureOf(
						yield* Effect.exit(
							service.updateInstallation(userId, configuredInstallation.id, { isHidden: false }),
						),
					),
				).toMatchObject({
					_tag: "PluginConflictError",
					reason: { health: "installing", code: "installation-not-ready" },
				});
			}),
		testTimeout,
	);
});

const operationScript = {
	...emptySandboxExecutionMetadata,
	name: "Fixture Operation",
	slug: "operation.fixture",
	kind: "operation" as const,
	entry: "backend/operations/operation.sandbox.ts",
};

const operationScriptSource = `import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";

export default defineOperation({
	name: "Fixture Operation",
	slug: "operation.fixture",
	output: Schema.Null,
	input: Schema.Unknown,
	run: () => Effect.succeed({ output: null }),
});
`;

const upgradedOperationManifest: PluginManifest = {
	...configuredManifest,
	scripts: [operationScript],
	metadata: { ...configuredManifest.metadata, version: "2.0.0" },
	operations: [
		{
			input: {},
			slug: "run.fixture",
			demoAccess: "allowed",
			output: { type: "null" },
			title: "Fixture operation",
			description: "Run fixture",
			scriptSlug: operationScript.slug,
			hints: { idempotent: true, destructive: false },
		},
	],
};
const upgradedOperationPlugin = storedPrivatePlugin({
	...upgradedOperationManifest,
	metadata: configuredManifest.metadata,
});
const upgradedOperationInstallation = installationRow({
	pluginId: upgradedOperationPlugin.id,
	config: { region: "us", token: "stored-secret" },
});

layer(
	makeLayer({
		privatePlugins: [upgradedOperationPlugin],
		installations: [upgradedOperationInstallation],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"updates source while retaining plugin, installation, and omitted secret config",
		() => {
			const nextManifest = upgradedOperationManifest;
			const installation = upgradedOperationInstallation;
			return Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const result = yield* service.updatePrivatePlugin(
					recordedAsBuilt(
						withCatalogs({
							userId,
							approver: false,
							manifest: nextManifest,
							config: { region: "ca" },
							source: fixturePluginSource,
							contentHash: upgradedOperationPlugin.contentHash,
							installationId: `${upgradedOperationPlugin.id}-installation`,
							compiledScripts: compiledScriptsFor(nextManifest, {
								[operationScript.entry]: bytes(operationScriptSource),
							}),
						}),
					),
				);

				const persisted = yield* fake.persisted;
				expect(persisted).toHaveLength(1);
				expect(persisted[0]).toMatchObject({
					plugin: { metadata: { version: "2.0.0" } },
					identity: { scope: "user", ownerId: userId },
				});
				expect((yield* fake.updated)[0]).toMatchObject({
					id: installation.id,
					config: { region: "ca", token: "stored-secret" },
				});
				expect(result).toEqual<unknown>({
					status: "active",
					id: installation.id,
					pluginId: upgradedOperationPlugin.id,
				});
				expect(yield* fake.retirementEvents).toEqual([]);
			});
		},
		testTimeout,
	);
});

layer(makeLayer({ privatePlugins: [configuredPlugin], installations: [configuredInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"rejects changed identity but activates an upgrade needing configuration",
			() => {
				const nextManifest: PluginManifest = {
					...configuredManifest,
					metadata: { ...configuredManifest.metadata, version: "2.0.0" },
					configSchema: {
						...configuredManifest.configSchema,
						fields: {
							...configuredManifest.configSchema.fields,
							endpoint: {
								type: "string",
								validation: { required: true },
								label: { key: "test.endpoint" },
								description: "Required endpoint",
							},
						},
					},
				};
				return Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					const changedSlug = failureOf(
						yield* Effect.exit(
							service.updatePrivatePlugin(
								recordedAsBuilt(
									withCatalogs({
										userId,
										approver: false,
										compiledScripts: [],
										source: fixturePluginSource,
										contentHash: configuredPlugin.contentHash,
										installationId: configuredInstallation.id,
										manifest: {
											...configuredManifest,
											metadata: {
												...configuredManifest.metadata,
												packageId: testPluginPackageId(),
											},
										},
									}),
								),
							),
						),
					);
					expect(changedSlug).toMatchObject({
						_tag: "PluginRequestError",
						reason: { code: "package-id-mismatch" },
					});
					expect(yield* fake.persisted).toEqual([]);

					const invalidConfig = yield* service.updatePrivatePlugin(
						recordedAsBuilt(
							withCatalogs({
								userId,
								approver: false,
								compiledScripts: [],
								manifest: nextManifest,
								source: fixturePluginSource,
								contentHash: configuredPlugin.contentHash,
								installationId: configuredInstallation.id,
							}),
						),
					);
					expect(invalidConfig.status).toBe("active");
					expect((yield* fake.persisted).map(({ plugin }) => plugin)).toEqual([nextManifest]);
					expect(yield* fake.healthUpdates).toMatchObject([
						{ id: configuredInstallation.id, health: "needs-configuration" },
					]);
					expect(yield* fake.updated).toEqual([]);
				});
			},
			testTimeout,
		);
	},
);

const unconfiguredInstallation = installationRow({
	isHidden: true,
	config: { region: "us" },
	pluginId: configuredPlugin.id,
	health: "needs-configuration",
});

layer(makeLayer({ privatePlugins: [configuredPlugin], installations: [unconfiguredInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"validates reconfiguration before enabling newly compatible definitions",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					expect(
						failureOf(
							yield* Effect.exit(
								service.updateInstallation(userId, configuredInstallation.id, { isHidden: false }),
							),
						),
					).toMatchObject({ _tag: "PluginRequestError", reason: { code: "validation-failed" } });
					expect(yield* fake.updated).toEqual([]);
					yield* service.updateInstallation(userId, configuredInstallation.id, {
						isHidden: false,
						config: { token: "replacement-secret" },
					});
					expect(yield* fake.updated).toMatchObject([
						{
							isHidden: false,
							id: unconfiguredInstallation.id,
							config: { region: "eu", token: "replacement-secret" },
						},
					]);
				}),
			testTimeout,
		);
	},
);

layer(makeLayer({ installations: [exampleSystemInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"rejects package updates for system plugins",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					yield* fake.loadSystemPlugin(exampleSystemPlugin);

					expect(
						failureOf(
							yield* Effect.exit(
								service.updatePrivatePlugin(
									recordedAsBuilt(
										withCatalogs({
											userId,
											approver: false,
											compiledScripts: [],
											source: fixturePluginSource,
											manifest: exampleSystemPlugin.manifest,
											contentHash: exampleSystemPlugin.contentHash,
											installationId: `${exampleSystemPlugin.id}-installation`,
										}),
									),
								),
							),
						),
					).toMatchObject({
						_tag: "PluginConflictError",
						reason: { code: "system-plugin", pluginId: exampleSystemPlugin.id },
					});
				}),
			testTimeout,
		);
	},
);

layer(makeLayer())("plugin installation harness", (test) => {
	test.effect(
		"installs a private package in installing health and dispatches its lifecycle once",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const installed = yield* service.installPrivatePlugin(
					recordedAsBuilt(
						withCatalogs({
							userId,
							config: {},
							approver: false,
							compiledScripts: [],
							source: fixturePluginSource,
							manifest: privateManifest(),
						}),
					),
				);
				assert(installed.status === "active");
				expect((yield* fake.created)[0]).toMatchObject({ health: "installing" });
				expect(yield* fake.dispatched).toEqual([installed.id]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		dispatchFails: true,
		pendingLifecycle: ["test/private-fixture-plugin-id-installation"],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"keeps a failed dispatch pending for reconciliation",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				const installed = yield* service.installPrivatePlugin(
					recordedAsBuilt(
						withCatalogs({
							userId,
							config: {},
							approver: false,
							compiledScripts: [],
							source: fixturePluginSource,
							manifest: privateManifest(),
						}),
					),
				);
				expect(yield* fake.dispatched).toHaveLength(1);
				yield* service.dispatchPendingInstallationLifecycle();
				expect(yield* fake.dispatched).toHaveLength(2);
				expect(yield* fake.healthUpdates).toEqual([]);
				expect(installed.status).toBe("active");
			}),
		testTimeout,
	);
});

layer(makeLayer({ privatePlugins: [privatePlugin], installations: [privateInstallation] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"accepts user bootstrap declarations for a private package update",
			() => {
				const nextManifest = privateManifest({
					scripts: [bootstrapScript],
					userBootstrap: [userBootstrapEntry],
					metadata: { ...privateManifest().metadata, version: "2.0.0" },
				});
				const files = { [bootstrapScript.entry]: bytes(bootstrapScriptSource) };
				return Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					const updated = yield* service.updatePrivatePlugin(
						recordedAsBuilt(
							withCatalogs({
								userId,
								approver: false,
								manifest: nextManifest,
								source: fixturePluginSource,
								contentHash: privatePlugin.contentHash,
								installationId: privateInstallation.id,
								compiledScripts: compiledScriptsFor(nextManifest, files),
							}),
						),
					);
					expect(updated).toEqual<unknown>({ status: "pending", pluginId: privatePlugin.id });
					expect(yield* fake.dispatched).toEqual([]);
				});
			},
			testTimeout,
		);
	},
);

const shippedConflict = (issue: string) => `Conflicts with the shipped plugin set: ${issue}`;

const newerPlugin = releasedPlugin("11.3.0");
const currentPlugin = releasedPlugin("11.2.0");
layer(
	makeLayer({
		retainedManifests: unreadableManifests,
		privatePlugins: [newerPlugin, unreadablePlugin, currentPlugin],
		installations: [newerPlugin, unreadablePlugin, currentPlugin].map(({ id }) =>
			installationRow({ pluginId: id, isInitialized: true }),
		),
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"turns off private plugins whose retained revision this release cannot run",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				yield* service
					.reconcileSystemInstallations()
					.pipe(Effect.provideService(ServerRelease, "11.2.0"));
				expect(yield* fake.healthUpdates).toEqual([
					{ pluginId: newerPlugin.id, incompatibilityReason: "ryot-upgrade-required" },
					{ pluginId: unreadablePlugin.id, incompatibilityReason: "rebuild-required" },
				]);
				expect(yield* fake.invalidatedUsers).toEqual([userId, userId]);
			}),
		testTimeout,
	);
});

layer(makeLayer(unreadableOptions))("plugin installation harness", (test) => {
	test.effect(
		"keeps the retained revision when Ryot cannot verify that an upgrade is additive",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeInstallationDependencies;
				const service = yield* PluginInstallationService;
				assertExitFails(
					yield* Effect.exit(
						service.updatePrivatePlugin(
							recordedAsBuilt(
								withCatalogs({
									userId,
									approver: false,
									compiledScripts: [],
									source: fixturePluginSource,
									manifest: unreadablePlugin.manifest,
									contentHash: unreadablePlugin.contentHash,
									installationId: unreadableInstallation.id,
								}),
							),
						),
					),
					new PluginRequestError({ reason: { code: "rebuild-required" } }),
				);
				expect(yield* fake.persisted).toEqual([]);
				expect(yield* fake.healthUpdates).toEqual([]);
			}),
		testTimeout,
	);
});

const pendingLifecycle = ["installation-a", "installation-b", "installation-c"];

layer(makeLayer({ pendingLifecycle, dispatchFailsFor: ["installation-b"] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"dispatches every pending installation and keeps going after a failed dispatch",
			() =>
				Effect.gen(function* () {
					const fake = yield* FakeInstallationDependencies;
					const service = yield* PluginInstallationService;
					yield* service.dispatchPendingInstallationLifecycle();
					expect([...(yield* fake.dispatched)].sort()).toEqual(pendingLifecycle);
				}),
			testTimeout,
		);
	},
);

const provisionedEveryUser = Array.from(
	{ length: 250 },
	(_, index) => `installation-${String(index).padStart(3, "0")}`,
);

layer(makeLayer({ pendingLifecycle: provisionedEveryUser }))((test) => {
	test.effect("dispatches pending installations past the first page in one sweep", () =>
		Effect.gen(function* () {
			const fake = yield* FakeInstallationDependencies;
			const service = yield* PluginInstallationService;
			yield* service.dispatchPendingInstallationLifecycle();
			expect([...(yield* fake.dispatched)].sort()).toEqual(provisionedEveryUser);
		}),
	);
});

const incompatibleInstallation = installationRow({
	isInitialized: true,
	health: "incompatible",
	pluginId: privatePlugin.id,
	incompatibilityReason: "package-identity-conflict",
	healthReason: shippedConflict("Shipped plugins already use the slug 'private-fixture'"),
});

layer(
	makeLayer({
		privatePlugins: [privatePlugin],
		installations: [
			{ ...incompatibleInstallation, incompatibilityReason: "package-identity-conflict" },
		],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"does not clear quarantine when a declared dependency is unavailable",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const fake = yield* FakeInstallationDependencies;
				const failure = failureOf(
					yield* Effect.exit(
						service.updatePrivatePlugin(
							recordedAsBuilt(
								withCatalogs({
									userId,
									approver: false,
									compiledScripts: [],
									source: fixturePluginSource,
									contentHash: privatePlugin.contentHash,
									installationId: incompatibleInstallation.id,
									manifest: privateManifest({
										dependencies: { missing: { scope: "user", packageId: testPluginPackageId() } },
									}),
								}),
							),
						),
					),
				);
				expect(failure).toMatchObject({
					_tag: "PluginRequestError",
					reason: {
						code: "validation-failed",
						diagnostics: [{ message: stringContaining("is unavailable") }],
					},
				});
				expect(yield* fake.persisted).toEqual([]);
				expect(yield* fake.healthUpdates).toEqual([]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		privatePlugins: [privatePlugin],
		installations: [{ ...incompatibleInstallation, isInitialized: false }],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"recovers incomplete initialization with a fresh activation and the existing lifecycle dispatcher",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const fake = yield* FakeInstallationDependencies;
				yield* service.updatePrivatePlugin(
					recordedAsBuilt(
						withCatalogs({
							userId,
							approver: false,
							compiledScripts: [],
							source: fixturePluginSource,
							manifest: privatePlugin.manifest,
							contentHash: privatePlugin.contentHash,
							installationId: incompatibleInstallation.id,
						}),
					),
				);
				expect(yield* fake.activationRotations).toEqual([
					{
						ownerId: userId,
						pluginId: privatePlugin.id,
						expectedActivationId: privatePlugin.activationId,
					},
				]);
				expect(yield* fake.healthUpdates).toEqual([
					{ healthReason: null, health: "installing", id: incompatibleInstallation.id },
				]);
				expect(yield* fake.lifecycleDispatches).toEqual([
					{ activationId: "recovered-activation", installationId: incompatibleInstallation.id },
				]);
			}),
		testTimeout,
	);
});

const hiddenQuarantine = {
	...incompatibleInstallation,
	isHidden: true,
	activeConfigRevisionId: "retained-config",
};

layer(makeLayer({ privatePlugins: [privatePlugin], installations: [hiddenQuarantine] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"re-enables an initialized private installation from its retained artifacts without reseeding",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginInstallationService;
					const fake = yield* FakeInstallationDependencies;
					yield* service
						.updateInstallation(userId, hiddenQuarantine.id, { isHidden: false })
						.pipe(Effect.provideService(ServerRelease, privatePlugin.manifest.ryotRelease));
					expect(yield* fake.artifactReadScopes).toEqual(["root"]);
					expect(yield* fake.builds).toEqual([]);
					expect(yield* fake.queuedJobs).toEqual([]);
					expect(yield* fake.updated).toMatchObject([{ isHidden: false, id: hiddenQuarantine.id }]);
					expect(yield* fake.healthUpdates).toEqual([
						{ health: "ready", healthReason: null, id: hiddenQuarantine.id },
					]);
					expect(yield* fake.activationRotations).toEqual([]);
					expect(yield* fake.lifecycleDispatches).toEqual([]);
					expect(yield* fake.persisted).toEqual([]);
				}),
			testTimeout,
		);
	},
);

const currentQuarantine = { ...hiddenQuarantine, pluginId: currentPlugin.id };

layer(makeLayer({ privatePlugins: [currentPlugin], installations: [currentQuarantine] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"re-enables a retained revision on a later release and queues its rebuild",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginInstallationService;
					const fake = yield* FakeInstallationDependencies;
					const enable = service.updateInstallation(userId, currentQuarantine.id, {
						isHidden: false,
					});
					yield* enable.pipe(Effect.provideService(ServerRelease, "11.3.0"));
					expect(yield* fake.queuedJobs).toEqual(["plugin-revision-rebuild"]);
					expect(yield* fake.artifactReadScopes).toEqual(["root"]);
					expect(yield* fake.builds).toEqual([]);
				}),
			testTimeout,
		);
	},
);

const upgradeQuarantine = {
	...hiddenQuarantine,
	pluginId: newerPlugin.id,
	incompatibilityReason: "ryot-upgrade-required" as const,
};

layer(makeLayer({ privatePlugins: [newerPlugin], installations: [upgradeQuarantine] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"keeps a plugin off until the running release can run its retained revision",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginInstallationService;
					const fake = yield* FakeInstallationDependencies;
					const enable = service.updateInstallation(userId, upgradeQuarantine.id, {
						isHidden: false,
					});
					assertExitFails(
						yield* Effect.exit(enable.pipe(Effect.provideService(ServerRelease, "11.2.0"))),
						new PluginRequestError({
							reason: { release: "11.3.0", code: "ryot-upgrade-required" },
						}),
					);
					expect(yield* fake.updated).toEqual([]);
					expect(
						yield* enable.pipe(Effect.provideService(ServerRelease, "11.3.0")),
					).toEqual<unknown>({ id: upgradeQuarantine.id, pluginId: newerPlugin.id });
					expect(yield* fake.healthUpdates).toEqual([
						{ health: "ready", healthReason: null, id: upgradeQuarantine.id },
					]);
				}),
			testTimeout,
		);
	},
);

layer(
	makeLayer({
		privatePlugins: [privatePlugin],
		installations: [{ ...hiddenQuarantine, isInitialized: false }],
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"re-enables partial initialization under a fresh lifecycle activation while preserving local identity",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const fake = yield* FakeInstallationDependencies;
				yield* service.updateInstallation(userId, hiddenQuarantine.id, {
					sortOrder: 7,
					isHidden: false,
				});
				expect(yield* fake.updated).toMatchObject([
					{ sortOrder: 7, isHidden: false, id: hiddenQuarantine.id },
				]);
				expect(yield* fake.activationRotations).toEqual([
					{
						ownerId: userId,
						pluginId: privatePlugin.id,
						expectedActivationId: privatePlugin.activationId,
					},
				]);
				expect(yield* fake.healthUpdates).toEqual([
					{ healthReason: null, health: "installing", id: hiddenQuarantine.id },
				]);
				expect(yield* fake.lifecycleDispatches).toEqual([
					{ installationId: hiddenQuarantine.id, activationId: "recovered-activation" },
				]);
				expect(yield* fake.persisted).toEqual([]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		privatePlugins: [privatePlugin],
		installations: [hiddenQuarantine],
		reservedPackageIds: new Set([privatePlugin.packageId]),
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"does not re-enable a private UUID reserved by bundled deployment configuration",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const fake = yield* FakeInstallationDependencies;
				expect(
					failureOf(
						yield* Effect.exit(
							service.updateInstallation(userId, hiddenQuarantine.id, { isHidden: false }),
						),
					),
				).toMatchObject({
					_tag: "PluginConflictError",
					reason: {
						pluginId: privatePlugin.id,
						code: "package-identity-conflict",
						packageId: privatePlugin.packageId,
					},
				});
				expect(yield* fake.updated).toEqual([]);
				expect(yield* fake.healthUpdates).toEqual([]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		privatePlugins: [privatePlugin],
		installations: [hiddenQuarantine],
		systemPackageIdAddedOnLock: privatePlugin.packageId,
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"rechecks system UUID claims after retained archive validation",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const fake = yield* FakeInstallationDependencies;
				expect(
					failureOf(
						yield* Effect.exit(
							service.updateInstallation(userId, hiddenQuarantine.id, { isHidden: false }),
						),
					),
				).toMatchObject({
					_tag: "PluginConflictError",
					reason: { code: "package-identity-conflict" },
				});
				expect(yield* fake.artifactReadScopes).toEqual(["root"]);
				expect(yield* fake.updated).toEqual([]);
				expect(yield* fake.healthUpdates).toEqual([]);
			}),
		testTimeout,
	);
});

for (const changed of [
	{ currentPrivatePluginOnLock: { ...privatePlugin, contentHash: "changed-source" } },
	{ currentPrivatePluginOnLock: { ...privatePlugin, activationId: "changed-activation" } },
	{ currentInstallationOnLock: { ...hiddenQuarantine, activeConfigRevisionId: "changed-config" } },
	{ currentInstallationOnLock: { ...hiddenQuarantine, incompatibilityReason: null } },
	{ currentInstallationOnLock: { ...hiddenQuarantine, isInitialized: false } },
	{ activeRevisionChanged: true },
]) {
	layer(
		makeLayer({ ...changed, privatePlugins: [privatePlugin], installations: [hiddenQuarantine] }),
	)("plugin installation harness", (test) => {
		test.effect(
			`rejects changed retained recovery proof ${Object.keys(changed).join()}`,
			() =>
				Effect.gen(function* () {
					const service = yield* PluginInstallationService;
					const fake = yield* FakeInstallationDependencies;
					expect(
						failureOf(
							yield* Effect.exit(
								service.updateInstallation(userId, hiddenQuarantine.id, { isHidden: false }),
							),
						),
					).toMatchObject({
						_tag: "PluginConflictError",
						reason: { code: "source-revision-stale" },
					});
					expect(yield* fake.updated).toEqual([]);
					expect(yield* fake.healthUpdates).toEqual([]);
					expect(yield* fake.activationRotations).toEqual([]);
				}),
			testTimeout,
		);
	});
}

layer(
	makeLayer({
		privatePlugins: [privatePlugin],
		installations: [hiddenQuarantine],
		retainedArtifacts: {
			catalogs: manifestCatalogs(privateManifest()),
			compiledScripts: [{ javascript: "export {};", entry: "unexpected.sandbox.js" }],
		},
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"does not clear quarantine when retained compiled artifacts disagree with the manifest",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const fake = yield* FakeInstallationDependencies;
				expect(
					failureOf(
						yield* Effect.exit(
							service.updateInstallation(userId, hiddenQuarantine.id, { isHidden: false }),
						),
					),
				).toMatchObject({ _tag: "PluginRequestError", reason: { code: "validation-failed" } });
				expect(yield* fake.artifactReadScopes).toEqual(["root"]);
				expect(yield* fake.updated).toEqual([]);
				expect(yield* fake.healthUpdates).toEqual([]);
			}),
		testTimeout,
	);
});

const configuredQuarantine = {
	...configuredInstallation,
	isHidden: true,
	health: "incompatible" as const,
	incompatibilityReason: "package-identity-conflict" as const,
};
layer(
	makeLayer({
		privatePlugins: [configuredPlugin],
		installations: [configuredQuarantine],
		reservedPackageIds: new Set([configuredPlugin.packageId]),
	}),
)("plugin installation harness", (test) => {
	test.effect(
		"allows hide and config patches without recovering a quarantined installation",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const fake = yield* FakeInstallationDependencies;
				yield* service.updateInstallation(userId, configuredQuarantine.id, {
					isHidden: true,
					config: { region: "ca" },
				});
				expect(yield* fake.updated).toMatchObject([
					{
						isHidden: true,
						id: configuredQuarantine.id,
						config: { region: "ca", token: "stored-secret" },
					},
				]);
				expect(yield* fake.artifactReadScopes).toEqual([]);
				expect(yield* fake.healthUpdates).toEqual([]);
				expect(yield* fake.activationRotations).toEqual([]);
				expect(yield* fake.lifecycleDispatches).toEqual([]);
			}),
		testTimeout,
	);
});

layer(makeLayer({ privatePlugins: [privatePlugin], installations: [hiddenQuarantine] }))(
	"plugin installation harness",
	(test) => {
		test.effect(
			"allows a compatible initialized package update to recover without changing installation identity",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginInstallationService;
					const fake = yield* FakeInstallationDependencies;
					const manifest = {
						...privatePlugin.manifest,
						metadata: { ...privatePlugin.manifest.metadata, version: "2.0.0" },
					};
					yield* service.updatePrivatePlugin(
						recordedAsBuilt(
							withCatalogs({
								userId,
								manifest,
								approver: false,
								compiledScripts: [],
								source: fixturePluginSource,
								installationId: hiddenQuarantine.id,
								contentHash: privatePlugin.contentHash,
							}),
						),
					);
					expect((yield* fake.persisted)[0]).toMatchObject({
						identity: { pluginId: privatePlugin.id },
						plugin: { metadata: { version: "2.0.0" } },
					});
					expect(yield* fake.healthUpdates).toEqual([
						{ health: "ready", healthReason: null, id: hiddenQuarantine.id },
					]);
					expect(yield* fake.activationRotations).toEqual([]);
					expect(yield* fake.lifecycleDispatches).toEqual([]);
				}),
			testTimeout,
		);
	},
);
