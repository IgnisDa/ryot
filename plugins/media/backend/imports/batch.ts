import type {
	ingestionArtifactsSchema,
	LifecycleCommand,
} from "@ryot-io/plugin-backend-sdk/imports";
import {
	defineOperationReference,
	defineWorkflowReference,
	Effect,
	type WorkflowStep,
} from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";

import { consumptionEventSlugs } from "../../shared/consumption-projection";
import { ResolveEpisodesInput, ResolveEpisodesOutput } from "../../shared/integration-operations";
import type { UnresolvedEpisodeRef } from "../../shared/media-history";
import { catalogMessage } from "../../shared/messages.generated";
import {
	MediaImportPopulationWorkflowInput,
	MediaImportPopulationWorkflowOutput,
	MediaImportResolutionWorkflowInput,
	MediaImportResolutionWorkflowOutput,
} from "../contracts/workflows";
import { importEntityRefIdentifier } from "./groups";
import type {
	MediaImportAdapterBatch,
	MediaImportFailure,
	MediaImportWriteChunkInput,
} from "./schemas";
import {
	MediaImportWriteChunkActivityInput,
	NetflixResolutionInput,
	NetflixResolutionOutput,
} from "./schemas";
import { mediaEventUnit } from "./units";

export class MediaWorkflowError extends Schema.TaggedError<
	MediaWorkflowError,
	{ readonly brand: unique symbol }
>()("MediaWorkflowError", { message: Schema.String }) {}

const mediaImportResolutionActivitySlugByProvider = {
	"show.tmdb": "media-import-resolve.show.tmdb",
	"movie.tmdb": "media-import-resolve.movie.tmdb",
	"book.hardcover": "media-import-resolve.book.hardcover",
	"book.openlibrary": "media-import-resolve.book.openlibrary",
	"book.google-books": "media-import-resolve.book.google-books",
} as const;

type FinalizedEvent = FinalizedEntityGroup["events"][number];
type FinalizedEntityGroup = MediaImportWriteChunkInput["entityGroups"][number];

const episodeSchemaSlug = {
	show: "show-episode",
	podcast: "podcast-episode",
	"show-season": "show-season",
	"podcast-title": "podcast-episode",
} satisfies Record<UnresolvedEpisodeRef["type"], string>;

const unresolvedEpisodeDetail = (episode: UnresolvedEpisodeRef) => {
	if (episode.type === "show-season") {
		return catalogMessage("import-failure.unresolved-season", { season: episode.seasonNumber });
	}
	if (episode.type === "show") {
		return catalogMessage("import-failure.unresolved-episode", {
			season: episode.seasonNumber,
			episode: episode.episodeNumber,
		});
	}
	return catalogMessage("import-failure.unresolved-podcast-episode", {
		episode:
			episode.type === "podcast-title" ? episode.episodeTitle : String(episode.episodeNumber),
	});
};

const resolution = defineWorkflowReference({
	workflowSlug: "media-import-resolution",
	input: MediaImportResolutionWorkflowInput,
	output: MediaImportResolutionWorkflowOutput,
});

const population = defineWorkflowReference({
	workflowSlug: "media-import-population",
	input: MediaImportPopulationWorkflowInput,
	output: MediaImportPopulationWorkflowOutput,
});

const episodes = defineOperationReference({
	input: ResolveEpisodesInput,
	output: ResolveEpisodesOutput,
	operationSlug: "import.resolve-episodes",
});

const chunkWriter = defineOperationReference({
	operationSlug: "import.write-chunks",
	input: MediaImportWriteChunkActivityInput,
	output: Schema.Struct({ chunkHandles: Schema.Array(Schema.String) }),
});

const resolutionCandidates = (entitySchemaSlug: string) =>
	Object.entries(mediaImportResolutionActivitySlugByProvider).flatMap(
		([providerSlug, operationSlug]) =>
			providerSlug.startsWith(`${entitySchemaSlug}.`) ? [{ providerSlug, operationSlug }] : [],
	);

