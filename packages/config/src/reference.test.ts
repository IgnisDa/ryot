import { describe, expect, it } from "bun:test";

import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { mapPropertySchemaText } from "@ryot-io/contract/schema/property-schema";

import { defineConfig, definePluginConfig, group, stringField } from "./index";
import { buildConfigReference } from "./reference";

const packageId = PluginPackageId.make("ryot/fixture");

describe("config reference", () => {
	it("collects nested core and plugin sections while omitting hidden fields", () => {
		const core = defineConfig({
			timezone: stringField({
				envKey: "TZ",
				label: "Timezone",
				defaultValue: "Etc/GMT",
				description: "Application timezone",
			}),
			server: group(
				{ label: "Server", description: "Server settings" },
				{
					hidden: stringField({
						hidden: true,
						label: "Hidden",
						envKey: "HIDDEN",
						description: "Internal value",
					}),
				},
			),
		});
		const plugin = definePluginConfig(packageId, {
			token: stringField({
				secret: true,
				defaultValue: "token",
				description: "Plugin token",
				label: { key: "test.token" },
			}),
		});
		const schema = mapPropertySchemaText(plugin.schema, () => "Token");

		expect(buildConfigReference(core, [{ schema, packageId, name: "Fixture" }])).toMatchObject([
			{ depth: 0, title: core.description, entries: [{ variable: "TZ", key: "timezone" }] },
			{
				title: "Fixture plugin",
				entries: [
					{
						secret: true,
						key: "ryot/fixture.token",
						variable: "RYOT_PLUGIN__RYOT__FIXTURE__TOKEN",
					},
				],
			},
		]);
	});
});
