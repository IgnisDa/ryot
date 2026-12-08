import { mediaPlugin } from "@ryot-io/media-plugin";
import type { FakeHttpServer } from "@ryot-io/testing/fake-http-server";
import { randomUuid } from "@ryot-io/testing/random";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	createNotificationChannel,
	fakeProviderDetailsResult,
	pollUntil,
	shippedPluginTestProviders,
	startFakeAppriseServer,
} from "~/fixtures/kernel";
import {
	attachMediaArtworkProvider,
	enableMediaMonitoring,
	findMediaEntitySchema,
	seedMediaEntity,
	triggerCronAndWaitForEntity,
} from "~/fixtures/plugins/media";
import { requireObjectRecord } from "~/support/assertions";
import { afterAll, beforeAll, describe, expect, it, runPromise } from "~/support/effect-test";
import { startIsolatedHarness } from "~/support/isolated-harness";

let fakeApprise: FakeHttpServer;
let harness: undefined | Effect.Success<ReturnType<typeof startIsolatedHarness>>;
let target: Effect.Success<ReturnType<typeof startIsolatedHarness>>["target"];
let media: Effect.Success<ReturnType<typeof shippedPluginTestProviders>>;

beforeAll(() =>
	runPromise(
		Effect.gen(function* () {
			fakeApprise = yield* startFakeAppriseServer;
			harness = yield* startIsolatedHarness("Media Entity Update Signals");
			target = harness.target;
			media = yield* shippedPluginTestProviders(mediaPlugin.metadata.packageId, target);
		}),
	),
);

afterAll(() =>
	runPromise(
		Effect.gen(function* () {
			yield* Effect.promise(() => fakeApprise.stop());
			yield* harness?.stop ?? Effect.void;
		}),
	),
);

function pollNotificationBodies(key: string, count: number) {
	return pollUntil(
		`${count} notification(s) for '${key}'`,
		Effect.sync(() => {
			const requests = fakeApprise.requests.filter(({ path }) => path === `/notify/${key}`);
			return requests.length === count ? requests : null;
		}),
	);
}

