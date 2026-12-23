import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { asRecord } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { isNotFound } from "../../lib/host";
import { getTmdbAccess } from "../../lib/vendors/tmdb";
import { tvdbGet } from "../../lib/vendors/tvdb";
import { nestedNumber, pathValue, textValue } from "../shared";
import { searchTmdbShow, tmdbEpisodeExternalIds } from "./tmdb-episode";

type LookupHost = Pick<
	ScriptHost,
	"log" | "httpCall" | "getCachedValue" | "setCachedValue" | "getPluginConfig"
>;

const itemId = (payload: unknown, provider: string) =>
	textValue(pathValue(payload, [`Provider_${provider}`])) ??
	textValue(pathValue(payload, [provider])) ??
	textValue(pathValue(payload, ["Item", "ProviderIds", provider]));

const seriesId = (payload: unknown, provider: string) =>
	textValue(pathValue(payload, [`SeriesProvider_${provider}`])) ??
	textValue(pathValue(payload, [`SeriesProvider${provider}`])) ??
	textValue(pathValue(payload, ["Series", "ProviderIds", provider]));

/** Looks a show up once a day, remembering that there is none only when `rememberMiss` is set. */
const cachedShow = Effect.fnUntraced(function* <Failure>(
	host: LookupHost,
	cacheKey: string,
	rememberMiss: boolean,
	lookup: Effect.Effect<string | undefined, Failure>,
) {
	const cached = asRecord(
		yield* host.getCachedValue(cacheKey).pipe(Effect.orElseSucceed(() => null)),
	);
	if (cached) {
		return textValue(cached["showId"]);
	}
	const showId = yield* lookup;
	if (rememberMiss || showId) {
		yield* host
			.setCachedValue(cacheKey, { showId: showId ?? null }, 24 * 60 * 60)
			.pipe(Effect.ignore);
	}
	return showId;
});

export const findJellyfinTvdbShow = Effect.fnUntraced(function* (
	payload: unknown,
	host: LookupHost,
) {
	const showId = seriesId(payload, "tvdb");
	const episodeId = itemId(payload, "tvdb");
	if (showId || !episodeId) {
		return showId;
	}
	return yield* cachedShow(
		host,
		`tvdb-episode-show:${episodeId}`,
		true,
		tvdbGet(host, `/episodes/${encodeURIComponent(episodeId)}`).pipe(
			Effect.catchIf(isNotFound, () => Effect.succeed(null)),
			Effect.map((response) => textValue(asRecord(response?.["data"])?.["seriesId"])),
		),
	);
});

export const findJellyfinTmdbShow = Effect.fnUntraced(function* (
	payload: unknown,
	host: LookupHost,
) {
	const showId = seriesId(payload, "tmdb");
	const episodeId = itemId(payload, "tmdb");
	const imdbId = itemId(payload, "imdb");
	const tvdbId = itemId(payload, "tvdb");
	if (showId || (!episodeId && !imdbId && !tvdbId)) {
		return showId;
	}
	const cacheKey = episodeId
		? `tmdb-episode-show:${episodeId}`
		: `tmdb-episode-show-external:${yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))([imdbId ?? null, tvdbId ?? null])}`;
	return yield* cachedShow(
		host,
		cacheKey,
		episodeId !== undefined,
		getTmdbAccess(host).pipe(
			Effect.flatMap((access) =>
				searchTmdbShow(host, access, {
					episodeId,
					externalIds: tmdbEpisodeExternalIds(imdbId, tvdbId),
					seriesName:
						textValue(pathValue(payload, ["SeriesName"])) ??
						textValue(pathValue(payload, ["Item", "SeriesName"])),
					seasonNumber: nestedNumber(payload, [
						"ParentIndexNumber",
						"SeasonNumber",
						"SeasonNumber00",
						"SeasonNumber000",
					]),
				}),
			),
			Effect.map((found) => found ?? undefined),
		),
	);
});
