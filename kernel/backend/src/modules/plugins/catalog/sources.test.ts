import { describe, expect } from "bun:test";

import type { PluginManifest } from "@ryot-app/contract/modules/plugins/manifest";
import { PluginId, PluginPackageId, UserId } from "@ryot-app/contract/schema/brands";
import { testPluginPackageId } from "@ryot-app/contract/testing";
import { kernelMessage } from "@ryot-app/kernel-messages/message";
import { assert } from "@ryot-app/testing/assert";
import { arrayContaining } from "@ryot-app/testing/matchers";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Effect } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { PluginConfigRevisions } from "../configuration/revisions";
import { PluginInstallationRepository } from "../installations/repository";
import { PluginRepository } from "../packages/repository";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "../packages/revision.test-support";
import { SourceCatalog } from "./sources";

const owner = UserId.make("owner");
const packageWithSources = (slug: string, version = "v1", packageId = testPluginPackageId()) => {
	const plugin = revisionPackage(slug, version, undefined, packageId);
	return {
		...plugin,
		manifest: {
			...plugin.manifest,
			importSources: ["zeta", "alpha"].map((name) => ({
				slug: `${slug}-${name}`,
				workflowSlug: `${slug}-flow`,
				name: { key: `test.${name}` },
				description: { key: "test.import-source" },
				inputSchema: { fields: {}, unknownKeys: "strict" as const },
			})),
		},
	};
};

const clashingSources = (slug: string) => {
	const plugin = packageWithSources(slug);
	return {
		...plugin,
		manifest: {
			...plugin.manifest,
			importSources: plugin.manifest.importSources.map((source) =>
				Object.assign({}, source, { slug: source.slug.replace(`${slug}-`, "shared-") }),
			),
		},
	};
};

