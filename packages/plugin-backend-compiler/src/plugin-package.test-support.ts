import type { CompiledCatalog } from "@ryot-io/i18n/catalog";

export const pluginPackageCatalog: CompiledCatalog = {
	"plugin.name": [{ type: 0, value: "Package test" }],
};

export const pluginPackageFiles = {
	"client/entries/home.tsx": "export default () => null;",
	"shared/identity.ts": `import { PluginPackageId } from "@ryot-io/plugin-kit/schema";

export const PLUGIN_PACKAGE_ID = PluginPackageId.make("test/package");
`,
	"manifest/config.ts": `import { definePluginConfig } from "@ryot-io/plugin-kit/config";

import { PLUGIN_PACKAGE_ID } from "../shared/identity";

export const configSchema = definePluginConfig(PLUGIN_PACKAGE_ID, {}).schema;
`,
	"backend/operations/echo.sandbox.ts": `import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { PLUGIN_PACKAGE_ID } from "../../shared/identity";

export default defineOperation({
	slug: "echo",
	name: "Echo",
	input: Schema.Struct({}),
	output: Schema.String,
	run: () => Effect.succeed({ output: PLUGIN_PACKAGE_ID }),
});
`,
	"manifest/plugin.ts": `import { stringField } from "@ryot-io/plugin-kit/manifest";

import { PLUGIN_PACKAGE_ID } from "../shared/identity";
import { catalogMessage } from "../shared/messages.generated";
import { configSchema } from "./config";

export default {
	configSchema,
	nameField: stringField,
	metadata: { icon: "test", version: "1.0.0", packageId: PLUGIN_PACKAGE_ID, name: catalogMessage("plugin.name") },
};
`,
};
