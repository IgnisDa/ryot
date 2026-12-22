import { Clock, Effect, ManagedRuntime, Option, Schema, Semaphore } from "effect";
import { type Browser, browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";

import { ExtensionLive } from "../browser-layer";
import { Controls } from "../engine/controls";
import { Observers, type TabPage } from "../engine/observers";
import { Outbox } from "../engine/outbox";
import { items } from "../engine/state";
import { Store } from "../engine/store";
import { type ControlAnswer, ControlMessage, PageMessage } from "../messages";
import { canObserve, observedOrigins } from "../permissions";

const TICK = "tick";
const OBSERVER = "observer";
const OBSERVER_FILE = "/content-scripts/observer.js";
const IDLE_SECONDS = 60;
const REFRESH_MS = 15 * 60 * 1000;

type BrowserTab = Browser.tabs.Tab;

const tabPage = (tab: undefined | BrowserTab): null | TabPage =>
	tab?.id === undefined || tab.url === undefined
		? null
		: { url: tab.url, tabId: tab.id, title: tab.title ?? "" };

/** The page a person is using. Watching or listening counts, as does any recent input. */
const attendedPage = Effect.gen(function* () {
	const window = yield* Effect.tryPromise(() => browser.windows.getLastFocused({ populate: true }));
	const tab = window.focused ? window.tabs?.find(({ active }) => active) : undefined;
	const input = yield* Effect.tryPromise(() => browser.idle.queryState(IDLE_SECONDS));
	return input === "active" || (input === "idle" && tab?.audible === true) ? tabPage(tab) : null;
}).pipe(
	// No window is left while the browser closes.
	Effect.orElseSucceed(() => null),
);

const observeAttention = Effect.gen(function* () {
	const observers = yield* Observers;
	yield* observers.attention(yield* attendedPage);
	const outbox = yield* Outbox;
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
		const store = yield* Store;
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
	const store = yield* Store;
	const outbox = yield* Outbox;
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
		const observers = yield* Observers;
		yield* observers.playback(page, frameId, message.sample);
		const outbox = yield* Outbox;
		yield* outbox.flush;
	}
});

const answered: ControlAnswer = { status: null, failed: false };

const control = Effect.fnUntraced(function* (message: ControlMessage) {
	const controls = yield* Controls;
	switch (message.type) {
		case "status": {
			const answer: ControlAnswer = { failed: false, status: yield* controls.status(message.tab) };
			return answer;
		}
		case "refresh": {
			const outbox = yield* Outbox;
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
			yield* Effect.promise(() => browser.permissions.remove(observedOrigins));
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

export default defineBackground(() => {
	const runtime = ManagedRuntime.make(ExtensionLive);
	const run = <A, E>(
		program: Effect.Effect<A, E, ManagedRuntime.ManagedRuntime.Services<typeof runtime>>,
	) => {
		void runtime.runPromise(
			program.pipe(
				Effect.tapCause((cause) => Effect.logError("Ryot browser extension", cause)),
				Effect.ignoreCause,
			),
		);
	};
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
	browser.idle.setDetectionInterval(IDLE_SECONDS);
	browser.idle.onStateChanged.addListener(attention);
	browser.tabs.onUpdated.addListener((_tabId, { url, title, status }) => {
		if (url !== undefined || title !== undefined || status === "complete") {
			attention();
		}
	});
	browser.tabs.onRemoved.addListener((tabId) =>
		run(
			Effect.gen(function* () {
				const observers = yield* Observers;
				yield* observers.tabClosed(tabId);
				yield* observeAttention;
			}),
		),
	);
	browser.permissions.onAdded.addListener(() => run(syncRegistration));
	browser.permissions.onRemoved.addListener(() => run(syncRegistration));
	run(syncRegistration);
});
