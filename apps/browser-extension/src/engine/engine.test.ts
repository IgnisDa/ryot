import { expect } from "bun:test";

import type { BrowserIntegration } from "@ryot-io/contract/modules/browser-sources/connection";
import type {
	BrowserObservation,
	BrowserPage,
} from "@ryot-io/contract/modules/browser-sources/schemas";
import { IntegrationId } from "@ryot-io/contract/schema/brands";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";

import { Connections } from "./connection";
import { Controls } from "./controls";
import { accessOf } from "./gate";
import { Observers, PageReader, PLAYBACK_SETTLE_MS, type PlaybackSample } from "./observers";
import { Outbox } from "./outbox";
import type { PageFacts } from "./page";
import { RyotServer, ServerError } from "./server";
import { items } from "./state";
import { type StorageArea, Store } from "./store";
import { memoryArea, runningIn } from "./store.test-support";

const integration = (
	id: string,
	overrides: Partial<BrowserIntegration> = {},
): BrowserIntegration => ({
	name: null,
	url: "full",
	blocked: null,
	page: ["title"],
	plugin: "Plugin",
	recognizes: false,
	excludedSites: [],
	provider: "Provider",
	id: IntegrationId.make(id),
	description: "What it does",
	observe: { kind: "playback", minimumSeconds: 600 },
	...overrides,
});

type Delivery = {
	readonly key: string;
	readonly integrationId: string;
	readonly observations: ReadonlyArray<BrowserObservation>;
};

type World = {
	readonly deliveries: Delivery[];
	readonly recognized: BrowserPage[];
	readonly offline: { value: boolean };
	readonly pages: Map<number, PageFacts>;
	/** Answers the page's title as its subject, or null for a page called "Home". */
	readonly lostAnswer: { value: boolean };
	readonly integrations: BrowserIntegration[];
	readonly areas: Record<"local" | "session", StorageArea>;
};

const world = (...integrations: BrowserIntegration[]): World => ({
	integrations,
	deliveries: [],
	recognized: [],
	pages: new Map(),
	offline: { value: false },
	lostAnswer: { value: false },
	areas: { local: memoryArea(), session: memoryArea() },
});

const reachable = <A>(state: World, answer: () => A) =>
	Effect.suspend(() =>
		state.offline.value
			? Effect.fail(new ServerError({ reason: "unreachable" }))
			: Effect.succeed(answer()),
	);

/** One start of the extension. Another one over the same world is the extension restarted. */
const extension = (state: World) => {
	const server = Layer.succeed(RyotServer, {
		catalogs: reachable(state, () => []),
		excludeSite: (_id, { site }) => reachable(state, () => [site]),
		compatibility: () => reachable(state, () => ({ code: "compatible" as const })),
		configuration: reachable(state, () => ({
			account: { name: "Someone" },
			integrations: state.integrations,
		})),
		recognize: (_id, page) =>
			reachable(state, () => {
				state.recognized.push(page);
				return page.title === "Home" || page.title === undefined
					? null
					: { label: page.title, subject: page.title };
			}),
		deliver: (integrationId, key, observations) =>
			Effect.gen(function* () {
				yield* reachable(state, () => {
					state.deliveries.push({ key, observations, integrationId });
				});
				if (state.lostAnswer.value) {
					state.lostAnswer.value = false;
					return yield* new ServerError({ reason: "unreachable" });
				}
				return undefined;
			}),
	});
	const reader = Layer.succeed(PageReader, {
		read: (tabId) => Effect.succeed(state.pages.get(tabId) ?? null),
	});
	const connections = Layer.succeed(Connections, {
		revoke: Effect.void,
		authorization: () => Effect.succeed({ token: "token", origin: "https://ryot.example" }),
	});
	return Observers.layer.pipe(
		Layer.provideMerge(Controls.layer),
		Layer.provideMerge(Outbox.layer),
		Layer.provideMerge(Layer.mergeAll(server, reader, connections)),
		Layer.provideMerge(Store.layer(state.areas)),
	);
};

const connect = Effect.fn(function* (state: World) {
	const controls = yield* Controls;
	yield* controls.connect({
		origin: "https://ryot.example",
		tokens: { expiresAt: 1, accessToken: "token", refreshToken: "refresh" },
	});
	for (const { id } of state.integrations) {
		yield* controls.setAllowed(id, true);
	}
});

const show = (state: World, tabId: number, url: string, title: string) => {
	state.pages.set(tabId, { url, title, headings: [], structuredData: [] });
	return { url, tabId, title };
};

const sample = (overrides: Partial<PlaybackSample> = {}): PlaybackSample => ({
	media: "media-1",
	state: "playing",
	positionSeconds: 5,
	durationSeconds: 3000,
	...overrides,
});

const delivered = (state: World) => state.deliveries.flatMap(({ observations }) => observations);

const watch = Effect.fn(function* (...sent: Parameters<Observers["Service"]["playback"]>) {
	const observers = yield* Observers;
	yield* observers.playback(...sent);
	const outbox = yield* Outbox;
	yield* outbox.flush;
});

