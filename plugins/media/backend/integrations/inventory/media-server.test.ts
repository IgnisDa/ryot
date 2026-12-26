import { describe, expect } from "bun:test";

import { defineSandboxTestHost } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import type { JsonValue } from "@ryot-io/plugin-kit/schema";
import { it } from "@voila.dev/effect-bun-test";

import {
	execution,
	httpSuccess,
	integrationRecord,
} from "../../../tests/backend/automations/automation-test-utils";
import { runIntegrationTestScript } from "../artifacts.test-support";
import emby from "../yanks/emby.sandbox";
import jellyfin from "../yanks/jellyfin.sandbox";

const fileVersion = (id: string) => ({ Id: id, MediaStreams: [{ Width: 1920, Type: "Video" }] });
describe("media server copy inventories", () => {
	for (const adapter of [jellyfin, emby]) {
		it.live(
			`imports unwatched episode versions with separate technical details from ${adapter.manifest.name}`,
			() =>
				Effect.gen(function* () {
					const host = defineSandboxTestHost(adapter.manifest, {
						getCurrentIntegration: () =>
							Effect.succeed(
								integrationRecord({
									providerSpecifics: {
										apiKey: "key",
										userId: "viewer",
										baseUrl: "https://server.test",
									},
								}),
							),
						httpCall: (_method, url) => {
							const request = new URL(url);
							if (request.searchParams.get("ParentId") === null) {
								expect(request.searchParams.get("IncludeItemTypes")).toBe("Movie,Series");
								return httpSuccess({
									TotalRecordCount: 1,
									Items: [
										{ Id: "series", Name: "Series", Type: "Series", ProviderIds: { Tmdb: "42" } },
									],
								});
							}
							expect(request.searchParams.get("ParentId")).toBe("series");
							return httpSuccess({
								TotalRecordCount: 1,
								Items: [
									{
										Id: "episode",
										Name: "Pilot",
										IndexNumber: 1,
										ParentIndexNumber: 1,
										MediaSources: [
											{
												Id: "4k",
												MediaStreams: [
													{
														Width: 3840,
														Type: "Video",
														IsInterlaced: false,
														VideoRangeType: "DOVI",
													},
													{
														Channels: 8,
														Type: "Audio",
														Codec: "truehd",
														ChannelLayout: "7.1",
														AudioSpatialFormat: "DolbyAtmos",
													},
												],
											},
											{
												Id: "hd",
												Video3DFormat: "HalfSideBySide",
												MediaStreams: [
													{ Width: 1920, Height: 800, Type: "Video", VideoRangeType: "SDR" },
													{ Channels: 2, Codec: "aac", Type: "Audio", ChannelLayout: "stereo" },
												],
											},
										],
									},
								],
							});
						},
					});
					const result = yield* runIntegrationTestScript(adapter, {}, host, execution);
					expect(result.failures).toEqual([]);
					expect(result.entityGroups[0]?.copies).toMatchObject([
						{
							sourceId: '["episode","4k"]',
							unresolvedEpisode: { type: "show", seasonNumber: 1, episodeNumber: 1 },
							details: {
								format: "digital",
								resolution: "2160",
								hdr: "dolby-vision",
								audioCodec: "truehd",
								audioChannels: "7.1",
								scanType: "progressive",
								audioSpatialFormat: "dolby-atmos",
							},
						},
						{
							sourceId: '["episode","hd"]',
							unresolvedEpisode: { type: "show", seasonNumber: 1, episodeNumber: 1 },
							details: {
								hdr: "sdr",
								is3d: true,
								format: "digital",
								audioCodec: "aac",
								resolution: "1080",
								audioChannels: "2.0",
							},
						},
					]);
				}),
		);
	}

	it.live("pages titles and then each show's episodes, without a lookup per episode", () =>
		Effect.gen(function* () {
			const titles: JsonValue[] = [
				{
					Id: "first",
					Name: "First",
					Type: "Movie",
					ProviderIds: { Tmdb: "1" },
					MediaSources: [fileVersion("a")],
				},
				{ Id: "series", Name: "Series", Type: "Series", ProviderIds: { Tmdb: "42" } },
				{
					Id: "last",
					Name: "Last",
					Type: "Movie",
					ProviderIds: { Tmdb: "2" },
					MediaSources: [fileVersion("b")],
				},
			];
			const episodes: JsonValue[] = Array.from({ length: 30 }, (_, index) => ({
				ParentIndexNumber: 1,
				Id: `episode-${index}`,
				IndexNumber: index + 1,
				Name: `Episode ${index + 1}`,
				MediaSources: [fileVersion("file")],
			}));
			const requests: string[] = [];
			const host = defineSandboxTestHost(jellyfin.manifest, {
				getCurrentIntegration: () =>
					Effect.succeed(
						integrationRecord({
							providerSpecifics: {
								apiKey: "key",
								userId: "viewer",
								baseUrl: "https://server.test",
							},
						}),
					),
				httpCall: (_method, url) => {
					const query = new URL(url).searchParams;
					const start = Number(query.get("StartIndex"));
					const limit = Number(query.get("Limit"));
					const parent = query.get("ParentId");
					requests.push(`${parent ?? "titles"}@${start}`);
					const items = parent === null ? titles : episodes;
					return httpSuccess({
						TotalRecordCount: items.length,
						Items: items.slice(start, start + limit),
					});
				},
			});
			const result = yield* runIntegrationTestScript(jellyfin, {}, host, execution);
			expect(requests).toEqual(["titles@0", "series@0", "series@25", "titles@2"]);
			expect(result.failures).toEqual([]);
			expect(
				result.entityGroups.map(({ copies, itemIndex, entityRef }) => ({
					itemIndex,
					copies: copies?.length,
					label: entityRef.sourceLabel,
				})),
			).toEqual([
				{ copies: 1, itemIndex: 0, label: "First" },
				{ copies: 30, itemIndex: 1, label: "Series" },
				{ copies: 1, itemIndex: 2, label: "Last" },
			]);
		}),
	);
});
