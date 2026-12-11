import { describe, expect } from "bun:test";

import { PluginTemplateName } from "@ryot-io/contract/modules/plugins/workspaces";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { compilePluginCatalogs } from "@ryot-io/plugin-build/catalogs";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { renderPluginTemplate } from "./templates";

const decoder = new TextDecoder();
const name = "Mom's <recipes> {draft}";
const packageId = PluginPackageId.make("someone/recipes");

describe("renderPluginTemplate", () => {
	for (const template of PluginTemplateName.literals) {
		it.effect(`names the ${template} template's package and plugin as given`, () =>
			Effect.gen(function* () {
				const tree = renderPluginTemplate(template, { name, packageId });
				const sources = Object.values(tree).map((contents) => decoder.decode(contents));

				expect(sources.filter((source) => source.includes(`"template/plugin"`))).toEqual([]);
				expect(sources.filter((source) => source.includes(`"${packageId}"`))).toHaveLength(1);
				expect((yield* compilePluginCatalogs(tree)).source["plugin.name"]).toEqual([
					{ type: 0, value: name },
				]);
			}),
		);
	}
});
