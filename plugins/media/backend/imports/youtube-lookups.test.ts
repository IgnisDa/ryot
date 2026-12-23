import { expect } from "bun:test";

import { configureApprovedDependencyRuntime } from "@ryot-io/plugin-backend-sdk/dependency-runtime";
import { defineSandboxTestHost } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import youtubePlays from "./youtube-plays.sandbox";
import youtubeResolution from "./youtube-resolution.sandbox";
import youtubeShorts from "./youtube-shorts.sandbox";

configureApprovedDependencyRuntime((operation) => operation());

const PlayerRequest = Schema.fromJsonString(
	Schema.Struct({
		videoId: Schema.String,
		context: Schema.Struct({ client: Schema.Struct({ clientName: Schema.String }) }),
	}),
);

/** Answers each `/player` request by the video it asks for, or as a deleted one. */
const answering =
	(videos: Readonly<Record<string, unknown>>) =>
	(_method: string, _url: string, options?: { readonly body?: string }) =>
		Effect.gen(function* () {
			const { videoId, context } = yield* Schema.decodeEffect(PlayerRequest)(options?.body ?? "");
			const player = videos[`${context.client.clientName}:${videoId}`];
			return {
				status: 200,
				headers: { "content-type": "application/json" },
				body: yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
					player ?? { playabilityStatus: { status: "ERROR" } },
				),
			};
		}).pipe(Effect.orDie);

const video = (lengthSeconds: number, isShortsEligible = false) => ({
	microformat: { playerMicroformatRenderer: { isShortsEligible } },
	videoDetails: { title: "Title", lengthSeconds: String(lengthSeconds) },
});

const play = (externalId: string, seconds: null | number) => ({
	seconds,
	externalId,
	operationId: `${externalId}:${seconds}`,
});

const saved = (musicVideoType?: string) => ({
	videoDetails: { title: "Title", ...(musicVideoType ? { musicVideoType } : {}) },
});

it.live(
	"counts a video as finished only when it is no Short and stayed open for its whole length",
	() =>
		Effect.gen(function* () {
			const { output } = yield* youtubePlays.run(
				{
					items: [
						play("short", 9000),
						play("video", 600),
						play("video", 599),
						play("video", null),
						play("short", null),
						play("gone", 9000),
						play("live", 9000),
					],
				},
				defineSandboxTestHost(youtubePlays.manifest, {
					httpCall: answering({
						"WEB:live": video(0),
						"WEB:video": video(600),
						"WEB:short": video(30, true),
					}),
				}),
			);
			expect(output.unfinished).toEqual(["short:9000", "video:599", "short:null", "live:9000"]);
		}),
	testTimeout,
);

it.live(
	"names the Shorts among the videos of a day and passes over the ones that are gone",
	() =>
		Effect.gen(function* () {
			const { output } = yield* youtubeShorts.run(
				{ externalIds: ["short", "video", "gone"] },
				defineSandboxTestHost(youtubeShorts.manifest, {
					httpCall: answering({ "WEB:video": video(30), "WEB:short": video(30, true) }),
				}),
			);
			expect(output.shortVideos).toEqual(["short"]);
		}),
	testTimeout,
);

it.live.each(["video-or-music", "video"])(
	"tells the songs of a playlist from its videos when it may hold %s",
	(entitySchemaSlug) =>
		Effect.gen(function* () {
			const { output } = yield* youtubeResolution.run(
				{
					items: ["song", "talk", "podcast", "gone"].map((identifier, index) => ({
						index,
						identifier,
						entitySchemaSlug,
					})),
				},
				defineSandboxTestHost(youtubeResolution.manifest, {
					httpCall: answering({
						"WEB_REMIX:talk": saved(),
						"WEB_REMIX:song": saved("MUSIC_VIDEO_TYPE_ATV"),
						"WEB_REMIX:podcast": saved("MUSIC_VIDEO_TYPE_PODCAST_EPISODE"),
					}),
				}),
			);
			expect(
				output.results.map(({ leftOut, entityRef }) => leftOut ?? entityRef?.providerSlug),
			).toEqual([
				entitySchemaSlug === "video" ? true : "music.youtube-music",
				"video.youtube",
				"video.youtube",
				undefined,
			]);
		}),
	testTimeout,
);
