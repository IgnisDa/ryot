import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { asArray, asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { recognizedMediaGenres } from "../../../../shared/media-genres";
import { MediaSandboxError } from "../../../lib/failures";
import { mediaGenreGroups } from "../../../lib/media-genres";
import { parsePublishDate } from "../../../lib/publish-date";
import { searchItem, searchMinutes, searchNames } from "../../../lib/search-item";
import { searchWithYear } from "../../../lib/search-year";
import {
	extractYear,
	readNextPage,
	readResults,
	readTotalItems,
	vndbPost,
} from "../../../lib/vendors/vndb";
import { normalizeVndbDescription } from "../../../lib/vndb-description";

const SEARCH_FIELDS = "title,image.url,released,description,length_minutes,developers.name";
const DETAIL_FIELDS =
	"title,image.url,released,screenshots.url,developers.id,developers.name," +
	"length_minutes,tags.name,devstatus,description,rating";

const devstatusToString = (devstatus: unknown) => {
	if (devstatus === 0) {
		return "Finished";
	}
	if (devstatus === 1) {
		return "In development";
	}
	if (devstatus === 2) {
		return "Cancelled";
	}
	return null;
};

type Developer = { id: string; name: string };

const collectDevelopers = (developers: unknown): Developer[] => {
	const seen = new Set<string>();
	const result: Developer[] = [];
	for (const dev of asArray(developers)) {
		const record = asRecord(dev);
		const id = stringValue(record?.["id"]);
		const name = stringValue(record?.["name"]);
		if (!id || !name || seen.has(id)) {
			continue;
		}
		seen.add(id);
		result.push({ id, name });
	}
	return result;
};

const imageUrl = (value: unknown) => stringValue(asRecord(value)?.["url"]);

export const search = defineProviderOperation("search", (input, host) =>
	searchWithYear(input, ({ page, year, query, pageSize }) =>
		vndbPost(
			host,
			"vn",
			{
				page,
				count: true,
				results: pageSize,
				fields: SEARCH_FIELDS,
				filters:
					year === null
						? ["search", "=", query]
						: [
								"and",
								["search", "=", query],
								["released", ">=", `${year}-01-01`],
								["released", "<=", `${year}-12-31`],
							],
			},
			"VNDB VN search request failed",
		).pipe(
			Effect.map((payload) => {
				const items = readResults(payload).flatMap((vn) => {
					const record = asRecord(vn);
					const externalId = stringValue(record?.["id"]);
					const name = stringValue(record?.["title"]);
					if (!externalId || !name) {
						return [];
					}
					const image = imageUrl(record?.["image"]);
					const publishYear = extractYear(record?.["released"]);
					return [
						searchItem({
							externalId,
							title: name,
							imageUrl: image,
							description: record?.["description"],
							metadata: [
								...searchNames(
									asArray(record?.["developers"]).map((entry) =>
										stringValue(asRecord(entry)?.["name"]),
									),
								),
								publishYear,
								searchMinutes(numberValue(record?.["length_minutes"])),
							],
						}),
					];
				});
				return {
					items,
					details: { totalItems: readTotalItems(payload), nextPage: readNextPage(payload, page) },
				};
			}),
		),
	),
);

export const details = defineProviderOperation("details", (input, host) => {
	if (!/^v\d+$/.test(input.externalId)) {
		return Effect.fail(
			new MediaSandboxError({ message: "externalId must be a VNDB VN ID (e.g., 'v17')" }),
		);
	}
	return Effect.gen(function* () {
		const payload = yield* vndbPost(
			host,
			"vn",
			{ fields: DETAIL_FIELDS, filters: ["id", "=", input.externalId] },
			"VNDB VN details request failed",
		);
		const [first] = readResults(payload);
		const vn = asRecord(first);
		if (!vn) {
			return yield* new MediaSandboxError({ message: "VNDB returned no data for this externalId" });
		}
		const name = stringValue(vn["title"]);
		if (!name) {
			return yield* new MediaSandboxError({ message: "VNDB VN payload is missing title" });
		}

		const images: Array<{ url: string; type: "remote"; purpose: string }> = [];
		const cover = imageUrl(vn["image"]);
		if (cover) {
			images.push({ url: cover, type: "remote", purpose: "cover" as const });
		}
		for (const shot of asArray(vn["screenshots"])) {
			const url = imageUrl(shot);
			if (url && !images.some((image) => image.url === url)) {
				images.push({ url, type: "remote", purpose: "screenshot" as const });
			}
		}

		const rawTags = vn["tags"];
		if (rawTags !== undefined && rawTags !== null && !Array.isArray(rawTags)) {
			return yield* new MediaSandboxError({ message: "VNDB tags must be an array" });
		}
		const genres =
			rawTags === undefined || rawTags === null
				? null
				: recognizedMediaGenres(
						rawTags.flatMap((tag) => {
							const tagName = stringValue(asRecord(tag)?.["name"]);
							return tagName ? [tagName] : [];
						}),
					);

		const relatedEntities = collectDevelopers(vn["developers"]).map((dev) => ({
			name: dev.name,
			externalId: dev.id,
			providerSlug: "person.vndb",
			relationshipProperties: { roles: [], roleCodes: ["developer"] },
		}));

		const lengthMinutesValue = numberValue(vn["length_minutes"]);
		const lengthMinutes =
			lengthMinutesValue !== null && lengthMinutesValue > 0 ? Math.trunc(lengthMinutesValue) : null;

		return {
			name,
			relatedEntityGroups: [
				{
					entities: relatedEntities,
					direction: "incoming" as const,
					synchronization: "authoritative" as const,
					coverage: { status: "complete" as const },
					relationshipSchemaSlug: "person-to-visual-novel",
				},
				...mediaGenreGroups("visual-novel", genres),
			],
			properties: {
				images,
				lengthMinutes,
				publishYear: extractYear(vn["released"]),
				providerRating: numberValue(vn["rating"]),
				publishDate: parsePublishDate(vn["released"]),
				sourceUrl: `https://vndb.org/${input.externalId}`,
				productionStatus: devstatusToString(vn["devstatus"]),
				description: yield* normalizeVndbDescription(vn["description"], "https://vndb.org"),
			},
		};
	});
});
