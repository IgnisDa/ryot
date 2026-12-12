import { defineAutomation } from "@ryot-io/plugin-backend-sdk/automation";
import { Effect } from "@ryot-io/plugin-kit/effect";

const invalid: string = 42;

export default defineAutomation({
	name: "Fixture Automation",
	slug: "fixture.automation",
	run: () => Effect.succeed(invalid),
	trigger: {
		inputProjection: {
			signal: { properties: [] },
			entity: { properties: [], compareProperties: [], parentEntityProperties: [] },
		},
		targets: [
			{
				resource: "entity",
				operation: "create",
				owner: { kind: "self" },
				entitySchemaSlug: "fixture-entity",
			},
			{
				operation: "emit",
				resource: "signal",
				owner: { kind: "self" },
				signalSchemaSlug: "fixture.signal",
			},
		],
	},
});
