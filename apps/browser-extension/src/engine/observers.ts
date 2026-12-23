import type { BrowserIntegration } from "@ryot-io/contract/modules/browser-sources/connection";
import type {
	BrowserObservation,
	BrowserPage,
} from "@ryot-io/contract/modules/browser-sources/schemas";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Clock, Context, Effect, Layer, Schema, Semaphore } from "effect";

import { receivers } from "./gate";
import { Outbox, recognitionKey } from "./outbox";
import { isObservableUrl, type PageFacts, pageFromFacts } from "./page";
import { items, type Playback, type Visit } from "./state";
import { Store } from "./store";

/** The browser reports attention at least every minute, so a longer silence means it slept. */
const ATTENTION_GAP_MS = 150_000;
const PLAYBACK_KEPT_MS = 24 * 60 * 60 * 1000;
/** Dragging along a video pauses and resumes it, so only the position it settles on is sent. */
export const PLAYBACK_SETTLE_MS = 5000;

const Seconds = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

export const PlaybackSample = Schema.Struct({
	/** Names one loaded video; another video in the same player has another. */
	media: Schema.String,
	positionSeconds: Seconds,
	durationSeconds: Schema.NullOr(Seconds),
	state: Schema.Literals(["playing", "paused", "ended"]),
});
export type PlaybackSample = typeof PlaybackSample.Type;

export type TabPage = { readonly url: string; readonly tabId: number; readonly title: string };

export class PageReader extends Context.Service<
	PageReader,
	{ readonly read: (tabId: number) => Effect.Effect<null | PageFacts> }
>()("@ryot-io/browser-extension/engine/observers/PageReader") {}

const address = (url: string) => url.split("#", 1)[0];

const iso = (time: number) => new Date(time).toISOString();

const watchesVideo = (integration: BrowserIntegration, durationSeconds: null | number) =>
	integration.observe.kind === "playback" &&
	(durationSeconds === null
		? integration.observe.minimumSeconds === 0
		: durationSeconds >= integration.observe.minimumSeconds);

