import { defineProviderOperation, searchPageDetails } from "@ryot-io/plugin-backend-sdk/provider";
import { asArray, asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError } from "../../../lib/failures";
import { mediaGenreGroups } from "../../../lib/media-genres";
import { parsePublishDate, parsePublishYear } from "../../../lib/publish-date";
import { trimmedString } from "../../../lib/records";
import { remoteImages } from "../../../lib/remote-images";
import { createRoleAccumulator } from "../../../lib/role-accumulator";
import { searchItem, searchNames } from "../../../lib/search-item";
import {
	buildLuceneQuery,
	findCoverArtFromReleases,
	mbGet,
} from "../../../lib/vendors/music-brainz";

export const search = defineProviderOperation("search", (input, host) => {
	const luceneQuery = buildLuceneQuery(input.query, ["recording", "artist"]);
	return mbGet(host, "recording", {
		query: luceneQuery,
		limit: String(input.pageSize),
		offset: String((input.page - 1) * input.pageSize),
	}).pipe(
		Effect.flatMap((dataValue) => {
			const data = asRecord(dataValue);
			if (!data) {
				return Effect.fail(
					new MediaSandboxError({ message: "MusicBrainz recording search returned no data" }),
				);
			}
			const totalItems = Math.max(0, numberValue(data["count"]) ?? 0);
			const recordings = data["recordings"];
			const items = asArray(recordings).flatMap((recording) => {
				const record = asRecord(recording);
				const id = stringValue(record?.["id"]);
				if (!id) {
					return [];
				}
				const title = stringValue(record?.["title"]) ?? id;
				const publishYear = parsePublishYear(record?.["first-release-date"]);
				return [
					searchItem({
						title,
						externalId: id,
						metadata: [
							...searchNames(
								asArray(record?.["artist-credit"]).map((entry) =>
									stringValue(asRecord(entry)?.["name"]),
								),
							),
							publishYear,
						],
					}),
				];
			});
			return Effect.succeed({ items, details: searchPageDetails(input, totalItems) });
		}),
	);
});

export const details = defineProviderOperation("details", (input, host) =>
	Effect.gen(function* () {
		const dataValue = yield* mbGet(host, `recording/${input.externalId}`, {
			inc: "artist-credits+releases+release-groups",
		});
		const data = asRecord(dataValue);
		if (!data) {
			return yield* new MediaSandboxError({
				message: `MusicBrainz recording not found: ${input.externalId}`,
			});
		}
		const title = stringValue(data["title"]);
		if (!title) {
			return yield* new MediaSandboxError({ message: "MusicBrainz recording is missing title" });
		}

		const publishYear = parsePublishYear(data["first-release-date"]);
		const artistCredit = asArray(data["artist-credit"]);
		const byVariousArtists = artistCredit.length === 0 ? null : artistCredit.length > 1;

		const accumulator = createRoleAccumulator();
		for (const credit of artistCredit) {
			const artist = asRecord(asRecord(credit)?.["artist"]);
			const artistId = stringValue(artist?.["id"]);
			if (!artistId) {
				continue;
			}
			accumulator.add({
				externalId: artistId,
				providerSlug: "person.music-brainz",
				name: trimmedString(artist?.["name"]),
				relationshipProperties: { roles: [], roleCodes: ["artist"] },
			});
		}

		const releases = asArray(data["releases"]);
		const seenGroups = new Set<string>();
		for (const release of releases) {
			const releaseGroup = asRecord(asRecord(release)?.["release-group"]);
			const releaseGroupId = stringValue(releaseGroup?.["id"]);
			if (!releaseGroupId || seenGroups.has(releaseGroupId)) {
				continue;
			}
			seenGroups.add(releaseGroupId);
			accumulator.add({
				externalId: releaseGroupId,
				providerSlug: "music-group.music-brainz",
				name: trimmedString(releaseGroup?.["title"]),
				relationshipProperties: { roles: ["Member"] },
			});
		}

		const coverUrl = yield* findCoverArtFromReleases(host, releases);
		const durationMs = numberValue(data["length"]);
		const duration = durationMs === null ? null : Math.trunc(durationMs / 1000);
		return {
			name: title,
			properties: {
				duration,
				publishYear,
				byVariousArtists,
				images: remoteImages([coverUrl, "cover"]),
				publishDate: parsePublishDate(data["first-release-date"]),
				sourceUrl: `https://musicbrainz.org/recording/${input.externalId}`,
			},
			relatedEntityGroups: [
				{
					direction: "incoming" as const,
					synchronization: "authoritative" as const,
					relationshipSchemaSlug: "person-to-music",
					entities: accumulator.entities.filter(
						(entity) => entity.providerSlug === "person.music-brainz",
					),
					coverage:
						Array.isArray(data["artist-credit"]) &&
						artistCredit.every((credit) =>
							stringValue(asRecord(asRecord(credit)?.["artist"])?.["id"]),
						)
							? { status: "complete" as const }
							: {
									status: "source-limited" as const,
									reason: "MusicBrainz recording response did not include complete artist credits",
								},
				},
				{
					direction: "incoming" as const,
					synchronization: "additive" as const,
					relationshipSchemaSlug: "music-group-to-music",
					entities: accumulator.entities.filter(
						(entity) => entity.providerSlug === "music-group.music-brainz",
					),
					coverage: {
						status: "source-limited" as const,
						reason:
							"MusicBrainz recording lookups include at most 25 linked releases, not a complete release-group inventory",
					},
				},
				...mediaGenreGroups("music", []),
			],
		};
	}),
);
