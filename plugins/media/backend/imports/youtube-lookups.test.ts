import { expect } from "bun:test";

import { configureApprovedDependencyRuntime } from "@ryot-io/plugin-backend-sdk/dependency-runtime";
import { defineSandboxTestHost } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import youtubeFormats from "./youtube-formats.sandbox";
import youtubeResolution from "./youtube-resolution.sandbox";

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

const saved = (musicVideoType?: string) => ({
	videoDetails: { title: "Title", ...(musicVideoType ? { musicVideoType } : {}) },
});

it.live(
	"returns duration and Shorts eligibility, distinguishing live and missing videos",
	() =>
		Effect.gen(function* () {
			const { output } = yield* youtubeFormats.run(
				{ externalIds: ["short", "video", "gone", "live"] },
				defineSandboxTestHost(youtubeFormats.manifest, {
					httpCall: answering({
						"WEB:live": video(0),
						"WEB:video": video(600),
						"WEB:short": video(30, true),
					}),
				}),
			);
			expect(output.formats).toEqual([
				["short", { duration: 30, isShort: true }],
				["video", { duration: 600, isShort: false }],
				["gone", null],
				["live", { duration: null, isShort: false }],
			]);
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
