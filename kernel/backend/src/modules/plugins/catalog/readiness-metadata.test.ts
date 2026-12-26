import { expect } from "bun:test";

import { it } from "@voila.dev/effect-bun-test";

import { oauthRevisionPackage } from "../packages/revision.test-support";
import { availablePluginConfigKeys, ingestionReadinessMetadata } from "./readiness-metadata";

it("does not replace an empty configured OAuth client value with a schema default", () => {
	const fixture = oauthRevisionPackage("oauth-availability", "oauth-yank").manifest;
	const manifest = {
		...fixture,
		configSchema: {
			...fixture.configSchema,
			fields: {
				...fixture.configSchema.fields,
				clientId: { ...fixture.configSchema.fields.clientId, defaultValue: "default-client" },
			},
		},
	};
	const keys = availablePluginConfigKeys(manifest.configSchema, manifest.oauthProviders, {
		clientId: "",
		clientSecret: "secret",
	});
	expect(keys).toEqual(["clientSecret"]);
	expect(ingestionReadinessMetadata("plugin", manifest, keys, true).availableConfigKeys).toEqual([
		"clientSecret",
	]);
	expect(ingestionReadinessMetadata("plugin", manifest, [], false).availableConfigKeys).toEqual([
		"clientId",
	]);
});