export class Observers extends Context.Service<Observers>()(
	"@ryot-io/browser-extension/engine/observers",
	{
		make: Effect.gen(function* () {
			const store = yield* Store;
			const outbox = yield* Outbox;
			const reader = yield* PageReader;
			const lock = Semaphore.makeUnsafe(1);

			const observing = Effect.fnUntraced(function* (
				url: string,
				kind: BrowserObservation["kind"],
			) {
				if ((yield* store.read(items.paused)) || !isObservableUrl(url)) {
					return [];
				}
				const grants = yield* store.read(items.grants);
				const configuration = yield* store.read(items.configuration);
				const { code } = yield* store.read(items.compatibility);
				return code === "compatible"
					? receivers(configuration, grants, url).filter(({ observe }) => observe.kind === kind)
					: [];
			});

			const readPage = Effect.fnUntraced(function* (tab: TabPage): Effect.fn.Return<BrowserPage> {
				const facts = yield* reader.read(tab.tabId);
				return pageFromFacts(
					facts && address(facts.url) === address(tab.url)
						? facts
						: { url: tab.url, headings: [], title: tab.title, structuredData: [] },
				);
			});

			const unrecognized = Effect.fnUntraced(function* (
				integrations: ReadonlyArray<BrowserIntegration>,
				page: BrowserPage,
			) {
				const recognitions = yield* store.read(items.recognitions);
				return integrations.some(
					(integration) =>
						integration.recognizes &&
						recognitions.find(({ key }) => key === recognitionKey(integration, page))?.result ===
							null,
				);
			});

			const playback = Effect.fn("Observers.playback")(function* (
				tab: TabPage,
				frameId: number,
				sample: PlaybackSample,
			) {
				const now = yield* Clock.currentTimeMillis;
				const key = `${tab.tabId}:${frameId}:${sample.media}`;
				const known = (yield* store.read(items.playbacks)).find((entry) => entry.key === key);
				const watching = Effect.fnUntraced(function* (url: string) {
					return (yield* observing(url, "playback")).filter((integration) =>
						watchesVideo(integration, sample.durationSeconds),
					);
				});
				const interested = yield* watching(known?.page.url ?? tab.url);
				if (interested.length === 0) {
					yield* store.update(items.playbacks, (playbacks) =>
						playbacks.filter((entry) => entry.key !== key),
					);
					return;
				}
				// A page may still have shown its previous content when its video started.
				const page =
					known && !(yield* unrecognized(interested, known.page))
						? known.page
						: yield* readPage(tab);
				const interval: Playback = {
					key,
					page,
					observedAt: now,
					tabId: tab.tabId,
					id: known?.id ?? createUuid(),
					startedAt: known?.startedAt ?? now,
					playing: sample.state === "playing",
				};
				yield* store.update(items.playbacks, (playbacks) => [
					...playbacks.filter(
						(entry) => entry.key !== key && now - entry.observedAt < PLAYBACK_KEPT_MS,
					),
					interval,
				]);
				const delayMs = known && sample.state !== "ended" ? PLAYBACK_SETTLE_MS : 0;
				for (const integration of yield* watching(page.url)) {
					yield* outbox.enqueue(
						integration,
						{
							page,
							id: interval.id,
							kind: "playback",
							state: sample.state,
							observedAt: iso(now),
							startedAt: iso(interval.startedAt),
							positionSeconds: sample.positionSeconds,
							durationSeconds: sample.durationSeconds,
						},
						delayMs,
					);
				}
			});

			const report = Effect.fnUntraced(function* (visit: Visit, endedAt: number) {
				const activeSeconds = Math.round((endedAt - visit.startedAt) / 1000);
				for (const integration of yield* observing(visit.page.url, "activity")) {
					if (activeSeconds > 0 && activeSeconds >= integration.observe.minimumSeconds) {
						yield* outbox.enqueue(
							integration,
							{
								id: visit.id,
								activeSeconds,
								kind: "activity",
								page: visit.page,
								observedAt: iso(endedAt),
								startedAt: iso(visit.startedAt),
							},
							0,
						);
					}
				}
			});

			/**
			 * Compares the page that has the person's attention now, if any, with the visit in progress.
			 * Safe to call at any time, so a restarted extension carries on from what it saved.
			 */
			const attention = Effect.fn("Observers.attention")(function* (tab: null | TabPage) {
				const now = yield* Clock.currentTimeMillis;
				const visit = yield* store.read(items.visit);
				const slept = visit !== null && now - visit.seenAt > ATTENTION_GAP_MS;
				const observed = tab !== null && (yield* observing(tab.url, "activity")).length > 0;
				if (
					visit &&
					!slept &&
					observed &&
					visit.tabId === tab.tabId &&
					address(visit.page.url) === address(tab.url)
				) {
					yield* store.write(items.visit, { ...visit, seenAt: now, page: yield* readPage(tab) });
					return;
				}
				if (visit) {
					yield* report(visit, slept ? visit.seenAt : now);
				}
				yield* store.write(
					items.visit,
					observed
						? {
								seenAt: now,
								startedAt: now,
								id: createUuid(),
								tabId: tab.tabId,
								page: yield* readPage(tab),
							}
						: null,
				);
			});

			const tabClosed = (tabId: number) =>
				store
					.update(items.playbacks, (playbacks) =>
						playbacks.filter((entry) => entry.tabId !== tabId),
					)
					.pipe(Effect.asVoid);

			return {
				tabClosed: (tabId: number) => lock.withPermit(tabClosed(tabId)),
				attention: (tab: null | TabPage) => lock.withPermit(attention(tab)),
				playback: (tab: TabPage, frameId: number, sample: PlaybackSample) =>
					lock.withPermit(playback(tab, frameId, sample)),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
