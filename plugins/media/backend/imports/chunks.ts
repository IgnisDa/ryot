import type {
	GenericImportChunk,
	GenericImportFailure,
	GenericImportWriteItem,
} from "@ryot-io/plugin-backend-sdk/imports";

import { consumptionBasisFor } from "../../shared/consumption";
import { consumptionEventSlugs } from "../../shared/consumption-projection";
import { mediaCopyRelationship, mediaImportedCopyKey } from "../../shared/media-copy";
import { catalogMessage } from "../../shared/messages.generated";
import { shortVideosEventSchemaSlug } from "../../shared/short-videos";
import { importEntityRefIdentifier } from "./groups";
import {
	mediaCollectionOperationId,
	mediaCopyOperationId,
	mediaEntityOperationId,
	mediaLibraryMembershipOperationId,
	mediaLibraryOperationId,
	mediaMonitoringOperationId,
	mediaRecordId,
	mediaShortVideosOperationId,
	mediaSourceRecordId,
} from "./identity";
import type {
	ImportMediaEntityGroup,
	MediaImportFailure,
	MediaImportWriteChunkInput,
} from "./schemas";
import { mediaEventUnit } from "./units";

type ChunkCopy = NonNullable<MediaImportWriteChunkInput["entityGroups"][number]["copies"]>[number];

const mediaLibraryEntity = (operationId: string) => ({
	operationId,
	properties: {},
	existingOnly: true,
	name: "Media Library",
	scope: "user" as const,
	alias: "media-library",
	entitySchemaSlug: "media-library",
	match: { properties: {}, name: "Media Library" },
});

const copyTarget = (copy: ChunkCopy, name: string, alias: string) =>
	copy.subjectEntityId === undefined || copy.subjectEntitySchemaSlug === undefined
		? []
		: [
				{
					name,
					alias,
					properties: {},
					entityId: copy.subjectEntityId,
					entitySchemaSlug: copy.subjectEntitySchemaSlug,
					operationId: mediaCopyOperationId(copy, "target"),
				},
			];

const copyRelationship = (
	copy: ChunkCopy,
	targetAlias: string,
	input: MediaImportWriteChunkInput,
	integrationSourceKey: string | undefined,
) => ({
	targetAlias,
	sourceAlias: "media-library",
	operationId: copy.operationId,
	relationshipSchemaSlug: mediaCopyRelationship,
	key: mediaImportedCopyKey(integrationSourceKey, copy.source, copy.sourceId),
	outcome: { recordKind: mediaCopyRelationship, unit: catalogMessage("ownership.copies") },
	propertiesMode: integrationSourceKey === undefined ? ("merge" as const) : ("replace" as const),
	properties: {
		...copy.details,
		source: copy.source,
		...(input.integration && integrationSourceKey !== undefined
			? { integrationSourceKey, origin: "integration", seenInRun: input.integration.importRunId }
			: { origin: "import" }),
	},
});

const failureSource = (
	group: Pick<ImportMediaEntityGroup, "entityRef" | "itemIndex">,
	stage: GenericImportFailure["stage"],
): GenericImportFailure => ({
	stage,
	recordKind: "media",
	itemIndex: group.itemIndex,
	sourceLabel: group.entityRef.sourceLabel,
	unit: catalogMessage("import-unit.items"),
	entitySchemaSlug: group.entityRef.entitySchemaSlug,
	operationId: mediaEntityOperationId(group.itemIndex),
	sourceIdentifier: importEntityRefIdentifier(group.entityRef),
});

const adapterFailure = (failure: MediaImportFailure): GenericImportFailure => ({
	...(failure.detail === undefined ? {} : { detail: failure.detail }),
	itemIndex: failure.itemIndex,
	operationId: failure.operationId,
	recordKind: failure.recordKind ?? "media",
	stage: failure.stage ?? "input_transformation",
	unit: failure.unit ?? catalogMessage("import-unit.items"),
	sourceLabel: failure.sourceLabel ?? `Item ${failure.itemIndex + 1}`,
	sourceIdentifier: failure.sourceIdentifier ?? String(failure.itemIndex),
	...(failure.entitySchemaSlug === undefined ? {} : { entitySchemaSlug: failure.entitySchemaSlug }),
});

