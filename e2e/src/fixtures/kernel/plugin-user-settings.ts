import type { ContractPayload } from "@ryot-io/contract/client";
import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { pluginUserSettingsRecipe } from "@ryot-io/ryotql-recipes/plugin-user-settings";
import { Effect } from "effect";

import type { Client } from "./auth";
import { manifestText } from "./manifest-text";
import {
	installPrivatePluginPackage,
	privatePluginPackage,
	settledPrivateInstallation,
} from "./private-plugin";
import { collectRyotQLRecipeItems } from "./ryotql";

type PluginManifest = ContractPayload<"testSupport", "installSystemPlugin">["manifest"];
type PrivatePluginFactoryInput = NonNullable<Parameters<typeof privatePluginPackage>[0]>;

type PreferencePluginUserSettingsSchema = NonNullable<PluginManifest["userSettingsSchema"]>;

const preferencePluginUserSettingsSchema = {
	unknownKeys: "strict",
	fields: {
		enabled: {
			type: "boolean",
			defaultValue: false,
			description: "Enable reminders",
			label: manifestText("Enable reminders"),
		},
		limit: {
			type: "integer",
			defaultValue: 5,
			description: "Maximum reminders",
			label: manifestText("Reminder limit"),
			validation: { minimum: 0, maximum: 10 },
		},
	},
} satisfies PreferencePluginUserSettingsSchema;

const encoder = new TextEncoder();

const userSettingsOperationSource = (input: {
	readonly name: string;
	readonly slug: string;
	readonly packageId: PluginPackageId;
}) => `
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { JsonValue, PluginPackageId } from "@ryot-io/plugin-kit/schema";
import { defineOperationContract } from "@ryot-io/plugin-kit/operations";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

export default defineOperation({
  name: ${JSON.stringify(input.name)},
  contract: defineOperationContract({
    operationSlug: ${JSON.stringify(input.slug)},
    packageId: PluginPackageId.make(${JSON.stringify(input.packageId)}),
    input: Schema.Struct({ patch: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)) }),
    output: Schema.Record(Schema.String, Schema.Unknown),
  }),
  public: {
    auth: "user",
    demoAccess: "allowed",
    title: "Fixture operation",
    hints: { idempotent: false, destructive: false },
    description: "Returns the caller's settings after applying a patch",
  },
  run: (input, host) =>
    Effect.gen(function* () {
      const output = yield* host.getUserSettings();
      if (input.patch === undefined) return { output };
      const settings = yield* Schema.decodeUnknownEffect(Schema.Record(Schema.String, JsonValue))(input.patch);
      return { output, changes: { settings } };
    }),
});
`;

const preferencePrivatePluginPackage = (
	input: Pick<PrivatePluginFactoryInput, "packageId" | "pluginSlug"> = {},
) => {
	const pluginPackage = privatePluginPackage(input);
	const script = pluginPackage.manifest.scripts[0];
	if (script?.kind !== "operation") {
		throw new Error("Private plugin package has no operation script");
	}
	return {
		...pluginPackage,
		files: {
			...pluginPackage.files,
			[script.entry]: encoder.encode(
				userSettingsOperationSource({
					...script,
					packageId: pluginPackage.manifest.metadata.packageId,
				}),
			),
		},
		manifest: {
			...pluginPackage.manifest,
			userSettingsSchema: preferencePluginUserSettingsSchema,
			configSchema: { ...pluginPackage.manifest.configSchema, fields: {} },
			metadata: {
				...pluginPackage.manifest.metadata,
				name: manifestText("Preference test plugin"),
			},
			scripts: [
				{ ...script, requiredPluginConfigKeys: [], capabilities: ["getUserSettings"] as const },
			],
		},
	};
};

export const listPluginUserSettings = (client: Client) =>
	collectRyotQLRecipeItems(client, pluginUserSettingsRecipe, {}, "installations");

export const installPreferencePrivatePlugin = (input: {
	readonly client: Client;
	readonly pluginSlug?: PrivatePluginFactoryInput["pluginSlug"];
}) =>
	Effect.gen(function* () {
		const pluginPackage = preferencePrivatePluginPackage({ pluginSlug: input.pluginSlug });
		const installed = yield* installPrivatePluginPackage({
			config: {},
			pluginPackage,
			client: input.client,
		});
		const installation = yield* settledPrivateInstallation(input.client, installed.id);
		const setting = yield* Effect.map(listPluginUserSettings(input.client), (settings) =>
			settings.find(({ id }) => id === installation.installationId),
		);
		if (!setting) {
			throw new Error("Private plugin settings were not listed after installation");
		}
		return { setting, installation, pluginPackage };
	});
