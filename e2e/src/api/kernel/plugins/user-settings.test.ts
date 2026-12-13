import { stampPropertySchema } from "@ryot-io/contract/modules/plugins/manifest-text";
import { type PluginPackageId, pluginPackageSegments } from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { PLUGIN_SOURCE_MANIFEST_ENTRY } from "@ryot-io/plugin-archive/source";
import { objectContaining } from "@ryot-io/testing/matchers";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import { getUserSettings, setUserContentLanguage } from "~/fixtures/kernel/account";
import type { Client } from "~/fixtures/kernel/auth";
import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { pluginSourceTree, sourceArchiveWithManifest } from "~/fixtures/kernel/compiled-package";
import { manifestText } from "~/fixtures/kernel/manifest-text";
import { reviewedApproval } from "~/fixtures/kernel/plugin-approval";
import {
	installPreferencePrivatePlugin,
	listPluginUserSettings,
	type PreferencePluginUserSettingsSchema,
	preferencePluginUserSettingsSchema,
	preferencePrivatePluginPackage,
	resetPluginUserSettings,
	savePluginUserSettings,
} from "~/fixtures/kernel/plugin-user-settings";
import { updatePrivatePlugin } from "~/fixtures/kernel/private-plugin";
import {
	uploadPrivatePluginPackage,
	uploadTemporaryArchive,
} from "~/fixtures/kernel/temporary-archive";
import { findMediaPluginUserSettings } from "~/fixtures/plugins/media";
import { assertTaggedError, requirePresent } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";

const invokeSettingsOperation = (
	client: Client,
	packageId: PluginPackageId,
	operationSlug: string,
	patch?: Record<string, JsonValue>,
) =>
	client.call((contract) =>
		contract.plugins.invoke({
			payload: { payload: patch === undefined ? {} : { patch } },
			params: { ...pluginPackageSegments(packageId), operationSlug },
		}),
	);

const storedSettings = (client: Client, id: string) =>
	Effect.map(
		listPluginUserSettings(client),
		(settings) => settings.find((setting) => setting.id === id)?.settings,
	);

