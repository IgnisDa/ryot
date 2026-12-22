import { expect, it } from "bun:test";

import { Schema } from "effect";

import { INGESTION_CAPTURE_MAX_BYTES } from "../imports/ingestion";
import { BROWSER_SOURCE_LIMITS, BrowserDelivery } from "./schemas";

const playback = {
	kind: "playback",
	state: "playing",
	positionSeconds: 60,
	durationSeconds: 5_400,
	startedAt: "2026-01-01T10:00:00.000Z",
	observedAt: "2026-01-01T10:01:00.000Z",
	id: "0194f0a5-7c2e-7a5b-8a3c-0d1e2f3a4b5c",
	page: { url: "https://video.example/watch?id=1" },
};

const accepts = (observations: ReadonlyArray<unknown>) =>
	Schema.decodeUnknownResult(BrowserDelivery)({ observations })._tag === "Success";

it("refuses observations a plugin could not interpret safely", () => {
	expect(accepts([playback, { ...playback, state: "ended", durationSeconds: null }])).toBe(true);
	for (const invalid of [
		{ ...playback, observedAt: "2026-01-01T09:59:00.000Z" },
		{ ...playback, positionSeconds: -1 },
		{ ...playback, activeSeconds: 60 },
		{ ...playback, page: { url: "file:///home/person/film.mp4" } },
		{ ...playback, page: { ...playback.page, cookies: "session=1" } },
	]) {
		expect(accepts([invalid])).toBe(false);
	}
});

/** A JSON string of `bytes` bytes that grows most when it is escaped again. */
const quotes = (bytes: number) => '"'.repeat(bytes / 2 - 1);

it("keeps the largest delivery, stored encrypted, within one ingestion capture", () => {
	const text = "€".repeat(BROWSER_SOURCE_LIMITS.textLength);
	const largest = {
		...playback,
		subject: quotes(BROWSER_SOURCE_LIMITS.subjectBytes),
		page: {
			title: text,
			structuredData: [quotes(BROWSER_SOURCE_LIMITS.structuredDataBytes - 2)],
			headings: Array.from({ length: BROWSER_SOURCE_LIMITS.headings }, () => text),
			url: `https://a.example/${"a".repeat(BROWSER_SOURCE_LIMITS.urlLength - 18)}`,
		},
	};
	const observations = Array.from({ length: BROWSER_SOURCE_LIMITS.observations }, () => largest);
	expect(accepts(observations)).toBe(true);
	expect(accepts([...observations, largest])).toBe(false);
	expect(accepts([{ ...largest, subject: `${largest.subject}"` }])).toBe(false);
	const envelope = JSON.stringify({
		contentType: "application/json",
		rawBody: JSON.stringify({ observations }),
	});
	const stored = Buffer.from(envelope).toString("base64");
	expect(stored.length).toBeLessThan(INGESTION_CAPTURE_MAX_BYTES);
});