describe("revision-backed import sources", () => {
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"lists system and private sources in stable order with executable workflow status",
			() =>
				Effect.gen(function* () {
					yield* installRevisionPackage(
						packageWithSources("zebra", "v1", PluginPackageId.make("test/zebra")),
					);
					yield* installRevisionPackage(
						packageWithSources("apple", "v1", PluginPackageId.make("test/apple")),
						owner,
					);
					const catalog = yield* SourceCatalog.make;
					const rows = yield* catalog.listUploads(owner);
					expect(rows.map(({ source }) => source.slug)).toEqual([
						"apple-alpha",
						"apple-zeta",
						"zebra-alpha",
						"zebra-zeta",
					]);
					expect(rows.every(({ script }) => script !== null)).toBe(true);
				}),
			testTimeout,
		);
	});
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"carries immutable config references without exposing private configuration",
			() =>
				Effect.gen(function* () {
					const installed = yield* installRevisionPackage(packageWithSources("notes"), owner);
					const installations = yield* PluginInstallationRepository;
					const state = yield* installations.updateState({
						sortOrder: 0,
						isHidden: false,
						id: installed.installation.id,
						config: { token: "private-catalog-token" },
					});
					const catalog = yield* SourceCatalog.make;
					const reference = {
						slug: "notes-alpha",
						owner: { kind: "plugin" as const, pluginId: PluginId.make(installed.pluginId) },
					};
					const resolved = yield* catalog.resolveUpload(owner, reference);
					assert(resolved?.script);
					expect(resolved.source.installationId).toBe(installed.installation.id);
					expect(resolved.source.configContext).toMatchObject({
						kind: "revision",
						ownerUserId: owner,
						pluginRevisionId: installed.revisionId,
						pluginConfigRevisionId: state?.activeConfigRevisionId,
					});
					expect(resolved.script.pluginRevisionId).toBe(
						resolved.source.configContext.pluginRevisionId,
					);
					expect(resolved.source).not.toHaveProperty("config");
					expect(resolved.source.configContext).not.toHaveProperty("config");
					expect(yield* catalog.resolveUpload(UserId.make("recipient"), reference)).toBeNull();
				}),
			testTimeout,
		);
	});
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"resolves matching source and workflow pins after a package upgrade",
			() =>
				Effect.gen(function* () {
					const original = packageWithSources("notes", "v1");
					const installed = yield* installRevisionPackage(original, owner);
					const catalog = yield* SourceCatalog.make;
					const reference = {
						slug: "notes-alpha",
						owner: { kind: "plugin" as const, pluginId: PluginId.make(installed.pluginId) },
					};
					const before = yield* catalog.resolveUpload(owner, reference);
					const next = packageWithSources("notes", "v2");
					const upgraded = yield* installRevisionPackage(
						{
							...next,
							manifest: {
								...next.manifest,
								metadata: {
									...next.manifest.metadata,
									packageId: original.manifest.metadata.packageId,
								},
							},
						},
						owner,
					);
					const after = yield* catalog.resolveUpload(owner, reference);
					assert(before?.script && after?.script);
					expect(after.script.pluginRevisionId).toBe(upgraded.revisionId);
					expect(after.source.configContext.pluginRevisionId).toBe<unknown>(
						after.script.pluginRevisionId,
					);
					expect(after.script.id).not.toBe(before.script.id);
				}),
			testTimeout,
		);
	});
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"selects independent same-name sources by exact owner",
			() =>
				Effect.gen(function* () {
					const privatePackage = clashingSources("whiskey");
					const privatePlugin = yield* installRevisionPackage(privatePackage, owner);
					const systemPackage = clashingSources("whiskey");
					const system = yield* installRevisionPackage({
						...systemPackage,
						manifest: {
							...systemPackage.manifest,
							metadata: { ...systemPackage.manifest.metadata, packageId: testPluginPackageId() },
						},
					});
					const catalog = yield* SourceCatalog.make;
					expect(
						(yield* catalog.listUploads(owner)).map(({ source }) => [source.slug, source.pluginId]),
					).toEqual<unknown>(
						arrayContaining([
							["shared-alpha", privatePlugin.pluginId],
							["shared-zeta", privatePlugin.pluginId],
							["shared-alpha", system.pluginId],
							["shared-zeta", system.pluginId],
						]),
					);
					expect(yield* catalog.listUploads(owner)).toHaveLength(4);
					expect(
						(yield* catalog.resolveUpload(owner, {
							slug: "shared-alpha",
							owner: { kind: "plugin", pluginId: PluginId.make(system.pluginId) },
						}))?.source.pluginId,
					).toBe(system.pluginId);
					expect(
						(yield* catalog.resolveUpload(owner, {
							slug: "shared-alpha",
							owner: { kind: "plugin", pluginId: PluginId.make(privatePlugin.pluginId) },
						}))?.source.installationId,
					).toBe(privatePlugin.installation.id);
					expect(
						yield* catalog.resolveUpload(owner, {
							slug: "shared-alpha",
							owner: { kind: "kernel" },
						}),
					).toBeNull();
				}),
			testTimeout,
		);
	});
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"carries only the configured key names of the system environment revision",
			() =>
				Effect.gen(function* () {
					const installed = yield* installRevisionPackage(packageWithSources("notes"));
					const catalog = yield* SourceCatalog.make;
					const configuredKeys = catalog
						.resolveUpload(owner, {
							slug: "notes-alpha",
							owner: { kind: "plugin", pluginId: PluginId.make(installed.pluginId) },
						})
						.pipe(Effect.map((resolved) => resolved?.source.configuredPluginConfigKeys));
					expect(yield* configuredKeys).toEqual([]);
					const configRevisionId = yield* (yield* PluginConfigRevisions).create({
						ownerUserId: null,
						scope: "environment",
						pluginInstallationId: null,
						pluginRevisionId: installed.revisionId,
						properties: { token: "environment-secret" },
					});
					yield* (yield* PluginRepository).setEnvironmentConfigRevision(
						installed.pluginId,
						configRevisionId,
					);
					expect(yield* configuredKeys).toEqual(["token"]);
					const [stored] = yield* (yield* DatabaseSession).run((db) =>
						db
							.select({ configuredKeys: tables.pluginConfigRevision.configuredKeys })
							.from(tables.pluginConfigRevision)
							.where(eq(tables.pluginConfigRevision.id, configRevisionId)),
					);
					expect(stored).toEqual({ configuredKeys: ["token"] });
				}),
			testTimeout,
		);
	});
});

const packageWithProviders = (slug: string, version = "v1", packageId = testPluginPackageId()) => {
	const plugin = revisionPackage(slug, version, undefined, packageId);
	const integrationProviders: PluginManifest["integrationProviders"] = [
		{
			lot: "push",
			slug: `${slug}-push`,
			name: { key: "test.push" },
			settingsSchema: { fields: {} },
			description: { key: "test.push" },
		},
		{
			lot: "sink",
			slug: `${slug}-sink`,
			name: { key: "test.sink" },
			scriptSlug: `${slug}.task`,
			settingsSchema: { fields: {} },
			description: { key: "test.sink" },
		},
		{
			lot: "yank",
			slug: `${slug}-yank`,
			name: { key: "test.yank" },
			scriptSlug: `${slug}.task`,
			settingsSchema: { fields: {} },
			description: { key: "test.yank" },
		},
	];
	return { ...plugin, manifest: { ...plugin.manifest, integrationProviders } };
};

const clashingProviders = (slug: string) => {
	const plugin = packageWithProviders(slug);
	return {
		...plugin,
		manifest: {
			...plugin.manifest,
			integrationProviders: plugin.manifest.integrationProviders.map((provider) =>
				Object.assign({}, provider, { slug: `shared-${provider.lot}` }),
			),
		},
	};
};

