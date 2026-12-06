import { parseCsvText } from "@ryot-app/plugin-backend-sdk/csv";
import { Result } from "@ryot-app/plugin-kit/effect";
import type { LocalMessage } from "@ryot-app/plugin-kit/messages";

import { catalogMessage } from "../../shared/messages.generated";
import { parseDateTime } from "./dates";
import { getOrCreateMediaEntityGroup, type ImportMediaEntityGroupBuilder } from "./groups";
import {
	createBacklogEvent,
	createCompleteEvent,
	createReviewEvent,
	finalizeEntityGroups,
} from "./helpers";
import type { MediaImportAdapterFailure } from "./schemas";

const TITLE_ALIASES = ["title"];
const COMMENT_ALIASES = ["comment"];
const TMDB_ID_ALIASES = ["tmdb_id", "tmdbId"];
const RATING_ALIASES = ["user_rating", "userRating"];
const HISTORY_DATE_ALIASES = ["watched_at", "watchedAt"];
const MOVARY_DATE_FORMATS = ["YYYY-MM-DD", "YYYY-MM-DD HH:mm:ss"];

const normalizeHeader = (value: string) =>
	value
		.trim()
		.toLowerCase()
		.replaceAll(/[\s_-]+/g, "");

const readCell = (row: Record<string, string>, aliases: string[]) => {
	for (const [key, value] of Object.entries(row)) {
		if (aliases.some((alias) => normalizeHeader(alias) === normalizeHeader(key))) {
			return value.trim() || undefined;
		}
	}
	return undefined;
};

const readRequiredCell = (row: Record<string, string>, aliases: string[], label: string) => {
	const value = readCell(row, aliases);
	return value
		? Result.succeed(value)
		: Result.fail(catalogMessage("import-failure.missing-value", { field: label }));
};

const MOVARY_FILE_COLUMNS = [
	[
		{ label: "title", aliases: TITLE_ALIASES },
		{ label: "tmdb_id", aliases: TMDB_ID_ALIASES },
		{ label: "watched_at", aliases: HISTORY_DATE_ALIASES },
	],
	[
		{ label: "title", aliases: TITLE_ALIASES },
		{ label: "tmdb_id", aliases: TMDB_ID_ALIASES },
		{ label: "user_rating", aliases: RATING_ALIASES },
	],
	[
		{ label: "title", aliases: TITLE_ALIASES },
		{ label: "tmdb_id", aliases: TMDB_ID_ALIASES },
	],
];

export const missingMovaryColumns = (fileIndex: number) => (headers: ReadonlyArray<string>) => {
	const normalized = new Set(headers.map(normalizeHeader));
	return (MOVARY_FILE_COLUMNS[fileIndex] ?? [])
		.filter(({ aliases }) => !aliases.some((alias) => normalized.has(normalizeHeader(alias))))
		.map(({ label }) => label);
};

const sourceLabel = (title: string | undefined, file: string, index: number) => {
	const trimmed = title?.trim();
	if (trimmed) {
		return trimmed;
	}
	return `Movary ${file} row ${index + 1}`;
};

const tmdbId = (row: Record<string, string>) =>
	Result.gen(function* () {
		const value = yield* readRequiredCell(row, TMDB_ID_ALIASES, "tmdb_id");
		return /^\d+$/.test(value)
			? value
			: yield* Result.fail(catalogMessage("import-failure.invalid-value", { field: "tmdb_id" }));
	});

const rating = (value: string) => {
	const parsed = Number.parseFloat(value.trim().replace(",", "."));
	return !Number.isFinite(parsed) || parsed < 0 || parsed > 10
		? Result.fail(catalogMessage("import-failure.invalid-value", { field: "user_rating" }))
		: Result.succeed(Math.round(parsed * 1000) / 100);
};

const movieGroup = (
	groups: Map<string, ImportMediaEntityGroupBuilder>,
	input: { tmdbId: string; itemIndex: number; sourceLabel: string },
) =>
	getOrCreateMediaEntityGroup(
		groups,
		{
			kind: "resolved",
			externalId: input.tmdbId,
			entitySchemaSlug: "movie",
			providerSlug: "movie.tmdb",
			sourceLabel: input.sourceLabel,
		},
		input.itemIndex,
	);

