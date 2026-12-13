import { expect } from "bun:test";

import type { AuthoredPropertySchema } from "@ryot-io/contract/modules/plugins/manifest-text";
import { PLUGIN_CONFIG_MAX_BYTES } from "@ryot-io/contract/modules/plugins/plugin-config";
import { UserId } from "@ryot-io/contract/schema/brands";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it, layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Effect } from "effect";

import { ManagedAssetReferenceRejected } from "#lib/domain/managed-asset-writes";
import {
	insertManagedAsset,
	managedAssetProperty,
} from "#lib/domain/managed-asset-writes.test-support";
import { recordedAsBuilt } from "#modules/plugins/source.test-support";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/core";

import { PluginRepository } from "../packages/repository";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "../packages/revision.test-support";
import {
	PluginConfigRevisions,
	pluginConfigTooLargeMessage,
	validateRestoredProperties,
} from "./revisions";

const schema = {
	unknownKeys: "strict",
	fields: {
		region: {
			type: "string",
			label: "Region",
			description: "Region",
			validation: { required: true },
		},
		token: {
			secret: true,
			type: "string",
			label: "Token",
			description: "Token",
			validation: { required: true },
		},
	},
} satisfies PropertySchema;

it.effect(
	"allows only missing required secrets for needs-configuration restores",
	() =>
		Effect.gen(function* () {
			expect(yield* validateRestoredProperties({ region: "local" }, schema, [], true)).toEqual({
				needsConfiguration: true,
				properties: { region: "local" },
			});
			yield* validateRestoredProperties({}, schema, [], true).pipe(
				Effect.flip,
				Effect.tap((error) =>
					Effect.sync(() =>
						expect(error.message).toBe(
							"Plugin configuration does not match the selected package revision",
						),
					),
				),
			);
			yield* validateRestoredProperties({ region: "local" }, schema, [], false).pipe(
				Effect.flip,
				Effect.tap((error) =>
					Effect.sync(() =>
						expect(error.message).toBe(
							"Plugin configuration does not match the selected package revision",
						),
					),
				),
			);
		}),
	testTimeout,
);

it.effect(
	"detects invalid redacted secret-array cardinality across backup generations",
	() => {
		const arraySchema = {
			unknownKeys: "strict",
			fields: {
				tokens: {
					type: "array",
					label: "Tokens",
					description: "Tokens",
					validation: { minItems: 1 },
					items: { secret: true, type: "string", label: "Token", description: "Token" },
				},
			},
		} satisfies PropertySchema;
		return Effect.gen(function* () {
			expect(
				yield* validateRestoredProperties({ tokens: [] }, arraySchema, ["/tokens/0"], false),
			).toEqual({ needsConfiguration: true, properties: { tokens: [] } });
			expect(yield* validateRestoredProperties({ tokens: [] }, arraySchema, [], true)).toEqual({
				needsConfiguration: true,
				properties: { tokens: [] },
			});
		});
	},
	testTimeout,
);

const assetConfigSchema: AuthoredPropertySchema = {
	unknownKeys: "strict",
	fields: { image: managedAssetProperty },
};

const noteConfigPackage = () => {
	const value = revisionPackage("note-config");
	const configSchema: AuthoredPropertySchema = {
		unknownKeys: "strict",
		fields: { note: { type: "string", description: "Note", label: { key: "test.note" } } },
	};
	return { ...value, manifest: { ...value.manifest, configSchema } };
};

const assetConfigPackage = () => {
	const value = revisionPackage("asset-config");
	return { ...value, manifest: { ...value.manifest, configSchema: assetConfigSchema } };
};

layer(revisionDatabaseLayer)((test) => {
	test.effect(
		"rejects an installation config revision with another user's managed asset",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const configs = yield* PluginConfigRevisions;
				const installed = yield* installRevisionPackage(assetConfigPackage(), UserId.make("owner"));
				const foreign = yield* insertManagedAsset(UserId.make("config-asset-foreign"));
				assertExitFails(
					yield* Effect.exit(
						session.transaction(
							configs.create({
								ownerUserId: "owner",
								scope: "installation",
								properties: { image: foreign },
								pluginRevisionId: installed.revisionId,
								pluginInstallationId: installed.installation.id,
							}),
						),
					),
					new ManagedAssetReferenceRejected(),
				);
			}),
		testTimeout,
	);

	test.effect(
		"rejects an installation config revision over the stored configuration cap",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const configs = yield* PluginConfigRevisions;
				const installed = yield* installRevisionPackage(noteConfigPackage(), UserId.make("owner"));
				const error = yield* Effect.flip(
					session.transaction(
						configs.create({
							ownerUserId: "owner",
							scope: "installation",
							pluginRevisionId: installed.revisionId,
							pluginInstallationId: installed.installation.id,
							properties: { note: "x".repeat(PLUGIN_CONFIG_MAX_BYTES) },
						}),
					),
				);
				expect(error.message).toBe(pluginConfigTooLargeMessage);
			}),
		testTimeout,
	);

	test.effect(
		"rejects an environment config revision with a user's own managed asset",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const configs = yield* PluginConfigRevisions;
				const plugins = yield* PluginRepository;
				const pluginId = yield* session.transaction(
					Effect.gen(function* () {
						yield* plugins.lockIngestion();
						return yield* plugins.persist(recordedAsBuilt(assetConfigPackage()), {
							ownerId: null,
							scope: "system",
						});
					}),
				);
				const [plugin] = yield* session.run((db) =>
					db.select().from(tables.plugin).where(eq(tables.plugin.id, pluginId)),
				);
				assert(plugin?.activeRevisionId);
				const own = yield* insertManagedAsset(UserId.make("owner"));
				assertExitFails(
					yield* Effect.exit(
						session.transaction(
							configs.create({
								ownerUserId: null,
								scope: "environment",
								pluginInstallationId: null,
								properties: { image: own },
								pluginRevisionId: plugin.activeRevisionId,
							}),
						),
					),
					new ManagedAssetReferenceRejected(),
				);
			}),
		testTimeout,
	);
});
