import { httpCallJson } from "@ryot-io/plugin-backend-sdk/http";
import { defineProviderOperation, searchPageDetails } from "@ryot-io/plugin-backend-sdk/provider";
import { asArray, asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { recognizedMediaGenres } from "../../../../shared/media-genres";
import { MediaSandboxError } from "../../../lib/failures";
import { isNotFound } from "../../../lib/host";
import { mediaGenreGroups } from "../../../lib/media-genres";
import { positiveInt, type UnknownRecord } from "../../../lib/records";
import { normalizeRichDescription } from "../../../lib/rich-description";
import { createRoleAccumulator } from "../../../lib/role-accumulator";
import { searchItem, searchNames, searchPages } from "../../../lib/search-item";
import { searchWithYear } from "../../../lib/search-year";
import {
	getKeySegment,
	loadOpenLibraryJson,
	type OpenLibraryHost,
	parseDescription,
} from "../../../lib/vendors/openlibrary";

const coverImageUrl = (coverId: number, size: "L" | "M") =>
	`https://covers.openlibrary.org/b/id/${coverId}-${size}.jpg?default=false`;

const parseFlexibleDate = (value: unknown) => {
	if (typeof value !== "string") {
		return null;
	}
	const trimmed = value.trim();
	if (!trimmed) {
		return null;
	}
	if (/^\d{4}$/.test(trimmed)) {
		return new Date(Date.UTC(Number(trimmed), 0, 1));
	}
	const d = new Date(trimmed);
	if (!Number.isNaN(d.getTime())) {
		return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
	}
	return null;
};

export const search = defineProviderOperation("search", (input, host) =>
	searchWithYear(input, ({ page, year, query, pageSize }) => {
		const params = new URLSearchParams({
			type: "work",
			limit: String(pageSize),
			offset: String((page - 1) * pageSize),
			q: year === null ? query : `${query} first_publish_year:${year}`,
			fields: "key,title,author_name,cover_i,first_publish_year,number_of_pages_median",
		});
		return loadOpenLibraryJson(
			host,
			`https://openlibrary.org/search.json?${params.toString()}`,
			"OpenLibrary search",
		).pipe(
			Effect.map((payloadValue) => {
				const payload = asRecord(payloadValue);
				const totalItems = numberValue(payload?.["num_found"]) ?? 0;
				const docs = payload?.["docs"];
				const items = asArray(docs).flatMap((doc) => {
					const record = asRecord(doc);
					const externalId = getKeySegment(record?.["key"]);
					const title = stringValue(record?.["title"]);
					if (!externalId || !title) {
						return [];
					}
					const publishYearValue = numberValue(record?.["first_publish_year"]);
					const publishYear = publishYearValue === null ? null : Math.trunc(publishYearValue);
					const coverId = numberValue(record?.["cover_i"]);
					return [
						searchItem({
							title,
							externalId,
							imageUrl: coverId === null ? null : coverImageUrl(coverId, "M"),
							metadata: [
								...searchNames(asArray(record?.["author_name"]).map((entry) => stringValue(entry))),
								publishYear,
								searchPages(numberValue(record?.["number_of_pages_median"])),
							],
						}),
					];
				});
				return { items, details: searchPageDetails({ page, pageSize }, totalItems) };
			}),
		);
	}),
);

const loadAuthorName = (host: OpenLibraryHost, cache: Map<string, string>, authorKey: unknown) => {
	const authorIdentifier = getKeySegment(authorKey);
	if (!authorIdentifier) {
		return Effect.succeed("Loading...");
	}
	const cached = cache.get(authorIdentifier);
	if (cached !== undefined) {
		return Effect.succeed(cached);
	}
	return loadOpenLibraryJson(
		host,
		`https://openlibrary.org/authors/${authorIdentifier}.json`,
		"OpenLibrary author",
	).pipe(
		Effect.map((payload) => stringValue(asRecord(payload)?.["name"]) ?? "Loading..."),
		Effect.orElseSucceed(() => "Loading..."),
		Effect.map((name) => {
			cache.set(authorIdentifier, name);
			return name;
		}),
	);
};

const authorKeyOf = (record: UnknownRecord, nestedAuthor: null | UnknownRecord) => {
	if (typeof record["key"] === "string") {
		return record["key"];
	}
	if (typeof nestedAuthor?.["key"] === "string") {
		return nestedAuthor["key"];
	}
	return "";
};

const collectAuthors = (host: OpenLibraryHost, workPayload: null | UnknownRecord) => {
	const accumulator = createRoleAccumulator();
	const authorNameCache = new Map<string, string>();
	const authors = workPayload?.["authors"];
	return Effect.gen(function* () {
		for (const authorEntry of asArray(authors)) {
			const record = asRecord(authorEntry);
			if (!record) {
				continue;
			}
			const nestedAuthor = asRecord(record["author"]);
			const authorKey = authorKeyOf(record, nestedAuthor);
			const personIdentifier = getKeySegment(authorKey);
			if (!personIdentifier) {
				continue;
			}
			const inlineName = stringValue(nestedAuthor?.["name"]) ?? stringValue(record["name"]) ?? "";
			const authorName = inlineName || (yield* loadAuthorName(host, authorNameCache, authorKey));
			accumulator.add({
				name: authorName,
				externalId: personIdentifier,
				providerSlug: "person.openlibrary",
				relationshipProperties: { roles: [], roleCodes: ["author"] },
			});
		}
		return accumulator.entities;
	});
};

export const details = defineProviderOperation("details", (input, host) => {
	const requestedIdentifier = getKeySegment(input.externalId);
	if (!requestedIdentifier) {
		return Effect.fail(new MediaSandboxError({ message: "externalId is required" }));
	}
	return Effect.gen(function* () {
		const workValue = yield* loadOpenLibraryJson(
			host,
			`https://openlibrary.org/works/${requestedIdentifier}.json`,
			"OpenLibrary work",
		);
		const editionsValue = yield* loadOpenLibraryJson(
			host,
			`https://openlibrary.org/works/${requestedIdentifier}/editions.json`,
			"OpenLibrary editions",
		).pipe(Effect.orElseSucceed(() => null));
		const workPayload = asRecord(workValue);
		const title = typeof workPayload?.["title"] === "string" ? workPayload["title"] : "";
		if (!title) {
			return yield* new MediaSandboxError({ message: "OpenLibrary work payload is missing title" });
		}
		const externalId = getKeySegment(workPayload?.["key"]) || requestedIdentifier;

		const entries = asRecord(editionsValue)?.["entries"];
		const editions = asArray(entries);

		let pages: null | number = null;
		let earliestDate: Date | null = null;
		const coverIdSet = new Set<number>();
		const addCoverId = (value: unknown) => {
			const numeric = numberValue(value);
			if (numeric === null) {
				return;
			}
			const integer = Math.trunc(numeric);
			if (integer > 0) {
				coverIdSet.add(integer);
			}
		};

		if (Array.isArray(workPayload?.["covers"])) {
			for (const coverId of workPayload["covers"]) {
				addCoverId(coverId);
			}
		}

		for (const entry of editions) {
			const record = asRecord(entry);
			const editionPages = positiveInt(record?.["number_of_pages"]);
			if (editionPages !== null && (pages === null || editionPages > pages)) {
				pages = editionPages;
			}
			const parsedDate = parseFlexibleDate(record?.["publish_date"]);
			if (parsedDate && (earliestDate === null || parsedDate < earliestDate)) {
				earliestDate = parsedDate;
			}
			if (Array.isArray(record?.["covers"])) {
				for (const coverId of record["covers"]) {
					addCoverId(coverId);
				}
			}
		}

		const publishYear = earliestDate ? earliestDate.getUTCFullYear() : null;

		const subjects = workPayload?.["subjects"];
		if (subjects !== undefined && subjects !== null && !Array.isArray(subjects)) {
			return yield* new MediaSandboxError({ message: "OpenLibrary subjects must be an array" });
		}
		const genres =
			subjects === undefined || subjects === null
				? null
				: recognizedMediaGenres(
						subjects.flatMap((subject) =>
							typeof subject === "string" ? subject.split(", ").map((token) => token.trim()) : [],
						),
					);

		const entities = yield* collectAuthors(host, workPayload);
		return {
			name: title,
			relatedEntityGroups: [
				{
					entities,
					direction: "incoming" as const,
					relationshipSchemaSlug: "person-to-book",
					synchronization: "authoritative" as const,
					coverage: { status: "complete" as const },
				},
				...mediaGenreGroups("book", genres),
			],
			properties: {
				pages,
				publishYear,
				sourceUrl: `https://openlibrary.org/works/${externalId}/${title}`,
				description: yield* normalizeRichDescription(
					parseDescription(workPayload?.["description"]),
					"https://openlibrary.org",
				),
				images: [...coverIdSet].map((coverId) => ({
					type: "remote" as const,
					purpose: "cover" as const,
					url: coverImageUrl(coverId, "L"),
					thumbnailUrl: coverImageUrl(coverId, "M"),
				})),
			},
		};
	});
});

export const resolve = defineProviderOperation("resolve", (input, host) =>
	Effect.gen(function* () {
		if (input.identifierType !== "isbn") {
			return yield* new MediaSandboxError({
				message: "OpenLibrary resolve supports only isbn identifiers",
			});
		}
		const payloadValue = yield* httpCallJson(
			host,
			"OpenLibrary",
			"GET",
			`https://openlibrary.org/isbn/${input.value}.json`,
		);
		const payload = asRecord(payloadValue);
		const works = payload?.["works"];
		const workKey = asArray(works)
			.map((work) => asRecord(work)?.["key"])
			.find(Boolean);
		const fromWorks = getKeySegment(workKey);
		const key = payload?.["key"];
		const fromKey = typeof key === "string" && key.startsWith("/works/") ? getKeySegment(key) : "";
		return { externalId: fromWorks || fromKey || null };
	}).pipe(Effect.catchIf(isNotFound, () => Effect.succeed({ externalId: null }))),
);
