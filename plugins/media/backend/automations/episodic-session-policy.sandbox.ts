import {
	type AutomationPolicyBatchInput,
	type AutomationPolicyInput,
	automationPolicyResultSchema,
	defineAutomationPolicy,
} from "@ryot-app/plugin-backend-sdk/automation";
import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import { executeRyotqlRecipe } from "@ryot-app/plugin-backend-sdk/ryotql";

import {
	podcastEpisodicKindConfig,
	showEpisodicKindConfig,
} from "../../shared/lifecycle-expressions";
import { catalogMessage } from "../../shared/messages.generated";
import {
	type EpisodeParentResolution,
	resolveEpisodeParentRecipe,
} from "../contracts/episode-parent-recipe";
import { eventTarget } from "./triggers";

type AutomationHost = Pick<ScriptHost, "executeRyotql">;

type EventPayload = Extract<AutomationPolicyInput["automation"]["payload"], { resource: "event" }>;

const decodePolicyResult = Schema.decodeEffect(automationPolicyResultSchema);

const sessionPolicyResult = (payload: EventPayload, resolution: null | EpisodeParentResolution) => {
	if (resolution === null) {
		return Effect.succeed({
			action: "reject",
			reason: catalogMessage("rejection.episode.parent-not-found"),
		} as const);
	}
	return decodePolicyResult({
		action: "transform",
		patch: {
			resource: "event",
			draft: {
				sessionEntityId:
					resolution.kind === "show" && resolution.seasonNumber === 0
						? null
						: resolution.parentEntityId,
			},
		},
	}).pipe(Effect.orDie);
};

const assignShowEpisodeSession = (host: AutomationHost, payload: EventPayload) =>
	executeRyotqlRecipe(
		host.executeRyotql,
		resolveEpisodeParentRecipe({ reference: { kind: "self" }, config: showEpisodicKindConfig }),
		{ episodeEntityId: payload.draft.entityId },
	).pipe(Effect.flatMap((resolution) => sessionPolicyResult(payload, resolution)));

const assignPodcastEpisodeSession = (host: AutomationHost, payload: EventPayload) =>
	executeRyotqlRecipe(
		host.executeRyotql,
		resolveEpisodeParentRecipe({ reference: { kind: "self" }, config: podcastEpisodicKindConfig }),
		{ episodeEntityId: payload.draft.entityId },
	).pipe(Effect.flatMap((resolution) => sessionPolicyResult(payload, resolution)));

const runItem = (input: AutomationPolicyInput, host: AutomationHost) => {
	const payload = input.automation.payload;
	if (
		payload.resource !== "event" ||
		payload.operation === "delete" ||
		(payload.operation === "update" && payload.draft.entityId === payload.before.entityId)
	) {
		return Effect.succeed({ action: "allow" } as const);
	}
	const draft = payload.draft;
	if (draft.entitySchemaSlug === "show" || draft.entitySchemaSlug === "podcast") {
		return Effect.succeed({
			action: "transform",
			patch: { resource: "event", draft: { sessionEntityId: draft.entityId } },
		} as const);
	}
	if (draft.entitySchemaSlug === "show-episode") {
		return assignShowEpisodeSession(host, payload);
	}
	if (draft.entitySchemaSlug === "podcast-episode") {
		return assignPodcastEpisodeSession(host, payload);
	}
	return Effect.succeed({ action: "allow" } as const);
};

export default defineAutomationPolicy({
	slug: "media.episodic-session",
	name: "Assign episodic session",
	run: ({ items, automation }: AutomationPolicyBatchInput, host) =>
		Effect.forEach(items, ({ payload, itemIdentity }) =>
			Effect.gen(function* () {
				const decision = yield* runItem({ automation: { ...automation, payload } }, host);
				return { decision, itemIdentity };
			}),
		).pipe(Effect.map((decisions) => ({ items: decisions }))),
	trigger: {
		position: 200,
		inputProjection: { event: { properties: [] } },
		targets: [
			"show:backlog",
			"show:complete",
			"show:dropped",
			"show:on_hold",
			"show-episode:progress",
			"show-episode:complete",
			"podcast:backlog",
			"podcast:complete",
			"podcast:dropped",
			"podcast:on_hold",
			"podcast-episode:progress",
			"podcast-episode:complete",
		].flatMap((slug) => {
			const target = eventTarget(slug);
			return slug.includes("-episode")
				? [target, { ...target, operation: "update" as const }]
				: [target];
		}),
	},
});
