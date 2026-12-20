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
	"shared/operations.ts": `import { Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperationContract } from "@ryot-io/plugin-kit/operations";

import { PLUGIN_PACKAGE_ID } from "./identity";

export const echoContract = defineOperationContract({
	operationSlug: "echo",
	input: Schema.Struct({}),
	output: Schema.String,
	packageId: PLUGIN_PACKAGE_ID,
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
	"backend/operations/echo.sandbox.ts": `import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { PLUGIN_PACKAGE_ID } from "../../shared/identity";
import { echoContract } from "../../shared/operations";

export default defineOperation({
	name: "Echo",
	contract: echoContract,
	public: {
		auth: "user",
		title: "Echo",
		description: "Returns the configured name.",
		demoAccess: "allowed",
		hints: { idempotent: true, destructive: false },
	},
	run: () => Effect.succeed({ output: PLUGIN_PACKAGE_ID }),
});
`,
};
