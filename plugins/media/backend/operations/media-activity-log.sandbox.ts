import {
	createEventChange,
	type EventCreate,
	executeRyotqlRecipe,
	existingEntity,
	type ScriptHost,
} from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation, reject } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	defineRecipe,
	entitySchemaPredicate,
	inArray,
	or,
	parameters,
	readAllPages,
	selectedField,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { EntityId, rememberValues } from "@ryot-io/plugin-kit/schema";

import {
	mediaActivityDetailKeys,
	mediaActivityDetailKeysFor,
	type MediaActivityDetails,
} from "../../shared/activity-details";
import {
	episodicEarlierUnwatchedRecipe,
	episodicLastEpisodeRecipe,
	seasonUnwatchedRecipe,
} from "../../shared/activity-log-recipes";
import { mediaPositionError } from "../../shared/consumption";
import { entityId } from "../../shared/entity-selections";
import { episodicEpisodeMembership } from "../../shared/episodic-selections";
import {
	type EpisodicKindConfig,
	podcastEpisodicKindConfig,
	showEpisodicKindConfig,
} from "../../shared/lifecycle-expressions";
import { mediaProgressRuleError } from "../../shared/media-activity-fields";
import {
	MAX_ACTIVITY_EPISODES,
	MEDIA_ACTIVITY_FOLLOW_UP_SLUG,
	type MediaActivityFollowUpContext,
	type MediaActivityLogInput,
	type MovedActivity,
} from "../../shared/media-activity-operations";
import { mediaProgressUnits } from "../../shared/media-activity-profiles";
import { builtinMediaEntitySchemaSlugs } from "../../shared/media-schema-slugs";
import { catalogMessage } from "../../shared/messages.generated";
import { mediaActivityLogContract } from "../../shared/operation-contracts";
import { rememberedDetails, rememberedListSettingKey } from "../../shared/remembered-lists";
import { type ActivityDate, resolveWhen } from "./activity-when";
import { loadLaterBacklog } from "./later-backlog";
import { loadLaterProgress } from "./later-progress";
import { placeActivity } from "./moved-activity";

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
	{ occurredAt, properties }: ActivityDate,
	details: MediaActivityDetails,
): ActivityEvent =>
	activityEvent(id, {
		occurredAt,
		eventSchemaSlug: "complete",
		properties: { ...details, ...properties },
	});

type SettingsHost = Pick<ScriptHost, "log" | "getUserSettings">;

type ActivityHost = Pick<ScriptHost, "executeRyotql" | "getUserPreferences">;

