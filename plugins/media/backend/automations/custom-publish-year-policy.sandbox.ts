import {
	type AutomationPolicyInput,
	decideEachPolicyItem,
	defineAutomationPolicy,
	setDraftProperties,
} from "@ryot-io/plugin-backend-sdk/automation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { builtinMediaEntitySchemaSlugs } from "../../shared/media-schema-slugs";

const decide = (payload: AutomationPolicyInput["automation"]["payload"]) => {
	if (
		payload.resource !== "entity" ||
		payload.operation === "delete" ||
		payload.draft.providerId !== null ||
		!builtinMediaEntitySchemaSlugs.some((slug) => slug === payload.draft.entitySchemaSlug)
	) {
		return { action: "allow" } as const;
	}
	const { publishDate, publishYear } = payload.draft.properties;
	if (
		publishYear != null ||
		typeof publishDate !== "string" ||
		!/^\d{4}-\d{2}-\d{2}$/.test(publishDate)
	) {
		return { action: "allow" } as const;
	}
	const date = new Date(`${publishDate}T00:00:00.000Z`);
	if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== publishDate) {
		return { action: "allow" } as const;
	}
	return setDraftProperties("entity", { publishYear: date.getUTCFullYear() });
};

export default defineAutomationPolicy({
	slug: "media.custom-publish-year",
	name: "Derive custom media publish year",
	run: (input) =>
		decideEachPolicyItem(input, ({ automation }) => Effect.succeed(decide(automation.payload))),
	trigger: {
		causationSources: ["api"],
		inputProjection: { entity: { properties: ["publishDate", "publishYear"] } },
		targets: builtinMediaEntitySchemaSlugs.flatMap((entitySchemaSlug) =>
			(["create", "update"] as const).map((operation) => ({
				operation,
				entitySchemaSlug,
				resource: "entity" as const,
				owner: { kind: "self" as const },
			})),
		),
	},
});
