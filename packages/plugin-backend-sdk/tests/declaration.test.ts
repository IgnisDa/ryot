import { describe, expect, it } from "bun:test";

import { defineAutomationPolicy } from "@ryot-io/plugin-backend-sdk/automation";
import { declarationFragment } from "@ryot-io/plugin-backend-sdk/declaration";
import { Effect } from "@ryot-io/plugin-kit/effect";

describe("declarationFragment", () => {
	it("declares an authored manifest as JSON without its undefined properties", () => {
		expect(declarationFragment({ metadata: { icon: undefined, version: "1.0.0" } })).toEqual({
			kind: "manifest",
			manifest: { metadata: { version: "1.0.0" } },
		});
		expect(() => declarationFragment({ metadata: { icon: new Date(0) } })).toThrow(
			"The default export.metadata.icon is not JSON",
		);
	});

	it("declares an automation's trigger without its input projection", () => {
		const policy = defineAutomationPolicy({
			slug: "policy",
			name: "Policy",
			run: () => Effect.succeed({ items: [] }),
			trigger: {
				inputProjection: { entity: { properties: [] } },
				targets: [
					{
						resource: "entity",
						operation: "create",
						owner: { kind: "self" },
						entitySchemaSlug: "record",
					},
				],
			},
		});
		expect(declarationFragment(policy)).toEqual({
			name: "Policy",
			slug: "policy",
			kind: "automation",
			automationType: "policy",
			trigger: {
				targets: [
					{
						resource: "entity",
						operation: "create",
						owner: { kind: "self" },
						entitySchemaSlug: "record",
					},
				],
			},
		});
	});
});
