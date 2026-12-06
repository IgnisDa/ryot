import type { LocalMessage } from "@ryot-app/plugin-kit/messages";

import type { ImportEntityRef, MediaImportAdapterFailure } from "./schemas";

export const resolvedMediaRef = (
	entitySchemaSlug: "show" | "movie",
	provider: "tmdb" | "tvdb",
	externalId: string,
	sourceLabel: string,
): ImportEntityRef => ({
	externalId,
	sourceLabel,
	kind: "resolved",
	entitySchemaSlug,
	providerSlug: `${entitySchemaSlug}.${provider}`,
});

export const movieOrShowImportRef = (input: {
	sourceLabel: string;
	entitySchemaSlug: "show" | "movie";
	providerIds: { imdb?: string | undefined; tmdb?: string | undefined; tvdb?: string | undefined };
}): null | ImportEntityRef => {
	const tmdb = input.providerIds.tmdb?.trim();
	if (tmdb) {
		return resolvedMediaRef(input.entitySchemaSlug, "tmdb", tmdb, input.sourceLabel);
	}
	const imdb = input.providerIds.imdb?.trim();
	if (imdb) {
		return {
			kind: "unresolved",
			identifierValue: imdb,
			identifierType: "imdb",
			sourceLabel: input.sourceLabel,
			entitySchemaSlug: input.entitySchemaSlug,
		};
	}
	const tvdb = input.providerIds.tvdb?.trim();
	return tvdb ? resolvedMediaRef(input.entitySchemaSlug, "tvdb", tvdb, input.sourceLabel) : null;
};

export const sourceFetchFailure = (input: {
	itemIndex: number;
	detail: LocalMessage;
	host?: string | undefined;
	sourceLabel?: string | undefined;
	sourceIdentifier?: string | undefined;
}): MediaImportAdapterFailure => ({
	detail: input.detail,
	stage: "source_fetch",
	itemIndex: input.itemIndex,
	...(input.host === undefined ? {} : { context: { host: input.host } }),
	...(input.sourceLabel === undefined ? {} : { sourceLabel: input.sourceLabel }),
	...(input.sourceIdentifier === undefined ? {} : { sourceIdentifier: input.sourceIdentifier }),
});
