import {
	defineExecutableAlternatives,
	defineOperationReference,
	selectExecutable,
	type WorkflowStep,
} from "@ryot-io/plugin-backend-sdk/workflow";
import { Array } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";
import { importEntityRefIdentifier, keepGroupEvents } from "./groups";
import {
	type MediaImportBatchEntityGroup,
	type MediaImportFailure,
	type MediaImportShortVideos,
	ShortVideoLookupInput,
	ShortVideoLookupOutput,
	TitleResolutionInput,
	TitleResolutionOutput,
	UnfinishedPlaysInput,
	UnfinishedPlaysOutput,
} from "./schemas";
import { shortVideoLookups } from "./short-videos";
import { mediaEventUnit } from "./units";

type Lookup = ReturnType<WorkflowStep["activity"]>;
type Groups = readonly MediaImportBatchEntityGroup[];

const titleResolver = <const Slug extends string>(operationSlug: Slug) =>
	defineOperationReference({
		operationSlug,
		input: TitleResolutionInput,
		output: TitleResolutionOutput,
	});

/** What finds the title, and its media type, behind an identifier only one source uses. */
const titleResolvers = defineExecutableAlternatives({
	stage: "record",
	id: "title-resolver",
	references: {
		"youtube-item": titleResolver("import.youtube-resolution"),
		"netflix-title": titleResolver("import.netflix-resolution"),
	},
});

export const isSourceTitle = (
	identifierType: string,
): identifierType is keyof typeof titleResolvers.references =>
	Object.hasOwn(titleResolvers.references, identifierType);

/** What tells which plays of a provider's titles were too short to finish them. */
const unfinishedPlays = defineExecutableAlternatives({
	stage: "record",
	id: "unfinished-plays",
	references: {
		"video.youtube": defineOperationReference({
			input: UnfinishedPlaysInput,
			output: UnfinishedPlaysOutput,
			operationSlug: "import.youtube-plays",
		}),
	},
});

/** What tells which of a provider's videos are short ones. */
const shortVideoFinders = defineExecutableAlternatives({
	stage: "record",
	id: "short-video-finder",
	references: {
		"video.youtube": defineOperationReference({
			input: ShortVideoLookupInput,
			output: ShortVideoLookupOutput,
			operationSlug: "import.youtube-shorts",
		}),
	},
});
/** How many videos one activity looks up; a script may make 50 requests. */
const SHORT_VIDEO_LOOKUPS = 40;

/** Counts the short videos of each day among the videos its source did not sort. */
export function* countShortVideos(
	step: WorkflowStep,
	batchIndex: number,
	days: readonly MediaImportShortVideos[],
): Generator<Lookup, readonly MediaImportShortVideos[], unknown> {
	const found = new Set<string>();
	for (const providerSlug of Object.keys(shortVideoFinders.references)) {
		const lookups = shortVideoLookups(
			days.filter(({ unsorted }) => unsorted?.providerSlug === providerSlug),
		);
		for (const [part, externalIds] of Array.chunksOf(lookups, SHORT_VIDEO_LOOKUPS).entries()) {
			const result = yield* step.activity(
				`short-videos-${providerSlug}-${batchIndex}-${part}`,
				selectExecutable(shortVideoFinders, providerSlug),
				{ externalIds },
			);
			for (const externalId of result.shortVideos) {
				found.add(externalId);
			}
		}
	}
	return days.map(({ unsorted, ...day }) => ({
		...day,
		count: day.count + (unsorted?.externalIds.filter((id) => found.has(id)).length ?? 0),
	}));
}

/** Leaves out the plays that ended before the title could, for sources that list only openings. */
export function* finishedPlays(
	step: WorkflowStep,
	batchIndex: number,
	groups: Groups,
): Generator<Lookup, Groups, unknown> {
	const leftOut = new Set<string>();
	for (const providerSlug of Object.keys(unfinishedPlays.references)) {
		const items = groups.flatMap(({ events, entityRef }) =>
			entityRef.kind === "resolved" && entityRef.providerSlug === providerSlug
				? events.flatMap(({ openFor, operationId }) =>
						openFor === undefined
							? []
							: [{ operationId, seconds: openFor, externalId: entityRef.externalId }],
					)
				: [],
		);
		if (items.length) {
			const result = yield* step.activity(
				`plays-${providerSlug}-${batchIndex}`,
				selectExecutable(unfinishedPlays, providerSlug),
				{ items },
			);
			for (const operationId of result.unfinished) {
				leftOut.add(operationId);
			}
		}
	}
	return groups.flatMap((group) =>
		keepGroupEvents(group, ({ operationId }) => !leftOut.has(operationId)),
	);
}

/** Finds the titles behind identifiers only their source uses; the ones not found stay unresolved. */
export function* resolveSourceTitles(
	step: WorkflowStep,
	batchIndex: number,
	groups: Groups,
): Generator<Lookup, { groups: Groups; failures: MediaImportFailure[] }, unknown> {
	const failures: MediaImportFailure[] = [];
	const results = new Map<number, (typeof TitleResolutionOutput.Type)["results"][number]>();
	for (const identifierType of Object.keys(titleResolvers.references).filter(isSourceTitle)) {
		const items = groups.flatMap(({ entityRef }, index) =>
			entityRef.kind === "unresolved" && entityRef.identifierType === identifierType
				? [
						{
							index,
							identifier: entityRef.identifierValue,
							entitySchemaSlug: entityRef.entitySchemaSlug,
						},
					]
				: [],
		);
		if (items.length) {
			const output = yield* step.activity(
				`titles-${identifierType}-${batchIndex}`,
				selectExecutable(titleResolvers, identifierType),
				{ items },
			);
			for (const result of output.results) {
				results.set(result.index, result);
			}
		}
	}
	return {
		failures,
		groups: groups.flatMap((group, index) => {
			const result = results.get(index);
			if (result?.leftOut) {
				return [];
			}
			const entityRef = result?.entityRef;
			if (!entityRef) {
				return [group];
			}
			return keepGroupEvents({ ...group, entityRef }, (event) => {
				if (entityRef.entitySchemaSlug !== "show" || event.eventSchemaSlug !== "complete") {
					return true;
				}
				failures.push({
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
		}),
	};
}
