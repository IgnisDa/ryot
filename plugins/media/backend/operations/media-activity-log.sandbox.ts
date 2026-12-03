import {
	createEventChange,
	type EventCreate,
	existingEntity,
	type ScriptHost,
} from "@ryot-app/plugin-backend-sdk/core";
import { Effect, Result, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation, reject } from "@ryot-app/plugin-backend-sdk/operation";
import {
	and,
	ascending,
	column,
	defineRecipe,
	entitySchemaPredicate,
	executeRyotqlRecipe,
	inArray,
	or,
	parameters,
	selectedField,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-app/plugin-backend-sdk/ryotql";
import { EntityId, rememberValues } from "@ryot-app/plugin-kit/schema";

import {
	mediaActivityDetailKeys,
	mediaActivityDetailKeysFor,
	type MediaActivityDetails,
} from "../../shared/activity-details";
import { mediaPositionError } from "../../shared/consumption";
import { entityId } from "../../shared/entity-selections";
import { episodicEpisodeMembership } from "../../shared/episodic-recipes";
import {
	type EpisodicKindConfig,
	podcastEpisodicKindConfig,
	showEpisodicKindConfig,
} from "../../shared/lifecycle-expressions";
import { mediaProgressRuleError } from "../../shared/media-activity-fields";
import {
	MediaActivityLogInput,
	MediaActivityLogOutput,
	type MediaActivityWhen,
} from "../../shared/media-activity-operations";
import { builtinMediaEntitySchemaSlugs } from "../../shared/media-schema-slugs";
import { catalogMessage } from "../../shared/messages.generated";
import { rememberedDetails, rememberedListSettingKey } from "../../shared/remembered-lists";

const EPISODE_MEMBERSHIP_PAGE_SIZE = 100;

const episodicConfigs: Readonly<Record<string, EpisodicKindConfig>> = {
	show: showEpisodicKindConfig,
	podcast: podcastEpisodicKindConfig,
};

const lifecycleSchemaSlugs = new Set<string>(
	builtinMediaEntitySchemaSlugs.filter((slug) => !(slug in episodicConfigs)),
);
const targetRecipe = (() => {
	const inputParameters = parameters({
		fields: {
			id: {
				type: "string",
				description: "id to read",
				validation: { required: true },
				label: catalogMessage("query-parameter.id"),
			},
		},
	});
	const entity = table("entity", "activityTarget");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ target }) => Result.succeed(target),
		queries: {
			target: selectedOptionalRow(entity, {
				orderBy: [ascending(column(entity, "id"))],
				selection: { schemaSlug: selectedField(column(entity, "entitySchemaSlug"), Schema.String) },
				where: and(
					entityId(entity, inputParameters.value("id")),
					or(
						...builtinMediaEntitySchemaSlugs.map((slug) =>
							entitySchemaPredicate(entity, slug, { kind: "self" }),
						),
					),
				),
			}),
		},
	});
})();
const episodeMembersRecipe = (input: { readonly config: EpisodicKindConfig }) => {
	const inputParameters = parameters({
		fields: {
			parentEntityId: {
				type: "string",
				validation: { required: true },
				description: "parentEntityId to read",
				label: catalogMessage("query-parameter.parent"),
			},
			episodeEntityIds: {
				type: "array",
				validation: { required: true },
				description: "episodeEntityIds to read",
				label: catalogMessage("query-parameter.episodes"),
				items: {
					type: "string",
					description: "Selected ID",
					label: catalogMessage("query-parameter.id"),
				},
			},
		},
	});
	const episode = table("entity", "activityEpisode");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ members }) => Result.succeed(members.items.length),
		queries: {
			members: selectedRows(episode, {
				limit: EPISODE_MEMBERSHIP_PAGE_SIZE,
				orderBy: [ascending(column(episode, "id"))],
				selection: { id: selectedField(column(episode, "id"), Schema.String) },
				where: and(
					entitySchemaPredicate(episode, input.config.episodeSchemaSlug, { kind: "self" }),
					inArray(column(episode, "id"), inputParameters.list("episodeEntityIds")),
					episodicEpisodeMembership(
						input.config,
						episode,
						inputParameters.value("parentEntityId"),
						"activityMember",
					),
				),
			}),
		},
	});
};
type ActivityEvent = EventCreate;

