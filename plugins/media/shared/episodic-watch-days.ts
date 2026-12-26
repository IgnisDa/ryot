import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	castBoolean,
	castText,
	column,
	conditional,
	type dateBucket,
	defineRecipe,
	entitySchemaPredicate,
	eq,
	eventOrderDescending,
	groupAscending,
	groupDescending,
	gt,
	inArray,
	isNull,
	IsoDateString,
	join,
	jsonElementsJoin,
	literal,
	localDate,
	or,
	parameters,
	propertyBoolean,
	propertyJson,
	propertyNumber,
	propertyText,
	reportingTimeZone,
	schemaOwnerPredicate,
	selectedAggregate,
	selectedField,
	selectedMeasure,
	selectedRows,
	type SelectedSelection,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { EntityId, EventId, type PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

import {
	consumptionAmount,
	consumptionNumber,
	consumptionReady,
	consumptionValue,
} from "./consumption-recipes";
import type { Table } from "./entity-selections";
import { episodicEpisodeMembership } from "./episodic-selections";
import type { EpisodicKindConfig, ScalarExpression } from "./lifecycle-expressions";
import { eventSchemaIsOneOf, mediaEventSnapshotSelection } from "./media-recipes";
import { catalogMessage } from "./messages.generated";

/** Reviews linked to watch days inline; more mark the activity partial and defer to History. */
export const WATCH_DAY_REVIEW_LIMIT = 100;

type EpisodicWatchDayInput = {
	readonly limit: number;
	readonly alias: string;
	readonly entityId: ScalarExpression;
	readonly config: EpisodicKindConfig;
	readonly reference: PluginIdentityReference;
	readonly timeZone: Parameters<typeof dateBucket>[1]["timeZone"];
};

const episodicWatchDay = (event: Table, timeZone: EpisodicWatchDayInput["timeZone"]) =>
	conditional(
		eq(castText(consumptionValue(event, "attribution", "kind")), literal("date")),
		castText(consumptionValue(event, "attribution", "value")),
		castText(localDate(column(event, "occurredAt"), { timeZone })),
	);

/** Whether a record is a finished watch that belongs to the day it is dated to. */
const countsOnWatchDay = (event: Table) =>
	and(
		eq(column(event, "eventSchemaSlug"), literal("complete")),
		consumptionReady(event),
		gt(consumptionNumber(event, "episodeCompletions"), literal(0)),
		or(
			isNull(propertyBoolean(event, "dateUnknown")),
			eq(propertyBoolean(event, "dateUnknown"), literal(false)),
		),
	);

const episodicWatchDayScope = (input: EpisodicWatchDayInput, event: Table, episode: Table) => ({
	day: selectedField(episodicWatchDay(event, input.timeZone), Schema.String),
	joins: [join("inner", episode, eq(column(event, "entityId"), column(episode, "id")))],
	where: and(
		entitySchemaPredicate(episode, input.config.episodeSchemaSlug, input.reference),
		schemaOwnerPredicate(event, "eventSchemaPluginId", input.reference),
		countsOnWatchDay(event),
		episodicEpisodeMembership(input.config, episode, input.entityId, `${input.alias}Member`),
	),
});

export const episodicWatchDaysQuery = <const EpisodeFields extends SelectedSelection>(
	input: EpisodicWatchDayInput & {
		readonly orderProperties: readonly string[];
		readonly episodeFields: (episode: Table) => EpisodeFields;
	},
) => {
	const event = table("event", `${input.alias}Event`);
	const episode = table("entity", `${input.alias}Episode`);
	const { day, joins, where } = episodicWatchDayScope(input, event, episode);
	return selectedAggregate(event, {
		where,
		joins,
		limit: input.limit,
		orderBy: [
			groupDescending("day"),
			...input.orderProperties.map(groupAscending),
			groupAscending("episodeNumber"),
		],
		groupBy: {
			day,
			...input.episodeFields(episode),
			episodeId: selectedField(column(episode, "id"), EntityId),
			episodeName: selectedField(column(episode, "name"), Schema.String),
			episodeNumber: selectedField(propertyNumber(episode, "episodeNumber"), Schema.Finite),
			runtime: selectedField(propertyNumber(episode, "runtime"), Schema.NullOr(Schema.Finite)),
		},
		measures: {
			lastWatchedAt: selectedMeasure(
				{ function: "maximum", expr: column(event, "occurredAt") },
				IsoDateString,
			),
			minutes: selectedMeasure(
				{ function: "sum", expr: consumptionAmount(event, "minutes") },
				Schema.NullOr(Schema.Finite),
			),
			missing: selectedMeasure(
				{
					function: "sum",
					expr: conditional(
						eq(castBoolean(consumptionValue(event, "minutes", "missing")), literal(true)),
						literal(1),
						literal(0),
					),
				},
				Schema.NullOr(Schema.Finite),
			),
		},
	});
};

/** The sources each episode was watched on per watch day, one row per source. */
export const episodicWatchDaySourcesQuery = (input: EpisodicWatchDayInput) => {
	const event = table("event", `${input.alias}Event`);
	const episode = table("entity", `${input.alias}Episode`);
	const source = jsonElementsJoin(
		"inner",
		`${input.alias}Source`,
		propertyJson(event, "consumedOn"),
	);
	const { day, joins, where } = episodicWatchDayScope(input, event, episode);
	return selectedAggregate(event, {
		where,
		limit: input.limit,
		joins: [...joins, source],
		measures: { watches: selectedMeasure({ function: "count" }, Schema.Finite) },
		orderBy: [groupDescending("day"), groupAscending("episodeId"), groupAscending("source")],
		groupBy: {
			day,
			episodeId: selectedField(column(episode, "id"), EntityId),
			source: selectedField(castText(column(source, "value")), Schema.String),
		},
	});
};

/** The watch-day completions that reviews name, keyed like the watch days they belong to. */
export const episodicWatchDayReviewsQuery = (input: EpisodicWatchDayInput) => {
	const review = table("event", `${input.alias}Review`);
	const event = table("event", `${input.alias}Event`);
	const episode = table("entity", `${input.alias}Episode`);
	const { day, joins, where } = episodicWatchDayScope(input, event, episode);
	return selectedRows(review, {
		limit: input.limit,
		orderBy: eventOrderDescending(review),
		joins: [
			join("inner", event, eq(column(event, "id"), propertyText(review, "consumptionEventId"))),
			...joins,
		],
		selection: {
			day,
			id: selectedField(column(event, "id"), EventId),
			episodeId: selectedField(column(episode, "id"), EntityId),
		},
		where: and(
			where,
			schemaOwnerPredicate(review, "eventSchemaPluginId", input.reference),
			eq(column(review, "eventSchemaSlug"), literal("review")),
		),
	});
};

const episodicWatchRecordsParameters = parameters({
	fields: {
		episodeEntityIds: {
			type: "array",
			validation: { required: true },
			description: "Episodes to read",
			label: catalogMessage("query-parameter.episodes"),
			items: {
				type: "string",
				description: "Selected ID",
				label: catalogMessage("query-parameter.id"),
			},
		},
	},
});

/** What is stored about watching some episodes, latest first, with the watch day a record counts on. */
export const episodicWatchRecordsRecipe = (structural: {
	readonly reference: PluginIdentityReference;
}) => {
	const event = table("event", "watchRecordEvent");
	return defineRecipe({
		map: ({ records }) => Result.succeed(records),
		parameters: episodicWatchRecordsParameters.schema,
		queries: {
			records: selectedRows(event, {
				limit: 100,
				orderBy: eventOrderDescending(event),
				where: and(
					schemaOwnerPredicate(event, "eventSchemaPluginId", structural.reference),
					eventSchemaIsOneOf(event, ["complete", "progress"]),
					inArray(
						column(event, "entityId"),
						episodicWatchRecordsParameters.list("episodeEntityIds"),
					),
				),
				selection: {
					...mediaEventSnapshotSelection(event),
					eventSchemaSlug: selectedField(
						column(event, "eventSchemaSlug"),
						Schema.Literals(["complete", "progress"]),
					),
					day: selectedField(
						conditional(
							countsOnWatchDay(event),
							episodicWatchDay(event, reportingTimeZone),
							literal(null),
						),
						Schema.NullOr(Schema.String),
					),
				},
			}),
		},
	});
};

export const watchDayKey = (row: { readonly day: string; readonly episodeId: string }) =>
	JSON.stringify([row.day, row.episodeId]);
