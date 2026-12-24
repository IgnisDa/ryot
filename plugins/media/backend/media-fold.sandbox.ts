import { executeRyotqlRecipe, type ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineFold,
	type FoldEventChange,
	type FoldRun,
	type FoldValueResult,
	readFoldSubjects,
} from "@ryot-io/plugin-backend-sdk/folds";
import { Array, Effect } from "@ryot-io/plugin-kit/effect";
import { foldSubjectRows, readAllPages, type Recipe } from "@ryot-io/plugin-kit/ryotql";

import { consumptionEventSlugs } from "../shared/consumption-projection";
import { consumptionRollup } from "../shared/consumption-rollup";
import {
	librarySummaryKind,
	librarySummaryProperties,
	librarySummaryRefresh,
	librarySummarySourceRecipe,
} from "../shared/library-summary";
import { podcastEpisodicKindConfig, showEpisodicKindConfig } from "../shared/lifecycle-expressions";
import {
	builtinMediaEntitySchemaSlugs,
	mediaFoldEventSchemaSlugs,
	mediaLibraryMemberEntitySchemaSlugs,
} from "../shared/media-schema-slugs";
import { absorbFoldValues, MediaFoldValue } from "./fold/history";
import { foldMediaHistory, replayReadsInventory } from "./fold/incremental";
import {
	mediaFoldEpisodicRecipes,
	mediaFoldEventsRecipe,
	mediaFoldLatestEpisodeCompletionRecipe,
	mediaFoldLibraryLinksRecipe,
	mediaFoldSubjectsRecipe,
	pageSize,
} from "./fold/recipes";
import { MediaSandboxError } from "./lib/failures";

const episodicKinds = [showEpisodicKindConfig, podcastEpisodicKindConfig];

const owner = { kind: "self" } as const;

/**
 * What the history fold reads of each library member: a title's release date, and for a show or
 * podcast its production status and its episodes' releases and numbers.
 */
const subjectProperties = (slug: (typeof mediaLibraryMemberEntitySchemaSlugs)[number]) => {
	const episodic = episodicKinds.find(({ parentSchemaSlug }) => parentSchemaSlug === slug);
	if (episodic) {
		return [
			{
				owner,
				entitySchemaSlug: slug,
				properties: ["productionStatus", "publishDate", "publishYear"],
			},
			{
				owner,
				entitySchemaSlug: episodic.episodeSchemaSlug,
				properties: ["airingAt", "episodeNumber", "publishDate"],
			},
		] as const;
	}
	if (builtinMediaEntitySchemaSlugs.some((title) => title === slug)) {
		return [{ owner, entitySchemaSlug: slug, properties: ["publishDate", "publishYear"] }] as const;
	}
	return episodicKinds.some(({ episodeSchemaSlug }) => episodeSchemaSlug === slug)
		? ([{ owner, entitySchemaSlug: slug, properties: ["publishDate"] }] as const)
		: [];
};

const terminalStatuses = new Set(["ended", "canceled", "cancelled"]);

type EventFilter = {
	readonly from?: string;
	readonly until?: string;
	readonly entityId?: string;
	readonly runs?: ReadonlyArray<string>;
	readonly slugs?: ReadonlyArray<string>;
};

const eventsPage = (
	host: ScriptHost,
	subjectEntityIds: ReadonlyArray<string>,
	filter: EventFilter,
	after: string | undefined,
) =>
	executeRyotqlRecipe(
		host.executeRyotql,
		mediaFoldEventsRecipe,
		{ ...filter, subjectEntityIds },
		{ pages: { events: { after } } },
	);

type Subject = Recipe.Success<typeof mediaFoldSubjectsRecipe>[number];

const episodicOf = ({ entitySchemaSlug }: Subject) =>
	mediaFoldEpisodicRecipes.find(({ config }) => config.parentSchemaSlug === entitySchemaSlug);

const historySubject = (subject: Subject) => ({
	id: subject.id,
	episodic: episodicOf(subject) !== undefined,
	terminal:
		subject.productionStatus !== null &&
		terminalStatuses.has(subject.productionStatus.trim().toLowerCase()),
});

