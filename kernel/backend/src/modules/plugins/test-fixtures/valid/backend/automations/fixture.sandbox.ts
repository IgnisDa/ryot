import { defineAutomation } from "@ryot-io/plugin-backend-sdk/automation";
import { Effect } from "@ryot-io/plugin-kit/effect";

export default defineAutomation({
	name: "Fixture Automation",
	slug: "fixture.automation",
	run: () => Effect.succeed({}),
	trigger: {
		inputProjection: {
			signal: { properties: [] },
			entity: { properties: [], compareProperties: [], parentEntityProperties: [] },
		},
		targets: [
			{ resource: "entity", operation: "create", entitySchemaSlug: "fixture-entity" },
			{ operation: "emit", resource: "signal", signalSchemaSlug: "fixture.signal" },
		],
	},
});
