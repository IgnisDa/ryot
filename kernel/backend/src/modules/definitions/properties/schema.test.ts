import { expect, it } from "bun:test";

import {
	collectSecretProperties,
	collectTranslatableProperties,
	type PropertySchema,
} from "@ryot-io/contract/schema/property-schema";

import { fixtureExamplePropertiesSchema } from "./fixture.test-support";

it("selects only properties marked translatable", () => {
	expect(collectTranslatableProperties(fixtureExamplePropertiesSchema)).toEqual([
		"images",
		"description",
	]);
});

it("collects only the properties marked secret", () => {
	const settingsSchema: PropertySchema = {
		fields: {
			baseUrl: { type: "string", label: "Base URL", description: "Instance base URL" },
			apiKey: { secret: true, type: "string", label: "API key", description: "Provider API key" },
			password: {
				secret: true,
				type: "string",
				label: "Password",
				description: "Account password",
			},
		},
	};
	expect(collectSecretProperties(settingsSchema)).toEqual(["apiKey", "password"]);
});
