import { defineOperationReference, type WorkflowStep } from "@ryot-io/plugin-backend-sdk/workflow";

import { catalogMessage } from "../../shared/messages.generated";
import { importEntityRefIdentifier } from "./groups";
import {
	type MediaImportBatchEntityGroup,
	type MediaImportFailure,
	TitleResolutionInput,
	TitleResolutionOutput,
	UnfinishedPlaysInput,
	UnfinishedPlaysOutput,
} from "./schemas";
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
const titleResolvers = {
	"youtube-item": titleResolver("import.youtube-resolution"),
	"netflix-title": titleResolver("import.netflix-resolution"),
};

export const isSourceTitle = (
	identifierType: string,
): identifierType is keyof typeof titleResolvers => Object.hasOwn(titleResolvers, identifierType);

/** What tells which plays of a provider's titles were too short to finish them. */
const unfinishedPlays = {
	"video.youtube": defineOperationReference({
		input: UnfinishedPlaysInput,
		output: UnfinishedPlaysOutput,
		operationSlug: "import.youtube-plays",
	}),
};

const hasContent = (group: MediaImportBatchEntityGroup) =>
	group.events.length > 0 || group.collectionMemberships.length > 0 || !!group.copies?.length;

/** Leaves out the plays that ended before the title could, for sources that list only openings. */
export function* finishedPlays(
	step: WorkflowStep,
	batchIndex: number,
	groups: Groups,
): Generator<Lookup, Groups, unknown> {
	const leftOut = new Set<string>();
	for (const [providerSlug, operation] of Object.entries(unfinishedPlays)) {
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
			const result = yield* step.activity(`plays-${providerSlug}-${batchIndex}`, operation, {
				items,
			});
			for (const operationId of result.unfinished) {
				leftOut.add(operationId);
			}
		}
	}
	return groups
		.map((group) => ({
			...group,
			events: group.events.filter(({ operationId }) => !leftOut.has(operationId)),
		}))
		.filter((group, index) => hasContent(group) || !groups[index]?.events.length);
}

/** Finds the titles behind identifiers only their source uses; the ones not found stay unresolved. */
export function* resolveSourceTitles(
	step: WorkflowStep,
	batchIndex: number,
	groups: Groups,
): Generator<Lookup, { groups: Groups; failures: MediaImportFailure[] }, unknown> {
	const failures: MediaImportFailure[] = [];
	const results = new Map<number, (typeof TitleResolutionOutput.Type)["results"][number]>();
	for (const identifierType of Object.keys(titleResolvers).filter(isSourceTitle)) {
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
				titleResolvers[identifierType],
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
			const events = group.events.filter((event) => {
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
			const resolved = { ...group, events, entityRef };
			return hasContent(resolved) ? [resolved] : [];
		}),
	};
}
