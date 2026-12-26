import { expect } from "bun:test";

import type { ReportingSelection } from "@ryot-io/contract/modules/analytics/reporting";
import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { DatabaseSession } from "@ryot-io/kernel-backend/platform/db/session";
import * as tables from "@ryot-io/kernel-backend/schema/tables/combined";
import {
	add,
	and,
	castBoolean,
	castDate,
	castText,
	coalesce,
	column,
	conditional,
	countIf,
	dateBucket,
	defineRecipe,
	eq,
	groupAscending,
	gt,
	isNotNull,
	literal,
	localDate,
	localHour,
	measureDescending,
	not,
	parameters,
	type Recipe,
	reportingTimeZone,
	selectedAggregate,
	selectedField,
	selectedMeasure,
	sumOf,
} from "@ryot-io/plugin-kit/ryotql";
import { REPORTING_BUCKET_LIMIT, UTC } from "@ryot-io/plugin-kit/schema";
import {
	reportingArguments,
	reportingGroupingExpression,
	reportingParameterFields,
	reportingWindow,
} from "@ryot-io/ryotql-recipes/reporting-parameters";
import { arrayContaining, objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";

import {
	executeRecipe,
	insertEntities,
	insertEvents,
	mediaDatabaseLayer,
	mediaPluginId,
	mediaReference,
	type MediaUser,
	setReportingTimeZone,
	storeConsumptionRollups,
} from "../tests/media-database";
import {
	mediaAnalyticsHoursRecipe,
	mediaAnalyticsRankingRecipe,
	mediaAnalyticsSummaryRecipe,
	mediaAnalyticsTrendRecipe,
} from "./analytics-recipes";
import { consumptionAmountUnits } from "./consumption-allocation";
import { ConsumptionContribution } from "./consumption-projection";
import {
	consumptionActiveDay,
	consumptionDetail,
	consumptionNumber,
	consumptionScopeParameterFields,
	consumptionValue,
	mediaTypeJoin,
} from "./consumption-recipes";
import type { Table } from "./entity-selections";
import { catalogMessage } from "./messages.generated";

const args = parameters({
	fields: {
		...reportingParameterFields,
		...consumptionScopeParameterFields,
		mediaType: {
			type: "string",
			description: "Media type",
			label: catalogMessage("query-parameter.media-type"),
		},
	},
});
const flag = (event: Table, ...path: string[]) =>
	eq(castBoolean(consumptionValue(event, ...path)), literal(true));
const summed = (event: Table, ...path: string[]) =>
	sumOf(coalesce(consumptionNumber(event, ...path), literal(0)));
const completions = (event: Table) => ({
	titleCompletions: summed(event, "titleCompletions"),
	activeObservations: countIf(flag(event, "activeObservation")),
	episodeCompletions: sumOf(
		add(
			coalesce(consumptionNumber(event, "episodeCompletions"), literal(0)),
			add(
				coalesce(consumptionNumber(event, "episodes", "recorded"), literal(0)),
				coalesce(consumptionNumber(event, "episodes", "estimated"), literal(0)),
			),
		),
	),
});
const measures = (event: Table) => ({
	...completions(event),
	...Object.fromEntries(
		consumptionAmountUnits.flatMap((unit) => [
			[`${unit}Recorded`, summed(event, unit, "recorded")],
			[`${unit}Estimated`, summed(event, unit, "estimated")],
			[`${unit}Missing`, countIf(flag(event, unit, "missing"))],
			[`${unit}Superseded`, countIf(flag(event, unit, "supersededEstimate"))],
			[
				`${unit}Known`,
				countIf(
					and(
						isNotNull(consumptionValue(event, unit)),
						not(flag(event, unit, "missing")),
						not(flag(event, unit, "supersededEstimate")),
					),
				),
			],
		]),
	),
});
const activeDays = (event: Table) =>
	selectedMeasure(
		{
			function: "countDistinct",
			expr: conditional(
				flag(event, "activeObservation"),
				consumptionActiveDay(event, reportingTimeZone),
				literal(null),
			),
		},
		Schema.Finite,
	);
const filtered = (source: ReturnType<typeof consumptionDetail>) =>
	and(
		source.where,
		args.whenSet(
			"mediaType",
			eq(column(source.entity, "entitySchemaSlug"), args.value("mediaType")),
		),
	);
const attributionKind = (event: Table) => castText(consumptionValue(event, "attribution", "kind"));
const attributedAt = (event: Table) => castDate(consumptionValue(event, "attribution", "value"));
const input = { reference: mediaReference };

/** The event-based reports the rollup recipes replaced, read from each event's contribution. */
const periodReports = (side: "current" | "previous") => {
	const period = reportingWindow(side);
	const summary = consumptionDetail(input, `${side}Summary`, period);
	const type = mediaTypeJoin(summary.entity, `${side}SummaryType`, mediaReference);
	const trend = consumptionDetail(input, `${side}Trend`, period);
	return {
		activeDays: selectedAggregate(summary.event, {
			joins: summary.joins,
			where: summary.where,
			measures: { activeDays: activeDays(summary.event) },
		}),
		types: selectedAggregate(summary.event, {
			where: summary.where,
			joins: [...summary.joins, type.join],
			orderBy: [groupAscending("mediaType")],
			groupBy: { label: type.label, mediaType: type.slug },
			measures: {
				...measures(summary.event),
				activeDays: activeDays(summary.event),
				distinctTitles: selectedMeasure(
					{
						function: "countDistinct",
						expr: conditional(
							gt(consumptionNumber(summary.event, "titleCompletions"), literal(0)),
							column(summary.event, "entityId"),
							literal(null),
						),
					},
					Schema.Finite,
				),
			},
		}),
		trend: selectedAggregate(trend.event, {
			joins: trend.joins,
			limit: REPORTING_BUCKET_LIMIT,
			orderBy: [groupAscending("at")],
			measures: measures(trend.event),
			where: and(filtered(trend), isNotNull(consumptionActiveDay(trend.event, reportingTimeZone))),
			groupBy: {
				at: selectedField(
					reportingGroupingExpression((bucket) =>
						conditional(
							eq(attributionKind(trend.event), literal("date")),
							localDate(dateBucket(attributedAt(trend.event), { bucket, timeZone: UTC }), {
								timeZone: UTC,
							}),
							localDate(
								dateBucket(attributedAt(trend.event), { bucket, timeZone: reportingTimeZone }),
								{ timeZone: reportingTimeZone },
							),
						),
					),
					Schema.String,
				),
			},
		}),
	};
};
const ranking = (by: "titleCompletions" | "activeObservations" | "episodeCompletions") => {
	const source = consumptionDetail(input, `${by}Rank`, reportingWindow("current"));
	const type = mediaTypeJoin(source.entity, `${by}RankType`, mediaReference);
	return selectedAggregate(source.event, {
		where: filtered(source),
		joins: [...source.joins, type.join],
		measures: completions(source.event),
		orderBy: [measureDescending(by), groupAscending("entityId")],
		groupBy: {
			label: type.label,
			mediaType: type.slug,
			name: selectedField(column(source.entity, "name"), Schema.String),
			entityId: selectedField(column(source.event, "entityId"), Schema.String),
		},
	});
};
const hours = consumptionDetail(input, "hourly", reportingWindow("current"));
const current = periodReports("current");
const previous = periodReports("previous");
const eventReports = defineRecipe({
	parameters: args.schema,
	queries: {
		currentTypes: current.types,
		currentTrend: current.trend,
		previousTypes: previous.types,
		previousTrend: previous.trend,
		currentActiveDays: current.activeDays,
		previousActiveDays: previous.activeDays,
		titleCompletions: ranking("titleCompletions"),
		activeObservations: ranking("activeObservations"),
		episodeCompletions: ranking("episodeCompletions"),
		hours: selectedAggregate(hours.event, {
			limit: 24,
			joins: hours.joins,
			measures: measures(hours.event),
			orderBy: [groupAscending("hour")],
			where: and(filtered(hours), eq(attributionKind(hours.event), literal("instant"))),
			groupBy: {
				hour: selectedField(
					localHour(attributedAt(hours.event), { timeZone: reportingTimeZone }),
					Schema.Finite,
				),
			},
		}),
	},
});

const titles = [
	{ id: "book-1", slug: "book", subject: "book-1", units: ["pages", "minutes"] },
	{ id: "movie-1", slug: "movie", subject: "movie-1", units: ["minutes"] },
	{ id: "anime-1", slug: "anime", subject: "anime-1", units: ["episodes", "chapters", "volumes"] },
	{ id: "episode-1", subject: "show-1", units: ["minutes"], slug: "show-episode" },
	{ id: "book-2", slug: "book", units: ["pages"], subject: "book-2" },
	{ id: "episode-2", subject: "show-1", units: ["minutes"], slug: "show-episode" },
	{ id: "movie-2", slug: "movie", subject: "movie-2", units: ["minutes"] },
	{ id: "episode-3", units: ["minutes"], subject: "podcast-1", slug: "podcast-episode" },
	{ id: "anime-2", slug: "anime", subject: "anime-2", units: ["episodes"] },
] as const;

const day = 86_400_000;
/** Instants on both sides of local midnights, DST changes and week, month and year starts. */
const boundaries = [
	"2025-11-02T05:30:00Z",
	"2025-11-02T06:30:00Z",
	"2025-12-31T18:29:00Z",
	"2025-12-31T18:30:00Z",
	"2026-01-01T04:59:00Z",
	"2026-01-01T05:00:00Z",
	"2026-03-08T06:59:00Z",
	"2026-03-08T07:00:00Z",
	"2026-03-09T03:59:00Z",
	"2026-03-09T04:00:00Z",
	"2026-10-31T18:29:00Z",
	"2026-10-31T18:30:00Z",
	"2026-11-01T04:30:00Z",
	"2026-11-01T05:30:00Z",
	"2026-11-01T06:30:00Z",
	"2026-11-01T07:30:00Z",
	"2026-11-01T23:59:00Z",
	"2026-11-02T00:00:00Z",
	"2026-11-02T04:59:00Z",
	"2026-11-02T05:00:00Z",
	"2026-11-30T04:59:00Z",
	"2026-11-30T05:00:00Z",
	"2026-12-01T04:59:00Z",
	"2026-12-01T05:00:00Z",
	"2026-12-31T09:59:00Z",
	"2026-12-31T10:00:00Z",
	"2026-12-31T23:59:00Z",
	"2027-01-01T04:59:00Z",
	"2027-01-01T05:00:00Z",
];
const instants = [
	...boundaries,
	...Array.from({ length: 70 }, (_, index) =>
		new Date(Date.UTC(2025, 8, 1) + index * 7 * day + ((index * 5) % 24) * 3_600_000).toISOString(),
	),
];
/** Date-only evidence within a day of the UTC date of its instant, as the consumption policy keeps it. */
const dating = (index: number, occurredAt: string) => {
	const calendarDate = new Date(Date.parse(occurredAt) + ((index % 3) - 1) * day)
		.toISOString()
		.slice(0, 10);
	if (index % 10 === 6 || index % 10 === 7) {
		return { properties: { calendarDate }, attribution: { kind: "date", value: calendarDate } };
	}
	if (index % 10 === 8) {
		return { attribution: { kind: "unknown" }, properties: { dateUnknown: true } };
	}
	return { properties: {}, attribution: { kind: "instant", value: occurredAt } };
};
const history = (prefix: string) =>
	instants.map((occurredAt, index) => {
		const title = titles[index % titles.length] ?? titles[0];
		const episode = title.slug.endsWith("-episode");
		const complete = index % 5 === 1;
		const { properties, attribution } = dating(index, occurredAt);
		return {
			occurredAt,
			properties,
			entityId: title.id,
			ready: index % 10 !== 9,
			entitySchemaSlug: title.slug,
			subjectEntityId: title.subject,
			slug: complete ? "complete" : "progress",
			eventId: `${prefix}event-${String(index).padStart(3, "0")}`,
			contribution: {
				attribution,
				activeObservation: index % 4 !== 0,
				titleCompletions: complete && !episode ? 1 : 0,
				episodeCompletions: complete && episode ? 1 : 0,
				...Object.fromEntries(
					title.units.map((unit, offset) => [
						unit,
						{
							missing: (index + offset) % 7 === 0,
							estimated: ((index + offset) % 4) * 0.25,
							recorded: ((index * 3 + offset) % 5) * 0.5,
							supersededEstimate: (index + offset) % 5 === 0,
						},
					]),
				),
			},
		};
	});

const storeHistory = (user: MediaUser, prefix: string, timeZone: TimeZone) =>
	Effect.gen(function* () {
		const events = history(prefix);
		yield* insertEvents(
			events.map(({ slug, eventId, entityId, occurredAt, properties, subjectEntityId }) => ({
				slug,
				user,
				entityId,
				properties,
				id: eventId,
				occurredAt: new Date(occurredAt),
				...(subjectEntityId === entityId ? {} : { sessionEntityId: subjectEntityId }),
			})),
		);
		const ready = yield* Effect.forEach(
			events.filter((event) => event.ready),
			(event) =>
				Effect.map(
					Schema.decodeUnknownEffect(ConsumptionContribution)(event.contribution),
					(contribution) => ({ ...event, contribution }),
				),
		);
		const session = yield* DatabaseSession;
		yield* session.run((db) =>
			db
				.insert(tables.derivedValue)
				.values(
					ready.map((event) => ({
						userId: user,
						kind: "event" as const,
						targetId: event.eventId,
						pluginId: mediaPluginId,
						subjectEntityId: event.subjectEntityId,
						value: { contribution: event.contribution },
					})),
				),
		);
		yield* storeConsumptionRollups({
			timeZone,
			rows: ready,
			userId: user,
			pluginId: mediaPluginId,
		});
	});

const scenarios: ReadonlyArray<{
	readonly entityId?: string;
	readonly mediaType?: string;
	readonly consistency?: boolean;
	readonly selection: ReportingSelection;
}> = [
	{ selection: { grouping: "year", range: { kind: "all-time" }, comparison: "previous-period" } },
	{
		consistency: true,
		selection: { grouping: "day", range: { kind: "all-time" }, comparison: "previous-period" },
	},
	{
		selection: {
			grouping: "day",
			comparison: "previous-period",
			range: { days: 7, kind: "rolling" },
		},
	},
	{
		mediaType: "book",
		selection: {
			grouping: "week",
			comparison: "previous-period",
			range: { days: 30, kind: "rolling" },
		},
	},
	{
		selection: {
			grouping: "auto",
			comparison: "previous-period",
			range: { days: 90, kind: "rolling" },
		},
	},
	{
		entityId: "episode-1",
		selection: { grouping: "auto", comparison: "none", range: { days: 365, kind: "rolling" } },
	},
	{
		selection: {
			grouping: "day",
			comparison: "previous-period",
			range: { offset: 0, unit: "week", kind: "calendar" },
		},
	},
	{
		selection: {
			grouping: "day",
			comparison: "previous-period",
			range: { offset: -1, unit: "week", kind: "calendar" },
		},
	},
	{
		selection: {
			grouping: "week",
			comparison: "previous-period",
			range: { offset: -1, unit: "month", kind: "calendar" },
		},
	},
	{
		consistency: true,
		selection: {
			grouping: "month",
			comparison: "previous-period",
			range: { offset: 0, unit: "month", kind: "calendar" },
		},
	},
	{
		mediaType: "show-episode",
		selection: {
			grouping: "month",
			comparison: "previous-period",
			range: { offset: 0, unit: "year", kind: "calendar" },
		},
	},
	{
		selection: {
			grouping: "auto",
			comparison: "previous-period",
			range: { offset: -1, unit: "year", kind: "calendar" },
		},
	},
	{
		selection: {
			grouping: "day",
			comparison: "previous-period",
			range: { kind: "custom", endDate: "2026-03-09", startDate: "2026-02-27" },
		},
	},
	{
		selection: {
			grouping: "month",
			comparison: "none",
			range: { kind: "custom", endDate: "2026-11-02", startDate: "2025-10-01" },
		},
	},
];

const rankings = ["titleCompletions", "activeObservations", "episodeCompletions"] as const;

/** Every ranking page, read a few titles at a time so each page joins only its own titles. */
const rankedPages = (
	argumentsValue: Recipe.Arguments<ReturnType<typeof mediaAnalyticsRankingRecipe>>,
) =>
	Effect.gen(function* () {
		const recipe = mediaAnalyticsRankingRecipe({ reference: mediaReference });
		const items: Array<unknown> = [];
		let after: null | string | undefined;
		while (after !== null) {
			const page = yield* executeRecipe("owner", recipe, argumentsValue, {
				ranking: { limit: 4, ...(after === undefined ? {} : { after }) },
			});
			items.push(...page.items);
			after = page.pageInfo.nextCursor;
		}
		return items;
	});

const compareReports = Effect.fn(function* (covered: Set<string>) {
	for (const [index, scenario] of scenarios.entries()) {
		const scope = {
			...reportingArguments(scenario.selection),
			consistency: scenario.consistency ?? false,
			...(scenario.entityId === undefined ? {} : { entityId: scenario.entityId }),
		};
		const filters = {
			...scope,
			...(scenario.mediaType === undefined ? {} : { mediaType: scenario.mediaType }),
		};
		const expected = yield* executeRecipe("owner", eventReports, filters);
		const compared =
			scenario.selection.comparison === "previous-period" &&
			scenario.selection.range.kind !== "all-time" &&
			scenario.consistency !== true;

		const summary = yield* executeRecipe(
			"owner",
			mediaAnalyticsSummaryRecipe({ reference: mediaReference }),
			scope,
		);
		expect(summary.current.types).toEqual<unknown>(expected.currentTypes.items);
		expect(summary.current.activeDays).toBe(expected.currentActiveDays.activeDays);
		expect(summary.previous).toEqual<unknown>(
			compared
				? objectContaining({
						types: expected.previousTypes.items,
						activeDays: expected.previousActiveDays.activeDays,
					})
				: null,
		);

		const trend = yield* executeRecipe(
			"owner",
			mediaAnalyticsTrendRecipe({ reference: mediaReference }),
			filters,
		);
		expect(trend.current.items).toEqual<unknown>(expected.currentTrend.items);
		expect(trend.previous).toEqual<unknown>(
			compared ? { items: expected.previousTrend.items } : null,
		);

		const hourly = yield* executeRecipe(
			"owner",
			mediaAnalyticsHoursRecipe({ reference: mediaReference }),
			filters,
		);
		expect(hourly).toEqual<unknown>(expected.hours.items);

		const rankingBy = rankings[index % rankings.length] ?? "titleCompletions";
		expect(yield* rankedPages({ ...filters, rankingBy })).toEqual<unknown>(
			expected[rankingBy].items,
		);

		for (const [name, rows] of [
			["types", expected.currentTypes.items],
			["previous types", compared ? expected.previousTypes.items : []],
			["trend", expected.currentTrend.items],
			["hours", expected.hours.items],
			["ranking", expected.titleCompletions.items],
		] as const) {
			if (rows.length > 0) {
				covered.add(name);
			}
		}
	}
});

layer(
	Layer.effectContext(
		TestClock.withLive(Layer.build(mediaDatabaseLayer("media_analytics_rollups"))),
	),
)((test) => {
	test.effect(
		"reports from rollup rows exactly what the events' contributions report, as time passes and the reporting zone changes",
		() =>
			Effect.gen(function* () {
				const kolkata = TimeZone.make("Asia/Kolkata");
				yield* insertEntities([
					{ id: "show-1", slug: "show" },
					{ id: "podcast-1", slug: "podcast" },
					...titles.map(({ id, slug }) => ({ id, slug, name: `Title ${id}` })),
				]);
				yield* setReportingTimeZone("owner", kolkata);
				yield* storeHistory("owner", "", kolkata);
				yield* storeHistory("other", "other-", TimeZone.make("UTC"));
				const covered = new Set<string>();
				for (const [zone, now] of [
					["Asia/Kolkata", "2026-10-31T18:45:00Z"],
					["Asia/Kolkata", "2026-11-02T01:00:00Z"],
					["America/New_York", "2026-03-09T04:30:00Z"],
					["America/New_York", "2026-11-01T06:15:00Z"],
					["America/New_York", "2026-11-30T23:30:00Z"],
					["America/New_York", "2026-12-01T05:30:00Z"],
					["America/New_York", "2027-01-01T05:30:00Z"],
					["Pacific/Kiritimati", "2026-12-31T09:30:00Z"],
					["Pacific/Kiritimati", "2026-12-31T10:30:00Z"],
				] as const) {
					yield* setReportingTimeZone("owner", TimeZone.make(zone));
					yield* TestClock.setTime(Date.parse(now));
					yield* compareReports(covered);
				}
				expect([...covered].sort()).toEqual([
					"hours",
					"previous types",
					"ranking",
					"trend",
					"types",
				]);
			}),
		testTimeout,
	);

	test.effect("ranks a title whose entity no longer exists without its name", () =>
		Effect.gen(function* () {
			yield* insertEntities([{ slug: "show", id: "kept-show" }]);
			yield* storeConsumptionRollups({
				userId: "other",
				pluginId: mediaPluginId,
				timeZone: TimeZone.make("UTC"),
				rows: [
					{
						entityId: "removed-episode",
						subjectEntityId: "kept-show",
						eventId: "removed-episode-event",
						entitySchemaSlug: "show-episode",
						contribution: {
							titleCompletions: 0,
							episodeCompletions: 1,
							activeObservation: true,
							attribution: { kind: "instant", value: "2026-10-01T12:00:00.000Z" },
						},
					},
				],
			});
			const ranked = yield* executeRecipe(
				"other",
				mediaAnalyticsRankingRecipe({ reference: mediaReference }),
				{
					...reportingArguments({
						grouping: "year",
						comparison: "none",
						range: { kind: "all-time" },
					}),
					rankingBy: "episodeCompletions",
				},
			);
			expect(ranked.items).toEqual<unknown>(
				arrayContaining([
					objectContaining({ name: null, mediaType: "show-episode", entityId: "removed-episode" }),
				]),
			);
		}),
	);
});
