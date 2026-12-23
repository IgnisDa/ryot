import { Clock, Effect, Option, Schema, Semaphore } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { type Browser, browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";

import { input } from "~/input";

import { makeConnections } from "../engine/connection";
import { makeControls } from "../engine/controls";
import { makeObservers, PLAYBACK_SETTLE_MS, type TabPage } from "../engine/observers";
import { makeOutbox } from "../engine/outbox";
import { PageFacts } from "../engine/page";
import { makeRyotServer } from "../engine/server";
import { items } from "../engine/state";
import { makeStore, type StorageArea } from "../engine/store";
import { catalogLocalesFor, extensionLocale } from "../locale";
import { type ControlAnswer, ControlMessage, PageMessage, READ_PAGE } from "../messages";
import { canObserve, forgetWebsites, observedOrigins } from "../permissions";

const TICK = "tick";
const OBSERVER = "observer";
const OBSERVER_FILE = "/content-scripts/observer.js";
const REFRESH_MS = 15 * 60 * 1000;

const area = (name: "local" | "session"): StorageArea => ({
	clear: () => browser.storage[name].clear(),
	get: (key) => browser.storage[name].get(key),
	set: (key, value) => browser.storage[name].set({ [key]: value }),
});

const readPage = (tabId: number) =>
	Effect.tryPromise((): Promise<unknown> =>
		browser.tabs.sendMessage(tabId, READ_PAGE, { frameId: 0 }),
	).pipe(
		Effect.timeout("2 seconds"),
		Effect.map(Schema.decodeUnknownOption(PageFacts)),
		Effect.map(Option.getOrNull),
		Effect.orElseSucceed(() => null),
	);

const store = makeStore({ local: area("local"), session: area("session") });
const connections = makeConnections(store, globalThis.fetch);
const http = Effect.runSync(Effect.provide(HttpClient.HttpClient, FetchHttpClient.layer));
const server = makeRyotServer(connections, http, import.meta.env.RYOT_VERSION, () =>
	catalogLocalesFor(extensionLocale()),
);
const outbox = makeOutbox(store, server);
const observers = makeObservers(store, outbox, readPage);
const controls = makeControls(store, outbox, server);

type BrowserTab = Browser.tabs.Tab;

const tabPage = (tab: undefined | BrowserTab): null | TabPage =>
	tab?.id === undefined || tab.url === undefined
		? null
		: { url: tab.url, tabId: tab.id, title: tab.title ?? "" };

/** The page a person is using. Watching or listening counts, as does any recent input. */
const attendedPage = Effect.gen(function* () {
	const window = yield* Effect.tryPromise(() => browser.windows.getLastFocused({ populate: true }));
	const tab = window.focused ? window.tabs?.find(({ active }) => active) : undefined;
	const state = yield* input.state;
	return state === "active" || (state === "idle" && tab?.audible === true) ? tabPage(tab) : null;
}).pipe(
	// No window is left while the browser closes.
	Effect.orElseSucceed(() => null),
);

const observeAttention = Effect.gen(function* () {
	yield* observers.attention(yield* attendedPage);
	yield* outbox.flush;
});

const registration = Semaphore.makeUnsafe(1);

const injectIntoOpenTabs = Effect.gen(function* () {
	const tabs = yield* Effect.promise(() => browser.tabs.query({}));
	yield* Effect.forEach(
		tabs,
		({ id }) =>
			id === undefined
				? Effect.void
				: Effect.tryPromise(() =>
						browser.scripting.executeScript({
							files: [OBSERVER_FILE],
							target: { tabId: id, allFrames: true },
						}),
					).pipe(Effect.ignore),
		{ discard: true, concurrency: 8 },
	);
});

/** Watches pages only while a person allows some integration to. */
const syncRegistration = registration.withPermit(
	Effect.gen(function* () {
		const grants = yield* store.read(items.grants);
		const wanted =
			Object.keys(grants).length > 0 &&
			(yield* store.read(items.connection)) !== null &&
			(yield* Effect.promise(canObserve));
		const registered = yield* Effect.promise(() =>
			browser.scripting.getRegisteredContentScripts({ ids: [OBSERVER] }),
		);
		if (!wanted) {
			yield* Effect.promise(() => browser.alarms.clear(TICK));
			if (registered.length > 0) {
				yield* Effect.promise(() =>
					browser.scripting.unregisterContentScripts({ ids: [OBSERVER] }),
				);
			}
			return;
		}
		if (!(yield* Effect.promise(() => browser.alarms.get(TICK)))) {
			yield* Effect.promise(() => browser.alarms.create(TICK, { periodInMinutes: 1 }));
		}
		if (registered.length === 0) {
			yield* Effect.promise(() =>
				browser.scripting.registerContentScripts([
					{
						id: OBSERVER,
						allFrames: true,
						js: [OBSERVER_FILE],
						runAt: "document_start",
						matches: observedOrigins.origins,
					},
				]),
			);
			yield* injectIntoOpenTabs;
		}
	}),
);

const tick = Effect.gen(function* () {
	const now = yield* Clock.currentTimeMillis;
	if (now - (yield* store.read(items.refreshedAt)) > REFRESH_MS) {
		yield* outbox.refresh;
	}
	yield* observeAttention;
});

const observePlayback = Effect.fnUntraced(function* (
	message: typeof PageMessage.Type,
	tab: undefined | BrowserTab,
	frameId: number,
) {
	const page = tabPage(tab);
	if (page) {
		yield* observers.playback(page, frameId, message.sample);
		yield* outbox.flush;
		yield* Effect.sleep(PLAYBACK_SETTLE_MS);
		yield* outbox.flush;
	}
});

const answered: ControlAnswer = { status: null, failed: false };

const control = Effect.fnUntraced(function* (message: ControlMessage) {
	switch (message.type) {
		case "status": {
			const answer: ControlAnswer = { failed: false, status: yield* controls.status(message.tab) };
			return answer;
		}
		case "refresh": {
			yield* outbox.refresh;
			break;
		}
		case "connect":
			yield* controls.connect(message.connection);
			yield* syncRegistration;
			break;
		case "set-paused":
			yield* controls.setPaused(message.paused);
			break;
		case "disconnect":
			yield* controls.disconnect;
			yield* syncRegistration;
			yield* forgetWebsites;
			break;
		case "set-allowed":
			yield* controls.setAllowed(message.integrationId, message.allowed);
			yield* syncRegistration;
			yield* observeAttention;
			break;
		case "set-excluded":
			yield* controls.setExcluded(message.integrationId, message);
			break;
	}
	return answered;
});

const run = <A, E>(program: Effect.Effect<A, E>) => {
	void Effect.runPromise(
		program.pipe(
			Effect.tapCause((cause) => Effect.logError("Ryot browser extension", cause)),
			Effect.ignoreCause,
		),
	);
};

export default defineBackground(() => {
	const attention = () => run(observeAttention);

	browser.runtime.onMessage.addListener((raw: unknown, sender, respond) => {
		const fromPage = Schema.decodeUnknownOption(PageMessage)(raw);
		if (Option.isSome(fromPage)) {
			run(observePlayback(fromPage.value, sender.tab, sender.frameId ?? 0));
			return undefined;
		}
		const request = Schema.decodeUnknownOption(ControlMessage)(raw);
		// A page observer runs next to websites, so it cannot change anything.
		if (Option.isNone(request) || sender.url?.startsWith(browser.runtime.getURL("/")) !== true) {
			return undefined;
		}
		run(
			control(request.value).pipe(
				Effect.catchCause(() => Effect.succeed<ControlAnswer>({ status: null, failed: true })),
				Effect.map(respond),
			),
		);
		return true;
	});
	browser.alarms.onAlarm.addListener(({ name }) => {
		if (name === TICK) {
			run(tick);
		}
	});
	browser.tabs.onActivated.addListener(attention);
	browser.windows.onFocusChanged.addListener(attention);
	input.watch(attention);
	browser.tabs.onUpdated.addListener((_tabId, { url, title, status }) => {
		if (url !== undefined || title !== undefined || status === "complete") {
			attention();
		}
	});
	browser.tabs.onRemoved.addListener((tabId) =>
		run(observers.tabClosed(tabId).pipe(Effect.andThen(observeAttention))),
	);
	browser.permissions.onAdded.addListener(() => run(syncRegistration));
	browser.permissions.onRemoved.addListener(() => run(syncRegistration));
	run(syncRegistration);
});