const settle = Effect.gen(function* () {
	yield* TestClock.adjust(PLAYBACK_SETTLE_MS);
	const outbox = yield* Outbox;
	yield* outbox.flush;
});

it.effect("keeps one interval for a video through pauses, in-page navigation and restarts", () => {
	const state = world(integration("videos"));
	return Effect.gen(function* () {
		yield* Effect.gen(function* () {
			yield* connect(state);
			yield* watch(show(state, 1, "https://video.example/watch/1", "A film"), 0, sample());
		}).pipe(runningIn(extension(state)));
		yield* TestClock.adjust("1 minute");
		yield* watch(
			show(state, 1, "https://video.example/browse", "Browse"),
			0,
			sample({ state: "paused", positionSeconds: 65 }),
		).pipe(runningIn(extension(state)));
		yield* settle.pipe(runningIn(extension(state)));

		const [first, second] = delivered(state);
		expect(second).toMatchObject({
			id: first?.id,
			state: "paused",
			positionSeconds: 65,
			startedAt: first?.startedAt,
			page: { title: "A film", url: "https://video.example/watch/1" },
		});
		expect(state.deliveries).toHaveLength(2);
	});
});

it.effect(
	"sends a video's start and end at once and only the position it settles on between",
	() => {
		const state = world(integration("videos"));
		const tab = show(state, 1, "https://video.example/watch/1", "A film");
		const positions = () =>
			delivered(state).map((sent) => (sent.kind === "playback" ? sent.positionSeconds : null));
		return Effect.gen(function* () {
			yield* connect(state);
			yield* watch(tab, 0, sample());
			expect(positions()).toEqual([5]);
			yield* watch(tab, 0, sample({ state: "paused", positionSeconds: 6 }));
			yield* TestClock.adjust("3 seconds");
			yield* watch(tab, 0, sample({ positionSeconds: 900 }));
			yield* TestClock.adjust("3 seconds");
			yield* watch(tab, 0, sample({ state: "paused", positionSeconds: 1500 }));
			expect(positions()).toEqual([5]);
			yield* settle;
			expect(positions()).toEqual([5, 1500]);
			yield* watch(tab, 0, sample({ state: "ended", positionSeconds: 3000 }));
			expect(positions()).toEqual([5, 1500, 3000]);
		}).pipe(runningIn(extension(state)));
	},
);

it.effect("tells videos in different tabs, frames and players apart", () => {
	const state = world(integration("videos"));
	return Effect.gen(function* () {
		yield* connect(state);
		const first = show(state, 1, "https://video.example/watch/1", "One");
		yield* watch(first, 0, sample());
		yield* watch(first, 7, sample());
		yield* watch(first, 0, sample({ media: "media-2" }));
		yield* watch(show(state, 2, "https://video.example/watch/2", "Two"), 0, sample());
		expect(new Set(delivered(state).map(({ id }) => id)).size).toBe(4);
	}).pipe(runningIn(extension(state)));
});

it.effect("observes nothing a person has not allowed, excluded or paused", () => {
	const state = world(
		integration("excluded", { excludedSites: ["video.example"] }),
		integration("blocked", { blocked: "integration-disabled" }),
		integration("widened", { page: ["title", "headings"] }),
		integration("never-allowed"),
		integration("too-long", { observe: { kind: "playback", minimumSeconds: 3600 } }),
	);
	return Effect.gen(function* () {
		const store = yield* Store;
		const controls = yield* Controls;
		yield* connect(state);
		yield* controls.setAllowed(IntegrationId.make("never-allowed"), false);
		yield* store.update(items.grants, (grants) => ({
			...grants,
			widened: accessOf(integration("widened")),
		}));
		const tab = show(state, 1, "https://www.video.example/watch/1", "A film");
		yield* watch(tab, 0, sample());
		expect(yield* store.read(items.playbacks)).toEqual([]);

		yield* controls.setAllowed(IntegrationId.make("widened"), true);
		yield* controls.setPaused(true);
		yield* watch(tab, 0, sample());
		expect(state.deliveries).toEqual([]);
		const { pages } = yield* controls.status({ id: 1, url: "https://www.video.example/watch/1" });
		expect(pages.map(({ state: page }) => page)).toEqual([
			"excluded",
			"blocked",
			"paused",
			"not-allowed",
			"paused",
		]);

		yield* controls.setPaused(false);
		yield* watch(tab, 0, sample());
		expect(state.deliveries.map(({ integrationId }) => integrationId)).toEqual(["widened"]);
	}).pipe(runningIn(extension(state)));
});

it.effect("sends each integration only the page facts it declared", () => {
	const state = world(
		integration("host", { page: [], url: "host" }),
		integration("recognizing", { url: "path", recognizes: true }),
	);
	return Effect.gen(function* () {
		yield* connect(state);
		yield* watch(show(state, 1, "https://video.example/watch/1?t=9", "A film"), 0, sample());
		expect(state.recognized).toEqual([{ title: "A film", url: "https://video.example/watch/1" }]);
		const [host, recognizing] = delivered(state);
		expect(host?.page).toEqual({ url: "https://video.example/" });
		expect(recognizing?.subject).toBe("A film");
		expect(recognizing?.page).toEqual({ url: "https://video.example/watch/1" });
	}).pipe(runningIn(extension(state)));
});