describe("plugin user settings", () => {
	it.live(
		"validates Media settings, resets raw values, and preserves kernel content language",
		() =>
			Effect.gen(function* () {
				const { client } = yield* createAuthenticatedClient();
				yield* setUserContentLanguage(client, "es");

				const initial = yield* findMediaPluginUserSettings(client);
				const allowNsfw = requirePresent(
					initial.settingsSchema.fields.allowNsfw,
					"Media plugin has no allowNsfw setting",
				);
				expect(initial.settings).toEqual({});
				expect(allowNsfw.defaultValue).toBe(false);

				yield* savePluginUserSettings(client, initial.id, { allowNsfw: true });
				expect((yield* findMediaPluginUserSettings(client)).settings).toEqual({ allowNsfw: true });

				const invalidType = yield* Effect.flip(
					savePluginUserSettings(client, initial.id, { allowNsfw: "true" }),
				);
				assertTaggedError(invalidType, "ValidationFailed");
				expect(invalidType.issues).toEqual([{ path: ["allowNsfw"], issue: "invalid-value" }]);
				expect((yield* findMediaPluginUserSettings(client)).settings).toEqual({ allowNsfw: true });

				const unknownField = yield* Effect.flip(
					savePluginUserSettings(client, initial.id, { unknown: true, allowNsfw: false }),
				);
				assertTaggedError(unknownField, "ValidationFailed");
				expect(unknownField.reason.key).toBe("error.validation.invalid");
				expect((yield* findMediaPluginUserSettings(client)).settings).toEqual({ allowNsfw: true });

				yield* resetPluginUserSettings(client, initial.id);
				expect((yield* findMediaPluginUserSettings(client)).settings).toEqual({});
				expect((yield* getUserSettings(client)).preferences.contentLanguage).toBe("es");
			}),
	);

	it.live("returns default, saved, and reset settings to a private plugin operation", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const plugin = yield* installPreferencePrivatePlugin({ client });
			const { setting } = plugin;
			const readSettings = () =>
				invokeSettingsOperation(
					client,
					plugin.installation.packageId,
					plugin.pluginPackage.operationSlug,
				);

			expect(setting.settings).toEqual({});
			expect(setting.settingsSchema).toEqual(
				stampPropertySchema(plugin.installation.pluginId, preferencePluginUserSettingsSchema),
			);
			expect((yield* readSettings()).result).toEqual({ limit: 5, enabled: false });

			yield* savePluginUserSettings(client, setting.id, { limit: 3, enabled: true });
			expect((yield* readSettings()).result).toEqual({ limit: 3, enabled: true });

			yield* resetPluginUserSettings(client, setting.id);
			expect(
				(yield* listPluginUserSettings(client)).find(({ id }) => id === setting.id)?.settings,
			).toEqual({});
			expect((yield* readSettings()).result).toEqual({ limit: 5, enabled: false });
		}),
	);

	it.live("commits a plugin operation's settings patch to its own installation", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const other = yield* createAuthenticatedClient();
			const plugin = yield* installPreferencePrivatePlugin({ client });
			const otherPlugin = yield* installPreferencePrivatePlugin({ client: other.client });
			const patchSettings = (patch: Record<string, JsonValue>) =>
				invokeSettingsOperation(
					client,
					plugin.installation.packageId,
					plugin.pluginPackage.operationSlug,
					patch,
				);

			expect((yield* patchSettings({ limit: 3 })).result).toEqual({ limit: 5, enabled: false });
			expect(yield* storedSettings(client, plugin.setting.id)).toEqual({ limit: 3 });
			expect((yield* patchSettings({ enabled: true })).result).toEqual({
				limit: 3,
				enabled: false,
			});
			expect(yield* storedSettings(client, plugin.setting.id)).toEqual({ limit: 3, enabled: true });
			expect(yield* storedSettings(other.client, otherPlugin.setting.id)).toEqual({});

			const invalidPatches: ReadonlyArray<Record<string, JsonValue>> = [
				{ limit: 11 },
				{ unknown: true },
			];
			for (const patch of invalidPatches) {
				const failure = yield* Effect.flip(patchSettings(patch));
				assertTaggedError(failure, "PluginInvocationError");
				expect(failure.reason.code).toBe("runtime-failed");
			}
			expect(yield* storedSettings(client, plugin.setting.id)).toEqual({ limit: 3, enabled: true });
		}),
	);

	it.live("isolates same-slug installations and blocks foreign settings writes", () =>
		Effect.gen(function* () {
			const owner = yield* createAuthenticatedClient();
			const second = yield* createAuthenticatedClient();
			const outsider = yield* createAuthenticatedClient();
			const pluginSlug = `e2e-user-settings-${yield* randomUuid}`;
			const firstPlugin = yield* installPreferencePrivatePlugin({
				pluginSlug,
				client: owner.client,
			});
			const secondPlugin = yield* installPreferencePrivatePlugin({
				pluginSlug,
				client: second.client,
			});
			expect(firstPlugin.setting.id).not.toBe(secondPlugin.setting.id);
			expect(firstPlugin.installation.contentHash).not.toBe(secondPlugin.installation.contentHash);

			const firstSetting = firstPlugin.setting;
			const secondSetting = secondPlugin.setting;
			const readFirstSettings = () =>
				invokeSettingsOperation(
					owner.client,
					firstPlugin.installation.packageId,
					firstPlugin.pluginPackage.operationSlug,
				);
			const readSecondSettings = () =>
				invokeSettingsOperation(
					second.client,
					secondPlugin.installation.packageId,
					secondPlugin.pluginPackage.operationSlug,
				);

			yield* savePluginUserSettings(owner.client, firstSetting.id, { limit: 3, enabled: true });
			yield* savePluginUserSettings(second.client, secondSetting.id, { limit: 7, enabled: false });
			expect((yield* readFirstSettings()).result).toEqual({ limit: 3, enabled: true });
			expect((yield* readSecondSettings()).result).toEqual({ limit: 7, enabled: false });

			const foreignSave = yield* Effect.flip(
				savePluginUserSettings(outsider.client, firstSetting.id, { enabled: false }),
			);
			assertTaggedError(foreignSave, "PluginNotFoundError");

			const foreignReset = yield* Effect.flip(
				resetPluginUserSettings(outsider.client, firstSetting.id),
			);
			assertTaggedError(foreignReset, "PluginNotFoundError");
			const persistedSettings = (yield* listPluginUserSettings(owner.client)).find(
				({ id }) => id === firstSetting.id,
			)?.settings;
			expect(persistedSettings).toEqual({ limit: 3, enabled: true });
		}),
	);

	it.live("refuses a settings schema that changes how it treats unknown keys", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const plugin = yield* installPreferencePrivatePlugin({ client });
			const { setting } = plugin;
			yield* savePluginUserSettings(client, setting.id, { limit: 3, enabled: true });

			const failure = yield* Effect.flip(
				updatePrivatePlugin({
					client,
					installationId: plugin.installation.installationId,
					expectedContentHash: plugin.installation.contentHash,
					payload: {
						files: plugin.pluginPackage.files,
						manifest: {
							...plugin.pluginPackage.manifest,
							userSettingsSchema: {
								...preferencePluginUserSettingsSchema,
								unknownKeys: "strip",
							} satisfies PreferencePluginUserSettingsSchema,
						},
					},
				}),
			);
			assertTaggedError(failure, "PluginRequestError");
			expect(failure.reason.code).toBe("schema-evolution-failed");
			expect(yield* storedSettings(client, setting.id)).toEqual({ limit: 3, enabled: true });
		}),
	);

	it.live("drops a saved setting that no longer fits once its update is approved", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const plugin = yield* installPreferencePrivatePlugin({ client });
			const { setting, installation } = plugin;
			yield* savePluginUserSettings(client, setting.id, { limit: 3, enabled: true });

			const uploadToken = yield* uploadPrivatePluginPackage(client, {
				files: plugin.pluginPackage.files,
				manifest: {
					...plugin.pluginPackage.manifest,
					userSettingsSchema: {
						...preferencePluginUserSettingsSchema,
						fields: {
							...preferencePluginUserSettingsSchema.fields,
							enabled: {
								type: "string",
								defaultValue: "no",
								description: "Enable reminders",
								label: manifestText("Enable reminders"),
							},
						},
					} satisfies PreferencePluginUserSettingsSchema,
				},
			});
			const approved = yield* client.call((c) =>
				reviewedApproval(c, { uploadToken, installationId: installation.installationId }),
			);
			expect(approved.impact).toEqual([{ count: 1, kind: "settings-dropped" }]);
			const updated = yield* client.call((c) =>
				c.plugins.update({
					params: { installationId: installation.installationId },
					payload: { approved, uploadToken, contentHash: installation.contentHash },
				}),
			);

			expect(updated.status).toBe("active");
			expect(yield* storedSettings(client, setting.id)).toEqual({ limit: 3 });
		}),
	);

	it.live("rejects a private user-settings schema with a secret field", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const pluginPackage = preferencePrivatePluginPackage();
			const settingsSchema = requirePresent(
				pluginPackage.manifest.userSettingsSchema,
				"Private plugin package has no user settings schema",
			);
			const enabled = requirePresent(settingsSchema.fields.enabled, "Enabled setting not found");
			const secretManifest = {
				...pluginPackage.manifest,
				userSettingsSchema: {
					...settingsSchema,
					fields: { ...settingsSchema.fields, enabled: { ...enabled, secret: true } },
				} satisfies PreferencePluginUserSettingsSchema,
			};
			const uploadToken = yield* uploadTemporaryArchive(
				client,
				sourceArchiveWithManifest(pluginSourceTree(pluginPackage), secretManifest),
				{
					fileName: `${pluginPackageSegments(pluginPackage.manifest.metadata.packageId).name}.zip`,
				},
			);
			const failure = yield* Effect.flip(
				client.call((contract) =>
					contract.plugins.install({ payload: { config: {}, uploadToken } }),
				),
			);
			assertTaggedError(failure, "PluginRequestError");
			expect(failure.reason).toMatchObject({
				code: "build-failed",
				diagnostics: [
					objectContaining({ code: "invalid-manifest", file: PLUGIN_SOURCE_MANIFEST_ENTRY }),
				],
			});
		}),
	);
});
