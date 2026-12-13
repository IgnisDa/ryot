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

		expect(buildConfigReference(core, [{ schema, packageId, name: "Fixture" }])).toEqual([
			{
				depth: 0,
				title: core.description,
				entries: [
					{
						secret: false,
						variable: "TZ",
						key: "timezone",
						required: false,
						label: "Timezone",
						defaultValue: "Etc/GMT",
						description: "Application timezone",
					},
				],
			},
			{
				depth: 0,
				title: "Fixture plugin",
				entries: [
					{
						secret: true,
						label: "Token",
						required: false,
						defaultValue: "token",
						key: "ryot/fixture.token",
						description: "Plugin token",
						variable: "RYOT_PLUGIN__RYOT__FIXTURE__TOKEN",
					},
				],
			},
		]);
	});
});
