import { describe, expect, it } from "bun:test";

import {
	type AppPropertyDefinition,
	collectSecretProperties,
	collectTranslatableProperties,
	isAppPropertyRequired,
	type PropertySchema,
} from "@ryot-io/contract/schema/property-schema";

import {
	fixtureExamplePropertiesSchema,
	fixtureMemberPropertiesSchema,
} from "./fixture.test-support";

const property = (validation?: {
	readonly required?: true | undefined;
}): AppPropertyDefinition => ({
	validation,
	type: "string",
	label: "Property",
	description: "A property",
});

describe("collectTranslatableProperties", () => {
	it("marks description translatable while leaving tags and other properties canonical", () => {
		const keys = collectTranslatableProperties(fixtureExamplePropertiesSchema);

		expect(keys).toContain("description");
		expect(keys).not.toContain("tags");
		expect(keys).not.toContain("size");
	});

	it("treats a member's images and description as the translatable properties", () => {
		expect(collectTranslatableProperties(fixtureMemberPropertiesSchema)).toEqual([
			"images",
			"description",
		]);
	});
});

describe("collectSecretProperties", () => {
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

	it("collects only the properties marked secret", () => {
		expect(collectSecretProperties(settingsSchema)).toEqual(["apiKey", "password"]);
	});

	it("returns nothing for a schema without secret properties", () => {
		expect(collectSecretProperties(fixtureMemberPropertiesSchema)).toEqual([]);
	});
});

describe("isAppPropertyRequired", () => {
	it("returns true only when validation marks the property required", () => {
		expect(isAppPropertyRequired(property())).toBe(false);
		expect(isAppPropertyRequired(property({ required: true }))).toBe(true);
	});
});
