import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { defineProviderOperation, searchPageDetails } from "@ryot-io/plugin-backend-sdk/provider";
import { asArray, asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { DateTime, Effect, Option, Schema } from "@ryot-io/plugin-kit/effect";
import { strictStruct } from "@ryot-io/plugin-kit/schema";

import { recognizedMediaGenres } from "../../../../shared/media-genres";
import { MediaSandboxError } from "../../../lib/failures";
import { mediaGenreGroups } from "../../../lib/media-genres";
import { positiveInt } from "../../../lib/records";
import { normalizeRichDescription } from "../../../lib/rich-description";
import type { CodedUnlinkedCreator } from "../../../lib/role-accumulator";
import { searchItem, searchNames, searchPages } from "../../../lib/search-item";
import { fetchVendorJson } from "../../../lib/vendors/http";

type GoogleBooksHost = Pick<ScriptHost, "httpCall" | "getPluginConfig">;

const GOOGLE_BOOKS_BASE_URL = "https://www.googleapis.com/books/v1";
const googleBooksSearchOptionsSchema = strictStruct({
	passRawQuery: Schema.optional(Schema.Boolean),
});

const getGoogleBooksApiKey = (host: GoogleBooksHost) =>
	host.getPluginConfig({ required: ["googleBooksApiKey"] }).pipe(
		Effect.map(({ googleBooksApiKey }) => googleBooksApiKey),
		Effect.flatMap((value) => {
			const apiKey = stringValue(value);
			if (!apiKey) {
				return Effect.fail(
					new MediaSandboxError({ message: "googleBooksApiKey is not configured" }),
				);
			}
			return Effect.succeed(apiKey);
		}),
	);

const googleBooksGet = (
	host: GoogleBooksHost,
	path: string,
	apiKey: string,
	failureMessage: string,
) =>
	fetchVendorJson(host, "Google Books", failureMessage, "GET", `${GOOGLE_BOOKS_BASE_URL}${path}`, {
		headers: { "x-goog-api-key": apiKey },
	});

const parsePublishYear = (publishedDate: unknown) => {
	if (typeof publishedDate !== "string" || !publishedDate.trim()) {
		return null;
	}
	const parsed = DateTime.make(publishedDate.trim());
	if (Option.isNone(parsed)) {
		return null;
	}
	return DateTime.getPartUtc(parsed.value, "year");
};

/** Every volume with picture links serves its cover from the same address, in the width asked for. */
const coverUrl = (externalId: string, imageLinks: unknown, width?: number) =>
	Object.values(asRecord(imageLinks) ?? {}).some((url) => stringValue(url) !== null)
		? `https://books.google.com/books/content?${new URLSearchParams({
				img: "1",
				zoom: "1",
				id: externalId,
				source: "gbs_api",
				printsec: "frontcover",
				...(width === undefined ? {} : { fife: `w${width}` }),
			}).toString()}`
		: null;

const coverImages = (externalId: string, imageLinks: unknown) => {
	const url = coverUrl(externalId, imageLinks, 800);
	const thumbnailUrl = coverUrl(externalId, imageLinks, 300);
	return url === null || thumbnailUrl === null
		? []
		: [{ url, thumbnailUrl, type: "remote" as const, purpose: "cover" as const }];
};

const collectUnlinkedCreators = (authors: unknown, publisher: unknown) => {
	const unlinkedCreators: CodedUnlinkedCreator[] = [];
	const seen = new Set<string>();
	for (const author of asArray(authors)) {
		const name = stringValue(author);
		if (!name) {
			continue;
		}
		const key = `author:${name}`;
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		unlinkedCreators.push({ name, roleCode: "author" });
	}
	const publisherName = stringValue(publisher);
	if (publisherName) {
		const key = `publisher:${publisherName}`;
		if (!seen.has(key)) {
			seen.add(key);
			unlinkedCreators.push({ name: publisherName, roleCode: "publisher" });
		}
	}
	return unlinkedCreators;
};

const collectGenres = Effect.fnUntraced(function* (categories: unknown, mainCategory: unknown) {
	if (
		(categories === undefined || categories === null) &&
		(mainCategory === undefined || mainCategory === null)
	) {
		return null;
	}
	if (categories !== undefined && categories !== null && !Array.isArray(categories)) {
		return yield* new MediaSandboxError({ message: "Google Books categories must be an array" });
	}
	const candidates: string[] = [];
	for (const category of asArray(categories)) {
		if (typeof category !== "string") {
			continue;
		}
		candidates.push(...category.split(" / ").map((token) => token.trim()));
	}
	const trimmedMainCategory = stringValue(mainCategory);
	if (trimmedMainCategory) {
		candidates.push(trimmedMainCategory);
	}
	return recognizedMediaGenres(candidates);
});

export const search = defineProviderOperation("search", (input, host) =>
	Effect.gen(function* () {
		const options = yield* Schema.decodeEffect(googleBooksSearchOptionsSchema)(input.options ?? {});
		const apiKey = yield* getGoogleBooksApiKey(host);
		const params = new URLSearchParams({
			printType: "books",
			maxResults: String(input.pageSize),
			startIndex: String((input.page - 1) * input.pageSize),
			q: options.passRawQuery ? input.query : `intitle:${input.query}`,
		});
		const payloadValue = yield* googleBooksGet(
			host,
			`/volumes?${params.toString()}`,
			apiKey,
			"Google Books search request failed",
		);
		const payload = asRecord(payloadValue);
		const totalItemsValue = numberValue(payload?.["totalItems"]);
		const totalItems = totalItemsValue === null ? 0 : Math.max(0, Math.trunc(totalItemsValue));
		const volumes = payload?.["items"];
		const items = asArray(volumes).flatMap((volume) => {
			const record = asRecord(volume);
			const externalId = stringValue(record?.["id"]);
			const volumeInfo = asRecord(record?.["volumeInfo"]);
			const title = stringValue(volumeInfo?.["title"]);
			if (!externalId || !title) {
				return [];
			}
			const publishYear = parsePublishYear(volumeInfo?.["publishedDate"]);
			return [
				searchItem({
					title,
					externalId,
					description: volumeInfo?.["description"],
					imageUrl: coverUrl(externalId, volumeInfo?.["imageLinks"]),
					metadata: [
						...searchNames(asArray(volumeInfo?.["authors"]).map((entry) => stringValue(entry))),
						publishYear,
						searchPages(numberValue(volumeInfo?.["pageCount"])),
					],
				}),
			];
		});
		return { items, details: searchPageDetails(input, totalItems) };
	}),
);

export const details = defineProviderOperation("details", (input, host) =>
	Effect.gen(function* () {
		const apiKey = yield* getGoogleBooksApiKey(host);
		const payloadValue = yield* googleBooksGet(
			host,
			`/volumes/${encodeURIComponent(input.externalId)}`,
			apiKey,
			"Google Books details request failed",
		);
		const payload = asRecord(payloadValue);
		const externalId =
			typeof payload?.["id"] === "string" && payload["id"].trim()
				? payload["id"]
				: input.externalId;
		const volumeInfo = asRecord(payload?.["volumeInfo"]);
		const title = stringValue(volumeInfo?.["title"]);
		if (!title) {
			return yield* new MediaSandboxError({ message: "Google Books payload is missing title" });
		}
		const genres = yield* collectGenres(volumeInfo?.["categories"], volumeInfo?.["mainCategory"]);
		return {
			name: title,
			...(genres === null ? {} : { relatedEntityGroups: mediaGenreGroups("book", genres) }),
			properties: {
				pages: positiveInt(volumeInfo?.["pageCount"]),
				images: coverImages(externalId, volumeInfo?.["imageLinks"]),
				publishYear: parsePublishYear(volumeInfo?.["publishedDate"]),
				sourceUrl: `https://www.google.co.in/books/edition/${title}/${externalId}`,
				unlinkedCreators: collectUnlinkedCreators(
					volumeInfo?.["authors"],
					volumeInfo?.["publisher"],
				),
				description: yield* normalizeRichDescription(
					volumeInfo?.["description"],
					"https://books.google.com",
				),
			},
		};
	}),
);

export const resolve = defineProviderOperation("resolve", (input, host) => {
	if (input.identifierType !== "isbn") {
		return Effect.fail(
			new MediaSandboxError({ message: "Google Books resolve supports only isbn identifiers" }),
		);
	}
	const params = new URLSearchParams({
		maxResults: "1",
		printType: "books",
		q: `isbn:${input.value}`,
	});
	return Effect.gen(function* () {
		const apiKey = yield* getGoogleBooksApiKey(host);
		const payloadValue = yield* googleBooksGet(
			host,
			`/volumes?${params.toString()}`,
			apiKey,
			"Google Books ISBN lookup failed",
		);
		const payload = asRecord(payloadValue);
		const items = payload?.["items"];
		const firstId = stringValue(asRecord(Array.isArray(items) ? items[0] : undefined)?.["id"]);
		return { externalId: firstId };
	});
});