export const createMediaImportChunk = (
	input: MediaImportWriteChunkInput,
	integrationSourceKey?: string,
): GenericImportChunk => {
	const failures = input.failures.map(adapterFailure);
	const items: GenericImportWriteItem[] = [];
	const populationByIndex = new Map(
		input.populationResults.map((result) => [result.index, result]),
	);

	for (const [groupIndex, group] of input.entityGroups.entries()) {
		const population = populationByIndex.get(groupIndex);
		if (!population || population.status === "failed") {
			const stage = population ? "provider_details" : "provider_resolution";
			if (!group.events.length) {
				failures.push(failureSource(group, stage));
			}
			for (const event of group.events) {
				failures.push({
					...failureSource(group, stage),
					operationId: event.operationId,
					recordKind: event.eventSchemaSlug,
					unit: mediaEventUnit(event.eventSchemaSlug),
					itemIndex: event.sourceItemIndex ?? group.itemIndex,
					sourceLabel: event.attribution?.sourceLabel ?? group.entityRef.sourceLabel,
					sourceIdentifier:
						event.attribution?.sourceIdentifier ?? importEntityRefIdentifier(group.entityRef),
				});
			}
			continue;
		}

		items.push({
			itemIndex: group.itemIndex,
			subjectEntityAlias: "media",
			sourceLabel: group.entityRef.sourceLabel,
			recordId: mediaRecordId(group.itemIndex),
			sourceIdentifier: importEntityRefIdentifier(group.entityRef),
			entities: [
				...(group.copies ?? []).flatMap((copy, index) =>
					copyTarget(copy, group.entityRef.sourceLabel, `copy-target:${index}`),
				),
				{
					alias: "media",
					properties: {},
					entityId: population.entityId,
					name: group.entityRef.sourceLabel,
					entitySchemaSlug: group.entityRef.entitySchemaSlug,
					operationId: mediaEntityOperationId(group.itemIndex),
				},
				mediaLibraryEntity(mediaLibraryOperationId(group.itemIndex)),
			],
			relationships: [
				{
					properties: {},
					sourceAlias: "media",
					propertiesMode: "merge",
					targetAlias: "media-library",
					relationshipSchemaSlug: "in-media-library",
					operationId: mediaLibraryMembershipOperationId(group.itemIndex),
				},
				...(group.monitored
					? [
							{
								properties: {},
								sourceAlias: "media",
								targetAlias: "media-library",
								propertiesMode: "merge" as const,
								relationshipSchemaSlug: "media-monitoring",
								operationId: mediaMonitoringOperationId(group.itemIndex),
							},
						]
					: []),
				...(group.copies ?? []).map((copy, index) =>
					copyRelationship(
						copy,
						copy.subjectEntityId === undefined ? "media" : `copy-target:${index}`,
						input,
						integrationSourceKey,
					),
				),
			],
			events: group.events.map((event) => ({
				entityAlias: "media",
				occurredAt: event.occurredAt,
				operationId: event.operationId,
				eventSchemaSlug: event.eventSchemaSlug,
				...(event.coalescing ? { coalescing: event.coalescing } : {}),
				outcome: { recordKind: event.eventSchemaSlug, unit: mediaEventUnit(event.eventSchemaSlug) },
				attribution: event.attribution ?? {
					sourceLabel: group.entityRef.sourceLabel,
					recordId: mediaSourceRecordId(group.itemIndex),
					sourceIdentifier: importEntityRefIdentifier(group.entityRef),
				},
				properties:
					consumptionEventSlugs.some((slug) => slug === event.eventSchemaSlug) &&
					event.properties["consumptionBasis"] === undefined
						? {
								...event.properties,
								consumptionBasis: consumptionBasisFor(
									event.subjectEntitySchemaSlug ??
										(event.subjectEntityId !== undefined &&
										(group.entityRef.entitySchemaSlug === "show" ||
											group.entityRef.entitySchemaSlug === "podcast")
											? `${group.entityRef.entitySchemaSlug}-episode`
											: group.entityRef.entitySchemaSlug),
									{},
								),
							}
						: event.properties,
				...(event.subjectEntityId === undefined ? {} : { subjectEntityId: event.subjectEntityId }),
			})),
			...(group.collectionMemberships.length > 0
				? {
						collectionMemberships: group.collectionMemberships.map(({ collectionName }) => ({
							collectionName,
							entityAlias: "media",
							operationId: mediaCollectionOperationId(group.itemIndex, collectionName),
						})),
					}
				: {}),
		});
	}

	for (const copy of input.recordedCopies) {
		items.push({
			events: [],
			itemIndex: copy.itemIndex,
			sourceLabel: copy.sourceLabel,
			sourceIdentifier: copy.sourceId,
			subjectEntityAlias: "copy-target",
			recordId: mediaCopyOperationId(copy, "record"),
			relationships: [copyRelationship(copy, "copy-target", input, integrationSourceKey)],
			entities: [
				...copyTarget(copy, copy.sourceLabel, "copy-target"),
				mediaLibraryEntity(mediaCopyOperationId(copy, "library")),
			],
		});
	}

	for (const day of input.shortVideos) {
		const { app, count, occurredAt, calendarDate } = day;
		items.push({
			sourceLabel: app,
			relationships: [],
			itemIndex: day.itemIndex,
			sourceIdentifier: calendarDate,
			subjectEntityAlias: "media-library",
			recordId: mediaShortVideosOperationId(day, "record"),
			entities: [mediaLibraryEntity(mediaShortVideosOperationId(day, "library"))],
			events: [
				{
					occurredAt,
					entityAlias: "media-library",
					properties: { app, count, calendarDate },
					eventSchemaSlug: shortVideosEventSchemaSlug,
					operationId: mediaShortVideosOperationId(day),
					outcome: {
						recordKind: shortVideosEventSchemaSlug,
						unit: catalogMessage("import-unit.short-video-days"),
					},
				},
			],
		});
	}

	return { items, failures };
};
