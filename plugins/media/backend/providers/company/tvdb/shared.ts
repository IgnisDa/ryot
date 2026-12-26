import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { numericExternalId } from "../../../lib/external-id";
import { recordsValue } from "../../../lib/records";
import { remoteImages } from "../../../lib/remote-images";
import { searchTvdb, tvdbGet } from "../../../lib/vendors/tvdb";

export const search = defineProviderOperation("search", (input, host) =>
	searchTvdb(host, input, {
		type: "company",
		nameKeys: ["name"],
		imageKeys: ["poster", "image_url", "primaryImage"],
	}),
);

const getAliasName = (alias: unknown) => {
	const record = asRecord(alias);
	if (record && typeof record["name"] === "string") {
		return record["name"].trim();
	}
	if (typeof alias === "string") {
		return alias.trim();
	}
	return "";
};

const toMediaEntities = (items: unknown, providerSlug: string) =>
	recordsValue(items).flatMap((item) => {
		const rawId = item["id"] ?? item["tvdb_id"];
		const numeric = numberValue(rawId);
		const externalId = numeric !== null ? String(Math.trunc(numeric)) : stringValue(rawId);
		if (externalId === null) {
			return [];
		}
		const name = stringValue(item["name"]) ?? stringValue(item["title"]) ?? "Loading...";
		return [{ name, externalId, providerSlug, relationshipProperties: { roles: [] } }];
	});

export const details = defineProviderOperation("details", (input, host) => {
	return numericExternalId(input.externalId, "TVDB company").pipe(
		Effect.andThen(tvdbGet(host, `/companies/${input.externalId}`)),
		Effect.map((data) => {
			const company = asRecord(data["data"]);
			if (!company) {
				throw new Error("TVDB returned no data for this company");
			}
			const name = stringValue(company["name"]);
			if (!name) {
				throw new Error("TVDB returned no name for this company");
			}
			const primaryImage = stringValue(company["primaryImage"]);
			const images = remoteImages([primaryImage, "logo"]);
			const alternateNames = Array.isArray(company["aliases"])
				? company["aliases"].map(getAliasName).filter((alias) => alias.length > 0)
				: [];
			const headquarters = stringValue(company["country"]);
			const movieEntities = toMediaEntities(company["movies"], "movie.tvdb");
			const showEntities = toMediaEntities(company["series"], "show.tvdb");
			return {
				name,
				properties: { images, headquarters, alternateNames },
				relatedEntityGroups: [
					{
						entities: movieEntities,
						direction: "outgoing" as const,
						synchronization: "additive" as const,
						coverage: { status: "complete" as const },
						relationshipSchemaSlug: "company-to-movie",
					},
					{
						entities: showEntities,
						direction: "outgoing" as const,
						synchronization: "additive" as const,
						relationshipSchemaSlug: "company-to-show",
						coverage: { status: "complete" as const },
					},
				],
			};
		}),
	);
});
