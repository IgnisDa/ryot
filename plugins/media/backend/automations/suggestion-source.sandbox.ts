import { defineAutomation } from "@ryot-io/plugin-backend-sdk/automation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { compareCodeUnits } from "@ryot-io/plugin-kit/schema";

import { builtinMediaEntitySchemaSlugs } from "../../shared/media-schema-slugs";
import { eventTarget } from "./triggers";

/**
 * Suggestions come from the latest finished title's recommendations, which only its full provider
 * details carry, so finishing a title asks for them.
 */
export default defineAutomation({
	name: "Suggestion source",
	slug: "media.suggestion-source",
	trigger: {
		frequency: "batch",
		executionScope: "user",
		inputProjection: { event: { properties: [], compareProperties: [] } },
		targets: builtinMediaEntitySchemaSlugs.map((slug) => eventTarget(`${slug}:complete`)),
	},
	run: ({ automation }) => {
		const source = automation.payload;
		if (source.resource !== "event" || source.operation !== "batch") {
			return Effect.succeed({});
		}
		const [latest] = source.items
			.flatMap((item) => (item.operation === "create" ? [item.after] : []))
			.sort((left, right) => compareCodeUnits(right.occurredAt, left.occurredAt));
		return Effect.succeed(
			latest === undefined ? {} : { changes: { populationRequests: [latest.entityId] } },
		);
	},
});