const subjectInventory = (
	host: ScriptHost,
	episodic: (typeof mediaFoldEpisodicRecipes)[number],
	subjectEntityId: string,
) =>
	readAllPages((after) =>
		executeRyotqlRecipe(
			host.executeRyotql,
			episodic.inventory,
			{ subjectEntityId },
			{ pages: { episodes: { after } } },
		),
	).pipe(Effect.map(({ items }) => items.map(({ id }) => id)));

/**
 * The run's subjects, every subject's library links and summary, and for those that replay their
 * histories and, where the replay reads it, their episode inventories.
 */
const loadRun = ({ replaying, subjectEntityIds }: FoldRun<MediaFoldValue>, host: ScriptHost) =>
	Effect.gen(function* () {
		const rows = yield* executeRyotqlRecipe(host.executeRyotql, mediaFoldSubjectsRecipe, {
			subjectEntityIds,
			replaying: replaying.map(({ subjectEntityId }) => subjectEntityId),
		});
		const subjects = new Map(rows.map((row) => [row.id, row]));
		const history = yield* readFoldSubjects({
			pageSize,
			loadPage: (ids, after) => eventsPage(host, ids, {}, after),
			counts: rows.map(({ id, events }) => ({ id, count: events })),
		});
		const { items: libraryLinks } = yield* readAllPages((after) =>
			executeRyotqlRecipe(
				host.executeRyotql,
				mediaFoldLibraryLinksRecipe,
				{ subjectEntityIds },
				{ pages: { links: { after } } },
			),
		);
		const links = Array.groupBy(libraryLinks, ({ subjectEntityId }) => subjectEntityId);
		const kinds = new Map<ReturnType<typeof librarySummaryKind>, ReadonlyArray<string>>();
		for (const { id, entitySchemaSlug } of rows) {
			if (Object.hasOwn(links, id)) {
				const kind = librarySummaryKind(entitySchemaSlug);
				kinds.set(kind, [...(kinds.get(kind) ?? []), id]);
			}
		}
		const summaries = yield* Effect.forEach([...kinds], ([kind, entityIds]) =>
			executeRyotqlRecipe(host.executeRyotql, librarySummarySourceRecipe({ kind }), { entityIds }),
		);
		const judging = yield* Effect.filter(replaying, ({ value, absorbed, subjectEntityId }) => {
			const subject = subjects.get(subjectEntityId);
			if (subject === undefined || episodicOf(subject) === undefined) {
				return Effect.succeed(false);
			}
			const { renameId, value: previous } = absorbFoldValues(
				value ?? { occurrences: [] },
				absorbed,
			);
			return replayReadsInventory(
				{ renameId, previous, subject: historySubject(subject) },
				history.get(subjectEntityId) ?? [],
			);
		});
		const inventories = new Map<string, ReadonlyArray<string>>();
		for (const episodic of mediaFoldEpisodicRecipes) {
			const ids = judging.flatMap(({ subjectEntityId }) => {
				const subject = subjects.get(subjectEntityId);
				return subject !== undefined && episodicOf(subject) === episodic ? [subjectEntityId] : [];
			});
			if (ids.length > 0) {
				for (const { id, episodes } of yield* executeRyotqlRecipe(
					host.executeRyotql,
					episodic.inventories,
					{ subjectEntityIds: ids },
				)) {
					inventories.set(
						id,
						episodes.pageInfo.hasMore
							? yield* subjectInventory(host, episodic, id)
							: episodes.items.map((episode) => episode.id),
					);
				}
			}
		}
		return {
			links,
			history,
			subjects,
			inventories,
			summaries: new Map(summaries.flat().map((summary) => [summary.id, summary])),
		};
	});