type BuiltEvents = {
	readonly schemaSlug: string;
	readonly details: MediaActivityDetails;
	readonly events: readonly ActivityEvent[];
	/** Later progress of the run that this activity ends. */
	readonly progress?: readonly MovedActivity[];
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

type LoggedEntry = Exclude<MediaActivityLogInput["entry"], { readonly kind: "season" }>;

const isDated = (entry: LoggedEntry) =>
	entry.kind !== "status" && (entry.when?.kind === "time" || entry.when?.kind === "day");

/** The entry to log, with a season spelled out as its episodes that are still unwatched. */
const resolveEntry = (entry: MediaActivityLogInput["entry"], host: ActivityHost) =>
	Effect.gen(function* () {
		if (entry.kind !== "season") {
			return entry;
		}
		const { when, parentEntityId, seasonEntityId } = entry;
		const unwatched = yield* readAllPages((after) =>
			executeRyotqlRecipe(
				host.executeRyotql,
				seasonUnwatchedRecipe({ reference: { kind: "self" } }),
				{ parentEntityId, seasonEntityId },
				{ pages: { episodes: { after } } },
			),
		);
		if (unwatched.items.length === 0) {
			return yield* reject(catalogMessage("rejection.activity.nothing-to-change"));
		}
		if (unwatched.items.length > MAX_ACTIVITY_EPISODES) {
			return yield* reject(
				catalogMessage("rejection.activity.season-too-long", { count: MAX_ACTIVITY_EPISODES }),
			);
		}
		return {
			when,
			parentEntityId,
			kind: "episodes" as const,
			episodeEntityIds: unwatched.items.map(({ id }) => id),
		};
	});

const requireEpisodes = (
	host: ActivityHost,
	config: EpisodicKindConfig,
	parentEntityId: string,
	episodeEntityIds: readonly string[],
) =>
	Effect.gen(function* () {
		let members = 0;
		for (let start = 0; start < episodeEntityIds.length; start += EPISODE_MEMBERSHIP_PAGE_SIZE) {
			members += yield* executeRyotqlRecipe(host.executeRyotql, episodeMembersRecipe({ config }), {
				parentEntityId,
				episodeEntityIds: episodeEntityIds.slice(start, start + EPISODE_MEMBERSHIP_PAGE_SIZE),
			});
		}
		if (members !== episodeEntityIds.length) {
			return yield* reject(catalogMessage("rejection.activity.episode-parent-mismatch"));
		}
		return undefined;
	});

/** The backlog entries this activity takes its title out of, when it is dated before them. */
const backlogBefore = (
	host: ActivityHost,
	entry: LoggedEntry,
	loggedAt: string,
	submittedAt: string,
) => {
	if (entry.kind === "status" || !isDated(entry)) {
		return Effect.succeed([]);
	}
	const later = (titleId: string, entityIds: readonly string[]) =>
		loadLaterBacklog(host, { titleId, loggedAt, entityIds, until: submittedAt });
	if (entry.kind === "episodes") {
		return later(entry.parentEntityId, entry.episodeEntityIds);
	}
	const parentEntityId = entry.kind === "progress" ? entry.parentEntityId : undefined;
	return later(parentEntityId ?? entry.entityId, [entry.entityId]);
};

const buildEvents = (
	entry: LoggedEntry,
	date: ActivityDate,
	submittedAt: string,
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
			const progress =
				entry.endsRun === true && isDated(entry)
					? yield* loadLaterProgress(host, {
							until: submittedAt,
							entityIds: [entry.entityId],
							finishedOn: date.occurredAt,
						})
					: [];
			return {
				details,
				progress,
				schemaSlug,
				events: [completeEvent(entry.entityId, date, details)],
			};
		}
		if (entry.kind === "progress") {
			const { parentEntityId } = entry;
			const target = yield* findTarget(host, parentEntityId ?? entry.entityId);
			const config = episodicConfigs[target.schemaSlug];
			if ((config === undefined) !== (parentEntityId === undefined)) {
				return yield* reject(catalogMessage("rejection.activity.no-progress"));
			}
			if (config !== undefined && parentEntityId !== undefined) {
				yield* requireEpisodes(host, config, parentEntityId, [entry.entityId]);
			}
			const schemaSlug = config?.episodeSchemaSlug ?? target.schemaSlug;
			const progressError = mediaProgressRuleError(
				schemaSlug,
				{ position: entry.position !== undefined, percent: entry.progressPercent !== undefined },
				true,
			);
			if (progressError !== undefined) {
				return yield* reject(progressError);
			}
			const positionError =
				entry.position === undefined
					? undefined
					: mediaPositionError(mediaProgressUnits(schemaSlug), entry.position);
			if (positionError !== undefined) {
				return yield* reject(positionError);
			}
			const details = yield* declaredDetails(entry.details ?? {}, schemaSlug, "progress");
			return {
				details,
				schemaSlug: target.schemaSlug,
				events: [
					activityEvent(entry.entityId, {
						eventSchemaSlug: "progress",
						occurredAt: date.occurredAt,
						properties: {
							...date.properties,
							...details,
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
		yield* requireEpisodes(host, config, entry.parentEntityId, entry.episodeEntityIds);
		return {
			schemaSlug,
			details: entry.details ?? {},
			events: entry.episodeEntityIds.map((id) => completeEvent(id, date, entry.details ?? {})),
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

/** The title or season that logging these episodes finished, when their last one is its last. */
const finishedByEpisodes = (
	host: ActivityHost,
	config: EpisodicKindConfig,
	entry: Extract<LoggedEntry, { readonly kind: "episodes" }>,
	wholeSeason: boolean,
) =>
	Effect.gen(function* () {
		const last = yield* executeRyotqlRecipe(
			host.executeRyotql,
			episodicLastEpisodeRecipe({ config, reference: { kind: "self" } }),
			{ parentEntityId: entry.parentEntityId, episodeEntityIds: entry.episodeEntityIds },
		);
		if (last.endsTitle) {
			return entry.parentEntityId;
		}
		return wholeSeason || entry.episodeEntityIds.length > 1 ? last.seasonId : null;
	});

/** Whether dating this activity again, with all the progress that could move with it, is one save. */
const canDateAgain = (host: ActivityHost, entry: LoggedEntry, submittedAt: string) =>
	Effect.gen(function* () {
		if (!("when" in entry) || entry.when?.kind !== "now" || entry.kind === "progress") {
			return false;
		}
		if (entry.kind === "complete" || entry.episodeEntityIds.length === 1) {
			return true;
		}
		const progress = yield* loadLaterProgress(host, {
			until: submittedAt,
			entityIds: entry.episodeEntityIds,
			finishedOn: "1970-01-01T00:00:00.000Z",
		});
		return entry.episodeEntityIds.length + progress.length <= MAX_ACTIVITY_EPISODES;
	});

/** What the client offers beside the saved message; nothing for one part of a larger choice. */
const followUps = (
	host: ActivityHost,
	entry: LoggedEntry,
	schemaSlug: string,
	wholeSeason: boolean,
	activity: readonly MovedActivity[],
	to: string,
	submittedAt: string,
) =>
	Effect.gen(function* () {
		if (entry.kind === "episodes" && entry.partial === true) {
			return undefined;
		}
		const context: { kind: "logged" } & Partial<
			Extract<MediaActivityFollowUpContext, { readonly kind: "logged" }>
		> = { kind: "logged", ...(activity.length === 0 ? {} : { moved: { to, activity } }) };
		const offered = {
			context,
			undo: true as const,
			operationSlug: MEDIA_ACTIVITY_FOLLOW_UP_SLUG,
			...((yield* canDateAgain(host, entry, submittedAt)) ? { date: true as const } : {}),
		};
		if (entry.kind === "complete") {
			return {
				...offered,
				rate: true as const,
				context: { ...context, rateEntityId: EntityId.make(entry.entityId) },
			};
		}
		const config = episodicConfigs[schemaSlug];
		if (entry.kind !== "episodes" || config === undefined) {
			return offered;
		}
		const finished = yield* finishedByEpisodes(host, config, entry, wholeSeason);
		const rating =
			finished === null
				? {}
				: { rate: true as const, context: { ...context, rateEntityId: EntityId.make(finished) } };
		const [only, ...others] = entry.episodeEntityIds;
		if (only === undefined || others.length > 0 || wholeSeason) {
			return { ...offered, ...rating };
		}
		const earlier = yield* executeRyotqlRecipe(
			host.executeRyotql,
			episodicEarlierUnwatchedRecipe({ config, reference: { kind: "self" } }),
			{ episodeEntityId: only, parentEntityId: entry.parentEntityId },
		);
		if (earlier.hasMore || earlier.items.length === 0) {
			return { ...offered, ...rating };
		}
		const count = earlier.items.length;
		return {
			...offered,
			...rating,
			more: {
				label: catalogMessage("log.follow-up.mark-earlier", { count }),
				done: catalogMessage("log.follow-up.earlier-marked", { count }),
			},
			context: {
				...context,
				...rating.context,
				earlier: {
					when: entry.when,
					kind: config.kind,
					episodeEntityId: EntityId.make(only),
					parentEntityId: EntityId.make(entry.parentEntityId),
					...(entry.details === undefined ? {} : { details: entry.details }),
				},
			},
		};
	});

export default defineOperation({
	name: "Log media activity",
	contract: mediaActivityLogContract,
	public: {
		demoAccess: "protected",
		title: "Log media activity",
		hints: { idempotent: false, destructive: false },
		description:
			"Record completion, progress, lifecycle state, or episode activity for a title. Returns the saved count; repeated calls can create additional events.",
	},
	run: (input, host) =>
		Effect.gen(function* () {
			const entry = yield* resolveEntry(input.entry, host);
			const date = yield* resolveWhen(
				host,
				(entry.kind === "status" ? undefined : entry.when) ?? { kind: "now" },
				entry.kind === "progress" ? "progress" : "complete",
				input.submittedAt,
			);
			const {
				events,
				details,
				schemaSlug,
				progress = [],
			} = yield* buildEvents(entry, date, input.submittedAt, host);
			const backlog = yield* backlogBefore(host, entry, date.occurredAt, input.submittedAt);
			const moved = [...progress, ...backlog];
			const settings = yield* rememberedLists(host, schemaSlug, details);
			const offered = yield* followUps(
				host,
				entry,
				schemaSlug,
				input.entry.kind === "season",
				moved,
				date.occurredAt,
				input.submittedAt,
			);
			const { occurredAt } = date;
			const { calendarDate = null } = date.properties;
			const placed = moved.map((activity) => placeActivity(activity, { occurredAt, calendarDate }));
			return {
				output: { count: events.length, ...(offered === undefined ? {} : { followUps: offered }) },
				changes: {
					...(settings === undefined ? {} : { settings }),
					events: { changes: [...events, ...placed] },
				},
			};
		}),
});
