import { resolveStoredPluginUserSettings } from "@ryot-io/contract/modules/plugins/user-settings";
import { UserId } from "@ryot-io/contract/schema/brands";
import { isJsonValue, type JsonValue } from "@ryot-io/contract/schema/json";
import { sandboxHostEffect, sandboxHostFailure } from "@ryot-io/sandbox/host/invocation";
import { Effect } from "effect";

import {
	admittedImportRunId,
	makeAdmittedExecutionStateLoader,
} from "#modules/imports/script-host";
import {
	type AdditionalScriptHostImplementationMap,
	requireSandboxCapabilityInput,
} from "#modules/scripts/authorization/capabilities";
import { userSandboxRunUserId } from "#modules/scripts/host/execution-context";

import { PluginRuntimeResolver } from "./catalog/runtime-resolver";
import { getPluginConfig } from "./configuration/access";
import { withoutPluginConfigSecrets } from "./configuration/redaction";
import { isPluginConfigTooLarge, pluginConfigTooLargeMessage } from "./configuration/revisions";
import { PluginInstallationRepository } from "./installations/repository";
import {
	isPluginUserSettingsTooLarge,
	pluginUserSettingsTooLargeMessage,
} from "./preferences/user-settings-size";

const normalizeConfigKeys = (
	rawKeys: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<string>, string> => {
	const keys = rawKeys.map((key) => key.trim());
	return keys.some((key) => !key)
		? Effect.fail("getPluginConfig expects non-empty key strings")
		: Effect.succeed(keys);
};

const encodeConfigValues = (values: Readonly<Record<string, unknown>>) =>
	Effect.forEach(Object.entries(values), ([key, value]) =>
		isJsonValue(value)
			? Effect.succeed([key, value] as const)
			: Effect.fail(`Plugin config key "${key}" is not JSON-compatible`),
	).pipe(Effect.map((entries): Record<string, JsonValue> => Object.fromEntries(entries)));

const boundedUserSettings = <Settings>(settings: Settings) =>
	isPluginUserSettingsTooLarge(settings)
		? Effect.fail(pluginUserSettingsTooLargeMessage)
		: Effect.succeed(settings);

const boundedPluginConfig = (values: Record<string, JsonValue>) =>
	isPluginConfigTooLarge(values)
		? Effect.fail(pluginConfigTooLargeMessage)
		: Effect.succeed(values);

export const makePluginScriptHost = Effect.gen(function* () {
	const pluginRuntime = yield* PluginRuntimeResolver;
	const pluginInstallations = yield* PluginInstallationRepository;
	const loadExecutionState = yield* makeAdmittedExecutionStateLoader;

	return {
		getPluginConfig: (input, rawAccess) =>
			sandboxHostEffect(
				Effect.gen(function* () {
					const access = yield* Effect.all({
						required: normalizeConfigKeys(rawAccess.required ?? []),
						optional: normalizeConfigKeys(rawAccess.optional ?? []),
					});
					const revision = input.principal.pluginRevision;
					if (!revision) {
						return yield* sandboxHostFailure(
							"Plugin config is available only to active plugin scripts",
							{ operation: "getPluginConfig", code: "unavailable-operation" },
						);
					}
					const config = yield* pluginRuntime.resolvePluginConfigContext({
						id: revision.configRevisionId,
						ownerUserId: revision.ownerId,
						pluginRevisionId: revision.revisionId,
					});
					const values = yield* getPluginConfig({
						access,
						metadata: input.principal.metadata,
						context: {
							configSchema: revision.configSchema,
							config:
								input.principal.subject.type === "publication-visitor"
									? withoutPluginConfigSecrets(revision.configSchema, config)
									: config,
						},
					});
					return yield* boundedPluginConfig(yield* encodeConfigValues(values));
				}),
			),
		getUserSettings: (rawInput) =>
			sandboxHostEffect(
				Effect.gen(function* () {
					const input = yield* requireSandboxCapabilityInput(rawInput, "getUserSettings");
					const plugin = input.principal.pluginRevision;
					if (!plugin) {
						return yield* sandboxHostFailure("Plugin user settings require a plugin execution", {
							operation: "getUserSettings",
							code: "unavailable-operation",
						});
					}
					const row = yield* pluginInstallations.findUserSettingsForRevision({
						pluginId: plugin.id,
						pluginRevisionId: plugin.revisionId,
						userId: UserId.make(userSandboxRunUserId(input)),
					});
					if (!row) {
						return yield* Effect.fail("Plugin installation not found");
					}
					const runId = admittedImportRunId(input);
					if (runId) {
						const state = yield* loadExecutionState(input, runId);
						if (state.pluginInstallationId !== row.installationId) {
							return yield* Effect.fail("Admitted ingestion execution settings are unavailable");
						}
						return yield* boundedUserSettings(state.executionSettings.userSettings);
					}
					const settingsSchema = row.userSettingsSchema;
					if (!settingsSchema) {
						return {};
					}
					return yield* boundedUserSettings(
						yield* resolveStoredPluginUserSettings(settingsSchema, row.userSettings),
					);
				}),
			),
	} satisfies Pick<AdditionalScriptHostImplementationMap, "getPluginConfig" | "getUserSettings">;
});