describe("revision-backed integration providers", () => {
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"lists providers by plugin and slug and resolves each lot's executable declaration",
			() =>
				Effect.gen(function* () {
					yield* installRevisionPackage(
						packageWithProviders("zebra", "v1", PluginPackageId.make("test/zebra")),
					);
					yield* installRevisionPackage(
						packageWithProviders("apple", "v1", PluginPackageId.make("test/apple")),
						owner,
					);
					const catalog = yield* SourceCatalog.make;
					const rows = yield* catalog.listIntegrations(owner);
					expect(rows.map(({ source }) => source.slug)).toEqual([
						"apple-push",
						"apple-sink",
						"apple-yank",
						"zebra-push",
						"zebra-sink",
						"zebra-yank",
					]);
					for (const { script, source: provider } of rows) {
						if (provider.capability === "push") {
							expect(script).toBeNull();
						} else {
							expect(script?.pluginRevisionId).toBe(provider.configContext.pluginRevisionId);
						}
					}
				}),
			testTimeout,
		);
	});
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"requires the caller's exact installation and excludes other users' private providers",
			() =>
				Effect.gen(function* () {
					const first = yield* installRevisionPackage(packageWithProviders("notes"), owner);
					const second = yield* installRevisionPackage(
						packageWithProviders("notes"),
						UserId.make("recipient"),
					);
					const catalog = yield* SourceCatalog.make;
					expect(
						(yield* catalog.resolveOwnedIntegration(owner, "notes-sink", second.installation.id))
							?.source,
					).toBeUndefined();
					expect(
						yield* catalog.resolveOwnedIntegration(owner, "notes-sink", second.installation.id),
					).toBeNull();
					const resolved = yield* catalog.resolveOwnedIntegration(
						owner,
						"notes-sink",
						first.installation.id,
					);
					assert(resolved?.script);
					expect(resolved.script.pluginRevisionId).toBe(first.revisionId);
					expect(resolved.source.configContext.ownerUserId).toBe(owner);
				}),
			testTimeout,
		);
	});
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"names the kernel data-json provider and the caller's own plugin providers",
			() =>
				Effect.gen(function* () {
					const installed = yield* installRevisionPackage(packageWithProviders("notes"), owner);
					const other = yield* installRevisionPackage(
						packageWithProviders("notes"),
						UserId.make("recipient"),
					);
					const catalog = yield* SourceCatalog.make;
					expect(yield* catalog.findIntegrationName(owner, "data-json", null)).toEqual(
						kernelMessage("definition.integration-provider.data-json.name"),
					);
					expect(
						yield* catalog.findIntegrationName(owner, "notes-sink", installed.installation.id),
					).toMatchObject({ key: "test.sink" });
					expect(yield* catalog.findIntegrationName(owner, "notes-sink", null)).toBeNull();
					expect(
						yield* catalog.findIntegrationName(owner, "notes-sink", other.installation.id),
					).toBeNull();
				}),
			testTimeout,
		);
	});
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"switches both script and config references on upgrade",
			() =>
				Effect.gen(function* () {
					const original = packageWithProviders("notes", "v1");
					const installed = yield* installRevisionPackage(original, owner);
					const catalog = yield* SourceCatalog.make;
					const before = yield* catalog.resolveOwnedIntegration(
						owner,
						"notes-sink",
						installed.installation.id,
					);
					const next = packageWithProviders("notes", "v2");
					const updated = yield* installRevisionPackage(
						{
							...next,
							manifest: {
								...next.manifest,
								metadata: {
									...next.manifest.metadata,
									packageId: original.manifest.metadata.packageId,
								},
							},
						},
						owner,
					);
					const after = yield* catalog.resolveOwnedIntegration(
						owner,
						"notes-sink",
						installed.installation.id,
					);
					assert(before?.script && after?.script);
					expect(after.script.id).not.toBe(before.script.id);
					expect(after.source.configContext.pluginConfigRevisionId).not.toBe(
						before.source.configContext.pluginConfigRevisionId,
					);
					expect(after.script.pluginRevisionId).toBe(updated.revisionId);
				}),
			testTimeout,
		);
	});
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"keeps same-name integration providers and selects their exact installations",
			() =>
				Effect.gen(function* () {
					const privatePlugin = yield* installRevisionPackage(clashingProviders("whiskey"), owner);
					const system = yield* installRevisionPackage(clashingProviders("whiskey"));
					const catalog = yield* SourceCatalog.make;
					expect(
						(yield* catalog.listIntegrations(owner)).map(({ source }) => source.pluginId),
					).toEqual<unknown>(arrayContaining([system.pluginId, privatePlugin.pluginId]));
					expect(yield* catalog.listIntegrations(owner)).toHaveLength(6);
					expect(
						(yield* catalog.resolveIntegration(owner, {
							slug: "shared-sink",
							owner: { kind: "plugin", pluginId: PluginId.make(system.pluginId) },
						}))?.source.installationId,
					).toBe(system.installation.id);
					expect(
						(yield* catalog.resolveIntegration(owner, {
							slug: "shared-sink",
							owner: { kind: "plugin", pluginId: PluginId.make(privatePlugin.pluginId) },
						}))?.source.installationId,
					).toBe(privatePlugin.installation.id);
					expect(
						yield* catalog.resolveIntegration(owner, {
							slug: "shared-sink",
							owner: { kind: "kernel" },
						}),
					).toBeNull();
				}),
			testTimeout,
		);
	});
});
