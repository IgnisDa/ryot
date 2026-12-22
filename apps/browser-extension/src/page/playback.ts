import type { PlaybackSample } from "../engine/observers";

/** Previews and skipped videos end sooner, and by then the page shows what plays. */
const SETTLE_MS = 5000;
const REPEAT_MS = 60_000;

type Media = {
	readonly id: string;
	readonly startedAt: number;
	reported: null | { readonly at: number; readonly state: PlaybackSample["state"] };
};

/**
 * Reports the videos of one frame when they start, pause, resume and end, and every minute while
 * they play. It only listens to media events, so an idle page costs nothing.
 */
export const watchPlayback = (options: {
	readonly page: Document;
	readonly now: () => number;
	readonly signal: AbortSignal;
	readonly report: (sample: PlaybackSample) => void;
}) => {
	const { now, page, report, signal } = options;
	const known = new WeakMap<HTMLVideoElement, Media>();

	const send = (video: HTMLVideoElement, media: Media, state: PlaybackSample["state"]) => {
		media.reported = { state, at: now() };
		report({
			state,
			media: media.id,
			positionSeconds: video.currentTime,
			durationSeconds: Number.isFinite(video.duration) ? video.duration : null,
		});
	};

	const playing = (video: HTMLVideoElement) => {
		const media = known.get(video) ?? { reported: null, startedAt: now(), id: crypto.randomUUID() };
		known.set(video, media);
		const { reported } = media;
		const due =
			reported === null
				? now() - media.startedAt >= SETTLE_MS
				: reported.state !== "playing" || now() - reported.at >= REPEAT_MS;
		if (due) {
			send(video, media, "playing");
		}
	};

	const stopped = (video: HTMLVideoElement, state: "ended" | "paused") => {
		const media = known.get(video);
		if (media?.reported && media.reported.state !== state) {
			send(video, media, state);
		}
	};

	const listen = (event: string, handle: (video: HTMLVideoElement) => void) =>
		page.addEventListener(
			event,
			({ target }) => {
				if (target instanceof HTMLVideoElement) {
					handle(target);
				}
			},
			// Media events do not bubble, but the document can capture them.
			{ signal, capture: true },
		);
	const whilePlaying = (video: HTMLVideoElement) => {
		if (!video.paused && !video.ended) {
			playing(video);
		}
	};
	listen("playing", whilePlaying);
	listen("timeupdate", whilePlaying);
	listen("emptied", (video) => known.delete(video));
	listen("ended", (video) => stopped(video, "ended"));
	listen("pause", (video) => stopped(video, video.ended ? "ended" : "paused"));
	page.defaultView?.addEventListener(
		"pagehide",
		() => {
			for (const video of page.querySelectorAll("video")) {
				if (!video.paused && !video.ended) {
					stopped(video, "paused");
				}
			}
		},
		{ signal },
	);
};