describe("hierarchical media entity-update signals", () => {
	it.live("notifies content-count and publish-year changes for a monitored anime", () =>
		Effect.gen(function* () {
			const animeName = "Entity Update Anime";
			const animeSlug = `anime.entity-update-e2e-${yield* randomUuid}`;
			const animeExternalId = `entity-update-anime-${yield* randomUuid}`;

			const buildDetails = (episodes: number, publishYear: number) =>
				fakeProviderDetailsResult({
					name: animeName,
					properties: { episodes, publishYear, productionStatus: "Continuing" },
				});

			const { client } = yield* createAuthenticatedClient(target);
			const { schema: animeSchema } = yield* findMediaEntitySchema(client, "anime");
			const animeSchemaId = animeSchema.id;
			const animeProvider = yield* media.attachProvider({
				slug: animeSlug,
				details: buildDetails(12, 2025),
				rootEntitySchemaSlug: animeSchemaId,
			});

			const anime = yield* seedMediaEntity({
				target,
				properties: {},
				name: animeName,
				externalId: animeExternalId,
				entitySchemaSlug: animeSchemaId,
				providerId: animeProvider.providerId,
			});

			const monitor = yield* createAuthenticatedClient(target);
			yield* createNotificationChannel(monitor.client, {
				channelSpecifics: { kind: "apprise", key: "anime-monitor", baseUrl: fakeApprise.url },
			});
			yield* enableMediaMonitoring(monitor.client, anime.id);

			fakeApprise.requests.length = 0;
			yield* triggerCronAndWaitForEntity(monitor, anime.id);
			expect(fakeApprise.requests.filter(({ path }) => path === "/notify/anime-monitor")).toEqual(
				[],
			);

			fakeApprise.requests.length = 0;
			yield* media.update(animeProvider.providerSlug, { details: buildDetails(13, 2026) });
			yield* triggerCronAndWaitForEntity(monitor, anime.id);

			const delivered = yield* pollNotificationBodies("anime-monitor", 2);
			const bodies = delivered
				.map(({ body }) => requireObjectRecord(body, "Missing notification body").body)
				.sort((left, right) => compareCodeUnits(String(left), String(right)));
			expect(bodies).toEqual(
				[
					`Number of episodes changed from 12 to 13 for ${animeName}`,
					`Publish year changed from 2025 to 2026 for ${animeName}`,
				].sort(compareCodeUnits),
			);
		}),
	);

	it.live(
		"notifies episode name, image, and release-date changes while staying silent for a special season",
		() =>
			Effect.gen(function* () {
				const showName = "Entity Update Show";
				const showSlug = `show.entity-update-e2e-${yield* randomUuid}`;
				const showExternalId = `entity-update-show-${yield* randomUuid}`;
				const seasonOneExternalId = `entity-update-season-1-${yield* randomUuid}`;
				const episodeOneExternalId = `entity-update-episode-1-${yield* randomUuid}`;
				const specialSeasonExternalId = `entity-update-season-0-${yield* randomUuid}`;
				const specialEpisodeExternalId = `entity-update-special-1-${yield* randomUuid}`;

				const buildDetails = (input: {
					specialName: string;
					episodeName: string;
					episodeImageUrl: string;
					episodePublishDate: string;
					specialPublishDate: string;
				}) =>
					fakeProviderDetailsResult({
						name: showName,
						properties: { publishYear: 2025, productionStatus: "Continuing" },
						childEntities: [
							{
								name: "Season 1",
								properties: { seasonNumber: 1 },
								entitySchemaSlug: "show-season",
								externalId: seasonOneExternalId,
								childEntities: [
									{
										name: input.episodeName,
										entitySchemaSlug: "show-episode",
										externalId: episodeOneExternalId,
										properties: {
											seasonNumber: 1,
											episodeNumber: 1,
											publishDate: input.episodePublishDate,
											images: [{ type: "remote", purpose: "still", url: input.episodeImageUrl }],
										},
									},
								],
							},
							{
								name: "Specials",
								properties: { seasonNumber: 0 },
								entitySchemaSlug: "show-season",
								externalId: specialSeasonExternalId,
								childEntities: [
									{
										name: input.specialName,
										entitySchemaSlug: "show-episode",
										externalId: specialEpisodeExternalId,
										properties: {
											seasonNumber: 0,
											episodeNumber: 1,
											publishDate: input.specialPublishDate,
										},
									},
								],
							},
						],
					});

				const { client } = yield* createAuthenticatedClient(target);
				const { schema: showSchema } = yield* findMediaEntitySchema(client, "show");
				const showSchemaId = showSchema.id;
				const showProvider = yield* attachMediaArtworkProvider(media, {
					slug: showSlug,
					rootEntitySchemaSlug: showSchemaId,
					details: buildDetails({
						episodeName: "Episode 1",
						specialName: "Special 1",
						specialPublishDate: "2026-01-01",
						episodePublishDate: "2026-01-01",
						episodeImageUrl: "https://example.com/entity-update-before.jpg",
					}),
				});

				const show = yield* seedMediaEntity({
					target,
					name: showName,
					properties: {},
					externalId: showExternalId,
					entitySchemaSlug: showSchemaId,
					providerId: showProvider.providerId,
				});

				const monitor = yield* createAuthenticatedClient(target);
				yield* createNotificationChannel(monitor.client, {
					channelSpecifics: {
						kind: "apprise",
						baseUrl: fakeApprise.url,
						key: "show-episode-monitor",
					},
				});
				yield* enableMediaMonitoring(monitor.client, show.id);

				fakeApprise.requests.length = 0;
				yield* triggerCronAndWaitForEntity(monitor, show.id);
				expect(
					fakeApprise.requests.filter(({ path }) => path === "/notify/show-episode-monitor"),
				).toEqual([]);

				fakeApprise.requests.length = 0;
				yield* showProvider.update(
					buildDetails({
						specialName: "Special 1 Renamed",
						episodeName: "Episode 1 Renamed",
						episodePublishDate: "2026-02-01",
						specialPublishDate: "2026-02-01",
						episodeImageUrl: "https://example.com/entity-update-after.jpg",
					}),
				);
				yield* triggerCronAndWaitForEntity(monitor, show.id);

				const delivered = yield* pollNotificationBodies("show-episode-monitor", 3);
				const bodies = delivered
					.map(({ body }) => requireObjectRecord(body, "Missing notification body").body)
					.sort((left, right) => compareCodeUnits(String(left), String(right)));
				expect(bodies).toEqual(
					[
						`Episode image changed for S1 · E1 in ${showName}`,
						`Episode name changed from "Episode 1" to "Episode 1 Renamed" (S1 · E1) for ${showName}`,
						`Episode release date changed from Jan 1, 2026 to Feb 1, 2026 (S1 · E1) for ${showName}`,
					].sort(compareCodeUnits),
				);
			}),
	);
});
