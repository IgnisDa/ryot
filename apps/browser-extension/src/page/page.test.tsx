import { afterEach, expect, test } from "bun:test";

import type { PlaybackSample } from "../engine/observers";
import { pageFromFacts } from "../engine/page";
import { readPageFacts } from "./facts";
import { watchPlayback } from "./playback";

const watching = new Set<AbortController>();

afterEach(() => {
	for (const controller of watching) {
		controller.abort();
	}
	watching.clear();
	document.head.innerHTML = "";
	document.body.innerHTML = "";
});

/** A video whose playback the test drives, since jsdom plays nothing. */
const watchedVideo = (duration = 3600) => {
	const clock = { now: 0 };
	const samples: PlaybackSample[] = [];
	const controller = new window.AbortController();
	watching.add(controller);
	watchPlayback({
		page: document,
		now: () => clock.now,
		signal: controller.signal,
		report: (sample) => samples.push(sample),
	});
	const state = { duration, ended: false, paused: true, currentTime: 0 };
	const video = document.createElement("video");
	for (const key of ["duration", "ended", "paused", "currentTime"] as const) {
		Object.defineProperty(video, key, { get: () => state[key] });
	}
	document.body.append(video);
	return {
		samples,
		at: (seconds: number, event: string, change: Partial<typeof state> = {}) => {
			clock.now = seconds * 1000;
			Object.assign(state, { currentTime: seconds }, change);
			video.dispatchEvent(new Event(event));
		},
	};
};

test("reports a video's start once it settles, every minute, its pauses and its end", () => {
	const { at, samples } = watchedVideo();
	at(0, "playing", { paused: false });
	at(4, "timeupdate");
	expect(samples).toEqual([]);
	at(5, "timeupdate");
	at(30, "playing");
	at(64, "timeupdate");
	at(65, "timeupdate");
	at(70, "pause", { paused: true });
	at(71, "playing", { paused: false });
	at(90, "pause", { ended: true, paused: true });
	at(90, "ended");
	expect(samples.map(({ state, positionSeconds }) => [state, positionSeconds])).toEqual([
		["playing", 5],
		["playing", 65],
		["paused", 70],
		["playing", 71],
		["ended", 90],
	]);
	expect(new Set(samples.map(({ media }) => media)).size).toBe(1);
});

test("starts over when the player loads another video", () => {
	const { at, samples } = watchedVideo(Number.POSITIVE_INFINITY);
	at(0, "playing", { paused: false });
	at(3, "emptied");
	at(4, "playing");
	at(6, "timeupdate");
	expect(samples).toEqual([]);
	at(10, "timeupdate");
	at(11, "emptied");
	at(12, "playing");
	at(20, "timeupdate");
	expect(samples.map(({ durationSeconds }) => durationSeconds)).toEqual([null, null]);
	expect(new Set(samples.map(({ media }) => media)).size).toBe(2);
});

test("says a playing video paused when its page goes away", () => {
	const { at, samples } = watchedVideo();
	at(0, "playing", { paused: false });
	at(8, "timeupdate");
	at(20, "timeupdate");
	window.dispatchEvent(new Event("pagehide"));
	expect(samples.map(({ state, positionSeconds }) => [state, positionSeconds])).toEqual([
		["playing", 8],
		["paused", 20],
	]);
});

test("reads what a page says about itself within the limits plugins accept", () => {
	document.title = "  A \n film ";
	document.head.innerHTML += `
		<script type="application/ld+json">{ "@type": "Movie", "name": "A film" }</script>
		<script type="application/ld+json">not json</script>
		<script type="application/ld+json">${JSON.stringify({ text: "x".repeat(40_000) })}</script>
	`;
	document.body.innerHTML = `<h1>A film</h1><h2></h2><h2>A  film</h2><h2>${"y".repeat(600)}</h2>`;
	expect(pageFromFacts(readPageFacts(document))).toEqual({
		title: "A film",
		url: document.location.href,
		headings: ["A film", "y".repeat(500)],
		structuredData: [{ name: "A film", "@type": "Movie" }],
	});
});
