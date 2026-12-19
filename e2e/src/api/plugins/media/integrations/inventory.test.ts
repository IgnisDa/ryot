import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { mediaCopiesRecipe } from "@ryot-io/media-plugin/shared/media-copy-recipes";
import { startFakeHttpServerScoped } from "@ryot-io/testing/fake-http-server";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	createIntegration,
	deleteIntegration,
	listIntegrationImportRuns,
	markEntityPopulated,
	pollImportRunUntilTerminal,
} from "~/fixtures/kernel";
import type { Client } from "~/fixtures/kernel/auth";
import { pollUntil } from "~/fixtures/kernel/polling";
import {
	findMediaEntitySchema,
	insertOwnedCopy,
	mediaRecipes,
	randomNumericExternalId,
	seedMediaEntity,
	seedShow,
} from "~/fixtures/plugins/media";
import { assertCompleted, requirePresent } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";

const digitalVersion = (id: string, width: number, interlaced?: boolean) => ({
	Id: id,
	MediaStreams: [{ Width: width, Type: "Video", IsInterlaced: interlaced }],
});

const episodeItem = (id: string, season: number, number: number) => ({
	Id: id,
	Name: id,
	IndexNumber: number,
	ParentIndexNumber: season,
	MediaSources: [digitalVersion("file", 1920)],
});

const connectJellyfin = (client: Client, pluginId: string, baseUrl: string) =>
	Effect.gen(function* () {
		const integration = yield* Effect.acquireRelease(
			createIntegration(client, {
				minimumProgress: 2,
				maximumProgress: 95,
				provider: { slug: "jellyfin_inventory", owner: definitionOwner(pluginId) },
				providerSpecifics: {
					baseUrl,
					apiKey: "test-key",
					userId: "test-user",
					kind: "jellyfin_inventory",
				},
			}),
			({ id }) => deleteIntegration(client, id).pipe(Effect.asVoid, Effect.orDie),
		);
		const seen = new Set<string>();
		const sync = Effect.gen(function* () {
			yield* client.call((contract) => contract.integrations.sync());
			const runId = yield* pollUntil(
				"new inventory run",
				listIntegrationImportRuns(client, integration.id, undefined, 100).pipe(
					Effect.map(({ items }) => items.find(({ id }) => !seen.has(id))?.id ?? null),
				),
			);
			seen.add(runId);
			return yield* pollImportRunUntilTerminal(client, runId);
		});
		return { sync };
	});

describe("Media server inventory", () => {
	it.live(
		"reconciles missing versions only after a complete scan and preserves manual copies",
		() =>
			Effect.gen(function* () {
				const { client } = yield* createAuthenticatedClient();
				const { schema, pluginId } = yield* findMediaEntitySchema(client, "movie");
				const provider = requirePresent(
					schema.providers.find(({ providerSlug }) => providerSlug === "movie.tmdb"),
					"Expected TMDB movie provider",
				);
				const externalId = yield* randomNumericExternalId;
				const title = yield* seedMediaEntity({
					externalId,
					userId: null,
					properties: {},
					entitySchemaSlug: schema.id,
					name: "Copy inventory fixture",
					providerId: provider.providerId,
				});
				yield* markEntityPopulated(title.id);
				yield* insertOwnedCopy(client, title.id);

				const movie = {
					Type: "Movie",
					Id: "original",
					Name: title.name,
					ProviderIds: { Tmdb: externalId },
				};
				let phase: "first" | "partial" | "complete" = "first";
				const upstream = yield* startFakeHttpServerScoped((url) => {
					if (url.pathname !== "/Items") {
						return new Response(null, { status: 404 });
					}
					const versions = [digitalVersion("hd", 1920, phase === "complete" ? undefined : false)];
					if (phase === "first") {
						versions.push(digitalVersion("uhd", 3840));
					}
					return Response.json({
						TotalRecordCount: phase === "partial" ? 2 : 1,
						Items:
							url.searchParams.get("StartIndex") === "0"
								? [{ ...movie, MediaSources: versions }]
								: [],
					});
				});
				const { sync } = yield* connectJellyfin(client, pluginId, upstream.url);
				const inventory = mediaRecipes.execute(
					client,
					mediaCopiesRecipe({ pluginId, kind: "local" }),
					{ entityId: title.id },
				);
				const copies = inventory.pipe(
					Effect.map(({ items }) =>
						items.map(({ properties }) => properties.resolution ?? properties.origin).sort(),
					),
				);
				const scanType = inventory.pipe(
					Effect.map(
						({ items }) =>
							items.find(({ properties }) => properties.resolution === "1080")?.properties.scanType,
					),
				);

				assertCompleted(yield* sync, "first Jellyfin inventory scan");
				expect(yield* copies).toEqual(["1080", "2160", "manual"]);
				expect(yield* scanType).toBe("progressive");
				phase = "partial";
				yield* sync;
				expect(yield* copies).toEqual(["1080", "2160", "manual"]);
				phase = "complete";
				assertCompleted(yield* sync, "complete Jellyfin inventory scan");
				expect(yield* copies).toEqual(["1080", "manual"]);
				expect(yield* scanType).toBeUndefined();
			}),
	);

	it.live(
		"reconciles a complete scan with unmatched episodes and keeps recorded copies on their episodes",
		() =>
			Effect.gen(function* () {
				const { client } = yield* createAuthenticatedClient();
				const { schema, pluginId } = yield* findMediaEntitySchema(client, "show");
				const provider = requirePresent(
					schema.providers.find(({ providerSlug }) => providerSlug === "show.tmdb"),
					"Expected TMDB show provider",
				);
				const externalId = yield* randomNumericExternalId;
				const { show, episodeId } = yield* seedShow(client, {
					provider: { externalId, providerId: provider.providerId },
					seasons: [{ seasonNumber: 1, episodes: [{ episodeNumber: 1 }, { episodeNumber: 2 }] }],
				});
				yield* markEntityPopulated(show.id);

				let renumbered = false;
				const upstream = yield* startFakeHttpServerScoped((url) => {
					if (url.pathname !== "/Items") {
						return new Response(null, { status: 404 });
					}
					const series = [
						{ Id: "series", Type: "Series", Name: show.name, ProviderIds: { Tmdb: externalId } },
					];
					const episodes = renumbered
						? [episodeItem("first", 9, 1), episodeItem("unmatched", 1, 3)]
						: [
								episodeItem("first", 1, 1),
								episodeItem("second", 1, 2),
								episodeItem("unmatched", 1, 3),
							];
					const items = url.searchParams.get("ParentId") === null ? series : episodes;
					return Response.json({ Items: items, TotalRecordCount: items.length });
				});
				const { sync } = yield* connectJellyfin(client, pluginId, upstream.url);
				const copies = (seasonNumber: number, episodeNumber: number) =>
					mediaRecipes
						.execute(client, mediaCopiesRecipe({ pluginId, kind: "local" }), {
							entityId: episodeId(seasonNumber, episodeNumber),
						})
						.pipe(Effect.map(({ items }) => items.length));

				yield* sync;
				expect([yield* copies(1, 1), yield* copies(1, 2)]).toEqual([1, 1]);
				renumbered = true;
				yield* sync;
				expect([yield* copies(1, 1), yield* copies(1, 2)]).toEqual([1, 0]);
			}),
	);
});
