import { expect } from "bun:test";

import { PluginPackageId } from "@ryot-app/contract/schema/brands";
import { emptySandboxExecutionMetadata, fixtureManifest } from "@ryot-app/contract/testing";
import { assert } from "@ryot-app/testing/assert";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { calendarSourcePackage } from "#modules/calendar-sources/test-support";

import { validatePluginManifestPolicy, validatePluginManifestReferences } from "./validation";

it.effect(
	"resolves hook targets and relationship endpoints only from local declarations",
	() =>
		Effect.gen(function* () {
			const manifest = fixtureManifest();
			expect(yield* validatePluginManifestReferences(manifest)).toBeUndefined();
			const foreignHook = { ...manifest, entitySchemas: [], relationshipSchemas: [] };
			expect(yield* Effect.flip(validatePluginManifestReferences(foreignHook))).toMatchObject({
				issues: ["Automation hook references missing definition: fixture-entity"],
			});
			const foreignEndpoint = {
				...manifest,
				relationshipSchemas: Array.from(manifest.relationshipSchemas, (definition) => ({
					...definition,
					targetEntitySchemaSlug: "collection",
				})),
			};
			expect(yield* Effect.flip(validatePluginManifestReferences(foreignEndpoint))).toMatchObject({
				issues: ["Relationship endpoint references missing definition: collection"],
			});
		}),
	testTimeout,
);

it.effect(
	"allows same local declaration slugs across packages but rejects duplicates in a package",
	() =>
		Effect.gen(function* () {
			const a = fixtureManifest();
			const b = fixtureManifest(PluginPackageId.make("test/second"));
			expect(yield* validatePluginManifestReferences(a)).toBeUndefined();
			expect(yield* validatePluginManifestReferences(b)).toBeUndefined();
			expect(
				yield* Effect.flip(
					validatePluginManifestReferences({
						...a,
						entitySchemas: [...a.entitySchemas, ...a.entitySchemas],
					}),
				),
			).toMatchObject({ issues: ["Duplicate entity schema slug: fixture-entity"] });
		}),
	testTimeout,
);

it.effect(
	"rejects a script slug that a provider operation's script uses and references to operation scripts",
	() =>
		Effect.gen(function* () {
			const manifest = fixtureManifest();
			const [automation] = manifest.scripts;
			const [hook] = manifest.hooks;
			assert(automation?.kind === "automation" && hook);
			const provider = {
				...emptySandboxExecutionMetadata,
				slug: "fixture",
				name: "Fixture",
				kind: "provider" as const,
				providerOperations: ["details" as const],
				entry: "backend/providers/fixture/provider.sandbox.ts",
			};
			expect(
				yield* Effect.flip(
					validatePluginManifestReferences({
						...manifest,
						scripts: [provider, automation, { ...automation, slug: "fixture.details" }],
					}),
				),
			).toMatchObject({ issues: ["Duplicate script slug: fixture.details"] });
			expect(
				yield* Effect.flip(
					validatePluginManifestReferences({
						...manifest,
						scripts: [provider, automation],
						hooks: [{ ...hook, scriptSlug: "fixture.details" }],
					}),
				),
			).toMatchObject({
				issues: ["Automation hook references missing definition: fixture.details"],
			});
		}),
	testTimeout,
);

it.effect(
	"permits private bootstrap and local data-json names without deployment capabilities",
	() =>
		Effect.gen(function* () {
			const manifest = fixtureManifest();
			const bootstrap = {
				...manifest,
				hooks: [],
				signalSchemas: [],
				workflows: [{ slug: "import", scriptSlug: "import" }],
				userBootstrap: [{ slug: "init", scriptSlug: "init", description: "Initialize" }],
				importSources: [
					{
						slug: "data-json",
						workflowSlug: "import",
						inputSchema: { fields: {} },
						name: { key: "test.local-json" },
						description: { key: "test.local-json" },
					},
				],
				scripts: [
					{
						...manifest.scripts[0],
						name: "Init",
						slug: "init",
						capabilities: [],
						runtimeImports: [],
						oauthConnectionFields: [],
						kind: "operation" as const,
						executableDependencies: [],
						requiredPluginConfigKeys: [],
						optionalPluginConfigKeys: [],
						entry: "backend/init.sandbox.ts",
					},
				],
			};
			expect(
				yield* validatePluginManifestPolicy(bootstrap, {
					scope: "user",
					systemPackageIds: new Set(),
				}),
			).toBeUndefined();
			expect(yield* Effect.flip(validatePluginManifestReferences(bootstrap))).toMatchObject({
				issues: ["Workflow references missing definition: import"],
			});
			const direct = manifest.scripts[0];
			assert(direct);
			const localImport = {
				...bootstrap,
				scripts: [...bootstrap.scripts, { ...direct, slug: "import", kind: "workflow" as const }],
			};
			expect(yield* validatePluginManifestReferences(localImport)).toBeUndefined();
		}),
	testTimeout,
);

it.effect(
	"reserves canonical package identities rather than route or display names",
	() =>
		Effect.gen(function* () {
			const manifest = fixtureManifest();
			expect(
				yield* Effect.flip(
					validatePluginManifestPolicy(manifest, {
						scope: "user",
						systemPackageIds: new Set([manifest.metadata.packageId]),
					}),
				),
			).toMatchObject({
				_tag: "PluginPackageReservedError",
				packageId: manifest.metadata.packageId,
			});
			expect(yield* validatePluginManifestPolicy(manifest, { scope: "system" })).toBeUndefined();
		}),
	testTimeout,
);

it.effect(
	"rejects duplicate and path-like calendar source slugs",
	() =>
		Effect.gen(function* () {
			const manifest = fixtureManifest();
			const [source] = calendarSourcePackage("fixture").manifest.calendarSources;
			assert(source);
			expect(
				yield* validatePluginManifestReferences({ ...manifest, calendarSources: [source] }),
			).toBeUndefined();
			expect(
				yield* Effect.flip(
					validatePluginManifestReferences({ ...manifest, calendarSources: [source, source] }),
				),
			).toMatchObject({ issues: ["Duplicate calendar source slug: dates"] });
			expect(
				yield* Effect.flip(
					validatePluginManifestReferences({
						...manifest,
						calendarSources: [{ ...source, slug: "nested/dates" }],
					}),
				),
			).toMatchObject({ issues: ["calendar source slug cannot contain '/': nested/dates"] });
		}),
	testTimeout,
);
