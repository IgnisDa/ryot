import {
	defineProviderOperation,
	type ProviderRelatedResult,
} from "@ryot-io/plugin-backend-sdk/provider";
import { asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { numericExternalId } from "../../../lib/external-id";
import { MediaSandboxError } from "../../../lib/failures";
import { normalizePlainDescription } from "../../../lib/plain-description";
import { recordsValue, type UnknownRecord } from "../../../lib/records";
import {
	getTmdbAccess,
	type TmdbAccess,
	tmdbGet,
	type TmdbHost,
	tmdbSearchDetails,
} from "../../../lib/vendors/tmdb";
import { getImageUrl, tmdbArtwork } from "../../../lib/vendors/tmdb-artwork";

export const search = defineProviderOperation("search", (input, host) =>
	getTmdbAccess(host).pipe(
		Effect.flatMap((access) =>
			tmdbGet(host, "/search/company", { query: input.query, page: String(input.page) }, access),
		),
		Effect.map((data) => {
			const results = recordsValue(data["results"]);
			const items = results
				.flatMap((company) => {
					const id = numberValue(company["id"]);
					const name = stringValue(company["name"]);
					if (id === null || !name) {
						return [];
					}
					const image = getImageUrl(company["logo_path"], "logo");
					return [
						{
							title: name,
							externalId: String(Math.trunc(id)),
							...(image === null ? {} : { imageUrl: image }),
						},
					];
				})
				.slice(0, input.pageSize);
			return { items, details: tmdbSearchDetails(input.page, data, results.length) };
		}),
	),
);

const TMDB_DISCOVER_MAX_PAGE = 500;
const RELATED_PAGES_PER_RUN = 40;
const RELATED_PAGE_CONCURRENCY = 5;

const productionGroups = {
	"company-to-show": { nameKey: "name", path: "/discover/tv", providerSlug: "show.tmdb" },
	"company-to-movie": { nameKey: "title", path: "/discover/movie", providerSlug: "movie.tmdb" },
} as const;

const discoverPage = (
	host: TmdbHost,
	path: string,
	externalId: string,
	page: number,
	access: TmdbAccess,
) =>
	tmdbGet(
		host,
		path,
		{ language: "en-US", page: String(page), with_companies: externalId },
		access,
	);

const lastDiscoverPage = (page: UnknownRecord) => {
	const totalPages = numberValue(page["total_pages"]);
	return totalPages === null ? 1 : Math.max(1, Math.trunc(totalPages));
};

const productionEntities = (
	items: readonly UnknownRecord[],
	options: { readonly nameKey: string; readonly providerSlug: string },
) =>
	items.flatMap((item) => {
		const id = numberValue(item["id"]);
		if (id === null) {
			return [];
		}
		return [
			{
				providerSlug: options.providerSlug,
				externalId: String(Math.trunc(id)),
				name: stringValue(item[options.nameKey]) ?? "Loading...",
				relationshipProperties: { roles: [], roleCodes: ["production_company"] },
			},
		];
	});

const productionGroup = (slug: keyof typeof productionGroups, firstPage: UnknownRecord) => {
	const config = productionGroups[slug];
	const totalPages = lastDiscoverPage(firstPage);
	return {
		relationshipSchemaSlug: slug,
		direction: "outgoing" as const,
		synchronization: "additive" as const,
		entities: productionEntities(recordsValue(firstPage["results"]), config),
		coverage:
			totalPages > 1
				? { status: "more" as const, continuation: { page: 2, totalPages } }
				: { status: "complete" as const },
	};
};

export const details = defineProviderOperation("details", (input, host) => {
	return numericExternalId(input.externalId, "TMDB company").pipe(
		Effect.andThen(getTmdbAccess(host)),
		Effect.flatMap((access) =>
			Effect.all(
				[
					tmdbGet(host, `/company/${input.externalId}`, { language: "en-US" }, access),
					discoverPage(
						host,
						productionGroups["company-to-movie"].path,
						input.externalId,
						1,
						access,
					),
					discoverPage(host, productionGroups["company-to-show"].path, input.externalId, 1, access),
				],
				{ concurrency: "unbounded" },
			),
		),
		Effect.map(([companyData, movies, shows]) => {
			const name = stringValue(companyData["name"]);
			if (!name) {
				throw new Error("TMDB returned no name for this company");
			}
			const logo = tmdbArtwork(companyData["logo_path"], "logo");
			return {
				name,
				relatedEntityGroups: [
					productionGroup("company-to-movie", movies),
					productionGroup("company-to-show", shows),
				],
				properties: {
					alternateNames: [],
					images: logo === undefined ? [] : [logo],
					website: stringValue(companyData["homepage"]),
					description: normalizePlainDescription(companyData["description"]),
					sourceUrl: `https://www.themoviedb.org/company/${input.externalId}`,
					headquarters:
						stringValue(companyData["headquarters"]) ?? stringValue(companyData["origin_country"]),
				},
			};
		}),
	);
});

const decodeContinuation = (continuation: unknown) => {
	const record = asRecord(continuation);
	const page = record === null ? null : numberValue(record["page"]);
	const totalPages = record === null ? null : numberValue(record["totalPages"]);
	return page !== null && totalPages !== null && Number.isInteger(page) && page >= 2
		? Effect.succeed({ page, totalPages: Math.max(1, Math.trunc(totalPages)) })
		: Effect.fail(new MediaSandboxError({ message: "Invalid TMDB company continuation" }));
};

export const related = defineProviderOperation("related", (input, host) => {
	const config =
		input.relationshipSchemaSlug === "company-to-movie" ||
		input.relationshipSchemaSlug === "company-to-show"
			? productionGroups[input.relationshipSchemaSlug]
			: null;
	if (config === null) {
		return Effect.fail(
			new MediaSandboxError({
				message: `Unsupported TMDB company relationship: ${input.relationshipSchemaSlug}`,
			}),
		);
	}
	return numericExternalId(input.externalId, "TMDB company").pipe(
		Effect.andThen(Effect.all([getTmdbAccess(host), decodeContinuation(input.continuation)])),
		Effect.flatMap(([access, { page, totalPages }]) => {
			const lastPage = Math.min(
				page + RELATED_PAGES_PER_RUN - 1,
				totalPages,
				TMDB_DISCOVER_MAX_PAGE,
			);
			const pageNumbers = Array.from({ length: lastPage - page + 1 }, (_, index) => page + index);
			let coverage: ProviderRelatedResult["coverage"] = { status: "complete" };
			if (lastPage < Math.min(totalPages, TMDB_DISCOVER_MAX_PAGE)) {
				coverage = { status: "more", continuation: { totalPages, page: lastPage + 1 } };
			} else if (totalPages > TMDB_DISCOVER_MAX_PAGE) {
				coverage = { status: "source-limited", reason: "TMDB discover is capped at 500 pages" };
			}
			return Effect.forEach(
				pageNumbers,
				(number) => discoverPage(host, config.path, input.externalId, number, access),
				{ concurrency: RELATED_PAGE_CONCURRENCY },
			).pipe(
				Effect.map((pages) => ({
					coverage,
					entities: productionEntities(
						pages.flatMap((result) => recordsValue(result["results"])),
						config,
					),
				})),
			);
		}),
	);
});
