import { defineAutomation } from "@ryot-app/plugin-backend-sdk/automation";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";

export default defineAutomation({
	name: "Fixture Automation",
	slug: "fixture.automation",
	run: () => Effect.succeed({}),
	inputProjection: {
		signal: { properties: [] },
		entity: { properties: [], compareProperties: [], parentEntityProperties: [] },
	},
});
