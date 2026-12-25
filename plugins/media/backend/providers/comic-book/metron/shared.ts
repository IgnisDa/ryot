import { defineProviderOperation, searchPageDetails } from "@ryot-io/plugin-backend-sdk/provider";
import { asArray, asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError } from "../../../lib/failures";
import { mediaGenreGroups } from "../../../lib/media-genres";
import { positiveInt } from "../../../lib/records";
import { remoteImages } from "../../../lib/remote-images";
import { normalizeRichDescription } from "../../../lib/rich-description";
import { createRoleAccumulator, type RoleRelatedEntity } from "../../../lib/role-accumulator";
import { searchWithYear } from "../../../lib/search-year";
import {
	getIdentifier,
	loadMetronJson,
	type MetronHost,
	metronIssueName,
	metronListedIssueName,
	metronSeriesFormat,
	metronSeriesName,
	parseMetronYear,
} from "../../../lib/vendors/metron";

type SuggestionEntity = { name: string; externalId: string; providerSlug: string };

const parsePublishDate = (value: unknown) => {
	const date = stringValue(value);
	if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
		return null;
	}
	return date;
};

const buildPeople = (credits: unknown): RoleRelatedEntity[] => {
	if (!Array.isArray(credits)) {
		return [];
	}
	const accumulator = createRoleAccumulator();
	for (const credit of credits) {
		const record = asRecord(credit);
		if (!record) {
			continue;
		}
		const externalId = getIdentifier(record["id"]);
		if (!externalId) {
			continue;
		}
		const name = stringValue(record["creator"]) ?? "Loading...";
		const roleList = record["role"];
		const roleNames = Array.isArray(roleList)
			? roleList.flatMap((role) => {
					const roleName = stringValue(asRecord(role)?.["name"]);
					return roleName ? [roleName] : [];
				})
			: [];
		accumulator.add({
			name,
			externalId,
			providerSlug: "person.metron",
			relationshipProperties: { roles: roleNames },
		});
	}
	return accumulator.entities;
};

const collectSuggestions = (host: MetronHost, sourceExternalId: string, arcs: unknown) => {
	const arcIds = asArray(arcs)
		.slice(0, 3)
		.flatMap((arc) => {
			const arcId = getIdentifier(asRecord(arc)?.["id"]);
			return arcId ? [arcId] : [];
		});
	return Effect.forEach(arcIds, (arcId) =>
		loadMetronJson(
			host,
			`https://metron.cloud/api/arc/${encodeURIComponent(arcId)}/issue_list/?page_size=20`,
			"Metron arc issue list request failed",
		),
	).pipe(
		Effect.map((payloads) => {
			const suggestionByKey = new Map<string, SuggestionEntity>();
			for (const payload of payloads) {
				const results = asRecord(payload)?.["results"];
				for (const issue of asArray(results)) {
					const record = asRecord(issue);
					const externalId = getIdentifier(record?.["id"]);
					const name = metronListedIssueName(record);
					if (!externalId || !name || externalId === sourceExternalId) {
						continue;
					}
					suggestionByKey.set(`comic-book.metron:${externalId}`, {
						name,
						externalId,
						providerSlug: "comic-book.metron",
					});
				}
			}
			return [...suggestionByKey.values()];
		}),
	);
};

export const search = defineProviderOperation("search", (input, host) =>
	searchWithYear(input, ({ page, year, query, pageSize }) => {
		const params = new URLSearchParams({
			series_name: query,
			page: String(page),
			page_size: String(pageSize),
			...(year === null ? {} : { cover_year: String(year) }),
		});
		return loadMetronJson(
			host,
			`https://metron.cloud/api/issue/?${params.toString()}`,
			"Metron issue search request failed",
		).pipe(
			Effect.map((payloadValue) => {
				const payload = asRecord(payloadValue);
				const count = numberValue(payload?.["count"]);
				const totalItems = count === null ? 0 : Math.max(0, Math.trunc(count));
				const results = payload?.["results"];
				const items = asArray(results)
					.flatMap((issue) => {
						const record = asRecord(issue);
						const externalId = getIdentifier(record?.["id"]);
						const title = metronListedIssueName(record);
						if (!externalId || !title) {
							return [];
						}
						const image = stringValue(record?.["image"]);
						const publishYear = parseMetronYear(record?.["cover_date"]);
						return [
							{
								title,
								externalId,
								...(image === null ? {} : { imageUrl: image }),
								...(publishYear === null ? {} : { metadata: [publishYear] as const }),
							},
						];
					})
					.slice(0, pageSize);
				return { items, details: searchPageDetails({ page, pageSize }, totalItems) };
			}),
		);
	}),
);

export const details = defineProviderOperation("details", (input, host) =>
	Effect.gen(function* () {
		const payloadValue = yield* loadMetronJson(
			host,
			`https://metron.cloud/api/issue/${encodeURIComponent(input.externalId)}/`,
			"Metron issue details request failed",
		);
		const payload = asRecord(payloadValue) ?? {};
		const seriesRecord = asRecord(payload["series"]);
		const seriesId = getIdentifier(seriesRecord?.["id"]);
		const seriesName = seriesRecord ? metronSeriesName(seriesRecord) : null;
		if (!seriesRecord || !seriesId || !seriesName) {
			return yield* new MediaSandboxError({ message: "Metron issue is missing its series" });
		}
		const format = metronSeriesFormat(seriesRecord["series_type"]);
		const image = stringValue(payload["image"]);
		const people = buildPeople(payload["credits"]);

		const suggestions = yield* collectSuggestions(host, input.externalId, payload["arcs"]);
		return {
			name: metronIssueName(seriesName, format, payload["number"]),
			properties: {
				format,
				pages: positiveInt(payload["page"]),
				images: remoteImages([image, "cover"]),
				publishYear: parseMetronYear(payload["cover_date"]),
				publishDate: parsePublishDate(payload["cover_date"]),
				sourceUrl: `https://metron.cloud/issue/${input.externalId}`,
				description: yield* normalizeRichDescription(payload["desc"], "https://metron.cloud"),
			},
			relatedEntityGroups: [
				{
					entities: people,
					direction: "incoming" as const,
					coverage: { status: "complete" as const },
					synchronization: "authoritative" as const,
					relationshipSchemaSlug: "person-to-comic-book",
				},
				{
					direction: "incoming" as const,
					synchronization: "additive" as const,
					coverage: { status: "complete" as const },
					relationshipSchemaSlug: "comic-book-group-to-comic-book",
					entities: [
						{
							name: seriesName,
							externalId: seriesId,
							providerSlug: "comic-book-group.metron",
							relationshipProperties: { roles: ["Member"] },
						},
					],
				},
				{
					entities: suggestions,
					direction: "outgoing" as const,
					coverage: { status: "complete" as const },
					synchronization: "authoritative" as const,
					relationshipSchemaSlug: "media-suggestion",
				},
				...mediaGenreGroups("comic-book", []),
			],
		};
	}),
);