const foldSubject = (
	input: {
		readonly subjectEntityId: string;
		readonly value: null | MediaFoldValue;
		readonly changes: null | ReadonlyArray<FoldEventChange>;
		readonly absorbed: ReadonlyArray<{
			readonly value: MediaFoldValue;
			readonly ids: Readonly<Record<string, string>>;
		}>;
	},
	host: ScriptHost,
	run: Effect.Success<ReturnType<typeof loadRun>>,
) =>
	Effect.gen(function* () {
		const subjectEntityId = input.subjectEntityId;
		const subject = run.subjects.get(subjectEntityId);
		if (!subject) {
			return yield* new MediaSandboxError({ message: "Fold subject is unavailable" });
		}
		const ownRows = <Row extends Parameters<typeof foldSubjectRows>[1][number]>(
			rows: ReadonlyArray<Row>,
		) => foldSubjectRows([subjectEntityId], rows).get(subjectEntityId) ?? [];
		const events = (filter: EventFilter) =>
			readAllPages((after) => eventsPage(host, [subjectEntityId], filter, after)).pipe(
				Effect.map(({ items }) => ownRows(items)),
			);
		const episodic = episodicOf(subject);
		const { renameId, value: previous } = absorbFoldValues(
			input.value ?? { occurrences: [] },
			input.absorbed,
		);
		const inventory = run.inventories.get(subjectEntityId);
		const derived = yield* foldMediaHistory({
			previous,
			renameId,
			changes: input.changes,
			subject: historySubject(subject),
			reads: {
				runs: ({ runs, entityId }) => events({ runs, entityId, slugs: consumptionEventSlugs }),
				completions: ({ until, entityId }) => events({ until, entityId, slugs: ["complete"] }),
				history:
					input.changes === null
						? Effect.succeed(run.history.get(subjectEntityId) ?? [])
						: events({}),
				entity: ({ from, entityId }) =>
					events({ entityId, slugs: consumptionEventSlugs, ...(from === null ? {} : { from }) }),
				inventory:
					inventory !== undefined || episodic === undefined
						? Effect.succeed(inventory ?? [])
						: subjectInventory(host, episodic, subjectEntityId),
				latestEpisodeCompletion: ({ excluded }) =>
					executeRyotqlRecipe(host.executeRyotql, mediaFoldLatestEpisodeCompletionRecipe, {
						subjectEntityId,
						...(excluded.length === 0 ? {} : { excluded }),
					}),
				uncovered: ({ excluded }) =>
					episodic === undefined
						? Effect.succeed(true)
						: executeRyotqlRecipe(host.executeRyotql, episodic.uncovered, {
								subjectEntityId,
								...(excluded.length === 0 ? {} : { excluded }),
							}),
				since: ({ from, limit, excluded }) =>
					executeRyotqlRecipe(
						host.executeRyotql,
						mediaFoldEventsRecipe,
						{ from, excluded, slugs: consumptionEventSlugs, subjectEntityIds: [subjectEntityId] },
						{ pages: { events: { limit } } },
					).pipe(Effect.map(({ items }) => ownRows(items))),
			},
		});
		const summary = run.summaries.get(subjectEntityId);
		const properties = summary
			? librarySummaryProperties(summary)
			: { lifecycleState: "untracked" };
		const refresh = summary ? librarySummaryRefresh(summary) : undefined;
		return {
			...(refresh === undefined ? {} : { refresh }),
			value: derived.value,
			changes: derived.changes,
			relationships: (run.links[subjectEntityId] ?? []).map(({ id }) => ({
				properties,
				relationshipId: id,
			})),
			events: derived.contributions.map(({ eventId, properties: projected }) => ({
				eventId,
				properties: projected,
			})),
			rollups: Object.fromEntries([
				...(input.changes ?? []).flatMap(({ after, before }) =>
					before && !after ? [[before.id, {}] as const] : [],
				),
				...derived.contributions.map(({ eventId, rollups }) => [eventId, rollups] as const),
			]),
		} satisfies FoldValueResult<MediaFoldValue>;
	});

export default defineFold({
	load: loadRun,
	update: foldSubject,
	value: MediaFoldValue,
	slug: "fold.media-history",
	name: "Fold media history",
	rollups: [consumptionRollup],
	replay: (subject, host, run) => foldSubject({ ...subject, changes: null }, host, run),
	events: Array.map(mediaFoldEventSchemaSlugs, (eventSchemaSlug) => ({ owner, eventSchemaSlug })),
	subjects: Array.map(mediaLibraryMemberEntitySchemaSlugs, (entitySchemaSlug) => ({
		owner,
		entitySchemaSlug,
		entityProperties: subjectProperties(entitySchemaSlug),
	})),
});
