import { defineManifest } from "@ryot-app/plugin-backend-sdk/driver";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineProvider, searchPageDetails } from "@ryot-app/plugin-backend-sdk/provider";
import { asArray, asRecord } from "@ryot-app/plugin-backend-sdk/wire";

import { MediaSandboxError } from "../../../lib/failures";
import { mediaGenreGroups } from "../../../lib/media-genres";
import { numberValue, stringValue } from "../../../lib/records";
import { normalizeRichDescription } from "../../../lib/rich-description";
import { createRoleAccumulator, type RoleRelatedEntity } from "../../../lib/role-accumulator";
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

export const manifest = defineManifest({
	name: "Metron",
	kind: "provider",
	slug: "comic-book.metron",
});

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

export const search = defineProvider({
	manifest,
	operation: "search",
	run: (input, host) => {
		const params = new URLSearchParams({
			series_name: input.query,
			page: String(input.page),
			page_size: String(input.pageSize),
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
					.slice(0, input.pageSize);
				return { items, details: searchPageDetails(input, totalItems) };
			}),
		);
	},
});

export const details = defineProvider({
	manifest,
	operation: "details",
	run: (input, host) =>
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
			const pageCount = numberValue(payload["page"]);
			const image = stringValue(payload["image"]);
			const people = buildPeople(payload["credits"]);

			const suggestions = yield* collectSuggestions(host, input.externalId, payload["arcs"]);
			return {
				name: metronIssueName(seriesName, format, payload["number"]),
				properties: {
					format,
					publishYear: parseMetronYear(payload["cover_date"]),
					publishDate: parsePublishDate(payload["cover_date"]),
					pages: pageCount === null ? null : Math.trunc(pageCount),
					sourceUrl: `https://metron.cloud/issue/${input.externalId}`,
					description: yield* normalizeRichDescription(payload["desc"], "https://metron.cloud"),
					images: image ? [{ url: image, type: "remote" as const, purpose: "cover" as const }] : [],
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
});