it.effect("recognizes a page again once it stops showing its previous content", () => {
	const state = world(integration("videos", { recognizes: true }));
	const status = Effect.gen(function* () {
		const controls = yield* Controls;
		const { pages } = yield* controls.status({ id: 1, url: "https://video.example/watch/1" });
		return pages.map((page) => [page.state, page.label]);
	});
	return Effect.gen(function* () {
		yield* connect(state);
		const url = "https://video.example/watch/1";
		yield* watch(show(state, 1, url, "Home"), 0, sample());
		expect(state.deliveries).toEqual([]);
		expect(yield* status).toEqual([["unrecognized", null]]);
		yield* watch(show(state, 1, url, "A film"), 0, sample());
		yield* settle;
		yield* watch(show(state, 1, url, "A film"), 0, sample());
		yield* settle;
		expect(delivered(state).map(({ subject }) => subject)).toEqual(["A film", "A film"]);
		expect(state.recognized).toHaveLength(2);
		expect(yield* status).toEqual([["observing", "A film"]]);
	}).pipe(runningIn(extension(state)));
});

it.effect("sends only a video's latest position after being offline", () => {
	const state = world(integration("videos", { recognizes: true }));
	return Effect.gen(function* () {
		yield* connect(state);
		state.offline.value = true;
		const tab = show(state, 1, "https://video.example/watch/1", "A film");
		yield* watch(tab, 0, sample());
		yield* TestClock.adjust("1 minute");
		yield* watch(tab, 0, sample({ state: "ended", positionSeconds: 3000 }));
		const store = yield* Store;
		expect(yield* store.read(items.problem)).toBe("unreachable");

		state.offline.value = false;
		const outbox = yield* Outbox;
		yield* outbox.flush;
		yield* outbox.flush;
		expect(delivered(state)).toMatchObject([{ state: "ended", subject: "A film" }]);
		expect(yield* store.read(items.problem)).toBeNull();
	}).pipe(runningIn(extension(state)));
});

it.effect("repeats a delivery with a lost answer unchanged, even after a restart", () => {
	const state = world(integration("videos"));
	const tab = show(state, 1, "https://video.example/watch/1", "A film");
	return Effect.gen(function* () {
		yield* Effect.gen(function* () {
			yield* connect(state);
			state.lostAnswer.value = true;
			yield* watch(tab, 0, sample());
		}).pipe(runningIn(extension(state)));
		yield* TestClock.adjust("1 minute");
		yield* watch(tab, 0, sample({ positionSeconds: 65 })).pipe(runningIn(extension(state)));
		yield* settle.pipe(runningIn(extension(state)));

		const [first, repeated, next] = state.deliveries;
		expect(repeated).toEqual(first);
		expect(next?.key).not.toBe(first?.key);
		expect(next?.observations).toMatchObject([{ positionSeconds: 65 }]);
		expect(state.deliveries).toHaveLength(3);
	});
});

it.effect("drops what waits for a site once the person excludes it", () => {
	const state = world(integration("videos"));
	return Effect.gen(function* () {
		yield* connect(state);
		state.lostAnswer.value = true;
		yield* watch(show(state, 1, "https://video.example/watch/1", "A film"), 0, sample());
		const controls = yield* Controls;
		yield* controls.setExcluded(IntegrationId.make("videos"), {
			excluded: true,
			site: "video.example",
		});
		const outbox = yield* Outbox;
		yield* outbox.flush;
		expect(state.deliveries).toHaveLength(1);
	}).pipe(runningIn(extension(state)));
});

it.effect("reports each visit once, for the time it had the person's attention", () => {
	const state = world(integration("visits", { observe: { kind: "activity", minimumSeconds: 30 } }));
	const article = show(state, 1, "https://reading.example/a", "Article");
	const attention = Effect.fn(function* (tab: null | typeof article) {
		const observers = yield* Observers;
		yield* observers.attention(tab);
		const outbox = yield* Outbox;
		yield* outbox.flush;
	});
	return Effect.gen(function* () {
		yield* Effect.gen(function* () {
			yield* connect(state);
			yield* attention(article);
			yield* TestClock.adjust("1 minute");
			yield* attention({ ...article, url: `${article.url}#section` });
		}).pipe(runningIn(extension(state)));
		yield* TestClock.adjust("20 seconds");
		yield* Effect.gen(function* () {
			yield* attention(show(state, 2, "https://reading.example/b", "Glanced"));
			yield* TestClock.adjust("10 seconds");
			yield* attention(null);
			expect(delivered(state)).toMatchObject([
				{ activeSeconds: 80, page: { title: "Article", url: "https://reading.example/a" } },
			]);

			yield* attention(article);
			yield* TestClock.adjust("1 minute");
			yield* attention(article);
			yield* TestClock.adjust("8 hours");
			yield* attention(article);
			expect(delivered(state)).toHaveLength(2);
			expect(delivered(state)[1]).toMatchObject({ activeSeconds: 60 });
		}).pipe(runningIn(extension(state)));
	});
});