const activityEvent = (
	id: string,
	event: Pick<ActivityEvent, "occurredAt" | "properties" | "eventSchemaSlug">,
): ActivityEvent =>
	createEventChange(`${event.eventSchemaSlug}:${id}`, {
		...event,
		entity: existingEntity(EntityId.make(id)),
	});

const completeEvent = (
	id: string,
	when: MediaActivityWhen,
	submittedAt: string,
	details: MediaActivityDetails,
): ActivityEvent =>
	activityEvent(id, {
		eventSchemaSlug: "complete",
		occurredAt: when.kind === "date" ? when.finishedOn : submittedAt,
		properties: {
			...details,
			...(when.kind === "date" && when.startedOn !== undefined
				? { startedOn: when.startedOn }
				: {}),
			...(when.kind === "unknown" ? { dateUnknown: true } : {}),
			...(when.kind === "date" && when.calendarDate !== undefined
				? { calendarDate: when.calendarDate }
				: {}),
		},
	});

type ActivityHost = Pick<ScriptHost, "executeRyotql">;

type SettingsHost = Pick<ScriptHost, "log" | "getUserSettings">;

type BuiltEvents = {
	readonly schemaSlug: string;
	readonly details: MediaActivityDetails;
	readonly events: readonly ActivityEvent[];
};

/** The details, refusing any the event does not declare. */
const declaredDetails = (
	details: MediaActivityDetails,
	entitySchemaSlug: string,
	eventSchemaSlug: string,
) =>
	Effect.gen(function* () {
		const declared = mediaActivityDetailKeysFor(entitySchemaSlug, eventSchemaSlug);
		const field = mediaActivityDetailKeys.find(
			(key) => details[key] !== undefined && !declared.includes(key),
		);
		if (field !== undefined) {
			return yield* reject(catalogMessage("rejection.activity.detail-unsupported", { field }));
		}
		return details;
	});

const findTarget = (host: ActivityHost, id: string) =>
	Effect.gen(function* () {
		const target = yield* executeRyotqlRecipe(host.executeRyotql, targetRecipe, { id: id });
		if (target === undefined) {
			return yield* reject(catalogMessage("rejection.activity.entity-not-found"));
		}
		return target;
	});

const buildEvents = (
	{ entry, submittedAt }: MediaActivityLogInput,
	host: ActivityHost,
): Effect.Effect<BuiltEvents, unknown> =>
	Effect.gen(function* () {
		if (entry.kind === "status") {
			const { schemaSlug } = yield* findTarget(host, entry.entityId);
			const details = yield* declaredDetails(entry.details ?? {}, schemaSlug, entry.status);
			return {
				details,
				schemaSlug,
				events: [
					activityEvent(entry.entityId, { properties: details, eventSchemaSlug: entry.status }),
				],
			};
		}
		if (entry.kind === "complete") {
			const { schemaSlug } = yield* findTarget(host, entry.entityId);
			if (!lifecycleSchemaSlugs.has(schemaSlug)) {
				return yield* reject(catalogMessage("rejection.activity.cannot-complete-directly"));
			}
			const details = yield* declaredDetails(entry.details ?? {}, schemaSlug, "complete");
			return {
				details,
				schemaSlug,
				events: [completeEvent(entry.entityId, entry.when, submittedAt, details)],
			};
		}
		if (entry.kind === "progress") {
			const { schemaSlug } = yield* findTarget(host, entry.entityId);
			if (!lifecycleSchemaSlugs.has(schemaSlug)) {
				return yield* reject(catalogMessage("rejection.activity.no-progress"));
			}
			if (
				entry.progressPages !== undefined &&
				(!["book", "comic-book"].includes(schemaSlug) ||
					entry.progressPercent !== undefined ||
					entry.position !== undefined)
			) {
				return yield* reject(catalogMessage("rejection.activity.pages-conflict"));
			}
			const progressError = mediaProgressRuleError(
				schemaSlug,
				{ position: entry.position !== undefined, percent: entry.progressPercent !== undefined },
				true,
			);
			if (progressError !== undefined) {
				return yield* reject(progressError);
			}
			const positionError =
				entry.position === undefined ? undefined : mediaPositionError(schemaSlug, entry.position);
			if (positionError !== undefined) {
				return yield* reject(positionError);
			}
			const details = yield* declaredDetails(entry.details ?? {}, schemaSlug, "progress");
			return {
				details,
				schemaSlug,
				events: [
					activityEvent(entry.entityId, {
						eventSchemaSlug: "progress",
						occurredAt: entry.when?.kind === "date" ? entry.when.finishedOn : submittedAt,
						properties: {
							...(entry.when?.kind === "unknown" ? { dateUnknown: true } : {}),
							...(entry.when?.kind === "date" && entry.when.calendarDate !== undefined
								? { calendarDate: entry.when.calendarDate }
								: {}),
							...(entry.when?.kind === "date" && entry.when.startedOn !== undefined
								? { startedOn: entry.when.startedOn }
								: {}),
							...details,
							...(entry.progressPages === undefined ? {} : { progressPages: entry.progressPages }),
							...(entry.progressPercent === undefined
								? {}
								: { progressPercent: entry.progressPercent }),
							...(entry.position === undefined ? {} : { position: entry.position }),
						},
					}),
				],
			};
		}
		const { schemaSlug } = yield* findTarget(host, entry.parentEntityId);
		const config = episodicConfigs[schemaSlug];
		if (config === undefined) {
			return yield* reject(catalogMessage("rejection.activity.episodes-unsupported"));
		}
		let members = 0;
		for (
			let start = 0;
			start < entry.episodeEntityIds.length;
			start += EPISODE_MEMBERSHIP_PAGE_SIZE
		) {
			members += yield* executeRyotqlRecipe(
				host.executeRyotql,
				episodeMembersRecipe({ config: config }),
				{
					parentEntityId: entry.parentEntityId,
					episodeEntityIds: entry.episodeEntityIds.slice(
						start,
						start + EPISODE_MEMBERSHIP_PAGE_SIZE,
					),
				},
			);
		}
		if (members !== entry.episodeEntityIds.length) {
			return yield* reject(catalogMessage("rejection.activity.episode-parent-mismatch"));
		}
		return {
			schemaSlug,
			details: entry.details ?? {},
			events: entry.episodeEntityIds.map((id) =>
				completeEvent(id, entry.when, submittedAt, entry.details ?? {}),
			),
		};
	});

