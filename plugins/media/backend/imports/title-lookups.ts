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
	TitleResolutionInput,
	TitleResolutionOutput,
	VideoFormatLookupInput,
	VideoFormatLookupOutput,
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

const videoFormats = defineExecutableAlternatives({
	stage: "record",
	id: "video-formats",
	references: {
		"video.youtube": defineOperationReference({
			input: VideoFormatLookupInput,
			output: VideoFormatLookupOutput,
			operationSlug: "import.youtube-formats",
		}),
	},
});

/** How many videos one activity looks up; a script may make 50 requests. */
const VIDEO_LOOKUPS = 40;
type VideoFormat = (typeof VideoFormatLookupOutput.Type)["formats"][number][1];

/** Counts the short videos of each day among the videos its source did not sort. */
export function* countShortVideos(
	step: WorkflowStep,
	batchIndex: number,
	days: readonly MediaImportShortVideos[],
): Generator<Lookup, readonly MediaImportShortVideos[], unknown> {
	const found = new Set<string>();
	for (const providerSlug of Object.keys(videoFormats.references)) {
		const lookups = shortVideoLookups(
			days.filter(({ unsorted }) => unsorted?.providerSlug === providerSlug),
		);
		const formats = yield* lookupVideoFormats(
			step,
			providerSlug,
			`short-videos-${providerSlug}-${batchIndex}`,
			lookups,
		);
		for (const [id, format] of formats) {
			if (format?.isShort === true) {
				found.add(id);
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
	for (const providerSlug of Object.keys(videoFormats.references)) {
		const items = groups.flatMap(({ events, entityRef }) =>
			entityRef.kind === "resolved" && entityRef.providerSlug === providerSlug
				? events.flatMap(({ openFor, operationId }) =>
						openFor === undefined
							? []
							: [{ operationId, seconds: openFor, externalId: entityRef.externalId }],
					)
				: [],
		);
		const formats = yield* lookupVideoFormats(
			step,
			providerSlug,
			`plays-${providerSlug}-${batchIndex}`,
			items.map(({ externalId }) => externalId),
		);
		for (const { seconds, externalId, operationId } of items) {
			const format = formats.get(externalId);
			// A video that is gone stays in, so the import reports it.
			if (!format) {
				continue;
			}
			const { isShort, duration } = format;
			const finished = !isShort && duration !== null && (seconds === null || seconds >= duration);
			if (!finished) {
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

function* lookupVideoFormats(
	step: WorkflowStep,
	providerSlug: string,
	key: string,
	ids: readonly string[],
): Generator<Lookup, Map<string, VideoFormat>, unknown> {
	const formats = new Map<string, VideoFormat>();
	for (const [part, externalIds] of Array.chunksOf([...new Set(ids)], VIDEO_LOOKUPS).entries()) {
		const result = yield* step.activity(
			`${key}-${part}`,
			selectExecutable(videoFormats, providerSlug),
			{ externalIds },
		);
		for (const [id, format] of result.formats) {
			formats.set(id, format);
		}
	}
	return formats;
}