const pushFailure = (
	failures: MediaImportAdapterFailure[],
	input: {
		itemIndex: number;
		sourceLabel: string;
		detail: LocalMessage;
		sourceIdentifier?: string | undefined;
	},
) => {
	failures.push({
		detail: input.detail,
		itemIndex: input.itemIndex,
		sourceLabel: input.sourceLabel,
		...(input.sourceIdentifier ? { sourceIdentifier: input.sourceIdentifier } : {}),
	});
};

export const adaptMovaryExports = (input: {
	historyCsv: string;
	importedAt: string;
	ratingsCsv: string;
	watchlistCsv: string;
}) => {
	const failures: MediaImportAdapterFailure[] = [];
	const groups = new Map<string, ImportMediaEntityGroupBuilder>();
	let itemIndex = 0;

	const history = parseCsvText(input.historyCsv);
	for (const row of history.rows) {
		const index = itemIndex++;
		const label = sourceLabel(readCell(row, TITLE_ALIASES), "history", index);
		const identifier = readCell(row, TMDB_ID_ALIASES);
		const parsed = Result.gen(function* () {
			const watchedAt = yield* readRequiredCell(row, HISTORY_DATE_ALIASES, "watched_at");
			const occurredAt = parseDateTime(watchedAt, MOVARY_DATE_FORMATS);
			return occurredAt
				? { watchedAt, occurredAt, id: yield* tmdbId(row) }
				: yield* Result.fail(
						catalogMessage("import-failure.invalid-value", { field: "watched_at" }),
					);
		});
		if (Result.isFailure(parsed)) {
			pushFailure(failures, {
				itemIndex: index,
				sourceLabel: label,
				detail: parsed.failure,
				sourceIdentifier: identifier,
			});
			continue;
		}
		const { id, watchedAt, occurredAt } = parsed.success;
		const group = movieGroup(groups, { tmdbId: id, itemIndex: index, sourceLabel: label });
		group.events.push(createCompleteEvent({ occurredAt, calendarDate: watchedAt.slice(0, 10) }));
		const comment = readCell(row, COMMENT_ALIASES);
		const review = createReviewEvent({ occurredAt, ...(comment ? { text: comment } : {}) });
		if (review) {
			group.events.push(review);
		}
	}

	const ratings = parseCsvText(input.ratingsCsv);
	for (const row of ratings.rows) {
		const index = itemIndex++;
		const label = sourceLabel(readCell(row, TITLE_ALIASES), "ratings", index);
		const identifier = readCell(row, TMDB_ID_ALIASES);
		const parsed = Result.gen(function* () {
			return {
				id: yield* tmdbId(row),
				rating: yield* rating(yield* readRequiredCell(row, RATING_ALIASES, "user_rating")),
			};
		});
		if (Result.isFailure(parsed)) {
			pushFailure(failures, {
				itemIndex: index,
				sourceLabel: label,
				detail: parsed.failure,
				sourceIdentifier: identifier,
			});
			continue;
		}
		movieGroup(groups, {
			itemIndex: index,
			sourceLabel: label,
			tmdbId: parsed.success.id,
		}).events.push({
			eventSchemaSlug: "review",
			occurredAt: input.importedAt,
			properties: { rating: parsed.success.rating },
		});
	}

	const watchlist = parseCsvText(input.watchlistCsv);
	for (const row of watchlist.rows) {
		const index = itemIndex++;
		const label = sourceLabel(readCell(row, TITLE_ALIASES), "watchlist", index);
		const identifier = readCell(row, TMDB_ID_ALIASES);
		const parsed = tmdbId(row);
		if (Result.isFailure(parsed)) {
			pushFailure(failures, {
				itemIndex: index,
				sourceLabel: label,
				detail: parsed.failure,
				sourceIdentifier: identifier,
			});
			continue;
		}
		movieGroup(groups, {
			itemIndex: index,
			sourceLabel: label,
			tmdbId: parsed.success,
		}).events.push(createBacklogEvent(input.importedAt));
	}

	return { failures, totalItems: itemIndex, entityGroups: finalizeEntityGroups(groups.values()) };
};