const detailValues = (
	details: MediaActivityDetails,
	detail: (typeof rememberedDetails)[number],
) => {
	const value = details[detail];
	if (value === undefined) {
		return [];
	}
	return typeof value === "string" ? [value] : value;
};

/** The settings patch that remembers each new source and platform in the lists of `schemaSlug`. */
const rememberedLists = (host: SettingsHost, schemaSlug: string, details: MediaActivityDetails) =>
	Effect.gen(function* () {
		const lists = rememberedDetails.flatMap((detail) => {
			const key = rememberedListSettingKey(detail, schemaSlug);
			const values = detailValues(details, detail);
			return key === undefined || values.length === 0 ? [] : [{ key, values }];
		});
		if (lists.length === 0) {
			return undefined;
		}
		const settings = yield* host.getUserSettings();
		const patch: Record<string, readonly string[]> = {};
		for (const { key, values } of lists) {
			const current = yield* Schema.decodeUnknownEffect(Schema.Array(Schema.String))(settings[key]);
			const next = rememberValues(current, values);
			if (next !== undefined) {
				patch[key] = next;
			}
		}
		return Object.keys(patch).length === 0 ? undefined : patch;
	}).pipe(
		Effect.catch((error) =>
			host
				.log([
					{
						level: "warning",
						message: "Could not remember the activity details in the user's settings",
						attributes: {
							schemaSlug,
							reason: error instanceof Error ? error.message : "Unknown failure",
						},
					},
				])
				.pipe(Effect.ignore, Effect.as(undefined)),
		),
	);

export default defineOperation({
	name: "Log media activity",
	slug: "media-activity-log",
	input: MediaActivityLogInput,
	output: MediaActivityLogOutput,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Log media activity",
		hints: { readOnly: false, idempotent: false, destructive: false },
		description:
			"Record completion, progress, lifecycle state, or episode activity for a title. Returns the saved count; repeated calls can create additional events.",
	},
	run: (input, host) =>
		Effect.gen(function* () {
			const { events, details, schemaSlug } = yield* buildEvents(input, host);
			const settings = yield* rememberedLists(host, schemaSlug, details);
			return {
				output: { count: events.length },
				changes: { ...(settings === undefined ? {} : { settings }), events: { changes: events } },
			};
		}),
});
