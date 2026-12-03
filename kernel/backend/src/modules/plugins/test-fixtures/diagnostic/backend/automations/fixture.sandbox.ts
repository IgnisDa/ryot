import { defineAutomation } from "@ryot-app/plugin-backend-sdk/automation";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";

const invalid: string = 42;

export default defineAutomation({
	name: "Fixture Automation",
	slug: "fixture.automation",
	run: () => Effect.succeed(invalid),
	inputProjection: {
		signal: { properties: [] },
		entity: { properties: [], compareProperties: [], parentEntityProperties: [] },
	},
});
