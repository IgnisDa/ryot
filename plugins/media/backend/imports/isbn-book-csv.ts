import { parseCsvText } from "@ryot-app/plugin-backend-sdk/csv";

import { isValidIsbn } from "../lib/isbn";
import { getOrCreateMediaEntityGroup, type ImportMediaEntityGroupBuilder } from "./groups";
import {
	addCollectionMembership,
	assertRequiredHeaders,
	createBacklogEvent,
	createCompleteEvent,
	createDroppedEvent,
	createOnHoldEvent,
	createProgressEvent,
	createReviewEvent,
	finalizeEntityGroups,
	nextEventOffset,
	type normalizeLifecycleStatus,
	normalizeReadCount,
	readCountCompletions,
} from "./helpers";
import type { MediaImportAdapterFailure } from "./schemas";

/** How a book-tracking export names its columns and reads one row. */
export type IsbnBookCsvSource = {
	readonly label: string;
	readonly invalidIsbnMessage: string;
	readonly requiredHeaders: Array<string>;
	readonly isbn: (row: CsvRow) => string | IsbnFailure;
	readonly book: (row: CsvRow) => {
		readonly completedOn: null | string;
		readonly collections: ReadonlyArray<string>;
		readonly lifecycleStatus: ReturnType<typeof normalizeLifecycleStatus>;
		readonly review: { readonly text: string; readonly rating: null | number };
	};
};

type CsvRow = Readonly<Record<string, string>>;

type IsbnFailure = Omit<MediaImportAdapterFailure, "itemIndex" | "sourceLabel">;

/** Adapts a book-tracking CSV export whose rows identify books by ISBN. */
export const adaptIsbnBookCsv = (
	source: IsbnBookCsvSource,
	csvText: string,
	importedAt: string,
	eventStart: number,
	eventLimit: number,
) => {
	const { rows, headers } = parseCsvText(csvText);
	assertRequiredHeaders(headers, source.requiredHeaders, source.label);
	const failures: MediaImportAdapterFailure[] = [];
	const groupMap = new Map<string, ImportMediaEntityGroupBuilder>();
	let nextOffset = 0;
	for (let itemIndex = 0; itemIndex < rows.length; itemIndex++) {
		const row = rows[itemIndex];
		if (!row) {
			continue;
		}
		const title = row["Title"]?.trim();
		const sourceLabel = title?.length ? title : `${source.label} row ${itemIndex + 1}`;
		const isbn = source.isbn(row);
		if (typeof isbn !== "string") {
			failures.push({ itemIndex, sourceLabel, ...isbn });
			continue;
		}
		if (!isValidIsbn(isbn)) {
			failures.push({
				itemIndex,
				sourceLabel,
				context: { isbn },
				sourceIdentifier: isbn,
				message: source.invalidIsbnMessage,
			});
			continue;
		}
		const group = getOrCreateMediaEntityGroup(
			groupMap,
			{
				sourceLabel,
				kind: "unresolved",
				identifierValue: isbn,
				identifierType: "isbn",
				entitySchemaSlug: "book",
			},
			itemIndex,
		);
		const { review, completedOn, collections, lifecycleStatus } = source.book(row);
		const occurredAt = completedOn ?? importedAt;
		const readCount = normalizeReadCount(row["Read Count"] ?? "");
		group.events.push(
			...readCountCompletions(readCount, completedOn, occurredAt, eventStart, eventLimit),
		);
		nextOffset = nextEventOffset(eventStart, eventLimit, readCount);
		if (nextOffset) {
			continue;
		}
		if (lifecycleStatus === "complete" && readCount === 0) {
			group.events.push(
				createCompleteEvent({
					occurredAt,
					dateUnknown: completedOn === null,
					...(completedOn ? { calendarDate: completedOn.slice(0, 10) } : {}),
				}),
			);
		} else if (lifecycleStatus === "progress") {
			group.events.push(createProgressEvent(occurredAt));
		} else if (lifecycleStatus === "backlog") {
			group.events.push(createBacklogEvent(occurredAt));
		} else if (lifecycleStatus === "dropped") {
			group.events.push(createDroppedEvent({ occurredAt }));
		} else if (lifecycleStatus === "on_hold") {
			group.events.push(createOnHoldEvent({ occurredAt }));
		}
		const reviewEvent = createReviewEvent({ occurredAt, ...review });
		if (reviewEvent) {
			group.events.push(reviewEvent);
		}
		for (const collection of collections) {
			addCollectionMembership(group, collection);
		}
	}
	return {
		failures,
		totalItems: rows.length,
		nextEventOffset: nextOffset,
		entityGroups: finalizeEntityGroups(groupMap.values()),
	};
};