const netflixResolution = defineOperationReference({
	input: NetflixResolutionInput,
	output: NetflixResolutionOutput,
	operationSlug: "import.netflix-resolution",
});

type BatchStep =
	ReturnType<WorkflowStep["child"]> | ReturnType<typeof Effect.fail<MediaWorkflowError>>;

export function* runMediaImportBatch(
	step: WorkflowStep,
	input: {
		runId: string;
		batchIndex: number;
		integrationId?: string;
		command: LifecycleCommand;
		batch: typeof MediaImportAdapterBatch.Type;
		ingestionArtifacts?: typeof ingestionArtifactsSchema.Type;
	},
): Generator<BatchStep, { readonly chunkHandles: readonly string[] }, unknown> {
	const { batch, batchIndex, integrationId } = input;
	const netflixItems = batch.entityGroups.flatMap((group, index) =>
		group.entityRef.kind === "unresolved" && group.entityRef.identifierType === "netflix-title"
			? [
					{
						index,
						title: group.entityRef.identifierValue,
						entitySchemaSlug: group.entityRef.entitySchemaSlug,
					},
				]
			: [],
	);
	const netflixOutput = netflixItems.length
		? yield* step.activity(`netflix-resolution-${batchIndex}`, netflixResolution, {
				items: netflixItems,
			})
		: { results: [] };
	const netflixByIndex = new Map(
		netflixOutput.results.map((result) => [result.index, result.entityRef]),
	);
	const netflixFailures: MediaImportFailure[] = [];
	const resolutionItems = batch.entityGroups.flatMap((group, index) =>
		group.entityRef.kind === "unresolved" && group.entityRef.identifierType !== "netflix-title"
			? [
					{
						index,
						value: group.entityRef.identifierValue,
						identifierType: group.entityRef.identifierType,
						candidates: resolutionCandidates(group.entityRef.entitySchemaSlug),
					},
				]
			: [],
	);
	const resolutionOutput =
		resolutionItems.length > 0
			? yield* step.child(`resolve-${batchIndex}`, resolution, { items: resolutionItems })
			: { results: [] };
	const resolutionByIndex = new Map(
		resolutionOutput.results.map((result) => [result.index, result]),
	);
	const resolvedGroups = batch.entityGroups
		.map((group, index) => {
			const netflix = netflixByIndex.get(index);
			if (netflix) {
				const events = group.events.filter((event) => {
					if (netflix.entitySchemaSlug !== "show" || event.eventSchemaSlug !== "complete") {
						return true;
					}
					netflixFailures.push({
						recordKind: "complete",
						stage: "provider_resolution",
						operationId: event.operationId,
						unit: mediaEventUnit("complete"),
						itemIndex: event.sourceItemIndex ?? group.itemIndex,
						detail: catalogMessage("import-failure.no-episode"),
						sourceLabel: event.attribution?.sourceLabel ?? group.entityRef.sourceLabel,
						sourceIdentifier:
							event.attribution?.sourceIdentifier ?? importEntityRefIdentifier(group.entityRef),
					});
					return false;
				});
				return events.length || group.collectionMemberships.length
					? { ...group, events, entityRef: netflix }
					: null;
			}
			if (group.entityRef.kind === "resolved") {
				return group;
			}
			const result = resolutionByIndex.get(index);
			return result?.status === "resolved"
				? {
						...group,
						entityRef: {
							kind: "resolved" as const,
							externalId: result.externalId,
							providerSlug: result.providerSlug,
							sourceLabel: group.entityRef.sourceLabel,
							entitySchemaSlug: group.entityRef.entitySchemaSlug,
						},
					}
				: group;
		})
		.flatMap((group) => (group ? [group] : []));
	const populationItems = resolvedGroups.flatMap((group, index) =>
		group.entityRef.kind === "resolved"
			? [
					{
						index,
						externalId: group.entityRef.externalId,
						providerSlug: group.entityRef.providerSlug,
						entitySchemaSlug: group.entityRef.entitySchemaSlug,
						command: {
							...input.command,
							itemIdentity: JSON.stringify([
								input.command.itemIdentity,
								"population",
								group.itemIndex,
							]),
						},
					},
				]
			: [],
	);
	const populationOutput =
		populationItems.length > 0
			? yield* step.child(`populate-${batchIndex}`, population, { items: populationItems })
			: { results: [] };
	const populationByIndex = new Map(
		populationOutput.results.map((result) => [result.index, result]),
	);
	const episodeRequests = resolvedGroups.flatMap((group, groupIndex) => {
		const populated = populationByIndex.get(groupIndex);
		if (populated?.status !== "completed") {
			return [];
		}
		return [...group.events, ...(group.copies ?? [])].flatMap((record) =>
			record.unresolvedEpisode
				? [
						{
							operationId: record.operationId,
							parentEntityId: populated.entityId,
							unresolvedEpisode: record.unresolvedEpisode,
						},
					]
				: [],
		);
	});
	const episodeRefs = episodeRequests.map(({ parentEntityId, unresolvedEpisode }, index) => {
		if (unresolvedEpisode.type === "show-season") {
			return {
				index,
				kind: "show-season" as const,
				showEntityId: parentEntityId,
				seasonNumber: unresolvedEpisode.seasonNumber,
			};
		}
		if (unresolvedEpisode.type === "show") {
			return {
				index,
				kind: "show" as const,
				showEntityId: parentEntityId,
				seasonNumber: unresolvedEpisode.seasonNumber,
				episodeNumber: unresolvedEpisode.episodeNumber,
			};
		}
		return unresolvedEpisode.type === "podcast-title"
			? {
					index,
					kind: "podcast-title" as const,
					podcastEntityId: parentEntityId,
					episodeTitle: unresolvedEpisode.episodeTitle,
				}
			: {
					index,
					kind: "podcast" as const,
					podcastEntityId: parentEntityId,
					episodeNumber: unresolvedEpisode.episodeNumber,
				};
	});
	const episodeOutput =
		episodeRefs.length > 0
			? yield* step.activity(`episodes-${batchIndex}`, episodes, { refs: episodeRefs })
			: { results: [] };
	const answeredRequests = new Set<number>();
	const episodeEntityIdByOperation = new Map<string, null | string>();
	for (const result of episodeOutput.results) {
		const request = episodeRequests[result.index];
		if (!request) {
			return yield* Effect.fail(
				new MediaWorkflowError({
					message: `Episode resolution returned an unexpected index ${result.index}`,
				}),
			);
		}
		if (answeredRequests.has(result.index)) {
			return yield* Effect.fail(
				new MediaWorkflowError({
					message: `Episode resolution returned a duplicate index ${result.index}`,
				}),
			);
		}
		answeredRequests.add(result.index);
		episodeEntityIdByOperation.set(request.operationId, result.entityId);
	}
	const unansweredRequests = episodeRequests.flatMap((_, index) =>
		answeredRequests.has(index) ? [] : [index],
	);
	if (unansweredRequests.length > 0) {
		return yield* Effect.fail(
			new MediaWorkflowError({
				message: `Episode resolution omitted indices ${unansweredRequests.join(", ")}`,
			}),
		);
	}
	const episodeFailures: MediaImportFailure[] = [];
	const finalizedGroups: FinalizedEntityGroup[] = [];
	for (const [groupIndex, group] of resolvedGroups.entries()) {
		const events: FinalizedEvent[] = [];
		for (const event of group.events) {
			const importedSourceRun = event.properties["sourceRun"];
			const manualConsumption =
				integrationId === undefined &&
				consumptionEventSlugs.some((slug) => slug === event.eventSchemaSlug);
			if (
				manualConsumption &&
				importedSourceRun !== undefined &&
				typeof importedSourceRun !== "string"
			) {
				return yield* Effect.fail(
					new MediaWorkflowError({ message: "Import source run identity must be a string" }),
				);
			}
			const sourceRun =
				typeof importedSourceRun === "string" && importedSourceRun.startsWith("occurrence:trakt:")
					? importedSourceRun
					: `${input.runId}:${typeof importedSourceRun === "string" ? importedSourceRun : event.operationId}`;
			if (manualConsumption && sourceRun.length > 200) {
				return yield* Effect.fail(
					new MediaWorkflowError({
						message: "Import source run identity exceeds its declared size",
					}),
				);
			}
			const finalized = {
				occurredAt: event.occurredAt,
				attribution: event.attribution,
				operationId: event.operationId,
				sourceItemIndex: event.sourceItemIndex,
				eventSchemaSlug: event.eventSchemaSlug,
				...(event.continuousProgress === undefined
					? {}
					: { continuousProgress: event.continuousProgress }),
				...(event.progressSince === undefined ? {} : { progressSince: event.progressSince }),
				properties: manualConsumption ? { ...event.properties, sourceRun } : event.properties,
			};
			if (!event.unresolvedEpisode) {
				events.push(finalized);
				continue;
			}
			if (!episodeEntityIdByOperation.has(event.operationId)) {
				continue;
			}
			const subjectEntityId = episodeEntityIdByOperation.get(event.operationId);
			if (!subjectEntityId) {
				episodeFailures.push({
					stage: "provider_resolution",
					operationId: event.operationId,
					recordKind: event.eventSchemaSlug,
					unit: mediaEventUnit(event.eventSchemaSlug),
					entitySchemaSlug: group.entityRef.entitySchemaSlug,
					itemIndex: event.sourceItemIndex ?? group.itemIndex,
					detail: unresolvedEpisodeDetail(event.unresolvedEpisode),
					sourceLabel: event.attribution?.sourceLabel ?? group.entityRef.sourceLabel,
					sourceIdentifier:
						event.attribution?.sourceIdentifier ?? importEntityRefIdentifier(group.entityRef),
				});
				continue;
			}
			events.push({
				...finalized,
				subjectEntityId,
				subjectEntitySchemaSlug: episodeSchemaSlug[event.unresolvedEpisode.type],
			});
		}
		const copies = (group.copies ?? []).flatMap((copy) => {
			if (copy.unresolvedEpisode === undefined) {
				return [copy];
			}
			const subjectEntityId = episodeEntityIdByOperation.get(copy.operationId);
			if (subjectEntityId) {
				return [
					{
						...copy,
						subjectEntityId,
						subjectEntitySchemaSlug: episodeSchemaSlug[copy.unresolvedEpisode.type],
					},
				];
			}
			if (populationByIndex.get(groupIndex)?.status === "completed") {
				episodeFailures.push({
					recordKind: "media-copy",
					itemIndex: group.itemIndex,
					stage: "provider_resolution",
					operationId: copy.operationId,
					sourceIdentifier: copy.sourceId,
					unit: catalogMessage("ownership.copies"),
					sourceLabel: group.entityRef.sourceLabel,
					detail: unresolvedEpisodeDetail(copy.unresolvedEpisode),
				});
			}
			return [];
		});
		finalizedGroups.push({ ...group, events, ...(group.copies === undefined ? {} : { copies }) });
	}
	const chunk = yield* step.activity(`chunks-${batchIndex}`, chunkWriter, {
		...(input.ingestionArtifacts ? { ingestionArtifacts: input.ingestionArtifacts } : {}),
		...(integrationId === undefined
			? {}
			: { integration: { integrationId, importRunId: input.runId } }),
		entityGroups: finalizedGroups,
		recordedCopies: batch.recordedCopies,
		populationResults: populationOutput.results,
		failures: [...batch.failures, ...netflixFailures, ...episodeFailures],
	});
	return chunk;
}
