import { parseCsvText } from "@ryot-app/plugin-backend-sdk/csv";

import { catalogMessage } from "../../shared/messages.generated";
import { nowIso, parseDateTime, parseDateWithFormat } from "./dates";
import {
	getOrCreateMediaEntityGroup,
	importEntityRefIdentifier,
	type ImportMediaEntityGroupBuilder,
} from "./groups";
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
	isLifecycleAlias,
	normalizeBoolean,
	normalizeLifecycleStatus,
	normalizeRating,
	splitCommaList,
} from "./helpers";
import type { MediaImportAdapterFailure } from "./schemas";

const sanitizeListName = (value: string) => value.replace(/\s*\(#\d+\)\s*$/, "").trim();

export const adaptHardcoverCsv = (csvText: string, importedAt = nowIso()) => {
	const { rows, headers } = parseCsvText(csvText);
	assertRequiredHeaders(headers, ["Title", "Status", "Hardcover Book ID"], "Hardcover");
	const failures: MediaImportAdapterFailure[] = [];
	const groupMap = new Map<string, ImportMediaEntityGroupBuilder>();
	for (let itemIndex = 0; itemIndex < rows.length; itemIndex++) {
		const row = rows[itemIndex];
		if (!row) {
			continue;
		}
		const title = row["Title"]?.trim();
		const sourceLabel = title?.length ? title : `Hardcover row ${itemIndex + 1}`;
		const hardcoverId = row["Hardcover Book ID"]?.trim() ?? "";
		if (!hardcoverId) {
			failures.push({
				itemIndex,
				sourceLabel,
				detail: catalogMessage("import-failure.missing-value", { field: "Hardcover Book ID" }),
			});
			continue;
		}
		if (!/^\d+$/.test(hardcoverId)) {
			failures.push({
				itemIndex,
				sourceLabel,
				sourceIdentifier: hardcoverId,
				detail: catalogMessage("import-failure.invalid-value", { field: "Hardcover Book ID" }),
			});
			continue;
		}
		const group = getOrCreateMediaEntityGroup(
			groupMap,
			{
				sourceLabel,
				kind: "resolved",
				externalId: hardcoverId,
				entitySchemaSlug: "book",
				providerSlug: "book.hardcover",
			},
			itemIndex,
		);
		const startedOn = parseDateWithFormat(row["Date Started"] ?? "", "YYYY-MM-DD");
		const completedOn = parseDateWithFormat(row["Date Finished"] ?? "", "YYYY-MM-DD");
		const reviewOccurredAt =
			parseDateTime(row["Review Date"] ?? "", ["YYYY-MM-DDTHH:mm:ss[Z]", "YYYY-MM-DDTHH:mm:ssZ"]) ??
			completedOn ??
			startedOn ??
			importedAt;
		const lifecycleStatus = normalizeLifecycleStatus(row["Status"] ?? "");
		const occurredAt = completedOn ?? startedOn ?? reviewOccurredAt;
		if (lifecycleStatus === "complete" || completedOn) {
			group.events.push(
				createCompleteEvent({
					startedOn,
					dateUnknown: !completedOn,
					...(completedOn ? { calendarDate: completedOn.slice(0, 10) } : {}),
					occurredAt: completedOn ?? occurredAt,
				}),
			);
		} else if (lifecycleStatus === "progress") {
			group.events.push(createProgressEvent(startedOn ?? occurredAt));
		} else if (lifecycleStatus === "backlog") {
			group.events.push(createBacklogEvent(occurredAt));
		} else if (lifecycleStatus === "dropped") {
			group.events.push(createDroppedEvent({ startedOn, occurredAt }));
		} else if (lifecycleStatus === "on_hold") {
			group.events.push(createOnHoldEvent({ startedOn, occurredAt }));
		}
		const review = createReviewEvent({
			text: row["Review"] ?? "",
			occurredAt: reviewOccurredAt,
			rating: normalizeRating(row["Rating"] ?? "", 5),
			...(row["Review Contains Spoilers"]
				? { isSpoiler: normalizeBoolean(row["Review Contains Spoilers"]) }
				: {}),
		});
		if (review) {
			group.events.push(review);
		}
		for (const rawList of splitCommaList(row["Lists"] ?? "")) {
			const listName = sanitizeListName(rawList);
			if (listName && !isLifecycleAlias(listName)) {
				addCollectionMembership(group, listName);
			}
		}
		if (normalizeBoolean(row["Owned"] ?? "")) {
			group.copies = [
				{ details: {}, source: "hardcover", sourceId: importEntityRefIdentifier(group.entityRef) },
			];
		}
	}
	return {
		failures,
		totalItems: rows.length,
		entityGroups: finalizeEntityGroups(groupMap.values()),
	};
};
